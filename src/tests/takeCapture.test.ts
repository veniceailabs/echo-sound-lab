import { describe, expect, test } from 'vitest';
import { assembleChunks, micErrorMessage, MicError } from '../services/takeCapture';

describe('putting a take together from the mic batches', () => {
  test('batches are laid end to end by their audio-clock frames, in any arrival order', () => {
    const { samples, firstFrame } = assembleChunks([
      { frame: 104, samples: Float32Array.of(5, 6) },
      { frame: 100, samples: Float32Array.of(1, 2, 3, 4) },
    ], 48000);
    expect(firstFrame).toBe(100);
    expect(Array.from(samples)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  test('a skipped block becomes silence, so everything after it stays in time', () => {
    const { samples } = assembleChunks([
      { frame: 0, samples: Float32Array.of(1, 1) },
      { frame: 5, samples: Float32Array.of(2, 2) },
    ], 48000);
    expect(Array.from(samples)).toEqual([1, 1, 0, 0, 0, 2, 2]);
  });

  test('no batches, no samples', () => {
    expect(assembleChunks([], 48000).samples.length).toBe(0);
  });
});

describe('when the mic will not open', () => {
  test('each reason gets plain words that say what to do', () => {
    expect(micErrorMessage({ name: 'NotAllowedError' })).toMatch(/Allow the microphone/);
    expect(micErrorMessage({ name: 'NotFoundError' })).toMatch(/could not find a microphone/);
    expect(micErrorMessage({ name: 'NotReadableError' })).toMatch(/Another app/);
    expect(micErrorMessage(new MicError('This browser cannot record.'))).toBe('This browser cannot record.');
    expect(micErrorMessage(new Error('weird'))).toMatch(/did not start/);
  });
});
