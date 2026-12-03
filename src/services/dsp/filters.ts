/**
 * Small, exact filter building blocks for offline processing (the finisher runs in a worker, not Web Audio).
 * Coefficients follow the RBJ Audio EQ Cookbook; every filter runs in double precision state.
 */

export interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

const norm = (b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): Biquad =>
  ({ b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 });

const w0 = (f: number, sr: number) => (2 * Math.PI * Math.min(f, sr * 0.49)) / sr;

export function highpass(f: number, q: number, sr: number): Biquad {
  const w = w0(f, sr); const c = Math.cos(w); const a = Math.sin(w) / (2 * q);
  return norm((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a);
}

export function lowpass(f: number, q: number, sr: number): Biquad {
  const w = w0(f, sr); const c = Math.cos(w); const a = Math.sin(w) / (2 * q);
  return norm((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a);
}

/** Band-pass with 0 dB at the centre. */
export function bandpass(f: number, q: number, sr: number): Biquad {
  const w = w0(f, sr); const c = Math.cos(w); const a = Math.sin(w) / (2 * q);
  return norm(a, 0, -a, 1 + a, -2 * c, 1 - a);
}

export function peaking(f: number, q: number, gainDb: number, sr: number): Biquad {
  const A = 10 ** (gainDb / 40); const w = w0(f, sr); const c = Math.cos(w); const a = Math.sin(w) / (2 * q);
  return norm(1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A);
}

export function lowShelf(f: number, gainDb: number, sr: number, slope = 1): Biquad {
  const A = 10 ** (gainDb / 40); const w = w0(f, sr); const c = Math.cos(w); const s = Math.sin(w);
  const a = (s / 2) * Math.sqrt((A + 1 / A) * (1 / slope - 1) + 2); const t = 2 * Math.sqrt(A) * a;
  return norm(A * ((A + 1) - (A - 1) * c + t), 2 * A * ((A - 1) - (A + 1) * c), A * ((A + 1) - (A - 1) * c - t),
    (A + 1) + (A - 1) * c + t, -2 * ((A - 1) + (A + 1) * c), (A + 1) + (A - 1) * c - t);
}

export function highShelf(f: number, gainDb: number, sr: number, slope = 1): Biquad {
  const A = 10 ** (gainDb / 40); const w = w0(f, sr); const c = Math.cos(w); const s = Math.sin(w);
  const a = (s / 2) * Math.sqrt((A + 1 / A) * (1 / slope - 1) + 2); const t = 2 * Math.sqrt(A) * a;
  return norm(A * ((A + 1) + (A - 1) * c + t), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - t),
    (A + 1) - (A - 1) * c + t, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - t);
}

/** Runs a filter into `out` (which may be `input` itself, for in-place work). */
export function runBiquad(input: Float32Array, c: Biquad, out: Float32Array = new Float32Array(input.length)): Float32Array {
  let x1 = 0; let x2 = 0; let y1 = 0; let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    out[i] = y;
  }
  return out;
}

/** Runs a chain of filters, in place when `inPlace` is set, else on a copy. */
export function runChain(input: Float32Array, chain: Biquad[], inPlace = false): Float32Array {
  let out = inPlace ? input : Float32Array.from(input);
  for (const c of chain) out = runBiquad(out, c, out);
  return out;
}

/** One-pole smoothing coefficient for a time constant in milliseconds. */
export const coeff = (ms: number, sr: number): number => (ms <= 0 ? 0 : Math.exp(-1 / ((ms / 1000) * sr)));

export const dbToGain = (db: number): number => 10 ** (db / 20);
export const gainToDb = (g: number): number => (g > 0 ? 20 * Math.log10(g) : -Infinity);
