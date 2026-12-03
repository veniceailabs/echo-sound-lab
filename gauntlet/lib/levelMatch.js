// Level matching and time alignment for blind comparison.
//
// WHY THIS DECIDES WHETHER THE GAUNTLET IS VALID AT ALL
//
// Louder is reliably preferred in listening tests, by trained and untrained
// listeners alike, for differences as small as a fraction of a dB. A mastering
// chain raises loudness by design. So comparing a raw source against an Echo
// master at their delivered levels does not measure whether Echo improved the
// record — it measures that Echo made it louder. Every comparison file must sit
// at the same integrated loudness before anyone listens.
//
// TWO RENDERS, NEVER CONFLATED
//
//   PRODUCTION  — what the customer receives. Never touched by this module.
//   COMPARISON  — level-matched copies, used only for evaluation.
//
// The gain applied to each comparison file is recorded in the result so a
// reader can confirm the matching actually happened and by how much.

const path = require('path');
const { readWav, writeWav } = require(path.join(__dirname, '..', '..', 'native', 'lib', 'wav.js'));
const { loudness } = require('./measure');

/**
 * Time offset between two renders, by cross-correlation of their mono sums.
 *
 * A processed render can be shifted relative to its source by chain latency. A
 * blind comparison of misaligned files is unfair to the shifted one and can
 * make a listener hear "smearing" that is really an offset. Reported in samples
 * so an unexpected shift shows up rather than being silently corrected.
 *
 * Sign convention: a POSITIVE lag means `b` is delayed relative to `a`.
 */
function measureOffsetSamples(aPlanes, bPlanes, sampleRate, maxLagSamples = null) {
  const range = maxLagSamples ?? Math.floor(sampleRate * 0.05); // +/- 50 ms
  const n = Math.min(aPlanes[0].length, bPlanes[0].length);
  const from = Math.floor(n * 0.2);
  const len = Math.min(Math.floor(n * 0.4), sampleRate * 5);
  if (len < 1000) return { lag: 0, correlation: null, reliable: false };

  const mono = (planes) => {
    const m = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (const p of planes) s += p[i];
      m[i] = s / planes.length;
    }
    return m;
  };
  const a = mono(aPlanes);
  const b = mono(bPlanes);

  const correlateAt = (x, y, l) => {
    let num = 0;
    let dx = 0;
    let dy = 0;
    for (let i = 0; i < len; i++) {
      const xv = x[from + i];
      const yv = y[from + i + l] || 0;
      num += xv * yv;
      dx += xv * xv;
      dy += yv * yv;
    }
    const d = Math.sqrt(dx * dy);
    return d > 0 ? num / d : null;
  };

  let best = -2;
  let lag = 0;
  for (let l = -range; l <= range; l++) {
    const r = correlateAt(a, b, l);
    if (r !== null && r > best) { best = r; lag = l; }
  }

  // PERIODIC MATERIAL MAKES LAG AMBIGUOUS.
  //
  // A sustained tone, a loop, or any strongly repetitive programme correlates
  // with itself at non-zero lags, so the winning peak can land a whole period
  // away from the truth and still look convincing. Correlation magnitude alone
  // does not catch this — a pure tone peaks near 1.0 at every period.
  //
  // Two independent checks:
  //   * is the winning peak UNIQUE, or are there rival peaks nearly as good at
  //     unrelated lags?
  //   * would the source have matched ITSELF nearly as well at that lag?
  // Either one failing means the number is not evidence of an offset.
  const guard = Math.max(48, Math.floor(sampleRate * 0.001));
  let rivals = 0;
  for (let l = -range; l <= range; l++) {
    if (Math.abs(l - lag) <= guard) continue;
    const r = correlateAt(a, b, l);
    if (r !== null && r > best - 0.05) rivals++;
  }
  const selfSimilarity = lag === 0 ? 0 : Math.abs(correlateAt(a, a, lag) ?? 0);
  const ambiguous = rivals > 0 || selfSimilarity > 0.5;

  // A processed render legitimately differs from its source, so correlation is
  // well below 1. Below ~0.2 the lag estimate is not trustworthy either.
  return {
    lag,
    correlation: best,
    selfSimilarityAtLag: selfSimilarity,
    rivalPeaks: rivals,
    ambiguous,
    reliable: best > 0.2 && !ambiguous,
    reason: ambiguous
      ? `lag is ambiguous (${rivals} rival peaks, source self-similarity ${selfSimilarity.toFixed(2)} at this lag); the material is too periodic for cross-correlation to locate the offset`
      : best > 0.2 ? null : 'cross-correlation peak too weak to trust',
  };
}

function applyGain(planes, gainDb) {
  const g = Math.pow(10, gainDb / 20);
  return planes.map((p) => {
    const o = new Float32Array(p.length);
    for (let i = 0; i < p.length; i++) o[i] = p[i] * g;
    return o;
  });
}

/**
 * Produce level-matched comparison copies of a set of renders.
 *
 * Every entry is matched to `targetLufs`, defaulting to the quietest render in
 * the set so no file needs gain that could clip it.
 *
 * @param {Array<{label: string, file: string}>} entries
 * @param {string} outDir
 * @param {object} opts
 * @returns {{matched: Array, targetLufs: number|null, error?: string}}
 */
function levelMatchSet(entries, outDir, { bitDepth = 24, targetLufs = null } = {}) {
  const loaded = entries.map((e) => {
    const wav = readWav(e.file);
    const l = loudness(e.file);
    return { ...e, wav, loudness: l };
  });

  const unavailable = loaded.filter((e) => !e.loudness.available);
  if (unavailable.length > 0) {
    return {
      matched: [],
      targetLufs: null,
      error:
        'cannot level-match without an independent loudness measurement: ' +
        unavailable.map((e) => `${e.label} (${e.loudness.reason})`).join('; '),
    };
  }

  // Match down to the quietest, so matching only ever attenuates and cannot
  // push a already-loud master into clipping.
  const target = targetLufs ?? Math.min(...loaded.map((e) => e.loudness.integratedLufs));

  const matched = loaded.map((e) => {
    const gainDb = target - e.loudness.integratedLufs;
    const outFile = path.join(outDir, `${e.label}_LEVEL_MATCHED.wav`);
    const planes = applyGain(e.wav.planes, gainDb);
    writeWav(outFile, planes, e.wav.sampleRate, bitDepth);

    // Verify rather than assume the match landed.
    const verify = loudness(outFile);

    return {
      label: e.label,
      productionFile: e.file,
      comparisonFile: outFile,
      productionLufs: e.loudness.integratedLufs,
      comparisonGainDb: gainDb,
      verifiedLufs: verify.available ? verify.integratedLufs : null,
      matchErrorLu: verify.available ? verify.integratedLufs - target : null,
    };
  });

  return { matched, targetLufs: target };
}

module.exports = { levelMatchSet, measureOffsetSamples, applyGain };
