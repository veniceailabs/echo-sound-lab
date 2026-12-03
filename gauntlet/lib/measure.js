// Objective measurement for the Revenue Quality Gauntlet.
//
// INDEPENDENCE IS THE POINT. This module deliberately does NOT use Echo's own
// meters or DSP. Loudness and true peak come from ffmpeg's ebur128, an
// independent BS.1770 implementation; everything else is computed here from a
// self-contained FFT. If Echo's metering were wrong, grading Echo with Echo's
// meter would hide it — which is exactly the failure mode that produced the
// fabricated fingerprint extractor.
//
// WHAT THIS MODULE IS NOT
//
// It measures. It does not judge. There is no function here that combines
// numbers into a quality verdict, and there must not be: "LUFS in range +
// spectral slope in range = good mix" is the same category error as the
// fingerprint that returned constants. Objective measurement finds DEFECTS and
// CHANGES; blind human preference establishes QUALITY. The two stay separate.

const { spawnSync } = require('child_process');
const fs = require('fs');

// ── FFT (self-contained; the evaluator must not depend on the evaluated) ─────

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

function hann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
  return w;
}

/**
 * Spectral bands, as fractions of total energy summing to 1.
 *
 * Reported as a DISTRIBUTION and always compared against a source or reference.
 * There is no "correct" curve — a trap record and an acoustic record should not
 * look alike, and a harness that assumed otherwise would penalise the genre
 * rather than the mix.
 */
const BANDS = [
  { name: 'subBass', lo: 20, hi: 60 },
  { name: 'bass', lo: 60, hi: 150 },
  { name: 'lowMid', lo: 150, hi: 500 },
  { name: 'mid', lo: 500, hi: 2000 },
  { name: 'upperMid', lo: 2000, hi: 5000 },
  { name: 'presence', lo: 5000, hi: 8000 },
  { name: 'brilliance', lo: 8000, hi: 20000 },
];

/**
 * Time-averaged power spectrum: total power per bin, with the frame count and
 * bin spacing needed to interpret it.
 *
 * Masking analysis has to ask about arbitrary frequency ranges — "how much
 * vocal and how much beat sit between 2 and 4 kHz" — which the fixed seven
 * bands cannot express. Exposing the spectrum itself avoids a second FFT
 * implementation living somewhere else.
 */
function averageSpectrum(mono, sampleRate, fftSize = 4096) {
  const hop = fftSize / 2;
  const win = hann(fftSize);
  const bins = fftSize / 2 + 1;
  const acc = new Float64Array(bins);
  let frames = 0;

  for (let off = 0; off + fftSize <= mono.length; off += hop) {
    const re = new Float64Array(fftSize);
    const im = new Float64Array(fftSize);
    for (let i = 0; i < fftSize; i++) re[i] = mono[off + i] * win[i];
    fft(re, im);
    for (let k = 0; k < bins; k++) acc[k] += re[k] * re[k] + im[k] * im[k];
    frames++;
  }
  if (frames === 0) return null;
  return { power: acc, frames, binHz: sampleRate / fftSize, sampleRate, fftSize };
}

/** Summed power in [loHz, hiHz) of a spectrum from averageSpectrum. */
function bandPower(spectrum, loHz, hiHz) {
  if (!spectrum) return null;
  let e = 0;
  for (let k = 0; k < spectrum.power.length; k++) {
    const f = k * spectrum.binHz;
    if (f >= loHz && f < hiHz) e += spectrum.power[k];
  }
  return e;
}

function spectralBalance(mono, sampleRate, fftSize = 4096) {
  const spectrum = averageSpectrum(mono, sampleRate, fftSize);
  if (!spectrum) return null;
  const acc = spectrum.power;
  const bins = acc.length;

  const energy = {};
  let total = 0;
  for (const b of BANDS) {
    let e = 0;
    for (let k = 0; k < bins; k++) {
      const f = k * spectrum.binHz;
      if (f >= b.lo && f < b.hi) e += acc[k];
    }
    energy[b.name] = e;
    total += e;
  }
  const out = {};
  for (const b of BANDS) out[b.name] = total > 0 ? energy[b.name] / total : 0;
  return out;
}

// ── time-domain measurements ────────────────────────────────────────────────

function samplePeakDbfs(planes) {
  let peak = 0;
  for (const p of planes) for (let i = 0; i < p.length; i++) peak = Math.max(peak, Math.abs(p[i]));
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}

function rmsDbfs(planes) {
  let sum = 0;
  let n = 0;
  for (const p of planes) {
    for (let i = 0; i < p.length; i++) sum += p[i] * p[i];
    n += p.length;
  }
  return n > 0 && sum > 0 ? 20 * Math.log10(Math.sqrt(sum / n)) : -Infinity;
}

function dcOffset(planes) {
  return planes.map((p) => {
    let s = 0;
    for (let i = 0; i < p.length; i++) s += p[i];
    return s / p.length;
  });
}

/** Consecutive samples at or beyond full scale — a clipping indicator. */
function clippingRuns(planes, threshold = 0.999) {
  let runs = 0;
  let longest = 0;
  for (const p of planes) {
    let run = 0;
    for (let i = 0; i < p.length; i++) {
      if (Math.abs(p[i]) >= threshold) {
        run++;
      } else {
        if (run >= 3) { runs++; longest = Math.max(longest, run); }
        run = 0;
      }
    }
    if (run >= 3) { runs++; longest = Math.max(longest, run); }
  }
  return { runs, longestRun: longest };
}

function stereoCorrelation(planes) {
  if (planes.length < 2) return null;
  const [l, r] = planes;
  let lr = 0;
  let ll = 0;
  let rr = 0;
  const n = Math.min(l.length, r.length);
  for (let i = 0; i < n; i++) {
    lr += l[i] * r[i];
    ll += l[i] * l[i];
    rr += r[i] * r[i];
  }
  const d = Math.sqrt(ll * rr);
  return d > 0 ? lr / d : 1;
}

/**
 * Crest factor in dB: peak minus RMS. A dynamic-range proxy.
 * A large drop between source and processed is evidence of heavy compression —
 * evidence, not a verdict.
 */
function crestFactorDb(planes) {
  const peak = samplePeakDbfs(planes);
  const rms = rmsDbfs(planes);
  return Number.isFinite(peak) && Number.isFinite(rms) ? peak - rms : null;
}

/**
 * Short-term loudness spread: the difference between the loud and quiet
 * portions of the programme, as a macro-dynamics proxy. Computed on 400 ms
 * blocks of RMS, reported as the 95th minus 10th percentile in dB.
 */
function macroDynamicsDb(mono, sampleRate) {
  const block = Math.floor(0.4 * sampleRate);
  if (mono.length < block * 2) return null;
  const vals = [];
  for (let off = 0; off + block <= mono.length; off += block) {
    let s = 0;
    for (let i = 0; i < block; i++) s += mono[off + i] * mono[off + i];
    const rms = Math.sqrt(s / block);
    if (rms > 1e-6) vals.push(20 * Math.log10(rms));
  }
  if (vals.length < 4) return null;
  vals.sort((a, b) => a - b);
  const at = (q) => vals[Math.min(vals.length - 1, Math.floor(q * vals.length))];
  return at(0.95) - at(0.10);
}

/**
 * Transient density: onsets per second via half-wave-rectified spectral flux.
 * A large reduction between source and processed suggests transients have been
 * flattened.
 */
function transientDensity(mono, sampleRate, fftSize = 1024) {
  const hop = fftSize / 4;
  const win = hann(fftSize);
  const bins = fftSize / 2 + 1;
  let prev = null;
  const flux = [];
  let magSum = 0;

  for (let off = 0; off + fftSize <= mono.length; off += hop) {
    const re = new Float64Array(fftSize);
    const im = new Float64Array(fftSize);
    for (let i = 0; i < fftSize; i++) re[i] = mono[off + i] * win[i];
    fft(re, im);
    const mag = new Float64Array(bins);
    for (let k = 0; k < bins; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      magSum += mag[k];
    }
    if (prev) {
      let f = 0;
      for (let k = 0; k < bins; k++) { const d = mag[k] - prev[k]; if (d > 0) f += d; }
      flux.push(f);
    }
    prev = mag;
  }
  if (flux.length < 3) return null;

  const meanMag = magSum / Math.max(1, flux.length);
  const mean = flux.reduce((a, b) => a + b, 0) / flux.length;
  const sd = Math.sqrt(flux.reduce((a, b) => a + (b - mean) ** 2, 0) / flux.length);
  // Absolute floor as well as adaptive: steady material otherwise reports the
  // numerical noise as onsets.
  const threshold = Math.max(mean + sd, meanMag * 0.05);

  let onsets = 0;
  for (let i = 1; i < flux.length - 1; i++) {
    if (flux[i] > threshold && flux[i] >= flux[i - 1] && flux[i] > flux[i + 1]) onsets++;
  }
  return onsets / (mono.length / sampleRate);
}

// ── loudness via an independent implementation ──────────────────────────────

/**
 * Integrated LUFS, LRA and true peak from ffmpeg's ebur128.
 *
 * Deliberately not Echo's meter. Returns { available: false } with a reason
 * rather than a fabricated number if ffmpeg is missing.
 */
function loudness(filePath) {
  // ebur128 writes its summary to stderr, and ffmpeg exits 0, so this must read
  // stderr specifically — execFileSync's return value is stdout and would be
  // empty here.
  const proc = spawnSync(
    'ffmpeg',
    ['-nostats', '-i', filePath, '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'],
    { encoding: 'utf8', timeout: 120000 },
  );
  if (proc.error) {
    return {
      available: false,
      reason: proc.error.code === 'ENOENT'
        ? 'ffmpeg not installed; loudness cannot be measured independently'
        : `ffmpeg failed: ${proc.error.message}`,
    };
  }
  const text = String(proc.stderr || '');
  if (proc.status !== 0 && !text.includes('Integrated loudness')) {
    return { available: false, reason: `ffmpeg exited ${proc.status}` };
  }
  return parseEbur128(text);
}

function parseEbur128(text) {
  const num = (re) => {
    const m = text.match(re);
    return m ? parseFloat(m[1]) : null;
  };
  const integrated = num(/I:\s*(-?[\d.]+)\s*LUFS/);
  const range = num(/LRA:\s*(-?[\d.]+)\s*LU/);
  const truePeak = num(/Peak:\s*(-?[\d.]+)\s*dBFS/);
  if (integrated === null) {
    return { available: false, reason: 'could not parse ebur128 output' };
  }
  return { available: true, integratedLufs: integrated, loudnessRangeLu: range, truePeakDbfs: truePeak };
}

// ── the battery ─────────────────────────────────────────────────────────────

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

/**
 * Measure one rendered file.
 *
 * `wav` is a decoded { planes, sampleRate, frames, channels } as produced by
 * native/lib/wav.js. `filePath` is passed separately because loudness is
 * measured from the file by an external tool.
 */
function measureFile(filePath, wav) {
  const mono = toMono(wav.planes);
  return {
    file: filePath,
    sampleRate: wav.sampleRate,
    channels: wav.channels,
    frames: wav.frames,
    durationSeconds: wav.frames / wav.sampleRate,

    loudness: loudness(filePath),

    technical: {
      samplePeakDbfs: samplePeakDbfs(wav.planes),
      rmsDbfs: rmsDbfs(wav.planes),
      crestFactorDb: crestFactorDb(wav.planes),
      dcOffsetPerChannel: dcOffset(wav.planes),
      clipping: clippingRuns(wav.planes),
      stereoCorrelation: stereoCorrelation(wav.planes),
    },

    spectral: spectralBalance(mono, wav.sampleRate),

    dynamics: {
      macroDynamicsDb: macroDynamicsDb(mono, wav.sampleRate),
      transientsPerSecond: transientDensity(mono, wav.sampleRate),
    },
  };
}

/**
 * Differences between a processed render and its source.
 *
 * Every field is a CHANGE, not a score. Interpretation is left to the report
 * and, for quality, to blind listening.
 */
function diffAgainstSource(processed, source) {
  const d = {
    samplePeakDeltaDb: processed.technical.samplePeakDbfs - source.technical.samplePeakDbfs,
    rmsDeltaDb: processed.technical.rmsDbfs - source.technical.rmsDbfs,
    crestFactorDeltaDb:
      processed.technical.crestFactorDb !== null && source.technical.crestFactorDb !== null
        ? processed.technical.crestFactorDb - source.technical.crestFactorDb
        : null,
    stereoCorrelationDelta:
      processed.technical.stereoCorrelation !== null && source.technical.stereoCorrelation !== null
        ? processed.technical.stereoCorrelation - source.technical.stereoCorrelation
        : null,
    durationDeltaSeconds: processed.durationSeconds - source.durationSeconds,
    spectralDeltaDb: {},
    macroDynamicsDeltaDb:
      processed.dynamics.macroDynamicsDb !== null && source.dynamics.macroDynamicsDb !== null
        ? processed.dynamics.macroDynamicsDb - source.dynamics.macroDynamicsDb
        : null,
    transientDensityDelta:
      processed.dynamics.transientsPerSecond !== null && source.dynamics.transientsPerSecond !== null
        ? processed.dynamics.transientsPerSecond - source.dynamics.transientsPerSecond
        : null,
  };

  if (processed.spectral && source.spectral) {
    for (const b of BANDS) {
      const p = processed.spectral[b.name];
      const s = source.spectral[b.name];
      d.spectralDeltaDb[b.name] =
        p > 0 && s > 0 ? 10 * Math.log10(p / s) : null;
    }
  }

  if (processed.loudness.available && source.loudness.available) {
    d.integratedLufsDelta = processed.loudness.integratedLufs - source.loudness.integratedLufs;
    if (processed.loudness.truePeakDbfs !== null && source.loudness.truePeakDbfs !== null) {
      d.truePeakDeltaDb = processed.loudness.truePeakDbfs - source.loudness.truePeakDbfs;
    }
  }

  return d;
}

/**
 * Technical defects: conditions that are wrong regardless of taste.
 *
 * This is the ONLY place the harness returns a pass/fail, and it is strictly
 * about integrity — clipping, truncation, DC, polarity. It says nothing about
 * whether the mix is good.
 */
function technicalDefects(processed, source, { truePeakCeilingDbtp = -1.0 } = {}) {
  const defects = [];

  if (processed.technical.clipping.runs > 0) {
    defects.push({
      code: 'CLIPPING',
      detail: `${processed.technical.clipping.runs} runs, longest ${processed.technical.clipping.longestRun} samples`,
    });
  }

  if (processed.loudness.available && processed.loudness.truePeakDbfs !== null &&
      processed.loudness.truePeakDbfs > truePeakCeilingDbtp) {
    defects.push({
      code: 'TRUE_PEAK_OVER',
      detail: `${processed.loudness.truePeakDbfs.toFixed(2)} dBTP exceeds ${truePeakCeilingDbtp} dBTP`,
    });
  }

  for (const [i, dc] of processed.technical.dcOffsetPerChannel.entries()) {
    if (Math.abs(dc) > 0.002) {
      defects.push({ code: 'DC_OFFSET', detail: `channel ${i}: ${dc.toFixed(5)}` });
    }
  }

  if (source && Math.abs(processed.durationSeconds - source.durationSeconds) > 0.001) {
    defects.push({
      code: 'DURATION_CHANGED',
      detail: `${source.durationSeconds.toFixed(4)}s -> ${processed.durationSeconds.toFixed(4)}s`,
    });
  }

  if (processed.technical.stereoCorrelation !== null && processed.technical.stereoCorrelation < -0.2) {
    defects.push({
      code: 'PHASE_RISK',
      detail: `stereo correlation ${processed.technical.stereoCorrelation.toFixed(3)} — mono compatibility at risk`,
    });
  }

  return defects;
}

module.exports = {
  measureFile,
  diffAgainstSource,
  technicalDefects,
  loudness,
  spectralBalance,
  averageSpectrum,
  bandPower,
  transientDensity,
  macroDynamicsDb,
  stereoCorrelation,
  crestFactorDb,
  samplePeakDbfs,
  rmsDbfs,
  clippingRuns,
  dcOffset,
  toMono,
  BANDS,
};
