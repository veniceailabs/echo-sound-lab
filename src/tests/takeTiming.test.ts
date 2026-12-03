import { describe, expect, test } from 'vitest';
import {
  countIn, findBleedLag, gridBeats, isTrustworthyLag, placeTake, renderWhatPlayed, takeClip, takeStartSample,
} from '../services/takeTiming';
import { clipEnd, type TLClip, type TLTrack } from '../services/timelineProject';

const buf = (duration: number, sampleRate = 48000) => ({ duration, sampleRate, length: Math.round(duration * sampleRate) }) as unknown as AudioBuffer;
const clip = (over: Partial<TLClip> = {}): TLClip => ({ id: 'old', trackId: 'v', buffer: buf(20), start: 2, offset: 0, duration: 8, ...over });
let n = 0;
const ids = () => `new-${n++}`;

describe('the click grid and the count-in', () => {
  test('beats fall on the grid, with beat 1 of each bar accented', () => {
    expect(gridBeats(120, 0, 2)).toEqual([
      { time: 0, accent: true }, { time: 0.5, accent: false }, { time: 1, accent: false }, { time: 1.5, accent: false },
    ]);
  });

  test('a window that starts mid-bar picks up the grid where it is', () => {
    const beats = gridBeats(120, 1.2, 3);
    expect(beats.map((b) => b.time)).toEqual([1.5, 2, 2.5]);
    expect(beats.map((b) => b.accent)).toEqual([false, true, false]);
  });

  test('the grid can start somewhere other than zero, and silly input gives no beats', () => {
    expect(gridBeats(60, 0, 3, 4, 0.25).map((b) => b.time)).toEqual([0.25, 1.25, 2.25]);
    expect(gridBeats(0, 0, 3)).toEqual([]);
    expect(gridBeats(120, 3, 1)).toEqual([]);
    expect(gridBeats(120, 0, Number.NaN)).toEqual([]);
  });

  test('a count-in is one bar of four clicks, the first one accented', () => {
    const ci = countIn(140);
    expect(ci.seconds).toBeCloseTo(240 / 140, 9);
    expect(ci.beats).toHaveLength(4);
    expect(ci.beats[0]).toEqual({ time: 0, accent: true });
    expect(ci.beats[3].time).toBeCloseTo(3 * (60 / 140), 9);
  });
});

describe('where a take lands', () => {
  test('the sample that lines up with the start is found on the audio clock, round trip included', () => {
    // capture began at 1.0 s, the start point went out at 2.5 s and took 20 ms to come back through the mic
    expect(takeStartSample({ sampleRate: 48000, firstFrame: 48000, startTime: 2.5, roundTrip: 0.02 })).toBe(Math.round(2.52 * 48000) - 48000);
  });

  test('the count-in stays in the clip, hidden before the start point', () => {
    const c = takeClip(buf(5), 72960, 10, 'take', 'v')!;
    expect(c.start).toBe(10);
    expect(c.offset).toBeCloseTo(1.52, 9);
    expect(c.duration).toBeCloseTo(3.48, 9);
  });

  test('if the mic started late, the take is placed later instead of shifting the audio', () => {
    const c = takeClip(buf(5), -4800, 3, 'take', 'v')!;
    expect(c.offset).toBe(0);
    expect(c.start).toBeCloseTo(3.1, 9);
    expect(c.duration).toBe(5);
  });

  test('a take that stopped before the start point is not a clip', () => {
    expect(takeClip(buf(1), 48000, 0, 'take', 'v')).toBeNull();
  });
});

describe('recording over an older take replaces what it covers', () => {
  test('takes that do not touch both stay, in time order', () => {
    const old = clip({ start: 0, duration: 4 });
    const take = clip({ id: 'take', start: 6, duration: 2 });
    expect(placeTake([old], take, ids).map((c) => c.id)).toEqual(['old', 'take']);
  });

  test('a take that covers the whole older one removes it', () => {
    const take = clip({ id: 'take', start: 1, duration: 10 });
    expect(placeTake([clip()], take, ids).map((c) => c.id)).toEqual(['take']);
  });

  test('a take in the middle keeps both ends of the older one, each still in its place', () => {
    const old = clip({ start: 2, offset: 1, duration: 8 }); // 2..10 on the timeline
    const take = clip({ id: 'take', start: 5, duration: 2 }); // 5..7
    const out = placeTake([old], take, ids);
    expect(out.map((c) => [c.start, clipEnd(c)])).toEqual([[2, 5], [5, 7], [7, 10]]);
    const [left, , right] = out;
    expect(left.id).toBe('old');
    expect(right.id).not.toBe('old');
    // the right part plays the same audio at the same time as before
    expect(right.offset - right.start).toBeCloseTo(old.offset - old.start, 9);
  });

  test('a take over the start or the end trims the older one on that side only', () => {
    const old = clip({ start: 2, duration: 8 });
    const overStart = placeTake([old], clip({ id: 'take', start: 0, duration: 4 }), ids);
    expect(overStart.map((c) => [c.id, c.start, clipEnd(c)])).toEqual([['take', 0, 4], ['old', 4, 10]]);
    expect(overStart[1].offset).toBeCloseTo(2, 9);
    const overEnd = placeTake([old], clip({ id: 'take', start: 8, duration: 4 }), ids);
    expect(overEnd.map((c) => [c.id, c.start, clipEnd(c)])).toEqual([['old', 2, 8], ['take', 8, 12]]);
  });

  test('slivers too short to hear are dropped instead of left behind', () => {
    const old = clip({ start: 2, duration: 8 });
    const out = placeTake([old], clip({ id: 'take', start: 2.01, duration: 7.98 }), ids);
    expect(out.map((c) => c.id)).toEqual(['take']);
  });
});

// ── measuring the real delay from the beat the mic heard ──
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 - 0.5; };
}

const SR = 48000;
function makeBeat(seconds: number, bpm = 140, seed = 1): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  const r = rng(seed);
  const beat = 60 / bpm;
  for (let k = 0; k * beat < seconds; k++) {
    const at = Math.round(k * beat * SR);
    const kickLen = Math.round(0.25 * SR);
    for (let i = 0; i < kickLen && at + i < out.length; i++) {
      const t = i / SR;
      out[at + i] += 0.8 * Math.sin(2 * Math.PI * (55 + 120 * Math.exp(-t * 30)) * t) * Math.exp(-t * 9);
    }
    const hat = Math.round((k + 0.5) * beat * SR);
    for (let i = 0; i < 0.03 * SR && hat + i < out.length; i++) out[hat + i] += 0.25 * r() * Math.exp(-i / (0.006 * SR));
  }
  const chord = [220, 261.6, 329.6];
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const bar = Math.floor(t / (beat * 4));
    for (const f of chord) out[i] += 0.05 * Math.sin(2 * Math.PI * f * (bar % 2 ? 1.122 : 1) * t);
  }
  return out;
}

function delayed(x: Float32Array, seconds: number, gain: number): Float32Array {
  const d = Math.round(seconds * SR);
  const out = new Float32Array(x.length);
  let lp = 0;
  for (let i = d; i < x.length; i++) {
    lp += 0.35 * (x[i - d] - lp); // a small laptop speaker loses the top end
    out[i] = gain * lp;
  }
  const echo = Math.round(0.007 * SR);
  for (let i = out.length - 1; i >= echo; i--) out[i] += 0.3 * out[i - echo]; // and the room adds a reflection
  return out;
}

function voice(length: number, seed = 7): Float32Array {
  const out = new Float32Array(length);
  const r = rng(seed);
  let phase = 0;
  for (let i = 0; i < length; i++) {
    const t = i / SR;
    const f = 196 * (1 + 0.01 * Math.sin(2 * Math.PI * 5.5 * t)) * (Math.floor(t / 0.6) % 2 ? 1.25 : 1);
    phase += (2 * Math.PI * f) / SR;
    let v = 0;
    for (let h = 1; h <= 8; h++) v += Math.sin(h * phase) / h;
    out[i] = 0.3 * v * (0.6 + 0.4 * Math.sin(2 * Math.PI * 1.3 * t)) + 0.01 * r();
  }
  return out;
}

const mix = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts[0].length);
  for (const p of parts) for (let i = 0; i < out.length; i++) out[i] += p[i];
  return out;
};

describe('measuring the real delay when the mic hears the beat', () => {
  const played = makeBeat(6);

  test('finds a laptop-speaker delay to a fraction of a millisecond, with a loud vocal on top', () => {
    const recorded = mix(delayed(played, 0.0373, 0.2), voice(played.length));
    const lag = findBleedLag(recorded, played, SR);
    expect(isTrustworthyLag(lag)).toBe(true);
    expect(Math.abs(lag!.seconds - 0.0373)).toBeLessThan(0.0003);
  });

  test('finds a long Bluetooth delay too', () => {
    const recorded = mix(delayed(played, 0.214, 0.15), voice(played.length, 3));
    const lag = findBleedLag(recorded, played, SR);
    expect(isTrustworthyLag(lag)).toBe(true);
    expect(Math.abs(lag!.seconds - 0.214)).toBeLessThan(0.0003);
  });

  test('works at 44.1 kHz as well as 48 kHz', () => {
    const at441 = (x: Float32Array) => { const out = new Float32Array(Math.floor(x.length * 44100 / SR)); for (let i = 0; i < out.length; i++) out[i] = x[Math.floor(i * SR / 44100)]; return out; };
    const recorded = mix(delayed(played, 0.051, 0.2), voice(played.length, 5));
    const lag = findBleedLag(at441(recorded), at441(played), 44100);
    expect(isTrustworthyLag(lag)).toBe(true);
    expect(Math.abs(lag!.seconds - 0.051)).toBeLessThan(0.0005);
  });

  test('with headphones (no beat in the mic) it says it does not know instead of guessing', () => {
    expect(isTrustworthyLag(findBleedLag(voice(played.length), played, SR))).toBe(false);
  });

  test('a beat that is nothing but the same click over and over is never trusted to the wrong delay', () => {
    const clicks = new Float32Array(6 * SR);
    const r = rng(11);
    const burst = Array.from({ length: 600 }, () => r());
    for (let at = 0; at + 600 < clicks.length; at += Math.round(0.1 * SR)) for (let i = 0; i < 600; i++) clicks[at + i] = burst[i] * Math.exp(-i / 120);
    const recorded = mix(delayed(clicks, 0.03, 0.3), voice(clicks.length, 9));
    const lag = findBleedLag(recorded, clicks, SR);
    if (isTrustworthyLag(lag)) expect(Math.abs(lag.seconds - 0.03)).toBeLessThan(0.0005);
  });

  test('silence in, nothing out', () => {
    expect(findBleedLag(new Float32Array(SR * 2), new Float32Array(SR * 2), SR)).toBeNull();
  });
});

describe('what was sent to the speakers, on the audio clock', () => {
  const rate = 1000; // a tiny rate keeps the numbers readable
  const ramp = (seconds: number) => {
    const data = Float32Array.from({ length: seconds * rate }, (_, i) => i / rate);
    return { duration: seconds, sampleRate: rate, length: data.length, numberOfChannels: 1, getChannelData: () => data } as unknown as AudioBuffer;
  };
  const track = (over: Partial<TLTrack>): TLTrack => ({ id: 'beat', name: 'Beat', kind: 'beat', volume: 1, muted: false, solo: false, armed: false, clips: [], ...over });

  test('the beat appears where it was scheduled, and nothing plays before playback began', () => {
    const beat = track({ clips: [{ id: 'b', trackId: 'beat', buffer: ramp(10), start: 0, offset: 0, duration: 10 }] });
    // playback began at timeline 2 s, sent out at audio-clock 5 s; the reference covers audio-clock 4..7 s
    const out = renderWhatPlayed([beat], { ctxTime: 5, head: 2 }, [], 4 * rate, 3 * rate, rate);
    expect(out[0]).toBe(0);
    expect(out[999]).toBe(0);
    expect(out[1000]).toBeCloseTo(2, 6); // 5 s on the clock is 2 s into the beat
    expect(out[2500]).toBeCloseTo(3.5, 6);
  });

  test('muted tracks are left out, volume counts, and clicks are added at their times', () => {
    const beat = track({ volume: 0.5, clips: [{ id: 'b', trackId: 'beat', buffer: ramp(10), start: 0, offset: 0, duration: 10 }] });
    const vocal = track({ id: 'v', kind: 'vocal', muted: true, clips: [{ id: 'v1', trackId: 'v', buffer: ramp(10), start: 0, offset: 0, duration: 10 }] });
    const out = renderWhatPlayed([beat, vocal], { ctxTime: 1, head: 0 }, [{ time: 0.5, samples: Float32Array.of(7, 7) }], 0, 2 * rate, rate);
    expect(out[500]).toBe(7);
    expect(out[501]).toBe(7);
    expect(out[1500]).toBeCloseTo(0.25, 6);
  });
});
