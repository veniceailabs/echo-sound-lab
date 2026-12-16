/**
 * Vocal polish: what an engineer does to a lead vocal before it meets the beat, done from measurements of
 * the take itself. Plain math over channel arrays, so it runs in the finish worker and in tests.
 *
 * In order:
 * 1. Clean the bottom: a steep high-pass under the voice, then a fast tamer on what is left under 150 Hz,
 *    so mic pops and boom do not shake the speaker. (No fixed low-mid cut: a box detector cannot tell a boxy
 *    room from the notes a singer holds, and cutting those thins the voice.)
 * 2. Ride the level: even out words that jump out or drop away, the way an engineer rides a fader. It looks
 *    ahead (the whole take is known) and never lifts the gaps between phrases.
 * 3. Compress in two stages: a fast one catches peaks, a slower one holds the voice steady.
 * 4. Clarity, only as much as the voice lacks.
 * 5. Soften the "s": only the band above 5 kHz turns down, only while an "s" sticks out of the voice.
 * 6. Air on top, measured once the "s" sounds are down.
 * 7. Space: a short plate and a tempo delay, both ducked under the words so they bloom in the gaps.
 *
 * Every amount is measured or capped; none of it can push a level past where it started, and the result is
 * set back to the loudness of the take, so the balance stage that follows decides where the vocal sits. There
 * is no saturation: no measurement says how much a voice wants, so that is left to a listening choice.
 */

import { integratedLoudness } from './dsp/loudness';
import { thirdOctaveTone, THIRD_OCTAVE_HZ } from './dsp/finishMeasures';
import { bandpass, coeff, dbToGain, highShelf, highpass, lowpass, peaking, runBiquad } from './dsp/filters';

export type VocalSpace = 'dry' | 'room' | 'lush';

export interface VocalPolishOptions {
  /** Song tempo, for the delay. Without it the delay is left out. */
  bpm?: number;
  /** How much space around the voice. */
  space?: VocalSpace;
}

export interface VocalPolishReport {
  applied: boolean;
  /** The low cut, in Hz. */
  lowCutHz: number;
  /** How much the pops and boom under 150 Hz typically came down (dB, 0 when there were not several). */
  popsDb: number;
  /** How far the words jumped around before and after (LU, 90th minus 10th percentile of 400 ms loudness). */
  spreadBeforeLu: number;
  spreadAfterLu: number;
  /** Average squeeze while singing, both compressors together (dB). */
  compressionDb: number;
  /** How much the "s" sounds typically came down (dB, 0 when there were not several). */
  deEssDb: number;
  presenceDb: number;
  airDb: number;
  space: VocalSpace;
}

export interface VocalPolishResult {
  channels: Float32Array[];
  report: VocalPolishReport;
}

const SPACE_WET_DB: Record<VocalSpace, { verb: number; delay: number; decay: number }> = {
  dry: { verb: -26, delay: -30, decay: 0.72 },
  room: { verb: -17, delay: -22, decay: 0.8 },
  lush: { verb: -12, delay: -18, decay: 0.86 },
};

/**
 * Where the clarity and air moves aim (dB, band against band; see steps 4 and 6). Engineering judgement, set against a
 * finished modern rap and R&B lead: DRA's own Sunshine vocal chain lifted his words' band about 4 dB over the voice's
 * middle and the 10 kHz air about 9 dB against the words. The first aims (-4 and -10) left his raw takes untouched,
 * so the app's mix came out dull and set back next to his. Bright voices still get little or nothing.
 */
const PRESENCE_AIM_DB = 0;
const PRESENCE_MAX_DB = 4;
const AIR_AIM_DB = -4;
const AIR_MAX_DB = 6;

// ── helpers ──

function mono(channels: Float32Array[]): Float32Array {
  const n = channels[0]?.length ?? 0;
  const out = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) out[i] += c[i] / channels.length;
  return out;
}

/** Linkwitz-Riley 4th-order split: low + high sums back to the input with only a phase turn. */
function split(x: Float32Array, hz: number, sr: number): { low: Float32Array; high: Float32Array } {
  const lp = lowpass(hz, Math.SQRT1_2, sr);
  const hp = highpass(hz, Math.SQRT1_2, sr);
  const low = runBiquad(runBiquad(x, lp), lp);
  const high = runBiquad(runBiquad(x, hp), hp);
  for (let i = 0; i < high.length; i++) high[i] = -high[i]; // LR4 high band is inverted relative to the low
  return { low, high };
}

/** dB to gain through exp, which is quicker than a power in the per-sample loops. */
const LN10_OVER_20 = Math.LN10 / 20;
const gainOf = (db: number): number => Math.exp(db * LN10_OVER_20);

/**
 * RMS envelope in dB per sample, with separate attack and release. The logarithm is taken every fourth sample
 * and filled in between (the fastest attack here is a millisecond, about fifty samples).
 */
function envelopeDb(x: Float32Array, sr: number, attackMs: number, releaseMs: number): Float32Array {
  const a = coeff(attackMs, sr); const r = coeff(releaseMs, sr);
  const out = new Float32Array(x.length);
  let e = 0; let last = -200; let lastI = 0;
  for (let i = 0; i < x.length; i++) {
    const p = x[i] * x[i];
    e = p > e ? a * e + (1 - a) * p : r * e + (1 - r) * p;
    if ((i & 3) === 0 || i === x.length - 1) {
      const db = 10 * Math.log10(e + 1e-20);
      const span = i - lastI;
      for (let k = 1; k < span; k++) out[lastI + k] = last + ((db - last) * k) / span;
      out[i] = db; last = db; lastI = i;
    }
  }
  return out;
}

/** Loudness of 400 ms windows every 10 ms (dB, plain RMS of the high-passed voice). */
function shortLevels(x: Float32Array, sr: number): { levels: Float64Array; hop: number } {
  const hop = Math.max(1, Math.round(0.01 * sr));
  const win = 40;
  const count = Math.floor(x.length / hop);
  const hops = new Float64Array(count);
  for (let j = 0; j < count; j++) { let s = 0; for (let i = j * hop; i < (j + 1) * hop; i++) s += x[i] * x[i]; hops[j] = s / hop; }
  const levels = new Float64Array(count);
  let sum = 0;
  for (let j = 0; j < count; j++) {
    sum += hops[j];
    if (j >= win) sum -= hops[j - win];
    const k = Math.min(j + 1, win);
    levels[Math.max(0, j - Math.floor(win / 2))] = 10 * Math.log10(Math.max(sum, 0) / k + 1e-20);
  }
  return { levels, hop };
}

/**
 * Counts the separate moments a gain cut went past `overDb` for at least `minMs`, and the typical deepest cut
 * among them. A click where a recording starts or stops is a single short spike and does not count; pops and
 * "s" sounds come back again and again.
 */
class CutEvents {
  private inside = false; private start = 0; private peak = 0;
  private readonly peaks: number[] = [];
  constructor(private readonly overDb: number, private readonly minSamples: number) {}
  push(i: number, cut: number): void {
    if (cut > this.overDb) {
      if (!this.inside) { this.inside = true; this.start = i; this.peak = 0; }
      if (cut > this.peak) this.peak = cut;
    } else if (this.inside) {
      this.inside = false;
      if (i - this.start >= this.minSamples) this.peaks.push(this.peak);
    }
  }
  /** The typical deepest cut, or 0 when there were fewer than `minEvents` moments. */
  typical(minEvents: number): number {
    return this.peaks.length >= minEvents ? percentile(this.peaks, 0.5) : 0;
  }
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, (s.length - 1) * p));
  const lo = Math.floor(idx); const hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

/** The words: 400 ms levels within 20 dB of the loudest stretch. */
function activeLevels(levels: Float64Array): { active: boolean[]; values: number[] } {
  const top = percentile(Array.from(levels), 0.98);
  const floor = top - 20;
  const active = Array.from(levels, (l) => l > floor);
  return { active, values: Array.from(levels).filter((l) => l > floor) };
}

function spreadLu(x: Float32Array, sr: number): number {
  const { values } = activeLevels(shortLevels(x, sr).levels);
  return values.length > 1 ? percentile(values, 0.9) - percentile(values, 0.1) : 0;
}

/** A gain curve (dB per hop) smoothed forward and back, so it never lags the words. */
function smoothBothWays(gainDb: Float64Array, tauHops: number): Float64Array {
  const a = Math.exp(-1 / Math.max(1, tauHops));
  const f = new Float64Array(gainDb.length);
  let s = gainDb[0] ?? 0;
  for (let j = 0; j < gainDb.length; j++) { s = a * s + (1 - a) * gainDb[j]; f[j] = s; }
  s = f[f.length - 1] ?? 0;
  for (let j = f.length - 1; j >= 0; j--) { s = a * s + (1 - a) * f[j]; f[j] = s; }
  return f;
}

function applyHopGain(x: Float32Array, gainDb: Float64Array, hop: number): void {
  for (let i = 0; i < x.length; i++) {
    const p = i / hop - 0.5;
    const j = Math.max(0, Math.min(gainDb.length - 1, Math.floor(p)));
    const k = Math.min(gainDb.length - 1, j + 1);
    const t = Math.max(0, Math.min(1, p - j));
    x[i] *= gainOf(gainDb[j] * (1 - t) + gainDb[k] * t);
  }
}

/** Feed-forward compressor with a soft knee. Returns the average gain reduction while above `activeDb`. */
function compress(
  x: Float32Array, sr: number,
  o: { thresholdDb: number; ratio: number; attackMs: number; releaseMs: number; kneeDb: number; activeDb: number },
): number {
  const env = envelopeDb(x, sr, o.attackMs, o.releaseMs);
  let grSum = 0; let grCount = 0;
  const slope = 1 - 1 / o.ratio;
  for (let i = 0; i < x.length; i++) {
    const over = env[i] - o.thresholdDb;
    let gr = 0;
    if (over >= o.kneeDb / 2) gr = over * slope;
    else if (over > -o.kneeDb / 2) gr = (slope * (over + o.kneeDb / 2) ** 2) / (2 * o.kneeDb);
    x[i] *= gainOf(-gr);
    if (env[i] > o.activeDb) { grSum += gr; grCount += 1; }
  }
  return grCount ? grSum / grCount : 0;
}

// ── space ──

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES = [556, 441, 341, 225];

/** A plate-like reverb (Freeverb topology), stereo out. */
function plate(send: Float32Array, sr: number, decay: number): [Float32Array, Float32Array] {
  const scale = sr / 44100;
  const damp = 0.45;
  const run = (spread: number) => {
    const out = new Float32Array(send.length);
    for (const len0 of COMBS) {
      const len = Math.max(1, Math.round((len0 + spread) * scale));
      const buf = new Float32Array(len);
      let idx = 0; let store = 0;
      for (let i = 0; i < send.length; i++) {
        const y = buf[idx];
        store = y * (1 - damp) + store * damp;
        buf[idx] = send[i] + store * decay;
        out[i] += y;
        if (++idx >= len) idx = 0;
      }
    }
    for (const len0 of ALLPASSES) {
      const len = Math.max(1, Math.round((len0 + spread) * scale));
      const buf = new Float32Array(len);
      let idx = 0;
      for (let i = 0; i < send.length; i++) {
        const b = buf[idx];
        const x = out[i];
        out[i] = -x + b;
        buf[idx] = x + b * 0.5;
        if (++idx >= len) idx = 0;
      }
    }
    return out;
  };
  return [run(0), run(23)];
}

/** A filtered stereo delay: left on the beat division, right a 16th later, a little feedback. */
function tempoDelay(send: Float32Array, sr: number, bpm: number): [Float32Array, Float32Array] {
  const beat = 60 / bpm;
  const dl = Math.round(beat * 0.5 * sr); // eighth note
  const dr = Math.round(beat * 0.75 * sr); // dotted eighth
  const fb = 0.28;
  const L = new Float32Array(send.length); const R = new Float32Array(send.length);
  for (let i = 0; i < send.length; i++) {
    L[i] = (i >= dl ? send[i - dl] + L[i - dl] * fb : 0);
    R[i] = (i >= dr ? send[i - dr] + R[i - dr] * fb : 0);
  }
  return [L, R];
}

// ── the chain ──

export function polishVocal(input: Float32Array[], sr: number, options: VocalPolishOptions = {}): VocalPolishResult {
  const space = options.space ?? 'room';
  const x = mono(input);
  const n = x.length;
  const startLufs = integratedLoudness([x], sr);
  const none: VocalPolishReport = {
    applied: false, lowCutHz: 0, popsDb: 0, spreadBeforeLu: 0, spreadAfterLu: 0,
    compressionDb: 0, deEssDb: 0, presenceDb: 0, airDb: 0, space,
  };
  if (!Number.isFinite(startLufs) || n < sr) return { channels: input.map((c) => Float32Array.from(c)), report: none };

  // 1. the bottom
  const lowCutHz = 80;
  const hp = highpass(lowCutHz, Math.SQRT1_2, sr);
  runBiquad(x, hp, x); runBiquad(x, hp, x);
  const spreadBeforeLu = spreadLu(x, sr);
  const { low, high: upper } = split(x, 150, sr);
  const bodyEnv = envelopeDb(upper, sr, 10, 120);
  const lowEnv = envelopeDb(low, sr, 1, 80);
  const pops = new CutEvents(3, Math.round(0.005 * sr));
  for (let i = 0; i < n; i++) {
    const over = lowEnv[i] - (bodyEnv[i] - 4); // the low band may sit up to 4 dB under the voice's body
    const cut = over > 0 ? over : 0;
    pops.push(i, cut);
    x[i] = low[i] * gainOf(-cut) + upper[i];
  }

  // 2. ride the level toward the middle of the words, at most 6 dB either way, never lifting the gaps
  const { levels, hop } = shortLevels(x, sr);
  const { active, values } = activeLevels(levels);
  const middle = percentile(values, 0.5);
  const ride = new Float64Array(levels.length);
  for (let j = 0; j < levels.length; j++) {
    const want = active[j] ? (middle - levels[j]) * 0.7 : 0;
    ride[j] = Math.max(-6, Math.min(active[j] ? 6 : 0, want));
  }
  applyHopGain(x, smoothBothWays(ride, 15), hop);

  // 3. two compressors, thresholds from the voice's own level
  const rideLevels = activeLevels(shortLevels(x, sr).levels).values;
  const loud = percentile(rideLevels, 0.9);
  const mid = percentile(rideLevels, 0.5);
  const activeDb = mid - 15;
  const gr1 = compress(x, sr, { thresholdDb: loud - 2, ratio: 4, attackMs: 2, releaseMs: 60, kneeDb: 6, activeDb });
  const gr2 = compress(x, sr, { thresholdDb: mid - 3, ratio: 2.5, attackMs: 15, releaseMs: 180, kneeDb: 8, activeDb });

  // 4. clarity: the words' band (2.5 to 4 kHz) against the voice's middle (1 to 1.6 kHz). Natural speech sits about
  // 6 dB lower there (long-term average speech spectrum, Byrne et al. 1994); a finished modern vocal sits level with it,
  // so the aim is 0 dB (see PRESENCE_AIM_DB), reached halfway, at most +4. A dull voice gets the most, a bright one none.
  const toneAt = (tone: number[], hz: number) => tone[THIRD_OCTAVE_HZ.indexOf(hz as (typeof THIRD_OCTAVE_HZ)[number])];
  const tone2 = thirdOctaveTone([x, x], sr);
  const words = (t: number[]) => (toneAt(t, 2500) + toneAt(t, 3150) + toneAt(t, 4000)) / 3;
  const presence = words(tone2) - (toneAt(tone2, 1000) + toneAt(tone2, 1250) + toneAt(tone2, 1600)) / 3;
  const presenceDb = Math.max(0, Math.min(PRESENCE_MAX_DB, (PRESENCE_AIM_DB - presence) * 0.5));
  if (presenceDb > 0.2) runBiquad(x, peaking(3200, 0.9, presenceDb, sr), x);

  // 5. de-ess: the band above 5 kHz comes down while it sticks out more than usual from the voice
  const sib = split(x, 5000, sr);
  const hiEnv = envelopeDb(sib.high, sr, 1, 40);
  const bodyEnv2 = envelopeDb(sib.low, sr, 5, 120);
  const diffs: number[] = [];
  for (let i = 0; i < n; i += 64) if (bodyEnv2[i] > activeDb) diffs.push(hiEnv[i] - bodyEnv2[i]);
  const usual = diffs.length ? percentile(diffs, 0.5) : 0;
  const esses = new CutEvents(2, Math.round(0.015 * sr));
  for (let i = 0; i < n; i++) {
    // Only the S's that stick out well past the voice's usual brightness, and gently: cutting every "s" by 7 or 8 dB
    // took the edge off the words along with the hiss (his raw takes lost 5 dB at 6.3 kHz). The master's S softener
    // still catches the harsh ones.
    const over = hiEnv[i] - bodyEnv2[i] - (usual + 7);
    const cut = over > 0 ? Math.min(6, over * 0.6) : 0;
    esses.push(i, cut);
    x[i] = sib.low[i] + sib.high[i] * gainOf(-cut);
  }

  // 6. air, measured once the "s" sounds are down so they do not count as air: the 10 to 12.5 kHz bands against
  // the words' band, aimed at -4 dB (see AIR_AIM_DB), reached a little past halfway, at most +6
  const tone3 = thirdOctaveTone([x, x], sr);
  const airNow = (toneAt(tone3, 10000) + toneAt(tone3, 12500)) / 2 - words(tone3);
  const airDb = Math.max(0, Math.min(AIR_MAX_DB, (AIR_AIM_DB - airNow) * 0.6));
  if (airDb > 0.2) runBiquad(x, highShelf(10000, airDb, sr, 0.7), x);

  // back to the take's own loudness: the balance stage decides where the voice sits
  const nowLufs = integratedLoudness([x], sr);
  const back = Number.isFinite(nowLufs) ? dbToGain(startLufs - nowLufs) : 1;
  for (let i = 0; i < n; i++) x[i] *= back;

  // 7. space, ducked under the words
  const wet = SPACE_WET_DB[space];
  const sendFilter = [highpass(350, Math.SQRT1_2, sr), lowpass(6500, Math.SQRT1_2, sr)];
  const send = Float32Array.from(x);
  for (const c of sendFilter) runBiquad(send, c, send);
  const pre = Math.round(0.025 * sr);
  const delayed = new Float32Array(n);
  delayed.set(send.subarray(0, Math.max(0, n - pre)), pre);
  // The send stops at 6.5 kHz, so the plate runs at half the rate (half the work) and is brought back up.
  const half = new Float32Array(Math.ceil(n / 2));
  const aa = lowpass(9000, Math.SQRT1_2, sr);
  const smooth = runBiquad(runBiquad(delayed, aa), aa);
  for (let i = 0; i < half.length; i++) half[i] = smooth[i * 2];
  const [hl, hr] = plate(half, sr / 2, wet.decay);
  const up = (h: Float32Array) => {
    const o = new Float32Array(n);
    for (let i = 0; i < n; i++) { const j = i >> 1; o[i] = i & 1 ? (h[j] + (h[j + 1] ?? h[j])) * 0.5 : h[j]; }
    return o;
  };
  const vl = up(hl); const vr = up(hr);
  let dlL = new Float32Array(n); let dlR = new Float32Array(n);
  if (options.bpm && options.bpm > 40) {
    const delaySend = runBiquad(runBiquad(send, highpass(500, Math.SQRT1_2, sr)), lowpass(4500, Math.SQRT1_2, sr));
    [dlL, dlR] = tempoDelay(delaySend, sr, options.bpm);
  }
  const duckEnv = envelopeDb(x, sr, 15, 250);
  const vocalMid = mid + 20 * Math.log10(back);
  const verbGain = dbToGain(wet.verb) * 0.18; // the comb bank sums eight lines; 0.18 brings it near unity
  const delayGain = dbToGain(wet.delay);
  const L = new Float32Array(n); const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // up to 6 dB less space while the words are at their usual level or louder
    const duck = gainOf(-6 * Math.max(0, Math.min(1, (duckEnv[i] - (vocalMid - 12)) / 12)));
    L[i] = x[i] + (vl[i] * verbGain + dlL[i] * delayGain) * duck;
    R[i] = x[i] + (vr[i] * verbGain + dlR[i] * delayGain) * duck;
  }

  return {
    channels: [L, R],
    report: {
      applied: true,
      lowCutHz,
      popsDb: pops.typical(2),
      spreadBeforeLu,
      spreadAfterLu: spreadLu(x, sr),
      compressionDb: gr1 + gr2,
      deEssDb: esses.typical(3),
      presenceDb,
      airDb,
      space,
    },
  };
}

/**
 * Make room in the beat for the words: the beat's 1.2 to 5 kHz band dips up to `maxDb` while the vocal sings,
 * so the voice is clear without being turned up. Changes `beat` in place; returns the average dip while singing.
 */
export function carveBeatForVocal(beat: Float32Array[], vocal: Float32Array[], sr: number, maxDb = 3): number {
  const v = mono(vocal);
  const bp = bandpass(2500, 0.6, sr);
  const vb = runBiquad(v, bp);
  const env = envelopeDb(vb, sr, 5, 150);
  const hop = 64;
  const vals: number[] = [];
  for (let i = 0; i < env.length; i += hop) vals.push(env[i]);
  const top = percentile(vals, 0.98);
  const dipDb = new Float32Array(env.length);
  let sum = 0; let count = 0;
  for (let i = 0; i < env.length; i++) {
    const a = Math.max(0, Math.min(1, (env[i] - (top - 30)) / 15));
    dipDb[i] = -maxDb * a;
    if (a > 0.5) { sum += -dipDb[i]; count += 1; }
  }
  for (const ch of beat) {
    const band = runBiquad(ch, bp);
    for (let i = 0; i < ch.length; i++) ch[i] += band[i] * (gainOf(dipDb[i] ?? 0) - 1);
  }
  return count ? sum / count : 0;
}
