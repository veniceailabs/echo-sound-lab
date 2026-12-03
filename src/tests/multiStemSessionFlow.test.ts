// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendApiError } from '../services/backendApi';

/**
 * Multi-stem comp state (lane picks, slice trims, arrangement moves) is kept
 * only through the Core session store. On the web that store is now this
 * device, so these tests render the workspace in jsdom and check that the
 * stored state is read back before anything is saved over it.
 */

const mocks = vi.hoisted(() => ({
  recoverCoreSession: vi.fn(),
  autosaveCoreSession: vi.fn(),
  acknowledgeCoreRecovery: vi.fn(),
  storageMode: vi.fn(() => 'device'),
}));

vi.mock('../services/coreApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/coreApi')>()),
  recoverCoreSession: mocks.recoverCoreSession,
  autosaveCoreSession: mocks.autosaveCoreSession,
  acknowledgeCoreRecovery: mocks.acknowledgeCoreRecovery,
  getCoreSessionStorageMode: mocks.storageMode,
}));

/** A stand-in Web Audio node: any method or property it lacks is another stand-in. */
function makeFakeNode(): any {
  const base: Record<string, unknown> = {
    value: 0,
    connect: (node: unknown) => node,
    disconnect() {},
    start() {},
    stop() {},
    setValueAtTime() {},
    setTargetAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    cancelScheduledValues() {},
  };
  const target = Object.assign(function fakeNode() {}, base);
  return new Proxy(target, {
    get(t: any, prop) {
      if (prop in t) return t[prop];
      if (typeof prop === 'symbol' || prop === 'then') return undefined;
      return makeFakeNode();
    },
    apply: () => makeFakeNode(),
  });
}

/** jsdom has no Web Audio; the workspace only needs to build its graph, not play. */
class FakeAudioContext {
  constructor() {
    const ctx: any = Object.assign(new EventTarget(), {
      state: 'suspended',
      currentTime: 0,
      sampleRate: 48000,
      baseLatency: 0,
      outputLatency: 0,
      destination: makeFakeNode(),
      onstatechange: null,
      resume: async () => {},
      suspend: async () => {},
      close: async () => {},
    });
    return new Proxy(ctx, {
      get(t, prop) {
        if (prop in t) {
          const value = t[prop];
          return typeof value === 'function' ? value.bind(t) : value;
        }
        if (typeof prop === 'symbol' || prop === 'then') return undefined;
        return makeFakeNode();
      },
    });
  }
}

let container: HTMLDivElement;
let root: Root | null = null;

const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const mountWorkspace = async () => {
  const { default: MultiStemWorkspace } = await import('../components/MultiStemWorkspace');
  root = createRoot(container);
  await act(async () => {
    root!.render(React.createElement(MultiStemWorkspace));
  });
};

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.storageMode.mockReturnValue('device');
  mocks.recoverCoreSession.mockResolvedValue({ status: 'empty', session: null });
  mocks.autosaveCoreSession.mockResolvedValue({ status: 'autosaved', session: {} });
  mocks.acknowledgeCoreRecovery.mockResolvedValue({ status: 'acknowledged' });

  if (!('ResizeObserver' in window)) {
    (window as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
  if (!window.matchMedia) {
    (window as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  }
  HTMLCanvasElement.prototype.getContext = (() => null) as any;
  (window as any).AudioContext = FakeAudioContext;
  (window as any).OfflineAudioContext = FakeAudioContext;
  (globalThis as any).AudioContext = FakeAudioContext;
  (globalThis as any).OfflineAudioContext = FakeAudioContext;
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = null;
  }
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Multi-stem comp state on start', () => {
  it('reads the stored comp state back before autosaving, even when reading is slow', async () => {
    const stored = {
      source: 'MultiStemWorkspace',
      comp_lane_overrides: { 'seg-1': 'take-b' },
      timeline_track_start_overrides: { 'stem-vox': 120 },
    };
    mocks.recoverCoreSession.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ status: 'available', session: { dsp_state: stored } }), 3000)),
    );

    await mountWorkspace();
    await flush(2500);
    // Before this fix the empty start-up state was autosaved at 2 seconds, over the stored state.
    expect(mocks.autosaveCoreSession).not.toHaveBeenCalled();

    await flush(600);
    expect(container.textContent).toContain('Recovered comp workspace state');
    expect(mocks.acknowledgeCoreRecovery).toHaveBeenCalledWith(expect.any(String));

    await flush(2500);
    expect(mocks.autosaveCoreSession).toHaveBeenCalled();
    const lastCall = mocks.autosaveCoreSession.mock.calls.at(-1)![0];
    expect(lastCall.dsp_state.comp_lane_overrides).toEqual({ 'seg-1': 'take-b' });
    expect(lastCall.dsp_state.timeline_track_start_overrides).toEqual({ 'stem-vox': 120 });
  });

  it('stays quiet on a first visit with nothing stored on this device', async () => {
    await mountWorkspace();
    await flush(100);
    expect(container.textContent).not.toContain('No stored comp state found');
    expect(container.textContent).not.toContain('Comp workspace recovery failed');
  });

  it('still reports an empty store when a Core API is connected, as before', async () => {
    mocks.storageMode.mockReturnValue('core');
    await mountWorkspace();
    await flush(100);
    expect(container.textContent).toContain('No stored comp state found');
  });

  it('says so when this device will not keep comp edits', async () => {
    mocks.autosaveCoreSession.mockRejectedValue(
      new BackendApiError('This device is out of storage space, so the session could not be saved.', 507),
    );
    await mountWorkspace();
    await flush(2500);
    expect(container.textContent).toContain('Comp edits are not being kept on this device: This device is out of storage space');
  });
});
