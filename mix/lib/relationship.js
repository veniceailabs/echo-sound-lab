// Relationship analysis: how the vocal and the beat interact.
//
// WHY THIS MODULE IS THE POINT OF THE MILESTONE
//
// Asking "is this vocal bright?" in isolation is not mixing. A vocal that
// measures bright over a dark beat needs nothing; the same vocal over a
// cymbal-heavy beat is fighting for the same air. Mix quality comes from the
// relationship, so the decisions Echo makes have to be driven by measurements
// taken ACROSS the two sources, not within each one.
//
// Everything here is computed from the two source buffers separately and then
// compared. Nothing is measured on a pre-summed file, because a sum has already
// thrown away the attribution that makes a decision possible.

const path = require('path');
const measure = require(path.join(__dirname, '..', '..', 'gauntlet', 'lib', 'measure.js'));
const { REGIONS, UNAVAILABLE, toMono } = require('./analysis');

/**
 * Masking bands. Narrower than the analysis regions, because a masking fix has
 * to be surgical: a decision to duck 3 kHz on the beat should not also move
 * 800 Hz.
 */
const MASKING_BANDS = [
  { name: '200-400', lo: 200, hi: 400 },
  { name: '400-800', lo: 400, hi: 800 },
  { name: '800-1600', lo: 800, hi: 1600 },
  { name: '1600-3200', lo: 1600, hi: 3200 },
  { name: '3200-6400', lo: 3200, hi: 6400 },
  { name: '6400-12000', lo: 6400, hi: 12000 },
];

function db(x) {
  return x > 0 ? 10 * Math.log10(x) : -Infinity;
}

/**
 * Per-band competition between vocal and beat.
 *
 * For each band: how much of the vocal's own energy sits there, how much of the
 * beat's does, and the difference. A band where the beat concentrates a much
 * larger share of its energy than the vocal does is a band where the vocal is
 * being covered.
 *
 * Both figures are shares of that source's own total, so the result does not
 * change when one file simply arrives louder. Level is handled separately, by
 * the balance measurement — conflating the two is how you end up "fixing"
 * masking by turning the vocal up.
 */
function spectralMasking(vocalSpectrum, beatSpectrum) {
  const vTotal = measure.bandPower(vocalSpectrum, 20, 20000);
  const bTotal = measure.bandPower(beatSpectrum, 20, 20000);
  if (!(vTotal > 0) || !(bTotal > 0)) {
    return { bands: [], worst: null, reason: 'one or both sources carry no measurable energy' };
  }

  const bands = MASKING_BANDS.map((b) => {
    const vShareDb = db(measure.bandPower(vocalSpectrum, b.lo, b.hi) / vTotal);
    const bShareDb = db(measure.bandPower(beatSpectrum, b.lo, b.hi) / bTotal);
    return {
      band: b.name,
      loHz: b.lo,
      hiHz: b.hi,
      vocalShareDb: vShareDb,
      beatShareDb: bShareDb,
      // Positive = the beat concentrates more of itself here than the vocal
      // does. This is the competition figure the decision engine acts on.
      competitionDb: bShareDb - vShareDb,
    };
  });

  // The worst conflict is only interesting where the vocal actually has content
  // to protect. A band where the beat dominates and the vocal is absent is not
  // masking; it is just the arrangement.
  const contested = bands.filter((b) => b.vocalShareDb > -25);
  const worst = contested.length
    ? contested.reduce((a, b) => (b.competitionDb > a.competitionDb ? b : a))
    : null;

  return { bands, worst, vocalContentThresholdDb: -25 };
}

/**
 * Vocal-to-beat balance, in LU, from the two independent loudness readings.
 *
 * UNAVAILABLE rather than estimated when either measurement is missing: an
 * invented balance figure would drive an invented gain change.
 */
function relativeLoudness(vocal, beat) {
  const v = vocal.loudness.integratedLufs;
  const b = beat.loudness.integratedLufs;
  if (v === UNAVAILABLE || b === UNAVAILABLE) {
    return {
      vocalMinusBeatLu: UNAVAILABLE,
      reason: 'independent loudness measurement unavailable for at least one source',
    };
  }
  return { vocalMinusBeatLu: v - b, vocalLufs: v, beatLufs: b };
}

/**
 * Presence-region competition: the ratio of vocal to beat energy where
 * intelligibility lives, as a share of each source's own energy.
 */
function presenceCompetition(vocalSpectrum, beatSpectrum) {
  const [lo, hi] = REGIONS.intelligibility;
  const vTotal = measure.bandPower(vocalSpectrum, 20, 20000);
  const bTotal = measure.bandPower(beatSpectrum, 20, 20000);
  if (!(vTotal > 0) || !(bTotal > 0)) return { vocalMinusBeatDb: UNAVAILABLE, reason: 'no measurable energy' };
  const v = db(measure.bandPower(vocalSpectrum, lo, hi) / vTotal);
  const b = db(measure.bandPower(beatSpectrum, lo, hi) / bTotal);
  return { region: `${lo}-${hi} Hz`, vocalShareDb: v, beatShareDb: b, vocalMinusBeatDb: v - b };
}

/** Low-mid overlap: where mud accumulates when two sources both fill 200-500 Hz. */
function lowMidOverlap(vocalSpectrum, beatSpectrum) {
  const [lo, hi] = REGIONS.mud;
  const vTotal = measure.bandPower(vocalSpectrum, 20, 20000);
  const bTotal = measure.bandPower(beatSpectrum, 20, 20000);
  if (!(vTotal > 0) || !(bTotal > 0)) return { combinedShareDb: UNAVAILABLE, reason: 'no measurable energy' };
  const v = measure.bandPower(vocalSpectrum, lo, hi) / vTotal;
  const b = measure.bandPower(beatSpectrum, lo, hi) / bTotal;
  return {
    region: `${lo}-${hi} Hz`,
    vocalShareDb: db(v),
    beatShareDb: db(b),
    // Both sources heavy here is the condition that produces a muddy mix; one
    // of them being heavy alone usually is not.
    bothHeavy: db(v) > -9 && db(b) > -9,
  };
}

/**
 * Headroom after summing, measured by actually summing at the proposed gains.
 *
 * Predicting the peak of a sum from the two peaks is wrong — it assumes the
 * peaks coincide, which over-predicts by several dB and would trigger gain
 * reductions that are not needed. So this sums the buffers.
 */
function headroomAfterSum(vocalPlanes, beatPlanes, vocalGainDb = 0, beatGainDb = 0) {
  const vg = Math.pow(10, vocalGainDb / 20);
  const bg = Math.pow(10, beatGainDb / 20);
  const channels = Math.max(vocalPlanes.length, beatPlanes.length);
  const n = Math.max(vocalPlanes[0].length, beatPlanes[0].length);

  let peak = 0;
  let sumSq = 0;
  for (let c = 0; c < channels; c++) {
    const v = vocalPlanes[Math.min(c, vocalPlanes.length - 1)];
    const b = beatPlanes[Math.min(c, beatPlanes.length - 1)];
    for (let i = 0; i < n; i++) {
      const s = (i < v.length ? v[i] * vg : 0) + (i < b.length ? b[i] * bg : 0);
      const a = Math.abs(s);
      if (a > peak) peak = a;
      sumSq += s * s;
    }
  }
  const peakDb = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
  const rmsDb = sumSq > 0 ? 20 * Math.log10(Math.sqrt(sumSq / (n * channels))) : -Infinity;
  return {
    atVocalGainDb: vocalGainDb,
    atBeatGainDb: beatGainDb,
    sumPeakDbfs: peakDb,
    sumRmsDbfs: rmsDb,
    headroomDb: -peakDb,
    wouldClip: peak > 1.0,
  };
}

/** Stereo placement relationship. A mono vocal against a wide beat is normal. */
function stereoRelationship(vocal, beat) {
  return {
    vocalChannels: vocal.channels,
    beatChannels: beat.channels,
    vocalCorrelation: vocal.stereoCorrelation,
    beatCorrelation: beat.stereoCorrelation,
    // A beat correlating below zero collapses on a mono system, taking the
    // arrangement with it. Worth reporting; nothing at this milestone acts on it.
    beatMonoCompatible: beat.stereoCorrelation === UNAVAILABLE ? UNAVAILABLE : beat.stereoCorrelation > 0.0,
    note: 'no stereo processing is applied at this milestone; reported for the decision report only',
  };
}

/**
 * Full relationship analysis.
 *
 * @param {object} vocal Result of analyseVocal
 * @param {object} beat  Result of analyseBeat
 */
function analyseRelationship(vocal, beat, vocalPlanes, beatPlanes) {
  if (vocal.sampleRate !== beat.sampleRate) {
    throw new Error(
      `relationship analysis requires a common sample rate: vocal ${vocal.sampleRate} Hz, beat ${beat.sampleRate} Hz`,
    );
  }
  return {
    spectralMasking: spectralMasking(vocal._spectrum, beat._spectrum),
    relativeLoudness: relativeLoudness(vocal, beat),
    presenceCompetition: presenceCompetition(vocal._spectrum, beat._spectrum),
    lowMidOverlap: lowMidOverlap(vocal._spectrum, beat._spectrum),
    headroomAtUnityGain: headroomAfterSum(vocalPlanes, beatPlanes, 0, 0),
    stereo: stereoRelationship(vocal, beat),
    durationRelationship: {
      vocalSec: vocal.durationSec,
      beatSec: beat.durationSec,
      differenceSec: vocal.durationSec - beat.durationSec,
      note: 'sources are not time-stretched or trimmed; the mix runs for the longer of the two',
    },
    notMeasured: {
      arrangementSections: 'no section detection; decisions are whole-programme, not per-verse',
      timingAlignment: 'the vocal is assumed to be already in time with the beat, as supplied',
    },
  };
}

module.exports = {
  analyseRelationship,
  spectralMasking,
  relativeLoudness,
  presenceCompetition,
  lowMidOverlap,
  headroomAfterSum,
  stereoRelationship,
  MASKING_BANDS,
};
