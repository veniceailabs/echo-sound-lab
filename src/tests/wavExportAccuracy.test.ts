import { describe, it, expect, beforeAll } from 'vitest';
import { encoderService } from '../services/encoderService';

/**
 * Browser WAV export accuracy.
 *
 * This is the last stage between a finished mix and the listener, and it was
 * untested. Two defects were found here:
 *
 *  - it defaulted to 16-bit, so every browser WAV export silently reduced a
 *    float session to 16 bits;
 *  - the 16-bit path handed an unrounded float to `setInt16`, which truncates
 *    toward zero — no rounding and no dither, the worst case for quantisation
 *    distortion and audible on fades and quiet passages.
 *
 * The assertions below decode the emitted bytes and compare against the input,
 * so a regression shows up as wrong samples rather than a wrong-looking file.
 */

const SR = 48000;

/** Minimal WAV parser: header fields plus decoded planar samples. */
function parseWav(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (off: number) => String.fromCharCode(...bytes.slice(off, off + 4));

  expect(ascii(0)).toBe('RIFF');
  expect(ascii(8)).toBe('WAVE');
  expect(ascii(12)).toBe('fmt ');

  const audioFormat = view.getUint16(20, true);
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const byteRate = view.getUint32(28, true);
  const blockAlign = view.getUint16(32, true);
  const bitDepth = view.getUint16(34, true);

  expect(ascii(36)).toBe('data');
  const dataSize = view.getUint32(40, true);

  const bytesPerSample = bitDepth / 8;
  const frames = dataSize / (bytesPerSample * channels);
  const planes = Array.from({ length: channels }, () => new Float32Array(frames));

  let pos = 44;
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channels; c++) {
      if (audioFormat === 3) {
        planes[c][f] = view.getFloat32(pos, true);
      } else if (bitDepth === 24) {
        const lo = view.getUint8(pos);
        const mid = view.getUint8(pos + 1);
        const hi = view.getUint8(pos + 2);
        let v = (hi << 16) | (mid << 8) | lo;
        if (v & 0x800000) v -= 0x1000000;
        planes[c][f] = v / 8388607;
      } else {
        planes[c][f] = view.getInt16(pos, true) / 32767;
      }
      pos += bytesPerSample;
    }
  }

  return { audioFormat, channels, sampleRate, byteRate, blockAlign, bitDepth, dataSize, frames, planes };
}

/** Minimal AudioBuffer stand-in; the encoder only reads these members. */
function fakeBuffer(planes: Float32Array[], sampleRate = SR): AudioBuffer {
  return {
    numberOfChannels: planes.length,
    length: planes[0].length,
    sampleRate,
    duration: planes[0].length / sampleRate,
    getChannelData: (i: number) => planes[i],
  } as unknown as AudioBuffer;
}

function sine(freq: number, frames: number, amp = 0.5): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
}

/** Reach the private writer without going through Blob (absent in Node). */
function writeWav(buffer: AudioBuffer, bitDepth?: 16 | 24 | 32): Uint8Array {
  const svc = encoderService as unknown as {
    bufferToWavBlob(b: AudioBuffer, d?: 16 | 24 | 32): { __bytes: Uint8Array };
  };
  const blob = bitDepth === undefined
    ? svc.bufferToWavBlob(buffer)
    : svc.bufferToWavBlob(buffer, bitDepth);
  return (blob as unknown as { __bytes: Uint8Array }).__bytes;
}

beforeAll(() => {
  // Node has no Blob that exposes its bytes synchronously; capture them instead.
  (globalThis as unknown as { Blob: unknown }).Blob = class {
    __bytes: Uint8Array;
    type: string;
    constructor(parts: ArrayBuffer[], opts?: { type?: string }) {
      this.__bytes = new Uint8Array(parts[0] as ArrayBuffer);
      this.type = opts?.type ?? '';
    }
  };
});

describe('WAV export accuracy', () => {
  it('defaults to 24-bit, not 16', () => {
    // A DAW must not silently reduce a float session's resolution on export.
    const wav = parseWav(writeWav(fakeBuffer([sine(1000, 512)])));
    expect(wav.bitDepth).toBe(24);
    expect(wav.audioFormat).toBe(1);
  });

  it('writes correct header arithmetic at every depth', () => {
    for (const depth of [16, 24, 32] as const) {
      const frames = 256;
      const wav = parseWav(writeWav(fakeBuffer([sine(1000, frames), sine(500, frames)]), depth));

      expect(wav.channels, `${depth}-bit channels`).toBe(2);
      expect(wav.sampleRate, `${depth}-bit rate`).toBe(SR);
      expect(wav.bitDepth, `${depth}-bit depth`).toBe(depth);
      expect(wav.blockAlign, `${depth}-bit block align`).toBe(2 * (depth / 8));
      expect(wav.byteRate, `${depth}-bit byte rate`).toBe(SR * 2 * (depth / 8));
      expect(wav.dataSize, `${depth}-bit data size`).toBe(frames * 2 * (depth / 8));
      expect(wav.frames, `${depth}-bit frame count`).toBe(frames);
      expect(wav.audioFormat, `${depth}-bit format tag`).toBe(depth === 32 ? 3 : 1);
    }
  });

  it('24-bit round trips within one LSB', () => {
    const src = sine(1000, 4096, 0.8);
    const wav = parseWav(writeWav(fakeBuffer([src]), 24));

    let maxDiff = 0;
    for (let i = 0; i < src.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(src[i] - wav.planes[0][i]));
    }
    expect(maxDiff).toBeLessThan((1 / 8388607) * 1.5);
  });

  it('32-bit float is bit-exact', () => {
    const src = sine(1000, 2048, 0.731);
    const wav = parseWav(writeWav(fakeBuffer([src]), 32));
    for (let i = 0; i < src.length; i++) {
      expect(wav.planes[0][i]).toBe(src[i]);
    }
  });

  it('32-bit float preserves headroom above full scale', () => {
    // Clamping here would discard headroom a later gain stage can recover.
    const hot = Float32Array.from([1.5, -1.5, 2.25, -0.5]);
    const wav = parseWav(writeWav(fakeBuffer([hot]), 32));
    expect(wav.planes[0][0]).toBeCloseTo(1.5, 6);
    expect(wav.planes[0][2]).toBeCloseTo(2.25, 6);
  });

  it('fixed-point depths clamp rather than wrap', () => {
    const hot = Float32Array.from([1.5, -1.5, 1.0, -1.0]);
    for (const depth of [16, 24] as const) {
      const wav = parseWav(writeWav(fakeBuffer([hot]), depth));
      for (let i = 0; i < hot.length; i++) {
        expect(Math.sign(wav.planes[0][i]), `${depth}-bit sign at ${i}`).toBe(Math.sign(hot[i]));
        expect(Math.abs(wav.planes[0][i]), `${depth}-bit magnitude at ${i}`).toBeLessThanOrEqual(1.0001);
      }
    }
  });

  it('16-bit stays within the dithered noise floor', () => {
    const src = sine(997, 8192, 0.5);
    const wav = parseWav(writeWav(fakeBuffer([src]), 16));

    let maxDiff = 0;
    for (let i = 0; i < src.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(src[i] - wav.planes[0][i]));
    }
    // Dither and noise shaping raise the error above a bare 1-LSB truncation.
    expect(maxDiff).toBeLessThan((1 / 32767) * 8);
  });

  it('16-bit applies dither — repeated writes are not identical', () => {
    // Undithered truncation is deterministic, so two writes of the same input
    // would be byte-identical. This is the check that the dither is real.
    const src = sine(997, 4096, 0.5);
    const a = writeWav(fakeBuffer([src]), 16);
    const b = writeWav(fakeBuffer([src]), 16);

    let identical = a.length === b.length;
    for (let i = 44; identical && i < a.length; i++) if (a[i] !== b[i]) identical = false;
    expect(identical, '16-bit export is not dithered').toBe(false);
  });

  it('24-bit is deterministic — dither belongs only at final bit reduction', () => {
    const src = sine(997, 4096, 0.5);
    const a = writeWav(fakeBuffer([src]), 24);
    const b = writeWav(fakeBuffer([src]), 24);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('preserves channel ordering and polarity', () => {
    const frames = 1024;
    const left = new Float32Array(frames).fill(0.5);
    const right = new Float32Array(frames).fill(-0.25);
    const wav = parseWav(writeWav(fakeBuffer([left, right]), 24));

    expect(wav.planes[0][10]).toBeCloseTo(0.5, 5);
    expect(wav.planes[1][10]).toBeCloseTo(-0.25, 5);
  });

  it('silence stays exactly silent at 24-bit', () => {
    const wav = parseWav(writeWav(fakeBuffer([new Float32Array(512)]), 24));
    for (const v of wav.planes[0]) expect(v).toBe(0);
  });

  it('survives professional sample rates', () => {
    for (const rate of [44100, 48000, 88200, 96000, 192000]) {
      const wav = parseWav(writeWav(fakeBuffer([sine(1000, 256)], rate), 24));
      expect(wav.sampleRate, `${rate} Hz`).toBe(rate);
      expect(wav.frames, `${rate} Hz frames`).toBe(256);
    }
  });
});
