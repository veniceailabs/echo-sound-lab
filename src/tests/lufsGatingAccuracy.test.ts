import { describe, it, expect } from 'vitest';
import { computeGatingBlockPowers } from '../services/lufsMetering';

/**
 * BS.1770 channel summing and gating-block power.
 *
 * The standard defines loudness as
 *
 *   L = -0.691 + 10 * log10( sum over channels of G_ch * z_ch )
 *
 * where z_ch is a channel's mean square and G_ch its weight — a weighted SUM,
 * not a weighted average. The browser meter divided by the total weight, so
 * every stereo signal read 3.01 LU quieter than its true loudness and dual-mono
 * stereo measured identical to the same signal in mono.
 *
 * A user mastering to -14 LUFS on that meter delivered roughly -11 LUFS.
 *
 * These assertions are against values BS.1770 fixes in advance, so they fail on
 * a regression rather than merely describing whatever the code does.
 */

const SR = 48000;
const BLOCK = Math.floor(0.4 * SR); // 400 ms gating block
const HOP = Math.floor(0.1 * SR); // 100 ms hop, 75% overlap
const WEIGHTS = [1, 1, 1, 1.41, 1.41]; // L, R, C, Ls, Rs

const toLufs = (power: number) => -0.691 + 10 * Math.log10(power);

function sine(freq: number, frames: number, amp: number): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
}

function constant(frames: number, value: number): Float32Array {
  return new Float32Array(frames).fill(value);
}

describe('BS.1770 gating block power', () => {
  it('a mono block reports its own mean square', () => {
    // A DC value of 0.5 has mean square 0.25 exactly.
    const blocks = computeGatingBlockPowers([constant(BLOCK, 0.5)], BLOCK, BLOCK, HOP, WEIGHTS);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toBeCloseTo(0.25, 12);
  });

  it('a sine of amplitude A has mean square A^2/2', () => {
    const amp = 0.4;
    const blocks = computeGatingBlockPowers([sine(1000, BLOCK, amp)], BLOCK, BLOCK, HOP, WEIGHTS);
    expect(blocks[0]).toBeCloseTo((amp * amp) / 2, 6);
  });

  it('SUMS weighted channel power — dual-mono stereo is +3.01 LU over mono', () => {
    // The decisive check. BS.1770 sums channel power, so duplicating a mono
    // signal into both channels doubles the power: exactly +3.0103 LU.
    const signal = sine(1000, BLOCK, 0.1);

    const mono = computeGatingBlockPowers([signal], BLOCK, BLOCK, HOP, WEIGHTS);
    const stereo = computeGatingBlockPowers([signal, signal], BLOCK, BLOCK, HOP, WEIGHTS);

    expect(stereo[0]).toBeCloseTo(mono[0] * 2, 12);

    const deltaLu = toLufs(stereo[0]) - toLufs(mono[0]);
    expect(deltaLu, 'averaging instead of summing would make this 0').toBeCloseTo(3.0103, 3);
  });

  it('applies surround weights of 1.41, not 1.0', () => {
    const signal = constant(BLOCK, 0.5); // mean square 0.25
    // Five channels: L, R, C at 1.0 and Ls, Rs at 1.41.
    const blocks = computeGatingBlockPowers(
      [signal, signal, signal, signal, signal],
      BLOCK,
      BLOCK,
      HOP,
      WEIGHTS,
    );
    const expected = 0.25 * (1 + 1 + 1 + 1.41 + 1.41);
    expect(blocks[0]).toBeCloseTo(expected, 10);
  });

  it('an unlisted channel defaults to unity weight rather than dropping out', () => {
    const signal = constant(BLOCK, 0.5);
    const six = Array.from({ length: 6 }, () => signal);
    const blocks = computeGatingBlockPowers(six, BLOCK, BLOCK, HOP, WEIGHTS);
    // Sixth channel falls back to 1.0.
    expect(blocks[0]).toBeCloseTo(0.25 * (1 + 1 + 1 + 1.41 + 1.41 + 1), 10);
  });

  it('a channel of silence contributes nothing but does not zero the block', () => {
    const signal = constant(BLOCK, 0.5);
    const silent = new Float32Array(BLOCK);
    const blocks = computeGatingBlockPowers([signal, silent], BLOCK, BLOCK, HOP, WEIGHTS);
    expect(blocks[0]).toBeCloseTo(0.25, 10);
  });

  it('produces overlapping blocks at the 100 ms hop', () => {
    // 1 s of audio: blocks start every 100 ms while a whole 400 ms block fits,
    // so floor((48000 - 19200) / 4800) + 1 = 7.
    const frames = SR;
    const blocks = computeGatingBlockPowers([sine(1000, frames, 0.5)], frames, BLOCK, HOP, WEIGHTS);
    expect(blocks).toHaveLength(Math.floor((frames - BLOCK) / HOP) + 1);
  });

  it('emits no block when the signal is shorter than one gating block', () => {
    const short = sine(1000, BLOCK - 1, 0.5);
    expect(computeGatingBlockPowers([short], BLOCK - 1, BLOCK, HOP, WEIGHTS)).toEqual([]);
  });

  it('tracks level changes across blocks', () => {
    // Quiet first half, loud second half; the first and last blocks must differ.
    const frames = SR;
    const data = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      data[i] = (i < frames / 2 ? 0.05 : 0.5) * Math.sin((2 * Math.PI * 1000 * i) / SR);
    }
    const blocks = computeGatingBlockPowers([data], frames, BLOCK, HOP, WEIGHTS);
    expect(blocks[blocks.length - 1]).toBeGreaterThan(blocks[0] * 50);
  });

  it('rejects degenerate block or hop sizes instead of looping forever', () => {
    const signal = sine(1000, SR, 0.5);
    expect(computeGatingBlockPowers([signal], SR, 0, HOP, WEIGHTS)).toEqual([]);
    expect(computeGatingBlockPowers([signal], SR, BLOCK, 0, WEIGHTS)).toEqual([]);
  });

  it('a full-scale sine reads near 0 LUFS before K-weighting', () => {
    // Sanity anchor on the constant: amplitude 1.0 -> mean square 0.5 ->
    // -0.691 + 10*log10(0.5) = -3.7 LUFS for mono, +3.01 for dual-mono stereo.
    const full = sine(1000, BLOCK, 1.0);
    const monoLufs = toLufs(computeGatingBlockPowers([full], BLOCK, BLOCK, HOP, WEIGHTS)[0]);
    expect(monoLufs).toBeCloseTo(-0.691 + 10 * Math.log10(0.5), 4);

    const stereoLufs = toLufs(
      computeGatingBlockPowers([full, full], BLOCK, BLOCK, HOP, WEIGHTS)[0],
    );
    expect(stereoLufs).toBeCloseTo(monoLufs + 3.0103, 3);
  });
});
