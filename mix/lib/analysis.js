// Independent analysis of a vocal source and an instrumental source.
//
// THE RULE THAT MATTERS HERE
//
// Every field below is derived from the audio that was passed in. There are no
// constants standing in for measurements. Where a phenomenon cannot be measured
// honestly with what exists today, the field is the string 'UNAVAILABLE' and
// the reason is recorded — never a plausible-looking number.
//
// The vocal and the beat are analysed SEPARATELY, from separate buffers. They
// are never summed before analysis: the whole point of Revenue MVP #1 is that
// Echo has independent knowledge of the two sources.

const path = require('path');
const measure = require(path.join(__dirname, '..', '..', 'gauntlet', 'lib', 'measure.js'));

const UNAVAILABLE = 'UNAVAILABLE';

/**
 * Named regions used by the decision engine. These are analysis windows, not
 * EQ settings — a decision may act on a different frequency than the one that
 * triggered it.
 */
const REGIONS = {
  rumble: [20, 80],        // below the fundamental of most voices
  lowBody: [80, 200],      // chest/proximity, and where the bass lives
  mud: [200, 500],         // low-mid accumulation
  bodyMid: [500, 2000],    // vowel content
  intelligibility: [2000, 5000], // consonants; where vocal and beat compete most
  sibilance: [5000, 9000], // "s" and "t"
  air: [9000, 20000],
};

function toMono(planes) {
  const n = planes[0].length;
  const m = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const p of planes) s += p[i];
    m[i] = s / planes.length;
  }
  return m;
}

function powerToDb(p) {
  return p > 0 ? 10 * Math.log10(p) : -Infinity;
}

/**
 * Energy in each named region, in dB relative to the source's total energy.
 *
 * Relative rather than absolute so the numbers do not move when the file is
 * simply louder or quieter — a level difference is not a tonal difference.
 */
function regionBalanceDb(spectrum) {
  const total = measure.bandPower(spectrum, 20, 20000);
  const out = {};
  for (const [name, [lo, hi]] of Object.entries(REGIONS)) {
    const p = measure.bandPower(spectrum, lo, hi);
    out[name] = total > 0 ? powerToDb(p / total) : UNAVAILABLE;
  }
  return out;
}

/**
 * Spread of 400 ms block loudness, in dB, plus the standard deviation.
 *
 * A vocal with a 14 dB spread between its quiet and loud phrases is a
 * performance a compressor has a job to do on. One with 3 dB is already
 * levelled, and compressing it again is the amateur move this project is trying
 * not to make.
 */
function dynamicConsistency(mono, sampleRate) {
  const block = Math.floor(0.4 * sampleRate);
  if (mono.length < block * 3) {
    return { spreadDb: UNAVAILABLE, stdDevDb: UNAVAILABLE, reason: 'source shorter than three 400 ms blocks' };
  }
  const vals = [];
  for (let off = 0; off + block <= mono.length; off += block) {
    let s = 0;
    for (let i = 0; i < block; i++) s += mono[off + i] * mono[off + i];
    const rms = Math.sqrt(s / block);
    // Blocks below -60 dBFS are silence between phrases, not quiet singing.
    if (rms > 1e-3) vals.push(20 * Math.log10(rms));
  }
  if (vals.length < 4) {
    return { spreadDb: UNAVAILABLE, stdDevDb: UNAVAILABLE, reason: 'too few non-silent blocks' };
  }
  const sorted = [...vals].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
  return { spreadDb: at(0.95) - at(0.10), stdDevDb: sd, blocks: vals.length };
}

/**
 * Noise floor: the 5th-percentile RMS of 50 ms windows, in dBFS.
 *
 * Honest caveat, recorded with the value: on a continuously performing take
 * there may be no true silence, so this is a floor estimate, not a measured
 * noise level. It is used only to decide whether gating would be justified —
 * and it never is at this milestone, because there is no gate.
 */
function noiseFloorDbfs(mono, sampleRate) {
  const win = Math.floor(0.05 * sampleRate);
  if (mono.length < win * 10) return { dbfs: UNAVAILABLE, reason: 'source too short' };
  const vals = [];
  for (let off = 0; off + win <= mono.length; off += win) {
    let s = 0;
    for (let i = 0; i < win; i++) s += mono[off + i] * mono[off + i];
    vals.push(Math.sqrt(s / win));
  }
  vals.sort((a, b) => a - b);
  const q = vals[Math.floor(vals.length * 0.05)];
  return {
    dbfs: q > 0 ? 20 * Math.log10(q) : -Infinity,
    caveat: 'percentile floor estimate; a continuous performance may contain no true silence',
  };
}

/**
 * Sibilance indicator: sibilant-region energy relative to the intelligibility
 * region, in dB, measured on the LOUDEST windows only.
 *
 * Averaged over a whole take this washes out, because sibilance is a
 * short-duration event. Reported as the 95th percentile of per-window ratios,
 * with the mean alongside so the difference is visible.
 */
function sibilanceIndicator(mono, sampleRate, fftSize = 2048) {
  const hop = fftSize;
  const ratios = [];
  for (let off = 0; off + fftSize <= mono.length; off += hop) {
    const win = mono.subarray(off, off + fftSize);
    let rms = 0;
    for (let i = 0; i < fftSize; i++) rms += win[i] * win[i];
    if (Math.sqrt(rms / fftSize) < 1e-3) continue; // silence between words
    const sp = measure.averageSpectrum(win, sampleRate, fftSize);
    if (!sp) continue;
    const sib = measure.bandPower(sp, ...REGIONS.sibilance);
    const intel = measure.bandPower(sp, ...REGIONS.intelligibility);
    if (intel > 0 && sib > 0) ratios.push(10 * Math.log10(sib / intel));
  }
  if (ratios.length < 8) {
    return { peakRatioDb: UNAVAILABLE, meanRatioDb: UNAVAILABLE, reason: 'too few non-silent windows' };
  }
  const sorted = [...ratios].sort((a, b) => a - b);
  return {
    peakRatioDb: sorted[Math.floor(sorted.length * 0.95)],
    meanRatioDb: ratios.reduce((a, b) => a + b, 0) / ratios.length,
    windows: ratios.length,
  };
}

function baseMeasurements(planes, sampleRate, filePath) {
  const mono = toMono(planes);
  const spectrum = measure.averageSpectrum(mono, sampleRate);
  const l = filePath ? measure.loudness(filePath) : { available: false, reason: 'no file path supplied' };

  return {
    sampleRate,
    channels: planes.length,
    frames: planes[0].length,
    durationSec: planes[0].length / sampleRate,

    loudness: l.available
      ? { integratedLufs: l.integratedLufs, loudnessRangeLu: l.loudnessRangeLu, truePeakDbfs: l.truePeakDbfs }
      : { integratedLufs: UNAVAILABLE, reason: l.reason },

    samplePeakDbfs: measure.samplePeakDbfs(planes),
    rmsDbfs: measure.rmsDbfs(planes),
    crestFactorDb: measure.crestFactorDb(planes),
    headroomDb: -measure.samplePeakDbfs(planes),
    dcOffsetPerChannel: measure.dcOffset(planes),
    clipping: measure.clippingRuns(planes),
    stereoCorrelation: planes.length >= 2 ? measure.stereoCorrelation(planes) : UNAVAILABLE,

    spectralBalance: measure.spectralBalance(mono, sampleRate),
    regionBalanceDb: regionBalanceDb(spectrum),

    _mono: mono,
    _spectrum: spectrum,
  };
}

/** Analyse a lead vocal. */
function analyseVocal(planes, sampleRate, filePath = null) {
  const b = baseMeasurements(planes, sampleRate, filePath);
  return {
    role: 'vocal',
    ...b,
    dynamics: dynamicConsistency(b._mono, sampleRate),
    macroDynamicsDb: measure.macroDynamicsDb(b._mono, sampleRate) ?? UNAVAILABLE,
    transientDensityPerSec: measure.transientDensity(b._mono, sampleRate) ?? UNAVAILABLE,
    sibilance: sibilanceIndicator(b._mono, sampleRate),
    noiseFloor: noiseFloorDbfs(b._mono, sampleRate),

    // Named for what they are: relative region energies, not verdicts. A high
    // mud figure on a deep male voice is normal, and the decision engine must
    // compare against the beat before acting.
    lowFrequencyContaminationDb: b.regionBalanceDb.rumble,
    mudDb: b.regionBalanceDb.mud,
    intelligibilityDb: b.regionBalanceDb.intelligibility,
    brightnessDb: b.regionBalanceDb.air,

    notMeasured: {
      pitchStability: 'no pitch tracker exists; tuning is not assessed',
      plosives: 'no plosive detector exists',
      roomTone: 'no reverb/room estimator exists',
      breathPlacement: 'no breath detector exists',
    },
  };
}

/** Analyse a stereo (or mono) instrumental. */
function analyseBeat(planes, sampleRate, filePath = null) {
  const b = baseMeasurements(planes, sampleRate, filePath);
  const total = measure.bandPower(b._spectrum, 20, 20000);
  const low = measure.bandPower(b._spectrum, 20, 200);
  const mid = measure.bandPower(b._spectrum, 200, 2000);
  const upper = measure.bandPower(b._spectrum, 2000, 8000);

  return {
    role: 'beat',
    ...b,
    macroDynamicsDb: measure.macroDynamicsDb(b._mono, sampleRate) ?? UNAVAILABLE,
    transientDensityPerSec: measure.transientDensity(b._mono, sampleRate) ?? UNAVAILABLE,

    lowEndDominanceDb: total > 0 ? powerToDb(low / total) : UNAVAILABLE,
    midDensityDb: total > 0 ? powerToDb(mid / total) : UNAVAILABLE,
    presenceEnergyDb: total > 0 ? powerToDb(upper / total) : UNAVAILABLE,

    notMeasured: {
      tempo: 'no tempo estimator is wired into this path',
      key: 'no key detection exists',
      instrumentIdentity: 'no source separation; individual instruments are not addressable',
    },
  };
}

module.exports = {
  analyseVocal,
  analyseBeat,
  regionBalanceDb,
  dynamicConsistency,
  sibilanceIndicator,
  noiseFloorDbfs,
  toMono,
  REGIONS,
  UNAVAILABLE,
};
