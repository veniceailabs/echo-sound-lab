import { describe, expect, test } from 'vitest';
import {
  applyWarmFinish,
  bandLevels,
  limitTruePeak,
  sizeMove,
  softClip4x,
  tameEss,
  WARM_FINISH,
  warmRepair,
} from '../services/dsp/warmFinish';
import { integratedLoudness, truePeakDb } from '../services/dsp/loudness';
import { highpass, lowpass, runChain } from '../services/dsp/filters';
import { usesWarmFinish } from '../services/OfflineRenderService';
import { getServiceTemplate, MASTER_RECIPE_INSERT_IDS } from '../services/ServiceTemplates';
import type { ReplayState } from '../services/deterministicReplayService';

const SR = 44100;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  };
}

/** A few seconds of something song-shaped: kick, bass, a centred voice-like part, hats and a wide pad. */
function song(seconds = 6, opts: { kick?: number; level?: number } = {}): Float32Array[] {
  const n = Math.round(seconds * SR);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  const rand = rng(7);
  const kick = opts.kick ?? 0.5;
  const level = opts.level ?? 0.25;
  let hpPrev = 0;
  let hatLp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const beat = t % 0.5;
    const k = kick * Math.exp(-beat * 18) * Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-beat * 30)) * beat);
    const bass = 0.03 * Math.sin(2 * Math.PI * 49 * t);
    const env = 0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t);
    let voice = 0;
    for (let h = 1; h <= 12; h++) voice += Math.sin(2 * Math.PI * 220 * h * t + h) / h;
    voice *= 0.08 * env;
    const noise = rand();
    hatLp += 0.6 * (noise - hpPrev - hatLp); // bright, but rolled off like a real cymbal
    const hat = hatLp * (t % 0.25 < 0.03 ? 0.15 : 0.01);
    hpPrev = noise;
    const pad = 0.05 * Math.sin(2 * Math.PI * 330 * t);
    const padR = 0.05 * Math.sin(2 * Math.PI * 331.5 * t);
    l[i] = level * (k + bass + voice + hat + pad);
    r[i] = level * (k + bass + voice + hat * 0.8 + padR);
  }
  return [l, r];
}

/**
 * A centred voice-like part with short bright S bursts (noise around 7 kHz) every half second, plus quiet wide hats
 * in the sides. Returns the mix and where the bursts are.
 */
function voiceWithEss(seconds = 3, opts: { ess?: number } = {}): { x: Float32Array[]; burst: (i: number) => boolean } {
  const n = Math.round(seconds * SR);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  const rand = rng(11);
  const essLevel = opts.ess ?? 1;
  const burst = (i: number) => (i / SR) % 0.5 >= 0.2 && (i / SR) % 0.5 < 0.26;
  // Two-pole resonator around 7 kHz to make the S noise bright, not full-band.
  const w = (2 * Math.PI * 7000) / SR;
  const rad = 0.9;
  let y1 = 0;
  let y2 = 0;
  let hatLp = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let voice = 0;
    for (let h = 1; h <= 12; h++) voice += Math.sin(2 * Math.PI * 200 * h * t + h) / h;
    voice *= 0.06;
    const e = rand();
    const s = e + 2 * rad * Math.cos(w) * y1 - rad * rad * y2;
    y2 = y1;
    y1 = s;
    const ess = burst(i) ? essLevel * 0.1 * s : 0;
    const noise = rand();
    hatLp += 0.6 * (noise - prev - hatLp);
    prev = noise;
    const hat = 0.02 * hatLp;
    l[i] = voice + ess + hat;
    r[i] = voice + ess - hat;
  }
  return { x: [l, r], burst };
}

/** Power in dB of the 5 to 10 kHz band of the centre, over the samples where pick is true. */
function centreTopDb(x: Float32Array[], pick: (i: number) => boolean): number {
  const n = x[0].length;
  const mid = new Float32Array(n);
  for (let i = 0; i < n; i++) mid[i] = (x[0][i] + x[1][i]) / 2;
  const band = runChain(mid, [highpass(5000, Math.SQRT1_2, SR), highpass(5000, Math.SQRT1_2, SR), lowpass(10000, Math.SQRT1_2, SR)]);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < n; i++) if (pick(i)) { sum += band[i] * band[i]; count++; }
  return 10 * Math.log10(sum / Math.max(1, count) + 1e-20);
}

const copy = (x: Float32Array[]) => x.map((c) => Float32Array.from(c));
const peakOf = (x: Float32Array[]) => Math.max(...x.map((c) => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));

describe('warm finish', () => {
  test.each([
    ['Master Loud', -9.5, -1],
    ['Master Fast', -13.4, -3],
  ])('%s reaches its loudness target under its true-peak ceiling', (_name, target, ceiling) => {
    const x = song();
    const report = applyWarmFinish(x, SR, { targetLufs: target, ceilingDb: ceiling });
    expect(Math.abs(integratedLoudness(x, SR) - target)).toBeLessThan(0.2);
    expect(truePeakDb(x)).toBeLessThanOrEqual(ceiling + 0.005);
    expect(report.truePeakDb).toBeLessThanOrEqual(ceiling + 0.005);
    expect(report.glue.avgGrDb).toBeGreaterThan(0.8);
    expect(report.glue.avgGrDb).toBeLessThan(1.6);
    expect(x.every((c) => c.every(Number.isFinite))).toBe(true);
  });

  test('takes out glitch bursts just under Nyquist and leaves a clean song flagged clean', () => {
    const clean = song(3);
    expect(warmRepair(copy(clean), SR).cleanedBursts).toBe(false);
    const glitched = copy(clean);
    const at = SR; // a 10 ms alternating-sample whine, louder than the music, as some mix chains leave
    for (let i = 0; i < 441; i++) {
      const fade = Math.sin((Math.PI * i) / 440) ** 2;
      for (const c of glitched) c[at + i] += (i % 2 ? -1 : 1) * 0.8 * fade;
    }
    const before = peakOf(glitched.map((c) => c.subarray(at, at + 441)));
    const r = warmRepair(glitched, SR);
    const after = peakOf(glitched.map((c) => c.subarray(at, at + 441)));
    const music = peakOf(clean.map((c) => c.subarray(at, at + 441)));
    expect(r.cleanedBursts).toBe(true);
    expect(before).toBeGreaterThan(music * 3);
    expect(after).toBeLessThan(music * 1.25);
  });

  test('the 4x soft clip leaves anything under its knee exactly as it was', () => {
    const x = song(2, { level: 0.1 });
    const y = copy(x);
    softClip4x(y, -1, WARM_FINISH.clip.kneeFraction);
    expect(y).toEqual(x);
  });

  test('the 4x soft clip holds a hot tone near its ceiling', () => {
    const n = SR;
    const x = [new Float32Array(n)];
    for (let i = 0; i < n; i++) x[0][i] = 1.4 * Math.sin((2 * Math.PI * 1000 * i) / SR);
    const off = softClip4x(x, -1, 0.7);
    expect(off).toBeGreaterThan(3);
    expect(truePeakDb(x)).toBeLessThan(-0.8);
  });

  test('the limiter holds the peak between samples, not just the samples', () => {
    // A tone at a quarter of the sample rate, sampled 45 degrees off its crest: samples read 3 dB under its peak.
    const n = SR;
    const x = [new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i++) x[0][i] = x[1][i] = Math.sin((Math.PI / 2) * i + Math.PI / 4);
    expect(truePeakDb(x)).toBeGreaterThan(-0.1);
    expect(20 * Math.log10(peakOf(x))).toBeLessThan(-2.9);
    limitTruePeak(x, SR, -1);
    expect(truePeakDb(x.map((c) => c.subarray(SR / 10, n - SR / 10)))).toBeLessThan(-0.9);
  });

  test('tone moves are never bigger than approved, shrink when a song already has the band, never flip', () => {
    expect(sizeMove(2, -10, -10)).toBe(2);
    expect(sizeMove(2, -12, -10)).toBe(2);
    expect(sizeMove(2, -9.5, -10)).toBe(1.5);
    expect(sizeMove(2, -5, -10)).toBe(0);
    expect(sizeMove(-0.8, -15, -15)).toBe(-0.8);
    expect(sizeMove(-0.8, -15.5, -15)).toBe(-0.3);
    expect(sizeMove(-0.8, -20, -15)).toBe(-0);
    expect(sizeMove(1, Number.NaN, -10)).toBe(0);
  });

  test('a song that already thumps gets less of the thump boost than a lean one', () => {
    const lean = applyWarmFinish(song(4, { kick: 0.05 }), SR, { targetLufs: -10, ceilingDb: -1 });
    const heavy = applyWarmFinish(song(4, { kick: 0.6 }), SR, { targetLufs: -10, ceilingDb: -1 });
    expect(heavy.tone.thumpDb).toBeLessThan(lean.tone.thumpDb);
    expect(lean.tone.thumpDb).toBeLessThanOrEqual(WARM_FINISH.thump.db);
  });

  test('band levels read the centre for the words and the kick', () => {
    const b = bandLevels(song(2), SR);
    expect(Object.values(b).every(Number.isFinite)).toBe(true);
    const lean = bandLevels(song(2, { kick: 0.05 }), SR);
    const heavy = bandLevels(song(2, { kick: 0.6 }), SR);
    expect(heavy.thump).toBeGreaterThan(lean.thump + 6);
  });

  test('the S softener turns the centre S bursts down and leaves the sides and the rest alone', () => {
    const { x, burst } = voiceWithEss();
    const before = copy(x);
    const r = tameEss(x, SR, WARM_FINISH.ess);
    // Inside the bursts (skipping their first few ms, where the softener is still closing in).
    const inBurst = (i: number) => burst(i) && burst(i - Math.round(0.006 * SR));
    const cut = centreTopDb(before, inBurst) - centreTopDb(x, inBurst);
    expect(cut).toBeGreaterThan(1.5);
    expect(cut).toBeLessThanOrEqual(WARM_FINISH.ess.maxDb + 0.01);
    expect(r.maxDb).toBeGreaterThan(1.5);
    expect(r.maxDb).toBeLessThanOrEqual(WARM_FINISH.ess.maxDb);
    expect(r.activePct).toBeGreaterThan(0);
    expect(r.activePct).toBeLessThan(50);
    // The sides are exactly as they were.
    for (let i = 0; i < x[0].length; i += 97) {
      expect((x[0][i] - x[1][i]) / 2).toBeCloseTo((before[0][i] - before[1][i]) / 2, 6);
    }
    // Well away from the bursts nothing moves.
    const quiet = (i: number) => (i / SR) % 0.5 < 0.15 && (i / SR) > 0.5;
    let diff = 0;
    for (let i = 0; i < x[0].length; i++) if (quiet(i)) diff = Math.max(diff, Math.abs(x[0][i] - before[0][i]));
    expect(diff).toBeLessThan(1e-4);
  });

  test('the S softener leaves bright parts alone when they sit well under the voice', () => {
    const { x } = voiceWithEss(3, { ess: 0.01 });
    const before = copy(x);
    const r = tameEss(x, SR, WARM_FINISH.ess);
    expect(r.maxDb).toBeLessThan(0.25);
    let diff = 0;
    for (let i = 0; i < x[0].length; i++) diff = Math.max(diff, Math.abs(x[0][i] - before[0][i]));
    expect(diff).toBeLessThan(1e-3);
  });

  test('the S softener leaves mono alone, and the full finish reports it', () => {
    const mono = [voiceWithEss().x[0]];
    const before = Float32Array.from(mono[0]);
    expect(tameEss(mono, SR, WARM_FINISH.ess)).toEqual({ maxDb: 0, activePct: 0, thresholdDb: 0 });
    expect(mono[0]).toEqual(before);
    const { x } = voiceWithEss();
    const report = applyWarmFinish(x, SR, { targetLufs: -10.5, ceilingDb: -1 });
    expect(report.ess.maxDb).toBeGreaterThan(1);
    expect(Number.isFinite(report.ess.thresholdDb)).toBe(true);
    expect(truePeakDb(x)).toBeLessThanOrEqual(-1 + 0.005);
  });

  test('works on mono and leaves silence alone', () => {
    const mono = [song(3)[0]];
    const r = applyWarmFinish(mono, SR, { targetLufs: -12, ceilingDb: -1 });
    expect(Math.abs(r.finalLufs - -12)).toBeLessThan(0.2);
    expect(mono[0].every(Number.isFinite)).toBe(true);
    const silent = [new Float32Array(SR), new Float32Array(SR)];
    const s = applyWarmFinish(silent, SR, { targetLufs: -10, ceilingDb: -1 });
    expect(s.finalLufs).toBe(-Infinity);
    expect(silent.every((c) => c.every((v) => v === 0))).toBe(true);
  });
});

describe('Master recipes use the warm finish', () => {
  const state = (instanceIds: string[]): ReplayState =>
    ({
      sessionId: 's',
      workspaceId: 'w',
      tracks: [
        {
          trackId: 't',
          trackName: 'Main',
          kind: 'audio',
          gainDb: 0,
          pan: 0,
          muted: false,
          solo: false,
          limiterThresholdDb: -1,
          normalizedTargetLUFS: -9.5,
          dcRemovalHz: null,
          inserts: instanceIds.map((instanceId) => ({ instanceId, manifestId: 'echo.master.multiband', parameters: {} })),
          appliedProposalIds: [],
          trackStateHash: '',
        },
      ],
      regions: [],
      automation: [],
      metadata: { sampleRate: SR, channelCount: 2 },
    }) as unknown as ReplayState;

  test('only a timeline a Master recipe set up is finished warm', () => {
    expect(usesWarmFinish(state(['tpl-master-multiband']))).toBe(true);
    expect(usesWarmFinish(state(['tpl-master-glue']))).toBe(true);
    expect(usesWarmFinish(state(['tpl-podcast-gate']))).toBe(false);
    expect(usesWarmFinish(state([]))).toBe(false);
  });

  test.each(['master-fast', 'master-loud'])('%s adds its glue and contour inserts at neutral settings', (id) => {
    const template = getServiceTemplate(id as 'master-fast');
    expect(template).toBeTruthy();
    if (!template) return;
    const inserts = template.actions
      .map((action) => action.parameters as Record<string, unknown>)
      .filter((p) => typeof p.instanceId === 'string');
    expect(inserts.map((p) => p.instanceId)).toEqual([...MASTER_RECIPE_INSERT_IDS]);
    expect(inserts[0].parameters).toMatchObject({ ratio: 1 });
    expect(inserts[1].parameters).toEqual({ lowGain: 0, midGain: 0, highGain: 0 });
  });
});
