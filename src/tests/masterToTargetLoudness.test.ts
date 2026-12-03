import { describe, expect, test } from 'vitest';
import { applyLookaheadLimiter, applyTruePeakLimiter, masterToTargetLoudness } from '../services/postProcessing';
import { integratedLoudness, truePeakDb } from '../services/dsp/loudness';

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
    // measured the way a streaming service measures it (BS.1770), not estimated from RMS
    expect(Math.abs(integratedLoudness(ch, SR) - -14)).toBeLessThan(0.2);
    expect(Math.abs(r.finalLufs - integratedLoudness(ch, SR))).toBeLessThan(0.01);
  });

  test('a bass-heavy beat lands on target too (the old RMS estimate read these ~2 LU loud)', () => {
    const n = SR * 8;
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const kick = 0.8 * Math.sin(2 * Math.PI * (45 + 80 * Math.exp(-(t % 0.625) * 30)) * (t % 0.625)) * Math.exp(-(t % 0.625) * 7);
      const sub = 0.35 * Math.sin(2 * Math.PI * 41 * t);
      const hat = 0.04 * Math.sin(2 * Math.PI * 7919 * t) * Math.exp(-(t % 0.156) * 60);
      L[i] = 0.25 * (kick + sub + hat);
      R[i] = 0.25 * (kick + sub * 0.95 + hat);
    }
    const before = rmsDb([L, R]) + 2.7 - integratedLoudness([L, R], SR);
    expect(before).toBeGreaterThan(1); // the estimate this replaced was more than 1 LU off on this beat
    masterToTargetLoudness([L, R], SR, -14, -1);
    expect(Math.abs(integratedLoudness([L, R], SR) - -14)).toBeLessThan(0.2);
  });

  test('with the final true-peak pass, a loud master stays on target and under -1 dBTP', () => {
    const ch = makeMusic(6, 0.2);
    // add bright hits, the kind of material whose inter-sample peaks used to slip past the ceiling
    for (let i = 0; i < ch[0].length; i++) {
      const t = i / SR;
      const snap = 0.5 * Math.sin(2 * Math.PI * 9000 * t) * Math.exp(-((t + 0.25) % 0.5) * 80);
      ch[0][i] += 0.2 * snap;
      ch[1][i] += 0.2 * snap;
    }
    const r = masterToTargetLoudness(ch, SR, -10, -1);
    const buffer = { numberOfChannels: 2, sampleRate: SR, length: ch[0].length, getChannelData: (c: number) => ch[c] } as unknown as AudioBuffer;
    applyTruePeakLimiter(buffer, { enabled: true, ceiling: -1, oversampleFactor: 4 });
    expect(truePeakDb(ch)).toBeLessThanOrEqual(-1);
    if (r.stoppedBy === 'onTarget') expect(Math.abs(integratedLoudness(ch, SR) - -10)).toBeLessThan(0.35);
  });

  test('a very loud target stops at the crest floor instead of squashing the track', () => {
    const ch = makeMusic(6, 0.2);
    const r = masterToTargetLoudness(ch, SR, -6, -1);
    expect(peakDb(ch)).toBeLessThanOrEqual(-1 + 0.05);
    expect(r.crestDb).toBeGreaterThanOrEqual(8 - 0.01);
  });
});

describe('masterToTargetLoudness aims in few passes', () => {
  // Kicks over a quiet bed: the limiter takes back much of each extra dB, the case that used to creep up on the
  // target over six passes.
  function makeKicks(seconds: number): Float32Array[] {
    const n = SR * seconds;
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const bed = 0.05 * (Math.sin(2 * Math.PI * 220 * t) + 0.6 * Math.sin(2 * Math.PI * 1760 * t + 1));
      const kick = 0.9 * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-(t % 0.5) * 12);
      L[i] = 0.05 * (bed + kick);
      R[i] = 0.05 * (bed * 0.9 + kick);
    }
    return [L, R];
  }

  test('heavy limiting still lands within 0.15 LU of a loud target in four passes or fewer', () => {
    const ch = makeKicks(10);
    const r = masterToTargetLoudness(ch, SR, -9.5, -1, { minCrestDb: 6 });
    expect(r.stoppedBy).toBe('onTarget');
    expect(r.iterations).toBeLessThanOrEqual(4);
    expect(Math.abs(integratedLoudness(ch, SR) + 9.5)).toBeLessThan(0.15);
  });

  test('when louder would crush it, it settles just above the crest floor instead of backing far off', () => {
    const ch = makeMusic(10, 0.05);
    const r = masterToTargetLoudness(ch, SR, -6, -1);
    const lufs = integratedLoudness(ch, SR);
    expect(r.stoppedBy).toBe('crestFloor');
    expect(r.crestDb).toBeGreaterThanOrEqual(8);
    expect(r.crestDb).toBeLessThan(8.5);
    expect(lufs).toBeLessThan(-6);
    expect(lufs).toBeGreaterThan(-7.5);
  });
});
