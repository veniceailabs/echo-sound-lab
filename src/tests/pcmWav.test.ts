import { describe, expect, test } from 'vitest';
import { encodePcmChunksToWav24 } from '../utils/pcmWav';

describe('encodePcmChunksToWav24', () => {
  test('writes a valid 24-bit PCM WAV with the right length and sample values', async () => {
    const a = Float32Array.from([0, 0.5, -0.5, 1]);
    const b = Float32Array.from([-1, 0.25]);
    const blob = encodePcmChunksToWav24([[a], [b]], 1, 48000);
    const buf = new DataView(await blob.arrayBuffer());
    expect(blob.type).toBe('audio/wav');
    expect(String.fromCharCode(buf.getUint8(0), buf.getUint8(1), buf.getUint8(2), buf.getUint8(3))).toBe('RIFF');
    expect(buf.getUint16(20, true)).toBe(1); // PCM
    expect(buf.getUint16(22, true)).toBe(1);
    expect(buf.getUint32(24, true)).toBe(48000);
    expect(buf.getUint16(34, true)).toBe(24);
    expect(buf.getUint32(40, true)).toBe(6 * 3); // 6 frames x 3 bytes
    const s24 = (i: number) => {
      const o = 44 + i * 3;
      let v = buf.getUint8(o) | (buf.getUint8(o + 1) << 8) | (buf.getUint8(o + 2) << 16);
      if (v & 0x800000) v -= 0x1000000;
      return v;
    };
    expect(s24(0)).toBe(0);
    expect(s24(3)).toBe(8388607);
    expect(s24(4)).toBe(-8388607);
  });

  test('duplicates a mono plane across stereo channels when asked for 2 channels', async () => {
    const m = Float32Array.from([0.5, 0.5]);
    const blob = encodePcmChunksToWav24([[m]], 2, 44100);
    const buf = new DataView(await blob.arrayBuffer());
    expect(buf.getUint32(40, true)).toBe(2 * 2 * 3);
  });
});
