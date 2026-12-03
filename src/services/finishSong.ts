/**
 * Finishing a song in Make a Song: set the vocal against the beat, shape the tone, make it loud, keep every
 * peak safe. Pure number crunching (no Web Audio), so it runs in a worker and in tests.
 *
 * It also reports what it did, in numbers, so the screen can say each change in plain words, let you hear
 * before against after, and undo the balance or the tone on their own. The finisher keeps the tone-shaped mix
 * between runs, so switching between loud and softer, or undoing the tone and putting it back, does not redo
 * the slow part.
 */

import { computeAutoBalance, type BalanceResult } from './stemAutoBalance';
import { applyTruePeakLimiter, masterToTargetLoudness, matchToneClosedLoop } from './postProcessing';
import { integratedLoudness, truePeakDb } from './dsp/loudness';

export type FinishKind = 'loud' | 'streaming';

/** Which kind of finish, and which of the two optional changes to make. */
export interface FinishChoices { kind: FinishKind; balance: boolean; tone: boolean }

export const FINISH_TARGET_LUFS: Record<FinishKind, number> = { loud: -9.5, streaming: -14 };
export const FINISH_CEILING_DB = -1;

/** The stages, in order, for a progress line on screen. */
export type FinishStep = 'balance' | 'tone' | 'loudness' | 'peaks';

export interface FinishReport {
  kind: FinishKind;
  targetLufs: number;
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
  };
  /** Loudness of the plain mix (the tracks as you set them), for a fair before and after. */
  plainLufs: number;
}

export interface FinishInput {
  /** The beat tracks mixed (null when no beat plays). Same length as `vocal`. */
  beat: Float32Array[] | null;
  vocal: Float32Array[];
  sampleRate: number;
}

export interface FinishOutput { channels: Float32Array[]; report: FinishReport }

const NO_TONE: FinishReport['tone'] = { applied: false, lowDb: 0, midDb: 0, presenceDb: 0, highDb: 0, air: 0 };

const stereo = (planes: Float32Array[] | null, frames: number): Float32Array[] =>
  [0, 1].map((c) => (planes && planes.length > 0 ? planes[Math.min(c, planes.length - 1)] : new Float32Array(frames)));

const copyOf = (channels: Float32Array[]) => channels.map((c) => Float32Array.from(c));

/** A stand-in for an AudioBuffer, for the true-peak stage (it only reads channel data). */
const asBuffer = (channels: Float32Array[], sampleRate: number) =>
  ({ numberOfChannels: channels.length, sampleRate, length: channels[0]?.length ?? 0, getChannelData: (c: number) => channels[c] }) as unknown as AudioBuffer;

interface Shaped { balanced: boolean; channels: Float32Array[]; tone: FinishReport['tone']; lufs: number }

export class SongFinisher {
  private readonly beat: Float32Array[];
  private readonly vocal: Float32Array[];
  private readonly hasBeat: boolean;
  private readonly frames: number;
  private balanceResult: BalanceResult | null = null;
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

  private balance(): BalanceResult {
    if (!this.balanceResult) {
      const sr = this.input.sampleRate;
      this.balanceResult = computeAutoBalance([
        { id: 'beat', name: 'Beat', channels: this.beat, sampleRate: sr },
        { id: 'vocal', name: 'Lead Vocal', channels: this.vocal, sampleRate: sr },
      ]);
    }
    return this.balanceResult;
  }

  private mix(gainBeat: number, gainVocal: number): Float32Array[] {
    return [0, 1].map((c) => {
      const out = new Float32Array(this.frames);
      const b = this.beat[c];
      const v = this.vocal[c];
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
    onStep?.('balance');
    const balance = this.balance();
    const found = this.hasBeat && balance.vocalLufs !== null && balance.beatLufs !== null;
    const useBalance = choices.balance && found;
    const gainBeat = useBalance ? balance.gains.beat ?? 1 : 1;
    const gainVocal = useBalance ? balance.gains.vocal ?? 1 : 1;

    let shaped: Shaped;
    if (!choices.tone) {
      // Nothing here changes the mix in place, so the plain mix can be used as it is.
      const channels = useBalance ? this.mix(gainBeat, gainVocal) : this.plain();
      shaped = { balanced: useBalance, channels, tone: NO_TONE, lufs: useBalance ? integratedLoudness(channels, sr) : this.plainLufs() };
    } else if (this.toned && this.toned.balanced === useBalance) {
      shaped = this.toned;
    } else {
      this.toned = null; // let the old one go before making the new one
      const channels = useBalance ? this.mix(gainBeat, gainVocal) : copyOf(this.plain());
      onStep?.('tone');
      const t = matchToneClosedLoop(channels, sr);
      const tone = { applied: true, lowDb: t.eqLow, midDb: t.eqMid, presenceDb: t.eqPres, highDb: t.eqHigh, air: t.excite };
      shaped = { balanced: useBalance, channels, tone, lufs: integratedLoudness(channels, sr) };
      this.toned = shaped;
    }

    onStep?.('loudness');
    const work = copyOf(shaped.channels);
    const targetLufs = FINISH_TARGET_LUFS[choices.kind];
    const loud = masterToTargetLoudness(work, sr, targetLufs, FINISH_CEILING_DB);
    onStep?.('peaks');
    applyTruePeakLimiter(asBuffer(work, sr), { enabled: true, ceiling: FINISH_CEILING_DB, oversampleFactor: 4 });
    const finalLufs = integratedLoudness(work, sr);

    return {
      channels: work,
      report: {
        kind: choices.kind,
        targetLufs,
        balance: { found, applied: useBalance, vocalMoveDb: found ? balance.vocalMoveDb : 0, beatMoveDb: found ? balance.beatMoveDb : 0 },
        tone: shaped.tone,
        loudness: {
          beforeLufs: shaped.lufs,
          finalLufs,
          truePeakDb: truePeakDb(work),
          heldBack: loud.stoppedBy === 'crestFloor' && finalLufs < targetLufs - 0.5,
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

// ───────────────────────── plain words ─────────────────────────

export interface FinishLine {
  id: 'balance' | 'tone' | 'loudness';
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

export function explainFinish(report: FinishReport): FinishLine[] {
  const lines: FinishLine[] = [];
  const { balance, tone, loudness } = report;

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
    if (chips.length === 0) {
      lines.push({
        id: 'tone', title: 'The tone was already balanced', chips: [], undoable: false, applied: true,
        detail: 'It already had a healthy mix of lows, middle and highs, so we did not change it.',
      });
    } else {
      lines.push({
        id: 'tone', title: 'We shaped the tone', chips, undoable: true, applied: true,
        detail: 'Next to songs that sound finished, yours needed a few small moves:',
      });
    }
  }

  const before = loudness.beforeLufs;
  const final = loudness.finalLufs;
  const change = final - before;
  const where = report.kind === 'loud' ? 'as loud as released songs' : 'close to the level most streaming apps play songs at';
  const how = !Number.isFinite(change) || Math.abs(change) < 0.3
    ? `It was already at ${fmtDb(final)} LUFS, ${where}`
    : change > 0
      ? `We raised it ${fmtDb(change)} dB to ${fmtDb(final)} LUFS, ${where}`
      : `We brought it down ${fmtDb(-change)} dB to ${fmtDb(final)} LUFS, ${where}`;
  const held = loudness.heldBack
    ? ` We stopped at ${fmtDb(final)} instead of ${fmtDb(report.targetLufs)}, because louder would squash the punch out of it.`
    : '';
  lines.push({
    id: 'loudness',
    title: report.kind === 'loud' ? 'Loud enough to release' : 'Ready for streaming',
    detail: `${how}, and kept every peak under ${MINUS}1 dB so it will not crackle on phones or speakers.${held}`,
    chips: [], undoable: false, applied: true,
  });
  return lines;
}
