import type { AudioFingerprint, SpectralBalance } from '../../types';
import { computeSpectrogram } from '../dsp/stft';
import { lufsMeteringService } from '../lufsMetering';

/**
 * Objective fingerprint extraction.
 *
 * This class previously returned a hardcoded literal — `lufs: -11.4`,
 * `stereoWidth: 0.82`, and so on — behind a `setTimeout(300)` that simulated
 * processing time. Every downstream consumer (the engineering council, the
 * objective benchmark suite, the translation laboratory) was therefore reasoning
 * about constants rather than about the user's audio, while presenting the
 * result as measurement.
 *
 * Every value below is now computed from the supplied buffer.
 */

/** Band edges in Hz, matching SpectralBalance. */
const BANDS: Array<{ key: keyof SpectralBalance; lo: number; hi: number }> = [
  { key: 'low', lo: 20, hi: 150 },
  { key: 'lowMid', lo: 150, hi: 500 },
  { key: 'mid', lo: 500, hi: 2000 },
  { key: 'highMid', lo: 2000, hi: 6000 },
  { key: 'high', lo: 6000, hi: 20000 },
];

const FFT_SIZE = 2048;
const HOP_SIZE = FFT_SIZE / 4;
const EPS = 1e-12;

function toDb(linear: number): number {
  return 20 * Math.log10(Math.max(linear, EPS));
}

/** Full-programme RMS in dBFS across all channels. */
function computeRmsDb(buffer: AudioBuffer): number {
  let sumSquares = 0;
  let count = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) sumSquares += data[i] * data[i];
    count += data.length;
  }
  if (count === 0) return -Infinity;
  return toDb(Math.sqrt(sumSquares / count));
}

/**
 * Mid/side energy. `width` is side energy as a fraction of total, mapped so that
 * a mono signal reads 0 and fully decorrelated channels read 1.
 * `correlation` is the standard normalised inter-channel correlation.
 */
function computeStereoMetrics(buffer: AudioBuffer): { width: number; correlation: number } {
  if (buffer.numberOfChannels < 2) return { width: 0, correlation: 1 };

  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  const n = Math.min(left.length, right.length);

  let midEnergy = 0;
  let sideEnergy = 0;
  let sumLR = 0;
  let sumL2 = 0;
  let sumR2 = 0;

  for (let i = 0; i < n; i++) {
    const l = left[i];
    const r = right[i];
    const mid = (l + r) * 0.5;
    const side = (l - r) * 0.5;
    midEnergy += mid * mid;
    sideEnergy += side * side;
    sumLR += l * r;
    sumL2 += l * l;
    sumR2 += r * r;
  }

  const total = midEnergy + sideEnergy;
  // Side fraction is 0 for mono and 0.5 for fully decorrelated channels of equal
  // power, so scale by 2 to land on a 0-1 range.
  const width = total > EPS ? Math.min(1, (sideEnergy / total) * 2) : 0;

  const denom = Math.sqrt(sumL2 * sumR2);
  const correlation = denom > EPS ? sumLR / denom : 1;

  return { width, correlation: Math.max(-1, Math.min(1, correlation)) };
}

/** Average magnitude spectrum across all STFT frames. */
function averageSpectrum(frames: ReturnType<typeof computeSpectrogram>): {
  freqs: number[];
  mags: Float32Array;
} {
  if (frames.length === 0) return { freqs: [], mags: new Float32Array(0) };

  const binCount = frames[0].magnitudes.length;
  const acc = new Float32Array(binCount);
  for (const frame of frames) {
    for (let k = 0; k < binCount; k++) acc[k] += frame.magnitudes[k];
  }
  for (let k = 0; k < binCount; k++) acc[k] /= frames.length;

  return { freqs: frames[0].frequencies, mags: acc };
}

/** Sum of squared magnitude between two frequencies. */
function bandEnergy(freqs: number[], mags: Float32Array, lo: number, hi: number): number {
  let energy = 0;
  for (let k = 0; k < mags.length; k++) {
    const f = freqs[k];
    if (f >= lo && f < hi) energy += mags[k] * mags[k];
  }
  return energy;
}

function computeSpectralBalance(freqs: number[], mags: Float32Array): SpectralBalance {
  const energies = BANDS.map((b) => bandEnergy(freqs, mags, b.lo, b.hi));
  const total = energies.reduce((a, b) => a + b, 0);

  const balance = {} as SpectralBalance;
  BANDS.forEach((b, i) => {
    balance[b.key] = total > EPS ? energies[i] / total : 0;
  });
  return balance;
}

/**
 * Onset detection by spectral flux: the summed positive change in magnitude
 * between consecutive frames, peak-picked against an adaptive threshold.
 */
function computeTransientDensity(
  frames: ReturnType<typeof computeSpectrogram>,
  durationSec: number,
): number {
  if (frames.length < 3 || durationSec <= 0) return 0;

  const flux: number[] = [];
  let magnitudeSum = 0;
  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1].magnitudes;
    const cur = frames[i].magnitudes;
    let sum = 0;
    for (let k = 0; k < cur.length; k++) {
      const diff = cur[k] - prev[k];
      if (diff > 0) sum += diff; // half-wave rectified: onsets only
      magnitudeSum += cur[k];
    }
    flux.push(sum);
  }

  const meanFrameMagnitude = magnitudeSum / flux.length;
  const mean = flux.reduce((a, b) => a + b, 0) / flux.length;
  const variance = flux.reduce((a, b) => a + (b - mean) ** 2, 0) / flux.length;

  // An adaptive threshold alone is not enough. For steady-state material the
  // flux is essentially zero, so `mean + stddev` tracks numerical noise and
  // every ripple reads as an onset — a held sine measured ~18 onsets/second.
  // Requiring the flux to be a meaningful fraction of the frame's own magnitude
  // gives a scale-invariant floor: sustained tones produce none, while genuine
  // note attacks clear it comfortably.
  const relativeFloor = meanFrameMagnitude * 0.05;
  const threshold = Math.max(mean + Math.sqrt(variance), relativeFloor);

  let onsets = 0;
  for (let i = 1; i < flux.length - 1; i++) {
    // Local maximum above threshold.
    if (flux[i] > threshold && flux[i] >= flux[i - 1] && flux[i] > flux[i + 1]) onsets++;
  }

  return onsets / durationSec;
}

/**
 * Spectral masking estimate. For each band, compare its energy against its
 * neighbours: a band far louder than an adjacent one masks it. Reported as the
 * mean normalised dominance across adjacent pairs, 0-1.
 */
function computeMaskingIndicator(freqs: number[], mags: Float32Array): number {
  const energies = BANDS.map((b) => bandEnergy(freqs, mags, b.lo, b.hi));
  const total = energies.reduce((a, b) => a + b, 0);
  if (total <= EPS) return 0;

  let masking = 0;
  let pairs = 0;
  for (let i = 0; i < energies.length - 1; i++) {
    const a = energies[i];
    const b = energies[i + 1];
    const sum = a + b;
    if (sum <= EPS) continue;
    // 0 when the pair is balanced, approaching 1 as one band dominates.
    masking += Math.abs(a - b) / sum;
    pairs++;
  }
  return pairs > 0 ? masking / pairs : 0;
}

/**
 * Low-end translation. A small speaker cannot reproduce 20-60 Hz, but reproduces
 * the fundamental's harmonics at 60-250 Hz, which lets the listener infer it.
 * A mix whose low end is entirely sub-fundamental with no harmonic support
 * disappears on small drivers.
 */
function computeLowEndTranslation(freqs: number[], mags: Float32Array): number {
  const sub = bandEnergy(freqs, mags, 20, 60);
  const harmonic = bandEnergy(freqs, mags, 60, 250);
  const total = sub + harmonic;
  if (total <= EPS) return 1; // no low end to lose
  return harmonic / total;
}

export class AudioFingerprintExtractor {
  /**
   * Measure an audio buffer. All values are computed from the signal; none are
   * assumed, defaulted to a typical value, or simulated.
   */
  public async extractFingerprint(buffer: AudioBuffer): Promise<AudioFingerprint> {
    if (!buffer || buffer.length === 0) {
      throw new Error('extractFingerprint: an audio buffer with at least one sample is required');
    }

    const sampleRate = buffer.sampleRate;
    const durationSec = buffer.length / sampleRate;

    // Analyse channel 0 for spectral content; stereo metrics use both channels.
    const frames = computeSpectrogram(buffer.getChannelData(0), sampleRate, {
      fftSize: FFT_SIZE,
      hopSize: HOP_SIZE,
    });
    const { freqs, mags } = averageSpectrum(frames);

    const [lufs, truePeak] = await Promise.all([
      lufsMeteringService.calculateIntegratedLUFS(buffer),
      lufsMeteringService.calculateTruePeak(buffer),
    ]);

    const { width, correlation } = computeStereoMetrics(buffer);

    // Sibilance: 5-10 kHz energy as a fraction of the whole spectrum.
    const sibilanceEnergy = bandEnergy(freqs, mags, 5000, 10000);
    const totalEnergy = bandEnergy(freqs, mags, 20, 20000);
    const sibilanceIndex = totalEnergy > EPS ? sibilanceEnergy / totalEnergy : 0;

    return {
      lufs,
      rms: computeRmsDb(buffer),
      truePeak,
      spectralBalance: computeSpectralBalance(freqs, mags),
      stereoWidth: width,
      phaseCorrelation: correlation,
      transientDensity: computeTransientDensity(frames, durationSec),
      sibilanceIndex,
      maskingIndicators: computeMaskingIndicator(freqs, mags),
      lowEndTranslationScore: computeLowEndTranslation(freqs, mags),
    };
  }
}

export const fingerprintExtractor = new AudioFingerprintExtractor();
