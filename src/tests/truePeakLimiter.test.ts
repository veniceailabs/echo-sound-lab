import { describe, expect, test } from 'vitest';
import { applyTruePeakLimiter } from '../services/postProcessing';

function makeBuffer(data: Float32Array): AudioBuffer {
  return { numberOfChannels: 1, getChannelData: () => data } as unknown as AudioBuffer;
}

// Reference true peak: very dense windowed-sinc reconstruction via direct evaluation.
function referenceTruePeak(data: Float32Array): number {
  let peak = 0;
  const H = 32;
  for (let i = H; i < data.length - H; i++) {
    for (let f = 0; f < 16; f++) {
      const t = f / 16;
      let acc = 0;
      for (let k = -H + 1; k <= H; k++) {
        const x = k - t;
        const sinc = Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        const win = 0.5 * (1 + Math.cos((Math.PI * x) / H));
        acc += data[i + k] * sinc * win;
      }
      peak = Math.max(peak, Math.abs(acc));
    }
  }
  return peak;
}

describe('applyTruePeakLimiter', () => {
  test('sees inter-sample peaks that straight-line interpolation misses', () => {
    // fs/4 sine at 45 degrees: every sample is +-0.707, the reconstructed peak is 1.0.
    const n = 4096;
    const data = new Float32Array(n);
    for (let i = 0; i < n; i++) data[i] = Math.sin((Math.PI / 2) * i + Math.PI / 4);
    const sampleMax = Math.max(...Array.from(data).map(Math.abs));
    expect(sampleMax).toBeCloseTo(0.7071, 3);

    const ceilingDb = -1;
    applyTruePeakLimiter(makeBuffer(data), { enabled: true, ceiling: ceilingDb, oversampleFactor: 4 });

    const truePeak = referenceTruePeak(data);
    const ceilingLinear = Math.pow(10, ceilingDb / 20);
    // The old code only measured sample peak (0.707) and left the true peak at ~1.0 (0 dBTP).
    expect(truePeak).toBeLessThanOrEqual(ceilingLinear * 1.02);
  });

  test('leaves quiet material untouched', () => {
    const data = new Float32Array(2048);
    for (let i = 0; i < data.length; i++) data[i] = 0.1 * Math.sin(i * 0.05);
    const copy = Float32Array.from(data);
    applyTruePeakLimiter(makeBuffer(data), { enabled: true, ceiling: -1, oversampleFactor: 4 });
    expect(Array.from(data)).toEqual(Array.from(copy));
  });
});
