/**
 * Programme loudness and true peak (ITU-R BS.1770-4) as plain functions over channel arrays.
 *
 * The mastering loop needs to measure loudness several times per render. The metering service in
 * lufsMetering.ts runs K-weighting through an OfflineAudioContext, which is async and slow to repeat, so the
 * loop used to estimate loudness as RMS + 2.7 dB. That estimate drifts with the mix: a bass-heavy beat read
 * about 2 LU louder than it really was, so "Finish my song" delivered -12 LUFS when it aimed for -9.5.
 *
 * These functions are the measurement itself, synchronous and time-domain only:
 * - K-weighting: the BS.1770 pre-filter (high shelf) and RLB high-pass, with coefficients derived for any
 *   sample rate from the analog prototypes (at 48 kHz they equal the tables printed in the standard).
 * - Gating: 400 ms blocks, 75% overlap, absolute gate at -70 LUFS, relative gate 10 LU below.
 * - True peak: the band-limited waveform between samples, reconstructed with a long windowed sinc at 8x.
 */

import { computeGatingBlockPowers } from '../lufsMetering';

export interface BiquadCoefficients { b0: number; b1: number; b2: number; a1: number; a2: number }

/** BS.1770 stage 1: the head-related high shelf (+4 dB above ~1.7 kHz). */
export function kWeightingShelf(sampleRate: number): BiquadCoefficients {
  const f0 = 1681.974450955533;
  const gainDb = 3.999843853973347;
  const q = 0.7071752369554196;
  const k = Math.tan((Math.PI * f0) / sampleRate);
  const vh = Math.pow(10, gainDb / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const a0 = 1 + k / q + k * k;
  return {
    b0: (vh + (vb * k) / q + k * k) / a0,
    b1: (2 * (k * k - vh)) / a0,
    b2: (vh - (vb * k) / q + k * k) / a0,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / q + k * k) / a0,
  };
}

/** BS.1770 stage 2: the RLB high-pass (~38 Hz). */
export function kWeightingHighpass(sampleRate: number): BiquadCoefficients {
  const f0 = 38.13547087602444;
  const q = 0.5003270373238773;
  const k = Math.tan((Math.PI * f0) / sampleRate);
  const a0 = 1 + k / q + k * k;
  return { b0: 1, b1: -2, b2: 1, a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q + k * k) / a0 };
}

function runBiquad(input: Float32Array, c: BiquadCoefficients, output: Float32Array): void {
  let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    output[i] = y;
  }
}

/** K-weighted copies of the channels (the inputs are not changed). */
export function kWeight(channels: ReadonlyArray<Float32Array>, sampleRate: number): Float32Array[] {
  const shelf = kWeightingShelf(sampleRate);
  const highpass = kWeightingHighpass(sampleRate);
  return channels.map((data) => {
    const out = new Float32Array(data.length);
    runBiquad(data, shelf, out);
    runBiquad(out, highpass, out);
    return out;
  });
}

const powerToLufs = (p: number) => (p > 0 ? -0.691 + 10 * Math.log10(p) : -Infinity);

/**
 * Same numbers as computeGatingBlockPowers (sum over channels of each 400 ms block's mean square, 100 ms hop),
 * found 4x faster: each 400 ms block is exactly four 100 ms quarters, so every quarter is summed once.
 */
function blockPowersFromQuarters(channels: ReadonlyArray<Float32Array>, frames: number, quarter: number): number[] {
  const quarters = Math.floor(frames / quarter);
  const q = new Float64Array(quarters);
  for (const data of channels) {
    for (let j = 0; j < quarters; j++) {
      let sum = 0;
      const end = (j + 1) * quarter;
      for (let i = j * quarter; i < end; i++) sum += data[i] * data[i];
      q[j] += sum;
    }
  }
  const blocks: number[] = [];
  const block = quarter * 4;
  for (let j = 0; j + 4 <= quarters; j++) blocks.push((q[j] + q[j + 1] + q[j + 2] + q[j + 3]) / block);
  return blocks;
}

/**
 * Integrated loudness in LUFS for mono or stereo (both channels weighted 1).
 * Returns -Infinity for silence or for material shorter than one 400 ms block.
 */
export function integratedLoudness(channels: ReadonlyArray<Float32Array>, sampleRate: number): number {
  const frames = channels[0]?.length ?? 0;
  const block = Math.floor(0.4 * sampleRate);
  const hop = Math.max(1, Math.floor(0.1 * sampleRate));
  if (frames < block || block <= 0) return -Infinity;
  const weighted = kWeight(channels, sampleRate);
  const powers = block === hop * 4
    ? blockPowersFromQuarters(weighted, frames, hop)
    : computeGatingBlockPowers(weighted, frames, block, hop, channels.map(() => 1));
  const absGated = powers.filter((p) => powerToLufs(p) > -70);
  if (absGated.length === 0) return -Infinity;
  const relativeGate = powerToLufs(absGated.reduce((s, p) => s + p, 0) / absGated.length) - 10;
  const gated = absGated.filter((p) => powerToLufs(p) > relativeGate);
  if (gated.length === 0) return -Infinity;
  return powerToLufs(gated.reduce((s, p) => s + p, 0) / gated.length);
}

// ── true peak ──

export type Window = 'hann' | 'blackman';
export interface Interpolator { halfTaps: number; phases: Float64Array[] }

/** Polyphase windowed-sinc interpolator: one kernel per in-between point (1/N, 2/N ... (N-1)/N of a sample). */
export function makeInterpolator(oversample: number, halfTaps: number, window: Window): Interpolator {
  const phases: Float64Array[] = [];
  for (let j = 1; j < oversample; j++) {
    const t = j / oversample;
    const taps = new Float64Array(halfTaps * 2);
    let sum = 0;
    for (let k = 0; k < taps.length; k++) {
      const x = k - (halfTaps - 1) - t; // distance from the interpolation point, in samples
      const sinc = Math.abs(x) < 1e-12 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const w = (x + halfTaps) / (2 * halfTaps);
      const win = window === 'hann'
        ? 0.5 - 0.5 * Math.cos(2 * Math.PI * w)
        : 0.42 - 0.5 * Math.cos(2 * Math.PI * w) + 0.08 * Math.cos(4 * Math.PI * w);
      taps[k] = sinc * win;
      sum += taps[k];
    }
    for (let k = 0; k < taps.length; k++) taps[k] /= sum; // unity gain at DC
    phases.push(taps);
  }
  return { halfTaps, phases };
}

let coarse: Interpolator | null = null;
let fine: Interpolator | null = null;

/** Highest reconstructed point between sample i and i+1. */
export function gapPeak(data: Float32Array, i: number, interp: Interpolator): number {
  const n = data.length;
  let best = 0;
  const start = i - (interp.halfTaps - 1);
  const len = interp.halfTaps * 2;
  if (start >= 0 && start + len <= n) {
    // Away from the ends every tap lands inside the audio, so the bounds check can go. Same sums in the same
    // order as below, so the result is the same to the last bit; this is the hot loop of a loud finish.
    const phases = interp.phases;
    for (let p = 0; p < phases.length; p++) {
      const taps = phases[p];
      let acc = 0;
      for (let k = 0; k < len; k++) acc += data[start + k] * taps[k];
      const abs = Math.abs(acc);
      if (abs > best) best = abs;
    }
    return best;
  }
  for (let p = 0; p < interp.phases.length; p++) {
    const taps = interp.phases[p];
    let acc = 0;
    const base = i - (interp.halfTaps - 1);
    for (let k = 0; k < taps.length; k++) {
      const idx = base + k;
      if (idx >= 0 && idx < n) acc += data[idx] * taps[k];
    }
    const abs = Math.abs(acc);
    if (abs > best) best = abs;
  }
  return best;
}

/**
 * True peak as a linear amplitude: the highest point of the band-limited waveform, sample points included.
 *
 * Two passes keep it fast on full songs. A quick 4x pass (16 taps) finds the loud gaps; an accurate 8x pass
 * (48-tap Blackman sinc) then measures only the gaps that come within 3 dB of the loudest one. Against the
 * exact peak of test signals the result is within about 0.05 dB for music-like material; very bright
 * full-scale content near the top of the audio band can read up to about 0.15 dB low, as any 8x meter does.
 */
export function truePeakLinear(channels: ReadonlyArray<Float32Array>): number {
  coarse ??= makeInterpolator(4, 8, 'hann');
  fine ??= makeInterpolator(8, 24, 'blackman');
  let samplePeak = 0;
  for (const data of channels) {
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > samplePeak) samplePeak = a;
    }
  }
  if (samplePeak === 0) return 0;

  // A band-limited waveform rarely rises more than ~3 dB above both neighbouring samples in real music
  // (a sine at a quarter of the sample rate is that case), so gaps whose neighbours sit more than 6 dB
  // under the sample peak cannot hold the true peak.
  const gapFloor = samplePeak * 0.5;
  let coarseMax = samplePeak;
  for (const data of channels) {
    for (let i = 0; i < data.length - 1; i++) {
      if (Math.abs(data[i]) < gapFloor && Math.abs(data[i + 1]) < gapFloor) continue;
      const g = gapPeak(data, i, coarse);
      if (g > coarseMax) coarseMax = g;
    }
  }

  let truePeak = samplePeak;
  const refineFloor = coarseMax * 0.7; // within 3 dB of the loudest quick estimate
  for (const data of channels) {
    for (let i = 0; i < data.length - 1; i++) {
      if (Math.abs(data[i]) < gapFloor && Math.abs(data[i + 1]) < gapFloor) continue;
      if (gapPeak(data, i, coarse) < refineFloor) continue;
      const g = gapPeak(data, i, fine);
      if (g > truePeak) truePeak = g;
    }
  }
  return truePeak;
}

export const truePeakDb = (channels: ReadonlyArray<Float32Array>): number => {
  const p = truePeakLinear(channels);
  return p > 0 ? 20 * Math.log10(p) : -Infinity;
};
