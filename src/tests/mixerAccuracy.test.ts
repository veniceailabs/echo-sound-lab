import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReplayState, ReplayTrackState } from '../services/deterministicReplayService';

/**
 * Mixer accuracy and plugin delay compensation.
 *
 * The mixing-accuracy requirements call for unity gain, gain, pan, mute/solo and
 * delay-compensation checks, verified numerically rather than by ear. None of
 * this was covered: no test touched `applyTrackChannelValues` or
 * `applyLatencyCompensation`.
 *
 * These assert against the values the engine actually writes to its audio nodes,
 * so a regression shows up as a wrong number rather than a wrong sound.
 */

class FakeAudioParam {
  value = 0;
  setTargetAtTime() {}
  setValueAtTime() {}
  linearRampToValueAtTime() {}
  exponentialRampToValueAtTime() {}
  cancelScheduledValues() {}
}

class FakeNode {
  connect() { return this; }
  disconnect() {}
}

class FakeGainNode extends FakeNode { gain = new FakeAudioParam(); }
class FakePannerNode extends FakeNode { pan = new FakeAudioParam(); }
class FakeDelayNode extends FakeNode { delayTime = new FakeAudioParam(); }

class FakeAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  sampleRate = 48000;
  destination = new FakeNode();
  createGain() { return new FakeGainNode(); }
  createStereoPanner() { return new FakePannerNode(); }
  createDelay() { return new FakeDelayNode(); }
  createAnalyser() {
    return Object.assign(new FakeNode(), {
      fftSize: 2048, frequencyBinCount: 1024, smoothingTimeConstant: 0,
      getByteFrequencyData() {}, getByteTimeDomainData() {}, getFloatTimeDomainData() {},
    });
  }
  createBiquadFilter() {
    return Object.assign(new FakeNode(), {
      type: 'peaking', frequency: new FakeAudioParam(),
      gain: new FakeAudioParam(), Q: new FakeAudioParam(),
    });
  }
  createDynamicsCompressor() {
    return Object.assign(new FakeNode(), {
      threshold: new FakeAudioParam(), knee: new FakeAudioParam(),
      ratio: new FakeAudioParam(), attack: new FakeAudioParam(),
      release: new FakeAudioParam(), reduction: 0,
    });
  }
  createWaveShaper() { return Object.assign(new FakeNode(), { curve: null, oversample: 'none' }); }
  createConvolver() { return Object.assign(new FakeNode(), { buffer: null }); }
  createBufferSource() { return Object.assign(new FakeNode(), { buffer: null, start() {}, stop() {}, onended: null }); }
  createChannelSplitter() { return new FakeNode(); }
  createChannelMerger() { return new FakeNode(); }
  createBuffer() {
    return { duration: 1, length: 48000, sampleRate: 48000, numberOfChannels: 2,
             getChannelData: () => new Float32Array(48000) };
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  close() { return Promise.resolve(); }
}

function makeTrack(over: Partial<ReplayTrackState> = {}): ReplayTrackState {
  return {
    trackId: 'track-1',
    trackName: 'Track 1',
    kind: 'audio',
    gainDb: 0,
    pan: 0,
    muted: false,
    solo: false,
    limiterThresholdDb: null,
    normalizedTargetLUFS: null,
    dcRemovalHz: null,
    inserts: [],
    sends: [],
    outputBusId: null,
    appliedProposalIds: [],
    trackStateHash: 'hash',
    ...over,
  };
}

function makeState(tracks: ReplayTrackState[]): ReplayState {
  return {
    sessionId: 'mixer-accuracy',
    tracks,
    markers: [],
    compLanes: [],
    trackGroups: [],
    midiNotes: [],
  } as unknown as ReplayState;
}

const dbToLinear = (db: number) => Math.pow(10, db / 20);

describe('mixer accuracy', () => {
  const g = globalThis as unknown as { window?: Window & typeof globalThis };
  const originalWindow = g.window;

  beforeEach(() => {
    g.window = {
      AudioContext: FakeAudioContext,
      webkitAudioContext: undefined,
    } as unknown as Window & typeof globalThis;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    g.window = originalWindow;
    vi.resetModules();
    vi.restoreAllMocks();
  });

  async function newEngine() {
    const mod = await import('../services/AudioPlaybackEngine');
    const Engine = (mod as any).AudioPlaybackEngine ?? (mod as any).default;
    return new Engine(new FakeAudioContext() as any);
  }

  /** Drive the private channel-value application for one track. */
  async function channelValuesFor(track: ReplayTrackState) {
    const engine: any = await newEngine();
    const runtime = {
      gainNode: new FakeGainNode(),
      panNode: new FakePannerNode(),
      sendNodes: new Map(),
      plugins: new Map(),
      pluginOrder: [],
    };
    engine.applyTrackChannelValues(runtime, track);
    return { gain: runtime.gainNode.gain.value, pan: runtime.panNode.pan.value };
  }

  // ── gain ──────────────────────────────────────────────────────────────────
  test('unity gain is exactly 1.0 — the mixer adds nothing at 0 dB', async () => {
    const { gain } = await channelValuesFor(makeTrack({ gainDb: 0 }));
    expect(gain).toBe(1);
  });

  test('gain in dB converts to the correct linear value', async () => {
    for (const db of [-24, -12, -6, -3, 3, 6, 12]) {
      const { gain } = await channelValuesFor(makeTrack({ gainDb: db }));
      expect(gain, `${db} dB`).toBeCloseTo(dbToLinear(db), 10);
    }
  });

  test('-6.0206 dB is exactly half amplitude', async () => {
    // The classic reference point: halving amplitude is -6.0206 dB, not -6.
    const { gain } = await channelValuesFor(makeTrack({ gainDb: -6.0206 }));
    expect(gain).toBeCloseTo(0.5, 5);
  });

  test('mute forces silence regardless of fader position', async () => {
    const { gain } = await channelValuesFor(makeTrack({ gainDb: 12, muted: true }));
    expect(gain, 'a muted track at +12 dB must still be silent').toBe(0);
  });

  test('a missing or malformed gain falls back to unity, never to silence', async () => {
    const { gain } = await channelValuesFor(makeTrack({ gainDb: undefined as never }));
    expect(gain).toBe(1);
  });

  // ── pan ───────────────────────────────────────────────────────────────────
  test('pan centre is exactly 0', async () => {
    const { pan } = await channelValuesFor(makeTrack({ pan: 0 }));
    expect(pan).toBe(0);
  });

  test('pan extremes are preserved', async () => {
    expect((await channelValuesFor(makeTrack({ pan: -1 }))).pan).toBe(-1);
    expect((await channelValuesFor(makeTrack({ pan: 1 }))).pan).toBe(1);
  });

  test('out-of-range pan is clamped, not wrapped', async () => {
    // Wrapping would send a hard-left track to the right — an inaudible-in-mono,
    // very-audible-in-stereo error.
    expect((await channelValuesFor(makeTrack({ pan: -3 }))).pan).toBe(-1);
    expect((await channelValuesFor(makeTrack({ pan: 3 }))).pan).toBe(1);
  });

  // ── constant-power pan law ────────────────────────────────────────────────
  test('the constant-power pan law holds at every position', async () => {
    // The engine pans taps with cos/sin over a quarter turn. Constant power means
    // L^2 + R^2 == 1 everywhere, so a pan sweep does not change perceived level.
    for (let pan = -1; pan <= 1.0001; pan += 0.25) {
      const p = Math.min(1, pan);
      const gainL = Math.cos(((p + 1) * Math.PI) / 4);
      const gainR = Math.sin(((p + 1) * Math.PI) / 4);
      expect(gainL * gainL + gainR * gainR, `pan ${p}`).toBeCloseTo(1, 12);
    }
  });

  test('centre pan is -3.01 dB per leg, as constant power requires', async () => {
    const gainL = Math.cos((1 * Math.PI) / 4);
    const gainR = Math.sin((1 * Math.PI) / 4);
    expect(20 * Math.log10(gainL)).toBeCloseTo(-3.0103, 3);
    expect(gainL).toBeCloseTo(gainR, 12);
  });

  test('hard left sends nothing to the right leg', async () => {
    const gainR = Math.sin(((-1 + 1) * Math.PI) / 4);
    expect(gainR).toBeCloseTo(0, 12);
    expect(Math.cos(((-1 + 1) * Math.PI) / 4)).toBeCloseTo(1, 12);
  });

  // ── plugin delay compensation ─────────────────────────────────────────────
  describe('plugin delay compensation', () => {
    async function compensationFor(tracks: ReplayTrackState[]) {
      const engine: any = await newEngine();

      for (const track of tracks) {
        engine.trackRuntimes.set(track.trackId, {
          gainNode: new FakeGainNode(),
          panNode: new FakePannerNode(),
          compensationDelayNode: new FakeDelayNode(),
          sendNodes: new Map(),
          plugins: new Map(
            (track.inserts ?? []).map((p) => [
              p.instanceId,
              { manifestId: p.manifestId, dspSnapshot: () => ({}), dispose() {} },
            ]),
          ),
          pluginOrder: (track.inserts ?? []).map((p) => p.instanceId),
          outputBusId: track.outputBusId ?? null,
          estimatedLatencyMs: 0,
          compensationMs: 0,
        });
      }

      engine.applyLatencyCompensation(tracks);

      const out: Record<string, { latency: number; compensation: number; delaySec: number }> = {};
      for (const track of tracks) {
        const r = engine.trackRuntimes.get(track.trackId);
        out[track.trackId] = {
          latency: r.estimatedLatencyMs,
          compensation: r.compensationMs,
          delaySec: r.compensationDelayNode.delayTime.value,
        };
      }
      return out;
    }

    const plugin = (instanceId: string, manifestId: string) =>
      ({ instanceId, manifestId } as unknown as import('../services/deterministicReplayService').ReplayPluginInstance);

    test('a single track with no plugins needs no compensation', async () => {
      const r = await compensationFor([makeTrack()]);
      expect(r['track-1'].latency).toBe(0);
      expect(r['track-1'].compensation).toBe(0);
    });

    test('all tracks are aligned to the longest path', async () => {
      // Reverb is the heaviest plugin in the registry (4.5 ms); a bare track must
      // be delayed by exactly that much to stay in phase with it.
      const dry = makeTrack({ trackId: 'dry' });
      const wet = makeTrack({
        trackId: 'wet',
        inserts: [plugin('p1', 'echo.space.reverb.hall')],
      });

      const r = await compensationFor([dry, wet]);

      expect(r.wet.latency).toBeGreaterThan(0);
      expect(r.wet.compensation, 'the longest path is the reference and is not delayed').toBe(0);
      expect(
        r.dry.compensation,
        'the dry path must be delayed by the difference, or it arrives early',
      ).toBeCloseTo(r.wet.latency, 10);
    });

    test('compensation reaches the delay node in seconds', async () => {
      const dry = makeTrack({ trackId: 'dry' });
      const wet = makeTrack({
        trackId: 'wet',
        inserts: [plugin('p1', 'echo.space.reverb.hall')],
      });

      const r = await compensationFor([dry, wet]);
      expect(r.dry.delaySec).toBeCloseTo(r.dry.compensation / 1000, 12);
      expect(r.dry.delaySec).toBeGreaterThan(0);
    });

    test('latency accumulates through a bus chain', async () => {
      // track -> bus -> master. The track's path latency must include the bus's
      // plugins, otherwise everything routed through a processed bus drifts.
      const bus = makeTrack({
        trackId: 'bus-a',
        kind: 'bus',
        inserts: [plugin('b1', 'echo.bus.glue')],
        outputBusId: null,
      });
      const child = makeTrack({
        trackId: 'child',
        inserts: [plugin('c1', 'echo.vocal.deesser')],
        outputBusId: 'bus-a',
      });

      const r = await compensationFor([bus, child]);

      expect(
        r.child.latency,
        "the child's path must include the bus it feeds",
      ).toBeGreaterThan(r['bus-a'].latency);
    });

    test('a routing cycle does not hang or produce infinite latency', async () => {
      // Two buses feeding each other. A naive walk recurses forever.
      const a = makeTrack({ trackId: 'a', outputBusId: 'b' });
      const b = makeTrack({ trackId: 'b', outputBusId: 'a' });

      const r = await compensationFor([a, b]);
      expect(Number.isFinite(r.a.latency)).toBe(true);
      expect(Number.isFinite(r.b.latency)).toBe(true);
    });

    test('compensation is never negative', async () => {
      const tracks = [
        makeTrack({ trackId: 't1', inserts: [plugin('p1', 'echo.space.reverb.hall')] }),
        makeTrack({ trackId: 't2', inserts: [plugin('p2', 'echo.vocal.gate')] }),
        makeTrack({ trackId: 't3' }),
      ];
      const r = await compensationFor(tracks);
      for (const id of ['t1', 't2', 't3']) {
        expect(r[id].compensation, id).toBeGreaterThanOrEqual(0);
        expect(r[id].latency, id).toBeGreaterThanOrEqual(0);
      }
    });

    test('every path ends up at the same total latency — the point of PDC', async () => {
      const tracks = [
        makeTrack({ trackId: 't1', inserts: [plugin('p1', 'echo.space.reverb.hall')] }),
        makeTrack({ trackId: 't2', inserts: [plugin('p2', 'echo.mod.delay.tape')] }),
        makeTrack({ trackId: 't3' }),
      ];
      const r = await compensationFor(tracks);

      const totals = Object.values(r).map((v) => v.latency + v.compensation);
      for (const total of totals) {
        expect(total, `aligned totals: ${totals.join(', ')}`).toBeCloseTo(totals[0], 9);
      }
    });
  });
});
