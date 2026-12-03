import { describe, expect, test } from 'vitest';
import { PolicyEngine } from '../action-authority/governance/semantic/PolicyEngine';
import { AcademyAudioEngine } from '../modules/master-class/engine/AcademyAudioEngine';

class FakeAudioBuffer {
  numberOfChannels: number;
  length: number;
  sampleRate: number;
  private channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  get duration(): number {
    return this.length / this.sampleRate;
  }

  getChannelData(channel: number): Float32Array {
    return this.channels[channel] ?? this.channels[0];
  }
}

class FakeAudioContext {
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): FakeAudioBuffer {
    return new FakeAudioBuffer(numberOfChannels, length, sampleRate);
  }
}

function ensurePolicyEngineReady(): void {
  try {
    PolicyEngine.getConfig();
  } catch {
    PolicyEngine.initialize();
  }
}

describe('AcademyAudioEngine', () => {
  test('creates a populated lesson object from real signal analysis', async () => {
    ensurePolicyEngineReady();
    (globalThis as typeof globalThis & { window: any }).window = {
      AudioContext: FakeAudioContext,
      webkitAudioContext: FakeAudioContext,
    };

    const audioContext = new FakeAudioContext();
    const sampleRate = 44100;
    const durationSec = 1.5;
    const buffer = audioContext.createBuffer(1, Math.floor(sampleRate * durationSec), sampleRate);
    const channelData = buffer.getChannelData(0);

    for (let i = 0; i < channelData.length; i += 1) {
      const t = i / sampleRate;
      channelData[i] = Math.sin(2 * Math.PI * 220 * t) * 0.42 + Math.sin(2 * Math.PI * 440 * t) * 0.14;
    }

    const engine = new AcademyAudioEngine();
    engine.initialize();

    const result = await engine.processAudio(buffer as unknown as AudioBuffer, 'user-123', 'Test Song');
    expect(result.success).toBe(true);
    expect(result.lessonObject).toBeDefined();
    expect(result.lessonObject?.stems.vocals.notes.length).toBeGreaterThanOrEqual(0);
    expect(result.lessonObject?.stems.bass.frequency.length).toBeGreaterThan(0);
    expect(result.lessonObject?.audioMetadata.tempo).toBeGreaterThan(0);
    expect(result.lessonObject?.visualizations.pianoRoll.notes.length).toBeGreaterThanOrEqual(0);
    expect(result.lessonObject?.visualizations.spectrogram.frames.length).toBeGreaterThan(0);
  });

  test('the spectrogram carries real spectral content, not placeholder frames', async () => {
    // Guards the two defects this replaced: `generateVisualizations` returned a
    // hardcoded `frames: []`, and the analysis behind it reported the index of
    // the loudest time-domain sample as a "frequency". A non-empty array is not
    // sufficient evidence — the frames must actually describe the input signal.
    ensurePolicyEngineReady();
    (globalThis as typeof globalThis & { window: any }).window = {
      AudioContext: FakeAudioContext,
      webkitAudioContext: FakeAudioContext,
    };

    const audioContext = new FakeAudioContext();
    const sampleRate = 44100;
    const buffer = audioContext.createBuffer(1, Math.floor(sampleRate * 1.5), sampleRate);
    const channelData = buffer.getChannelData(0);

    // 220 Hz dominant, 440 Hz at roughly a third the amplitude.
    for (let i = 0; i < channelData.length; i += 1) {
      const t = i / sampleRate;
      channelData[i] = Math.sin(2 * Math.PI * 220 * t) * 0.42 + Math.sin(2 * Math.PI * 440 * t) * 0.14;
    }

    const engine = new AcademyAudioEngine();
    engine.initialize();

    const result = await engine.processAudio(buffer as unknown as AudioBuffer, 'user-123', 'Two Tone');
    const spectrogram = result.lessonObject!.visualizations.spectrogram;
    const frames = spectrogram.frames;

    expect(frames.length).toBeGreaterThan(0);

    const frame = frames[Math.floor(frames.length / 2)];

    // The analysis must identify the dominant partial, not an arbitrary index.
    expect(frame.dominantFrequency).toBeGreaterThan(200);
    expect(frame.dominantFrequency).toBeLessThan(240);

    // Bin count must match a real 2048-point transform, and magnitudes must be
    // linear values in range — the old code wrote dB into this field, which for
    // quiet frames produced large negative numbers.
    expect(frame.frequencies.length).toBe(2048 / 2 + 1);
    expect(frame.magnitudes.length).toBe(frame.frequencies.length);
    for (const m of frame.magnitudes) {
      expect(m).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(m)).toBe(true);
    }

    // Energy must sit at the partials and be absent well away from them.
    const binOf = (hz: number) => Math.round((hz * 2048) / sampleRate);
    expect(frame.magnitudes[binOf(220)]).toBeGreaterThan(frame.magnitudes[binOf(5000)]);
    expect(frame.magnitudes[binOf(440)]).toBeGreaterThan(frame.magnitudes[binOf(5000)]);
    expect(frame.magnitudes[binOf(5000)]).toBeLessThan(0.01);

    // Timestamps must advance in real time, and the reported resolution must be
    // the true hop duration rather than a hardcoded 23 ms.
    expect(frames[1].timestamp).toBeGreaterThan(frames[0].timestamp);
    expect(spectrogram.timeResolution).toBeCloseTo((512 / sampleRate) * 1000, 6);
  });
});
