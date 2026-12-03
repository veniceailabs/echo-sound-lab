import { describe, expect, test } from 'vitest';
import {
  integratedLoudness, kWeightingHighpass, kWeightingShelf, truePeakDb,
} from '../services/dsp/loudness';

const sine = (sr: number, seconds: number, hz: number, amp: number, phase = 0) => {
  const out = new Float32Array(Math.round(sr * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / sr + phase);
  return out;
};

describe('K-weighting filters', () => {
  test('at 48 kHz they match the coefficient tables printed in ITU-R BS.1770-4', () => {
    const shelf = kWeightingShelf(48000);
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 9);
    expect(shelf.b1).toBeCloseTo(-2.69169618940638, 9);
    expect(shelf.b2).toBeCloseTo(1.19839281085285, 9);
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 9);
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 9);
    const hp = kWeightingHighpass(48000);
    expect([hp.b0, hp.b1, hp.b2]).toEqual([1, -2, 1]);
    expect(hp.a1).toBeCloseTo(-1.99004745483398, 9);
    expect(hp.a2).toBeCloseTo(0.99007225036621, 9);
  });
});

describe('integratedLoudness', () => {
  test.each([44100, 48000, 96000])('a 997 Hz sine at -20 dBFS in both channels reads -20.0 LUFS at %i Hz', (sr) => {
    const s = sine(sr, 5, 997, 0.1);
    expect(integratedLoudness([s, s], sr)).toBeCloseTo(-20, 1);
  });

  test('the same sine in one channel reads 3.01 LU quieter', () => {
    const s = sine(48000, 5, 997, 0.1);
    expect(integratedLoudness([s], 48000)).toBeCloseTo(-23.01, 1);
  });

  test('silence and clips shorter than one gating block return -Infinity', () => {
    expect(integratedLoudness([new Float32Array(48000 * 2)], 48000)).toBe(-Infinity);
    expect(integratedLoudness([sine(48000, 0.3, 997, 0.5)], 48000)).toBe(-Infinity);
  });

  test('quiet gaps are gated out, so a pause does not drag the reading down', () => {
    const sr = 48000;
    const tone = sine(sr, 4, 997, 0.1);
    const withGap = new Float32Array(sr * 8);
    withGap.set(tone, 0); // 4 s tone, then 4 s of silence
    // Averaging everything would read ~3 LU lower. Gating drops the silence; only the few blocks that
    // straddle the cut still count, as BS.1770 intends, which costs a fraction of a LU.
    const gated = integratedLoudness([withGap, withGap], sr);
    expect(gated).toBeLessThanOrEqual(-20 + 0.01);
    expect(gated).toBeGreaterThan(-20.3);
  });

  test('bass reads quieter than the same level in the midrange (the high-pass in K-weighting)', () => {
    const sr = 48000;
    const low = sine(sr, 4, 30, 0.1);
    const mid = sine(sr, 4, 997, 0.1);
    expect(integratedLoudness([low, low], sr)).toBeLessThan(integratedLoudness([mid, mid], sr) - 1);
  });
});

describe('truePeakDb', () => {
  test('finds the peak between samples: a quarter-rate sine sampled at 45 degrees reads 3 dB over its samples', () => {
    const s = sine(48000, 0.5, 12000, 0.5, Math.PI / 4);
    // fade in and out: a file that starts or stops mid-wave really does overshoot at the cut, which is not this test
    const fadeN = 2000;
    for (let i = 0; i < fadeN; i++) {
      const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeN);
      s[i] *= g;
      s[s.length - 1 - i] *= g;
    }
    let samplePeak = 0;
    for (const v of s) samplePeak = Math.max(samplePeak, Math.abs(v));
    expect(20 * Math.log10(samplePeak)).toBeCloseTo(-9.03, 1);
    expect(truePeakDb([s])).toBeCloseTo(-6.02, 1);
  });

  test('never reads high, and reads at most 0.06 dB low, against the exact peak of mixed tones', () => {
    let seed = 42;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const sr of [44100, 48000]) {
      for (let trial = 0; trial < 6; trial++) {
        const n = Math.floor(sr * 0.2);
        const parts = Array.from({ length: 5 }, () => ({ f: 40 + rand() * (0.45 * sr - 40), a: 0.05 + rand() * 0.2, ph: rand() * 2 * Math.PI }));
        const fadeN = 1500;
        const fade = (i: number) => (i < fadeN ? 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeN) : i > n - 1 - fadeN ? 0.5 - 0.5 * Math.cos((Math.PI * (n - 1 - i)) / fadeN) : 1);
        const value = (t: number) => fade(t * sr) * parts.reduce((acc, p) => acc + p.a * Math.sin(2 * Math.PI * p.f * t + p.ph), 0);
        const x = new Float32Array(n);
        for (let i = 0; i < n; i++) x[i] = value(i / sr);
        let exact = 0;
        for (let i = 0; i < (n - 1) * 32; i++) exact = Math.max(exact, Math.abs(value(i / (sr * 32))));
        const err = truePeakDb([x]) - 20 * Math.log10(exact);
        expect(err).toBeLessThanOrEqual(0.01);
        expect(err).toBeGreaterThan(-0.06);
      }
    }
  });

  test('silence reads -Infinity', () => {
    expect(truePeakDb([new Float32Array(1000)])).toBe(-Infinity);
  });
});
