import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { LiveProcessingConfig } from '../types';

/**
 * Processing-config idempotence.
 *
 * `applyProcessingConfig` stored its own *sanitised* output in `currentConfig`,
 * and several call sites re-entered with that stored value
 * (`applyProcessingConfig(this.currentConfig)`, and `getSSCScan` re-sanitising
 * it). Elite-profile heuristics accumulate into `inputTrimDb`
 * (`inputTrimDb += -14 - targetLufs`), so every chain rebuild — device change,
 * parameter update, A/B toggle — silently attenuated the signal by another
 * 4.5 dB for a -9.5 LUFS profile.
 *
 * The engine now retains the raw requested config and re-derives from it, so
 * repeated application is stable. These tests pin that.
 */

class FakeAudioParam {
  value = 0;
  setTargetAtTime() {}
  setValueAtTime() {}
  linearRampToValueAtTime() {}
  cancelScheduledValues() {}
}

class FakeNode {
  connect() {}
  disconnect() {}
}

class FakeGainNode extends FakeNode {
  gain = new FakeAudioParam();
}

class FakeBiquadFilterNode extends FakeNode {
  type = 'peaking';
  frequency = new FakeAudioParam();
  gain = new FakeAudioParam();
  Q = new FakeAudioParam();
}

class FakeAnalyserNode extends FakeNode {
  fftSize = 0;
  frequencyBinCount = 1024;
  smoothingTimeConstant = 0;
  getByteFrequencyData() {}
  getByteTimeDomainData() {}
  getFloatTimeDomainData() {}
}

class FakeAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  sampleRate = 48000;
  destination = new FakeNode();
  createGain() { return new FakeGainNode(); }
  createAnalyser() { return new FakeAnalyserNode(); }
  createBiquadFilter() { return new FakeBiquadFilterNode(); }
  createBufferSource() { return new FakeNode(); }
  createDynamicsCompressor() {
    return Object.assign(new FakeNode(), {
      threshold: new FakeAudioParam(), knee: new FakeAudioParam(),
      ratio: new FakeAudioParam(), attack: new FakeAudioParam(),
      release: new FakeAudioParam(), reduction: 0,
    });
  }
  createStereoPanner() { return Object.assign(new FakeNode(), { pan: new FakeAudioParam() }); }
  createWaveShaper() { return Object.assign(new FakeNode(), { curve: null, oversample: 'none' }); }
  createDelay() { return Object.assign(new FakeNode(), { delayTime: new FakeAudioParam() }); }
  createConvolver() { return Object.assign(new FakeNode(), { buffer: null }); }
  createChannelSplitter() { return new FakeNode(); }
  createChannelMerger() { return new FakeNode(); }
  createBuffer() {
    return { duration: 1, length: 48000, sampleRate: 48000, numberOfChannels: 2,
             getChannelData: () => new Float32Array(48000) };
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  close() { return Promise.resolve(); }
}

describe('AudioEngine processing-config idempotence', () => {
  const g = globalThis as unknown as { window?: Window & typeof globalThis };
  const originalWindow = g.window;

  beforeEach(() => {
    g.window = {
      AudioContext: FakeAudioContext,
      webkitAudioContext: undefined,
    } as unknown as Window & typeof globalThis;
    // Chain construction is noisy; keep test output readable without swallowing errors.
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    g.window = originalWindow;
    vi.resetModules();
    vi.restoreAllMocks();
  });

  async function newEngine() {
    const { AudioEngine } = await import('../services/audioEngine');
    return new AudioEngine();
  }

  test('re-applying the same elite profile config does not compound inputTrimDb', async () => {
    const engine = await newEngine();
    const config: LiveProcessingConfig = { eliteProfile: 'dre_punch' };

    engine.applyProcessingConfig(config);
    const firstTrim = (engine as any).currentConfig.inputTrimDb;

    // A profile targeting -9.5 LUFS must contribute a real, non-zero trim,
    // otherwise this test would pass vacuously.
    expect(firstTrim).toBeLessThan(0);

    for (let i = 0; i < 5; i++) {
      engine.applyProcessingConfig((engine as any).requestedConfig);
    }

    expect(
      (engine as any).currentConfig.inputTrimDb,
      'inputTrimDb compounded across chain rebuilds — the signal is being attenuated repeatedly',
    ).toBe(firstTrim);
  });

  test('currentConfig is a fixed point — feeding it back changes nothing', async () => {
    // This is the invariant that actually protects the engine: whatever a call
    // site passes in, applying the resulting config again must be a no-op. It
    // holds regardless of which internal field a future refactor re-enters with,
    // so reverting to `applyProcessingConfig(this.currentConfig)` fails here.
    const engine = await newEngine();
    engine.applyProcessingConfig({ eliteProfile: 'dre_punch' });

    const settled = structuredClone((engine as any).currentConfig);
    expect(settled.inputTrimDb).toBeLessThan(0);

    engine.applyProcessingConfig(settled as LiveProcessingConfig);

    expect(
      (engine as any).currentConfig.inputTrimDb,
      'applying an already-derived config re-applied the profile heuristics',
    ).toBe(settled.inputTrimDb);
  });

  test('the caller\'s config object is never mutated by application', async () => {
    const engine = await newEngine();
    const config: LiveProcessingConfig = { eliteProfile: 'dre_punch' };
    const snapshot = structuredClone(config);

    engine.applyProcessingConfig(config);
    engine.applyProcessingConfig(config);

    expect(config).toEqual(snapshot);
  });

  test('getSSCScan does not re-apply profile heuristics', async () => {
    const engine = await newEngine();
    engine.applyProcessingConfig({ eliteProfile: 'dre_punch' });
    const before = (engine as any).currentConfig.inputTrimDb;

    engine.getSSCScan();
    engine.getSSCScan();

    expect((engine as any).currentConfig.inputTrimDb).toBe(before);
  });

  test('a config with no elite profile applies unchanged', async () => {
    const engine = await newEngine();
    // `targetGainDb` is omitted from LiveProcessingConfig, so use a field the
    // live config genuinely carries.
    engine.applyProcessingConfig({ outputTrimDb: -3 });
    engine.applyProcessingConfig((engine as any).requestedConfig);

    expect((engine as any).currentConfig.inputTrimDb).toBeUndefined();
    expect((engine as any).currentConfig.outputTrimDb).toBe(-3);
  });
});
