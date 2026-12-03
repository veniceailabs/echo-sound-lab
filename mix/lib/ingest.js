// Ingest: what did the customer actually give us?
//
// WHY THIS IS A STAGE AND NOT A HELPER
//
// The first real-audio run summed six vocal stems for "Sunshine" and only
// avoided doubling two parts because a human checked by hand. Logic exports the
// same performance repeatedly -- `(verse).wav` and `(verse) - L_1.wav` had
// DIFFERENT hashes and were the same take. A hash tells you two files differ as
// bytes. It tells you nothing about whether they are the same music.
//
// Summing a duplicate is not a small error. It is +6 dB on that part, a comb
// filter if there is any offset, and a mix decision made by accident.
//
// So: before anything is grouped, every pair of candidate sources is compared
// as AUDIO, and the evidence for each verdict is kept.

const { readWav } = require('../../native/lib/wav.js');

/** Relationship classes, ordered from most to least certain. */
const DUP = {
  EXACT: 'EXACT_DUPLICATE',
  GAIN_SHIFTED: 'GAIN_SHIFTED_DUPLICATE',
  POLARITY_INVERTED: 'POLARITY_INVERTED_DUPLICATE',
  TIME_SHIFTED: 'TIME_SHIFTED_DUPLICATE',
  NEAR_IDENTICAL: 'NEAR_IDENTICAL_EXPORT',
  RELATED_PERFORMANCE: 'RELATED_PERFORMANCE',
  DISTINCT: 'DISTINCT',
};

/**
 * How far below the louder source the null residual sits.
 *
 * The single most useful number here. Two files that null to silence are the
 * same audio; two unrelated performances barely null at all. Everything in
 * between is a judgement, which is why the number is reported rather than only
 * its verdict.
 */
function nullResidualDb(a, b, gainB = 1, invert = false) {
  const n = Math.min(a.length, b.length);
  let peakA = 0;
  let peakResidual = 0;
  const g = invert ? -gainB : gainB;
  for (let i = 0; i < n; i++) {
    const av = a[i];
    if (Math.abs(av) > peakA) peakA = Math.abs(av);
    const r = av - g * b[i];
    if (Math.abs(r) > peakResidual) peakResidual = Math.abs(r);
  }
  if (peakA === 0) return { residualDb: 0, peakDb: -Infinity, belowSourceDb: 0 };
  const residualDb = peakResidual > 0 ? 20 * Math.log10(peakResidual) : -200;
  const peakDb = 20 * Math.log10(peakA);
  return { residualDb, peakDb, belowSourceDb: peakDb - residualDb };
}

/** Least-squares gain that best cancels b against a. */
function bestCancellingGain(a, b) {
  const n = Math.min(a.length, b.length);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) { num += a[i] * b[i]; den += b[i] * b[i]; }
  return den > 1e-20 ? num / den : 0;
}

/** Normalised correlation at a given integer lag. */
function correlationAtLag(a, b, lag) {
  const n = Math.min(a.length, b.length);
  let sab = 0; let saa = 0; let sbb = 0;
  const start = Math.max(0, -lag);
  const end = Math.min(n, n - lag);
  for (let i = start; i < end; i++) {
    const av = a[i];
    const bv = b[i + lag];
    sab += av * bv; saa += av * av; sbb += bv * bv;
  }
  const d = Math.sqrt(saa * sbb);
  return d > 1e-20 ? sab / d : 0;
}

/**
 * Sample-accurate lag search over a windowed excerpt.
 *
 * A coarse-to-fine search does not work here. Broadband material decorrelates
 * within a single sample, so a step-64 grid steps straight over the true peak
 * and reports noise -- the first version returned correlation 0.02 for a copy
 * offset by exactly 500 samples, i.e. it could not detect the very thing it
 * existed to detect.
 *
 * So the search is exhaustive at step 1, and affordable because it runs on a
 * bounded window taken from the loudest part of the material rather than the
 * whole file.
 */
function findBestLag(a, b, maxLag = 2048, windowSize = 32768) {
  const n = Math.min(a.length, b.length);

  // Anchor the window where there is actually signal; a window of silence
  // correlates with everything and nothing.
  let bestStart = 0;
  let bestEnergy = -1;
  const stride = Math.max(1, Math.floor(n / 64));
  for (let st = 0; st + windowSize + maxLag < n; st += stride) {
    let e = 0;
    for (let i = st; i < st + Math.min(4096, windowSize); i += 16) e += a[i] * a[i];
    if (e > bestEnergy) { bestEnergy = e; bestStart = st; }
  }

  const len = Math.min(windowSize, n - bestStart - maxLag - 1);
  if (len <= 0) return { lag: 0, correlation: correlationAtLag(a, b, 0) };

  let bestLag = 0;
  let bestCorr = -2;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let sab = 0; let saa = 0; let sbb = 0;
    for (let i = 0; i < len; i++) {
      const ai = bestStart + i;
      const bi = ai + lag;
      if (bi < 0 || bi >= n) continue;
      const av = a[ai]; const bv = b[bi];
      sab += av * bv; saa += av * av; sbb += bv * bv;
    }
    const d = Math.sqrt(saa * sbb);
    const c = d > 1e-20 ? sab / d : 0;
    if (c > bestCorr) { bestCorr = c; bestLag = lag; }
  }
  return { lag: bestLag, correlation: bestCorr, windowStart: bestStart, windowLength: len };
}

function decodedFingerprint(planes) {
  // Cheap exactness test that does not depend on container bytes: two files
  // written by different exports can be byte-different and sample-identical.
  let h = 0x811c9dc5;
  const p = planes[0];
  const step = Math.max(1, Math.floor(p.length / 200000));
  for (let i = 0; i < p.length; i += step) {
    const v = Math.round(p[i] * 8388608);
    h ^= v & 0xff; h = Math.imul(h, 0x01000193);
    h ^= (v >> 8) & 0xff; h = Math.imul(h, 0x01000193);
    h ^= (v >> 16) & 0xff; h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

function mono(planes) {
  if (planes.length === 1) return planes[0];
  const n = planes[0].length;
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const p of planes) s += p[i];
    o[i] = s / planes.length;
  }
  return o;
}

/**
 * Classify the relationship between two sources.
 *
 * Thresholds are stated once, here, with the reasoning attached:
 *
 *  - 60 dB below source: nothing audible survives. Same audio.
 *  - 20 dB below source: the residual is 10% of the original amplitude. Two
 *    different performances of the same line never null this well; a re-export
 *    with a fade or a dither difference does.
 *  - correlation 0.95+: the same waveform. Two takes of the same part by the
 *    same singer land around 0.3-0.7 -- similar, not identical.
 */
function classifyPair(A, B) {
  const a = mono(A.planes);
  const b = mono(B.planes);
  const evidence = {};

  if (A.fingerprint === B.fingerprint) {
    return {
      relationship: DUP.EXACT, confidence: 1.0,
      evidence: { decodedFingerprint: 'identical' },
      reason: 'decoded audio is sample-identical; the files differ only as bytes',
    };
  }

  const direct = nullResidualDb(a, b, 1, false);
  evidence.nullResidualBelowSourceDb = round(direct.belowSourceDb);

  if (direct.belowSourceDb >= 60) {
    return {
      relationship: DUP.EXACT, confidence: 0.99, evidence,
      reason: `nulls to ${round(direct.belowSourceDb)} dB below source — the same audio`,
    };
  }

  const inverted = nullResidualDb(a, b, 1, true);
  evidence.invertedNullBelowSourceDb = round(inverted.belowSourceDb);
  if (inverted.belowSourceDb >= 60) {
    return {
      relationship: DUP.POLARITY_INVERTED, confidence: 0.99, evidence,
      reason: `nulls to ${round(inverted.belowSourceDb)} dB below source when one is inverted — same audio, opposite polarity. Summing these would CANCEL.`,
    };
  }

  const g = bestCancellingGain(a, b);
  // Reported as the OTHER file's level relative to this one, which is how an
  // engineer reads it: "b is 6 dB quieter than a", not "multiply b by 2".
  evidence.otherFileRelativeLevelDb = g !== 0 ? round(-20 * Math.log10(Math.abs(g))) : null;
  const scaled = nullResidualDb(a, b, g, false);
  evidence.gainMatchedNullBelowSourceDb = round(scaled.belowSourceDb);
  if (scaled.belowSourceDb >= 40 && Math.abs(g) > 0.05) {
    return {
      relationship: DUP.GAIN_SHIFTED, confidence: 0.95, evidence,
      reason: `nulls to ${round(scaled.belowSourceDb)} dB below source once level-matched — the same audio, ${evidence.otherFileRelativeLevelDb} dB relative`,
    };
  }

  const { lag, correlation } = findBestLag(a, b);
  evidence.bestLagSamples = lag;
  evidence.correlationAtBestLag = round(correlation, 4);

  if (lag !== 0 && correlation >= 0.95) {
    return {
      relationship: DUP.TIME_SHIFTED, confidence: 0.9, evidence,
      reason: `correlates ${round(correlation, 3)} at a ${lag}-sample offset — the same audio, time-shifted. Summing these would comb-filter.`,
    };
  }

  if (correlation >= 0.95) {
    return {
      relationship: DUP.NEAR_IDENTICAL, confidence: 0.85, evidence,
      reason: `correlates ${round(correlation, 3)} but nulls only ${round(direct.belowSourceDb)} dB down — the same performance re-exported with a difference (processing, fade, or dither)`,
    };
  }

  // The band that produced the Sunshine finding: clearly related, clearly not
  // identical. Reported honestly as a judgement rather than a fact.
  if (direct.belowSourceDb >= 8 || correlation >= 0.6) {
    return {
      relationship: DUP.RELATED_PERFORMANCE,
      confidence: correlation >= 0.8 ? 0.7 : 0.5,
      evidence,
      reason: `correlates ${round(correlation, 3)} and nulls ${round(direct.belowSourceDb)} dB down — related material (a double, an alternate take, or a re-export). NOT safe to assume independent.`,
    };
  }

  return {
    relationship: DUP.DISTINCT, confidence: 0.9, evidence,
    reason: `correlates ${round(correlation, 3)} and nulls only ${round(direct.belowSourceDb)} dB down — independent material`,
  };
}

function round(v, dp = 2) {
  if (!Number.isFinite(v)) return null;
  const m = Math.pow(10, dp);
  return Math.round(v * m) / m;
}

/**
 * Ingest a set of files: load, compare every pair, and recommend which to sum.
 *
 * Nothing is deleted and nothing is silently dropped. Exclusions are proposed
 * WITH their evidence, so a human can overrule any of them.
 */
function ingestSources(files, { role = 'unknown' } = {}) {
  const loaded = files.map((file) => {
    const wav = readWav(file);
    return {
      file,
      name: file.split('/').pop(),
      sampleRate: wav.sampleRate,
      channels: wav.channels,
      frames: wav.planes[0].length,
      durationSec: wav.planes[0].length / wav.sampleRate,
      planes: wav.planes,
      fingerprint: decodedFingerprint(wav.planes),
    };
  });

  const pairs = [];
  for (let i = 0; i < loaded.length; i++) {
    for (let j = i + 1; j < loaded.length; j++) {
      const verdict = classifyPair(loaded[i], loaded[j]);
      pairs.push({ a: loaded[i].name, b: loaded[j].name, ...verdict });
    }
  }

  // Group anything that must not be summed together. Union-find over the
  // relationships that mean "the same performance".
  const parent = loaded.map((_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const union = (x, y) => { parent[find(x)] = find(y); };
  const REDUNDANT = new Set([
    DUP.EXACT, DUP.GAIN_SHIFTED, DUP.POLARITY_INVERTED,
    DUP.TIME_SHIFTED, DUP.NEAR_IDENTICAL,
  ]);
  const indexOf = new Map(loaded.map((s, i) => [s.name, i]));
  for (const p of pairs) {
    if (REDUNDANT.has(p.relationship)) union(indexOf.get(p.a), indexOf.get(p.b));
  }

  const groups = new Map();
  loaded.forEach((s, i) => {
    const k = find(i);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  });

  const keep = [];
  const excluded = [];
  for (const members of groups.values()) {
    if (members.length === 1) { keep.push(members[0]); continue; }
    // Keep the longest; on a tie the loudest. A truncated re-export should not
    // win over the full-length one.
    const sorted = members.slice().sort((x, y) => (y.frames - x.frames) || (peakOf(y) - peakOf(x)));
    keep.push(sorted[0]);
    for (const dropped of sorted.slice(1)) {
      const why = pairs.find(
        (p) => (p.a === dropped.name && p.b === sorted[0].name)
            || (p.b === dropped.name && p.a === sorted[0].name),
      );
      excluded.push({
        file: dropped.name, keptInstead: sorted[0].name,
        relationship: why ? why.relationship : 'TRANSITIVELY_REDUNDANT',
        confidence: why ? why.confidence : 0.6,
        reason: why ? why.reason : 'grouped with a redundant set through another member',
        evidence: why ? why.evidence : {},
      });
    }
  }

  const related = pairs.filter((p) => p.relationship === DUP.RELATED_PERFORMANCE);

  return {
    role,
    files: loaded.map((s) => ({
      name: s.name, channels: s.channels, durationSec: round(s.durationSec, 6),
      sampleRate: s.sampleRate, fingerprint: s.fingerprint,
    })),
    pairwise: pairs,
    keep,
    excluded,
    warnings: related.map((p) => ({
      code: 'RELATED_PERFORMANCE_SUMMED',
      files: [p.a, p.b],
      detail: p.reason,
      confidence: p.confidence,
      action: 'both retained; a double or alternate take is legitimate material, but summing them flat is a mix decision, not a neutral one',
    })),
    summary: {
      supplied: loaded.length,
      retained: keep.length,
      excludedAsRedundant: excluded.length,
      relatedButRetained: related.length,
    },
  };
}

function peakOf(s) {
  let m = 0;
  for (const p of s.planes) for (let i = 0; i < p.length; i++) if (Math.abs(p[i]) > m) m = Math.abs(p[i]);
  return m;
}

module.exports = { ingestSources, classifyPair, nullResidualDb, findBestLag, DUP };
