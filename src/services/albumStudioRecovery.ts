/**
 * Album Studio crash recovery ("Ghost Save") helpers.
 *
 * The studio keeps two copies of a session:
 *  - the full session (tracks, takes, media) in studioSessionStorage, saved two
 *    seconds after each change and loaded on start;
 *  - a small mixer and session snapshot in the Core session store (the Core API,
 *    or this device when there is no Core API), used to offer "Restore unsaved
 *    changes?" after a crash.
 *
 * These helpers build that snapshot, apply it back exactly the way the Restore
 * button does, and tell whether a recovered snapshot would change anything, so
 * the studio only asks when there is something to restore.
 */

import { BackendApiError } from './backendApi';

export interface RecoverableSend {
  sendId: string;
  targetTrackId: string;
  levelDb: number;
  preFader: boolean;
  enabled: boolean;
  mode?: 'aux' | 'sidechain';
}

export interface RecoverableTrack {
  id: string;
  name: string;
  muted: boolean;
  soloed: boolean;
  armed: boolean;
  volume: number;
  pan: number;
  gainDb: number;
  width: number;
  inputMono: boolean;
  outputBusId?: string | null;
  sends?: RecoverableSend[];
  regions: unknown[];
  fx: unknown;
}

export interface RecoverableMarker {
  id: string;
  positionSec: number;
  label: string;
  color: string;
}

export interface RecoverableMediaAsset {
  id: string;
  name: string;
  durationSec: number;
  sourceKind: unknown;
}

export interface AlbumStudioRecoverableState {
  bpm: number;
  captureChannelMode: 'mono' | 'stereo';
  timeSigNum: number;
  markers: RecoverableMarker[];
  tracks: RecoverableTrack[];
  mediaPool?: RecoverableMediaAsset[];
}

type RecoveredSnapshot = Record<string, any>;

/**
 * A number from a stored snapshot, or null. JSON turns NaN and Infinity into
 * null, and Number(null) is 0, so null and empty strings count as missing here;
 * otherwise a bad value would restore a fader or the tempo to 0.
 */
const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const finiteOr = <T>(value: unknown, fallback: T): number | T => toFiniteNumber(value) ?? fallback;

const positiveOrUndefined = (value: unknown): number | undefined => {
  const parsed = toFiniteNumber(value);
  return parsed !== null && parsed > 0 ? parsed : undefined;
};

const normalizeSendMode = (mode: unknown): 'aux' | 'sidechain' => (mode === 'sidechain' ? 'sidechain' : 'aux');

/** The snapshot saved for crash recovery. Same shape the Core API stores as dsp_state. */
export function buildAlbumDspState(state: AlbumStudioRecoverableState) {
  const { bpm, captureChannelMode, timeSigNum, markers, tracks } = state;
  const mediaPool = state.mediaPool ?? [];
  return {
    source: 'AlbumStudio',
    bpm,
    captureChannelMode,
    timeSigNum,
    markerCount: markers.length,
    trackCount: tracks.length,
    mediaPoolCount: mediaPool.length,
    regionCount: tracks.reduce((sum, track) => sum + track.regions.length, 0),
    tracks: tracks.map((track) => ({
      id: track.id,
      name: track.name,
      muted: track.muted,
      soloed: track.soloed,
      armed: track.armed,
      volume: track.volume,
      pan: track.pan,
      gainDb: track.gainDb,
      width: track.width,
      inputMono: track.inputMono,
      outputBusId: track.outputBusId ?? null,
      sends: Array.isArray(track.sends)
        ? track.sends.map((send) => ({
            sendId: send.sendId,
            targetTrackId: send.targetTrackId,
            levelDb: send.levelDb,
            preFader: send.preFader,
            enabled: send.enabled,
            mode: normalizeSendMode(send.mode),
          }))
        : [],
      regionCount: track.regions.length,
      fx: track.fx,
    })),
    markers: markers.map((marker) => ({
      id: marker.id,
      positionSec: marker.positionSec,
      label: marker.label,
      color: marker.color,
    })),
    mediaPool: mediaPool.map((asset) => ({
      id: asset.id,
      name: asset.name,
      durationSec: asset.durationSec,
      sourceKind: asset.sourceKind,
    })),
  };
}

/** One track with the recovered mixer settings applied, exactly as Restore applies them. */
export function applyRecoveredTrack<T extends RecoverableTrack>(track: T, recovered: Record<string, any>): T {
  return {
    ...track,
    name: typeof recovered.name === 'string' ? recovered.name : track.name,
    muted: Boolean(recovered.muted),
    soloed: Boolean(recovered.soloed),
    armed: Boolean(recovered.armed),
    volume: finiteOr(recovered.volume, track.volume),
    pan: finiteOr(recovered.pan, track.pan),
    gainDb: finiteOr(recovered.gainDb, track.gainDb),
    width: finiteOr(recovered.width, track.width),
    inputMono: Boolean(recovered.inputMono),
    outputBusId: typeof recovered.outputBusId === 'string' ? recovered.outputBusId : track.outputBusId ?? null,
    sends: Array.isArray(recovered.sends)
      ? recovered.sends
          .map((send: any) => ({
            sendId: typeof send?.sendId === 'string' ? send.sendId : '',
            targetTrackId: typeof send?.targetTrackId === 'string' ? send.targetTrackId : '',
            levelDb: finiteOr(send?.levelDb, 0),
            preFader: Boolean(send?.preFader),
            enabled: send?.enabled !== false,
            mode: normalizeSendMode(send?.mode),
          }))
          .filter((send: RecoverableSend) => send.sendId && send.targetTrackId)
      : track.sends ?? [],
    fx: recovered.fx ?? track.fx,
  };
}

/** Apply a recovered snapshot to the current tracks. Tracks the snapshot does not know stay as they are. */
export function applyRecoveredTracks<T extends RecoverableTrack>(tracks: T[], snapshot: RecoveredSnapshot): T[] {
  const recoveredTracks: any[] = Array.isArray(snapshot.tracks) ? snapshot.tracks : [];
  return tracks.map((track) => {
    const recovered = recoveredTracks.find((item) => item?.id === track.id);
    return recovered ? applyRecoveredTrack(track, recovered) : track;
  });
}

/** Session-wide settings a Restore would set. A field is left out when the snapshot has no usable value. */
export function readRecoveredSettings(snapshot: RecoveredSnapshot): {
  bpm?: number;
  timeSigNum?: number;
  captureChannelMode?: 'mono' | 'stereo';
  markers?: RecoverableMarker[];
} {
  const settings: ReturnType<typeof readRecoveredSettings> = {};
  const bpm = positiveOrUndefined(snapshot.bpm);
  const timeSigNum = positiveOrUndefined(snapshot.timeSigNum);
  if (bpm !== undefined) settings.bpm = bpm;
  if (timeSigNum !== undefined) settings.timeSigNum = timeSigNum;
  if (snapshot.captureChannelMode === 'mono' || snapshot.captureChannelMode === 'stereo') {
    settings.captureChannelMode = snapshot.captureChannelMode;
  }
  if (Array.isArray(snapshot.markers)) settings.markers = snapshot.markers as RecoverableMarker[];
  return settings;
}

/** JSON with sorted keys, so two objects with the same content always compare equal. */
export function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.keys(value as Record<string, unknown>)
    .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`);
  return `{${entries.join(',')}}`;
}

const restorableTrackView = (track: RecoverableTrack) => ({
  name: track.name,
  muted: Boolean(track.muted),
  soloed: Boolean(track.soloed),
  armed: Boolean(track.armed),
  volume: track.volume,
  pan: track.pan,
  gainDb: track.gainDb,
  width: track.width,
  inputMono: Boolean(track.inputMono),
  outputBusId: track.outputBusId ?? null,
  sends: (track.sends ?? [])
    .filter((send) => send?.sendId && send?.targetTrackId)
    .map((send) => ({
      sendId: send.sendId,
      targetTrackId: send.targetTrackId,
      levelDb: send.levelDb,
      preFader: Boolean(send.preFader),
      enabled: send.enabled !== false,
      mode: normalizeSendMode(send.mode),
    })),
  fx: track.fx,
});

const markerView = (markers: RecoverableMarker[]) =>
  markers.map((marker) => ({
    id: marker?.id,
    positionSec: marker?.positionSec,
    label: marker?.label,
    color: marker?.color,
  }));

/**
 * True when restoring the snapshot would change what is on screen now.
 * The studio already reloads the full session on start, so most snapshots match
 * it, and asking "Restore unsaved changes?" then would only be noise.
 */
export function hasRecoverableChanges(snapshot: RecoveredSnapshot | null | undefined, current: AlbumStudioRecoverableState): boolean {
  if (!snapshot || typeof snapshot !== 'object') return false;

  const restoredTracks = applyRecoveredTracks(current.tracks, snapshot);
  for (let index = 0; index < current.tracks.length; index += 1) {
    if (stableStringify(restorableTrackView(restoredTracks[index])) !== stableStringify(restorableTrackView(current.tracks[index]))) {
      return true;
    }
  }

  const settings = readRecoveredSettings(snapshot);
  if (settings.bpm !== undefined && settings.bpm !== current.bpm) return true;
  if (settings.timeSigNum !== undefined && settings.timeSigNum !== current.timeSigNum) return true;
  if (settings.captureChannelMode !== undefined && settings.captureChannelMode !== current.captureChannelMode) return true;
  if (settings.markers !== undefined && stableStringify(markerView(settings.markers)) !== stableStringify(markerView(current.markers))) {
    return true;
  }
  return false;
}

/** A short, plain reason a save or load failed, for the save button's tooltip. */
export function describeStorageError(error: unknown): string {
  // The on-device store already words its errors for people.
  if (error instanceof BackendApiError && error.message) return error.message;
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'QuotaExceededError') return 'This device is out of storage space.';
  if (name === 'SecurityError' || name === 'InvalidStateError') {
    return 'This browser is blocking on-device storage. Check that site data is allowed and you are not in a private window.';
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return message.trim() || 'Unknown storage error.';
}
