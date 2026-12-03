import { describe, it, expect } from 'vitest';
import { computeSpectrogram, hannWindow, frameTimeResolutionMs } from '../services/dsp/stft';

/**
 * STFT correctness against analytically known signals.
 *
 * These are objective measurements, not smoke tests: each asserts a value that
 * Fourier analysis predicts in advance, so a regression in the transform shows
 * up as a numerical error rather than a missing array.
 */

const SR = 44100;

function tone(freq: number, seconds: number, amp = 1, sampleRate = SR): Float32Array {
  const n = Math.floor(seconds * sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
}

describe('Hann window', () => {
  it('is periodic, not symmetric', () => {
    const w = hannWindow(8);
    expect(w[0]).toBeCloseTo(0, 12);
    // Periodic Hann: w[N/2] is the maximum and equals 1.
    expect(w[4]).toBeCloseTo(1, 12);
    // Symmetric Hann would put a 0 at the final sample; the periodic form does not.
    expect(w[7]).toBeGreaterThan(0);
  });

  it('is symmetric about its midpoint', () => {
    const w = hannWindow(16);
    for (let i = 1; i < 8; i++) {
      expect(w[i]).toBeCloseTo(w[16 - i], 12);
    }
  });
});

describe('computeSpectrogram', () => {
  it('rejects a non-power-of-two FFT size', () => {
    expect(() => computeSpectrogram(tone(440, 0.1), SR, { fftSize: 1000 })).toThrow(/power of two/);
  });

  it('rejects an invalid sample rate', () => {
    expect(() => computeSpectrogram(tone(440, 0.1), 0)).toThrow(/sampleRate/);
  });

  it('returns no frames when the signal is shorter than one FFT block', () => {
    expect(computeSpectrogram(new Float32Array(100), SR, { fftSize: 2048 })).toEqual([]);
  });

  it('produces frames for a signal longer than one block', () => {
    const frames = computeSpectrogram(tone(440, 1.0), SR, { fftSize: 2048, hopSize: 512 });
    expect(frames.length).toBeGreaterThan(0);

    // Whole frames only: floor((N - fftSize) / hop) + 1
    const expected = Math.floor((SR - 2048) / 512) + 1;
    expect(frames.length).toBe(expected);
  });

  it('identifies the frequency of a pure tone to within one bin', () => {
    for (const f of [110, 220, 440, 1000, 4186]) {
      const frames = computeSpectrogram(tone(f, 0.5), SR, { fftSize: 4096, hopSize: 1024 });
      const mid = frames[Math.floor(frames.length / 2)];
      const binHz = SR / 4096;
      expect(
        Math.abs(mid.dominantFrequency - f),
        `dominant frequency for a ${f} Hz tone was ${mid.dominantFrequency.toFixed(2)} Hz`,
      ).toBeLessThan(binHz);
    }
  });

  it('recovers the amplitude of a bin-centred sinusoid to within 1%', () => {
    // On a bin centre there is no scalloping loss, so Hann coherent-gain
    // normalisation must return the true amplitude regardless of FFT size.
    for (const size of [1024, 2048, 4096]) {
      const binHz = SR / size;
      const freq = binHz * Math.round(1000 / binHz); // nearest exact bin centre
      const frames = computeSpectrogram(tone(freq, 0.5, 1.0), SR, { fftSize: size, hopSize: size / 4 });
      const mid = frames[Math.floor(frames.length / 2)];
      const peak = Math.max(...mid.magnitudes);
      expect(peak, `peak magnitude at fftSize=${size}, f=${freq.toFixed(2)} Hz`).toBeGreaterThan(0.99);
      expect(peak, `peak magnitude at fftSize=${size}, f=${freq.toFixed(2)} Hz`).toBeLessThan(1.01);
    }
  });

  it('keeps off-bin scalloping loss within the Hann theoretical bound', () => {
    // A tone exactly between two bins suffers maximum scalloping loss. For a Hann
    // window the asymptotic bound is 1.42 dB. Measured loss lands a few
    // thousandths of a dB beyond it because the analytic figure assumes infinite
    // length and exact arithmetic, while this is a finite block in float32; the
    // 0.05 dB allowance below covers that and nothing more. Any real windowing or
    // normalisation regression misses by whole dB, so this stays a strict check.
    const MAX_LOSS_DB = 1.42 + 0.05;

    for (const size of [1024, 2048, 4096]) {
      const binHz = SR / size;
      const freq = binHz * (Math.round(1000 / binHz) + 0.5); // worst case: half-bin offset
      const frames = computeSpectrogram(tone(freq, 0.5, 1.0), SR, { fftSize: size, hopSize: size / 4 });
      const peak = Math.max(...frames[Math.floor(frames.length / 2)].magnitudes);
      const lossDb = -20 * Math.log10(peak);

      expect(lossDb, `scalloping loss at fftSize=${size} was ${lossDb.toFixed(3)} dB`)
        .toBeLessThan(MAX_LOSS_DB);
      // It must actually exhibit the loss — if this were ~0 dB the tone would not
      // be sitting half a bin off and the test would prove nothing.
      expect(lossDb, `expected genuine scalloping loss at fftSize=${size}`).toBeGreaterThan(1.0);
    }
  });

  it('scales magnitude linearly with amplitude', () => {
    const full = computeSpectrogram(tone(1000, 0.3, 1.0), SR, { fftSize: 2048 });
    const half = computeSpectrogram(tone(1000, 0.3, 0.5), SR, { fftSize: 2048 });
    const pf = Math.max(...full[2].magnitudes);
    const ph = Math.max(...half[2].magnitudes);
    expect(ph / pf).toBeCloseTo(0.5, 2);
  });

  it('resolves both components of a two-tone signal', () => {
    // The exact signal the Academy engine test uses: 220 Hz at 0.42 + 440 Hz at 0.14.
    const n = Math.floor(SR * 1.5);
    const data = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      data[i] = Math.sin(2 * Math.PI * 220 * t) * 0.42 + Math.sin(2 * Math.PI * 440 * t) * 0.14;
    }

    const frames = computeSpectrogram(data, SR, { fftSize: 4096, hopSize: 1024 });
    expect(frames.length).toBeGreaterThan(0);

    const mid = frames[Math.floor(frames.length / 2)];
    const binOf = (f: number) => Math.round((f * 4096) / SR);

    const m220 = mid.magnitudes[binOf(220)];
    const m440 = mid.magnitudes[binOf(440)];

    expect(m220).toBeGreaterThan(0.3);
    expect(m440).toBeGreaterThan(0.1);
    // The louder component must dominate.
    expect(m220).toBeGreaterThan(m440);
    expect(mid.dominantFrequency).toBeCloseTo(220, 0);

    // A bin far from either partial must be near silent.
    expect(mid.magnitudes[binOf(3000)]).toBeLessThan(0.01);
  });

  it('reports silence as silence', () => {
    const frames = computeSpectrogram(new Float32Array(SR), SR, { fftSize: 2048 });
    expect(frames.length).toBeGreaterThan(0);
    for (const f of frames) {
      expect(Math.max(...f.magnitudes)).toBeLessThan(1e-6);
    }
  });

  it('never emits NaN or Infinity', () => {
    const frames = computeSpectrogram(tone(440, 0.3), SR, { fftSize: 2048 });
    for (const f of frames) {
      expect(Number.isFinite(f.dominantFrequency)).toBe(true);
      expect(Number.isFinite(f.timestamp)).toBe(true);
      for (const m of f.magnitudes) expect(Number.isFinite(m)).toBe(true);
    }
  });

  it('emits bin centres spanning DC to Nyquist', () => {
    const frames = computeSpectrogram(tone(440, 0.3), SR, { fftSize: 2048 });
    const { frequencies } = frames[0];
    expect(frequencies.length).toBe(2048 / 2 + 1);
    expect(frequencies[0]).toBe(0);
    expect(frequencies[frequencies.length - 1]).toBeCloseTo(SR / 2, 6);
  });

  it('timestamps advance by exactly the hop duration', () => {
    const hopSize = 512;
    const frames = computeSpectrogram(tone(440, 0.5), SR, { fftSize: 2048, hopSize });
    const step = frameTimeResolutionMs(SR, hopSize);
    expect(frames[0].timestamp).toBe(0);
    expect(frames[1].timestamp - frames[0].timestamp).toBeCloseTo(step, 9);
  });

  it('honours maxFrames', () => {
    const frames = computeSpectrogram(tone(440, 5), SR, { fftSize: 2048, maxFrames: 10 });
    expect(frames.length).toBe(10);
  });

  it('tracks a frequency change over time', () => {
    // 220 Hz for the first half, 880 Hz for the second.
    const n = SR;
    const data = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const f = i < n / 2 ? 220 : 880;
      data[i] = Math.sin((2 * Math.PI * f * i) / SR);
    }
    const frames = computeSpectrogram(data, SR, { fftSize: 2048, hopSize: 512 });
    expect(frames[2].dominantFrequency).toBeCloseTo(220, 0);
    expect(frames[frames.length - 3].dominantFrequency).toBeCloseTo(880, 0);
  });
});
