import { describe, expect, test, vi } from 'vitest';
import type { Stem } from '../types';
import { buildCanonicalStemRenderPlan } from '../services/canonicalStemRenderService';
import { analyzeLocalStemMix } from '../services/localStemMixAnalysisService';

function makeStem(id: string, samples: Float32Array, type: string): Stem {
  const right = new Float32Array(samples);
  return {
    id,
    name: id,
    type,
    buffer: {
      numberOfChannels: 2,
      length: samples.length,
      sampleRate: 1000,
      duration: samples.length / 1000,
      getChannelData: (channel: number) => channel === 0 ? samples : right,
    } as unknown as AudioBuffer,
    metrics: {} as Stem['metrics'],
    config: {},
  };
}

function fill(length: number, amplitude: number, invert = false): Float32Array {
  return Float32Array.from({ length }, (_value, index) => {
    const sample = amplitude * Math.sin((index / 1000) * Math.PI * 12);
    return invert ? -sample : sample;
  });
}

describe('localStemMixAnalysisService', () => {
  test('returns opt-in local balance suggestions without calling a service', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      const beat = makeStem('beat', fill(4000, 0.72), 'beat');
      const vocal = makeStem('lead vocal', fill(4000, 0.02), 'vocal');
      const plan = buildCanonicalStemRenderPlan({
        stems: [beat, vocal],
        states: {
          beat: { muted: false, solo: false, gain: 1, pan: 0 },
          'lead vocal': { muted: false, solo: false, gain: 1, pan: 0 },
        },
      });

      const result = analyzeLocalStemMix({ stems: [beat, vocal], plan });
      const vocalSuggestion = result.stemSuggestions.find((suggestion) => suggestion.stemId === vocal.id);

      expect(result.engine).toBe('esl-local-static-diagnostics-v1');
      expect(result.scope).toContain('no processing applied');
      expect(vocalSuggestion?.suggestedVolumeDb).toBeGreaterThan(0);
      expect(vocalSuggestion?.isSelected).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('flags anti-correlated overlapping lanes for a polarity check', () => {
    const takeA = makeStem('take A', fill(4000, 0.5), 'vocal');
    const takeB = makeStem('take B', fill(4000, 0.5, true), 'vocal');
    const plan = buildCanonicalStemRenderPlan({
      stems: [takeA, takeB],
      states: {
        'take A': { muted: false, solo: false, gain: 1, pan: 0 },
        'take B': { muted: false, solo: false, gain: 1, pan: 0 },
      },
    });

    const result = analyzeLocalStemMix({ stems: [takeA, takeB], plan });

    expect(result.conflicts.some((conflict) => conflict.includes('anti-correlated'))).toBe(true);
    expect(result.masterSuggestions.some((note) => note.includes('No audio was changed'))).toBe(true);
  });
});
