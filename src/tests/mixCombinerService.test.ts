import { describe, expect, test } from 'vitest';
import { MixCombinerService } from '../services/mixCombinerService';

class FakeAudioContext {
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): AudioBuffer {
    const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    return {
      numberOfChannels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (channel: number) => channels[channel]!,
    } as unknown as AudioBuffer;
  }
}

function makeBuffer(
  context: FakeAudioContext,
  samples: number[],
  sampleRate = 48000,
  channels = 1,
): AudioBuffer {
  const buffer = context.createBuffer(channels, samples.length, sampleRate);
  for (let channel = 0; channel < channels; channel += 1) {
    buffer.getChannelData(channel).set(samples);
  }
  return buffer;
}

describe('MixCombinerService', () => {
  test('creates premaster headroom instead of hard-clipping an overloaded sum', async () => {
    const context = new FakeAudioContext();
    const service = new MixCombinerService();
    const instrumental = makeBuffer(context, [1, -1, 0.5]);
    const vocal = makeBuffer(context, [1, -1, 0.5]);

    const result = await service.mixDownWithReport(context as unknown as AudioContext, instrumental, vocal, {
      instrumentalGainDb: 0,
      vocalGainDb: 0,
      targetPeakDbfs: -1,
    });

    const expectedPeak = Math.pow(10, -1 / 20);
    expect(result.preGainPeak).toBeCloseTo(2, 6);
    expect(result.outputPeak).toBeCloseTo(expectedPeak, 6);
    expect(result.buffer.getChannelData(0)[0]).toBeCloseTo(expectedPeak, 6);
    expect(result.buffer.getChannelData(0)[2]).toBeCloseTo(expectedPeak * 0.5, 6);
    expect(result.normalizedForHeadroom).toBe(true);
    expect(result.appliedGainDb).toBeCloseTo(-7.0206, 3);
  });

  test('preserves an already-safe mix instead of normalizing it louder', async () => {
    const context = new FakeAudioContext();
    const service = new MixCombinerService();
    const instrumental = makeBuffer(context, [0.25, -0.25]);
    const vocal = makeBuffer(context, [0.25, -0.25]);

    const result = await service.mixDownWithReport(context as unknown as AudioContext, instrumental, vocal, {
      instrumentalGainDb: 0,
      vocalGainDb: 0,
    });

    expect(result.preGainPeak).toBeCloseTo(0.5, 6);
    expect(result.outputPeak).toBeCloseTo(0.5, 6);
    expect(result.buffer.getChannelData(0)[0]).toBeCloseTo(0.5, 6);
    expect(result.normalizedForHeadroom).toBe(false);
    expect(result.appliedGainDb).toBe(0);
  });

  test('preserves source duration when the vocal and instrumental use different sample rates', async () => {
    const context = new FakeAudioContext();
    const service = new MixCombinerService();
    const instrumental = makeBuffer(context, Array.from({ length: 441 }, () => 0.25), 44100);
    const vocal = makeBuffer(context, Array.from({ length: 480 }, () => 0.25), 48000);

    const result = await service.mixDownWithReport(context as unknown as AudioContext, instrumental, vocal);

    expect(result.outputSampleRate).toBe(48000);
    expect(result.buffer.length).toBe(480);
    expect(result.sourceSampleRates).toEqual({ instrumental: 44100, vocal: 48000 });
    expect(result.buffer.getChannelData(0)[240]).toBeCloseTo(0.25 * Math.pow(10, -3 / 20) + 0.25, 3);
  });
});
