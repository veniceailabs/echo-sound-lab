import { describe, expect, test } from 'vitest';
import type { Stem } from '../types';
import { buildCanonicalStemRenderPlan } from '../services/canonicalStemRenderService';

function makeStem(id: string, sampleRate: number, durationSec: number): Stem {
  const length = Math.round(sampleRate * durationSec);
  const channels = [new Float32Array(length), new Float32Array(length)];
  return {
    id,
    name: id,
    type: id.includes('beat') ? 'beat' : 'vocal',
    buffer: {
      numberOfChannels: 2,
      length,
      sampleRate,
      duration: durationSec,
      getChannelData: (channel: number) => channels[channel]!,
    } as unknown as AudioBuffer,
    metrics: {} as Stem['metrics'],
    config: {},
  };
}

describe('canonicalStemRenderService', () => {
  test('preserves timeline trim and chooses a stable output sample rate', () => {
    const beat = makeStem('beat', 48_000, 2);
    const vocal = makeStem('vocal', 44_100, 1.5);

    const plan = buildCanonicalStemRenderPlan({
      stems: [beat, vocal],
      states: {
        beat: { muted: false, solo: false, gain: 0.8, pan: 0 },
        vocal: { muted: false, solo: false, gain: 1.25, pan: -0.2 },
      },
      timings: {
        beat: { startTimestampMs: 0, trimStartMs: 0, trimEndMs: 2000 },
        vocal: { startTimestampMs: 500, trimStartMs: 200, trimEndMs: 1200 },
      },
    });

    const vocalEntry = plan.entries.find((entry) => entry.stemId === 'vocal');
    expect(plan.outputSampleRate).toBe(48_000);
    expect(plan.durationSec).toBeCloseTo(2, 6);
    expect(plan.frameLength).toBe(96_000);
    expect(vocalEntry).toMatchObject({
      startTimeSec: 0.5,
      offsetSec: 0.2,
      durationSec: 1,
      gain: 1.25,
      pan: -0.2,
    });
  });

  test('applies mute and solo decisions identically to every render consumer', () => {
    const beat = makeStem('beat', 48_000, 1);
    const lead = makeStem('lead', 48_000, 1);
    const adlib = makeStem('adlib', 48_000, 1);

    const plan = buildCanonicalStemRenderPlan({
      stems: [beat, lead, adlib],
      states: {
        beat: { muted: false, solo: false, gain: 1, pan: 0 },
        lead: { muted: false, solo: true, gain: 1, pan: 0 },
        adlib: { muted: true, solo: true, gain: 1, pan: 0 },
      },
    });

    expect(plan.entries.map((entry) => entry.stemId)).toEqual(['lead']);
    expect(plan.skipped).toEqual([
      { stemId: 'beat', reason: 'not_soloed' },
      { stemId: 'adlib', reason: 'muted' },
    ]);
  });

  test('turns selected comp segments into actual render regions', () => {
    const beat = makeStem('beat', 48_000, 2);
    const takeA = makeStem('take-a', 48_000, 2);
    const takeB = makeStem('take-b', 48_000, 2);

    const plan = buildCanonicalStemRenderPlan({
      stems: [beat, takeA, takeB],
      states: {
        beat: { muted: false, solo: false, gain: 1, pan: 0 },
        'take-a': { muted: false, solo: false, gain: 1, pan: 0 },
        'take-b': { muted: false, solo: false, gain: 1, pan: 0 },
      },
      compStemIds: ['take-a', 'take-b'],
      compSegmentsByStem: {
        'take-a': [{ timelineStartMs: 200, timelineEndMs: 700, label: 'verse' }],
        'take-b': [{ timelineStartMs: 900, timelineEndMs: 1400, label: 'hook' }],
      },
    });

    expect(plan.entries.map((entry) => ({ id: entry.stemId, start: entry.startTimeSec, duration: entry.durationSec }))).toEqual([
      { id: 'beat', start: 0, duration: 2 },
      { id: 'take-a', start: 0.2, duration: 0.5 },
      { id: 'take-b', start: 0.9, duration: 0.5 },
    ]);
  });
});
