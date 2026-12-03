import { describe, expect, it } from 'vitest';
import { computeAutoBalance } from '../services/stemAutoBalance';
import { applyTruePeakLimiter, masterToTargetLoudness } from '../services/postProcessing';
import { integratedLoudness, truePeakDb } from '../services/dsp/loudness';
import { explainFinish, fairLevels, fmtDb, SongFinisher, type FinishReport, type FinishStep } from '../services/finishSong';

const SR = 44100;
const SECONDS = 12;

/** A small, repeatable song: a thumping, hissing beat and a sung line that comes and goes. */
function makeSong(vocalLevel: number) {
  const n = SR * SECONDS;
  const beat = [new Float32Array(n), new Float32Array(n)];
  const vocal = [new Float32Array(n), new Float32Array(n)];
  let seed = 11;
  for (let i = 0; i < n; i++) {
    seed = (seed * 16807) % 2147483647;
    const t = i / SR;
    const kick = 0.5 * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-(t % 0.5) * 10);
    const hat = 0.05 * (seed / 2147483647 - 0.5) * Math.exp(-((t + 0.25) % 0.25) * 40);
    beat[0][i] = kick + hat;
    beat[1][i] = kick * 0.98 + hat * 1.02;
    const singing = (t % 3) < 2.2 ? 1 : 0;
    const v = singing * vocalLevel * (Math.sin(2 * Math.PI * 220 * t) + 0.4 * Math.sin(2 * Math.PI * 440 * t) + 0.2 * Math.sin(2 * Math.PI * 1320 * t));
    vocal[0][i] = v;
    vocal[1][i] = v;
  }
  return { beat, vocal };
}

/** What the Studio did before this module existed, step for step. */
function oldStudioFinish(beat: Float32Array[], vocal: Float32Array[], target: number): Float32Array[] {
  const balance = computeAutoBalance([
    { id: 'beat', name: 'Beat', channels: beat, sampleRate: SR },
    { id: 'vocal', name: 'Lead Vocal', channels: vocal, sampleRate: SR },
  ]);
  const gb = balance.gains.beat ?? 1;
  const gv = balance.gains.vocal ?? 1;
  const out = [0, 1].map((c) => {
    const o = new Float32Array(beat[c].length);
    for (let i = 0; i < o.length; i++) o[i] = (beat[c][i] ?? 0) * gb + (vocal[c][i] ?? 0) * gv;
    return o;
  });
  masterToTargetLoudness(out, SR, target, -1, { tone: true });
  applyTruePeakLimiter({ numberOfChannels: 2, sampleRate: SR, length: out[0].length, getChannelData: (c: number) => out[c] } as unknown as AudioBuffer, { enabled: true, ceiling: -1, oversampleFactor: 4 });
  return out;
}

describe('finishing a song', () => {
  it('sounds exactly like the finish it replaces', () => {
    const { beat, vocal } = makeSong(0.05);
    const expected = oldStudioFinish(beat, vocal, -9.5);
    const { channels } = new SongFinisher({ beat, vocal, sampleRate: SR }).finish({ kind: 'loud', balance: true, tone: true });
    for (let c = 0; c < 2; c++) expect(channels[c]).toEqual(expected[c]);
  });

  it('lands on its loudness, keeps peaks under -1 dB, and reports what it did', () => {
    const { beat, vocal } = makeSong(0.05);
    const finisher = new SongFinisher({ beat, vocal, sampleRate: SR });
    for (const kind of ['loud', 'streaming'] as const) {
      const { channels, report } = finisher.finish({ kind, balance: true, tone: true });
      const lufs = integratedLoudness(channels, SR);
      expect(Math.abs(lufs - report.targetLufs)).toBeLessThan(0.6);
      expect(truePeakDb(channels)).toBeLessThanOrEqual(-1);
      expect(report.loudness.finalLufs).toBeCloseTo(lufs, 6);
      expect(report.loudness.truePeakDb).toBeLessThanOrEqual(-1);
      expect(report.balance.found).toBe(true);
      expect(report.balance.applied).toBe(true);
      expect(report.balance.beatMoveDb).toBeLessThan(-0.3); // a quiet vocal: the beat comes down
      expect(report.tone.applied).toBe(true);
      expect(Number.isFinite(report.plainLufs)).toBe(true);
    }
  });

  it('switching loud and softer, or undoing the tone and putting it back, does not redo the slow tone work', () => {
    const { beat, vocal } = makeSong(0.05);
    const finisher = new SongFinisher({ beat, vocal, sampleRate: SR });
    const steps: FinishStep[][] = [];
    const run = (choices: Parameters<SongFinisher['finish']>[0]) => {
      const seen: FinishStep[] = [];
      const out = finisher.finish(choices, (s) => seen.push(s));
      steps.push(seen);
      return out;
    };
    const first = run({ kind: 'loud', balance: true, tone: true });
    run({ kind: 'streaming', balance: true, tone: true });
    const noTone = run({ kind: 'loud', balance: true, tone: false });
    const again = run({ kind: 'loud', balance: true, tone: true });
    expect(steps[0]).toEqual(['balance', 'tone', 'loudness', 'peaks']);
    expect(steps[1]).toEqual(['balance', 'loudness', 'peaks']);
    expect(steps[2]).toEqual(['balance', 'loudness', 'peaks']);
    expect(steps[3]).toEqual(['balance', 'loudness', 'peaks']);
    // undoing the balance changes the mix, so its tone is shaped afresh
    const unbalanced = run({ kind: 'loud', balance: false, tone: true });
    expect(steps[4]).toEqual(['balance', 'tone', 'loudness', 'peaks']);
    expect(unbalanced.report.balance.applied).toBe(false);
    expect(unbalanced.report.tone.applied).toBe(true);
    expect(noTone.report.tone.applied).toBe(false);
    expect(noTone.channels[0]).not.toEqual(first.channels[0]);
    expect(again.channels[0]).toEqual(first.channels[0]);
  });

  it('undoing the balance plays the tracks at the volumes you set', () => {
    const { beat, vocal } = makeSong(0.05);
    const finisher = new SongFinisher({ beat, vocal, sampleRate: SR });
    const { channels, report } = finisher.finish({ kind: 'loud', balance: false, tone: false });
    expect(report.balance.found).toBe(true);
    expect(report.balance.applied).toBe(false);
    expect(report.balance.beatMoveDb).toBeLessThan(-0.3); // still says what it would do, for "put it back"
    // with nothing but loudness done, the result is the plain mix turned up evenly (within the limiter's work)
    const plain = finisher.plain();
    expect(report.loudness.beforeLufs).toBeCloseTo(report.plainLufs, 6);
    expect(integratedLoudness(plain, SR)).toBeCloseTo(report.plainLufs, 6);
    expect(channels[0].length).toBe(plain[0].length);
  });

  it('with no beat playing there is nothing to balance', () => {
    const { vocal } = makeSong(0.2);
    const { report } = new SongFinisher({ beat: null, vocal, sampleRate: SR }).finish({ kind: 'loud', balance: true, tone: true });
    expect(report.balance.found).toBe(false);
    expect(report.balance.applied).toBe(false);
    expect(explainFinish(report).map((l) => l.id)).toEqual(['tone', 'loudness']);
  });

  it('before and after play equally loud, and neither is ever turned up', () => {
    const { beat, vocal } = makeSong(0.05);
    const finisher = new SongFinisher({ beat, vocal, sampleRate: SR });
    const { channels, report } = finisher.finish({ kind: 'loud', balance: true, tone: true });
    const levels = fairLevels(report.plainLufs, report.loudness.finalLufs);
    expect(levels.before).toBeLessThanOrEqual(1);
    expect(levels.after).toBeLessThanOrEqual(1);
    const scaled = (ch: Float32Array[], g: number) => ch.map((c) => c.map((v) => v * g));
    const before = integratedLoudness(scaled(finisher.plain(), levels.before), SR);
    const after = integratedLoudness(scaled(channels, levels.after), SR);
    expect(Math.abs(before - after)).toBeLessThan(0.05);
    expect(fairLevels(-20, -10)).toEqual({ before: 1, after: 10 ** (-10 / 20) });
    expect(fairLevels(-8, -10)).toEqual({ before: 10 ** (-2 / 20), after: 1 });
    expect(fairLevels(-Infinity, -10)).toEqual({ before: 1, after: 1 });
  });
});

const baseReport = (over: Partial<FinishReport> = {}): FinishReport => ({
  kind: 'loud',
  targetLufs: -9.5,
  balance: { found: true, applied: true, vocalMoveDb: 0, beatMoveDb: -4.24 },
  tone: { applied: true, lowDb: 1.5, midDb: -2.04, presenceDb: 2, highDb: 0, air: 0.2 },
  loudness: { beforeLufs: -21.32, finalLufs: -9.61, truePeakDb: -1.06, heldBack: false },
  plainLufs: -20,
  ...over,
});

describe('saying what finishing did, in plain words', () => {
  it('a buried vocal: the beat came down, with the amount', () => {
    const lines = explainFinish(baseReport());
    const balance = lines.find((l) => l.id === 'balance')!;
    expect(balance.title).toBe('Your voice sits on top of the beat');
    expect(balance.detail).toContain('turned the beat down 4.2 dB');
    expect(balance.undoable).toBe(true);
  });

  it('a vocal that was too loud: the vocal came down', () => {
    const lines = explainFinish(baseReport({ balance: { found: true, applied: true, vocalMoveDb: -3, beatMoveDb: 0 } }));
    const balance = lines.find((l) => l.id === 'balance')!;
    expect(balance.detail).toContain('turned it down 3.0 dB');
  });

  it('an already balanced song says so and offers nothing to undo', () => {
    const lines = explainFinish(baseReport({ balance: { found: true, applied: true, vocalMoveDb: 0, beatMoveDb: -0.1 } }));
    const balance = lines.find((l) => l.id === 'balance')!;
    expect(balance.title).toBe('Your vocal and beat were already balanced');
    expect(balance.undoable).toBe(false);
  });

  it('tone moves become short labels with real minus signs', () => {
    const tone = explainFinish(baseReport()).find((l) => l.id === 'tone')!;
    expect(tone.chips).toEqual(['Warmer lows +1.5 dB', 'Less boxy −2.0 dB', 'Clearer words +2.0 dB', 'More sparkle']);
    const none = explainFinish(baseReport({ tone: { applied: true, lowDb: 0.2, midDb: -0.3, presenceDb: 0, highDb: 0, air: 0 } })).find((l) => l.id === 'tone')!;
    expect(none.title).toBe('The tone was already balanced');
    expect(none.undoable).toBe(false);
  });

  it('undone changes say so and can be put back', () => {
    const lines = explainFinish(baseReport({
      balance: { found: true, applied: false, vocalMoveDb: 0, beatMoveDb: -4 },
      tone: { applied: false, lowDb: 0, midDb: 0, presenceDb: 0, highDb: 0, air: 0 },
    }));
    expect(lines.find((l) => l.id === 'balance')).toMatchObject({ title: 'Levels left as you set them', applied: false, undoable: true });
    expect(lines.find((l) => l.id === 'tone')).toMatchObject({ title: 'Tone left as you made it', applied: false, undoable: true });
  });

  it('loudness says how far it moved, and why it stopped short', () => {
    const loud = explainFinish(baseReport()).find((l) => l.id === 'loudness')!;
    expect(loud.title).toBe('Loud enough to release');
    expect(loud.detail).toContain('We raised it 11.7 dB to −9.6 LUFS, as loud as released songs');
    expect(loud.detail).toContain('under −1 dB');
    const held = explainFinish(baseReport({ loudness: { beforeLufs: -20, finalLufs: -11.2, truePeakDb: -1.1, heldBack: true } })).find((l) => l.id === 'loudness')!;
    expect(held.detail).toContain('We stopped at −11.2 instead of −9.5');
    const soft = explainFinish(baseReport({ kind: 'streaming', targetLufs: -14, loudness: { beforeLufs: -12, finalLufs: -14, truePeakDb: -2, heldBack: false } })).find((l) => l.id === 'loudness')!;
    expect(soft.title).toBe('Ready for streaming');
    expect(soft.detail).toContain('We brought it down 2.0 dB to −14.0 LUFS, close to the level most streaming apps play songs at');
  });

  it('numbers never read "-0.0"', () => {
    expect(fmtDb(-0.04)).toBe('0.0');
    expect(fmtDb(-0.04, true)).toBe('+0.0');
    expect(fmtDb(-2.06)).toBe('−2.1');
    expect(fmtDb(1.25, true)).toBe('+1.3');
  });
});
