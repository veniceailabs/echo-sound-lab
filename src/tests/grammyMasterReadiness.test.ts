import { describe, expect, test } from 'vitest';
import {
  applyOutputSafetyGain,
  buildMasteringReadinessChecks,
  computeMeasurementReadiness,
  createDeterministicDitherRandom,
} from '../services/grammyMasterService';

function makeBuffer(samples: number[]): Pick<AudioBuffer, 'length' | 'numberOfChannels' | 'sampleRate' | 'getChannelData'> {
  const data = new Float32Array(samples);
  return {
    length: data.length,
    numberOfChannels: 1,
    sampleRate: 48000,
    getChannelData: () => data,
  };
}

describe('grammyMasterService readiness and dither guards', () => {
  test('does not market a meter score as Grammy-level quality', () => {
    const readiness = computeMeasurementReadiness(-14, 10, -1);

    expect(readiness.grade).toBe(100);
    expect(readiness.label).toBe('MEASUREMENT PASS - LISTENING REQUIRED');
    expect(readiness.label).not.toContain('GRAMMY');
  });

  test('uses the same deterministic dither stream for the same source and settings', () => {
    const buffer = makeBuffer([0, 0.1, -0.2, 0.3, -0.4]);
    const options = { genre: 'hip_hop' as const, targetLufs: -14, targetCeiling: -1 };
    const first = createDeterministicDitherRandom(buffer, options);
    const second = createDeterministicDitherRandom(buffer, options);

    expect(Array.from({ length: 8 }, () => first())).toEqual(Array.from({ length: 8 }, () => second()));
  });

  test('uses output readiness gates instead of a named-engineer similarity claim', () => {
    const checks = buildMasteringReadinessChecks(
      { integratedLufs: -14.3, truePeakDbfs: -1.2, crestDb: 9.5 },
      { targetLufs: -14, targetCeiling: -1 },
      'browser',
    );

    expect(checks.find((check) => check.id === 'loudness')?.status).toBe('pass');
    expect(checks.find((check) => check.id === 'listening')?.status).toBe('required');
    expect(checks.map((check) => check.label).join(' ')).not.toMatch(/engineer|grammy/i);
  });

  test('uses transparent attenuation rather than hard clipping after the mastering chain', () => {
    const channel = new Float32Array([1.3, -0.65, 0.325]);
    const result = applyOutputSafetyGain([channel], 1);

    expect(result.normalizedForHeadroom).toBe(true);
    expect(result.appliedGainDb).toBeLessThan(0);
    expect(result.postGainPeak).toBeLessThanOrEqual(1.000001);
    expect(channel[0] / channel[1]).toBeCloseTo(-2, 5);
  });
});
