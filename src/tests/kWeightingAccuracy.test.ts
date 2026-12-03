import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * BS.1770 K-weighting accuracy for the browser loudness meter.
 *
 * A meter that animates convincingly but measures wrongly is a failed
 * instrument, so the filter curve is checked against the standard numerically
 * rather than assumed.
 *
 * `lufsMetering` builds K-weighting from two Web Audio biquads. It previously
 * used round-number approximations (1500 Hz / Q 0.707 / +4 dB shelf), which put
 * the curve +0.22 dB out at 1 kHz and +0.37 dB out at 2 kHz — outside the
 * +/-0.1 LU EBU Tech 3341 allows, and concentrated exactly where most musical
 * energy sits.
 *
 * These tests model Web Audio's BiquadFilterNode using the RBJ cookbook forms it
 * implements, so the assertions describe the curve the browser will actually
 * produce from the configured parameters.
 */

// ── BS.1770-4 reference parameters ──────────────────────────────────────────
const REF_SHELF = { f0: 1681.974450955533, gainDb: 3.999843853973347, q: 0.7071752369554196 };
const REF_HP = { f0: 38.13547087602444, q: 0.5003270373238773 };

type Biquad = [number, number, number, number, number]; // b0,b1,b2,a1,a2 (a0-normalised)

function highShelf(f0: number, dbGain: number, q: number, fs: number): Biquad {
  const A = Math.pow(10, dbGain / 40);
  const w0 = (2 * Math.PI * f0) / fs;
  const cw = Math.cos(w0);
  const sw = Math.sin(w0);
  const alpha = sw / (2 * q);
  const tsa = 2 * Math.sqrt(A) * alpha;

  const b0 = A * (A + 1 + (A - 1) * cw + tsa);
  const b1 = -2 * A * (A - 1 + (A + 1) * cw);
  const b2 = A * (A + 1 + (A - 1) * cw - tsa);
  const a0 = A + 1 - (A - 1) * cw + tsa;
  const a1 = 2 * (A - 1 - (A + 1) * cw);
  const a2 = A + 1 - (A - 1) * cw - tsa;
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

function highPass(f0: number, q: number, fs: number): Biquad {
  const w0 = (2 * Math.PI * f0) / fs;
  const cw = Math.cos(w0);
  const sw = Math.sin(w0);
  const alpha = sw / (2 * q);

  const b0 = (1 + cw) / 2;
  const b1 = -(1 + cw);
  const b2 = (1 + cw) / 2;
  const a0 = 1 + alpha;
  const a1 = -2 * cw;
  const a2 = 1 - alpha;
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

function magnitudeDb([b0, b1, b2, a1, a2]: Biquad, f: number, fs: number): number {
  const w = (2 * Math.PI * f) / fs;
  const cr = Math.cos(w);
  const ci = -Math.sin(w);
  const c2r = Math.cos(2 * w);
  const c2i = -Math.sin(2 * w);

  const nr = b0 + b1 * cr + b2 * c2r;
  const ni = b1 * ci + b2 * c2i;
  const dr = 1 + a1 * cr + a2 * c2r;
  const di = a1 * ci + a2 * c2i;

  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}

function kWeightingDb(f: number, fs: number, shelf = REF_SHELF, hp = REF_HP): number {
  return (
    magnitudeDb(highShelf(shelf.f0, shelf.gainDb, shelf.q, fs), f, fs) +
    magnitudeDb(highPass(hp.f0, hp.q, fs), f, fs)
  );
}

/** Read the parameters the service actually configures on its biquads. */
function serviceParameters() {
  const src = readFileSync(resolve(__dirname, '../services/lufsMetering.ts'), 'utf8');
  const num = (pattern: RegExp, label: string): number => {
    const m = src.match(pattern);
    expect(m, `could not read ${label} from lufsMetering.ts`).toBeTruthy();
    return Number(m![1]);
  };
  return {
    shelf: {
      f0: num(/shelf\.frequency\.value\s*=\s*([\d.]+)/, 'shelf frequency'),
      q: num(/shelf\.Q\.value\s*=\s*([\d.]+)/, 'shelf Q'),
      gainDb: num(/shelf\.gain\.value\s*=\s*([\d.]+)/, 'shelf gain'),
    },
    hp: {
      f0: num(/highpass\.frequency\.value\s*=\s*([\d.]+)/, 'highpass frequency'),
      q: num(/highpass\.Q\.value\s*=\s*([\d.]+)/, 'highpass Q'),
    },
  };
}

describe('BS.1770 K-weighting', () => {
  const FS = 48000;

  it('the service configures the standard parameters', () => {
    const p = serviceParameters();
    expect(p.shelf.f0).toBeCloseTo(REF_SHELF.f0, 6);
    expect(p.shelf.q).toBeCloseTo(REF_SHELF.q, 6);
    expect(p.shelf.gainDb).toBeCloseTo(REF_SHELF.gainDb, 6);
    expect(p.hp.f0).toBeCloseTo(REF_HP.f0, 6);
    expect(p.hp.q).toBeCloseTo(REF_HP.q, 6);
  });

  it('the configured curve matches the reference within EBU tolerance', () => {
    // EBU Tech 3341 allows a compliant meter +/-0.1 LU. Check across the audible
    // band, not just at a convenient frequency.
    const p = serviceParameters();
    const probes = [20, 40, 60, 100, 200, 400, 700, 1000, 1500, 2000, 3000, 4000,
                    6000, 8000, 12000, 16000, 20000];

    for (const f of probes) {
      const reference = kWeightingDb(f, FS);
      const configured = kWeightingDb(f, FS, p.shelf, p.hp);
      expect(
        Math.abs(configured - reference),
        `${f} Hz: configured ${configured.toFixed(4)} dB vs reference ${reference.toFixed(4)} dB`,
      ).toBeLessThan(0.1);
    }
  });

  it('reproduces the documented shape of the K-weighting curve', () => {
    // Anchors from the standard's response, so a wrong filter type or a swapped
    // stage fails here rather than passing a self-consistent comparison.
    expect(kWeightingDb(1000, FS)).toBeCloseTo(0.438, 2);
    expect(kWeightingDb(40, FS)).toBeCloseTo(-5.61, 1);
    // The shelf asymptote is the standard's +3.9998 dB gain.
    expect(kWeightingDb(16000, FS)).toBeCloseTo(REF_SHELF.gainDb, 2);
  });

  it('attenuates low frequencies and lifts highs, as head-related weighting requires', () => {
    expect(kWeightingDb(30, FS)).toBeLessThan(-5);
    expect(kWeightingDb(100, FS)).toBeLessThan(0);
    expect(kWeightingDb(8000, FS)).toBeGreaterThan(3.5);
    // Monotonic rise through the shelf transition.
    expect(kWeightingDb(4000, FS)).toBeGreaterThan(kWeightingDb(1000, FS));
    expect(kWeightingDb(1000, FS)).toBeGreaterThan(kWeightingDb(200, FS));
  });

  it('the old approximation would now fail this gate', () => {
    // Guards against a well-meaning revert to round numbers. The previous
    // parameters are more than 0.1 dB out at 1 and 2 kHz.
    const old = { shelf: { f0: 1500, gainDb: 4, q: Math.SQRT1_2 }, hp: { f0: 38, q: 0.5 } };
    const worst = [1000, 2000]
      .map((f) => Math.abs(kWeightingDb(f, FS, old.shelf, old.hp) - kWeightingDb(f, FS)))
      .reduce((a, b) => Math.max(a, b), 0);

    expect(worst).toBeGreaterThan(0.1);
  });

  it('holds at every professional sample rate', () => {
    // BS.1770 specifies coefficients at 48 kHz; other rates must be re-derived,
    // which is what Web Audio does from these parameters. The curve should be
    // essentially rate-independent in the audible band.
    for (const fs of [44100, 48000, 88200, 96000]) {
      for (const f of [100, 1000, 4000, 10000]) {
        const at48 = kWeightingDb(f, 48000);
        const atFs = kWeightingDb(f, fs);
        expect(
          Math.abs(atFs - at48),
          `${f} Hz at ${fs} Hz: ${atFs.toFixed(4)} vs ${at48.toFixed(4)}`,
        ).toBeLessThan(0.35);
      }
    }
  });

  it('the loudness constant is the BS.1770 value', () => {
    const src = readFileSync(resolve(__dirname, '../services/lufsMetering.ts'), 'utf8');
    // LUFS = -0.691 + 10*log10(sum of weighted mean squares).
    expect(src).toContain('-0.691');
  });
});
