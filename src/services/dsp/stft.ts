import { fft } from '../stemSeparation/fft';

/**
 * Short-Time Fourier Transform.
 *
 * Replaces an earlier "spectrogram" in AcademyAudioEngine that performed no
 * frequency analysis at all: it located the loudest *time-domain sample* in each
 * block and reported `(sampleIndex / blockSize) * sampleRate` as a frequency.
 * That quantity has no physical meaning — it is a function of where a peak
 * happens to sit inside the block, not of the signal's spectral content — so the
 * resulting numbers were plausible-looking noise.
 *
 * This module performs a real windowed DFT via the existing radix-2 FFT.
 */

export interface StftFrame {
  /** Frame start time in milliseconds. */
  timestamp: number;
  /** Bin centre frequencies in Hz (0 .. Nyquist). */
  frequencies: number[];
  /** Per-bin magnitude, linear, normalised so a full-scale sinusoid reads 1.0. */
  magnitudes: number[];
  /** Peak bin frequency in Hz, parabolically interpolated for sub-bin accuracy. */
  dominantFrequency: number;
}

export interface StftOptions {
  /** Must be a power of two. */
  fftSize?: number;
  /** Samples between successive frame starts. Defaults to fftSize / 4. */
  hopSize?: number;
  /** Cap on emitted frames; analysis stops once reached. */
  maxFrames?: number;
}

/**
 * Periodic Hann window — the correct choice for STFT analysis (the symmetric
 * variant biases bin magnitudes slightly and does not satisfy COLA at 75% overlap).
 */
export function hannWindow(size: number): Float32Array {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / size));
  }
  return w;
}

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

/**
 * Refine a peak's frequency by fitting a parabola through the log-magnitudes of
 * the peak bin and its two neighbours. Without this a 220 Hz tone analysed with a
 * 2048-point FFT at 44.1 kHz can only be reported to the nearest ~21.5 Hz bin.
 */
function interpolatePeak(mags: Float32Array, peak: number): number {
  if (peak <= 0 || peak >= mags.length - 1) return peak;
  const eps = 1e-12;
  const a = Math.log(mags[peak - 1] + eps);
  const b = Math.log(mags[peak] + eps);
  const c = Math.log(mags[peak + 1] + eps);
  const denom = a - 2 * b + c;
  if (Math.abs(denom) < eps) return peak;
  const delta = (0.5 * (a - c)) / denom;
  // A well-formed peak sits within half a bin of its maximum.
  return Math.abs(delta) <= 1 ? peak + delta : peak;
}

/**
 * Compute the STFT of a single channel.
 *
 * Only whole frames are emitted: a trailing partial block is discarded rather
 * than zero-padded, because zero-padding a partial block fabricates a spectrum
 * for audio that was not recorded.
 */
export function computeSpectrogram(
  channelData: Float32Array,
  sampleRate: number,
  options: StftOptions = {},
): StftFrame[] {
  const fftSize = options.fftSize ?? 2048;
  const hopSize = options.hopSize ?? fftSize / 4;
  const maxFrames = options.maxFrames ?? Infinity;

  if (!isPowerOfTwo(fftSize)) {
    throw new Error(`computeSpectrogram: fftSize must be a power of two, received ${fftSize}`);
  }
  if (hopSize <= 0) {
    throw new Error(`computeSpectrogram: hopSize must be positive, received ${hopSize}`);
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error(`computeSpectrogram: sampleRate must be positive, received ${sampleRate}`);
  }
  if (channelData.length < fftSize) return [];

  const window = hannWindow(fftSize);
  // Coherent gain of the Hann window: a full-scale sinusoid concentrates into a
  // bin at sum(w)/2, so normalising by that makes magnitudes directly comparable
  // to signal amplitude rather than dependent on FFT size.
  let windowSum = 0;
  for (let i = 0; i < fftSize; i++) windowSum += window[i];
  const norm = 2 / windowSum;

  const binCount = fftSize / 2 + 1;
  const frequencies = new Array<number>(binCount);
  for (let k = 0; k < binCount; k++) frequencies[k] = (k * sampleRate) / fftSize;

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const mags = new Float32Array(binCount);

  const frames: StftFrame[] = [];

  for (let start = 0; start + fftSize <= channelData.length; start += hopSize) {
    if (frames.length >= maxFrames) break;

    for (let i = 0; i < fftSize; i++) {
      re[i] = channelData[start + i] * window[i];
      im[i] = 0;
    }

    fft(re, im);

    let peakBin = 0;
    let peakMag = -1;
    for (let k = 0; k < binCount; k++) {
      const m = Math.hypot(re[k], im[k]) * norm;
      mags[k] = m;
      if (m > peakMag) {
        peakMag = m;
        peakBin = k;
      }
    }

    // DC and Nyquist are not scaled by the factor-of-two used for the mirrored
    // bins, so undo it for those two.
    mags[0] *= 0.5;
    mags[binCount - 1] *= 0.5;

    const refined = interpolatePeak(mags, peakBin);

    frames.push({
      timestamp: (start / sampleRate) * 1000,
      frequencies,
      magnitudes: Array.from(mags),
      dominantFrequency: (refined * sampleRate) / fftSize,
    });
  }

  return frames;
}

/** Milliseconds between successive frame starts, for SpectrogramData.timeResolution. */
export function frameTimeResolutionMs(sampleRate: number, hopSize: number): number {
  return (hopSize / sampleRate) * 1000;
}
