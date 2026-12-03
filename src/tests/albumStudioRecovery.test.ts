import { describe, expect, it } from 'vitest';
import {
  applyRecoveredTrack,
  applyRecoveredTracks,
  buildAlbumDspState,
  describeStorageError,
  hasRecoverableChanges,
  readRecoveredSettings,
  stableStringify,
  type AlbumStudioRecoverableState,
  type RecoverableTrack,
} from '../services/albumStudioRecovery';
import { BackendApiError } from '../services/backendApi';
import { STORAGE_UNAVAILABLE_MESSAGE } from '../services/coreSessionLocalStore';

/**
 * Album Studio crash recovery.
 *
 * Now that the recovery copy is kept on the device when there is no Core API,
 * the studio would offer "Restore unsaved changes?" on every reload unless it
 * checks whether the copy differs from the session it just loaded. These tests
 * pin that check to exactly what the Restore button applies.
 */

const makeTrack = (overrides: Partial<RecoverableTrack> = {}): RecoverableTrack => ({
  id: 'vox',
  name: 'Lead Vox',
  muted: false,
  soloed: false,
  armed: false,
  volume: 0.8,
  pan: 0,
  gainDb: 0,
  width: 1,
  inputMono: true,
  outputBusId: null,
  sends: [{ sendId: 's1', targetTrackId: 'verb', levelDb: -12, preFader: false, enabled: true, mode: 'aux' }],
  regions: [{}, {}],
  fx: { eq: { lowGain: 0, midGain: 1.5, highGain: -2 }, comp: { threshold: -18, ratio: 3 } },
  ...overrides,
});

const makeState = (overrides: Partial<AlbumStudioRecoverableState> = {}): AlbumStudioRecoverableState => ({
  bpm: 92,
  captureChannelMode: 'stereo',
  timeSigNum: 4,
  markers: [{ id: 'm1', positionSec: 12.5, label: 'Hook', color: '#f97316' }],
  tracks: [makeTrack(), makeTrack({ id: 'verb', name: 'Verb Bus', sends: [], inputMono: false })],
  mediaPool: [{ id: 'a1', name: 'beat.wav', durationSec: 180, sourceKind: 'upload' }],
  ...overrides,
});

/** What the Core API or the device store hands back: the snapshot after a JSON round trip. */
const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe('buildAlbumDspState', () => {
  it('keeps the snapshot shape the Core API stores', () => {
    const snapshot = buildAlbumDspState(makeState());
    expect(snapshot).toMatchObject({
      source: 'AlbumStudio',
      bpm: 92,
      timeSigNum: 4,
      captureChannelMode: 'stereo',
      trackCount: 2,
      markerCount: 1,
      mediaPoolCount: 1,
      regionCount: 4,
    });
    expect(snapshot.tracks[0]).toEqual({
      id: 'vox',
      name: 'Lead Vox',
      muted: false,
      soloed: false,
      armed: false,
      volume: 0.8,
      pan: 0,
      gainDb: 0,
      width: 1,
      inputMono: true,
      outputBusId: null,
      sends: [{ sendId: 's1', targetTrackId: 'verb', levelDb: -12, preFader: false, enabled: true, mode: 'aux' }],
      regionCount: 2,
      fx: makeTrack().fx,
    });
    expect(snapshot.mediaPool).toEqual([{ id: 'a1', name: 'beat.wav', durationSec: 180, sourceKind: 'upload' }]);
  });

  it('marks a send with no mode as aux, the same as before', () => {
    const snapshot = buildAlbumDspState(makeState({
      tracks: [makeTrack({ sends: [{ sendId: 's1', targetTrackId: 'verb', levelDb: -6, preFader: true, enabled: false }] })],
    }));
    expect(snapshot.tracks[0].sends[0].mode).toBe('aux');
  });
});

describe('applyRecoveredTrack', () => {
  it('applies the recovered mixer settings and keeps everything else', () => {
    const track = makeTrack();
    const restored = applyRecoveredTrack(track, {
      name: 'Lead Vox (comp)',
      muted: 1,
      soloed: 0,
      armed: true,
      volume: '1.1',
      pan: -0.4,
      gainDb: 3,
      width: 1.6,
      inputMono: false,
      outputBusId: 'bus-a',
      sends: [{ sendId: 's2', targetTrackId: 'delay', levelDb: -9, preFader: 1, mode: 'sidechain' }],
      fx: { eq: { lowGain: 2 } },
    });
    expect(restored).toMatchObject({
      id: 'vox',
      name: 'Lead Vox (comp)',
      muted: true,
      soloed: false,
      armed: true,
      volume: 1.1,
      pan: -0.4,
      gainDb: 3,
      width: 1.6,
      inputMono: false,
      outputBusId: 'bus-a',
      sends: [{ sendId: 's2', targetTrackId: 'delay', levelDb: -9, preFader: true, enabled: true, mode: 'sidechain' }],
      fx: { eq: { lowGain: 2 } },
    });
    expect(restored.regions).toBe(track.regions);
  });

  it('keeps the current value when a recovered number is missing or not a number', () => {
    const track = makeTrack({ volume: 0.7, pan: 0.2, gainDb: -3, width: 1.2 });
    const restored = applyRecoveredTrack(track, { volume: 'loud', pan: undefined, gainDb: 'x' });
    expect(restored.volume).toBe(0.7);
    expect(restored.pan).toBe(0.2);
    expect(restored.gainDb).toBe(-3);
    expect(restored.width).toBe(1.2);
    expect(restored.fx).toBe(track.fx);
    expect(restored.sends).toBe(track.sends);
  });

  it('does not zero a fader from a stored null, which is what JSON makes of NaN', () => {
    const track = makeTrack({ volume: 0.9, pan: -0.5 });
    const restored = applyRecoveredTrack(track, roundTrip({ volume: Number.NaN, pan: '', gainDb: Infinity }));
    expect(restored.volume).toBe(0.9);
    expect(restored.pan).toBe(-0.5);
    expect(restored.gainDb).toBe(track.gainDb);
  });

  it('drops recovered sends that have no id or target', () => {
    const restored = applyRecoveredTrack(makeTrack(), {
      sends: [{ sendId: '', targetTrackId: 'verb' }, { sendId: 's9' }, { sendId: 's3', targetTrackId: 'verb', levelDb: 'bad' }],
    });
    expect(restored.sends).toEqual([{ sendId: 's3', targetTrackId: 'verb', levelDb: 0, preFader: false, enabled: true, mode: 'aux' }]);
  });
});

describe('applyRecoveredTracks', () => {
  it('only changes tracks the snapshot knows, and leaves tracks added since alone', () => {
    const state = makeState();
    const added = makeTrack({ id: 'new', name: 'New idea', volume: 0.5 });
    const snapshot = roundTrip(buildAlbumDspState(state));
    snapshot.tracks[0].volume = 1.25;
    const result = applyRecoveredTracks([...state.tracks, added], snapshot);
    expect(result[0].volume).toBe(1.25);
    expect(result[1]).toEqual(state.tracks[1]);
    expect(result[2]).toBe(added);
  });

  it('copes with a snapshot that has no track list', () => {
    const tracks = makeState().tracks;
    expect(applyRecoveredTracks(tracks, {})).toEqual(tracks);
  });
});

describe('readRecoveredSettings', () => {
  it('reads only usable values', () => {
    expect(readRecoveredSettings({ bpm: '120', timeSigNum: 3, captureChannelMode: 'mono', markers: [] })).toEqual({
      bpm: 120,
      timeSigNum: 3,
      captureChannelMode: 'mono',
      markers: [],
    });
    expect(readRecoveredSettings({ bpm: 'fast', timeSigNum: null, captureChannelMode: 'quad', markers: 'none' })).toEqual({});
  });

  it('never restores a tempo or time signature of zero or below', () => {
    expect(readRecoveredSettings({ bpm: 0, timeSigNum: -4 })).toEqual({});
    expect(readRecoveredSettings(roundTrip({ bpm: Number.NaN, timeSigNum: '' }))).toEqual({});
  });
});

describe('hasRecoverableChanges', () => {
  it('is false when the snapshot matches what was loaded, so no prompt appears on a normal reload', () => {
    const state = makeState();
    expect(hasRecoverableChanges(roundTrip(buildAlbumDspState(state)), state)).toBe(false);
  });

  it('is false for empty or missing snapshots', () => {
    expect(hasRecoverableChanges(null, makeState())).toBe(false);
    expect(hasRecoverableChanges(undefined, makeState())).toBe(false);
  });

  it('ignores fx key order, which can differ after storage', () => {
    const state = makeState();
    const snapshot = roundTrip(buildAlbumDspState(state));
    snapshot.tracks[0].fx = { comp: { ratio: 3, threshold: -18 }, eq: { highGain: -2, midGain: 1.5, lowGain: 0 } };
    expect(hasRecoverableChanges(snapshot, state)).toBe(false);
  });

  it('ignores tracks the snapshot has that are gone now, since Restore cannot bring them back', () => {
    const state = makeState();
    const snapshot = roundTrip(buildAlbumDspState(state));
    snapshot.tracks.push({ ...snapshot.tracks[0], id: 'deleted', volume: 0.1 });
    expect(hasRecoverableChanges(snapshot, state)).toBe(false);
  });

  it('treats a missing send mode the same as aux', () => {
    const state = makeState({
      tracks: [makeTrack({ sends: [{ sendId: 's1', targetTrackId: 'verb', levelDb: -12, preFader: false, enabled: true }] })],
    });
    expect(hasRecoverableChanges(roundTrip(buildAlbumDspState(state)), state)).toBe(false);
  });

  it('treats a track with no send list the same as an empty one', () => {
    const state = makeState({ tracks: [makeTrack({ sends: undefined })] });
    expect(hasRecoverableChanges(roundTrip(buildAlbumDspState(state)), state)).toBe(false);
  });

  const changes: Array<[string, (snapshot: any) => void]> = [
    ['a fader move', (snapshot) => { snapshot.tracks[0].volume = 1.05; }],
    ['a pan move', (snapshot) => { snapshot.tracks[0].pan = 0.3; }],
    ['a mute', (snapshot) => { snapshot.tracks[1].muted = true; }],
    ['a solo', (snapshot) => { snapshot.tracks[0].soloed = true; }],
    ['a rename', (snapshot) => { snapshot.tracks[0].name = 'Double'; }],
    ['an EQ change', (snapshot) => { snapshot.tracks[0].fx.eq.midGain = 3; }],
    ['a send level', (snapshot) => { snapshot.tracks[0].sends[0].levelDb = -6; }],
    ['a new send', (snapshot) => { snapshot.tracks[1].sends.push({ sendId: 's5', targetTrackId: 'vox', levelDb: -20 }); }],
    ['a bus change', (snapshot) => { snapshot.tracks[0].outputBusId = 'bus-b'; }],
    ['a tempo change', (snapshot) => { snapshot.bpm = 96; }],
    ['a time signature change', (snapshot) => { snapshot.timeSigNum = 3; }],
    ['a capture mode change', (snapshot) => { snapshot.captureChannelMode = 'mono'; }],
    ['a moved marker', (snapshot) => { snapshot.markers[0].positionSec = 30; }],
    ['a new marker', (snapshot) => { snapshot.markers.push({ id: 'm2', positionSec: 60, label: 'Bridge', color: '#fff' }); }],
  ];

  for (const [label, change] of changes) {
    it(`is true for ${label}`, () => {
      const state = makeState();
      const snapshot = roundTrip(buildAlbumDspState(state));
      change(snapshot);
      expect(hasRecoverableChanges(snapshot, state)).toBe(true);
    });
  }

  it('agrees with Restore: after applying the snapshot there is nothing left to restore', () => {
    const state = makeState();
    const snapshot: any = roundTrip(buildAlbumDspState(state));
    snapshot.tracks[0].volume = 1.2;
    snapshot.tracks[0].fx.comp.ratio = 6;
    snapshot.bpm = 100;
    snapshot.markers[0].label = 'Chorus';

    const settings = readRecoveredSettings(snapshot);
    const restored: AlbumStudioRecoverableState = {
      ...state,
      tracks: applyRecoveredTracks(state.tracks, snapshot),
      bpm: settings.bpm ?? state.bpm,
      timeSigNum: settings.timeSigNum ?? state.timeSigNum,
      captureChannelMode: settings.captureChannelMode ?? state.captureChannelMode,
      markers: settings.markers ?? state.markers,
    };
    expect(hasRecoverableChanges(snapshot, state)).toBe(true);
    expect(hasRecoverableChanges(snapshot, restored)).toBe(false);
  });
});

describe('stableStringify', () => {
  it('sorts keys at every level and drops undefined values', () => {
    expect(stableStringify({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: undefined } })).toBe('{"a":{"d":[3,{"x":2,"y":1}]},"b":1}');
    expect(stableStringify(undefined)).toBe('null');
    expect(stableStringify([undefined, 'a'])).toBe('[null,"a"]');
  });
});

describe('describeStorageError', () => {
  it('passes on the device store messages, which are already written for people', () => {
    expect(describeStorageError(new BackendApiError(STORAGE_UNAVAILABLE_MESSAGE, 507))).toBe(STORAGE_UNAVAILABLE_MESSAGE);
  });

  it('explains a full disk and blocked storage in plain words', () => {
    expect(describeStorageError({ name: 'QuotaExceededError', message: 'quota' })).toBe('This device is out of storage space.');
    expect(describeStorageError({ name: 'SecurityError' })).toMatch(/blocking on-device storage/);
    expect(describeStorageError({ name: 'InvalidStateError' })).toMatch(/private window/);
  });

  it('falls back to the error text, and never returns an empty reason', () => {
    expect(describeStorageError(new Error('disk on fire'))).toBe('disk on fire');
    expect(describeStorageError('nope')).toBe('nope');
    expect(describeStorageError(new Error('  '))).toBe('Unknown storage error.');
    expect(describeStorageError(undefined)).toBe('Unknown storage error.');
  });
});
