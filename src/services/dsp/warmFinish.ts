/**
 * Warm finish: the master chain picked by ear on a reference mix (the warm master), made general so the
 * one-tap Master recipes give any mix that sound.
 *
 * Order: glitch cleanup (zero-phase low-pass under the 22 kHz bursts some mix chains leave) -> subsonic cut
 * and mono lows -> tone (fuller mids, centre mids so the words sit on top, kick thump, softer hats) -> ease
 * the 3 kHz edge only on its loudest moments -> soften the centre's S's only while they hit -> glue with the bass kept out of its trigger -> gain to the
 * loudness target -> 4x oversampled soft clip -> true-peak limiter -> short end fade.
 *
 * No saturation beyond a soft clip on the loudest peaks. Measurements only size the moves: each tone move is
 * the amount approved on the reference mix, reduced when a song already has more of that band than the
 * reference had, never made bigger.
 */
import { bandpass, coeff, highpass, highShelf, lowpass, peaking, runBiquad, runChain, type Biquad } from './filters';
import { gapPeak, integratedLoudness, makeInterpolator, truePeakDb, type Interpolator } from './loudness';

export interface WarmFinishOptions {
  targetLufs: number;
  /** True-peak ceiling in dBTP. */
  ceilingDb: number;
}

export interface WarmFinishReport {
  finalLufs: number;
  truePeakDb: number;
  gainDb: number;
  /** Tone moves applied, in dB (after sizing to the song). */
  tone: { bodyDb: number; wordsDb: number; thumpDb: number; hatsDb: number };
  edge: { maxDb: number; activePct: number };
  /** S softener on the centre channel: most it cut, share of the song it was working, and where it starts. */
  ess: { maxDb: number; activePct: number; thresholdDb: number };
  glue: { thresholdDb: number; avgGrDb: number; maxGrDb: number };
  clipOffDb: number;
  passes: number;
  monoLows: boolean;
  cleanedBursts: boolean;
}

/** The recipe. Amounts are what was approved on the reference mix; see sizeMove for how they shrink on other songs. */
export const WARM_FINISH = {
  cleanupHz: 19500,
  subsonicHz: 20,
  monoBelowHz: 120,
  /** Stereo, fuller voice and body. */
  body: { hz: 1200, q: 0.7, db: 1.5 },
  /** Centre channel only, where the lead vocal sits: brings the words forward without widening anything. */
  words: { hz: 1400, q: 0.9, db: 2.5 },
  /** Centre channel only: kick and bass thump. */
  thump: { hz: 70, q: 1.0, db: 2.0 },
  /** High shelf: softer hats. */
  hats: { hz: 7000, db: -0.8 },
  /** Dynamic cut around 3 kHz that only acts when that band jumps above its usual level. */
  edge: { hz: 2900, q: 1.2, maxDb: 1.5, percentile: 0.9, ratio: 2 },
  /**
   * Centre channel only: softens the S's of the lead vocal, and only while one hits. It acts when the 7 kHz band is
   * above its usual level and is also loud against the 300 Hz to 4 kHz band, so steady hats and cymbals are left alone.
   */
  ess: { hz: 7000, q: 0.8, percentile: 0.85, overBodyDb: -5, ratio: 4, maxDb: 6, attackMs: 1, releaseMs: 40, rmsMs: 3, bodyRmsMs: 10, lookaheadMs: 2 },
  glue: { avgGrDb: 1.2, ratio: 1.6, attackMs: 30, releaseMs: 220, kneeDb: 6, rmsMs: 10, sidechainHpHz: 90 },
  clip: { aboveCeilingDb: 1.0, kneeFraction: 0.7 },
  limiter: { lookaheadMs: 3, releaseMs: 120, marginDb: 0.05 },
  fadeMs: 40,
};

/**
 * Band levels of the reference mix (after cleanup, subsonic cut and mono lows), in dB relative to the
 * whole-band level, measured with bandLevels below. A song with more of a band than this gets less of
 * that boost (and a song darker than this gets less of the hats cut).
 */
export const WARM_REFERENCE_BANDS = { body: -16.8, words: -18.0, thump: -9.5, hats: -15.2 };

const toDb = (power: number) => (power > 0 ? 10 * Math.log10(power) : -Infinity);

function powerOf(signals: Float32Array[]): number {
  let sum = 0;
  let count = 0;
  for (const s of signals) {
    for (let i = 0; i < s.length; i++) sum += s[i] * s[i];
    count += s.length;
  }
  return count > 0 ? sum / count : 0;
}

function bandPower(signals: Float32Array[], lo: number, hi: number, sr: number): number {
  const chain = [highpass(lo, Math.SQRT1_2, sr), highpass(lo, Math.SQRT1_2, sr), lowpass(hi, Math.SQRT1_2, sr), lowpass(hi, Math.SQRT1_2, sr)];
  return powerOf(signals.map((s) => runChain(s, chain)));
}

function midSide(channels: Float32Array[]): { mid: Float32Array; side: Float32Array } {
  const [l, r] = channels;
  const n = l.length;
  const mid = new Float32Array(n);
  const side = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mid[i] = (l[i] + r[i]) / 2;
    side[i] = (l[i] - r[i]) / 2;
  }
  return { mid, side };
}

/** Band levels (dB relative to the whole-band level) used to size the tone moves. */
export function bandLevels(channels: Float32Array[], sr: number): typeof WARM_REFERENCE_BANDS {
  const total = toDb(powerOf(channels));
  const centre = channels.length >= 2 ? midSide(channels).mid : channels[0];
  return {
    body: toDb(bandPower(channels, 800, 1600, sr)) - total,
    words: toDb(bandPower([centre], 1000, 2000, sr)) - total,
    thump: toDb(bandPower([centre], 45, 100, sr)) - total,
    hats: toDb(bandPower(channels, 7000, Math.min(16000, sr * 0.45), sr)) - total,
  };
}

/**
 * Size one tone move to the song: the approved amount, minus however far the song already goes past the
 * reference in that direction. Never more than approved, never the other way.
 */
export function sizeMove(approvedDb: number, songDb: number, referenceDb: number): number {
  if (!Number.isFinite(songDb) || !Number.isFinite(referenceDb) || approvedDb === 0) return 0;
  const alreadyThere = approvedDb > 0 ? songDb - referenceDb : referenceDb - songDb;
  const size = Math.max(0, Math.abs(approvedDb) - Math.max(0, alreadyThere));
  return Math.sign(approvedDb) * Math.round(size * 100) / 100;
}

function besselI0(x: number): number {
  let term = 1;
  let sum = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 40; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-12) break;
  }
  return sum;
}

const cleanupKernels = new Map<string, Float64Array>();
/**
 * Half of a symmetric Kaiser windowed-sinc low-pass (centre tap first): flat to about 18.5 kHz, 60 dB down
 * from about 20.5 kHz at 44.1 kHz, so the glitch bursts above the audio band go and nothing audible moves.
 */
function cleanupKernel(cutoffHz: number, widthHz: number, sr: number): Float64Array {
  const key = `${cutoffHz}|${widthHz}|${sr}`;
  const saved = cleanupKernels.get(key);
  if (saved) return saved;
  const attenuation = 60;
  const beta = 0.1102 * (attenuation - 8.7);
  const half = Math.ceil((attenuation - 8) / (2.285 * 2 * Math.PI * (widthHz / sr)) / 2);
  const fc = cutoffHz / sr;
  const h = new Float64Array(half + 1);
  const i0b = besselI0(beta);
  let sum = 0;
  for (let k = 0; k <= half; k++) {
    const sinc = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k);
    const r = k / (half + 1);
    h[k] = sinc * (besselI0(beta * Math.sqrt(1 - r * r)) / i0b);
    sum += k === 0 ? h[k] : 2 * h[k];
  }
  for (let k = 0; k <= half; k++) h[k] /= sum;
  cleanupKernels.set(key, h);
  return h;
}

/** Zero-phase (symmetric FIR) low-pass, so the cleanup moves no transient in time. */
function zeroPhaseLowpass(data: Float32Array, hz: number, sr: number): void {
  const h = cleanupKernel(hz, 2000, sr);
  const half = h.length - 1;
  const n = data.length;
  const x = Float32Array.from(data);
  for (let i = 0; i < n; i++) {
    let acc = h[0] * x[i];
    if (i >= half && i + half < n) {
      for (let k = 1; k <= half; k++) acc += h[k] * (x[i - k] + x[i + k]);
    } else {
      for (let k = 1; k <= half; k++) {
        const a = i - k >= 0 ? x[i - k] : 0;
        const b = i + k < n ? x[i + k] : 0;
        acc += h[k] * (a + b);
      }
    }
    data[i] = acc;
  }
}

/** Energy just under Nyquist relative to the whole signal, in dB: the glitch bursts show up here. */
function nearNyquistDb(channels: Float32Array[], sr: number): number {
  if (sr * 0.5 <= 20500) return -Infinity;
  const hp = [highpass(20500, Math.SQRT1_2, sr), highpass(20500, Math.SQRT1_2, sr)];
  let peak = 0;
  let overall = 0;
  for (const c of channels) {
    const h = runChain(c, hp);
    for (let i = 0; i < c.length; i++) {
      const a = Math.abs(h[i]);
      if (a > peak) peak = a;
      const b = Math.abs(c[i]);
      if (b > overall) overall = b;
    }
  }
  return peak > 0 && overall > 0 ? 20 * Math.log10(peak / overall) : -Infinity;
}

function applyMonoLows(channels: Float32Array[], hz: number, sr: number): boolean {
  if (channels.length < 2) return false;
  const { mid, side } = midSide(channels);
  const hp = highpass(hz, Math.SQRT1_2, sr);
  const sideHigh = runBiquad(runBiquad(side, hp), hp);
  const midHigh = runBiquad(runBiquad(mid, hp), hp);
  let lowSide = 0;
  let lowMid = 0;
  for (let i = 0; i < side.length; i++) {
    lowSide += (side[i] - sideHigh[i]) ** 2;
    lowMid += (mid[i] - midHigh[i]) ** 2;
  }
  // Only when the lows are actually wide: a mono-ish low end is left exactly as it is.
  if (!(lowSide > 0) || 10 * Math.log10(lowSide / (lowMid + 1e-20)) < -20) return false;
  const [l, r] = channels;
  for (let i = 0; i < l.length; i++) {
    l[i] = mid[i] + sideHigh[i];
    r[i] = mid[i] - sideHigh[i];
  }
  return true;
}

function applyToCentre(channels: Float32Array[], chain: Biquad[]): void {
  if (chain.length === 0) return;
  if (channels.length < 2) {
    channels[0].set(runChain(channels[0], chain));
    return;
  }
  const { mid, side } = midSide(channels);
  const shaped = runChain(mid, chain);
  const [l, r] = channels;
  for (let i = 0; i < l.length; i++) {
    l[i] = shaped[i] + side[i];
    r[i] = shaped[i] - side[i];
  }
}

/** Dynamic band cut: y = x + (g - 1) * bandpass(x), with g below 1 only while the band is above its usual level. */
function easeEdge(channels: Float32Array[], sr: number, o: typeof WARM_FINISH.edge): { maxDb: number; activePct: number } {
  const n = channels[0].length;
  if (n === 0 || o.maxDb <= 0) return { maxDb: 0, activePct: 0 };
  const bp = channels.map((c) => runBiquad(c, bandpass(o.hz, o.q, sr)));
  const rm = coeff(5, sr);
  const det = new Float32Array(n);
  let e = 0;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (const b of bp) v = Math.max(v, Math.abs(b[i]));
    e = rm * e + (1 - rm) * v * v;
    det[i] = 10 * Math.log10(e + 1e-20);
  }
  const active: number[] = [];
  for (let i = 0; i < n; i += 64) if (det[i] > -80) active.push(det[i]);
  if (active.length === 0) return { maxDb: 0, activePct: 0 };
  active.sort((a, b) => a - b);
  const threshold = active[Math.min(active.length - 1, Math.floor(active.length * o.percentile))];
  const ra = coeff(3, sr);
  const rr = coeff(150, sr);
  let gr = 0;
  let max = 0;
  let working = 0;
  for (let i = 0; i < n; i++) {
    const over = det[i] - threshold;
    const target = over > 0 ? Math.min(o.maxDb, over * (1 - 1 / o.ratio)) : 0;
    gr = target > gr ? ra * gr + (1 - ra) * target : rr * gr + (1 - rr) * target;
    const g = 10 ** (-gr / 20) - 1;
    for (let c = 0; c < channels.length; c++) channels[c][i] += g * bp[c][i];
    if (gr > 0.25) working++;
    if (gr > max) max = gr;
  }
  return { maxDb: Math.round(max * 100) / 100, activePct: Math.round((1000 * working) / n) / 10 };
}

/** Running RMS level in dB, one value per sample. */
function rmsDb(x: Float32Array, ms: number, sr: number): Float32Array {
  const r = coeff(ms, sr);
  const out = new Float32Array(x.length);
  let e = 0;
  for (let i = 0; i < x.length; i++) {
    e = r * e + (1 - r) * x[i] * x[i];
    out[i] = 10 * Math.log10(e + 1e-20);
  }
  return out;
}

/**
 * S softener on the centre channel: y = mid + (g - 1) * bandpass(mid), with g below 1 only while the S band is above
 * its usual level and loud against the 300 Hz to 4 kHz band. A short look-ahead lets it catch the front of each S.
 * The sides are untouched, so hats and cymbals panned out keep their air. Mono input is left as it is.
 */
export function tameEss(channels: Float32Array[], sr: number, o: typeof WARM_FINISH.ess): { maxDb: number; activePct: number; thresholdDb: number } {
  const none = { maxDb: 0, activePct: 0, thresholdDb: 0 };
  const n = channels[0].length;
  if (n === 0 || channels.length < 2 || o.maxDb <= 0) return none;
  const { mid, side } = midSide(channels);
  const bp = runBiquad(mid, bandpass(o.hz, o.q, sr));
  const det = rmsDb(bp, o.rmsMs, sr);
  const active: number[] = [];
  for (let i = 0; i < n; i += 64) if (det[i] > -80) active.push(det[i]);
  if (active.length === 0) return none;
  active.sort((a, b) => a - b);
  const threshold = active[Math.min(active.length - 1, Math.floor(active.length * o.percentile))];
  const body = runChain(mid, [highpass(300, Math.SQRT1_2, sr), lowpass(4000, Math.SQRT1_2, sr)]);
  const bodyDet = rmsDb(body, o.bodyRmsMs, sr);
  const ra = coeff(o.attackMs, sr);
  const rr = coeff(o.releaseMs, sr);
  const slope = 1 - 1 / o.ratio;
  const gr = new Float32Array(n);
  let g = 0;
  for (let i = 0; i < n; i++) {
    const over = Math.min(det[i] - threshold, det[i] - bodyDet[i] - o.overBodyDb);
    const target = over > 0 ? Math.min(o.maxDb, over * slope) : 0;
    g = target > g ? ra * g + (1 - ra) * target : rr * g + (1 - rr) * target;
    gr[i] = g;
  }
  const la = Math.round((o.lookaheadMs / 1000) * sr);
  const [l, r] = channels;
  let max = 0;
  let working = 0;
  for (let i = 0; i < n; i++) {
    const d = gr[Math.min(n - 1, i + la)];
    const m = mid[i] + (10 ** (-d / 20) - 1) * bp[i];
    l[i] = m + side[i];
    r[i] = m - side[i];
    if (d > 0.25) working++;
    if (d > max) max = d;
  }
  return {
    maxDb: Math.round(max * 100) / 100,
    activePct: Math.round((1000 * working) / n) / 10,
    thresholdDb: Math.round(threshold * 10) / 10,
  };
}

/**
 * Glue: stereo-linked RMS compressor with the bass filtered out of its trigger, threshold found so the
 * average gain reduction while it works is the recipe's amount (about 1.2 dB) on any song.
 */
function glue(channels: Float32Array[], sr: number, o: typeof WARM_FINISH.glue): { thresholdDb: number; avgGrDb: number; maxGrDb: number } {
  const n = channels[0].length;
  if (n === 0 || o.avgGrDb <= 0) return { thresholdDb: 0, avgGrDb: 0, maxGrDb: 0 };
  const hp = highpass(o.sidechainHpHz, Math.SQRT1_2, sr);
  const det = channels.map((c) => runBiquad(c, hp));
  const rm = coeff(o.rmsMs, sr);
  const level = new Float32Array(n);
  let env = 0;
  for (let i = 0; i < n; i++) {
    let x = 0;
    for (const d of det) x = Math.max(x, Math.abs(d[i]));
    env = rm * env + (1 - rm) * x * x;
    level[i] = 10 * Math.log10(env + 1e-24);
  }
  const ra = coeff(o.attackMs, sr);
  const rr = coeff(o.releaseMs, sr);
  const slope = 1 - 1 / o.ratio;
  const knee = o.kneeDb;
  const run = (thresholdDb: number, apply: boolean) => {
    let gr = 0;
    let sum = 0;
    let count = 0;
    let max = 0;
    for (let i = 0; i < n; i++) {
      const over = level[i] - thresholdDb;
      let target = 0;
      if (over > knee / 2) target = over * slope;
      else if (over > -knee / 2) target = ((over + knee / 2) ** 2 / (2 * knee)) * slope;
      gr = target > gr ? ra * gr + (1 - ra) * target : rr * gr + (1 - rr) * target;
      if (gr > 0.5) {
        sum += gr;
        count++;
      }
      if (gr > max) max = gr;
      if (apply && gr > 0) {
        const g = 10 ** (-gr / 20);
        for (const c of channels) c[i] *= g;
      }
    }
    return { avg: count ? sum / count : 0, max };
  };
  let lo = -70;
  let hi = 0;
  for (let k = 0; k < 16; k++) {
    const mid = (lo + hi) / 2;
    if (run(mid, false).avg > o.avgGrDb) lo = mid;
    else hi = mid;
  }
  const thresholdDb = (lo + hi) / 2;
  const r = run(thresholdDb, true);
  return { thresholdDb: Math.round(thresholdDb * 10) / 10, avgGrDb: Math.round(r.avg * 100) / 100, maxGrDb: Math.round(r.max * 10) / 10 };
}

// ── 4x oversampled soft clip ──

const OS = 4;
const TAPS = 129;
const HALF = (TAPS - 1) / 2;
let osPhases: Float64Array[] | null = null;
let osKernel: Float64Array | null = null;
/** Blackman windowed-sinc at about 19.9 kHz of a 44.1 kHz song (0.113 of the 4x rate), unity gain. */
function oversampleKernel(): Float64Array {
  if (osKernel) return osKernel;
  const h = new Float64Array(TAPS);
  const fc = 0.113;
  let sum = 0;
  for (let k = 0; k < TAPS; k++) {
    const t = k - HALF;
    const sinc = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * k) / (TAPS - 1)) + 0.08 * Math.cos((4 * Math.PI * k) / (TAPS - 1));
    h[k] = sinc * w;
    sum += h[k];
  }
  for (let k = 0; k < TAPS; k++) h[k] /= sum;
  osKernel = h;
  return h;
}
/** Polyphase split of the kernel for upsampling: phase p holds OS * h[p + OS*q]. */
function upsamplePhases(): Float64Array[] {
  if (osPhases) return osPhases;
  const h = oversampleKernel();
  osPhases = [];
  for (let p = 0; p < OS; p++) {
    const taps = new Float64Array(Math.ceil((TAPS - p) / OS));
    for (let q = 0; q < taps.length; q++) taps[q] = OS * h[p + OS * q];
    osPhases.push(taps);
  }
  return osPhases;
}

/**
 * Soft clip above kneeFraction of the ceiling, smoothly up to the ceiling, at 4x the sample rate.
 *
 * Works on the clipping residual: the song is reconstructed at 4x only around its loud samples, and only the
 * part the clipper takes off is band-limited back down and subtracted. Everything under the knee stays
 * exactly as it was, and a full song takes a fraction of the time of resampling all of it.
 * Returns how many dB came off the loudest oversampled point.
 */
export function softClip4x(channels: Float32Array[], ceilingDb: number, kneeFraction: number): number {
  const h = oversampleKernel();
  const phases = upsamplePhases();
  const ceiling = 10 ** (ceilingDb / 20);
  const t = ceiling * kneeFraction;
  const span = ceiling - t;
  // A band-limited waveform does not rise to twice its neighbouring samples in real music, so gaps whose
  // two samples both sit under half the knee cannot reach it.
  const gate = t * 0.5;
  const delay = HALF / OS; // the upsampler's delay, in samples
  let before = 0;
  let after = 0;
  for (const x of channels) {
    const n = x.length;
    let residual: Float32Array | null = null;
    for (let j = 0; j < n; j++) {
      if (Math.abs(x[j]) < gate && (j + 1 >= n || Math.abs(x[j + 1]) < gate)) continue;
      const base = j + delay; // y[OS*base + p] is the song at time j + p/OS
      for (let p = 0; p < OS; p++) {
        const taps = phases[p];
        let acc = 0;
        if (base - (taps.length - 1) >= 0 && base < n) {
          for (let q = 0; q < taps.length; q++) acc += x[base - q] * taps[q];
        } else {
          for (let q = 0; q < taps.length; q++) {
            const idx = base - q;
            if (idx >= 0 && idx < n) acc += x[idx] * taps[q];
          }
        }
        const a = Math.abs(acc);
        if (a > before) before = a;
        if (a <= t) continue;
        const d = Math.sign(acc) * (t + span * Math.tanh((a - t) / span)) - acc;
        residual ??= new Float32Array(n);
        // band-limit the residual back to the sample rate: output i gets y[OS*i + 2*HALF - k] * h[k]
        const m = OS * base + p;
        const k0 = (((2 * HALF - m) % OS) + OS) % OS;
        for (let k = k0; k < TAPS; k += OS) {
          const i = (m + k - 2 * HALF) / OS;
          if (i >= 0 && i < n) residual[i] += d * h[k];
        }
      }
    }
    if (residual) for (let i = 0; i < n; i++) x[i] += residual[i];
    for (let i = 0; i < n; i++) {
      const a = Math.abs(x[i]);
      if (a > after) after = a;
    }
  }
  return before > 0 && after > 0 ? Math.max(0, 20 * Math.log10(before / after)) : 0;
}

/** Plain soft clip at the sample rate: only used to find the gain quickly before the real 4x pass. */
function softClipFast(channels: Float32Array[], ceilingDb: number, kneeFraction: number): void {
  const ceiling = 10 ** (ceilingDb / 20);
  const t = ceiling * kneeFraction;
  const span = ceiling - t;
  for (const x of channels) {
    for (let i = 0; i < x.length; i++) {
      const a = Math.abs(x[i]);
      if (a > t) x[i] = Math.sign(x[i]) * (t + span * Math.tanh((a - t) / span));
    }
  }
}

let tpInterp: Interpolator | null = null;

/**
 * Stereo-linked lookahead limiter that also sees the peaks between samples (4x reconstruction), so the
 * delivered file holds its true-peak ceiling. Gain is the average of the previous lookahead window-minimums
 * of the needed gain, so it never lets a peak through and never clicks; release is slower than the ramp.
 */
export function limitTruePeak(
  channels: Float32Array[],
  sr: number,
  ceilingDb: number,
  options: { lookaheadMs?: number; releaseMs?: number; truePeak?: boolean } = {}
): void {
  const n = channels[0]?.length ?? 0;
  if (n === 0) return;
  tpInterp ??= makeInterpolator(4, 12, 'blackman');
  const ceiling = 10 ** (ceilingDb / 20);
  const near = ceiling * 0.5;
  const lookahead = Math.max(1, Math.round(((options.lookaheadMs ?? 3) / 1000) * sr));
  const releaseStep = 1 - Math.exp(-1 / Math.max(1, ((options.releaseMs ?? 120) / 1000) * sr));
  const need = new Float32Array(n);
  let anyOver = false;
  for (let i = 0; i < n; i++) {
    let peak = 0;
    for (const c of channels) {
      let a = Math.abs(c[i]);
      if (options.truePeak !== false && i + 1 < n && (a >= near || Math.abs(c[i + 1]) >= near)) {
        a = Math.max(a, gapPeak(c, i, tpInterp));
      }
      if (a > peak) peak = a;
    }
    need[i] = peak > ceiling ? ceiling / peak : 1;
    if (peak > ceiling) anyOver = true;
  }
  if (!anyOver) return;
  // A gap's peak sits between i and i+1, so the gain must hold at both ends of it.
  for (let i = n - 1; i > 0; i--) if (need[i - 1] < need[i]) need[i] = need[i - 1];
  const slideMin = new Float32Array(n);
  const deque = new Int32Array(n + 1);
  let head = 0;
  let tail = 0;
  for (let i = n - 1; i >= 0; i--) {
    while (tail > head && need[deque[tail - 1]] >= need[i]) tail--;
    deque[tail++] = i;
    while (deque[head] > i + lookahead - 1) head++;
    slideMin[i] = need[deque[head]];
  }
  let runningSum = 0;
  let prevGain = 1;
  for (let i = 0; i < n; i++) {
    runningSum += slideMin[i];
    if (i >= lookahead) runningSum -= slideMin[i - lookahead];
    const avg = runningSum / Math.min(lookahead, i + 1);
    const released = prevGain + (1 - prevGain) * releaseStep;
    const gain = Math.min(avg, released);
    prevGain = gain;
    for (const c of channels) c[i] *= gain;
  }
}

function fadeOut(channels: Float32Array[], sr: number, ms: number): void {
  const n = channels[0]?.length ?? 0;
  const f = Math.min(n, Math.round((ms / 1000) * sr));
  for (const c of channels) for (let i = 0; i < f; i++) c[n - f + i] *= 1 - (i + 1) / f;
}

const copyOf = (channels: Float32Array[]) => channels.map((c) => Float32Array.from(c));

/** Step 1 of the finish, on its own: glitch bursts above the audio band, subsonic rumble, wide lows. */
export function warmRepair(channels: Float32Array[], sr: number): { cleanedBursts: boolean; monoLows: boolean } {
  const W = WARM_FINISH;
  const cleanedBursts = nearNyquistDb(channels, sr) > -20;
  const cleanupHz = Math.min(W.cleanupHz, sr * 0.45);
  for (const c of channels) zeroPhaseLowpass(c, cleanupHz, sr);
  const subsonic = [highpass(W.subsonicHz, 0.5412, sr), highpass(W.subsonicHz, 1.3066, sr)];
  for (const c of channels) c.set(runChain(c, subsonic));
  return { cleanedBursts, monoLows: applyMonoLows(channels, W.monoBelowHz, sr) };
}

/**
 * Finish a stereo (or mono) mix in place with the warm recipe, to the loudness target and true-peak ceiling.
 */
export function applyWarmFinish(channels: Float32Array[], sr: number, options: WarmFinishOptions): WarmFinishReport {
  const W = WARM_FINISH;
  const report: WarmFinishReport = {
    finalLufs: -Infinity,
    truePeakDb: -Infinity,
    gainDb: 0,
    tone: { bodyDb: 0, wordsDb: 0, thumpDb: 0, hatsDb: 0 },
    edge: { maxDb: 0, activePct: 0 },
    ess: { maxDb: 0, activePct: 0, thresholdDb: 0 },
    glue: { thresholdDb: 0, avgGrDb: 0, maxGrDb: 0 },
    clipOffDb: 0,
    passes: 0,
    monoLows: false,
    cleanedBursts: false,
  };
  const n = channels[0]?.length ?? 0;
  if (n === 0 || !Number.isFinite(options.targetLufs)) return report;

  // 1. Repair: glitch bursts above the audio band, subsonic rumble, wide lows.
  Object.assign(report, warmRepair(channels, sr));

  // 2. Tone, sized to the song.
  const song = bandLevels(channels, sr);
  const ref = WARM_REFERENCE_BANDS;
  const tone = {
    bodyDb: sizeMove(W.body.db, song.body, ref.body),
    wordsDb: sizeMove(W.words.db, song.words, ref.words),
    thumpDb: sizeMove(W.thump.db, song.thump, ref.thump),
    hatsDb: sizeMove(W.hats.db, song.hats, ref.hats),
  };
  report.tone = tone;
  const stereoChain: Biquad[] = [];
  if (tone.bodyDb !== 0) stereoChain.push(peaking(W.body.hz, W.body.q, tone.bodyDb, sr));
  if (tone.hatsDb !== 0) stereoChain.push(highShelf(W.hats.hz, tone.hatsDb, sr));
  if (stereoChain.length) for (const c of channels) c.set(runChain(c, stereoChain));
  const centreChain: Biquad[] = [];
  if (tone.wordsDb !== 0) centreChain.push(peaking(W.words.hz, W.words.q, tone.wordsDb, sr));
  if (tone.thumpDb !== 0) centreChain.push(peaking(W.thump.hz, W.thump.q, tone.thumpDb, sr));
  applyToCentre(channels, centreChain);
  report.edge = easeEdge(channels, sr, W.edge);
  report.ess = tameEss(channels, sr, W.ess);

  // 3. Glue.
  report.glue = glue(channels, sr, W.glue);

  // 4. Loudness: find the gain quickly at the sample rate, then do the real 4x clip and true-peak limit.
  const ceil = options.ceilingDb - W.limiter.marginDb;
  const clipCeil = ceil + W.clip.aboveCeilingDb;
  const pre = copyOf(channels);
  const startLufs = integratedLoudness(pre, sr);
  if (!Number.isFinite(startLufs)) return report;
  let gainDb = options.targetLufs - startLufs;
  const render = (g: number, real: boolean, limitDb = ceil) => {
    const x = copyOf(pre);
    const k = 10 ** (g / 20);
    for (const c of x) for (let i = 0; i < c.length; i++) c[i] *= k;
    let clipOff = 0;
    if (real) clipOff = softClip4x(x, clipCeil, W.clip.kneeFraction);
    else softClipFast(x, clipCeil, W.clip.kneeFraction);
    limitTruePeak(x, sr, limitDb, { lookaheadMs: W.limiter.lookaheadMs, releaseMs: W.limiter.releaseMs, truePeak: real });
    return { x, clipOff };
  };
  for (let k = 0; k < 4; k++) {
    const l = integratedLoudness(render(gainDb, false).x, sr);
    if (!Number.isFinite(l) || Math.abs(l - options.targetLufs) < 0.05) break;
    gainDb += options.targetLufs - l;
  }
  // Real passes: the limiter reads the peaks between samples with a short interpolator, and the delivery meter is
  // finer, so aim the limiter lower by whatever the meter still finds over, and correct the gain by the loudness
  // error, until both land.
  const tpGoal = options.ceilingDb - 0.02;
  let limCeil = ceil;
  let out = render(gainDb, true, limCeil);
  let lufs = integratedLoudness(out.x, sr);
  report.passes = 1;
  for (let pass = 2; pass <= 3; pass++) {
    const over = truePeakDb(out.x) - tpGoal;
    const miss = Number.isFinite(lufs) ? options.targetLufs - lufs : 0;
    if (over <= 0 && Math.abs(miss) <= 0.05) break;
    if (over > 0) limCeil -= over + 0.01;
    gainDb += miss;
    out = render(gainDb, true, limCeil);
    lufs = integratedLoudness(out.x, sr);
    report.passes = pass;
  }
  fadeOut(out.x, sr, W.fadeMs);
  // Safety: if the meter still finds a few hundredths over the ceiling, trim them.
  const left = truePeakDb(out.x) - tpGoal;
  if (left > 0) {
    const k = 10 ** (-left / 20);
    for (const c of out.x) for (let i = 0; i < c.length; i++) c[i] *= k;
    lufs -= left;
  }
  for (let c = 0; c < channels.length; c++) channels[c].set(out.x[c]);
  report.gainDb = Math.round(gainDb * 100) / 100;
  report.clipOffDb = Math.round(out.clipOff * 100) / 100;
  report.finalLufs = Math.round(lufs * 100) / 100;
  report.truePeakDb = Math.round(truePeakDb(channels) * 100) / 100;
  return report;
}
