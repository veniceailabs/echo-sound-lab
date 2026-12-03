// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAlbumDspState } from '../services/albumStudioRecovery';

/**
 * Album Studio's start-up, autosave and crash-recovery flow, rendered in jsdom
 * with the two storage layers mocked:
 *  - studioSessionStorage holds the full session (tracks, takes, media);
 *  - coreApi holds the crash-recovery copy (the Core API, or this device).
 */

const mocks = vi.hoisted(() => ({
  hasSession: vi.fn(),
  loadSession: vi.fn(),
  saveSession: vi.fn(),
  getSessionMeta: vi.fn(() => null),
  recoverCoreSession: vi.fn(),
  autosaveCoreSession: vi.fn(),
  saveCoreSession: vi.fn(),
  acknowledgeCoreRecovery: vi.fn(),
  loadCoreSession: vi.fn(),
}));

vi.mock('../services/studioSessionStorage', () => ({
  hasSession: mocks.hasSession,
  loadSession: mocks.loadSession,
  saveSession: mocks.saveSession,
  getSessionMeta: mocks.getSessionMeta,
  clearSession: vi.fn(async () => {}),
}));

vi.mock('../services/coreApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/coreApi')>()),
  recoverCoreSession: mocks.recoverCoreSession,
  autosaveCoreSession: mocks.autosaveCoreSession,
  saveCoreSession: mocks.saveCoreSession,
  acknowledgeCoreRecovery: mocks.acknowledgeCoreRecovery,
  loadCoreSession: mocks.loadCoreSession,
  getCoreSessionStorageMode: () => 'device',
  subscribeCoreSessionStorageMode: () => () => {},
}));

const DEFAULT_FX = {
  eq: { enabled: false, low: 0, mid: 0, midQ: 1, high: 0 },
  comp: { enabled: false, threshold: -18, ratio: 4, attack: 10, release: 150 },
  reverb: { enabled: false, decay: 1.5, wet: 0.25 },
  delay: { enabled: false, time: 0.25, feedback: 0.35, wet: 0.2 },
};

const savedTrack = (id: string, name: string, volume: number) => ({
  id,
  name,
  color: '#22d3ee',
  armed: false,
  muted: false,
  soloed: false,
  volume,
  pan: 0,
  gainDb: 0,
  inputMono: false,
  regions: [],
  peakLevel: 0,
  peakHold: 0,
  peakHoldAt: 0,
  clipped: false,
  fx: structuredClone(DEFAULT_FX),
  width: 1,
  outputBusId: null,
  sends: [],
});

const savedSession = () => ({
  tracks: [savedTrack('t-vox', 'Lead Vox', 0.85), savedTrack('t-gtr', 'Rhythm Gtr', 0.7)],
  markers: [],
  mediaPool: [],
  bpm: 100,
  timeSigNum: 4,
  captureChannelMode: 'stereo' as const,
});

/** The recovery copy exactly as the studio would have written it for that session. */
const snapshotOf = (session: ReturnType<typeof savedSession>) => JSON.parse(JSON.stringify(buildAlbumDspState(session)));

let container: HTMLDivElement;
let root: Root | null = null;

const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const findButton = (label: string | RegExp) =>
  Array.from(container.querySelectorAll('button')).find((button) =>
    typeof label === 'string' ? button.textContent?.trim() === label : label.test(button.textContent ?? ''));

const saveButton = () => findButton(/Save Session|Saved|saving|Not saved|Backup failed|Load failed/);

const fireBeforeUnload = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

const mountStudio = async () => {
  const { AlbumStudio } = await import('../components/AlbumStudio');
  root = createRoot(container);
  await act(async () => {
    root!.render(React.createElement(AlbumStudio));
  });
};

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getSessionMeta.mockReturnValue(null);
  mocks.saveSession.mockResolvedValue(undefined);
  mocks.recoverCoreSession.mockResolvedValue({ status: 'empty', session: null });
  mocks.autosaveCoreSession.mockResolvedValue({ status: 'autosaved', session: {} });
  mocks.saveCoreSession.mockResolvedValue({ status: 'saved', session: {} });
  mocks.acknowledgeCoreRecovery.mockResolvedValue({ status: 'acknowledged' });
  mocks.loadCoreSession.mockResolvedValue({ status: 'loaded', session: {} });

  // Browser pieces jsdom does not have, stubbed so the studio can render.
  if (!('ResizeObserver' in window)) {
    (window as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
  if (!window.matchMedia) {
    (window as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  }
  HTMLCanvasElement.prototype.getContext = (() => null) as any;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});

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

describe('Album Studio start-up', () => {
  it('never saves over the saved session while it is still loading', async () => {
    mocks.hasSession.mockReturnValue(true);
    mocks.loadSession.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(savedSession()), 5000)));

    await mountStudio();
    await flush(4500);
    // Before this fix the empty studio was written over the saved session after 2 seconds.
    expect(mocks.saveSession).not.toHaveBeenCalled();
    expect(mocks.autosaveCoreSession).not.toHaveBeenCalled();
    expect(mocks.recoverCoreSession).not.toHaveBeenCalled();

    await flush(600);
    expect(mocks.recoverCoreSession).toHaveBeenCalledTimes(1);
    expect(container.innerHTML).toContain('Rhythm Gtr');

    // Loading it back is not a change, so nothing is written afterwards either.
    await flush(6000);
    expect(mocks.saveSession).not.toHaveBeenCalled();
    expect(mocks.autosaveCoreSession).not.toHaveBeenCalled();
    expect(fireBeforeUnload()).toBe(false);
  });

  it('does not ask to restore when the recovery copy matches the saved session', async () => {
    const session = savedSession();
    mocks.hasSession.mockReturnValue(true);
    mocks.loadSession.mockResolvedValue(session);
    mocks.recoverCoreSession.mockResolvedValue({ status: 'available', session: { dsp_state: snapshotOf(session) } });

    await mountStudio();
    await flush(100);

    expect(container.textContent).not.toContain('Session interrupted');
    expect(mocks.acknowledgeCoreRecovery).toHaveBeenCalledWith('album-studio-current');
  });

  it('asks to restore newer mixer settings, keeps the copy safe until answered, then saves the restored mix', async () => {
    const session = savedSession();
    const snapshot = snapshotOf(session);
    snapshot.tracks[0].volume = 1.2;
    snapshot.tracks[1].muted = true;
    mocks.hasSession.mockReturnValue(true);
    mocks.loadSession.mockResolvedValue(session);
    mocks.recoverCoreSession.mockResolvedValue({ status: 'available', session: { dsp_state: snapshot } });

    await mountStudio();
    await flush(100);
    expect(container.textContent).toContain('Session interrupted');
    expect(container.textContent).toContain('saved on this device');
    expect(mocks.acknowledgeCoreRecovery).not.toHaveBeenCalled();

    // While the question is open, the recovery copy is not replaced.
    await flush(5000);
    expect(mocks.autosaveCoreSession).not.toHaveBeenCalled();
    expect(fireBeforeUnload()).toBe(false);

    await act(async () => {
      findButton('Restore')!.click();
    });
    expect(container.textContent).not.toContain('Session interrupted');
    expect(mocks.acknowledgeCoreRecovery).toHaveBeenCalledWith('album-studio-current');

    // The restored mix is a change, so the tab warns until it is saved.
    expect(fireBeforeUnload()).toBe(true);
    await flush(2500);
    expect(mocks.saveSession).toHaveBeenCalledTimes(1);
    const [savedTracks] = mocks.saveSession.mock.calls[0];
    expect(savedTracks.map((track: any) => [track.id, track.volume, track.muted])).toEqual([
      ['t-vox', 1.2, false],
      ['t-gtr', 0.7, true],
    ]);
    expect(fireBeforeUnload()).toBe(false);
    // Restoring set the baseline, so the same settings are not written to the recovery copy again.
    expect(mocks.autosaveCoreSession).not.toHaveBeenCalled();
  });

  it('shows when the saved session could not be opened, and does not overwrite it on start', async () => {
    mocks.hasSession.mockReturnValue(true);
    mocks.loadSession.mockRejectedValue(Object.assign(new Error('blob store missing'), { name: 'NotFoundError' }));

    await mountStudio();
    await flush(5000);

    const button = saveButton()!;
    expect(button.textContent).toContain('Load failed');
    expect(button.title).toContain('could not be opened: blob store missing');
    expect(mocks.saveSession).not.toHaveBeenCalled();
  });
});

describe('Album Studio save button', () => {
  beforeEach(() => {
    mocks.hasSession.mockReturnValue(false);
  });

  it('says the session is saved on this device after a manual save', async () => {
    await mountStudio();
    await flush(100);

    await act(async () => {
      saveButton()!.click();
    });
    await flush(0);

    expect(mocks.saveSession).toHaveBeenCalledTimes(1);
    expect(mocks.saveCoreSession).toHaveBeenCalledWith(expect.objectContaining({ job_id: 'album-studio-current' }));
    expect(saveButton()!.textContent).toContain('Saved on device');
    await flush(3000);
    expect(saveButton()!.textContent).toContain('Save Session');
  });

  it('says "Not saved" with the reason when saving fails, instead of a false "Saved"', async () => {
    mocks.saveSession.mockRejectedValue(Object.assign(new Error('quota'), { name: 'QuotaExceededError' }));
    await mountStudio();
    await flush(100);

    await act(async () => {
      saveButton()!.click();
    });
    await flush(0);

    const button = saveButton()!;
    expect(button.textContent).toContain('Not saved');
    expect(button.textContent).not.toContain('Saved on device');
    expect(button.title).toContain('out of storage space');
    expect(mocks.saveCoreSession).not.toHaveBeenCalled();

    // The warning stays until a save works.
    await flush(5000);
    expect(saveButton()!.textContent).toContain('Not saved');

    mocks.saveSession.mockResolvedValue(undefined);
    await act(async () => {
      saveButton()!.click();
    });
    await flush(0);
    expect(saveButton()!.textContent).toContain('Saved on device');
  });

  it('says "Backup failed" when the session saved but the crash-recovery copy did not', async () => {
    mocks.saveCoreSession.mockRejectedValue(new Error('Core API returned 500'));
    await mountStudio();
    await flush(100);

    await act(async () => {
      saveButton()!.click();
    });
    await flush(0);

    const button = saveButton()!;
    expect(button.textContent).toContain('Backup failed');
    expect(button.title).toContain('Your session is saved, but its crash-recovery copy is not: Core API returned 500');
  });
});
