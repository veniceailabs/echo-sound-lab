/**
 * Starter beats: full-length instrumentals made right here in the browser, so anyone can start a song
 * without owning a beat file.
 *
 * Every sound is synthesized from scratch (oscillators, filtered noise, FM keys, plucked strings) with
 * seeded randomness, so a beat comes out the same every time, needs no download, and uses nobody's samples.
 * Each beat is arranged like a real song: Intro, Verse, Hook, Verse, Hook, Outro. The verses leave room for a
 * voice; the hooks add a melody and more energy.
 *
 * The finished beat sits at -14 LUFS with its true peak under -1 dBTP, so it plays at a comfortable level in
 * headphones while recording and leaves room for the vocal when the song is finished.
 */

import { integratedLoudness, truePeakLinear } from './dsp/loudness';
import { applyLookaheadLimiter } from './postProcessing';

import {
  STARTER_BEATS, STARTER_BEAT_LUFS,
  type RenderedStarterBeat, type SectionName, type StarterBeatId, type StarterBeatInfo, type StarterBeatSection,
} from './starterBeatCatalog';

export {
  STARTER_BEATS, STARTER_BEAT_LUFS,
  type RenderedStarterBeat, type SectionName, type StarterBeatId, type StarterBeatInfo, type StarterBeatSection,
};

const LIMIT_CEILING_DB = -1.5;
const TRUE_PEAK_MAX_DB = -1.2;
const TAIL_SECONDS = 2.5;

const ARRANGEMENT: ReadonlyArray<[SectionName, number]> = [
  ['Intro', 4], ['Verse', 8], ['Hook', 8], ['Verse', 8], ['Hook', 8], ['Outro', 4],
];

// ── small DSP toolkit ──

type Rng = () => number;

function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TWO_PI = 2 * Math.PI;
const mtof = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);
const cents = (c: number) => Math.pow(2, c / 1200);

interface Stereo { L: Float32Array; R: Float32Array }

/** RBJ biquad, processed in place. */
function biquad(x: Float32Array, type: 'lowpass' | 'highpass' | 'bandpass', freq: number, q: number, sr: number): Float32Array {
  return runBiquad(x, biquadCoefficients(type, freq, q, sr));
}

interface Coeffs { b0: number; b1: number; b2: number; a1: number; a2: number }

function biquadCoefficients(type: 'lowpass' | 'highpass' | 'bandpass', freq: number, q: number, sr: number): Coeffs {
  const f = Math.min(freq, sr * 0.45);
  const w = (TWO_PI * f) / sr;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  let b0: number; let b1: number; let b2: number;
  if (type === 'lowpass') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; }
  else if (type === 'highpass') { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; }
  else { b0 = alpha; b1 = 0; b2 = -alpha; }
  const a0 = 1 + alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

/** RBJ high shelf (slope 1): lifts or cuts everything above `freq` by `gainDb`. */
function highShelf(x: Float32Array, freq: number, gainDb: number, sr: number): Float32Array {
  const A = Math.pow(10, gainDb / 40);
  const w = (TWO_PI * Math.min(freq, sr * 0.45)) / sr;
  const cos = Math.cos(w);
  const alpha = (Math.sin(w) / 2) * Math.SQRT2;
  const sq = 2 * Math.sqrt(A) * alpha;
  const a0 = (A + 1) - (A - 1) * cos + sq;
  return runBiquad(x, {
    b0: (A * ((A + 1) + (A - 1) * cos + sq)) / a0,
    b1: (-2 * A * ((A - 1) + (A + 1) * cos)) / a0,
    b2: (A * ((A + 1) + (A - 1) * cos - sq)) / a0,
    a1: (2 * ((A - 1) - (A + 1) * cos)) / a0,
    a2: ((A + 1) - (A - 1) * cos - sq) / a0,
  });
}

function runBiquad(x: Float32Array, c: Coeffs): Float32Array {
  let z1 = 0; let z2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const y = c.b0 * v + z1;
    z1 = c.b1 * v - c.a1 * y + z2;
    z2 = c.b2 * v - c.a2 * y;
    x[i] = y;
  }
  return x;
}

function noise(n: number, rng: Rng): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = rng() * 2 - 1;
  return out;
}

/** A short linear fade at the end so a sound never stops with a click. */
function fadeEnd(x: Float32Array, sr: number, seconds = 0.01): Float32Array {
  const n = Math.min(x.length, Math.round(seconds * sr));
  for (let i = 0; i < n; i++) x[x.length - 1 - i] *= i / n;
  return x;
}

function polyBlep(t: number, dt: number): number {
  if (t < dt) { const u = t / dt; return u + u - u * u - 1; }
  if (t > 1 - dt) { const u = (t - 1) / dt; return u * u + u + u + 1; }
  return 0;
}

// ── drums ──

interface KickShape { base: number; sweep: number; sweepTau: number; decay: number; drive: number; click: number }

function kick(sr: number, p: KickShape, rng: Rng): Float32Array {
  const n = Math.round(sr * p.decay * 4.5);
  const out = new Float32Array(n);
  let phase = 0;
  const norm = Math.tanh(p.drive);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    phase += (TWO_PI * (p.base + p.sweep * Math.exp(-t / p.sweepTau))) / sr;
    const amp = Math.min(1, t / 0.0015) * Math.exp(-t / p.decay);
    let s = Math.sin(phase) * amp;
    if (t < 0.004) s += p.click * (rng() * 2 - 1) * (1 - t / 0.004);
    out[i] = Math.tanh(p.drive * s) / norm;
  }
  return fadeEnd(out, sr);
}

function snare(sr: number, rng: Rng, opts: { tone: number; noiseDecay: number; bright: number }): Float32Array {
  const n = Math.round(sr * opts.noiseDecay * 5);
  const body = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    body[i] = Math.exp(-t / 0.055) * (0.6 * Math.sin(TWO_PI * opts.tone * t) + 0.35 * Math.sin(TWO_PI * opts.tone * 1.75 * t));
  }
  const rattle = noise(n, rng);
  for (let i = 0; i < n; i++) rattle[i] *= Math.min(1, (i / sr) / 0.001) * Math.exp(-(i / sr) / opts.noiseDecay);
  biquad(rattle, 'bandpass', opts.bright, 0.6, sr);
  biquad(rattle, 'highpass', 280, 0.7, sr);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = 0.55 * body[i] + 1.6 * rattle[i];
  return fadeEnd(out, sr);
}

function clap(sr: number, rng: Rng): Float32Array {
  const n = Math.round(sr * 0.45);
  const out = noise(n, rng);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let env = 0;
    for (const start of [0, 0.011, 0.022]) if (t >= start) env = Math.max(env, Math.exp(-(t - start) / 0.0065));
    if (t >= 0.031) env = Math.max(env, 0.75 * Math.exp(-(t - 0.031) / 0.085));
    out[i] *= env;
  }
  biquad(out, 'bandpass', 1150, 0.9, sr);
  biquad(out, 'highpass', 500, 0.7, sr);
  for (let i = 0; i < n; i++) out[i] *= 2.2;
  return fadeEnd(out, sr);
}

const HAT_PARTIALS = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];

function hat(sr: number, rng: Rng, decay: number): Float32Array {
  const n = Math.round(sr * Math.max(0.06, decay * 5));
  const out = new Float32Array(n);
  const phases = HAT_PARTIALS.map(() => rng());
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let metal = 0;
    for (let k = 0; k < HAT_PARTIALS.length; k++) metal += ((HAT_PARTIALS[k] * t + phases[k]) % 1) < 0.5 ? 1 : -1;
    out[i] = (0.1 * metal + 0.45 * (rng() * 2 - 1)) * Math.min(1, t / 0.0005) * Math.exp(-t / decay);
  }
  biquad(out, 'bandpass', 9500, 0.7, sr);
  biquad(out, 'highpass', 6500, 0.7, sr);
  for (let i = 0; i < n; i++) out[i] *= 2.5;
  return fadeEnd(out, sr);
}

function shaker(sr: number, rng: Rng): Float32Array {
  const n = Math.round(sr * 0.2);
  const out = noise(n, rng);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    out[i] *= Math.min(1, t / 0.012) * Math.exp(-Math.max(0, t - 0.012) / 0.045);
  }
  biquad(out, 'bandpass', 5800, 1.1, sr);
  for (let i = 0; i < n; i++) out[i] *= 2.5;
  return fadeEnd(out, sr);
}

function rim(sr: number, rng: Rng): Float32Array {
  const n = Math.round(sr * 0.09);
  const click = noise(n, rng);
  for (let i = 0; i < n; i++) click[i] *= Math.exp(-(i / sr) / 0.003);
  biquad(click, 'bandpass', 3200, 1, sr);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    out[i] = 0.7 * Math.sin(TWO_PI * 1680 * t) * Math.exp(-t / 0.011) + 0.35 * Math.sin(TWO_PI * 470 * t) * Math.exp(-t / 0.018) + 1.2 * click[i];
  }
  return fadeEnd(out, sr);
}

// ── bass ──

/** Trap 808: a sine with a punchy start, a long decay and soft saturation so it is heard on small speakers. */
function bass808(sr: number, midi: number, seconds: number, glideFrom?: number): Float32Array {
  const f = mtof(midi);
  const fFrom = glideFrom === undefined ? f : mtof(glideFrom);
  const n = Math.round(sr * (seconds + 0.05));
  const out = new Float32Array(n);
  const drive = 2.4;
  const norm = Math.tanh(drive);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const glide = fFrom * Math.pow(f / fFrom, Math.min(1, t / 0.09));
    phase += (TWO_PI * glide * (1 + 0.5 * Math.exp(-t / 0.012))) / sr;
    let amp = Math.min(1, t / 0.002) * Math.exp(-t / 1.4);
    if (t > seconds) amp *= Math.max(0, 1 - (t - seconds) / 0.05);
    out[i] = (Math.tanh(drive * Math.sin(phase)) / norm) * amp;
  }
  return out;
}

/** Round plucked bass (lo-fi, pop): a few harmonics that fade, gently filtered. */
function pluckBass(sr: number, midi: number, seconds: number): Float32Array {
  const f = mtof(midi);
  const n = Math.round(sr * (seconds + 0.04));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const ph = TWO_PI * f * t;
    let amp = Math.min(1, t / 0.004) * Math.exp(-t / 0.55);
    if (t > seconds) amp *= Math.max(0, 1 - (t - seconds) / 0.04);
    const bright = Math.exp(-t / 0.08);
    out[i] = amp * (Math.sin(ph) + (0.28 + 0.3 * bright) * Math.sin(2 * ph) + 0.12 * bright * Math.sin(3 * ph));
  }
  biquad(out, 'lowpass', 1100, 0.7, sr);
  return out;
}

/** House bass: saw plus sub through a filter that closes quickly after each note starts. */
function sawBass(sr: number, midi: number, seconds: number): Float32Array {
  const f = mtof(midi);
  const n = Math.round(sr * (seconds + 0.03));
  const out = new Float32Array(n);
  const dt = f / sr;
  let p = 0; let y1 = 0; let y2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const saw = 2 * p - 1 - polyBlep(p, dt);
    p += dt; if (p >= 1) p -= 1;
    const cutoff = 220 + 1900 * Math.exp(-t / 0.05);
    const a = 1 - Math.exp((-TWO_PI * cutoff) / sr);
    y1 += a * (saw - y1); y2 += a * (y1 - y2);
    let amp = Math.min(1, t / 0.003);
    if (t > seconds) amp *= Math.max(0, 1 - (t - seconds) / 0.03);
    out[i] = amp * (0.7 * y2 + 0.55 * Math.sin(TWO_PI * f * t));
  }
  return out;
}

// ── keys, pads and leads ──

/** Detuned saw pad, soft attack, warm filter. Stereo from different detunes on each side. */
function pad(sr: number, notes: number[], seconds: number, rng: Rng, cutoff = 1900): Stereo {
  const n = Math.round(sr * (seconds + 0.6));
  const L = new Float32Array(n); const R = new Float32Array(n);
  const detL = [-9, 0, 7]; const detR = [-5, 3, 10];
  const scale = 1 / (3 * notes.length);
  for (const midi of notes) {
    const f = mtof(midi);
    for (let v = 0; v < 3; v++) {
      const dl = (f * cents(detL[v])) / sr; const dr = (f * cents(detR[v])) / sr;
      let pl = rng(); let pr = rng();
      for (let i = 0; i < n; i++) {
        L[i] += (2 * pl - 1 - polyBlep(pl, dl)) * scale;
        R[i] += (2 * pr - 1 - polyBlep(pr, dr)) * scale;
        pl += dl; if (pl >= 1) pl -= 1;
        pr += dr; if (pr >= 1) pr -= 1;
      }
    }
  }
  for (const ch of [L, R]) {
    biquad(ch, 'lowpass', cutoff, 0.6, sr);
    biquad(ch, 'lowpass', cutoff * 2.2, 0.5, sr);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      let env = Math.min(1, t / 0.22);
      if (t > seconds) env *= Math.max(0, 1 - (t - seconds) / 0.6);
      ch[i] *= env;
    }
  }
  return { L, R };
}

/** Electric piano: two-operator FM with a bright start that mellows, plus a gentle stereo tremolo. */
function epiano(sr: number, notes: number[], seconds: number, velocity: number): Stereo {
  const n = Math.round(sr * (seconds + 0.5));
  const mono = new Float32Array(n);
  const scale = 1 / notes.length;
  const tineEnd = Math.min(n, Math.round(sr * 0.12));
  for (const midi of notes) {
    const f = mtof(midi);
    const w = (TWO_PI * f) / sr;
    const decay = 1.8 * Math.pow(220 / f, 0.3);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const index = (1.4 * velocity) * Math.exp(-t / 0.28) + 0.12;
      let amp = Math.min(1, t / 0.003) * Math.exp(-t / decay);
      if (t > seconds) amp *= Math.max(0, 1 - (t - seconds) / 0.35);
      const ph = w * i;
      let s = Math.sin(ph + index * Math.sin(ph));
      if (i < tineEnd) s += 0.06 * velocity * Math.exp(-t / 0.015) * Math.sin(7 * ph);
      mono[i] += s * amp * scale;
    }
  }
  const L = new Float32Array(n); const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const trem = 0.18 * Math.sin((TWO_PI * 4.2 * i) / sr);
    L[i] = mono[i] * (1 + trem);
    R[i] = mono[i] * (1 - trem);
  }
  biquad(L, 'lowpass', 4200, 0.6, sr);
  biquad(R, 'lowpass', 4200, 0.6, sr);
  return { L, R };
}

/** Bell: FM with an inharmonic ratio, long ring. */
function bell(sr: number, midi: number): Float32Array {
  const f = mtof(midi);
  const n = Math.round(sr * 1.8);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const index = 2.2 * Math.exp(-t / 0.18) + 0.25;
    out[i] = Math.min(1, t / 0.002) * Math.exp(-t / 0.55) * Math.sin(TWO_PI * f * t + index * Math.sin(TWO_PI * f * 3.5 * t));
  }
  return fadeEnd(out, sr, 0.05);
}

/** Plucked string (Karplus-Strong with an allpass for exact tuning). */
function pluck(sr: number, midi: number, seconds: number, rng: Rng, brightness = 0.6): Float32Array {
  const f = mtof(midi);
  const period = sr / f;
  const N = Math.max(2, Math.floor(period - 0.5 - 0.001));
  const frac = period - 0.5 - N;
  const C = (1 - frac) / (1 + frac);
  const n = Math.round(sr * (seconds + 0.05));
  const out = new Float32Array(n);
  const burst = noise(N, rng);
  let lp = 0;
  for (let i = 0; i < N; i++) { lp += brightness * (burst[i] - lp); burst[i] = lp; }
  let apX1 = 0; let apY1 = 0;
  for (let i = 0; i < n; i++) {
    const a = i - N >= 0 ? out[i - N] : 0;
    const b = i - N - 1 >= 0 ? out[i - N - 1] : 0;
    const avg = 0.4985 * (a + b);
    const ap = C * avg + apX1 - C * apY1;
    apX1 = avg; apY1 = ap;
    out[i] = (i < N ? burst[i] : 0) + ap;
  }
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (t > seconds) out[i] *= Math.max(0, 1 - (t - seconds) / 0.05);
  }
  return out;
}

/** Soft whistle-like lead: sine with a touch of breath and a delayed vibrato. */
function lead(sr: number, midi: number, seconds: number, rng: Rng): Float32Array {
  const f = mtof(midi);
  const n = Math.round(sr * (seconds + 0.1));
  const out = new Float32Array(n);
  const breath = noise(n, rng);
  biquad(breath, 'bandpass', f * 2, 2, sr);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const vib = 1 + 0.004 * Math.min(1, Math.max(0, (t - 0.15) / 0.2)) * Math.sin(TWO_PI * 5.4 * t);
    phase += (TWO_PI * f * vib) / sr;
    let amp = Math.min(1, t / 0.03);
    if (t > seconds) amp *= Math.max(0, 1 - (t - seconds) / 0.1);
    out[i] = amp * (Math.sin(phase) + 0.14 * Math.sin(2 * phase) + 0.05 * Math.sin(3 * phase) + 0.12 * breath[i]);
  }
  return out;
}

/** Saw pluck for house stabs: bright for a moment, then the filter closes. */
function stab(sr: number, notes: number[], seconds: number): Float32Array {
  const n = Math.round(sr * (seconds + 0.12));
  const out = new Float32Array(n);
  for (const midi of notes) {
    const f = mtof(midi);
    const dt = f / sr;
    let p = 0; let y1 = 0; let y2 = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const saw = 2 * p - 1 - polyBlep(p, dt);
      p += dt; if (p >= 1) p -= 1;
      const a = 1 - Math.exp((-TWO_PI * (500 + 4200 * Math.exp(-t / 0.07))) / sr);
      y1 += a * (saw - y1); y2 += a * (y1 - y2);
      out[i] += (y2 * Math.min(1, t / 0.002) * Math.exp(-t / 0.18)) / notes.length;
    }
  }
  return fadeEnd(out, sr, 0.03);
}

// ── room ──

/**
 * A small, smooth room (Freeverb-style combs and allpasses) for the send bus. It runs at half the sample
 * rate, which halves the cost; the room is darkened above 9 kHz anyway, so nothing audible is lost.
 */
function room(send: Stereo, sr: number, size = 0.8, damp = 0.3): Stereo {
  const half = sr / 2;
  const scale = half / 44100;
  const combs = [1116, 1277, 1356, 1491].map((d) => d * 2);
  const allpasses = [556, 441].map((d) => d * 2);
  const n = send.L.length;
  const m = Math.floor(n / 2);
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = 0.5 * (send.L[i] + send.R[i]);
  biquad(mono, 'highpass', 250, 0.7, sr);
  biquad(mono, 'lowpass', 9000, 0.7, sr);
  const down = new Float32Array(m);
  for (let i = 0; i < m; i++) down[i] = 0.5 * (mono[2 * i] + mono[2 * i + 1]);
  const run = (spread: number) => {
    const out = new Float32Array(m);
    for (const len0 of combs) {
      const len = Math.max(1, Math.round((len0 + spread) * scale));
      const buf = new Float32Array(len);
      let idx = 0; let store = 0;
      for (let i = 0; i < m; i++) {
        const y = buf[idx];
        store = y * (1 - damp) + store * damp;
        buf[idx] = down[i] + store * size;
        out[i] += y;
        if (++idx >= len) idx = 0;
      }
    }
    for (const len0 of allpasses) {
      const len = Math.max(1, Math.round((len0 + spread) * scale));
      const buf = new Float32Array(len);
      let idx = 0;
      for (let i = 0; i < m; i++) {
        const bufOut = buf[idx];
        const x = out[i];
        out[i] = -x + bufOut;
        buf[idx] = x + bufOut * 0.5;
        if (++idx >= len) idx = 0;
      }
    }
    const up = new Float32Array(n);
    for (let i = 0; i < m; i++) {
      const a = out[i] * 0.075;
      const b = i + 1 < m ? out[i + 1] * 0.075 : 0;
      up[2 * i] = a;
      up[2 * i + 1] = 0.5 * (a + b);
    }
    return biquad(up, 'lowpass', 9000, 0.7, sr);
  };
  return { L: run(0), R: run(46) };
}

// ── song builder ──

type BusName = 'drums' | 'bass' | 'music' | 'lead';

class SongBuilder {
  readonly sr: number;
  readonly stepSeconds: number;
  readonly barSeconds: number;
  readonly totalBars: number;
  readonly length: number;
  readonly buses: Record<BusName, Stereo>;
  readonly send: Stereo;
  readonly kickTimes: number[] = [];
  readonly sections: StarterBeatSection[] = [];
  private readonly sectionOfBar: SectionName[] = [];

  constructor(sr: number, bpm: number, private readonly swing = 0) {
    this.sr = sr;
    this.stepSeconds = 60 / bpm / 4;
    this.barSeconds = this.stepSeconds * 16;
    let bar = 0;
    for (const [name, bars] of ARRANGEMENT) {
      this.sections.push({ name, startBar: bar, bars });
      for (let b = 0; b < bars; b++) this.sectionOfBar.push(name);
      bar += bars;
    }
    this.totalBars = bar;
    this.length = Math.round((this.totalBars * this.barSeconds + TAIL_SECONDS) * sr);
    const stereo = (): Stereo => ({ L: new Float32Array(this.length), R: new Float32Array(this.length) });
    this.buses = { drums: stereo(), bass: stereo(), music: stereo(), lead: stereo() };
    this.send = stereo();
  }

  section(bar: number): SectionName { return this.sectionOfBar[bar]; }

  /** Bar positions within the current section (0-based) and the section's length. */
  barInSection(bar: number): number {
    const s = this.sections.find((x) => bar >= x.startBar && bar < x.startBar + x.bars);
    return s ? bar - s.startBar : 0;
  }

  time(bar: number, step: number): number {
    const swingOffset = Math.floor(step) % 2 === 1 ? this.swing * this.stepSeconds : 0;
    return (bar * 16 + step) * this.stepSeconds + swingOffset;
  }

  steps(count: number): number { return count * this.stepSeconds; }

  add(bus: BusName, src: Float32Array | Stereo, atSeconds: number, gain: number, pan = 0, send = 0): void {
    const start = Math.round(atSeconds * this.sr);
    const target = this.buses[bus];
    const theta = ((pan + 1) * Math.PI) / 4;
    const gl = gain * Math.cos(theta) * Math.SQRT2;
    const gr = gain * Math.sin(theta) * Math.SQRT2;
    const srcL = src instanceof Float32Array ? src : src.L;
    const srcR = src instanceof Float32Array ? src : src.R;
    const end = Math.min(this.length, start + srcL.length);
    for (let i = Math.max(0, start); i < end; i++) {
      const l = srcL[i - start] * gl; const r = srcR[i - start] * gr;
      target.L[i] += l; target.R[i] += r;
      if (send > 0) { this.send.L[i] += l * send; this.send.R[i] += r * send; }
    }
  }

  kickAt(atSeconds: number): void { this.kickTimes.push(atSeconds); }

  /** Gain curve that dips after every kick and recovers: the "pumping" that makes room for the kick. */
  duckCurve(depth: number, recoverySeconds: number): Float32Array {
    const curve = new Float32Array(this.length).fill(1);
    if (depth <= 0) return curve;
    const sorted = [...this.kickTimes].sort((a, b) => a - b);
    for (let k = 0; k < sorted.length; k++) {
      const start = Math.round(sorted[k] * this.sr);
      const stop = Math.min(this.length, k + 1 < sorted.length ? Math.round(sorted[k + 1] * this.sr) : this.length);
      const attack = Math.round(0.004 * this.sr);
      for (let i = Math.max(0, start - attack); i < stop; i++) {
        const t = (i - start) / this.sr;
        const dip = t < 0 ? depth * (1 + t / 0.004) : depth * Math.exp(-t / recoverySeconds);
        curve[i] = Math.min(curve[i], 1 - dip);
      }
    }
    return curve;
  }
}

/** A cache so repeated notes and drum hits are synthesized once. */
class SoundCache<T> {
  private readonly map = new Map<string, T>();
  get(key: string, make: () => T): T {
    let v = this.map.get(key);
    if (v === undefined) { v = make(); this.map.set(key, v); }
    return v;
  }
}

interface StyleResult { builder: SongBuilder; duckMusic: [number, number]; duckBass: [number, number]; vinyl: boolean; brightDb: number }

// ── the four beats ──

function nightDrive(sr: number): StyleResult {
  const b = new SongBuilder(sr, 140);
  const rng = mulberry32(140001);
  const chords = [[57, 60, 64], [57, 60, 65], [57, 62, 65], [56, 59, 64]];
  const roots = [33, 29, 38, 40];
  const kickSound = kick(sr, { base: 52, sweep: 190, sweepTau: 0.028, decay: 0.16, drive: 1.8, click: 0.5 }, rng);
  const snareSound = snare(sr, rng, { tone: 200, noiseDecay: 0.09, bright: 2400 });
  const clapSound = clap(sr, rng);
  const hats = [hat(sr, rng, 0.035), hat(sr, rng, 0.032), hat(sr, rng, 0.038)];
  const crash = hat(sr, rng, 0.9);
  const pads = new SoundCache<Stereo>();
  const bells = new SoundCache<Float32Array>();
  const bass = new SoundCache<Float32Array>();

  for (let bar = 0; bar < b.totalBars; bar++) {
    const sec = b.section(bar);
    const inSec = b.barInSection(bar);
    const ci = bar % 4;
    const chord = chords[ci];
    const t0 = b.time(bar, 0);
    b.add('music', pads.get(`p${ci}`, () => pad(sr, chord, b.barSeconds, rng, 2100)), t0, sec === 'Verse' ? 1.1 : 1.5, 0, 0.35);

    const tones = [chord[0] + 12, chord[1] + 12, chord[2] + 12, chord[0] + 24];
    if (sec === 'Hook') {
      const order = [0, 1, 2, 3, 2, 1, 2, 1];
      order.forEach((k, j) => b.add('lead', bells.get(`b${tones[k]}`, () => bell(sr, tones[k])), b.time(bar, j * 2), j % 2 === 0 ? 0.62 : 0.45, j % 2 === 0 ? -0.25 : 0.25, 0.35));
    } else if (sec !== 'Verse') {
      [0, 2, 1, 3].forEach((k, j) => b.add('lead', bells.get(`b${tones[k]}`, () => bell(sr, tones[k])), b.time(bar, j * 4), 0.5, j % 2 === 0 ? -0.3 : 0.3, 0.45));
    }

    if (sec === 'Verse' || sec === 'Hook') {
      const hits = bar % 2 === 0 ? [0, 10] : [0, 3, 10];
      if (sec === 'Hook' && bar % 4 === 3) hits.push(14);
      hits.forEach((step, h) => {
        const at = b.time(bar, step);
        b.add('drums', kickSound, at, 1);
        b.kickAt(at);
        const next = h + 1 < hits.length ? hits[h + 1] : 16;
        const len = b.steps(next - step) - 0.01;
        const glideFrom = sec === 'Hook' && ci === 3 && h === 0 ? roots[2] : undefined;
        const key = `${roots[ci]}-${next - step}-${glideFrom ?? ''}`;
        b.add('bass', bass.get(key, () => bass808(sr, roots[ci], len, glideFrom)), at, 0.8);
      });
      b.add('drums', snareSound, b.time(bar, 8), 1.05, 0, 0.25);
      b.add('drums', clapSound, b.time(bar, 8), 0.85, 0, 0.3);
      if (inSec === 0 && sec === 'Hook') b.add('drums', crash, t0, 0.5, 0, 0.2);
      for (let s = 0; s < 16; s += 2) {
        const roll = bar % 4 === 3 && s >= 12;
        const fill = bar % 4 === 1 && s === 14;
        if (roll) {
          for (let r = 0; r < 4; r++) b.add('drums', hats[r % 3], b.time(bar, s + r * 0.5), 0.4 + 0.1 * r, 0.2);
        } else if (fill) {
          b.add('drums', hats[1], b.time(bar, 14), 0.56, 0.2);
          b.add('drums', hats[2], b.time(bar, 15), 0.44, 0.2);
        } else {
          b.add('drums', hats[(s / 2) % 3], b.time(bar, s), s % 4 === 0 ? 0.66 : 0.48, 0.2);
        }
      }
    }
  }
  return { builder: b, duckMusic: [0.25, 0.14], duckBass: [0, 0], vinyl: false, brightDb: 1 };
}

function goldenHour(sr: number): StyleResult {
  const b = new SongBuilder(sr, 88, 0.16);
  const rng = mulberry32(88002);
  const human = () => (rng() - 0.5) * 0.008;
  const chords = [[55, 58, 62, 65], [52, 55, 58, 62], [53, 57, 60, 64], [53, 57, 60, 62]];
  const roots = [43, 36, 41, 38];
  const melody: Array<Array<[number, number, number]>> = [
    [[0, 74, 3], [4, 72, 2], [6, 69, 4], [10, 67, 6]],
    [[2, 67, 4], [6, 69, 2], [8, 72, 4], [12, 74, 4]],
    [[0, 72, 8], [8, 69, 4], [12, 67, 4]],
    [[0, 65, 4], [4, 69, 4], [8, 74, 8]],
  ];
  const kickSound = kick(sr, { base: 56, sweep: 120, sweepTau: 0.04, decay: 0.2, drive: 1.6, click: 0.35 }, rng);
  const snareSound = snare(sr, rng, { tone: 185, noiseDecay: 0.12, bright: 1700 });
  const hats = [hat(sr, rng, 0.03), hat(sr, rng, 0.028)];
  const openHat = hat(sr, rng, 0.22);
  const keys = new SoundCache<Stereo>();
  const plucks = new SoundCache<Float32Array>();
  const basses = new SoundCache<Float32Array>();

  for (let bar = 0; bar < b.totalBars; bar++) {
    const sec = b.section(bar);
    const ci = bar % 4;
    const chord = chords[ci];
    if (sec === 'Verse' || sec === 'Hook') {
      b.add('music', keys.get(`k${ci}a`, () => epiano(sr, chord, b.steps(6), 0.9)), b.time(bar, 0) + human(), 1.6, 0, 0.3);
      b.add('music', keys.get(`k${ci}b`, () => epiano(sr, chord, b.steps(5), 0.6)), b.time(bar, 10) + human(), 1.1, 0, 0.3);
    } else {
      b.add('music', keys.get(`k${ci}w`, () => epiano(sr, chord, b.barSeconds, 0.75)), b.time(bar, 0), 1.6, 0, 0.4);
    }
    if (sec === 'Hook' || sec === 'Intro') {
      for (const [step, midi, len] of melody[ci]) {
        b.add('lead', plucks.get(`m${midi}-${len}`, () => pluck(sr, midi, b.steps(len), rng, 0.45)), b.time(bar, step) + human(), sec === 'Hook' ? 0.75 : 0.55, 0.2, 0.4);
      }
    }
    if (sec === 'Verse' || sec === 'Hook') {
      const r = roots[ci];
      const line: Array<[number, number, number]> = [[0, r, 6], [7, r, 3], [10, r + 7, 3], [14, r + 12, 2]];
      for (const [step, midi, len] of line) {
        b.add('bass', basses.get(`b${midi}-${len}`, () => pluckBass(sr, midi, b.steps(len) * 0.9)), b.time(bar, step) + human(), step === 14 ? 0.35 : 0.58);
      }
      const kicks = bar % 2 === 0 ? [0, 7, 10] : [0, 10, 13];
      for (const step of kicks) { const at = b.time(bar, step) + human(); b.add('drums', kickSound, at, step === 0 ? 0.9 : 0.75); b.kickAt(at); }
      b.add('drums', snareSound, b.time(bar, 4) + human(), 1.05, 0, 0.18);
      b.add('drums', snareSound, b.time(bar, 12) + human(), 1.05, 0, 0.18);
      if (bar % 2 === 1) b.add('drums', snareSound, b.time(bar, 15) + human(), 0.22, 0, 0.1);
      for (let s = 0; s < 16; s++) {
        if (s % 2 === 0) b.add('drums', hats[(s / 2) % 2], b.time(bar, s) + human(), s % 4 === 0 ? 0.62 : 0.46, -0.15);
        else if (s === 3 || s === 11) b.add('drums', hats[1], b.time(bar, s) + human(), 0.16, -0.15);
      }
      if (sec === 'Hook' && bar % 4 === 3) b.add('drums', openHat, b.time(bar, 14), 0.35, -0.15, 0.1);
    }
  }
  return { builder: b, duckMusic: [0.12, 0.12], duckBass: [0, 0], vinyl: true, brightDb: 2.5 };
}

function sunnySide(sr: number): StyleResult {
  const b = new SongBuilder(sr, 104, 0.08);
  const rng = mulberry32(104003);
  const chords = [[60, 64, 67], [59, 62, 67], [57, 60, 64], [57, 60, 65]];
  const roots = [36, 31, 33, 29];
  const hook: Array<Array<[number, number, number]>> = [
    [[0, 67, 2], [2, 72, 4], [6, 76, 4], [10, 74, 2], [12, 72, 4]],
    [[0, 71, 4], [4, 74, 4], [8, 67, 4], [12, 71, 4]],
    [[0, 72, 2], [2, 76, 4], [6, 74, 4], [10, 72, 2], [12, 69, 4]],
    [[0, 69, 4], [4, 72, 4], [8, 77, 4], [12, 76, 4]],
  ];
  const kickSound = kick(sr, { base: 54, sweep: 150, sweepTau: 0.03, decay: 0.15, drive: 1.5, click: 0.4 }, rng);
  const clapSound = clap(sr, rng);
  const rimSound = rim(sr, rng);
  const shakers = [shaker(sr, rng), shaker(sr, rng)];
  const hatSound = hat(sr, rng, 0.03);
  const strings = new SoundCache<Float32Array>();
  const pads = new SoundCache<Stereo>();
  const leads = new SoundCache<Float32Array>();
  const basses = new SoundCache<Float32Array>();

  for (let bar = 0; bar < b.totalBars; bar++) {
    const sec = b.section(bar);
    const ci = bar % 4;
    const chord = chords[ci];
    const skankGain = sec === 'Hook' ? 1 : sec === 'Verse' ? 0.8 : 0.7;
    for (const step of [2, 6, 10, 14]) {
      chord.forEach((midi, k) => {
        const s = strings.get(`g${midi}`, () => pluck(sr, midi + 12, b.steps(1.6), rng, 0.9));
        b.add('music', s, b.time(bar, step) + k * 0.011, 0.6 * skankGain, k === 0 ? -0.35 : 0.35, 0.2);
      });
    }
    if (sec === 'Hook' || sec === 'Outro') {
      b.add('music', pads.get(`p${ci}`, () => pad(sr, chord, b.barSeconds, rng, 2400)), b.time(bar, 0), 0.55, 0, 0.3);
    }
    if (sec === 'Hook') {
      for (const [step, midi, len] of hook[ci]) {
        b.add('lead', leads.get(`l${midi}-${len}`, () => lead(sr, midi, b.steps(len) * 0.92, rng)), b.time(bar, step), 0.45, 0.1, 0.35);
      }
    }
    for (let s = 0; s < 16; s++) {
      if (sec === 'Outro') break;
      b.add('drums', shakers[s % 2], b.time(bar, s), s % 4 === 2 ? 0.44 : 0.27, 0.35);
    }
    if (sec === 'Verse' || sec === 'Hook') {
      const r = roots[ci];
      const line: Array<[number, number, number]> = [[0, r, 3], [6, r, 2], [8, r + 12, 2], [12, r + 7, 3]];
      for (const [step, midi, len] of line) b.add('bass', basses.get(`b${midi}-${len}`, () => pluckBass(sr, midi, b.steps(len) * 0.9)), b.time(bar, step), 0.68);
      for (const step of [0, 6, 12]) { const at = b.time(bar, step); b.add('drums', kickSound, at, 1); b.kickAt(at); }
      for (const step of [3, 7, 10, 14]) b.add('drums', rimSound, b.time(bar, step), 0.5, -0.3, 0.15);
      if (sec === 'Hook') {
        b.add('drums', clapSound, b.time(bar, 4), 0.6, 0, 0.25);
        b.add('drums', clapSound, b.time(bar, 12), 0.6, 0, 0.25);
        for (const step of [2, 6, 10, 14]) b.add('drums', hatSound, b.time(bar, step), 0.3, -0.2);
      }
    }
  }
  return { builder: b, duckMusic: [0.18, 0.12], duckBass: [0, 0], vinyl: false, brightDb: 2 };
}

function danceFloor(sr: number): StyleResult {
  const b = new SongBuilder(sr, 122);
  const rng = mulberry32(122004);
  const chords = [[56, 60, 65], [56, 61, 65], [56, 60, 63], [55, 58, 63]];
  const roots = [41, 37, 44, 39];
  const kickSound = kick(sr, { base: 50, sweep: 160, sweepTau: 0.024, decay: 0.15, drive: 1.7, click: 0.45 }, rng);
  const clapSound = clap(sr, rng);
  const closed = [hat(sr, rng, 0.025), hat(sr, rng, 0.022)];
  const open = hat(sr, rng, 0.16);
  const crash = hat(sr, rng, 0.9);
  const shake = shaker(sr, rng);
  const pads = new SoundCache<Stereo>();
  const stabs = new SoundCache<Float32Array>();
  const basses = new SoundCache<Float32Array>();

  for (let bar = 0; bar < b.totalBars; bar++) {
    const sec = b.section(bar);
    const ci = bar % 4;
    const chord = chords[ci];
    b.add('music', pads.get(`p${ci}`, () => pad(sr, chord, b.barSeconds, rng, 3000)), b.time(bar, 0), 1.3, 0, 0.3);
    if (sec === 'Hook') {
      const tones = [chord[0] + 12, chord[1] + 12, chord[2] + 12];
      [0, 3, 6, 8, 11, 14].forEach((step, j) => {
        const midi = tones[j % 3];
        b.add('lead', stabs.get(`s${midi}`, () => stab(sr, [midi], b.steps(1.5))), b.time(bar, step), 0.65, j % 2 === 0 ? -0.3 : 0.3, 0.3);
      });
    }
    if (sec !== 'Outro') {
      for (const step of [0, 4, 8, 12]) { const at = b.time(bar, step); b.add('drums', kickSound, at, 1); b.kickAt(at); }
    }
    for (let s = 0; s < 16; s++) {
      if (s % 4 === 2) b.add('drums', open, b.time(bar, s), sec === 'Intro' ? 0.25 : 0.32, 0.25, 0.05);
      else if (sec !== 'Intro') b.add('drums', closed[s % 2], b.time(bar, s), s % 2 === 0 ? 0.3 : 0.2, -0.25);
    }
    if (sec === 'Verse' || sec === 'Hook') {
      b.add('drums', clapSound, b.time(bar, 4), 0.8, 0, 0.25);
      b.add('drums', clapSound, b.time(bar, 12), 0.8, 0, 0.25);
      for (const step of [2, 6, 10, 14]) {
        b.add('bass', basses.get(`b${roots[ci]}`, () => sawBass(sr, roots[ci], b.steps(1.6))), b.time(bar, step), 0.62);
      }
      if (sec === 'Hook') for (let s = 1; s < 16; s += 2) b.add('drums', shake, b.time(bar, s), 0.2, 0.4);
      if (sec === 'Hook' && b.barInSection(bar) === 0) b.add('drums', crash, b.time(bar, 0), 0.45, 0, 0.2);
    }
  }
  return { builder: b, duckMusic: [0.5, 0.16], duckBass: [0, 0], vinyl: false, brightDb: 4 };
}

const STYLES: Record<StarterBeatId, (sr: number) => StyleResult> = {
  'night-drive': nightDrive,
  'golden-hour': goldenHour,
  'sunny-side': sunnySide,
  'dance-floor': danceFloor,
};

function addVinyl(L: Float32Array, R: Float32Array, sr: number): void {
  const rng = mulberry32(33);
  const hiss = noise(L.length, rng);
  biquad(hiss, 'bandpass', 3000, 0.5, sr);
  for (let i = 0; i < L.length; i++) { L[i] += 0.004 * hiss[i]; R[i] += 0.004 * hiss[i]; }
  const clicksPerSecond = 6;
  const count = Math.floor((L.length / sr) * clicksPerSecond);
  for (let c = 0; c < count; c++) {
    const at = Math.floor(rng() * (L.length - 200));
    const level = 0.01 + 0.03 * rng() * rng();
    const toLeft = rng() < 0.5;
    for (let k = 0; k < 60; k++) {
      const v = level * (rng() * 2 - 1) * Math.exp(-k / 10);
      if (toLeft) L[at + k] += v; else R[at + k] += v;
    }
  }
}

/**
 * Gain to -14 LUFS, then a lookahead limiter. A peaky beat (boom bap snares, bright shakers) can still rise
 * between samples past the limiter's ceiling, so when it does, the ceiling comes down by the overshoot and the
 * gain goes up by what the limiting cost, and the pass runs again (at most three passes; most beats need one).
 */
function masterStarterBeat(channels: [Float32Array, Float32Array], sampleRate: number): void {
  const dry = channels.map((c) => c.slice());
  const measured = integratedLoudness(dry, sampleRate);
  if (!Number.isFinite(measured)) return;
  let gainDb = STARTER_BEAT_LUFS - measured;
  let ceilingDb = LIMIT_CEILING_DB;
  const n = channels[0].length;
  for (let pass = 0; pass < 3; pass++) {
    const g = Math.pow(10, gainDb / 20);
    for (let c = 0; c < channels.length; c++) {
      const src = dry[c]; const out = channels[c];
      for (let i = 0; i < n; i++) out[i] = src[i] * g;
    }
    applyLookaheadLimiter(channels, sampleRate, ceilingDb, { lookaheadMs: 3, releaseMs: 80 });
    const overDb = 20 * Math.log10(Math.max(1e-9, truePeakLinear(channels))) - TRUE_PEAK_MAX_DB;
    const shortDb = STARTER_BEAT_LUFS - integratedLoudness(channels, sampleRate);
    if (overDb <= 0 && Math.abs(shortDb) <= 0.15) return;
    if (overDb > 0) ceilingDb -= overDb + 0.05;
    gainDb += Math.max(-2, Math.min(2, shortDb + Math.max(0, overDb)));
  }
  const tp = truePeakLinear(channels);
  const tpMax = Math.pow(10, TRUE_PEAK_MAX_DB / 20);
  if (tp > tpMax) {
    const g = tpMax / tp;
    for (const ch of channels) for (let i = 0; i < n; i++) ch[i] *= g;
  }
}

/**
 * Render one starter beat. Synchronous and deterministic: the same id and sample rate always give the same
 * samples. Takes about a second for a full song on a laptop, so the app renders it off the main thread.
 */
export function renderStarterBeat(id: StarterBeatId, sampleRate: number): RenderedStarterBeat {
  const info = STARTER_BEATS.find((b) => b.id === id);
  if (!info) throw new Error(`Unknown starter beat: ${id}`);
  const { builder: b, duckMusic, duckBass, vinyl, brightDb } = STYLES[id](sampleRate);
  const n = b.length;
  const reverb = room(b.send, sampleRate);
  const duck = b.duckCurve(duckMusic[0], duckMusic[1]);
  const bassDuck = b.duckCurve(duckBass[0], duckBass[1]);
  const L = new Float32Array(n); const R = new Float32Array(n);
  const { drums, bass, music, lead: leadBus } = b.buses;
  for (let i = 0; i < n; i++) {
    const m = duck[i];
    L[i] = drums.L[i] + bass.L[i] * bassDuck[i] + (music.L[i] + leadBus.L[i] + reverb.L[i]) * m;
    R[i] = drums.R[i] + bass.R[i] * bassDuck[i] + (music.R[i] + leadBus.R[i] + reverb.R[i]) * m;
  }
  if (vinyl) addVinyl(L, R, sampleRate);

  // Outro fades over its last two bars, and the tail fades to silence.
  const fadeStart = Math.round((b.totalBars - 2) * b.barSeconds * sampleRate);
  for (let i = fadeStart; i < n; i++) {
    const g = Math.max(0, 1 - (i - fadeStart) / (n - fadeStart));
    L[i] *= g * g; R[i] *= g * g;
  }

  for (const ch of [L, R]) {
    biquad(ch, 'highpass', 28, 0.7, sampleRate);
    if (brightDb !== 0) highShelf(ch, 2500, brightDb, sampleRate);
  }

  const channels: [Float32Array, Float32Array] = [L, R];
  masterStarterBeat(channels, sampleRate);
  return { info, sampleRate, channels, barSeconds: b.barSeconds, sections: b.sections };
}
