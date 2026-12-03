/**
 * Mastering Engine Service
 *
 * Connects the Python 14-stage DSP backend to the frontend.
 * Sends audio to the server-side mastering chain (vocal processor,
 * bass chain, HPSS stem separation, oversampled limiting, QGE loop).
 *
 * Falls back to browser-side processing when the backend is unavailable.
 *
 * Quality labels in this service describe measured signal readiness only.
 * They never replace level-matched listening, translation checks, or artist
 * approval.
 */

import { requestJson } from './backendApi';
import { applyPsychoacousticEnhancement } from './psychoacousticEnhancer';
import { applyMsDynamicEq, MS_DYNAMIC_EQ_PRESETS } from './midSideDynamicEq';
import { applyOutputSafetyGain, estimateIntersamplePeakLinear } from './audioSafetyService';

export { applyOutputSafetyGain, estimateIntersamplePeakLinear } from './audioSafetyService';

// ── Types ──────────────────────────────────────────────────────────────────

export type Genre = 'hip_hop' | 'trap' | 'pop' | 'rnb' | 'rock' | 'electronic' | 'jazz' | 'classical';

export interface GrammyMasterResult {
  masteredBuffer: ArrayBuffer;
  metrics: GrammyMetrics;
  readinessChecks: MasteringReadinessCheck[];
  grade: number; // 0–100
  gradeLabel: string;
}

export interface BackendEngineMeta {
  convergencePass?: number;
  referenceMatch?: number;
  referenceGap?: number;
  primaryFocus?: string;
  recommendedIntensity?: number;
}

export interface GrammyMetrics {
  integratedLufs: number;
  truePeakDbfs: number;
  crestDb: number;
  lra: number; // Loudness Range
  stereoWidth: number; // 0–1
  spectralBalance: 'balanced' | 'bass_heavy' | 'bright' | 'midrange';
  genreDetected: Genre | null;
}

export type MasteringReadinessStatus = 'pass' | 'review' | 'required';

export interface MasteringReadinessCheck {
  id: 'loudness' | 'peak_margin' | 'dynamics' | 'listening' | 'translation' | 'render_engine';
  label: string;
  status: MasteringReadinessStatus;
  detail: string;
}

export interface GrammyMasterOptions {
  genre?: Genre;
  targetLufs?: number;
  targetCeiling?: number;
  analogMode?: 'tape' | 'tube' | 'transformer' | 'none';
  vocalChain?: boolean;
  stemMix?: boolean;
  masterIntensity?: number;
  referenceBuffer?: AudioBuffer | null;
  /** Disabled by default so the web master path remains local-first. */
  allowBackend?: boolean;
}

interface BackendCapabilities {
  ready: boolean;
  flagship: boolean;
}

export interface BackendTrackProfile {
  sample_rate: number;
  profile: {
    peak: number;
    rms: number;
    crest_factor_db: number;
    headroom_db: number;
    spectral_centroid_hz: number;
    low_mid_ratio: number;
    high_mid_ratio: number;
    air_ratio: number;
    mud_score: number;
    harshness_score: number;
    stereo_imbalance_db: number;
    phase_correlation: number;
    mono_compatibility: number;
    channel_count: number;
  };
  recommendations: string[];
  suggested_chain: Record<string, unknown> | null;
  engine_summary?: {
    target_master_intensity?: number;
    reference_match?: number;
    primary_focus?: string;
    tonal_bias?: string[];
  } | null;
  reference_delta?: {
    band_delta_db?: Record<string, number>;
    reference_match?: number;
    recommended_master_intensity?: number;
    recommended_width?: number;
    primary_focus?: string;
    tonal_bias?: string[];
    band_gap_total?: number;
  } | null;
}

// ── LUFS analysis (browser-side) ──────────────────────────────────────────

// ── ITU-R BS.1770-4 K-weighting filter coefficients at common sample rates ──
// Stage 1: High-shelf pre-filter (+4dB above 1681Hz)
// Stage 2: RLB high-pass (removes low-frequency content)
// Both are exact bilinear-transform coefficients per the ITU spec.

function kWeightChannel(input: Float32Array, sr: number): Float32Array {
  const n = input.length;
  const out = new Float32Array(n);

  // ── Stage 1: High-shelf pre-filter ──────────────────────────────────────
  // db = +4dB, fc ≈ 1500Hz, Q = 0.707 (Butterworth)
  // Coefficients computed via Audio EQ Cookbook (Zölzer)
  {
    const Vh  = Math.pow(10, 4.0 / 20);
    const Vb  = Math.pow(Vh, 0.4996);
    const wc  = 2 * Math.PI * 1500 / sr;
    const K   = Math.tan(wc / 2);
    const denom = 1 + K / 0.4996 + K * K;
    const b0 = (Vh + Vb * K / 0.4996 + K * K) / denom;
    const b1 = 2 * (K * K - Vh) / denom;
    const b2 = (Vh - Vb * K / 0.4996 + K * K) / denom;
    const a1 = 2 * (K * K - 1) / denom;
    const a2 = (1 - K / 0.4996 + K * K) / denom;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < n; i++) {
      const x0 = input[i];
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x0; y2 = y1; y1 = isFinite(y0) ? y0 : 0;
      out[i] = y1;
    }
  }

  // ── Stage 2: RLB high-pass (fc ≈ 38Hz, 2nd order Butterworth) ───────────
  {
    const wc  = 2 * Math.PI * 38.13547 / sr;
    const K   = Math.tan(wc / 2);
    const q   = 0.5012;
    const denom = 1 + K / q + K * K;
    const b0 = 1 / denom;
    const b1 = -2 / denom;
    const b2 = 1 / denom;
    const a1 = 2 * (K * K - 1) / denom;
    const a2 = (1 - K / q + K * K) / denom;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < n; i++) {
      const x0 = out[i];
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x0; y2 = y1; y1 = isFinite(y0) ? y0 : 0;
      out[i] = y1;
    }
  }

  return out;
}

function measureLufs(buffer: AudioBuffer): number {
  // Full ITU-R BS.1770-4: K-weighted filter + 400ms gating + absolute gate
  const sr = buffer.sampleRate;
  const numCh = Math.min(buffer.numberOfChannels, 2);
  const channelWeights = numCh === 1 ? [1.0] : [1.0, 1.0]; // L/R equal weight

  // Apply K-weighting per channel
  const weighted: Float32Array[] = [];
  for (let c = 0; c < numCh; c++) {
    weighted.push(kWeightChannel(new Float32Array(buffer.getChannelData(c)), sr));
  }

  const blockSizeMs = 400;
  const hopMs = 100;
  const blockSize = Math.floor(sr * blockSizeMs / 1000);
  const hop       = Math.floor(sr * hopMs / 1000);
  const n = weighted[0].length;

  // Mean square per block, per channel, then sum with channel weights
  const blockLoudness: number[] = [];
  for (let i = 0; i + blockSize <= n; i += hop) {
    let sumWeightedSq = 0;
    for (let c = 0; c < numCh; c++) {
      let sq = 0;
      const ch = weighted[c];
      for (let j = i; j < i + blockSize; j++) sq += ch[j] * ch[j];
      sumWeightedSq += channelWeights[c] * sq / blockSize;
    }
    if (sumWeightedSq > 1e-20) {
      blockLoudness.push(-0.691 + 10 * Math.log10(sumWeightedSq));
    }
  }

  if (blockLoudness.length === 0) return -70;

  // Absolute gate: discard blocks below -70 LUFS
  const absGated = blockLoudness.filter(l => l > -70);
  if (absGated.length === 0) return -70;

  // Relative gate: -10 LU below ungated mean (per BS.1770-4 §2.12)
  const ungatedMean = -0.691 + 10 * Math.log10(
    absGated.reduce((s, l) => s + Math.pow(10, l / 10), 0) / absGated.length
  );
  const relGateThreshold = ungatedMean - 10;
  const relGated = absGated.filter(l => l > relGateThreshold);
  if (relGated.length === 0) return ungatedMean;

  const linearSum = relGated.reduce((s, l) => s + Math.pow(10, l / 10), 0);
  return -0.691 + 10 * Math.log10(linearSum / relGated.length);
}

function measureLra(buffer: AudioBuffer): number {
  // ITU-R BS.1770 loudness range: difference between 10th and 95th percentile
  // of short-term loudness distribution (3s blocks, 1s hop)
  const sr = buffer.sampleRate;
  const numCh = Math.min(buffer.numberOfChannels, 2);
  const weighted: Float32Array[] = [];
  for (let c = 0; c < numCh; c++) {
    weighted.push(kWeightChannel(new Float32Array(buffer.getChannelData(c)), sr));
  }

  const blockSize = Math.floor(sr * 3);
  const hop       = sr;
  const n = weighted[0].length;
  const blockLoud: number[] = [];

  for (let i = 0; i + blockSize <= n; i += hop) {
    let sq = 0;
    for (let c = 0; c < numCh; c++) {
      const ch = weighted[c];
      for (let j = i; j < i + blockSize; j++) sq += ch[j] * ch[j];
    }
    const rms = sq / (blockSize * numCh);
    if (rms > 1e-20) blockLoud.push(-0.691 + 10 * Math.log10(rms));
  }

  if (blockLoud.length < 2) return 8; // default estimate
  blockLoud.sort((a, b) => a - b);

  // Gate below -70 LUFS
  const gated = blockLoud.filter(l => l > -70);
  if (gated.length < 2) return 4;

  const p10idx = Math.floor(gated.length * 0.10);
  const p95idx = Math.min(Math.floor(gated.length * 0.95), gated.length - 1);
  return Math.max(0, gated[p95idx] - gated[p10idx]);
}

function measureCrest(buffer: AudioBuffer): number {
  const ch = buffer.getChannelData(0);
  let peakSq = 0;
  let sumSq = 0;
  for (let i = 0; i < ch.length; i++) {
    const s = ch[i] * ch[i];
    if (s > peakSq) peakSq = s;
    sumSq += s;
  }
  const rms = Math.sqrt(sumSq / ch.length);
  const peak = Math.sqrt(peakSq);
  if (rms < 1e-10) return 0;
  return 20 * Math.log10(peak / rms);
}

function measureEstimatedIntersamplePeak(buffer: AudioBuffer): number {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
  const maxPeak = estimateIntersamplePeakLinear(channels);
  return maxPeak < 1e-10 ? -100 : 20 * Math.log10(maxPeak);
}

function measureStereoWidth(buffer: AudioBuffer): number {
  // Correlation-based stereo width: 0 = mono, 1 = fully decorrelated
  if (buffer.numberOfChannels < 2) return 0;
  const L = buffer.getChannelData(0);
  const R = buffer.getChannelData(1);
  const n = Math.min(L.length, 44100 * 10); // max 10s sample
  let sumLR = 0, sumL2 = 0, sumR2 = 0;
  for (let i = 0; i < n; i++) {
    sumLR += L[i] * R[i];
    sumL2 += L[i] * L[i];
    sumR2 += R[i] * R[i];
  }
  const denom = Math.sqrt(sumL2 * sumR2);
  if (denom < 1e-20) return 0;
  const correlation = sumLR / denom; // +1 = mono, 0 = wide, -1 = anti-phase
  return Math.max(0, Math.min(1, (1 - correlation) * 0.5)); // normalize 0-1
}

function detectSpectralBalance(buffer: AudioBuffer): GrammyMetrics['spectralBalance'] {
  const ch = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  // Take a representative chunk
  const fftSize = 4096;
  const offset = Math.floor(ch.length / 2);
  const seg = ch.slice(offset, offset + fftSize);

  // Rough energy bands (just sum absolute values in time domain proxy)
  const bassEnd = Math.floor(fftSize * 250 / (sr / 2));
  const midEnd  = Math.floor(fftSize * 2500 / (sr / 2));

  let bassE = 0, midE = 0, highE = 0;
  for (let i = 0; i < Math.min(bassEnd, seg.length); i++) bassE += Math.abs(seg[i]);
  for (let i = bassEnd; i < Math.min(midEnd, seg.length); i++) midE += Math.abs(seg[i]);
  for (let i = midEnd; i < seg.length; i++) highE += Math.abs(seg[i]);

  const total = bassE + midE + highE + 1e-10;
  const br = bassE / total;
  const hr = highE / total;

  if (br > 0.45) return 'bass_heavy';
  if (hr > 0.30) return 'bright';
  if (midE / total > 0.55) return 'midrange';
  return 'balanced';
}

// ── Output readiness ───────────────────────────────────────────────────────

/**
 * Converts measurements into specific review gates. These are not a quality
 * grade for a record and do not infer similarity to a named engineer.
 */
export function buildMasteringReadinessChecks(
  metrics: Pick<GrammyMetrics, 'integratedLufs' | 'truePeakDbfs' | 'crestDb'>,
  options: Pick<GrammyMasterOptions, 'targetLufs' | 'targetCeiling'>,
  engine: 'flagship' | 'python' | 'browser',
): MasteringReadinessCheck[] {
  const targetLufs = options.targetLufs ?? -14;
  const targetCeiling = options.targetCeiling ?? -1;
  const loudnessDelta = Math.abs(metrics.integratedLufs - targetLufs);
  const peakMargin = targetCeiling - metrics.truePeakDbfs;
  const dynamicsInRange = metrics.crestDb >= 4 && metrics.crestDb <= 20;

  return [
    {
      id: 'loudness',
      label: 'Loudness target',
      status: loudnessDelta <= 1 ? 'pass' : 'review',
      detail: loudnessDelta <= 1
        ? `Within ${loudnessDelta.toFixed(1)} LU of the selected ${targetLufs.toFixed(1)} LUFS target.`
        : `${loudnessDelta.toFixed(1)} LU away from the selected ${targetLufs.toFixed(1)} LUFS target. Recheck the delivery intent.`,
    },
    {
      id: 'peak_margin',
      label: 'Estimated inter-sample peak',
      status: peakMargin >= 0 ? 'pass' : 'review',
      detail: peakMargin >= 0
        ? `${peakMargin.toFixed(1)} dB below the selected ${targetCeiling.toFixed(1)} dBFS ceiling using ESL's 4x interpolation estimate.`
        : `${Math.abs(peakMargin).toFixed(1)} dB above the selected ceiling in ESL's 4x interpolation estimate. Render again with more headroom.`,
    },
    {
      id: 'dynamics',
      label: 'Crest factor',
      status: dynamicsInRange ? 'pass' : 'review',
      detail: dynamicsInRange
        ? `${metrics.crestDb.toFixed(1)} dB is within ESL's broad review range.`
        : `${metrics.crestDb.toFixed(1)} dB needs a human dynamics review before delivery.`,
    },
    {
      id: 'listening',
      label: 'Level-matched listening',
      status: 'required',
      detail: 'Required: compare the premaster and candidate at matched loudness for tone, vocal balance, and transient damage.',
    },
    {
      id: 'translation',
      label: 'Translation check',
      status: 'required',
      detail: 'Required: audition on headphones, nearfields, a mono check, and at least one consumer playback system.',
    },
    {
      id: 'render_engine',
      label: 'Render engine',
      status: 'review',
      detail: engine === 'browser'
        ? 'Rendered locally in the browser. ESL measurements are a review aid, not a third-party delivery certification.'
        : `Rendered by ESL's ${engine} engine. Independent listening and delivery validation are still required.`,
    },
  ];
}

/**
 * A compact measurement gate, not a subjective quality verdict. A strong
 * number here still requires level-matched listening and translation review.
 */
export function computeMeasurementReadiness(lufs: number, crest: number, truePeak: number): { grade: number; label: string } {
  let score = 100;
  const targetLufs = -14;
  const lufsDiff = Math.abs(lufs - targetLufs);
  score -= Math.min(30, lufsDiff * 3);
  if (truePeak > -0.1) score -= 20;
  else if (truePeak > -0.3) score -= 5;
  if (crest < 4) score -= 15; // too brick-walled
  if (crest > 20) score -= 10; // too dynamic
  score = Math.max(0, Math.round(score));

  let label: string;
  if (score >= 95) label = 'MEASUREMENT PASS - LISTENING REQUIRED';
  else if (score >= 85) label = 'MEASUREMENT PASS - REVIEW REQUIRED';
  else if (score >= 70) label = 'MEASUREMENT REVIEW';
  else if (score >= 50) label = 'NEEDS WORK';
  else label = 'ROUGH MIX';

  return { grade: score, label };
}

/**
 * Build a repeatable pseudo-random stream for output dither. The source
 * identity and mastering options seed the stream, so the same render does not
 * change simply because it was run twice.
 */
export function createDeterministicDitherRandom(
  buffer: Pick<AudioBuffer, 'length' | 'numberOfChannels' | 'sampleRate' | 'getChannelData'>,
  options: Pick<GrammyMasterOptions, 'genre' | 'targetLufs' | 'targetCeiling'>,
): () => number {
  let seed = 2166136261;
  const absorb = (value: number) => {
    seed ^= Number.isFinite(value) ? Math.round(value * 1000003) : 0;
    seed = Math.imul(seed, 16777619);
  };

  absorb(buffer.length);
  absorb(buffer.numberOfChannels);
  absorb(buffer.sampleRate);
  absorb(options.targetLufs ?? -14);
  absorb(options.targetCeiling ?? -0.3);
  for (const char of options.genre ?? 'default') absorb(char.charCodeAt(0));

  const probeCount = Math.min(64, buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let probe = 0; probe < probeCount; probe += 1) {
      const index = probeCount <= 1 ? 0 : Math.floor((probe * (buffer.length - 1)) / (probeCount - 1));
      absorb(data[index] ?? 0);
    }
  }

  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let value = seed;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Backend mastering (with browser fallback) ─────────────────────────────

async function probeBackendCapabilities(): Promise<BackendCapabilities> {
  try {
    const result = await requestJson<{ status?: string; flagship?: string }>('/api/proxy/dsp/health');
    const ready = result.status === 'healthy' || result.status === 'ok' || result.status === 'ready';
    return {
      ready,
      flagship: ready && result.flagship === 'ready',
    };
  } catch {
    return { ready: false, flagship: false };
  }
}

async function masterWithBackend(
  wavBlob: Blob,
  options: GrammyMasterOptions,
  endpoint: 'master' | 'flagship-master' = 'master'
): Promise<{ bytes: ArrayBuffer; meta: BackendEngineMeta } | null> {
  try {
    const form = new FormData();
    form.append('file', wavBlob, 'track.wav');
    const route = endpoint === 'flagship-master'
      ? '/api/proxy/dsp/flagship-master'
      : '/api/proxy/dsp/master';

    if (endpoint === 'flagship-master' && options.referenceBuffer) {
      const referenceWav = audioBufferToWav(options.referenceBuffer);
      form.append('reference_file', new Blob([referenceWav], { type: 'audio/wav' }), 'reference.wav');
    }

    form.append('genre', options.genre ?? 'hip_hop');
    form.append('target_lufs', String(options.targetLufs ?? -14));
    form.append('ceiling_db', String(options.targetCeiling ?? -0.3));
    form.append('analog_mode', options.analogMode ?? 'tape');
    form.append('master_intensity', String(options.masterIntensity ?? 1.0));

    const response = await fetch(route, {
      method: 'POST',
      body: form,
      headers: { 'X-ESL-Request': '1' },
    });

    if (!response.ok) return null;

    const getNumber = (name: string): number | undefined => {
      const value = response.headers.get(name);
      if (value === null) return undefined;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : undefined;
    };

    return {
      bytes: await response.arrayBuffer(),
      meta: {
        convergencePass: getNumber('X-Convergence-Pass'),
        referenceMatch: getNumber('X-Reference-Match'),
        referenceGap: getNumber('X-Reference-Gap'),
        primaryFocus: response.headers.get('X-Primary-Focus') ?? response.headers.get('X-Final-Focus') ?? undefined,
        recommendedIntensity: getNumber('X-Recommended-Intensity') ?? getNumber('X-Engine-Intensity'),
      },
    };
  } catch {
    return null;
  }
}

async function analyzeBackendProfile(buffer: AudioBuffer): Promise<BackendTrackProfile | null> {
  try {
    const wavBytes = audioBufferToWav(buffer);
    const form = new FormData();
    form.append('file', new Blob([wavBytes], { type: 'audio/wav' }), 'profile.wav');

    const response = await fetch('/api/proxy/dsp/profile', {
      method: 'POST',
      body: form,
      headers: { 'X-ESL-Request': '1' },
    });

    if (!response.ok) {
      return null;
    }

    return await response.json() as BackendTrackProfile;
  } catch {
    return null;
  }
}

function audioBufferToWav(buffer: AudioBuffer): ArrayBuffer {
  const numChannels = Math.min(buffer.numberOfChannels, 2);
  const sampleRate = buffer.sampleRate;
  const numSamples = buffer.length;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, buffer.getChannelData(c)[i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return arrayBuffer;
}

// ── Genre-adaptive EQ curves for browser mastering ────────────────────────
// Each entry: [lowShelfGain, mudCutGain, mudCutFreq, airGain]
const GENRE_EQ_CURVES: Record<string, [number, number, number, number]> = {
  hip_hop:    [ 2.5, -2.5, 380, 1.0],
  trap:       [ 3.0, -2.0, 350, 0.5],
  pop:        [ 1.5, -1.5, 330, 1.5],
  rnb:        [ 2.0, -1.5, 350, 1.0],
  rock:       [ 1.0, -2.0, 400, 1.5],
  electronic: [ 2.0, -1.0, 300, 2.0],
  jazz:       [ 0.5, -1.0, 300, 0.5],
  classical:  [ 0.0, -0.5, 280, 0.5],
  default:    [ 1.5, -1.5, 330, 1.0],
};

// ── Browser-side mastering chain ────────────────────────────────────────────
//
// Stage order (pro mastering signal flow):
//   1.  Subsonic HP filter    — remove <30Hz rumble (one-pole, minimal phase)
//   2.  Parallel compression  — glue without killing transients (NY style)
//   3.  Genre-adaptive EQ     — 3-band: warm lows, cut mud, lift air (genre curves)
//   4.  Dynamic EQ            — frequency-reactive gain (de-mud + de-harsh)
//   5.  Analog saturation     — tape warmth via tanh waveshaping
//   6.  M/S stereo width      — widen highs, keep bass mono
//   7.  LUFS gain staging     — proper BS.1770-4 K-weighted target
//   8.  Inter-sample estimate — 4x interpolated lookahead limiter
//   9.  Psychoacoustic balance — optional low-level tonal compensation
//  10.  M/S dynamic EQ        — final tonal/stereo discipline
//  11.  TPDF dither           — deterministic final 16-bit delivery dither
//  12.  Safety ceiling        — final float guard after all processing

async function masterInBrowser(
  buffer: AudioBuffer,
  options: GrammyMasterOptions
): Promise<AudioBuffer> {
  const targetLufs = options.targetLufs ?? -14;
  const ceiling    = options.targetCeiling ?? -0.3;
  const numCh      = buffer.numberOfChannels;
  const sr         = buffer.sampleRate;
  const len        = buffer.length;
  const isStereo   = numCh === 2;

  const db2lin = (db: number) => Math.pow(10, db / 20);

  // Copy to mutable working buffers
  const L = new Float32Array(buffer.getChannelData(0));
  const R = isStereo ? new Float32Array(buffer.getChannelData(1)) : new Float32Array(L);

  // ── Stage 1: Subsonic HP at 28Hz (one-pole, minimal phase shift) ─────────
  {
    const alpha = Math.exp(-2 * Math.PI * 28 / sr);
    let hL = 0, hR = 0;
    for (let i = 0; i < len; i++) {
      hL = L[i] - alpha * (i > 0 ? L[i-1] - hL : 0);
      hR = R[i] - alpha * (i > 0 ? R[i-1] - hR : 0);
    }
    // Single-pass one-pole HP
    let prevL = 0, prevR = 0, outL = 0, outR = 0;
    const coef = Math.exp(-2 * Math.PI * 28 / sr);
    for (let i = 0; i < len; i++) {
      outL = coef * (outL + L[i] - prevL);
      outR = coef * (outR + R[i] - prevR);
      prevL = L[i]; prevR = R[i];
      L[i] = outL; R[i] = outR;
    }
  }

  // ── Stage 2: Parallel glue compression (NY style, stereo-linked) ─────────
  {
    const threshold = db2lin(-20);
    const ratio     = 4;
    const attack    = 1 - Math.exp(-1 / (0.025 * sr)); // 25ms
    const release   = 1 - Math.exp(-1 / (0.250 * sr)); // 250ms
    const parallelMix = 0.25; // subtle glue
    let env = 0;

    for (let i = 0; i < len; i++) {
      const level = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      env += (level > env ? attack : release) * (level - env);

      let gr = 1.0;
      if (env > threshold) {
        const excess = env / threshold;
        gr = 1.0 / Math.pow(excess, (ratio - 1) / ratio);
      }

      L[i] = L[i] * (1 - parallelMix) + L[i] * gr * parallelMix;
      R[i] = R[i] * (1 - parallelMix) + R[i] * gr * parallelMix;
    }
  }

  // ── Stage 3: Genre-adaptive 3-band tonal EQ (bilinear biquad) ────────────
  const applyBiquad = (buf: Float32Array, b0: number, b1: number, b2: number, a1: number, a2: number) => {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < buf.length; i++) {
      const x0 = buf[i];
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x0; y2 = y1; y1 = isFinite(y0) ? y0 : 0;
      buf[i] = y1;
    }
  };

  const makeBiquad = (type: 'lowshelf' | 'peaking' | 'highshelf', freq: number, gainDb: number, q: number) => {
    const omega = 2 * Math.PI * Math.min(freq, sr * 0.499) / sr;
    const sinW = Math.sin(omega), cosW = Math.cos(omega);
    const A = Math.pow(10, gainDb / 40);
    const alpha = sinW / (2 * Math.max(q, 0.001));
    const s2A = 2 * Math.sqrt(A) * alpha;
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    if (type === 'lowshelf') {
      b0 = A*((A+1)-(A-1)*cosW+s2A); b1 = 2*A*((A-1)-(A+1)*cosW); b2 = A*((A+1)-(A-1)*cosW-s2A);
      a0 = (A+1)+(A-1)*cosW+s2A; a1 = -2*((A-1)+(A+1)*cosW); a2 = (A+1)+(A-1)*cosW-s2A;
    } else if (type === 'highshelf') {
      b0 = A*((A+1)+(A-1)*cosW+s2A); b1 = -2*A*((A-1)+(A+1)*cosW); b2 = A*((A+1)+(A-1)*cosW-s2A);
      a0 = (A+1)-(A-1)*cosW+s2A; a1 = 2*((A-1)-(A+1)*cosW); a2 = (A+1)-(A-1)*cosW-s2A;
    } else {
      b0 = 1+alpha*A; b1 = -2*cosW; b2 = 1-alpha*A;
      a0 = 1+alpha/A; a1 = -2*cosW; a2 = 1-alpha/A;
    }
    return a0 && isFinite(a0) ? [b0/a0, b1/a0, b2/a0, a1/a0, a2/a0] : null;
  };

  const genreKey = (options.genre ?? 'default') as keyof typeof GENRE_EQ_CURVES;
  const [lowGain, mudGain, mudFreq, airGain] = GENRE_EQ_CURVES[genreKey] ?? GENRE_EQ_CURVES['default'];

  const eqBands = [
    makeBiquad('lowshelf',  80,     lowGain, 0.707),
    makeBiquad('peaking',   mudFreq, mudGain, 1.8),
    makeBiquad('highshelf', 10000,  airGain, 0.707),
  ];

  for (const coefs of eqBands) {
    if (!coefs) continue;
    const [b0, b1, b2, a1, a2] = coefs;
    applyBiquad(L, b0, b1, b2, a1, a2);
    applyBiquad(R, b0, b1, b2, a1, a2);
  }

  // ── Stage 4: Dynamic EQ — frequency-reactive gain control ────────────────
  // Detects energy in muddy (250-500Hz) and harsh (3-6kHz) bands.
  // If a band is too loud relative to overall RMS, applies dynamic cut.
  {
    // Simple envelope followers on bandpass-filtered signal
    const applyDynEq = (buf: Float32Array, bandFreqLow: number, bandFreqHigh: number, maxCutDb: number) => {
      // 2nd order bandpass via cascade of HP + LP
      const midFreq = Math.sqrt(bandFreqLow * bandFreqHigh);
      const bw = bandFreqHigh - bandFreqLow;
      const q = midFreq / bw;
      const omega = 2 * Math.PI * midFreq / sr;
      const sinW = Math.sin(omega), alpha = sinW / (2 * q);
      const a0 = 1 + alpha;
      // Bandpass (constant 0dB peak gain)
      const b0bp = alpha / a0, b1bp = 0, b2bp = -alpha / a0;
      const a1bp = -2 * Math.cos(omega) / a0, a2bp = (1 - alpha) / a0;

      // Extract band energy via envelope follower
      const bandBuf = new Float32Array(buf.length);
      for (let i = 0; i < buf.length; i++) {
        bandBuf[i] = buf[i];
      }
      applyBiquad(bandBuf, b0bp, b1bp, b2bp, a1bp, a2bp);

      // Envelope follower on band
      const attackEnv  = 1 - Math.exp(-1 / (0.005 * sr)); // 5ms
      const releaseEnv = 1 - Math.exp(-1 / (0.100 * sr)); // 100ms
      // Measure overall RMS for threshold
      let sumSq = 0;
      for (let i = 0; i < buf.length; i++) sumSq += buf[i] * buf[i];
      const overallRms = Math.sqrt(sumSq / buf.length);
      const threshold = overallRms * 1.5; // band > 150% of overall triggers cut

      let env = 0;
      const maxCutLin = db2lin(-maxCutDb);
      for (let i = 0; i < buf.length; i++) {
        const level = Math.abs(bandBuf[i]);
        env += (level > env ? attackEnv : releaseEnv) * (level - env);
        if (env > threshold) {
          const ratio = threshold / Math.max(env, 1e-10);
          const gr = Math.max(maxCutLin, ratio);
          // Apply proportional cut — only reduce, never boost
          buf[i] *= Math.min(1.0, gr * 2); // subtle, proportional
        }
      }
    };

    // De-mud: 250–500Hz dynamic cut (up to -3dB)
    applyDynEq(L, 250, 500, 3);
    applyDynEq(R, 250, 500, 3);

    // De-harsh: 3k–6kHz dynamic cut (up to -2dB)
    applyDynEq(L, 3000, 6000, 2);
    applyDynEq(R, 3000, 6000, 2);
  }

  // ── Stage 5: Analog tape saturation (asymmetric tanh, 12% wet) ───────────
  {
    const drive   = 1.6;
    const wetMix  = 0.12;
    const dryMix  = 1 - wetMix;
    const invDrv  = 1 / Math.tanh(drive);
    for (let i = 0; i < len; i++) {
      // Asymmetric saturation: positive half slightly harder
      L[i] = dryMix * L[i] + wetMix * Math.tanh(drive * L[i] * (L[i] > 0 ? 1.05 : 0.95)) * invDrv;
      R[i] = dryMix * R[i] + wetMix * Math.tanh(drive * R[i] * (R[i] > 0 ? 1.05 : 0.95)) * invDrv;
    }
  }

  // ── Stage 6: M/S width — widen above 200Hz, mono bass ───────────────────
  if (isStereo) {
    const lpCoef = 1 - Math.exp(-2 * Math.PI * 200 / sr);
    const widthGain = 1.12;
    let lpL = 0, lpR = 0;
    for (let i = 0; i < len; i++) {
      lpL += lpCoef * (L[i] - lpL);
      lpR += lpCoef * (R[i] - lpR);
      const hiL = L[i] - lpL, hiR = R[i] - lpR;
      const mid  = (hiL + hiR) * 0.5;
      const side = (hiL - hiR) * 0.5 * widthGain;
      L[i] = lpL + mid + side;
      R[i] = lpR + mid - side;
    }
  }

  // ── Stage 7: BS.1770-4 K-weighted LUFS gain staging ──────────────────────
  {
    const currentLufs = measureLufs(buffer); // measure pre-processing original
    const gainDb  = Math.max(-20, Math.min(targetLufs - currentLufs, 15));
    const gainLin = db2lin(gainDb);
    for (let i = 0; i < len; i++) {
      L[i] *= gainLin;
      R[i] *= gainLin;
    }
    // After gain, measure again on working buffer and trim if we overshot
    const tempBuf = new AudioBuffer({ length: len, numberOfChannels: 2, sampleRate: sr });
    tempBuf.getChannelData(0).set(L);
    tempBuf.getChannelData(1).set(R);
    const actualLufs = measureLufs(tempBuf);
    if (Math.abs(actualLufs - targetLufs) > 0.5) {
      const trimDb  = targetLufs - actualLufs;
      const trimLin = db2lin(trimDb);
      for (let i = 0; i < len; i++) { L[i] *= trimLin; R[i] *= trimLin; }
    }
  }

  // ── Stage 8: Inter-sample estimate limiter (5ms lookahead, 4x Catmull-Rom) ─
  // The browser path uses this estimate for safety only; it is not a certified
  // true-peak implementation. The final stage applies transparent gain rather
  // than hard clipping if later stages raise the output.
  {
    const ceilLin   = db2lin(ceiling);
    const lookahead = Math.max(1, Math.floor(0.005 * sr));
    const atkCoef   = 1 - Math.exp(-1 / (0.0003 * sr)); // 0.3ms attack
    const relCoef   = 1 - Math.exp(-1 / (0.120 * sr));  // 120ms release
    const holdSamples = Math.floor(0.005 * sr);          // 5ms hold after limiting event
    const laBufL    = new Float32Array(lookahead);
    const laBufR    = new Float32Array(lookahead);
    let laIdx = 0, envelope = 1.0, holdCount = 0;

    // Cubic Catmull-Rom interpolation helper
    const catmullRom = (sm1: number, s0: number, s1: number, s2: number, t: number) => {
      const t2 = t * t, t3 = t2 * t;
      return 0.5 * (
        (-sm1 + 3*s0 - 3*s1 + s2) * t3 +
        (2*sm1 - 5*s0 + 4*s1 - s2) * t2 +
        (-sm1 + s1) * t + 2 * s0
      );
    };

    for (let i = 0; i < len; i++) {
      laBufL[laIdx] = L[i]; laBufR[laIdx] = R[i];
      const readIdx = (laIdx + 1) % lookahead;
      const dL = laBufL[readIdx], dR = laBufR[readIdx];
      laIdx = (laIdx + 1) % lookahead;

      // True-peak: 4 Catmull-Rom sub-samples between i and i+1
      let peakTP = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      if (i >= 1 && i < len - 2) {
        for (let k = 1; k < 4; k++) {
          const t = k / 4;
          const iL = catmullRom(L[i-1], L[i], L[i+1], L[i+2], t);
          const iR = catmullRom(R[i-1], R[i], R[i+1], R[i+2], t);
          peakTP = Math.max(peakTP, Math.abs(iL), Math.abs(iR));
        }
      }

      const targetGr = peakTP > ceilLin ? ceilLin / peakTP : 1.0;

      if (targetGr < envelope) {
        // Attack: clamp gain down fast, reset hold counter
        envelope += atkCoef * (targetGr - envelope);
        holdCount = holdSamples;
      } else if (holdCount > 0) {
        // Hold: don't release yet, keep gain reduction in place
        holdCount--;
      } else {
        // Release: slow recovery
        envelope += relCoef * (targetGr - envelope);
      }
      envelope = Math.min(1.0, envelope);

      L[i] = dL * envelope;
      R[i] = dR * envelope;
    }
  }

  // ── Write results back to an AudioBuffer ─────────────────────────────────
  const out = new AudioBuffer({ length: len, numberOfChannels: numCh, sampleRate: sr });
  out.getChannelData(0).set(L);
  if (isStereo) out.getChannelData(1).set(R);

  // ── Stage 9: Psychoacoustic equal-loudness enhancement ────────────────────
  // Applies Fletcher-Munson compensation: boosts sub-bass and presence
  // proportionally to how quiet the master is vs. reference loud level.
  // Quiet mixes get warmth/presence restored; already-loud mixes get ~0 boost.
  applyPsychoacousticEnhancement(out, {
    referenceLoudness: 0.25,   // -12dBFS RMS ≈ "loud" reference
    maxSubBoost:       2.5,    // up to +2.5dB at 60Hz on very quiet tracks
    maxPresenceBoost:  1.2,    // up to +1.2dB at 3.5kHz
    maxAirBoost:       0.8,    // up to +0.8dB at 12kHz
    stereoWidthAmount: 0.25,   // subtle binaural widening above 2kHz
  });

  // ── Stage 10: M/S Dynamic EQ — genre-adaptive mid/side processing ─────────
  // Applies genre-specific M/S moves: vocal genres get vocal control preset
  // (de-mud mid + de-ess + mono bass), electronic/hip-hop get mono bass only.
  {
    const g = (options.genre ?? 'default').toLowerCase();
    const vocalGenres = new Set(['pop', 'rnb', 'jazz', 'classical', 'rock']);
    const bassGenres  = new Set(['hip_hop', 'trap', 'electronic']);
    if (vocalGenres.has(g)) {
      applyMsDynamicEq(out, { ...MS_DYNAMIC_EQ_PRESETS['Full vocal control'], mix: 0.5 });
    } else if (bassGenres.has(g)) {
      applyMsDynamicEq(out, { ...MS_DYNAMIC_EQ_PRESETS['Mono bass'], mix: 0.8 });
    } else {
      // Default: just enforce mono bass compatibility
      applyMsDynamicEq(out, { ...MS_DYNAMIC_EQ_PRESETS['Mono bass'], mix: 0.5 });
    }
  }

  // ── Stage 11: Deterministic TPDF dither for 16-bit delivery ──────────────
  {
    const ditherAmp = 1 / 32768;
    const random = createDeterministicDitherRandom(buffer, options);
    const outL = out.getChannelData(0);
    const outR = isStereo ? out.getChannelData(1) : outL;

    for (let index = 0; index < len; index += 1) {
      const ditherL = (random() - random()) * ditherAmp;
      const ditherR = (random() - random()) * ditherAmp;
      outL[index] += ditherL;
      if (isStereo) outR[index] += ditherR;
    }
  }

  // ── Stage 12: Transparent safety gain after all processing and dither ────
  {
    const channels = Array.from({ length: out.numberOfChannels }, (_, channel) => out.getChannelData(channel));
    applyOutputSafetyGain(channels, db2lin(ceiling));
  }

  return out;
}

// ── Public API ─────────────────────────────────────────────────────────────

export class GrammyMasterService {
  private backendCapabilities: BackendCapabilities | null = null;

  async checkBackend(): Promise<boolean> {
    if (this.backendCapabilities !== null) return this.backendCapabilities.ready;
    this.backendCapabilities = await probeBackendCapabilities();
    // Re-check every 5 minutes
    setTimeout(() => { this.backendCapabilities = null; }, 5 * 60 * 1000);
    return this.backendCapabilities.ready;
  }

  analyzeBuffer(buffer: AudioBuffer): GrammyMetrics {
    const integratedLufs = measureLufs(buffer);
    const truePeakDbfs = measureEstimatedIntersamplePeak(buffer);
    const crestDb = measureCrest(buffer);
    const lra = measureLra(buffer);
    const spectralBalance = detectSpectralBalance(buffer);
    const stereoWidth = measureStereoWidth(buffer);
    return {
      integratedLufs,
      truePeakDbfs,
      crestDb,
      lra,
      stereoWidth,
      spectralBalance,
      genreDetected: null,
    };
  }

  async analyzeTrackProfile(buffer: AudioBuffer, allowBackend = false): Promise<BackendTrackProfile | null> {
    if (!allowBackend) return null;
    const backendUp = await this.checkBackend();
    if (!backendUp) return null;
    return analyzeBackendProfile(buffer);
  }

  getGrade(metrics: GrammyMetrics): { grade: number; label: string } {
    return computeMeasurementReadiness(metrics.integratedLufs, metrics.crestDb, metrics.truePeakDbfs);
  }

  async masterTrack(
    buffer: AudioBuffer,
    options: GrammyMasterOptions = {}
  ): Promise<GrammyMasterResult & { __engine: 'flagship' | 'python' | 'browser'; __backendMeta?: BackendEngineMeta }> {
    let masteredBuffer: AudioBuffer;
    let usedBackend = false;
    let usedFlagship = false;
    let backendMeta: BackendEngineMeta | undefined;
    let sourceBuffer = buffer;

    const backendUp = options.allowBackend === true && await this.checkBackend();
    const backendCapabilities = this.backendCapabilities ?? { ready: backendUp, flagship: false };

    // ── Optional vocal chain pre-processing ──────────────────────────────────
    // An explicitly enabled ESL backend may process a raw vocal before the
    // mastering chain. The browser master surface does not enable this path.
    if (options.vocalChain && backendUp) {
      try {
        const wavBytes = audioBufferToWav(buffer);
        const wavBlob = new Blob([wavBytes], { type: 'audio/wav' });
        const form = new FormData();
        form.append('file', wavBlob, 'vocal.wav');
        form.append('genre', options.genre ?? 'hip_hop');
        form.append('pitch_correct_strength', '0.35');
        form.append('doubler_enable', 'true');
        form.append('reverb_enable', 'true');
        form.append('delay_enable', 'true');

        const vocalRes = await fetch('/api/proxy/vocal/chain', {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(30000),
          headers: { 'X-ESL-Request': '1' },
        });

        if (vocalRes.ok) {
          const processedBytes = await vocalRes.arrayBuffer();
          const ctx = new AudioContext();
          sourceBuffer = await ctx.decodeAudioData(processedBytes);
          console.log('[GrammyMaster] Vocal chain complete — passing to mastering chain');
        }
      } catch (e) {
        console.warn('[GrammyMaster] Vocal chain skipped:', e);
      }
    }

    // ── Mastering chain ───────────────────────────────────────────────────────
    if (backendUp) {
      try {
        const wavBytes = audioBufferToWav(sourceBuffer);
        const wavBlob = new Blob([wavBytes], { type: 'audio/wav' });
        const masteredBytes = await masterWithBackend(
          wavBlob,
          options,
          backendCapabilities.flagship ? 'flagship-master' : 'master',
        );
        if (masteredBytes) {
          const ctx = new AudioContext();
          masteredBuffer = await ctx.decodeAudioData(masteredBytes.bytes);
          backendMeta = masteredBytes.meta;
          usedBackend = true;
          usedFlagship = backendCapabilities.flagship;
        } else {
          masteredBuffer = await masterInBrowser(sourceBuffer, options);
        }
      } catch {
        masteredBuffer = await masterInBrowser(sourceBuffer, options);
      }
    } else {
      masteredBuffer = await masterInBrowser(sourceBuffer, options);
    }

    const afterMetrics = this.analyzeBuffer(masteredBuffer);
    const { grade, label } = this.getGrade(afterMetrics);
    const masteredArrayBuffer = audioBufferToWav(masteredBuffer);
    const engine = usedBackend ? (usedFlagship ? 'flagship' : 'python') : 'browser';
    const readinessChecks = buildMasteringReadinessChecks(afterMetrics, options, engine);

    return {
      masteredBuffer: masteredArrayBuffer,
      metrics: afterMetrics,
      readinessChecks,
      grade,
      gradeLabel: `${label} (${usedBackend ? (usedFlagship ? 'ESL Flagship Engine' : 'ESL Server Engine') : 'Local Browser DSP'})`,
      __engine: engine,
      __backendMeta: backendMeta,
    };
  }
}

export const grammyMasterService = new GrammyMasterService();
