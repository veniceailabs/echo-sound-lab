import { describe, expect, test } from 'vitest';
import {
  clipEnd, computePeaks, isAudible, moveClip, projectLength, rulerStep, scheduleClip, splitClip,
  trimClipEnd, trimClipStart, type TLClip, type TLTrack,
} from '../services/timelineProject';

const buf = (duration: number) => ({ duration }) as unknown as AudioBuffer;
const clip = (over: Partial<TLClip> = {}): TLClip => ({ id: 'c', trackId: 't', buffer: buf(10), start: 2, offset: 0, duration: 6, ...over });
const track = (over: Partial<TLTrack> = {}): TLTrack => ({ id: 't', name: 'T', kind: 'vocal', volume: 1, muted: false, solo: false, armed: false, clips: [], ...over });

describe('timeline clips', () => {
  test('project length is the end of the last clip', () => {
    expect(projectLength([track({ clips: [clip()] }), track({ id: 'u', clips: [clip({ start: 9, duration: 3 })] })])).toBe(12);
    expect(projectLength([])).toBe(0);
  });

  test('moving never goes before time zero', () => {
    expect(moveClip(clip(), -4).start).toBe(0);
    expect(moveClip(clip(), 5).start).toBe(5);
  });

  test('scheduling from the middle of a clip starts partway into its audio', () => {
    expect(scheduleClip(clip({ start: 2, offset: 1, duration: 6 }), 0)).toEqual({ delay: 2, offset: 1, duration: 6 });
    expect(scheduleClip(clip({ start: 2, offset: 1, duration: 6 }), 4)).toEqual({ delay: 0, offset: 3, duration: 4 });
    expect(scheduleClip(clip({ start: 2, offset: 1, duration: 6 }), 8)).toBeNull();
  });

  test('splitting makes two clips that together cover the same audio', () => {
    const parts = splitClip(clip({ start: 2, offset: 1, duration: 6 }), 5, 'd');
    expect(parts).not.toBeNull();
    const [a, b] = parts!;
    expect(a.start).toBe(2);
    expect(a.duration).toBe(3);
    expect(b.start).toBe(5);
    expect(b.offset).toBe(4); // 1 + 3: continues exactly where the first part stops
    expect(clipEnd(b)).toBe(clipEnd(clip({ start: 2, offset: 1, duration: 6 })));
  });

  test('splitting at an edge is refused instead of making a sliver', () => {
    expect(splitClip(clip(), 2.01, 'd')).toBeNull();
    expect(splitClip(clip(), 7.99, 'd')).toBeNull();
    expect(splitClip(clip(), 1, 'd')).toBeNull();
  });

  test('trimming the start keeps the audio in place on the timeline', () => {
    const c = clip({ start: 2, offset: 1, duration: 6 });
    const t = trimClipStart(c, 4);
    expect(t.start).toBe(4);
    expect(t.offset).toBe(3);
    expect(clipEnd(t)).toBe(clipEnd(c));
  });

  test('trimming the start cannot reveal audio before the beginning of the recording', () => {
    const c = clip({ start: 2, offset: 1, duration: 6 });
    expect(trimClipStart(c, -10).start).toBe(1); // 1 second of audio exists before the clip
    expect(trimClipStart(c, -10).offset).toBe(0);
  });

  test('trimming the end cannot go past the end of the recording or shrink to nothing', () => {
    const c = clip({ start: 2, offset: 1, duration: 6 }); // buffer is 10s long, 9s remain after offset
    expect(trimClipEnd(c, 100).duration).toBe(9);
    expect(trimClipEnd(c, 2).duration).toBeCloseTo(0.05);
    expect(trimClipEnd(c, 5).duration).toBe(3);
  });
});

describe('mute and solo', () => {
  test('mute silences a track; solo silences everyone else', () => {
    const a = track({ id: 'a' });
    const b = track({ id: 'b', muted: true });
    expect(isAudible(a, [a, b])).toBe(true);
    expect(isAudible(b, [a, b])).toBe(false);
    const s = track({ id: 's', solo: true });
    expect(isAudible(a, [a, s])).toBe(false);
    expect(isAudible(s, [a, s])).toBe(true);
  });
});

describe('waveform peaks and ruler', () => {
  test('peaks are the min and max of each bucket', () => {
    const data = Float32Array.from([0.1, -0.5, 0.3, 0.9, -0.2, 0.0, -0.8, 0.4]);
    const peaks = computePeaks([data], 4);
    expect(Array.from(peaks)).toEqual([expect.closeTo(-0.5, 5), expect.closeTo(0.9, 5), expect.closeTo(-0.8, 5), expect.closeTo(0.4, 5)]);
  });

  test('ruler labels stay readable at any zoom', () => {
    expect(rulerStep(200)).toBe(0.5);
    expect(rulerStep(80)).toBe(1);
    expect(rulerStep(20)).toBe(5);
    expect(rulerStep(1)).toBe(120);
  });
});
