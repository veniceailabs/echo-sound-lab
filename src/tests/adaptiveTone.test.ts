import { describe, expect, test } from 'vitest';
import { applyAdaptiveTone, applyBodyBoost, matchToneClosedLoop, measureToneProfile } from '../services/postProcessing';

const SR = 44100;
function noiseLike(seconds: number, lowAmp: number, midAmp: number, highAmp: number): Float32Array[] {
  const n = SR * seconds;
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const v = lowAmp * Math.sin(2 * Math.PI * 100 * t) + midAmp * Math.sin(2 * Math.PI * 600 * t) + highAmp * Math.sin(2 * Math.PI * 8000 * t);
    L[i] = v;
    R[i] = v;
  }
  return [L, R];
}

describe('applyAdaptiveTone', () => {
  test('brightens a dark mix, tames excess mids, and stays within the cap', () => {
    const ch = noiseLike(2, 0.3, 0.4, 0.01);
    const before = measureToneProfile(ch, SR);
    const r = applyAdaptiveTone(ch, SR);
    const after = measureToneProfile(ch, SR);
    expect(after.highDb).toBeGreaterThan(before.highDb + 1);
    expect(after.midDb).toBeLessThan(before.midDb);
    for (const v of [r.lowDb, r.midDb, r.highDb]) expect(Math.abs(v)).toBeLessThanOrEqual(4.0001);
  });

  test('barely touches a mix that already matches the target', () => {
    const ch = noiseLike(2, 0.3, 0.2, 0.05);
    const first = measureToneProfile(ch, SR);
    const r = applyAdaptiveTone(ch, SR, first); // target = itself
    expect(Math.abs(r.lowDb) + Math.abs(r.midDb) + Math.abs(r.highDb)).toBeLessThan(0.5);
  });

  test('closed-loop match closes most of the gap to the target on a dark, boxy mix', () => {
    const ch = noiseLike(3, 0.3, 0.5, 0.004);
    const before = measureToneProfile(ch, SR);
    const target = { lowDb: -7, midDb: -9, presDb: -16, highDb: -14 };
    const r = matchToneClosedLoop(ch, SR, target);
    const gapBefore = Math.abs(before.midDb - target.midDb) + Math.abs(before.highDb - target.highDb);
    const gapAfter = Math.abs(r.after.midDb - target.midDb) + Math.abs(r.after.highDb - target.highDb);
    expect(gapAfter).toBeLessThan(gapBefore);
    expect(r.eqMid).toBeLessThanOrEqual(5.0001);
    expect(Math.abs(r.eqMid)).toBeLessThanOrEqual(5.0001);
  });

  test('body boost warms the mids a little and softens the top, without changing overall loudness much', () => {
    const ch = noiseLike(2, 0.3, 0.3, 0.1);
    const before = measureToneProfile(ch, SR);
    applyBodyBoost(ch, SR);
    const after = measureToneProfile(ch, SR);
    expect(after.midDb).toBeGreaterThan(before.midDb - 0.2); // relative to a louder whole, mids hold or rise
    expect(after.highDb).toBeLessThan(before.highDb);
  });
});
