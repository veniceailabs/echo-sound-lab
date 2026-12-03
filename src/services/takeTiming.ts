/**
 * Timing for recording a take: the count-in and click grid, where a take lands on the timeline, how a new take
 * replaces the part of an older one it covers, and how to measure the real delay when the mic can hear the beat.
 * Pure functions only, so the rules are tested and cannot drift from what you hear.
 */

import { fft, ifft } from './stemSeparation/fft';
import { clipEnd, isAudible, MIN_CLIP_SECONDS, type TLClip, type TLTrack } from './timelineProject';

export interface GridBeat { time: number; accent: boolean }

/** Beats of a steady grid with time in [from, to). `origin` is where bar 1 beat 1 falls; beat 1 of each bar is accented. */
export function gridBeats(bpm: number, from: number, to: number, beatsPerBar = 4, origin = 0): GridBeat[] {
  if (!(bpm > 0) || !(to > from) || !Number.isFinite(from) || !Number.isFinite(to)) return [];
  const step = 60 / bpm;
  const out: GridBeat[] = [];
  let k = Math.ceil((from - origin) / step - 1e-9);
  let time = origin + k * step;
  while (time < to - 1e-9) {
    out.push({ time, accent: ((k % beatsPerBar) + beatsPerBar) % beatsPerBar === 0 });
    k += 1;
    time = origin + k * step;
  }
  return out;
}

/** One bar of clicks before the take: how long it lasts and when each click falls (seconds from its start). */
export function countIn(bpm: number, beatsPerBar = 4): { seconds: number; beats: GridBeat[] } {
  const seconds = (beatsPerBar * 60) / bpm;
  return { seconds, beats: gridBeats(bpm, 0, seconds, beatsPerBar) };
}

export interface TakeTiming {
  sampleRate: number;
  /** Audio-clock frame of the first captured sample. */
  firstFrame: number;
  /** Audio-clock time at which the timeline position where recording began was sent to the speakers. */
  startTime: number;
  /** Seconds from sending sound to the speakers until the mic's copy of it reaches us (measured or estimated). */
  roundTrip: number;
}

/** Which captured sample lines up with the timeline position where recording began. */
export function takeStartSample(timing: TakeTiming): number {
  return Math.round((timing.startTime + timing.roundTrip) * timing.sampleRate) - timing.firstFrame;
}

/**
 * The clip for a finished take. It starts where recording began; the count-in before it stays in the clip,
 * hidden, so dragging the clip's left edge can reveal a line that came in early.
 */
export function takeClip(buffer: AudioBuffer, startSample: number, startAt: number, id: string, trackId: string): TLClip | null {
  let offset = startSample / buffer.sampleRate;
  let start = startAt;
  if (offset < 0) {
    start = startAt - offset;
    offset = 0;
  }
  const duration = buffer.duration - offset;
  if (!(duration >= MIN_CLIP_SECONDS)) return null;
  return { id, trackId, buffer, start, offset, duration };
}

/**
 * Put a new take on a track, like punching in: it replaces the older audio it covers there, and the rest of
 * the older clips stays exactly where it was. Undo brings the older audio back.
 */
export function placeTake(clips: TLClip[], take: TLClip, newId: () => string): TLClip[] {
  const from = take.start;
  const to = clipEnd(take);
  const out: TLClip[] = [];
  for (const clip of clips) {
    const start = clip.start;
    const end = clipEnd(clip);
    if (end <= from || start >= to) {
      out.push(clip);
      continue;
    }
    const keepsLeft = start < from && from - start >= MIN_CLIP_SECONDS;
    if (keepsLeft) out.push({ ...clip, duration: from - start });
    if (end > to && end - to >= MIN_CLIP_SECONDS) {
      const into = to - start;
      out.push({ ...clip, id: keepsLeft ? newId() : clip.id, start: to, offset: clip.offset + into, duration: end - to });
    }
  }
  out.push(take);
  return out.sort((a, b) => a.start - b.start);
}

export interface BleedLag {
  /** Seconds the mic's copy of the beat arrived after the beat was sent out. */
  seconds: number;
  /** How far the true peak stands above the rest of the correlation (higher is surer). */
  strength: number;
  /** True peak over the next best one; near 1 means two delays looked equally likely. */
  clarity: number;
}

const nextPow2 = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(2, n)));

function decimate(x: Float32Array, factor: number): Float32Array {
  if (factor <= 1) return Float32Array.from(x);
  const out = new Float32Array(Math.floor(x.length / factor));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    const base = i * factor;
    for (let j = 0; j < factor; j++) sum += x[base + j];
    out[i] = sum / factor;
  }
  return out;
}

/**
 * When you record without headphones, the mic hears the beat. That is a gift: we know exactly what was played,
 * so finding where it shows up in the recording measures the real delay of this device, speakers and room.
 *
 * `recorded` and `played` start at the same moment on the audio clock; `played` is what was sent to the
 * speakers. Returns null when the mic did not clearly hear the beat (headphones on, or too quiet).
 * Generalized cross-correlation with phase weighting (GCC-PHAT), so a loud vocal on top does not fool it.
 */
export function findBleedLag(recorded: Float32Array, played: Float32Array, sampleRate: number, maxLagSeconds = 0.35): BleedLag | null {
  const factor = Math.max(1, Math.floor(sampleRate / 12000));
  const rate = sampleRate / factor;
  const rec = decimate(recorded, factor);
  const ref = decimate(played, factor);
  const maxLag = Math.min(Math.floor(maxLagSeconds * rate), Math.max(0, rec.length - 1));
  let refEnergy = 0;
  for (let i = 0; i < ref.length; i++) refEnergy += ref[i] * ref[i];
  let recEnergy = 0;
  for (let i = 0; i < rec.length; i++) recEnergy += rec[i] * rec[i];
  if (ref.length < rate * 0.5 || refEnergy / ref.length < 1e-7 || recEnergy / Math.max(1, rec.length) < 1e-9) return null;

  const size = nextPow2(Math.max(rec.length, ref.length) + maxLag + 1);
  const xr = new Float32Array(size); const xi = new Float32Array(size);
  const yr = new Float32Array(size); const yi = new Float32Array(size);
  xr.set(rec.subarray(0, Math.min(rec.length, size)));
  yr.set(ref.subarray(0, Math.min(ref.length, size)));
  fft(xr, xi);
  fft(yr, yi);

  // cross spectrum X·conj(Y), phase only, kept to the band where a beat and a mic both have something to say
  const lowBin = Math.ceil((80 / rate) * size);
  const highBin = Math.floor((Math.min(5000, rate * 0.45) / rate) * size);
  let meanMag = 0;
  const half = size / 2;
  for (let k = 0; k <= half; k++) {
    const cr = xr[k] * yr[k] + xi[k] * yi[k];
    const ci = xi[k] * yr[k] - xr[k] * yi[k];
    xr[k] = cr; xi[k] = ci;
    meanMag += Math.hypot(cr, ci);
  }
  meanMag /= half + 1;
  const floor = meanMag * 1e-3 + 1e-20;
  for (let k = 0; k <= half; k++) {
    if (k < lowBin || k > highBin) { xr[k] = 0; xi[k] = 0; } else {
      const m = Math.hypot(xr[k], xi[k]) + floor;
      xr[k] /= m; xi[k] /= m;
    }
    if (k > 0 && k < half) { xr[size - k] = xr[k]; xi[size - k] = -xi[k]; }
  }
  ifft(xr, xi);

  let best = 0; let bestValue = -Infinity;
  for (let lag = 0; lag <= maxLag; lag++) if (xr[lag] > bestValue) { bestValue = xr[lag]; best = lag; }
  if (!(bestValue > 0)) return null;
  const guard = Math.max(2, Math.round(rate * 0.002));
  let second = 0; let sumSq = 0; let count = 0;
  for (let lag = 0; lag <= maxLag; lag++) {
    if (Math.abs(lag - best) <= guard) continue;
    const v = xr[lag];
    sumSq += v * v; count += 1;
    if (v > second) second = v;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, count)) || 1e-12;
  // parabolic interpolation for a delay finer than one sample
  let fine = best;
  if (best > 0 && best < maxLag) {
    const a = xr[best - 1]; const b = xr[best]; const c = xr[best + 1];
    const denom = a - 2 * b + c;
    if (denom < 0) fine = best + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom));
  }
  return { seconds: fine / rate, strength: bestValue / rms, clarity: second > 0 ? bestValue / second : Infinity };
}

/**
 * What was sent to the speakers, sample by sample on the audio clock, from `startFrame` for `length` samples:
 * every audible clip at its track volume, plus the clicks. Playback began with timeline position `head` going
 * out at audio-clock time `ctxTime`. This is the reference the mic's copy is measured against.
 */
export function renderWhatPlayed(
  tracks: TLTrack[],
  playback: { ctxTime: number; head: number },
  clicks: { time: number; samples: Float32Array }[],
  startFrame: number,
  length: number,
  sampleRate: number,
): Float32Array {
  const out = new Float32Array(Math.max(0, length));
  // timeline position of out[i] is base + i / sampleRate
  const base = playback.head + startFrame / sampleRate - playback.ctxTime;
  for (const track of tracks) {
    if (!isAudible(track, tracks) || !(track.volume > 0)) continue;
    for (const clip of track.clips) {
      const from = Math.max(clip.start, playback.head);
      const i0 = Math.max(0, Math.ceil((from - base) * sampleRate));
      const i1 = Math.min(out.length, Math.floor((clipEnd(clip) - base) * sampleRate));
      if (i1 <= i0) continue;
      const channels: Float32Array[] = [];
      for (let c = 0; c < Math.min(2, clip.buffer.numberOfChannels); c++) channels.push(clip.buffer.getChannelData(c));
      const rate = clip.buffer.sampleRate;
      const scale = track.volume / channels.length;
      for (let i = i0; i < i1; i++) {
        const at = Math.round((clip.offset + base + i / sampleRate - clip.start) * rate);
        if (at < 0 || at >= clip.buffer.length) continue;
        let v = 0;
        for (const ch of channels) v += ch[at];
        out[i] += v * scale;
      }
    }
  }
  for (const click of clicks) {
    const at = Math.round(click.time * sampleRate) - startFrame;
    for (let j = 0; j < click.samples.length; j++) {
      const i = at + j;
      if (i >= 0 && i < out.length) out[i] += click.samples[j];
    }
  }
  return out;
}

/** Trust a measured delay only when the beat was heard clearly and only one delay fits. */
export const isTrustworthyLag = (lag: BleedLag | null): lag is BleedLag => !!lag && lag.strength >= 8 && lag.clarity >= 1.3;
