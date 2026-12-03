import { describe, expect, test } from 'vitest';
import { applyLookaheadLimiter, masterToTargetLoudness } from '../services/postProcessing';

const SR = 48000;

// Music-like: sustained tone bed + decaying kick hits (crest ~14 dB).
function makeMusic(seconds: number, level: number): Float32Array[] {
  const n = SR * seconds;
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const bed = 0.25 * Math.sin(2 * Math.PI * 220 * t) + 0.15 * Math.sin(2 * Math.PI * 1760 * t + 1);
    const kick = 0.9 * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-(t % 0.5) * 12);
    L[i] = level * (bed + kick);
    R[i] = level * (bed * 0.9 + kick);
  }
  return [L, R];
}

const peakDb = (ch: Float32Array[]) => 20 * Math.log10(Math.max(...ch.map((d) => d.reduce((m, v) => Math.max(m, Math.abs(v)), 0))));
const rmsDb = (ch: Float32Array[]) => {
  let s = 0;
  let c = 0;
  for (const d of ch) {
    for (const v of d) s += v * v;
    c += d.length;
  }
  return 10 * Math.log10(s / c);
};

describe('applyLookaheadLimiter', () => {
  test('never exceeds the ceiling', () => {
    const ch = makeMusic(3, 3.0); // far over full scale
    applyLookaheadLimiter(ch, SR, -1);
    expect(peakDb(ch)).toBeLessThanOrEqual(-1 + 0.001);
  });

  test('does nothing to material already under the ceiling', () => {
    const ch = makeMusic(2, 0.3);
    const before = Float32Array.from(ch[0]);
    applyLookaheadLimiter(ch, SR, -1);
    expect(Array.from(ch[0])).toEqual(Array.from(before));
  });
});

describe('masterToTargetLoudness', () => {
  test('reaches a streaming target without exceeding the ceiling or crushing dynamics', () => {
    const ch = makeMusic(6, 0.2);
    const r = masterToTargetLoudness(ch, SR, -14, -1);
    expect(peakDb(ch)).toBeLessThanOrEqual(-1 + 0.05);
    expect(r.crestDb).toBeGreaterThanOrEqual(8);
    expect(Math.abs(rmsDb(ch) + 2.7 - -14)).toBeLessThan(0.6);
  });

  test('a very loud target stops at the crest floor instead of squashing the track', () => {
    const ch = makeMusic(6, 0.2);
    const r = masterToTargetLoudness(ch, SR, -6, -1);
    expect(peakDb(ch)).toBeLessThanOrEqual(-1 + 0.05);
    expect(r.crestDb).toBeGreaterThanOrEqual(8 - 0.01);
  });
});
