/**
 * The small multitrack model behind the Studio timeline (like GarageBand's tracks and regions).
 * Pure functions only, so the editing rules are easy to test and cannot drift from the screen.
 *
 * Times are in seconds on the project timeline. A clip plays `duration` seconds of its audio buffer,
 * starting `offset` seconds into the buffer, placed at `start` on the timeline.
 */

export interface TLClip {
  id: string;
  trackId: string;
  buffer: AudioBuffer;
  start: number;
  offset: number;
  duration: number;
}

export interface TLTrack {
  id: string;
  name: string;
  kind: 'beat' | 'vocal';
  volume: number; // 0..1.5, 1 = unity
  muted: boolean;
  solo: boolean;
  armed: boolean;
  clips: TLClip[];
}

export const MIN_CLIP_SECONDS = 0.05;

export const clipEnd = (clip: Pick<TLClip, 'start' | 'duration'>): number => clip.start + clip.duration;

export function projectLength(tracks: TLTrack[]): number {
  let end = 0;
  for (const track of tracks) for (const clip of track.clips) end = Math.max(end, clipEnd(clip));
  return end;
}

/** Is this track heard right now, given mute and solo? */
export function isAudible(track: TLTrack, tracks: TLTrack[]): boolean {
  if (track.muted) return false;
  const anySolo = tracks.some((t) => t.solo);
  return !anySolo || track.solo;
}

/** Where to start a clip when playback begins at `playhead`. Null if the clip is already finished. */
export function scheduleClip(
  clip: Pick<TLClip, 'start' | 'offset' | 'duration'>,
  playhead: number,
): { delay: number; offset: number; duration: number } | null {
  const end = clipEnd(clip);
  if (end <= playhead) return null;
  if (playhead <= clip.start) return { delay: clip.start - playhead, offset: clip.offset, duration: clip.duration };
  const into = playhead - clip.start;
  return { delay: 0, offset: clip.offset + into, duration: clip.duration - into };
}

export const moveClip = (clip: TLClip, newStart: number): TLClip => ({ ...clip, start: Math.max(0, newStart) });

/** Cut a clip in two at a timeline position. Null if the cut would leave a sliver. */
export function splitClip(clip: TLClip, at: number, newId: string): [TLClip, TLClip] | null {
  if (at <= clip.start + MIN_CLIP_SECONDS || at >= clipEnd(clip) - MIN_CLIP_SECONDS) return null;
  const firstDuration = at - clip.start;
  return [
    { ...clip, duration: firstDuration },
    { ...clip, id: newId, start: at, offset: clip.offset + firstDuration, duration: clip.duration - firstDuration },
  ];
}

/** Drag the left edge of a clip. The audio stays where it is on the timeline; the clip just starts later or earlier. */
export function trimClipStart(clip: TLClip, newStart: number): TLClip {
  const earliest = Math.max(0, clip.start - clip.offset); // cannot reveal audio before the start of the buffer
  const latest = clipEnd(clip) - MIN_CLIP_SECONDS;
  const start = Math.min(latest, Math.max(earliest, newStart));
  const delta = start - clip.start;
  return { ...clip, start, offset: clip.offset + delta, duration: clip.duration - delta };
}

/** Drag the right edge of a clip. */
export function trimClipEnd(clip: TLClip, newEnd: number): TLClip {
  const longest = clip.start + (clip.buffer.duration - clip.offset);
  const end = Math.min(longest, Math.max(clip.start + MIN_CLIP_SECONDS, newEnd));
  return { ...clip, duration: end - clip.start };
}

/** Min and max of each bucket of samples, across all channels: what a waveform is drawn from. */
export function computePeaks(channels: Float32Array[], bucketSize: number): Float32Array {
  const length = channels[0]?.length ?? 0;
  const buckets = Math.max(1, Math.ceil(length / bucketSize));
  const peaks = new Float32Array(buckets * 2);
  for (let b = 0; b < buckets; b++) {
    let min = 0;
    let max = 0;
    const from = b * bucketSize;
    const to = Math.min(length, from + bucketSize);
    for (const data of channels) {
      for (let i = from; i < to; i++) {
        const v = data[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    peaks[b * 2] = min;
    peaks[b * 2 + 1] = max;
  }
  return peaks;
}

/** Pick a ruler tick spacing (seconds) that keeps labels about 80 px apart at the current zoom. */
export function rulerStep(pxPerSecond: number): number {
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120];
  return steps.find((s) => s * pxPerSecond >= 80) ?? 120;
}
