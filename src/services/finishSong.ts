/**
 * Finishing a song in Make a Song: polish the vocal, set it against the beat, shape the tone, make it loud, keep
 * every peak safe. Pure number crunching (no Web Audio), so it runs in a worker and in tests.
 *
 * It also reports what it did, in numbers, so the screen can say each change in plain words, let you hear
 * before against after, and undo the vocal polish, the balance or the tone on their own. The finisher keeps the tone-shaped mix
 * between runs, so switching between loud and softer, or undoing the tone and putting it back, does not redo
 * the slow part.
 */

import { computeAutoBalance, type BalanceResult } from './stemAutoBalance';
import { applyTruePeakLimiter, masterToTargetLoudness, matchToneClosedLoop, measureLowsDb } from './postProcessing';
import { integratedLoudness, truePeakDb } from './dsp/loudness';
import { highpass, runBiquad } from './dsp/filters';
import { carveBeatForVocal, polishVocal, type VocalPolishReport } from './vocalPolish';
import type { FinishAim } from './recordCompare';

export type FinishKind = 'loud' | 'streaming';

/**
 * Which kind of finish, and which of the optional changes to make. With `aim`, the tone is shaped toward a record
 * you chose instead of our own reference, and a loud finish goes to that record's loudness (kept within range).
 */
export interface FinishChoices { kind: FinishKind; vocal: boolean; balance: boolean; tone: boolean; aim?: FinishAim | null }

export const FINISH_TARGET_LUFS: Record<FinishKind, number> = { loud: -9.5, streaming: -14 };
export const FINISH_CEILING_DB = -1;

/** The stages, in order, for a progress line on screen. */
export type FinishStep = 'vocal' | 'balance' | 'tone' | 'loudness' | 'peaks';

export interface FinishReport {
  kind: FinishKind;
  targetLufs: number;
  /** The record it was aimed at, if any: its name, and its own loudness before it was kept within range. */
  aim: { name: string; recordLufs: number } | null;
  /** The vocal polish (clean bottom, steady level, soft "s", clarity, space) and the room it made in the beat. */
  vocal: VocalPolishReport & {
    /** The polish was asked for (it can be asked for and still not apply, to a take that is too short). */
    chosen: boolean;
    /** The deepest the beat's word range dipped while the vocal sang, on average (dB). */
    beatDipDb: number;
  };
  balance: {
    /** Both a vocal and a beat were playing, so there was something to balance. */
    found: boolean;
    applied: boolean;
    /** What the balance does (or would do) to each side, in dB. Only one of them is ever below zero. */
    vocalMoveDb: number;
    beatMoveDb: number;
  };
  tone: {
    applied: boolean;
    /** Total EQ moves, in dB: lows around 150 Hz, the middle around 500 Hz, words around 3 kHz, top above 5 kHz. */
    lowDb: number;
    midDb: number;
    presenceDb: number;
    highDb: number;
    /** How much harmonic "air" was added on top (0 = none). */
    air: number;
  };
  loudness: {
    /** Loudness after balance and tone, before it was made loud (LUFS). */
    beforeLufs: number;
    finalLufs: number;
    truePeakDb: number;
    /** It stopped short of the target because going louder would have squashed the song. */
    heldBack: boolean;
    /** The deep lows were made mono (they were wide enough to blur the bass on club systems and phones). */
    lowsMono: boolean;
    /** How much lighter the bass came out than the tone stage left it, from being made loud (dB; 0 or absent when not measured). */
    lowsThinnedDb?: number;
  };
  /** Loudness of the plain mix (the tracks as you set them), for a fair before and after. */
  plainLufs: number;
}

export interface FinishInput {
  /** The beat tracks mixed (null when no beat plays). Same length as `vocal`. */
  beat: Float32Array[] | null;
  vocal: Float32Array[];
  sampleRate: number;
  /** The song's tempo, for the vocal's echo. Without it the echo is left out. */
  bpm?: number;
}

export interface FinishOutput { channels: Float32Array[]; report: FinishReport }

const NO_TONE: FinishReport['tone'] = { applied: false, lowDb: 0, midDb: 0, presenceDb: 0, highDb: 0, air: 0 };

const NO_POLISH: FinishReport['vocal'] = {
  applied: false, lowCutHz: 0, popsDb: 0, spreadBeforeLu: 0, spreadAfterLu: 0,
  compressionDb: 0, deEssDb: 0, presenceDb: 0, airDb: 0, space: 'dry', chosen: false, beatDipDb: 0,
};

/**
 * Where a polished vocal sits: as loud as the beat, in integrated loudness (LUFS of the vocal minus LUFS of the
 * beat, both as they play in the mix). Released records sit between about −1 and +4 LU (lead-to-accompaniment
 * ratio, Gerdes & Siedenburg 2023), rap toward the top; 0 is the quiet end of that, because the first blind
 * listening of ESL mixes (2026-10-28) preferred the quieter vocal renders. A blind A/B settles it per song.
 */
export const POLISHED_VOCAL_LEAD_LU = 0;

/** Sets the polished vocal against the beat by integrated loudness, turning only the louder side down. */
function leadBalance(vocal: Float32Array[], beat: Float32Array[], sr: number, leadLu: number, base: BalanceResult): BalanceResult {
  const vocalLufs = integratedLoudness(vocal, sr);
  const beatLufs = integratedLoudness(beat, sr);
  if (!Number.isFinite(vocalLufs) || !Number.isFinite(beatLufs) || base.vocalLufs === null || base.beatLufs === null) return base;
  const neededDb = Math.max(-18, Math.min(18, beatLufs + leadLu - vocalLufs));
  const vocalMoveDb = neededDb < 0 ? neededDb : 0;
  const beatMoveDb = neededDb > 0 ? -neededDb : 0;
  const gains: Record<string, number> = {};
  for (const id of base.vocalIds) gains[id] = 10 ** (vocalMoveDb / 20);
  for (const id of base.beatIds) gains[id] = 10 ** (beatMoveDb / 20);
  return { ...base, gains, vocalLufs, beatLufs, vocalMoveDb, beatMoveDb };
}

/** Below this, a song's lows are made mono: wide bass blurs on club systems and vanishes on one phone speaker. */
const MONO_BELOW_HZ = 120;

/**
 * Makes everything under MONO_BELOW_HZ mono, in place, but only when the lows are actually wide (their side is
 * within 20 dB of their middle). Returns whether it changed anything.
 */
export function monoLows(channels: Float32Array[], sr: number): boolean {
  if (channels.length < 2) return false;
  const [l, r] = channels;
  const n = l.length;
  const side = new Float32Array(n);
  const mid = new Float32Array(n);
  for (let i = 0; i < n; i++) { side[i] = (l[i] - r[i]) / 2; mid[i] = (l[i] + r[i]) / 2; }
  const hp = highpass(MONO_BELOW_HZ, Math.SQRT1_2, sr);
  const sideHigh = runBiquad(runBiquad(side, hp), hp);
  let lowSide = 0; let lowMid = 0;
  const midHigh = runBiquad(runBiquad(mid, hp), hp);
  for (let i = 0; i < n; i++) {
    lowSide += (side[i] - sideHigh[i]) ** 2;
    lowMid += (mid[i] - midHigh[i]) ** 2;
  }
  if (!(lowSide > 0) || 10 * Math.log10(lowSide / (lowMid + 1e-20)) < -20) return false;
  for (let i = 0; i < n; i++) { l[i] = mid[i] + sideHigh[i]; r[i] = mid[i] - sideHigh[i]; }
  return true;
}

const stereo = (planes: Float32Array[] | null, frames: number): Float32Array[] =>
  [0, 1].map((c) => (planes && planes.length > 0 ? planes[Math.min(c, planes.length - 1)] : new Float32Array(frames)));

const copyOf = (channels: Float32Array[]) => channels.map((c) => Float32Array.from(c));

/** A stand-in for an AudioBuffer, for the true-peak stage (it only reads channel data). */
const asBuffer = (channels: Float32Array[], sampleRate: number) =>
  ({ numberOfChannels: channels.length, sampleRate, length: channels[0]?.length ?? 0, getChannelData: (c: number) => channels[c] }) as unknown as AudioBuffer;

interface Shaped { polished: boolean; balanced: boolean; aim: string; channels: Float32Array[]; tone: FinishReport['tone']; lufs: number; lowsDb: number }

/** Changes whenever the aim does, so the tone work done for one record is never reused for another. */
const aimKey = (aim: FinishAim | null | undefined): string =>
  aim ? [aim.name, aim.lufs, aim.tone.lowDb, aim.tone.midDb, aim.tone.presDb ?? 0, aim.tone.highDb].join('|') : '';

interface Polished { vocal: Float32Array[]; beat: Float32Array[]; report: FinishReport['vocal'] }

export class SongFinisher {
  private readonly beat: Float32Array[];
  private readonly vocal: Float32Array[];
  private readonly hasBeat: boolean;
  private readonly frames: number;
  private readonly balanceResults = new Map<boolean, BalanceResult>();
  private polishedStems: Polished | null = null;
  private plainMix: Float32Array[] | null = null;
  private plainLoudness: number | null = null;
  /**
   * The last mix whose tone was shaped (the slow step), for the balance choice it was made with. It is kept while
   * the tone is undone, so putting the tone back is quick. A mix without tone shaping is cheap and not kept.
   */
  private toned: Shaped | null = null;

  constructor(private readonly input: FinishInput) {
    this.frames = Math.max(input.beat?.[0]?.length ?? 0, input.vocal[0]?.length ?? 0);
    this.hasBeat = !!input.beat && input.beat.length > 0;
    this.beat = stereo(input.beat, this.frames);
    this.vocal = stereo(input.vocal, this.frames);
  }

  get sampleRate(): number { return this.input.sampleRate; }

  /** The polished vocal, and the beat with room made for it. Slow, so it is done once per song. */
  private polished(): Polished {
    if (!this.polishedStems) {
      const sr = this.input.sampleRate;
      const { channels, report } = polishVocal(this.vocal, sr, { bpm: this.input.bpm, space: 'room' });
      const beat = copyOf(this.beat);
      const beatDipDb = this.hasBeat && report.applied ? carveBeatForVocal(beat, this.vocal, sr) : 0;
      this.polishedStems = { vocal: channels, beat, report: { ...report, chosen: true, beatDipDb } };
    }
    return this.polishedStems;
  }

  private stemsFor(polish: boolean): { vocal: Float32Array[]; beat: Float32Array[] } {
    return polish ? this.polished() : { vocal: this.vocal, beat: this.beat };
  }

  private balance(polish: boolean): BalanceResult {
    let result = this.balanceResults.get(polish);
    if (!result) {
      const sr = this.input.sampleRate;
      const { vocal, beat } = this.stemsFor(polish);
      result = computeAutoBalance([
        { id: 'beat', name: 'Beat', channels: beat, sampleRate: sr },
        { id: 'vocal', name: 'Lead Vocal', channels: vocal, sampleRate: sr },
      ]);
      // The polished vocal is steady enough to sit where released records put it; the raw take keeps the old rule.
      if (polish) result = leadBalance(vocal, beat, sr, POLISHED_VOCAL_LEAD_LU, result);
      this.balanceResults.set(polish, result);
    }
    return result;
  }

  private gains(choices: Pick<FinishChoices, 'vocal' | 'balance'>): { polish: boolean; found: boolean; useBalance: boolean; beat: number; vocal: number; result: BalanceResult } {
    const polish = choices.vocal;
    const result = this.balance(polish);
    const found = this.hasBeat && result.vocalLufs !== null && result.beatLufs !== null;
    const useBalance = choices.balance && found;
    return { polish, found, useBalance, beat: useBalance ? result.gains.beat ?? 1 : 1, vocal: useBalance ? result.gains.vocal ?? 1 : 1, result };
  }

  /**
   * The vocal and the beat as they sit in the mix for these choices, before the tone and loudness stages (which
   * work on the whole song). For measuring how far the vocal leads.
   */
  stems(choices: Pick<FinishChoices, 'vocal' | 'balance'>): { vocal: Float32Array[]; beat: Float32Array[] } {
    const g = this.gains(choices);
    const { vocal, beat } = this.stemsFor(g.polish);
    return { vocal: vocal.map((c) => c.map((x) => x * g.vocal)), beat: beat.map((c) => c.map((x) => x * g.beat)) };
  }

  private mix(gainBeat: number, gainVocal: number, polish = false): Float32Array[] {
    const stems = this.stemsFor(polish);
    return [0, 1].map((c) => {
      const out = new Float32Array(this.frames);
      const b = stems.beat[c];
      const v = stems.vocal[c];
      for (let i = 0; i < this.frames; i++) out[i] = (b[i] ?? 0) * gainBeat + (v[i] ?? 0) * gainVocal;
      return out;
    });
  }

  /** The tracks as you set them, with nothing done to them: the "before" in before and after. */
  plain(): Float32Array[] {
    if (!this.plainMix) this.plainMix = this.mix(1, 1);
    return this.plainMix;
  }

  private plainLufs(): number {
    if (this.plainLoudness === null) this.plainLoudness = integratedLoudness(this.plain(), this.input.sampleRate);
    return this.plainLoudness;
  }

  finish(choices: FinishChoices, onStep?: (step: FinishStep) => void): FinishOutput {
    const sr = this.input.sampleRate;
    if (choices.vocal && !this.polishedStems) onStep?.('vocal');
    const polish = choices.vocal ? this.polished() : null;
    onStep?.('balance');
    const g = this.gains(choices);
    const { found, useBalance, result: balance } = g;
    const plainMix = !useBalance && !g.polish;
    const aim = choices.aim ?? null;
    const aiming = aimKey(aim);

    let shaped: Shaped;
    if (!choices.tone) {
      // Nothing here changes the mix in place, so the plain mix can be used as it is.
      const channels = plainMix ? this.plain() : this.mix(g.beat, g.vocal, g.polish);
      shaped = { polished: g.polish, balanced: useBalance, aim: '', channels, tone: NO_TONE, lufs: plainMix ? this.plainLufs() : integratedLoudness(channels, sr), lowsDb: NaN };
    } else if (this.toned && this.toned.balanced === useBalance && this.toned.polished === g.polish && this.toned.aim === aiming) {
      shaped = this.toned;
    } else {
      this.toned = null; // let the old one go before making the new one
      const channels = plainMix ? copyOf(this.plain()) : this.mix(g.beat, g.vocal, g.polish);
      onStep?.('tone');
      const t = aim ? matchToneClosedLoop(channels, sr, aim.tone) : matchToneClosedLoop(channels, sr);
      const tone = { applied: true, lowDb: t.eqLow, midDb: t.eqMid, presenceDb: t.eqPres, highDb: t.eqHigh, air: t.excite };
      shaped = { polished: g.polish, balanced: useBalance, aim: aiming, channels, tone, lufs: integratedLoudness(channels, sr), lowsDb: t.after.lowDb };
      this.toned = shaped;
    }

    onStep?.('loudness');
    const work = copyOf(shaped.channels);
    const lowsMono = monoLows(work, sr);
    const targetLufs = aim && choices.kind === 'loud' ? aim.lufs : FINISH_TARGET_LUFS[choices.kind];
    const loud = masterToTargetLoudness(work, sr, targetLufs, FINISH_CEILING_DB);
    onStep?.('peaks');
    applyTruePeakLimiter(asBuffer(work, sr), { enabled: true, ceiling: FINISH_CEILING_DB, oversampleFactor: 4 });
    const finalLufs = integratedLoudness(work, sr);
    // Limiting a very punchy mix hard enough to be loud turns it down most while the kick and bass hit, so the bass
    // can come out lighter than the tone stage left it. Measured on the finished song, so the plain words can say so.
    const lowsThinnedDb = choices.kind === 'loud' && Number.isFinite(shaped.lowsDb) ? Math.max(0, shaped.lowsDb - measureLowsDb(work, sr)) : 0;

    return {
      channels: work,
      report: {
        kind: choices.kind,
        targetLufs,
        aim: aim ? { name: aim.name, recordLufs: aim.recordLufs } : null,
        vocal: polish ? polish.report : NO_POLISH,
        balance: { found, applied: useBalance, vocalMoveDb: found ? balance.vocalMoveDb : 0, beatMoveDb: found ? balance.beatMoveDb : 0 },
        tone: shaped.tone,
        loudness: {
          beforeLufs: shaped.lufs,
          finalLufs,
          truePeakDb: truePeakDb(work),
          heldBack: loud.stoppedBy === 'crestFloor' && finalLufs < targetLufs - 0.5,
          lowsMono,
          lowsThinnedDb,
        },
        plainLufs: this.plainLufs(),
      },
    };
  }
}

/**
 * The gains that make before and after equally loud, so the comparison is about what changed and not about
 * one being louder. Only ever turns one side down, never up.
 */
export function fairLevels(plainLufs: number, finalLufs: number): { before: number; after: number } {
  if (!Number.isFinite(plainLufs) || !Number.isFinite(finalLufs)) return { before: 1, after: 1 };
  const diff = plainLufs - finalLufs;
  return diff < 0 ? { before: 1, after: 10 ** (diff / 20) } : { before: 10 ** (-diff / 20), after: 1 };
}

/**
 * Gains that make any number of versions play equally loud: each is turned down to the quietest one, never up.
 * A version whose loudness is unknown plays as it is.
 */
export function matchedGains(lufs: number[]): number[] {
  const known = lufs.filter(Number.isFinite);
  if (known.length === 0) return lufs.map(() => 1);
  const quietest = Math.min(...known);
  return lufs.map((l) => (Number.isFinite(l) ? 10 ** ((quietest - l) / 20) : 1));
}

// ───────────────────────── plain words ─────────────────────────

export interface FinishLine {
  id: 'vocal' | 'balance' | 'tone' | 'loudness';
  title: string;
  detail: string;
  /** Short labels for each tone move, like "Warmer lows +1.5 dB". */
  chips: string[];
  /** It changed something, so it can be undone (or, when undone, put back). */
  undoable: boolean;
  applied: boolean;
}

const MINUS = '−';
/** One decimal, a real minus sign, and never "-0.0". */
export const fmtDb = (db: number, signed = false): string => {
  const r = Math.round(db * 10) / 10;
  const v = Math.abs(r) < 0.05 ? 0 : r;
  const body = Math.abs(v).toFixed(1);
  if (v < 0) return `${MINUS}${body}`;
  return signed ? `+${body}` : body;
};

const TONE_MIN_DB = 0.5;
/** Bass this much lighter after the loud stage is enough to hear, so the plain words point to the streaming version. */
export const LOWS_THINNED_NOTE_DB = 1.5;

export function explainFinish(report: FinishReport): FinishLine[] {
  const lines: FinishLine[] = [];
  const { vocal, balance, tone, loudness } = report;

  if (!vocal.chosen) {
    lines.push({
      id: 'vocal', title: 'Vocal left as you recorded it', chips: [], undoable: true, applied: false,
      detail: 'You undid this, so your vocal plays just as you recorded it.',
    });
  } else if (vocal.applied) {
    const chips: string[] = [];
    if (vocal.popsDb >= 3) chips.push('No more pops');
    if (vocal.spreadBeforeLu - vocal.spreadAfterLu >= 1) chips.push('Steadier level');
    if (vocal.deEssDb >= 2) chips.push(`Softer “s” ${fmtDb(-vocal.deEssDb, true)} dB`);
    if (vocal.presenceDb >= TONE_MIN_DB) chips.push(`Clearer words ${fmtDb(vocal.presenceDb, true)} dB`);
    if (vocal.airDb >= TONE_MIN_DB) chips.push(`More air ${fmtDb(vocal.airDb, true)} dB`);
    if (vocal.space !== 'dry') chips.push('A touch of room');
    if (vocal.beatDipDb >= TONE_MIN_DB) chips.push('Beat makes room for words');
    lines.push({
      id: 'vocal', title: 'We polished your vocal', chips, undoable: true, applied: true,
      detail: 'The way an engineer gets a voice ready before it meets the beat:',
    });
  }

  if (balance.found) {
    const beatDown = -balance.beatMoveDb;
    const vocalDown = -balance.vocalMoveDb;
    const move = Math.max(beatDown, vocalDown);
    if (!balance.applied) {
      lines.push({
        id: 'balance', title: 'Levels left as you set them', chips: [], undoable: true, applied: false,
        detail: 'You undid this, so your vocal and beat play at the volumes you chose.',
      });
    } else if (move < 0.3) {
      lines.push({
        id: 'balance', title: 'Your vocal and beat were already balanced', chips: [], undoable: false, applied: true,
        detail: 'They already sat well together, so we left their levels alone.',
      });
    } else if (beatDown >= vocalDown) {
      lines.push({
        id: 'balance', title: 'Your voice sits on top of the beat', chips: [], undoable: true, applied: true,
        detail: `Your vocal was getting buried, so we turned the beat down ${fmtDb(beatDown)} dB to bring your voice forward.`,
      });
    } else {
      lines.push({
        id: 'balance', title: 'Your vocal sits in the beat', chips: [], undoable: true, applied: true,
        detail: `Your vocal was louder than the beat by more than most songs, so we turned it down ${fmtDb(vocalDown)} dB so the two blend.`,
      });
    }
  }

  if (!tone.applied) {
    lines.push({
      id: 'tone', title: 'Tone left as you made it', chips: [], undoable: true, applied: false,
      detail: 'You undid this, so the song keeps the tone you recorded.',
    });
  } else {
    const chips: string[] = [];
    if (tone.lowDb >= TONE_MIN_DB) chips.push(`Warmer lows ${fmtDb(tone.lowDb, true)} dB`);
    if (tone.lowDb <= -TONE_MIN_DB) chips.push(`Less boom ${fmtDb(tone.lowDb, true)} dB`);
    if (tone.midDb <= -TONE_MIN_DB) chips.push(`Less boxy ${fmtDb(tone.midDb, true)} dB`);
    if (tone.midDb >= TONE_MIN_DB) chips.push(`Fuller middle ${fmtDb(tone.midDb, true)} dB`);
    if (tone.presenceDb >= TONE_MIN_DB) chips.push(`Clearer words ${fmtDb(tone.presenceDb, true)} dB`);
    if (tone.presenceDb <= -TONE_MIN_DB) chips.push(`Less harsh ${fmtDb(tone.presenceDb, true)} dB`);
    if (tone.highDb >= TONE_MIN_DB || tone.air > 0.01) {
      chips.push(tone.highDb >= TONE_MIN_DB ? `More sparkle ${fmtDb(tone.highDb, true)} dB` : 'More sparkle');
    }
    if (tone.highDb <= -TONE_MIN_DB) chips.push(`Smoother top ${fmtDb(tone.highDb, true)} dB`);
    const aimName = report.aim ? `“${report.aim.name}”` : '';
    if (chips.length === 0) {
      lines.push({
        id: 'tone', title: 'The tone was already balanced', chips: [], undoable: false, applied: true,
        detail: report.aim
          ? `It already had the balance of lows, middle and highs that ${aimName} has, so we did not change it.`
          : 'It already had a healthy mix of lows, middle and highs, so we did not change it.',
      });
    } else {
      lines.push({
        id: 'tone', title: report.aim ? 'We shaped the tone toward your record' : 'We shaped the tone', chips, undoable: true, applied: true,
        detail: report.aim ? `Next to ${aimName}, yours needed a few small moves:` : 'Next to songs that sound finished, yours needed a few small moves:',
      });
    }
  }

  const before = loudness.beforeLufs;
  const final = loudness.finalLufs;
  const change = final - before;
  const aimedLoud = !!report.aim && report.kind === 'loud';
  const recordLufs = report.aim?.recordLufs ?? NaN;
  const aimName = `“${report.aim?.name ?? ''}”`;
  /** The record is louder (or quieter) than we go, so the song was finished at the edge of the range instead. */
  const capped = aimedLoud && Number.isFinite(recordLufs) && Math.abs(recordLufs - report.targetLufs) > 0.05 ? Math.sign(recordLufs - report.targetLufs) : 0;
  const where = aimedLoud
    ? loudness.heldBack ? `as close to ${aimName} as it goes without losing its punch`
      : capped > 0 ? 'the loudest we go' : capped < 0 ? `close to ${aimName}` : `as loud as ${aimName}`
    : report.kind === 'loud' ? 'as loud as released songs' : 'close to the level most streaming apps play songs at';
  const how = !Number.isFinite(change) || Math.abs(change) < 0.3
    ? `It was already at ${fmtDb(final)} LUFS, ${where}`
    : change > 0
      ? `We raised it ${fmtDb(change)} dB to ${fmtDb(final)} LUFS, ${where}`
      : `We brought it down ${fmtDb(-change)} dB to ${fmtDb(final)} LUFS, ${where}`;
  const held = loudness.heldBack
    ? ` We stopped at ${fmtDb(final)} instead of ${fmtDb(report.targetLufs)}, because louder would squash the punch out of it.`
    : capped > 0
      ? ` ${aimName} plays at ${fmtDb(recordLufs)} LUFS; going that loud would squash the punch out of your song.`
      : capped < 0
        ? ` ${aimName} plays at ${fmtDb(recordLufs)} LUFS; we keep songs at least this loud so yours does not sound weak on a playlist.`
        : '';
  const thin = loudness.lowsThinnedDb ?? 0;
  const thinned = report.kind === 'loud' && thin >= LOWS_THINNED_NOTE_DB
    ? ` Getting this loud made the bass about ${Math.round(thin)} dB lighter on this song; the streaming version keeps more of it.`
    : '';
  lines.push({
    id: 'loudness',
    title: aimedLoud && capped === 0 && !loudness.heldBack ? 'As loud as your record' : report.kind === 'loud' ? 'Loud enough to release' : 'Ready for streaming',
    detail: `${how}, and kept every peak under ${MINUS}1 dB so it will not crackle on phones or speakers.${held}${thinned}${loudness.lowsMono ? ' We also centred the deep bass, so it hits the same on every speaker.' : ''}`,
    chips: [], undoable: false, applied: true,
  });
  return lines;
}
