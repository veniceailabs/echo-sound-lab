import { describe, expect, it } from 'vitest';
import { computeAutoBalance } from '../services/stemAutoBalance';
import { applyTruePeakLimiter, masterToTargetLoudness } from '../services/postProcessing';
import { integratedLoudness, truePeakDb } from '../services/dsp/loudness';
import { explainFinish, fairLevels, fmtDb, matchedGains, POLISHED_VOCAL_LEAD_LU, SongFinisher, type FinishReport, type FinishStep } from '../services/finishSong';
import type { FinishAim } from '../services/recordCompare';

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
    const { channels } = new SongFinisher({ beat, vocal, sampleRate: SR }).finish({ kind: 'loud', vocal: false, balance: true, tone: true });
    for (let c = 0; c < 2; c++) expect(channels[c]).toEqual(expected[c]);
  });

  it('lands on its loudness, keeps peaks under -1 dB, and reports what it did', () => {
    const { beat, vocal } = makeSong(0.05);
    const finisher = new SongFinisher({ beat, vocal, sampleRate: SR });
    for (const kind of ['loud', 'streaming'] as const) {
      const { channels, report } = finisher.finish({ kind, vocal: false, balance: true, tone: true });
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
    const first = run({ kind: 'loud', vocal: false, balance: true, tone: true });
    run({ kind: 'streaming', vocal: false, balance: true, tone: true });
    const noTone = run({ kind: 'loud', vocal: false, balance: true, tone: false });
    const again = run({ kind: 'loud', vocal: false, balance: true, tone: true });
    expect(steps[0]).toEqual(['balance', 'tone', 'loudness', 'peaks']);
    expect(steps[1]).toEqual(['balance', 'loudness', 'peaks']);
    expect(steps[2]).toEqual(['balance', 'loudness', 'peaks']);
    expect(steps[3]).toEqual(['balance', 'loudness', 'peaks']);
    // undoing the balance changes the mix, so its tone is shaped afresh
    const unbalanced = run({ kind: 'loud', vocal: false, balance: false, tone: true });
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
    const { channels, report } = finisher.finish({ kind: 'loud', vocal: false, balance: false, tone: false });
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
    const { report } = new SongFinisher({ beat: null, vocal, sampleRate: SR }).finish({ kind: 'loud', vocal: false, balance: true, tone: true });
    expect(report.balance.found).toBe(false);
    expect(report.balance.applied).toBe(false);
    expect(explainFinish(report).map((l) => l.id)).toEqual(['vocal', 'tone', 'loudness']); // the polish, undone
    expect(explainFinish(report)[0].applied).toBe(false);
    const polished = new SongFinisher({ beat: null, vocal, sampleRate: SR }).finish({ kind: 'loud', vocal: true, balance: true, tone: true });
    expect(explainFinish(polished.report).map((l) => l.id)).toEqual(['vocal', 'tone', 'loudness']);
    expect(polished.report.vocal.beatDipDb).toBe(0);
  });

  it('polishes the vocal, sets it where released records put it, and keeps the slow work between runs', () => {
    const { beat, vocal } = makeSong(0.05);
    const finisher = new SongFinisher({ beat, vocal, sampleRate: SR, bpm: 120 });
    const steps: FinishStep[][] = [];
    const run = (choices: Parameters<SongFinisher['finish']>[0]) => {
      const seen: FinishStep[] = [];
      const out = finisher.finish(choices, (s) => seen.push(s));
      steps.push(seen);
      return out;
    };
    const polished = run({ kind: 'loud', vocal: true, balance: true, tone: true });
    run({ kind: 'streaming', vocal: true, balance: true, tone: true });
    const raw = run({ kind: 'loud', vocal: false, balance: true, tone: true });
    const back = run({ kind: 'loud', vocal: true, balance: true, tone: true });
    expect(steps[0]).toEqual(['vocal', 'balance', 'tone', 'loudness', 'peaks']);
    expect(steps[1]).toEqual(['balance', 'loudness', 'peaks']);
    expect(steps[2]).toEqual(['balance', 'tone', 'loudness', 'peaks']); // a different mix, so its own tone
    expect(steps[3]).toEqual(['balance', 'tone', 'loudness', 'peaks']); // the polish itself is kept
    expect(back.channels[0]).toEqual(polished.channels[0]);

    const { report, channels } = polished;
    expect(report.vocal.applied).toBe(true);
    expect(report.vocal.chosen).toBe(true);
    expect(raw.report.vocal.chosen).toBe(false);
    expect(truePeakDb(channels)).toBeLessThanOrEqual(-1);
    expect(Math.abs(integratedLoudness(channels, SR) - report.targetLufs)).toBeLessThan(0.6);
    const stems = finisher.stems({ vocal: true, balance: true });
    const lead = integratedLoudness(stems.vocal, SR) - integratedLoudness(stems.beat, SR);
    expect(Math.abs(lead - POLISHED_VOCAL_LEAD_LU)).toBeLessThan(0.1);

    const lines = explainFinish(report);
    expect(lines.map((l) => l.id)).toEqual(['vocal', 'balance', 'tone', 'loudness']);
    expect(lines[0].applied).toBe(true);
    expect(lines[0].undoable).toBe(true);
    expect(lines[0].chips.length).toBeGreaterThan(0);
    const undone = explainFinish(raw.report)[0];
    expect(undone.id).toBe('vocal');
    expect(undone.applied).toBe(false);
    expect(undone.title).toBe('Vocal left as you recorded it');
  });

  it('before and after play equally loud, and neither is ever turned up', () => {
    const { beat, vocal } = makeSong(0.05);
    const finisher = new SongFinisher({ beat, vocal, sampleRate: SR });
    const { channels, report } = finisher.finish({ kind: 'loud', vocal: false, balance: true, tone: true });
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
    const three = matchedGains([-20, -10, -8]);
    expect(three[0]).toBe(1);
    expect(three[1]).toBeCloseTo(10 ** (-10 / 20), 12);
    expect(three[2]).toBeCloseTo(10 ** (-12 / 20), 12);
    expect(matchedGains([-Infinity, -10])).toEqual([1, 1]);
  });

  it('aims the tone and loudness at a record you chose, and keeps the tone work apart for each aim', () => {
    const { beat, vocal } = makeSong(0.05);
    const finisher = new SongFinisher({ beat, vocal, sampleRate: SR });
    const plain = finisher.finish({ kind: 'loud', vocal: false, balance: true, tone: true });
    const dark: FinishAim = { name: 'Dark one', lufs: -12, recordLufs: -12, tone: { lowDb: -5, midDb: -7, presDb: -15, highDb: -28 } };
    const steps: FinishStep[] = [];
    const aimed = finisher.finish({ kind: 'loud', vocal: false, balance: true, tone: true, aim: dark }, (s) => steps.push(s));
    expect(steps).toContain('tone'); // a new aim reshapes the tone
    expect(aimed.report.targetLufs).toBe(-12);
    expect(Math.abs(integratedLoudness(aimed.channels, SR) - -12)).toBeLessThan(0.6);
    expect(truePeakDb(aimed.channels)).toBeLessThanOrEqual(-1);
    expect(aimed.report.aim).toEqual({ name: 'Dark one', recordLufs: -12 });
    expect(aimed.report.tone.highDb).toBeLessThan(plain.report.tone.highDb); // toward the darker record
    // softer keeps streaming loudness, but the tone stays aimed, and the tone work is reused
    const soft: FinishStep[] = [];
    const softer = finisher.finish({ kind: 'streaming', vocal: false, balance: true, tone: true, aim: dark }, (s) => soft.push(s));
    expect(soft).not.toContain('tone');
    expect(softer.report.targetLufs).toBe(-14);
    expect(softer.report.tone).toEqual(aimed.report.tone);
    // dropping the aim goes back to our own reference
    const back = finisher.finish({ kind: 'loud', vocal: false, balance: true, tone: true, aim: null });
    expect(back.report.aim).toBeNull();
    expect(back.report.tone).toEqual(plain.report.tone);
    expect(back.channels[0]).toEqual(plain.channels[0]);
  });
});

const baseReport = (over: Partial<FinishReport> = {}): FinishReport => ({
  kind: 'loud',
  targetLufs: -9.5,
  aim: null,
  vocal: {
    applied: true, chosen: true, lowCutHz: 80, popsDb: 9, spreadBeforeLu: 12, spreadAfterLu: 9,
    compressionDb: 4, deEssDb: 6.2, presenceDb: 1.04, airDb: 0.3, space: 'room', beatDipDb: 2.5,
  },
  balance: { found: true, applied: true, vocalMoveDb: 0, beatMoveDb: -4.24 },
  tone: { applied: true, lowDb: 1.5, midDb: -2.04, presenceDb: 2, highDb: 0, air: 0.2 },
  loudness: { beforeLufs: -21.32, finalLufs: -9.61, truePeakDb: -1.06, heldBack: false, lowsMono: false },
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

  it('the vocal polish says what it did in short labels, leaving out moves too small to hear', () => {
    const vocal = explainFinish(baseReport()).find((l) => l.id === 'vocal')!;
    expect(vocal.title).toBe('We polished your vocal');
    expect(vocal.chips).toEqual(['No more pops', 'Steadier level', 'Softer “s” −6.2 dB', 'Clearer words +1.0 dB', 'A touch of room', 'Beat makes room for words']);
    expect(vocal.undoable).toBe(true);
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
    const held = explainFinish(baseReport({ loudness: { beforeLufs: -20, finalLufs: -11.2, truePeakDb: -1.1, heldBack: true, lowsMono: false } })).find((l) => l.id === 'loudness')!;
    expect(held.detail).toContain('We stopped at −11.2 instead of −9.5');
    expect(loud.detail).not.toContain('deep bass');
    const centred = explainFinish(baseReport({ loudness: { beforeLufs: -20, finalLufs: -9.5, truePeakDb: -1.1, heldBack: false, lowsMono: true } })).find((l) => l.id === 'loudness')!;
    expect(centred.detail).toContain('We also centred the deep bass');
    const soft = explainFinish(baseReport({ kind: 'streaming', targetLufs: -14, loudness: { beforeLufs: -12, finalLufs: -14, truePeakDb: -2, heldBack: false, lowsMono: false } })).find((l) => l.id === 'loudness')!;
    expect(soft.title).toBe('Ready for streaming');
    expect(soft.detail).toContain('We brought it down 2.0 dB to −14.0 LUFS, close to the level most streaming apps play songs at');
  });

  it('says when getting loud made the bass lighter, only when it is enough to hear', () => {
    const loudness = { beforeLufs: -18, finalLufs: -9.5, truePeakDb: -1.1, heldBack: false, lowsMono: false };
    const thin = explainFinish(baseReport({ loudness: { ...loudness, lowsThinnedDb: 2.1 } })).find((l) => l.id === 'loudness')!;
    expect(thin.detail).toContain('Getting this loud made the bass about 2 dB lighter on this song; the streaming version keeps more of it.');
    const slight = explainFinish(baseReport({ loudness: { ...loudness, lowsThinnedDb: 1.2 } })).find((l) => l.id === 'loudness')!;
    expect(slight.detail).not.toContain('bass about');
    const streaming = explainFinish(baseReport({ kind: 'streaming', targetLufs: -14, loudness: { ...loudness, finalLufs: -14, lowsThinnedDb: 2.1 } })).find((l) => l.id === 'loudness')!;
    expect(streaming.detail).not.toContain('bass about');
  });

  it('numbers never read "-0.0"', () => {
    expect(fmtDb(-0.04)).toBe('0.0');
    expect(fmtDb(-0.04, true)).toBe('+0.0');
    expect(fmtDb(-2.06)).toBe('−2.1');
    expect(fmtDb(1.25, true)).toBe('+1.3');
  });
  it('an aimed finish names the record, and says when its loudness is out of our range', () => {
    const aimed = explainFinish(baseReport({ aim: { name: 'Night Song', recordLufs: -9.0 }, targetLufs: -9.0, loudness: { beforeLufs: -21, finalLufs: -9.02, truePeakDb: -1.1, heldBack: false, lowsMono: false } }));
    const tone = aimed.find((l) => l.id === 'tone');
    expect(tone?.title).toBe('We shaped the tone toward your record');
    expect(tone?.detail).toContain('“Night Song”');
    const loud = aimed.find((l) => l.id === 'loudness');
    expect(loud?.title).toBe('As loud as your record');
    expect(loud?.detail).toContain('as loud as “Night Song”');
    const tooLoud = explainFinish(baseReport({ aim: { name: 'Hot One', recordLufs: -5.4 }, targetLufs: -7, loudness: { beforeLufs: -21, finalLufs: -7.05, truePeakDb: -1.1, heldBack: false, lowsMono: false } }));
    const capped = tooLoud.find((l) => l.id === 'loudness');
    expect(capped?.title).toBe('Loud enough to release');
    expect(capped?.detail).toContain('the loudest we go');
    expect(capped?.detail).toContain('“Hot One” plays at −5.4 LUFS');
    // the punch guard stopped short of the record: it never claims a level it did not reach
    const short = explainFinish(baseReport({ aim: { name: 'Night Song', recordLufs: -8 }, targetLufs: -8, loudness: { beforeLufs: -21, finalLufs: -9.4, truePeakDb: -1.1, heldBack: true, lowsMono: false } })).find((l) => l.id === 'loudness');
    expect(short?.title).toBe('Loud enough to release');
    expect(short?.detail).toContain('as close to “Night Song” as it goes without losing its punch');
    expect(short?.detail).toContain('We stopped at −9.4 instead of −8.0');
    expect(short?.detail).not.toContain('as loud as “Night Song”');
    const soft = explainFinish(baseReport({ kind: 'streaming', aim: { name: 'Night Song', recordLufs: -9 }, targetLufs: -14 }));
    expect(soft.find((l) => l.id === 'loudness')?.title).toBe('Ready for streaming');
  });
});
