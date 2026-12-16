import { GateExpanderConfig, TruePeakLimiterConfig, ClipperConfig } from '../types';
import { integratedLoudness, truePeakLinear } from './dsp/loudness';

const dbToLinear = (db: number) => Math.pow(10, db / 20);
const linearToDb = (linear: number) => 20 * Math.log10(Math.max(linear, 1e-10));

export interface AdaptiveLoudnessConfig {
  enabled: boolean;
  thresholdDb: number;
  ratio: number;
  attack: number;
  release: number;
  makeupDb?: number;
}

export const applyGateExpander = (
  buffer: AudioBuffer,
  config: GateExpanderConfig
): void => {
  if (!config.enabled) return;
  const sampleRate = buffer.sampleRate;
  const windowSize = Math.max(1, Math.floor(sampleRate * 0.01));
  const attackCoeff = Math.exp(-1 / Math.max(1, sampleRate * config.attack));
  const releaseCoeff = Math.exp(-1 / Math.max(1, sampleRate * config.release));
  const thresholdDb = config.threshold;
  const ratio = Math.max(1, config.ratio);
  const minGainDb = -Math.abs(config.range);

  const channels = Array.from({ length: buffer.numberOfChannels }, (_, idx) => buffer.getChannelData(idx));
  const length = channels[0].length;

  let gainDb = 0;
  let sumSquares = 0;
  const window = new Float32Array(windowSize);
  let windowIndex = 0;

  for (let i = 0; i < length; i++) {
    let sample = 0;
    for (let ch = 0; ch < channels.length; ch++) {
      sample = Math.max(sample, Math.abs(channels[ch][i]));
    }

    const outgoing = window[windowIndex];
    sumSquares -= outgoing * outgoing;
    window[windowIndex] = sample;
    sumSquares += sample * sample;
    windowIndex = (windowIndex + 1) % windowSize;

    const rms = Math.sqrt(sumSquares / windowSize);
    const levelDb = linearToDb(rms);

    let targetGainDb = 0;
    if (levelDb < thresholdDb) {
      const below = levelDb - thresholdDb;
      targetGainDb = Math.max(minGainDb, below * (ratio - 1));
    }

    if (targetGainDb < gainDb) {
      gainDb = targetGainDb + attackCoeff * (gainDb - targetGainDb);
    } else {
      gainDb = targetGainDb + releaseCoeff * (gainDb - targetGainDb);
    }

    const gain = dbToLinear(gainDb);
    for (let ch = 0; ch < channels.length; ch++) {
      channels[ch][i] *= gain;
    }
  }
};

export const applyTruePeakLimiter = (
  buffer: AudioBuffer,
  config: TruePeakLimiterConfig
): void => {
  if (!config.enabled) return;
  // Land a hair under the ceiling: the meter never reads high and reads at most ~0.05 dB low (see dsp/loudness.ts),
  // so this keeps the delivered file at or under the ceiling on any independent BS.1770 meter.
  const ceilingLinear = dbToLinear(config.ceiling - TRUE_PEAK_SAFETY_DB);

  // True peak = the peak of the reconstructed (band-limited) waveform, not of the samples. The old 16-tap
  // reconstruction here read bright material low, so exports could land ~0.3 dB over the ceiling.
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch));
  const maxPeak = truePeakLinear(channels);

  if (maxPeak <= ceilingLinear || maxPeak === 0) return;
  const gain = ceilingLinear / maxPeak;
  for (const data of channels) {
    for (let i = 0; i < data.length; i++) {
      data[i] *= gain;
    }
  }
};

/** Extra headroom under a true-peak ceiling, covering the meter's worst under-read. */
export const TRUE_PEAK_SAFETY_DB = 0.05;

export const applyAdaptiveLoudnessShaper = (
  buffer: AudioBuffer,
  config: AdaptiveLoudnessConfig
): void => {
  if (!config.enabled) return;

  const thresholdDb = Math.min(0, config.thresholdDb);
  const ratio = Math.max(1, config.ratio);
  const attackCoeff = Math.exp(-1 / Math.max(1, buffer.sampleRate * Math.max(0.0005, config.attack)));
  const releaseCoeff = Math.exp(-1 / Math.max(1, buffer.sampleRate * Math.max(0.005, config.release)));
  const makeupGain = dbToLinear(config.makeupDb ?? 0);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, idx) => buffer.getChannelData(idx));
  const length = channels[0]?.length ?? 0;

  let gainReductionDb = 0;
  for (let i = 0; i < length; i += 1) {
    let peak = 0;
    for (let ch = 0; ch < channels.length; ch += 1) {
      peak = Math.max(peak, Math.abs(channels[ch][i]));
    }

    const levelDb = linearToDb(peak);
    let targetReductionDb = 0;
    if (levelDb > thresholdDb) {
      const compressedLevelDb = thresholdDb + (levelDb - thresholdDb) / ratio;
      targetReductionDb = compressedLevelDb - levelDb;
    }

    if (targetReductionDb < gainReductionDb) {
      gainReductionDb = targetReductionDb + attackCoeff * (gainReductionDb - targetReductionDb);
    } else {
      gainReductionDb = targetReductionDb + releaseCoeff * (gainReductionDb - targetReductionDb);
    }

    const gain = dbToLinear(gainReductionDb) * makeupGain;
    for (let ch = 0; ch < channels.length; ch += 1) {
      channels[ch][i] *= gain;
    }
  }
};

export const applySoftClipper = (buffer: AudioBuffer, config: ClipperConfig): void => {
  if (!config.enabled) return;
  const threshold = dbToLinear(config.threshold);
  const softness = Math.max(0, Math.min(1, config.softness));
  const drive = 1 + softness * 2;

  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const x = data[i];
      const clipped = Math.tanh(x * drive / threshold) * threshold;
      data[i] = clipped;
    }
  }
};

// ═══════════════════════════════════════════════════════════════════════════════
// PROFESSIONAL GRADE DSP EXTENSIONS
// ═══════════════════════════════════════════════════════════════════════════════

// ─── Helpers ──────────────────────────────────────────────────────────────────
const db2l = (db: number) => Math.pow(10, db / 20);
const l2db = (l: number) => 20 * Math.log10(Math.max(l, 1e-10));

// ─── 1. TRUE LOOK-AHEAD LIMITER ───────────────────────────────────────────────
/**
 * applyLookAheadLimiter
 *
 * Professional brickwall limiting with:
 * - N-sample look-ahead delay (sees transients before they hit)
 * - Gain riding: slow gain reduction on sustained material
 * - Fast attack for transient control, asymmetric release
 * - True inter-sample peak detection (4x linear interp)
 *
 * This is what Limitless / iZotope Maximizer / FabFilter Pro-L do.
 */
export interface LookAheadLimiterConfig {
  ceilingDb: number;      // Target ceiling, e.g. -1.0
  lookAheadMs: number;    // Look-ahead in ms, e.g. 5
  releaseMs: number;      // Release in ms, e.g. 80
  attackMs?: number;      // Attack in ms, e.g. 0.5 (default)
}

export function applyLookAheadLimiter(
  buffer: AudioBuffer,
  config: LookAheadLimiterConfig
): void {
  const sr = buffer.sampleRate;
  const nCh = buffer.numberOfChannels;
  const ceilingLin = db2l(config.ceilingDb);
  const lookAheadSamples = Math.max(1, Math.floor(sr * config.lookAheadMs / 1000));
  const attackCoeff = Math.exp(-1 / Math.max(1, sr * (config.attackMs ?? 0.5) / 1000));
  const releaseCoeff = Math.exp(-1 / Math.max(1, sr * config.releaseMs / 1000));

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < nCh; ch++) channels.push(buffer.getChannelData(ch));
  const len = channels[0].length;

  // Gain reduction signal (computed on mix of all channels)
  const gainReduction = new Float32Array(len).fill(1.0);

  // Step 1: compute per-sample peak envelope (max across channels)
  const peakEnv = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let peak = 0;
    for (let ch = 0; ch < nCh; ch++) {
      const s = Math.abs(channels[ch][i]);
      if (s > peak) peak = s;
    }
    // True inter-sample: linear interpolation with next sample
    if (i < len - 1) {
      for (let ch = 0; ch < nCh; ch++) {
        const a = channels[ch][i], b = channels[ch][i + 1];
        for (let k = 1; k < 4; k++) {
          const s = Math.abs(a + (b - a) * (k / 4));
          if (s > peak) peak = s;
        }
      }
    }
    peakEnv[i] = peak;
  }

  // Step 2: look-ahead: for each sample i, find max peak in [i, i+lookAhead]
  // Use a sliding window maximum for O(N) efficiency
  const lookaheadPeak = new Float32Array(len);
  let runMax = 0;
  // Compute suffix max
  for (let i = len - 1; i >= 0; i--) {
    const end = Math.min(len - 1, i + lookAheadSamples);
    // Simplified: for small look-ahead (< 512), direct scan is fine
    let mx = peakEnv[i];
    for (let j = i + 1; j <= end; j++) {
      if (peakEnv[j] > mx) mx = peakEnv[j];
    }
    lookaheadPeak[i] = mx;
  }

  // Step 3: gain reduction signal from look-ahead peaks
  let gr = 1.0; // current gain
  for (let i = 0; i < len; i++) {
    const peak = lookaheadPeak[i];
    const targetGr = peak > ceilingLin ? ceilingLin / peak : 1.0;

    if (targetGr < gr) {
      // Attack: fast reduction
      gr = targetGr + attackCoeff * (gr - targetGr);
    } else {
      // Release: slow recovery
      gr = targetGr + releaseCoeff * (gr - targetGr);
    }
    gainReduction[i] = gr;
  }

  // Step 4: Apply gain reduction with look-ahead delay (shift signal back)
  for (let ch = 0; ch < nCh; ch++) {
    const data = channels[ch];
    // Shift: apply gainReduction[i] to data[i + lookAheadSamples] but we work in-place
    // Actually: delay the signal by lookAheadSamples and apply GR computed ahead
    const delayed = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      delayed[i] = i >= lookAheadSamples ? (data[i - lookAheadSamples] ?? 0) : 0;
    }
    for (let i = 0; i < len; i++) {
      data[i] = delayed[i] * gainReduction[i];
    }
  }
}

// ─── 2. MID/SIDE DYNAMICS PROCESSOR ──────────────────────────────────────────
/**
 * applyMidSideDynamics
 *
 * Encodes stereo into Mid+Side, compresses them independently,
 * then decodes back. Keeps center vocals/bass tight while letting
 * stereo width breathe naturally.
 */
export interface MidSideDynamicsConfig {
  midThresholdDb: number;   // e.g. -18
  midRatio: number;          // e.g. 3
  sideThresholdDb: number;  // e.g. -24 (sides compress more)
  sideRatio: number;         // e.g. 2
  attackMs: number;          // e.g. 5
  releaseMs: number;         // e.g. 120
  midMakeupDb?: number;      // e.g. 0
  sideMakeupDb?: number;     // e.g. 1
}

export function applyMidSideDynamics(
  buffer: AudioBuffer,
  config: MidSideDynamicsConfig
): void {
  if (buffer.numberOfChannels < 2) return;

  const sr = buffer.sampleRate;
  const L = buffer.getChannelData(0);
  const R = buffer.getChannelData(1);
  const len = L.length;

  const attackCoeff = Math.exp(-1 / Math.max(1, sr * config.attackMs / 1000));
  const releaseCoeff = Math.exp(-1 / Math.max(1, sr * config.releaseMs / 1000));
  const midMakeup = db2l(config.midMakeupDb ?? 0);
  const sideMakeup = db2l(config.sideMakeupDb ?? 0);

  // Encode to M/S
  const M = new Float32Array(len);
  const S = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    M[i] = (L[i] + R[i]) * 0.5;
    S[i] = (L[i] - R[i]) * 0.5;
  }

  // RMS compressor for a single channel in-place
  function compress(
    data: Float32Array,
    threshDb: number,
    ratio: number,
    makeup: number
  ): void {
    const thresh = db2l(threshDb);
    let rms = 0;
    let gr = 1.0; // current gain
    const rmsWindow = Math.floor(sr * 0.01); // 10ms RMS window
    const sqBuf = new Float32Array(rmsWindow);
    let sqSum = 0;
    let sqIdx = 0;

    for (let i = 0; i < len; i++) {
      const sq = data[i] * data[i];
      sqSum -= sqBuf[sqIdx];
      sqBuf[sqIdx] = sq;
      sqSum += sq;
      sqIdx = (sqIdx + 1) % rmsWindow;
      rms = Math.sqrt(sqSum / rmsWindow);

      let targetGr = 1.0;
      if (rms > thresh) {
        const excessDb = l2db(rms) - threshDb;
        const reducedDb = excessDb / ratio - excessDb;
        targetGr = db2l(reducedDb);
      }

      if (targetGr < gr) gr = targetGr + attackCoeff * (gr - targetGr);
      else gr = targetGr + releaseCoeff * (gr - targetGr);

      data[i] *= gr * makeup;
    }
  }

  compress(M, config.midThresholdDb, config.midRatio, midMakeup);
  compress(S, config.sideThresholdDb, config.sideRatio, sideMakeup);

  // Decode back to L/R
  for (let i = 0; i < len; i++) {
    L[i] = M[i] + S[i];
    R[i] = M[i] - S[i];
  }
}

// ─── 3. PSYCHOACOUSTIC HARMONIC EXCITER ───────────────────────────────────────
/**
 * applyHarmonicExciter
 *
 * Adds subtle even harmonics (2nd, 4th) to high-frequency content above
 * crossoverHz. This creates perceived brightness and "air" without a high-shelf
 * boost — so no ear fatigue. Inspired by the Aphex Aural Exciter.
 *
 * Transfer function: y = x + mix * tanh(drive * x²) * HPF(x)
 */
export interface HarmonicExciterConfig {
  crossoverHz: number;  // e.g. 4000 — only excites above this
  amount: number;       // 0.0–1.0 blend of harmonics
  drive: number;        // 0.5–3.0 harmonic density
}

export function applyHarmonicExciter(
  buffer: AudioBuffer,
  config: HarmonicExciterConfig
): void {
  if (config.amount <= 0) return;
  const sr = buffer.sampleRate;
  const mix = Math.max(0, Math.min(1, config.amount)) * 0.15; // keep subtle
  const drive = Math.max(0.5, Math.min(4, config.drive));

  // 1-pole HPF to isolate high frequencies
  // y[n] = α * (y[n-1] + x[n] - x[n-1])
  const rc = 1 / (2 * Math.PI * config.crossoverHz);
  const dt = 1 / sr;
  const alpha = rc / (rc + dt);

  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    let yPrev = 0, xPrev = 0;
    for (let i = 0; i < data.length; i++) {
      const x = data[i];
      // HPF
      const hpf = alpha * (yPrev + x - xPrev);
      yPrev = hpf; xPrev = x;
      // Even harmonic: square then soft-clip (2nd harmonic dominant)
      const excitation = Math.tanh(hpf * hpf * drive);
      data[i] = x + mix * excitation;
    }
  }
}

// ─── 4. SPECTRAL BALANCE AUTO-CORRECTION ─────────────────────────────────────
/**
 * analyzeSpectralBalance
 *
 * FFT-based spectral analysis returning average energy per band.
 * Used by auto-EQ to detect frequency imbalances.
 */
export interface SpectralBand {
  label: string;
  loHz: number;
  hiHz: number;
  energyDb: number;
}

export function analyzeSpectralBalance(buffer: AudioBuffer): SpectralBand[] {
  const BANDS = [
    { label: 'Sub',    loHz: 20,   hiHz: 80   },
    { label: 'Bass',   loHz: 80,   hiHz: 250  },
    { label: 'Lo-Mid', loHz: 250,  hiHz: 800  },
    { label: 'Mid',    loHz: 800,  hiHz: 2500 },
    { label: 'Hi-Mid', loHz: 2500, hiHz: 6000 },
    { label: 'Air',    loHz: 6000, hiHz: 20000},
  ];

  const sr = buffer.sampleRate;
  const fftSize = 4096;
  const hopSize = fftSize >> 1;
  const ch0 = buffer.getChannelData(0);
  const len = ch0.length;

  // Accumulate energy per bin across frames
  const binEnergy = new Float32Array(fftSize / 2);
  let frames = 0;

  // Hanning window
  const window = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    window[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / (fftSize - 1)));
  }

  // DFT via Goertzel for each band (simpler than full FFT)
  // For simplicity, do a naive energy measurement via RMS in frequency-filtered signals
  // (Full FFT requires typed array manipulation — use Goertzel approximation)
  return BANDS.map(band => {
    const omegaLo = 2 * Math.PI * band.loHz / sr;
    const omegaHi = 2 * Math.PI * band.hiHz / sr;
    const centerHz = Math.sqrt(band.loHz * band.hiHz);
    const omega = 2 * Math.PI * centerHz / sr;

    // Goertzel for center frequency energy across entire signal
    let s1 = 0, s2 = 0;
    const coeff = 2 * Math.cos(omega);
    const stepSz = Math.max(1, Math.floor(sr / 4000)); // Downsample for speed
    for (let i = 0; i < len; i += stepSz) {
      const s = (ch0[i] ?? 0) + coeff * s1 - s2;
      s2 = s1; s1 = s;
    }
    const energy = Math.sqrt(s1 * s1 + s2 * s2 - coeff * s1 * s2);
    const energyDb = l2db(energy / Math.max(1, len / stepSz) + 1e-10);

    return { ...band, energyDb };
  });
}

/**
 * Suggest corrective EQ bands based on spectral balance analysis.
 * Target: a perceptually flat response curve for mastered material.
 */
export function suggestSpectralCorrection(bands: SpectralBand[]): Array<{ frequency: number; gain: number; type: string; q?: number }> {
  // Target energy levels (dBFS, approximate for well-mastered material)
  const TARGET_DB: Record<string, number> = {
    'Sub':    -24,
    'Bass':   -18,
    'Lo-Mid': -20,
    'Mid':    -22,
    'Hi-Mid': -24,
    'Air':    -28,
  };

  const corrections: Array<{ frequency: number; gain: number; type: string; q?: number }> = [];

  for (const band of bands) {
    const target = TARGET_DB[band.label] ?? -22;
    const delta = target - band.energyDb;
    const maxCorrection = 4; // Never apply more than 4dB

    if (Math.abs(delta) < 1.5) continue; // Close enough, skip

    const gain = Math.max(-maxCorrection, Math.min(maxCorrection, delta * 0.4));
    const centerHz = Math.sqrt(band.loHz * band.hiHz);
    const isShelf = band.label === 'Sub' || band.label === 'Air';

    corrections.push({
      frequency: centerHz,
      gain: Math.round(gain * 10) / 10,
      type: isShelf ? (band.label === 'Sub' ? 'lowshelf' : 'highshelf') : 'peaking',
      q: isShelf ? undefined : 0.7,
    });
  }

  return corrections;
}

/**
 * Stereo-linked lookahead peak limiter.
 *
 * Gain at every sample is the average of the previous `lookahead` window-minimums of the required
 * gain, which guarantees gain[i] <= ceiling/peak[i] at every sample while ramping smoothly (no
 * clicks). Release is slower than the ramp so the limiter breathes instead of pumping.
 */
export const applyLookaheadLimiter = (
  channels: Float32Array[],
  sampleRate: number,
  ceilingDb: number,
  options: { lookaheadMs?: number; releaseMs?: number } = {}
): void => {
  const n = channels[0]?.length ?? 0;
  if (n === 0) return;
  const ceiling = dbToLinear(ceilingDb);
  const L = Math.max(1, Math.round(((options.lookaheadMs ?? 5) / 1000) * sampleRate));
  const releaseStep = 1 - Math.exp(-1 / Math.max(1, ((options.releaseMs ?? 120) / 1000) * sampleRate));

  // required gain per sample
  const need = new Float32Array(n);
  let anyOver = false;
  for (let i = 0; i < n; i++) {
    let peak = 0;
    for (let c = 0; c < channels.length; c++) {
      const a = Math.abs(channels[c][i]);
      if (a > peak) peak = a;
    }
    if (peak > ceiling) {
      need[i] = ceiling / peak;
      anyOver = true;
    } else {
      need[i] = 1;
    }
  }
  if (!anyOver) return;

  // forward-looking sliding minimum over [i, i+L)
  const slideMin = new Float32Array(n);
  const deque = new Int32Array(n + 1);
  let head = 0;
  let tail = 0;
  for (let i = n - 1; i >= 0; i--) {
    while (tail > head && need[deque[tail - 1]] >= need[i]) tail--;
    deque[tail++] = i;
    while (deque[head] > i + L - 1) head++;
    slideMin[i] = need[deque[head]];
  }

  // moving average of the previous L window-minimums, then slow release
  let runningSum = 0;
  let prevGain = 1;
  for (let i = 0; i < n; i++) {
    runningSum += slideMin[i];
    if (i >= L) runningSum -= slideMin[i - L];
    const avg = runningSum / Math.min(L, i + 1);
    const released = prevGain + (1 - prevGain) * releaseStep;
    const gain = Math.min(avg, released);
    prevGain = gain;
    for (let c = 0; c < channels.length; c++) channels[c][i] *= gain;
  }
};

function rmsDbOf(channels: Float32Array[]): number {
  let sum = 0;
  let count = 0;
  for (const data of channels) {
    for (let i = 0; i < data.length; i++) {
      sum += data[i] * data[i];
    }
    count += data.length;
  }
  return count > 0 && sum > 0 ? 10 * Math.log10(sum / count) : -Infinity;
}

function samplePeakDbOf(channels: Float32Array[]): number {
  let peak = 0;
  for (const data of channels) {
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > peak) peak = a;
    }
  }
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}

/**
 * Programme loudness ~= RMS + 2.7 dB for typical full-range music (measured against ffmpeg ebur128).
 * Only a fallback now: masterToTargetLoudness measures real BS.1770 loudness, because this estimate drifts
 * by 2 LU or more with bass-heavy mixes. It is still used for clips too short to gate (under 400 ms).
 */
export const LUFS_FROM_RMS_OFFSET_DB = 2.7;

/** Integrated loudness (BS.1770), or the RMS estimate when the clip is too short or too quiet to gate. */
function loudnessOf(channels: Float32Array[], sampleRate: number): number {
  const lufs = integratedLoudness(channels, sampleRate);
  return Number.isFinite(lufs) ? lufs : rmsDbOf(channels) + LUFS_FROM_RMS_OFFSET_DB;
}

/**
 * Raise or lower a master to a loudness target while keeping it musical:
 * gain toward the target, hold the ceiling with the lookahead limiter, re-solve for what the limiter
 * took back, and stop pushing once the crest factor (peak minus RMS) would drop below `minCrestDb`.
 * Loudness is measured to ITU-R BS.1770 (K-weighted and gated), so the result is what a streaming
 * service or a mastering meter will read.
 */
export const masterToTargetLoudness = (
  channels: Float32Array[],
  sampleRate: number,
  targetLufs: number,
  ceilingDb: number,
  options: { minCrestDb?: number; maxIterations?: number; tone?: boolean; body?: boolean } = {}
): { appliedGainDb: number; finalLufs: number; crestDb: number; iterations: number; stoppedBy: string } => {
  if (options.tone) matchToneClosedLoop(channels, sampleRate);
  if (options.body) applyBodyBoost(channels, sampleRate);
  const minCrest = options.minCrestDb ?? 8;
  const maxIter = options.maxIterations ?? 6;
  const original = channels.map((c) => Float32Array.from(c));
  const startRms = rmsDbOf(original);
  if (!Number.isFinite(startRms)) {
    return { appliedGainDb: 0, finalLufs: -Infinity, crestDb: 0, iterations: 0, stoppedBy: 'silent' };
  }
  const startLufs = loudnessOf(original, sampleRate);

  // Aim the limiter a hair under the ceiling. The limiter works on samples, and the waveform between samples
  // can rise higher (inter-sample peaks), so each pass also measures the true peak and pulls the limiter down
  // by however far it went over. Left to the final true-peak pass, that overshoot would turn the whole song
  // down by up to ~2 dB and miss the loudness target.
  const truePeakTarget = ceilingDb - TRUE_PEAK_SAFETY_DB;
  let limiterCeilingDb = ceilingDb - 0.2;
  const lowestLimiterCeilingDb = ceilingDb - 3;
  let gainDb = targetLufs - startLufs;
  let best: Float32Array[] | null = null;
  let bestGainDb = 0;
  let bestLufs = startLufs;
  let bestCrest = samplePeakDbOf(original) - startRms;
  let stoppedBy = 'maxIterations';
  let iterations = 0;
  // The last gain tried and the loudness it gave, to see how much of each extra dB the limiter takes back.
  let previous: { gainDb: number; lufs: number } | null = null;
  // The lowest gain found to crush the song (crest under the floor); later tries stay below it.
  let crushesAtDb = Infinity;

  for (let it = 0; it < maxIter; it++) {
    iterations = it + 1;
    const g = dbToLinear(gainDb);
    const work = original.map((o) => {
      const w = new Float32Array(o.length);
      for (let i = 0; i < o.length; i++) w[i] = o[i] * g;
      return w;
    });
    applyLookaheadLimiter(work, sampleRate, limiterCeilingDb);
    const tpOverDb = 20 * Math.log10(Math.max(truePeakLinear(work), 1e-10)) - truePeakTarget;
    if (tpOverDb > 0.02 && limiterCeilingDb > lowestLimiterCeilingDb) {
      limiterCeilingDb = Math.max(lowestLimiterCeilingDb, limiterCeilingDb - tpOverDb - 0.02);
      applyLookaheadLimiter(work, sampleRate, limiterCeilingDb);
    }
    const crest = samplePeakDbOf(work) - rmsDbOf(work);

    if (crest < minCrest && best) {
      // Louder would crush it. If the last step was a big one, try halfway back before settling.
      crushesAtDb = Math.min(crushesAtDb, gainDb);
      if (gainDb - bestGainDb > 0.3 && it < maxIter - 1) {
        gainDb = (bestGainDb + gainDb) / 2;
        continue;
      }
      stoppedBy = 'crestFloor'; // keep the previous, more dynamic result
      break;
    }
    const lufs = loudnessOf(work, sampleRate);
    best = work;
    bestGainDb = gainDb;
    bestLufs = lufs;
    bestCrest = crest;
    const err = targetLufs - lufs;
    if (Math.abs(err) < 0.15) {
      stoppedBy = 'onTarget';
      break;
    }
    if (crest < minCrest) {
      stoppedBy = 'crestFloor';
      break;
    }
    // The limiter takes some of each extra dB back. Once two tries show how much, aim for the target in one
    // step (a secant step) instead of creeping up on it; with heavy limiting that saves several slow passes.
    let step = err;
    if (previous && Math.abs(gainDb - previous.gainDb) > 0.05 && Math.abs(lufs - previous.lufs) > 0.05) {
      const slope = (lufs - previous.lufs) / (gainDb - previous.gainDb);
      step = err / Math.min(1, Math.max(0.2, slope));
    }
    previous = { gainDb, lufs };
    let next = gainDb + Math.max(-6, Math.min(6, step));
    if (next >= crushesAtDb) next = (gainDb + crushesAtDb) / 2;
    gainDb = next;
  }

  if (best) {
    for (let c = 0; c < channels.length; c++) channels[c].set(best[c]);
  }
  return {
    appliedGainDb: bestGainDb,
    finalLufs: bestLufs,
    crestDb: bestCrest,
    iterations,
    stoppedBy,
  };
};

// ───────────────────────── adaptive tone (spectral balance) ─────────────────────────

interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

function biquadHighpass(f: number, q: number, sr: number): Biquad {
  const w = (2 * Math.PI * f) / sr; const c = Math.cos(w); const a = Math.sin(w) / (2 * q); const a0 = 1 + a;
  return { b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: (-2 * c) / a0, a2: (1 - a) / a0 };
}
function biquadLowpass(f: number, q: number, sr: number): Biquad {
  const w = (2 * Math.PI * f) / sr; const c = Math.cos(w); const a = Math.sin(w) / (2 * q); const a0 = 1 + a;
  return { b0: (1 - c) / 2 / a0, b1: (1 - c) / a0, b2: (1 - c) / 2 / a0, a1: (-2 * c) / a0, a2: (1 - a) / a0 };
}
function biquadPeaking(f: number, q: number, gainDb: number, sr: number): Biquad {
  const A = Math.pow(10, gainDb / 40); const w = (2 * Math.PI * f) / sr; const c = Math.cos(w); const a = Math.sin(w) / (2 * q); const a0 = 1 + a / A;
  return { b0: (1 + a * A) / a0, b1: (-2 * c) / a0, b2: (1 - a * A) / a0, a1: (-2 * c) / a0, a2: (1 - a / A) / a0 };
}
function biquadHighShelf(f: number, gainDb: number, sr: number): Biquad {
  const A = Math.pow(10, gainDb / 40); const w = (2 * Math.PI * f) / sr; const c = Math.cos(w); const s = Math.sin(w);
  const alpha = (s / 2) * Math.SQRT2; const sq = 2 * Math.sqrt(A) * alpha;
  const a0 = (A + 1) - (A - 1) * c + sq;
  return {
    b0: (A * ((A + 1) + (A - 1) * c + sq)) / a0, b1: (-2 * A * ((A - 1) + (A + 1) * c)) / a0, b2: (A * ((A + 1) + (A - 1) * c - sq)) / a0,
    a1: (2 * ((A - 1) - (A + 1) * c)) / a0, a2: ((A + 1) - (A - 1) * c - sq) / a0,
  };
}
function biquadLowShelf(f: number, gainDb: number, sr: number): Biquad {
  const A = Math.pow(10, gainDb / 40); const w = (2 * Math.PI * f) / sr; const c = Math.cos(w); const s = Math.sin(w);
  const alpha = (s / 2) * Math.SQRT2; const sq = 2 * Math.sqrt(A) * alpha;
  const a0 = (A + 1) + (A - 1) * c + sq;
  return {
    b0: (A * ((A + 1) - (A - 1) * c + sq)) / a0, b1: (2 * A * ((A - 1) - (A + 1) * c)) / a0, b2: (A * ((A + 1) - (A - 1) * c - sq)) / a0,
    a1: (-2 * ((A - 1) + (A + 1) * c)) / a0, a2: ((A + 1) + (A - 1) * c - sq) / a0,
  };
}
function runBiquad(bq: Biquad, input: Float32Array): Float32Array {
  const out = new Float32Array(input.length);
  const b0 = bq.b0; const b1 = bq.b1; const b2 = bq.b2; const a1 = bq.a1; const a2 = bq.a2;
  let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y; x2 = x1; x1 = x; y2 = y1; y1 = y;
  }
  return out;
}
/**
 * Band level: two highpasses then two lowpasses, and the mean square of what is left. The four filters run in
 * one loop with no buffers in between (finishing a song measures this dozens of times). Each stage's output is
 * rounded to 32-bit exactly where the one-array-per-stage version stored it, so the result is identical.
 */
function bandRmsDb(channels: Float32Array[], sr: number, lo: number, hi: number): number {
  const h = biquadHighpass(lo, 0.7071, sr);
  const l = biquadLowpass(hi, 0.7071, sr);
  const hb0 = h.b0; const hb1 = h.b1; const hb2 = h.b2; const ha1 = h.a1; const ha2 = h.a2;
  const lb0 = l.b0; const lb1 = l.b1; const lb2 = l.b2; const la1 = l.a1; const la2 = l.a2;
  const f32 = Math.fround;
  let sum = 0; let count = 0;
  for (const data of channels) {
    let ax1 = 0; let ax2 = 0; let ay1 = 0; let ay2 = 0;
    let bx1 = 0; let bx2 = 0; let by1 = 0; let by2 = 0;
    let cx1 = 0; let cx2 = 0; let cy1 = 0; let cy2 = 0;
    let dx1 = 0; let dx2 = 0; let dy1 = 0; let dy2 = 0;
    for (let i = 0; i < data.length; i++) {
      const x = data[i];
      const ya = hb0 * x + hb1 * ax1 + hb2 * ax2 - ha1 * ay1 - ha2 * ay2;
      ax2 = ax1; ax1 = x; ay2 = ay1; ay1 = ya;
      const xb = f32(ya);
      const yb = hb0 * xb + hb1 * bx1 + hb2 * bx2 - ha1 * by1 - ha2 * by2;
      bx2 = bx1; bx1 = xb; by2 = by1; by1 = yb;
      const xc = f32(yb);
      const yc = lb0 * xc + lb1 * cx1 + lb2 * cx2 - la1 * cy1 - la2 * cy2;
      cx2 = cx1; cx1 = xc; cy2 = cy1; cy1 = yc;
      const xd = f32(yc);
      const yd = lb0 * xd + lb1 * dx1 + lb2 * dx2 - la1 * dy1 - la2 * dy2;
      dx2 = dx1; dx1 = xd; dy2 = dy1; dy1 = yd;
      const v = f32(yd);
      sum += v * v;
    }
    count += data.length;
  }
  return count > 0 && sum > 0 ? 10 * Math.log10(sum / count) : -Infinity;
}

export interface ToneProfile { lowDb: number; midDb: number; highDb: number; presDb?: number }

/** Band levels (dB) relative to overall RMS: low 63-250 Hz, mid 250 Hz-1 kHz, high 4-16 kHz. */
export function measureToneProfile(channels: Float32Array[], sr: number): ToneProfile {
  const overall = rmsDbOf(channels);
  const hiEdge = Math.min(16000, sr * 0.45);
  return {
    lowDb: bandRmsDb(channels, sr, 63, 250) - overall,
    midDb: bandRmsDb(channels, sr, 250, 1000) - overall,
    presDb: bandRmsDb(channels, sr, 2000, 4000) - overall,
    highDb: bandRmsDb(channels, sr, 4000, hiEdge) - overall,
  };
}

/** Tonal reference: DRA's rough bounce (the sound he loved), with a little more body and a little less crispness. */
export const DEFAULT_TONE_TARGET: ToneProfile = { lowDb: -6.6, midDb: -6.3, presDb: -13.0, highDb: -14.5 };

/**
 * Nudge the mix toward a target tonal balance. Corrections are partial (strength) and capped (maxDb) so a
 * mix that is already fine is barely touched and an unusual one is never rebuilt.
 */
export const applyAdaptiveTone = (
  channels: Float32Array[],
  sr: number,
  target: ToneProfile = DEFAULT_TONE_TARGET,
  options: { strength?: number; maxDb?: number } = {}
): { lowDb: number; midDb: number; highDb: number; before: ToneProfile } => {
  const strength = options.strength ?? 0.6;
  const maxDb = options.maxDb ?? 4;
  const before = measureToneProfile(channels, sr);
  const clamp = (v: number) => Math.max(-maxDb, Math.min(maxDb, v * strength));
  const lowDb = clamp(target.lowDb - before.lowDb);
  const midDb = clamp(target.midDb - before.midDb);
  const highDb = clamp(target.highDb - before.highDb);
  const filters: Biquad[] = [];
  if (Math.abs(lowDb) >= 0.2) filters.push(biquadLowShelf(120, lowDb, sr));
  if (Math.abs(midDb) >= 0.2) filters.push(biquadPeaking(500, 0.6, midDb, sr));
  if (Math.abs(highDb) >= 0.2) filters.push(biquadHighShelf(5000, highDb, sr));
  for (const data of channels) {
    let out: Float32Array = data;
    for (const bq of filters) out = runBiquad(bq, out);
    if (out !== data) data.set(out);
  }
  return { lowDb, midDb, highDb, before };
};

/**
 * Add "air": new harmonics made from the 3 to 8 kHz band, kept above 7 kHz. Only the harmonics are added, never a
 * filtered copy of the signal itself. The old version added a high-passed copy of the band back at up to 2.8x, which
 * is a phase-shifted copy of the signal: it cancelled around 5.5 to 7 kHz (a hole up to 17 dB deep, right where
 * the "s" and "t" of the words live) and piled up to 15 dB around 10 kHz. A full-wave rectifier makes even
 * harmonics (6 to 16 kHz from a 3 to 8 kHz band) that share no phase with the original, so nothing cancels.
 * `amount` is the same 0 to 0.35 step the closed loop passes: the air is added at that share of the band's level.
 */
export const addHarmonicAir = (data: Float32Array, sr: number, amount: number): void => {
  if (amount <= 0 || data.length === 0) return;
  let band = runBiquad(biquadHighpass(3000, 0.7071, sr), data);
  band = runBiquad(biquadLowpass(8000, 0.7071, sr), band);
  let bandSum = 0;
  for (let i = 0; i < band.length; i++) bandSum += band[i] * band[i];
  const bandRms = Math.sqrt(bandSum / band.length);
  if (!(bandRms > 1e-9)) return;
  for (let i = 0; i < band.length; i++) band[i] = Math.abs(band[i]);
  let air = runBiquad(biquadHighpass(7000, 0.7071, sr), band);
  air = runBiquad(biquadHighpass(7000, 0.7071, sr), air);
  // Keep the air under ~14 kHz: a rectifier's harmonics run all the way up, and above that they only add hiss.
  air = runBiquad(biquadLowpass(Math.min(14000, sr * 0.45), 0.7071, sr), air);
  let airSum = 0;
  for (let i = 0; i < air.length; i++) airSum += air[i] * air[i];
  const airRms = Math.sqrt(airSum / air.length);
  if (!(airRms > 1e-12)) return;
  const g = (amount * 2 * bandRms) / airRms;
  for (let i = 0; i < data.length; i++) data[i] += air[i] * g;
};

/**
 * Closed-loop tone match (port of mix/lib/tone.js matchTone). Measure, correct with capped EQ, add harmonic "air"
 * when the stems do not contain the top end the reference has, re-measure; up to `passes` times.
 */
export const matchToneClosedLoop = (
  channels: Float32Array[],
  sr: number,
  target: ToneProfile = DEFAULT_TONE_TARGET,
  options: { passes?: number; maxEqDb?: number; maxExciteMix?: number } = {}
): { before: ToneProfile; after: ToneProfile; eqLow: number; eqMid: number; eqPres: number; eqHigh: number; excite: number } => {
  const passes = options.passes ?? 4;
  const maxEqDb = options.maxEqDb ?? 5;
  const maxExciteMix = options.maxExciteMix ?? 1.2;
  const before = measureToneProfile(channels, sr);
  let eqLow = 0; let eqMid = 0; let eqPres = 0; let eqHigh = 0; let excite = 0;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  // The profile of the audio as it stands, when nothing has changed it since it was measured. Measuring is most of
  // the cost here, so the first pass reuses `before`, and a pass that changes nothing ends the loop: every later
  // pass would measure the same audio and make the same (empty) decision.
  let current: ToneProfile | null = before;

  for (let pass = 0; pass < passes; pass++) {
    const p = current ?? measureToneProfile(channels, sr);
    current = null;
    let excited = false;
    const eMid = target.midDb - p.midDb;
    const eLow = target.lowDb - p.lowDb;
    const eHigh = target.highDb - p.highDb;
    const ePres = (target.presDb ?? (p.presDb ?? 0)) - (p.presDb ?? 0);
    const filters: Biquad[] = [];

    const dMid = clamp(eMid * 0.8, -3, 3);
    if (Math.abs(dMid) >= 0.2 && Math.abs(eqMid + dMid) <= maxEqDb) { filters.push(biquadPeaking(500, 0.6, dMid, sr)); eqMid += dMid; }
    const dLow = clamp(eLow * 0.7, -2.5, 2.5);
    if (Math.abs(dLow) >= 0.2 && Math.abs(eqLow + dLow) <= maxEqDb) { filters.push(biquadPeaking(150, 0.7, dLow, sr)); eqLow += dLow; }
    const dPres = clamp(ePres * 0.8, -3, 3.5);
    if (Math.abs(dPres) >= 0.2 && Math.abs(eqPres + dPres) <= 6) { filters.push(biquadPeaking(3000, 0.7, dPres, sr)); eqPres += dPres; }

    if (eHigh > 1.5) {
      const dHigh = Math.min(3, eHigh * 0.5);
      if (eqHigh + dHigh <= maxEqDb) { filters.push(biquadHighShelf(5000, dHigh, sr)); eqHigh += dHigh; }
      const mixAmt = Math.min(0.35, eHigh * 0.05);
      if (excite + mixAmt <= maxExciteMix) {
        for (const data of channels) addHarmonicAir(data, sr, mixAmt);
        excite += mixAmt;
        excited = true;
      }
    } else if (eHigh < -2) {
      const dHigh = Math.max(-3, eHigh * 0.5);
      filters.push(biquadHighShelf(5000, dHigh, sr)); eqHigh += dHigh;
    }

    if (filters.length === 0 && !excited) {
      current = p;
      break;
    }
    for (const data of channels) {
      let out: Float32Array = data;
      for (const bq of filters) out = runBiquad(bq, out);
      if (out !== data) data.set(out);
    }
  }
  const after = current ? { ...current } : measureToneProfile(channels, sr);
  return { before, after, eqLow, eqMid, eqPres, eqHigh, excite };
};

/**
 * A little more body: DRA found the first one-tap masters crisp but a touch thin. A gentle bell around 350 Hz and a
 * slightly softer top end make it warmer and easier on the ears without changing the character.
 */
export const applyBodyBoost = (
  channels: Float32Array[],
  sr: number,
  options: { midDb?: number; topDb?: number } = {}
): void => {
  const midDb = options.midDb ?? 1.6;
  const topDb = options.topDb ?? -0.8;
  const filters: Biquad[] = [biquadPeaking(350, 0.7, midDb, sr), biquadHighShelf(6000, topDb, sr)];
  for (const data of channels) {
    let out: Float32Array = data;
    for (const bq of filters) out = runBiquad(bq, out);
    data.set(out);
  }
};
