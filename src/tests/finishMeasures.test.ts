import { describe, expect, it } from 'vitest';
import { drValue, loudnessShape, measureSong, stereoShape, thirdOctaveTone, THIRD_OCTAVE_HZ, toneDifference } from '../services/dsp/finishMeasures';
import { highShelf, runBiquad } from '../services/dsp/filters';

const SR = 48000;
const sine = (hz: number, amp: number, seconds: number) =>
  new Float32Array(Math.round(SR * seconds)).map((_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SR));
const noise = (amp: number, seconds: number, seed = 7) => {
  let s = seed;
  return new Float32Array(Math.round(SR * seconds)).map(() => (((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1) * amp);
};

describe('song measures', () => {
  it('reads a steady song as having no loudness range, and a two-level one as their difference', () => {
    const steady = noise(0.2, 30);
    expect(loudnessShape([steady, steady], SR).lra).toBeLessThan(1);
    const twoLevels = noise(0.2, 40).map((v, i) => (i < SR * 20 ? v : v * 10 ** (-10 / 20)));
    expect(loudnessShape([twoLevels, twoLevels], SR).lra).toBeGreaterThan(8);
    expect(loudnessShape([twoLevels, twoLevels], SR).lra).toBeLessThan(11);
  });

  it('reads a full-scale sine as DR0 and gives a punchy song a higher DR than a squashed one', () => {
    const s = sine(1000, 1, 15);
    expect(drValue([s, s], SR)).toBeCloseTo(0, 1);
    const punchy = noise(0.05, 15).map((v, i) => (i % (SR / 2) < 200 ? v * 15 : v));
    const squashed = noise(0.3, 15);
    expect(drValue([punchy, punchy], SR)).toBeGreaterThan(drValue([squashed, squashed], SR) + 3);
  });

  it('tells mono, wide and out-of-phase apart', () => {
    const x = noise(0.2, 4);
    const y = noise(0.2, 4, 99);
    expect(stereoShape([x, x], SR).correlation).toBeCloseTo(1, 5);
    expect(stereoShape([x, x], SR).widthDb).toBe(-Infinity);
    expect(stereoShape([x, x.map((v) => -v)], SR).correlation).toBeCloseTo(-1, 5);
    expect(Math.abs(stereoShape([x, y], SR).correlation)).toBeLessThan(0.05);
  });

  it('finds a brighter tone where it is brighter', () => {
    const x = noise(0.2, 8);
    const brighter = runBiquad(x, highShelf(4000, 6, SR));
    const a = thirdOctaveTone([x, x], SR);
    const b = thirdOctaveTone([brighter, brighter], SR);
    expect(toneDifference(a, a).meanAbsDb).toBe(0);
    const diff = toneDifference(b, a);
    expect(diff.worstHz).toBeGreaterThanOrEqual(5000);
    expect(diff.worstDb).toBeGreaterThan(4);
    expect(a).toHaveLength(THIRD_OCTAVE_HZ.length);
  });

  it('counts clipped runs and reports loudness and peaks', () => {
    const x = sine(100, 0.5, 6);
    for (let i = SR; i < SR + 10; i++) x[i] = 1;
    const m = measureSong([x, x], SR);
    expect(m.clippedRuns).toBe(2); // once per channel
    expect(m.truePeakDb).toBeGreaterThan(-0.5);
    expect(Number.isFinite(m.lufs)).toBe(true);
    expect(m.plrDb).toBeCloseTo(m.truePeakDb - m.lufs, 6);
  });
});
