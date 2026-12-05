/**
 * Studio: a small multitrack timeline, in the spirit of GarageBand.
 *
 * You see your beat and your vocals as waveforms on tracks. Press Record to add a vocal on the armed track
 * while the beat plays: a one-bar count-in first, and the take lands exactly in time. Recording over an older
 * take replaces the part it covers. Drag a clip to move it, drag its edges to trim it, split it at the playhead,
 * delete it, mute or solo a track, change its volume, and undo. When it sounds right, press Finish: the song is
 * balanced, its tone shaped and made loud, off the main thread. Then the Studio says what it did in plain words,
 * plays before against after at the same loudness, and lets you undo the balance or the tone on their own.
 *
 * The mic is read on the same audio clock as the beat (services/takeCapture.ts), so a take is lined up to the
 * sample. When the mic can hear the beat (no headphones), the real delay of the speakers, room and mic is
 * measured from the take itself; otherwise the browser's own figures are used.
 *
 * All the editing and timing rules live in services/timelineProject.ts and services/takeTiming.ts (pure and
 * tested). This file is the screen and the audio.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { explainFinish, fairLevels, matchedGains, type FinishKind, type FinishLine, type FinishReport, type FinishStep } from '../services/finishSong';
import type { FinishAim } from '../services/recordCompare';
import { RecordCompare, type LoadedRecord } from './RecordCompare';
import { BlindTest, type BlindPair } from './BlindTest';
import { createFinishClient, type FinishClient } from '../services/finishSongClient';
import { estimateBpm } from '../services/genreDetector';
import {
  clipEnd, computePeaks, isAudible, moveClip, projectLength, rulerStep, scheduleClip, splitClip,
  trimClipEnd, trimClipStart, type TLClip, type TLTrack,
} from '../services/timelineProject';
import {
  countIn, findBleedLag, gridBeats, isTrustworthyLag, placeTake, renderWhatPlayed, takeClip, takeStartSample, type BleedLag,
} from '../services/takeTiming';
import { estimatedRoundTrip, micErrorMessage, openMicrophone, startTake, type LiveTake } from '../services/takeCapture';
import { CLICK_LEVEL, clickWave, scheduleClick } from '../services/clickTrack';
import { appleCard, ctaGlass, ctaQuiet, ctaRecord, ctaSuccess } from '../utils/secondLightStyles';
import { PackMakeCapture, type MakeSessionGuard } from './packEntry/PackMake';

interface StudioProps {
  /** `bpm` is known for a starter beat (its bars start at zero, so a click can follow it). */
  beat: { name: string; buffer: AudioBuffer; bpm?: number };
  onStartOver: () => void;
  packDesign?:boolean;
  onPackSession?:(state:MakeSessionGuard)=>void;
}

type TakePhase = 'idle' | 'opening' | 'counting' | 'recording' | 'saving';

type AbSide = 'before' | 'after' | 'record';

interface ActiveTake {
  live: LiveTake;
  stream: MediaStream;
  trackId: string;
  /** Timeline position where the take begins. */
  startAt: number;
  /** Audio-clock time when `startAt` is sent to the speakers. */
  startTime: number;
  /** Audio-clock times of each count-in number. */
  countTimes: number[];
  clicks: { time: number; accent: boolean }[];
}

/** A finished song, with what was done to it and the two versions for before and after. */
interface FinishedSong {
  report: FinishReport;
  lines: FinishLine[];
  before: AudioBuffer;
  after: AudioBuffer;
  /** Gains that make before and after equally loud (neither is ever above 1). */
  levels: { before: number; after: number };
  /** The tracks it was made from, to notice when the song has changed since. */
  tracks: TLTrack[];
}

const FINISH_STEP_WORDS: Record<FinishStep, string> = {
  vocal: 'Polishing your vocal…',
  balance: 'Setting your vocal against the beat…',
  tone: 'Shaping the tone…',
  loudness: 'Making it loud…',
  peaks: 'Keeping the peaks safe…',
};

// remembered choices, per browser
const HEADPHONES_KEY = 'esl.studio.headphones.v1';
const COUNT_IN_KEY = 'esl.studio.countIn.v1';
const CLICK_KEY = 'esl.studio.click.v1';
const readSetting = (key: string): string | null => {
  try { return window.localStorage.getItem(key); } catch { return null; }
};
const writeSetting = (key: string, value: string) => {
  try { window.localStorage.setItem(key, value); } catch { /* private mode: remembered for this visit only */ }
};

/** Everything you hear goes through this before the speakers, so nothing can clip harshly or jump out loud. */
const MONITOR_LIMITER_DELAY = 0.006; // the browser's limiter looks 6 ms ahead
/** How far behind the beat the mic's copy can arrive and still be measured (Bluetooth can be 0.3 s). */
const MAX_MEASURED_DELAY = 0.35;

/** A beat file's tempo, from the middle of the song where the groove has settled. */
function estimateTempo(buffer: AudioBuffer): number | null {
  const sr = buffer.sampleRate;
  if (buffer.duration < 6) return null;
  const from = Math.floor(buffer.length * 0.25);
  const data = buffer.getChannelData(0).subarray(from, Math.min(buffer.length, from + sr * 8));
  if (data.length < sr * 3) return null;
  const bpm = estimateBpm(data, sr);
  return Number.isFinite(bpm) && bpm >= 60 && bpm <= 200 ? Math.round(bpm * 10) / 10 : null;
}

const scaled = (x: Float32Array, k: number) => x.map((v) => v * k);

/** A mic peak (0..1) as a meter position (0..1), on a decibel scale like a real meter. */
const meterOf = (peak: number) => Math.max(0, Math.min(1, (20 * Math.log10(Math.max(peak, 1e-5)) + 48) / 48));

const HeadphonesIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="mx-auto h-10 w-10 text-orange-300" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 15v-3a8 8 0 0 1 16 0v3" />
    <rect x="3" y="14" width="4.5" height="7" rx="1.6" />
    <rect x="16.5" y="14" width="4.5" height="7" rx="1.6" />
  </svg>
);

const HEADER_W = 132;
const LANE_H = 92;
const RULER_H = 30;
const TRACK_COLORS = ['#f59e0b', '#f43f5e', '#34d399', '#60a5fa', '#c084fc'];
const BEAT_COLOR = '#818cf8';

// ── waveform peaks, cached per recording ──
const peakCache = new WeakMap<AudioBuffer, { peaks: Float32Array; perSecond: number; max: number }>();
function getPeaks(buffer: AudioBuffer) {
  let hit = peakCache.get(buffer);
  if (!hit) {
    const bucket = Math.max(64, Math.floor(buffer.sampleRate / 200));
    const channels: Float32Array[] = [];
    for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) channels.push(buffer.getChannelData(c));
    const peaks = computePeaks(channels, bucket);
    let max = 0;
    for (let i = 0; i < peaks.length; i++) max = Math.max(max, Math.abs(peaks[i]));
    hit = { peaks, perSecond: buffer.sampleRate / bucket, max };
    peakCache.set(buffer, hit);
  }
  return hit;
}

const fmt = (seconds: number) => {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}`;
};

let idCounter = 0;
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(idCounter++).toString(36)}`;

// ── one clip's waveform ──
const ClipWave: React.FC<{ clip: TLClip; zoom: number; color: string; height: number }> = ({ clip, zoom, color, height }) => {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const cssWidth = Math.max(2, Math.round(clip.duration * zoom));
  const pixelWidth = Math.min(cssWidth, 12000);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { peaks, perSecond, max } = getPeaks(clip.buffer);
    const scale = 1 / Math.max(max, 0.08); // make quiet recordings visible
    canvas.width = pixelWidth;
    canvas.height = height;
    ctx.clearRect(0, 0, pixelWidth, height);
    ctx.fillStyle = color;
    const mid = height / 2;
    const amp = mid * 0.88;
    for (let x = 0; x < pixelWidth; x++) {
      const t0 = clip.offset + (x / pixelWidth) * clip.duration;
      const t1 = clip.offset + ((x + 1) / pixelWidth) * clip.duration;
      const i0 = Math.max(0, Math.floor(t0 * perSecond));
      const i1 = Math.min(peaks.length / 2, Math.max(i0 + 1, Math.ceil(t1 * perSecond)));
      let lo = 0;
      let hi = 0;
      for (let i = i0; i < i1; i++) {
        if (peaks[i * 2] < lo) lo = peaks[i * 2];
        if (peaks[i * 2 + 1] > hi) hi = peaks[i * 2 + 1];
      }
      const top = mid - Math.min(1, hi * scale) * amp;
      const bottom = mid - Math.max(-1, lo * scale) * amp;
      ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
    }
  }, [clip.buffer, clip.offset, clip.duration, pixelWidth, height, color]);

  return <canvas ref={ref} style={{ width: cssWidth, height }} className="block" aria-hidden="true" />;
};

export const Studio: React.FC<StudioProps> = ({ beat, onStartOver, packDesign, onPackSession }) => {
  const beatLength = beat.buffer.duration;
  const [tracks, setTracks] = useState<TLTrack[]>(() => [
    {
      id: 'beat', name: 'Beat', kind: 'beat', volume: 1, muted: false, solo: false, armed: false,
      clips: [{ id: 'beat-clip', trackId: 'beat', buffer: beat.buffer, start: 0, offset: 0, duration: beat.buffer.duration }],
    },
    { id: 'vocal-1', name: 'Vocal', kind: 'vocal', volume: 1, muted: false, solo: false, armed: true, clips: [] },
  ]);
  const [history, setHistory] = useState<TLTrack[][]>([]);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [zoom, setZoom] = useState(() => Math.max(14, Math.min(90, Math.round(620 / Math.max(10, beat.buffer.duration)))));
  const [message, setMessage] = useState<string | null>(null);
  const [packMicError,setPackMicError]=useState<string|null>(null);
  const reportPackRef=useRef(onPackSession);
  reportPackRef.current=onPackSession;
  const [busy, setBusy] = useState<null | 'loud' | 'streaming'>(null);
  const [finished, setFinished] = useState<{ url: string; name: string } | null>(null);
  const [busyStep, setBusyStep] = useState<FinishStep | null>(null);
  const [keep, setKeep] = useState({ vocal: true, balance: true, tone: true }); // the optional finishing changes you kept
  const [result, setResult] = useState<FinishedSong | null>(null);
  const [abSide, setAbSide] = useState<AbSide>('after');
  const [record, setRecord] = useState<LoadedRecord | null>(null); // a released song to compare with, from this device
  const [aim, setAim] = useState<FinishAim | null>(null); // the record the finish is aimed at
  /** The same finish without the aim, kept for a blind test of aimed against not. */
  const [unaimed, setUnaimed] = useState<{ buffer: AudioBuffer; lufs: number } | null>(null);
  const [abPlaying, setAbPlaying] = useState(false);
  const [abPos, setAbPos] = useState(0);
  const [drag, setDrag] = useState<null | { mode: 'move' | 'left' | 'right'; clipId: string; startX: number; orig: TLClip }>(null);

  // ── recording state ──
  const [phase, setPhase] = useState<TakePhase>('idle');
  const [countBeat, setCountBeat] = useState<number | null>(null);
  const [micPeak, setMicPeak] = useState(0);
  const [askHeadphones, setAskHeadphones] = useState(false);
  const [countInOn, setCountInOn] = useState(() => readSetting(COUNT_IN_KEY) !== '0');
  const [clickOn, setClickOn] = useState(() => readSetting(CLICK_KEY) === '1');
  const isRecording = phase !== 'idle';
  const tempo = useMemo(() => beat.bpm ?? estimateTempo(beat.buffer), [beat.bpm, beat.buffer]);
  const gridKnown = beat.bpm != null;

  const ctxRef = useRef<AudioContext | null>(null);
  const masterRef = useRef<AudioNode | null>(null);
  const sourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const gainsRef = useRef<Map<string, GainNode>>(new Map());
  const rafRef = useRef(0);
  const playStartRef = useRef({ ctxTime: 0, head: 0 });
  const recordingRef = useRef<ActiveTake | null>(null);
  const finisherRef = useRef<{ tracks: TLTrack[]; client: FinishClient; before: AudioBuffer | null } | null>(null);
  const abRef = useRef<{ sources: AudioBufferSourceNode[]; gains: Partial<Record<AbSide, GainNode>>; levels: Record<AbSide, number>; ctxTime: number; from: number; timer: number } | null>(null);
  const recordRef = useRef<LoadedRecord | null>(null);
  recordRef.current = record;
  const blindStopRef = useRef<() => void>(() => {});
  const registerBlindStop = useCallback((stop: () => void) => { blindStopRef.current = stop; }, []);
  const resultRef = useRef<FinishedSong | null>(null);
  resultRef.current = result;
  const abSideRef = useRef(abSide);
  abSideRef.current = abSide;
  const chooseSideRef = useRef<(side: AbSide) => void>(() => {});
  const phaseRef = useRef<TakePhase>('idle');
  phaseRef.current = phase;
  const headphonesRef = useRef<string | null>(readSetting(HEADPHONES_KEY));
  const bleedTipShownRef = useRef(false);
  const mountedRef = useRef(true);
  const clickFromRef = useRef(0); // the click follows the grid from this timeline position (the count-in covers the bar before it)
  const clickUntilRef = useRef(0); // and has been scheduled up to here
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tracksRef = useRef(tracks);
  const playheadRef = useRef(0);
  tracksRef.current = tracks;
  playheadRef.current = playhead;

  const length = useMemo(() => Math.max(projectLength(tracks), beatLength), [tracks, beatLength]);
  const laneWidth = Math.ceil((length + 4) * zoom);
  const selectedClip = useMemo(() => tracks.flatMap((t) => t.clips).find((c) => c.id === selectedClipId) ?? null, [tracks, selectedClipId]);
  const vocalHasAudio = tracks.some((t) => t.kind === 'vocal' && t.clips.length > 0);
  useEffect(()=>{
    if(packDesign)reportPackRef.current?.({locked:isRecording||Boolean(busy),hasTakes:vocalHasAudio});
  },[packDesign,isRecording,busy,vocalHasAudio]);
  useEffect(()=>()=>{
    if(packDesign)reportPackRef.current?.({locked:false,hasTakes:false});
  },[packDesign]);

  const getCtx = useCallback((): AudioContext => {
    if (!ctxRef.current || ctxRef.current.state === 'closed') {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctxRef.current = new Ctor();
      masterRef.current = null;
      gainsRef.current = new Map();
    }
    return ctxRef.current;
  }, []);

  /** The Studio's output: a safety limiter just under full scale, then the speakers. */
  const getMaster = useCallback((ctx: AudioContext): AudioNode => {
    if (!masterRef.current) {
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -2;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.12;
      limiter.connect(ctx.destination);
      masterRef.current = limiter;
    }
    return masterRef.current;
  }, []);

  // ── history ──
  const remember = useCallback(() => {
    setHistory((prev) => [...prev.slice(-29), tracksRef.current]);
  }, []);
  const undo = useCallback(() => {
    setHistory((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      stopPlaybackRef.current();
      setTracks(last);
      return prev.slice(0, -1);
    });
  }, []);

  const updateClip = useCallback((clipId: string, next: TLClip) => {
    setTracks((prev) => prev.map((t) => ({ ...t, clips: t.clips.map((c) => (c.id === clipId ? next : c)) })));
  }, []);

  // ── before and after (the finished song against the plain mix) ──
  const stopAB = useCallback(() => {
    blindStopRef.current();
    const ab = abRef.current;
    if (!ab) return;
    abRef.current = null;
    window.clearInterval(ab.timer);
    for (const s of ab.sources) {
      s.onended = null;
      try { s.stop(); } catch { /* already stopped */ }
    }
    for (const g of Object.values(ab.gains) as (GainNode | undefined)[]) g?.disconnect();
    setAbPlaying(false);
  }, []);

  // ── playback ──
  const stopPlaybackRef = useRef<() => void>(() => {});
  const stopPlayback = useCallback(() => {
    blindStopRef.current();
    cancelAnimationFrame(rafRef.current);
    for (const s of sourcesRef.current) {
      try { s.stop(); } catch { /* already stopped */ }
    }
    sourcesRef.current = [];
    setIsPlaying(false);
  }, []);
  stopPlaybackRef.current = stopPlayback;

  const applyGains = useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    for (const track of tracksRef.current) {
      const g = gainsRef.current.get(track.id);
      if (g) g.gain.setTargetAtTime(isAudible(track, tracksRef.current) ? track.volume : 0, ctx.currentTime, 0.015);
    }
  }, []);
  useEffect(() => { applyGains(); }, [tracks, applyGains]);

  /**
   * Play from timeline position `from`, sent to the speakers at audio-clock time `at` (soon, if not given).
   * The click (if on) follows the grid from `clickFrom` (when recording, the count-in covers the bar before).
   */
  const startPlayback = useCallback(async (from: number, at?: number, clickFrom?: number) => {
    const ctx = getCtx();
    await ctx.resume();
    stopPlayback();
    stopAB();
    const t0 = at ?? ctx.currentTime + 0.06;
    const master = getMaster(ctx);
    for (const track of tracksRef.current) {
      let gain = gainsRef.current.get(track.id);
      if (!gain) {
        gain = ctx.createGain();
        gain.connect(master);
        gainsRef.current.set(track.id, gain);
      }
      gain.gain.value = isAudible(track, tracksRef.current) ? track.volume : 0;
      for (const clip of track.clips) {
        const plan = scheduleClip(clip, from);
        if (!plan) continue;
        const src = ctx.createBufferSource();
        src.buffer = clip.buffer;
        src.connect(gain);
        src.start(t0 + plan.delay, plan.offset, plan.duration);
        sourcesRef.current.push(src);
      }
    }
    playStartRef.current = { ctxTime: t0, head: from };
    clickFromRef.current = clickFrom ?? from;
    clickUntilRef.current = clickFromRef.current;
    setIsPlaying(true);
    const tick = () => {
      const now = ctx.currentTime;
      const head = playStartRef.current.head + Math.max(0, now - playStartRef.current.ctxTime);
      const end = Math.max(projectLength(tracksRef.current), beatLength);
      setPlayhead(head);
      const take = recordingRef.current;
      if (take) {
        if (now < take.startTime) {
          const k = take.countTimes.filter((t) => t <= now + 0.01).length;
          setCountBeat(k >= 1 ? k : null);
        } else if (phaseRef.current === 'counting') {
          setPhase('recording');
          setCountBeat(null);
        }
      }
      const box = scrollRef.current;
      if (box) {
        const x = HEADER_W + head * zoomRef.current;
        if (x > box.scrollLeft + box.clientWidth - 40) box.scrollLeft = x - HEADER_W - 40;
      }
      if (head >= end + 0.2) {
        if (recordingRef.current) { void stopTakeRef.current(); return; }
        stopPlayback();
        setPlayhead(Math.min(head, end));
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [beatLength, getCtx, getMaster, stopPlayback, stopAB]);

  // the click: scheduled a little ahead on the audio clock, so it never drifts from the beat
  useEffect(() => {
    if (!isPlaying || !clickOn || !gridKnown || !tempo) return undefined;
    const ctx = ctxRef.current;
    if (!ctx) return undefined;
    const scheduleAhead = () => {
      const { ctxTime, head } = playStartRef.current;
      const position = head + Math.max(0, ctx.currentTime - ctxTime);
      const until = position + 0.2;
      const from = Math.max(clickUntilRef.current, clickFromRef.current);
      if (until <= from) return;
      for (const b of gridBeats(tempo, from, until)) {
        const when = ctxTime + (b.time - head);
        if (when >= ctx.currentTime) sourcesRef.current.push(scheduleClick(ctx, getMaster(ctx), when, b.accent));
      }
      clickUntilRef.current = until;
    };
    scheduleAhead();
    const id = window.setInterval(scheduleAhead, 40);
    return () => window.clearInterval(id);
  }, [isPlaying, clickOn, gridKnown, tempo, getMaster]);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const togglePlay = useCallback(() => {
    if (isRecording) return;
    if (isPlaying) {
      stopPlayback();
      return;
    }
    const from = playheadRef.current >= length - 0.05 ? 0 : playheadRef.current;
    void startPlayback(from);
  }, [isPlaying, isRecording, length, startPlayback, stopPlayback]);

  const rewind = () => {
    stopPlayback();
    setPlayhead(0);
    if (scrollRef.current) scrollRef.current.scrollLeft = 0;
  };

  // ── recording ──
  const beginTake = async () => {
    const armed = tracksRef.current.find((t) => t.armed && t.kind === 'vocal');
    if (!armed) {
      setMessage('Choose a vocal track to record on. Press the red dot on a track.');
      return;
    }
    setMessage(null);
    if(packDesign)setPackMicError(null);
    setFinished(null);
    stopPlayback();
    setPhase('opening');
    const ctx = getCtx();
    let stream: MediaStream | null = null;
    let live: LiveTake | null = null;
    try {
      await ctx.resume();
      stream = await openMicrophone();
      live = await startTake(ctx, stream);
    } catch (error) {
      stream?.getTracks().forEach((t) => t.stop());
      if (mountedRef.current) {
        const text=micErrorMessage(error);
        setMessage(text);
        if(packDesign)setPackMicError(text);
        setPhase('idle');
      }
      return;
    }
    if (!mountedRef.current) {
      void live.stop();
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const startAt = playheadRef.current >= beatLength - 0.1 ? 0 : playheadRef.current;
    const lead = countInOn && tempo ? countIn(tempo) : null;
    const leadSeconds = lead?.seconds ?? 0;
    const startTime = ctx.currentTime + 0.2 + leadSeconds;
    // with room before the start point, the beat plays through the count-in too, so you hear where you come in
    const playFrom = Math.max(0, startAt - leadSeconds);
    const atTime = (position: number) => startTime - (startAt - position);
    let clicks: { time: number; accent: boolean }[] = [];
    if (lead && tempo) {
      if (gridKnown) {
        // on the song's own grid, so the clicks sit on the beat even when you start mid-bar
        clicks = gridBeats(tempo, startAt - leadSeconds, startAt).map((b) => ({ time: atTime(b.time), accent: b.accent }));
      } else if (playFrom === startAt) {
        // nothing plays before the take, so the clicks set the tempo
        clicks = lead.beats.map((b) => ({ time: startTime - leadSeconds + b.time, accent: b.accent }));
      }
      // a beat file already playing under the count-in is its own count-in; clicks off its grid would clash
    }
    const countTimes = clicks.length ? clicks.map((c) => c.time) : (lead?.beats ?? []).map((b) => startTime - leadSeconds + b.time);
    recordingRef.current = { live, stream, trackId: armed.id, startAt, startTime, countTimes, clicks };
    setCountBeat(null);
    setPhase(lead ? 'counting' : 'recording');
    await startPlayback(playFrom, atTime(playFrom), startAt);
    for (const c of clicks) sourcesRef.current.push(scheduleClick(ctx, getMaster(ctx), c.time, c.accent));
  };

  const stopTake = async () => {
    const take = recordingRef.current;
    if (!take) return;
    recordingRef.current = null;
    const ctx = getCtx();
    const stoppedAt = ctx.currentTime;
    const played = tracksRef.current;
    const playback = { ...playStartRef.current };
    stopPlayback();
    setPhase('saving');
    setCountBeat(null);
    setMicPeak(0);
    try {
      const captured = await take.live.stop();
      take.stream.getTracks().forEach((t) => t.stop());
      if (!mountedRef.current) return;
      if (stoppedAt < take.startTime + 0.25) {
        setMessage('Stopped before your part began. Press Record when you are ready.');
        return;
      }
      const sr = captured.sampleRate;

      // How long from the speakers to the mic? Measure it from the beat the mic heard, if it heard it clearly.
      const estimate = estimatedRoundTrip(ctx, take.stream) + MONITOR_LIMITER_DELAY;
      let measured: BleedLag | null = null;
      const fromTime = take.clicks[0]?.time ?? playback.ctxTime;
      const measureAt = Math.max(0, Math.round(fromTime * sr) - captured.firstFrame);
      const span = Math.min(captured.samples.length - measureAt, Math.round(8 * sr));
      if (span > sr) {
        const reference = renderWhatPlayed(
          played, playback,
          take.clicks.map((c) => ({ time: c.time, samples: scaled(clickWave(sr, c.accent), CLICK_LEVEL) })),
          captured.firstFrame + measureAt, span, sr,
        );
        measured = findBleedLag(captured.samples.subarray(measureAt, measureAt + span + Math.round(MAX_MEASURED_DELAY * sr)), reference, sr, MAX_MEASURED_DELAY);
      }
      const trusted = isTrustworthyLag(measured);
      const roundTrip = trusted ? measured!.seconds : estimate;
      console.info(
        `[Take] lined up ${trusted ? `by measuring the beat in the mic: ${(roundTrip * 1000).toFixed(1)} ms` : `by the browser's figures: ${(roundTrip * 1000).toFixed(1)} ms`}`
        + ` (${captured.clock} clock${measured ? `, beat heard at strength ${measured.strength.toFixed(1)}` : ''})`,
      );

      const startSample = takeStartSample({ sampleRate: sr, firstFrame: captured.firstFrame, startTime: take.startTime, roundTrip });
      const buffer = ctx.createBuffer(1, Math.max(1, captured.samples.length), sr);
      buffer.copyToChannel(captured.samples, 0);
      const clip = takeClip(buffer, startSample, take.startAt, newId('clip'), take.trackId);
      if (!clip) {
        setMessage('That take was too short to keep. Press Record and sing a little longer.');
        return;
      }
      let peak = 0;
      for (let i = Math.max(0, Math.round(clip.offset * sr)); i < captured.samples.length; i += 3) peak = Math.max(peak, Math.abs(captured.samples[i]));
      if (peak < 0.003) {
        setMessage('We could not hear anything. Check that the right microphone is selected, then try again.');
        return;
      }
      remember();
      setTracks((prev) => prev.map((t) => (t.id === take.trackId ? { ...t, clips: placeTake(t.clips, clip, () => newId('clip')) } : t)));
      setSelectedClipId(clip.id);
      const notes: string[] = [];
      if (peak > 0.97) notes.push('That take is very loud and may have distorted. Step back from the mic, or turn the mic volume down, and try again.');
      if (trusted && measured!.strength >= 15 && !bleedTipShownRef.current) {
        bleedTipShownRef.current = true;
        notes.push('Your mic picked up the beat, so we used it to line your vocal up exactly. Headphones keep the beat out of your vocal for a cleaner song.');
      }
      setMessage(notes.length ? notes.join(' ') : null);
    } catch {
      if (mountedRef.current) setMessage('That take could not be saved. Please try again.');
    } finally {
      if (mountedRef.current) setPhase('idle');
    }
  };
  const stopTakeRef = useRef(stopTake);
  stopTakeRef.current = stopTake;

  const toggleRecord = () => {
    if (phase === 'counting' || phase === 'recording') { void stopTake(); return; }
    if (phase !== 'idle') return;
    if (!tracksRef.current.some((t) => t.armed && t.kind === 'vocal')) {
      setMessage('Choose a vocal track to record on. Press the red dot on a track.');
      return;
    }
    if (!headphonesRef.current) { setAskHeadphones(true); return; }
    void beginTake();
  };

  const answerHeadphones = (answer: 'yes' | 'no') => {
    headphonesRef.current = answer;
    writeSetting(HEADPHONES_KEY, answer);
    setAskHeadphones(false);
    void beginTake(); // still inside the tap, so phones let the mic and sound start
  };

  const toggleRecordRef = useRef(toggleRecord);
  toggleRecordRef.current = toggleRecord;

  const toggleCountIn = () => setCountInOn((on) => { writeSetting(COUNT_IN_KEY, on ? '0' : '1'); return !on; });
  const toggleClick = () => setClickOn((on) => { writeSetting(CLICK_KEY, on ? '0' : '1'); return !on; });

  // the mic meter, while counting in and recording
  useEffect(() => {
    if (phase !== 'counting' && phase !== 'recording') return undefined;
    const id = window.setInterval(() => setMicPeak(recordingRef.current?.live.level() ?? 0), 80);
    return () => window.clearInterval(id);
  }, [phase]);

  // ── editing ──
  const splitAtPlayhead = useCallback(() => {
    const clip = tracksRef.current.flatMap((t) => t.clips).find((c) => c.id === selectedClipId);
    if (!clip) return;
    const parts = splitClip(clip, playheadRef.current, newId('clip'));
    if (!parts) {
      setMessage('Move the playhead (the white line) into the middle of the clip first, then press Split.');
      return;
    }
    stopPlayback();
    remember();
    setMessage(null);
    setTracks((prev) => prev.map((t) => (t.id === clip.trackId ? { ...t, clips: t.clips.flatMap((c) => (c.id === clip.id ? parts : [c])) } : t)));
    setSelectedClipId(parts[1].id);
  }, [remember, selectedClipId, stopPlayback]);

  const deleteSelected = useCallback(() => {
    if (!selectedClipId) return;
    stopPlayback();
    remember();
    setTracks((prev) => prev.map((t) => ({ ...t, clips: t.clips.filter((c) => c.id !== selectedClipId) })));
    setSelectedClipId(null);
  }, [remember, selectedClipId, stopPlayback]);

  const patchTrack = (id: string, patch: Partial<TLTrack>) => setTracks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const armTrack = (id: string) => setTracks((prev) => prev.map((t) => ({ ...t, armed: t.kind === 'vocal' && t.id === id })));

  const addVocalTrack = () => {
    remember();
    const n = tracksRef.current.filter((t) => t.kind === 'vocal').length + 1;
    const id = newId('vocal');
    setTracks((prev) => [...prev.map((t) => ({ ...t, armed: false })), { id, name: `Vocal ${n}`, kind: 'vocal', volume: 1, muted: false, solo: false, armed: true, clips: [] }]);
  };

  const removeTrack = (id: string) => {
    stopPlayback();
    remember();
    setTracks((prev) => {
      const rest = prev.filter((t) => t.id !== id);
      if (!rest.some((t) => t.armed && t.kind === 'vocal')) {
        const firstVocal = rest.find((t) => t.kind === 'vocal');
        return rest.map((t) => ({ ...t, armed: firstVocal ? t.id === firstVocal.id : false }));
      }
      return rest;
    });
  };

  // dragging clips
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const dt = (e.clientX - drag.startX) / zoomRef.current;
      if (drag.mode === 'move') updateClip(drag.clipId, moveClip(drag.orig, drag.orig.start + dt));
      else if (drag.mode === 'left') updateClip(drag.clipId, trimClipStart(drag.orig, drag.orig.start + dt));
      else updateClip(drag.clipId, trimClipEnd(drag.orig, clipEnd(drag.orig) + dt));
    };
    const onUp = () => setDrag(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [drag, updateClip]);

  const beginDrag = (e: React.PointerEvent, mode: 'move' | 'left' | 'right', clip: TLClip) => {
    e.stopPropagation();
    if (isRecording) return;
    stopPlayback();
    remember();
    setSelectedClipId(clip.id);
    setDrag({ mode, clipId: clip.id, startX: e.clientX, orig: clip });
  };

  const seekFromEvent = (e: React.MouseEvent<HTMLElement>) => {
    if (isRecording) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const t = Math.max(0, (e.clientX - rect.left) / zoom);
    const wasPlaying = isPlaying;
    stopPlayback();
    setPlayhead(t);
    if (wasPlaying) void startPlayback(t);
  };

  // keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (askHeadphones) { if (e.key === 'Escape') setAskHeadphones(false); return; }
      if(packDesign&&(isRecording||busy)){if(!busy&&e.key.toLowerCase()==='r'){e.preventDefault();toggleRecordRef.current();}return;}
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); toggleRecordRef.current(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); }
      else if (e.key.toLowerCase() === 's' && !e.metaKey && !e.ctrlKey) { splitAtPlayhead(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
      else if (e.key.toLowerCase() === 'b' && !e.metaKey && !e.ctrlKey && !e.altKey && resultRef.current) {
        chooseSideRef.current(abSideRef.current === 'after' ? 'before' : 'after');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [askHeadphones, deleteSelected, splitAtPlayhead, togglePlay, undo,packDesign,isRecording,busy]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelAnimationFrame(rafRef.current);
      const take = recordingRef.current;
      recordingRef.current = null;
      if (take) {
        void take.live.stop();
        take.stream.getTracks().forEach((t) => t.stop());
      }
      for (const s of sourcesRef.current) { try { s.stop(); } catch { /* ignore */ } }
      const ab = abRef.current;
      abRef.current = null;
      if (ab) window.clearInterval(ab.timer);
      finisherRef.current?.client.dispose();
      finisherRef.current = null;
      void ctxRef.current?.close();
    };
  }, []);

  // ── finish: mix the tracks, balance vocal against beat, make it loud ──
  const renderRole = async (role: 'beat' | 'vocal', sampleRate: number): Promise<AudioBuffer | null> => {
    const snapshot = tracksRef.current;
    const players = snapshot.filter((t) => t.kind === role && isAudible(t, snapshot) && t.clips.length > 0);
    if (players.length === 0) return null;
    const off = new OfflineAudioContext(2, Math.ceil((Math.max(projectLength(snapshot), beatLength) + 0.1) * sampleRate), sampleRate);
    for (const track of players) {
      const g = off.createGain();
      g.gain.value = track.volume;
      g.connect(off.destination);
      for (const clip of track.clips) {
        const src = off.createBufferSource();
        src.buffer = clip.buffer;
        src.connect(g);
        src.start(clip.start, clip.offset, clip.duration);
      }
    }
    return off.startRendering();
  };

  /**
   * Finish the song. The heavy part runs in the background; a finisher is kept for as long as the tracks stay the
   * same, so finishing softer, or undoing the tone, reuses the work already done.
   */
  const finish = async (kind: FinishKind, choices: { vocal: boolean; balance: boolean; tone: boolean } = keep, aimAt: FinishAim | null = aim) => {
    if (busy) return;
    stopPlayback();
    stopAB();
    if (!vocalHasAudio) {
      setMessage('Record a vocal first. Press the red Record button, then come back to finish.');
      return;
    }
    setMessage(null);
    setBusy(kind);
    setBusyStep('balance');
    await new Promise((r) => setTimeout(r, 30)); // let the screen show "Finishing" before rendering the tracks
    try {
      const snapshot = tracksRef.current;
      const sr = beat.buffer.sampleRate;
      let job = finisherRef.current;
      if (!job || job.tracks !== snapshot) {
        job?.client.dispose();
        finisherRef.current = null;
        const [beatBuf, vocalBuf] = await Promise.all([renderRole('beat', sr), renderRole('vocal', sr)]);
        if (!vocalBuf) throw new Error('No vocal is playing. Check that your vocal track is not muted.');
        const planes = (b: AudioBuffer) => [0, 1].map((c) => Float32Array.from(b.getChannelData(Math.min(c, b.numberOfChannels - 1))));
        job = { tracks: snapshot, client: createFinishClient({ sampleRate: sr, beat: beatBuf ? planes(beatBuf) : null, vocal: planes(vocalBuf), bpm: tempo ?? undefined }), before: null };
        finisherRef.current = job;
      }
      const previous = resultRef.current;
      const done = await job.client.finish({ kind, ...choices, aim: aimAt }, (step) => { if (mountedRef.current) setBusyStep(step); });
      if (!mountedRef.current) return;
      const ctx = getCtx();
      const toBuffer = (planes: Float32Array[]) => {
        const b = ctx.createBuffer(planes.length, planes[0].length, sr);
        planes.forEach((p, c) => b.copyToChannel(p, c));
        return b;
      };
      if (done.plain) job.before = toBuffer(done.plain);
      if (!job.before) throw new Error('Something went wrong while finishing your song. Please try again.');
      const after = toBuffer(done.channels);
      const { encodeToWav } = await import('../services/encoderService');
      const encoded = await encodeToWav(after);
      if (!encoded.success || !encoded.blob) throw new Error('Could not save the song.');
      setFinished((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { url: URL.createObjectURL(encoded.blob as Blob), name: `my-song-${kind === 'loud' ? 'loud' : 'soft'}.wav` };
      });
      setKeep(choices);
      setAim(aimAt);
      // aiming a finish that was not aimed: keep the one before for a blind test of the two
      const pairable = !!aimAt && !!previous && !previous.report.aim && previous.tracks === snapshot && previous.report.kind === kind
        && previous.report.vocal.chosen === choices.vocal && previous.report.balance.applied === (choices.balance && previous.report.balance.found)
        && previous.report.tone.applied === choices.tone;
      setUnaimed(pairable && previous ? { buffer: previous.after, lufs: previous.report.loudness.finalLufs } : null);
      setAbPos((p) => Math.min(p, after.duration));
      setResult({
        report: done.report,
        lines: explainFinish(done.report),
        before: job.before,
        after,
        levels: fairLevels(done.report.plainLufs, done.report.loudness.finalLufs),
        tracks: snapshot,
      });
      console.info(`[Finish] ${done.report.loudness.finalLufs.toFixed(2)} LUFS, true peak ${done.report.loudness.truePeakDb.toFixed(2)} dBTP (target ${done.report.targetLufs})`);
    } catch (error) {
      if (!mountedRef.current) return;
      finisherRef.current?.client.dispose();
      finisherRef.current = null;
      setMessage(error instanceof Error ? error.message : 'Something went wrong while finishing your song. Please try again.');
    } finally {
      if (mountedRef.current) {
        setBusy(null);
        setBusyStep(null);
      }
    }
  };

  /** Undo one of the optional changes (or put it back), and finish again with everything else the same. */
  const toggleKeep = (id: 'vocal' | 'balance' | 'tone') => {
    if (!result || busy) return;
    void finish(result.report.kind, { ...keep, [id]: !keep[id] });
  };

  /** Aim the finish at a record (or stop aiming), with everything else the same. */
  const aimAt = (next: FinishAim | null) => {
    if (!result || busy) return;
    void finish(result.report.kind, keep, next);
  };
  const aimAtRef = useRef(aimAt);
  aimAtRef.current = aimAt;

  const playAB = async (from: number) => {
    const r = resultRef.current;
    if (!r) return;
    stopPlayback();
    stopAB();
    const ctx = getCtx();
    await ctx.resume();
    const master = getMaster(ctx);
    const at = ctx.currentTime + 0.05;
    const start = Math.max(0, Math.min(from, r.after.duration - 0.05));
    const side = abSideRef.current;
    const rec = recordRef.current;
    const [lBefore, lAfter, lRecord] = matchedGains([r.report.plainLufs, r.report.loudness.finalLufs, rec ? rec.profile.lufs : NaN]);
    const levels: Record<AbSide, number> = { before: lBefore, after: lAfter, record: rec ? lRecord : 0 };
    const voice = (buffer: AudioBuffer, level: number, offset = start) => {
      const gain = ctx.createGain();
      gain.gain.value = level;
      gain.connect(master);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(gain);
      src.start(at, Math.min(offset, buffer.duration));
      return { src, gain };
    };
    const before = voice(r.before, side === 'before' ? levels.before : 0);
    const after = voice(r.after, side === 'after' ? levels.after : 0);
    // the record plays from the same moment, or from its top when it is shorter than that
    const theirs = rec ? voice(rec.buffer, side === 'record' ? levels.record : 0, start < rec.buffer.duration - 0.5 ? start : 0) : null;
    const timer = window.setInterval(() => {
      const ab = abRef.current;
      if (ab) setAbPos(Math.min(r.after.duration, ab.from + Math.max(0, ctx.currentTime - ab.ctxTime)));
    }, 100);
    abRef.current = {
      sources: [before.src, after.src, ...(theirs ? [theirs.src] : [])],
      gains: { before: before.gain, after: after.gain, ...(theirs ? { record: theirs.gain } : {}) },
      levels, ctxTime: at, from: start, timer,
    };
    after.src.onended = () => {
      if (abRef.current?.sources.includes(after.src)) {
        stopAB();
        setAbPos(0);
      }
    };
    setAbPos(start);
    setAbPlaying(true);
  };

  /** Switch between before and after; while playing, it crossfades in a few milliseconds without losing its place. */
  const chooseSide = (side: AbSide) => {
    setAbSide(side);
    abSideRef.current = side;
    const ab = abRef.current;
    const ctx = ctxRef.current;
    if (!ab || !ctx) return;
    for (const key of Object.keys(ab.gains) as AbSide[]) {
      ab.gains[key]?.gain.setTargetAtTime(key === side ? ab.levels[key] : 0, ctx.currentTime, 0.012);
    }
  };

  /** A record was chosen, changed or removed: the player restarts so it can play the new one. */
  const changeRecord = (next: LoadedRecord | null) => {
    const wasPlaying = !!abRef.current;
    stopAB();
    setRecord(next);
    recordRef.current = next;
    if (!next && abSideRef.current === 'record') { setAbSide('after'); abSideRef.current = 'after'; }
    if (wasPlaying) void playAB(abPos);
  };

  chooseSideRef.current = chooseSide;

  const seekAB = (to: number) => {
    setAbPos(to);
    if (abRef.current) void playAB(to);
  };

  // ── blind test: the versions to choose between ──
  const blindAudio = useMemo(() => ({ getCtx, getMaster, stopOthers: () => { stopPlayback(); stopAB(); } }), [getCtx, getMaster, stopPlayback, stopAB]);
  const blindPairs = useMemo((): BlindPair[] => {
    if (!result) return [];
    const pairs: BlindPair[] = [{
      id: 'before-after',
      title: 'Before or after',
      labels: ['Before', 'After'],
      versions: [{ buffer: result.before, lufs: result.report.plainLufs }, { buffer: result.after, lufs: result.report.loudness.finalLufs }],
    }];
    if (unaimed && result.report.aim) {
      pairs.push({
        id: 'aim',
        title: 'Aimed or not',
        labels: ['Not aimed', 'Aimed'],
        keepWords: ['Go back to not aimed', 'Keep it aimed'],
        versions: [unaimed, { buffer: result.after, lufs: result.report.loudness.finalLufs }],
        onKeep: (version) => { if (version === 0) aimAtRef.current(null); },
      });
    }
    return pairs;
  }, [result, unaimed]);

  // ── ruler ticks ──
  const ticks = useMemo(() => {
    const step = rulerStep(zoom);
    const out: number[] = [];
    for (let t = 0; t <= length + 4; t += step) out.push(t);
    return out;
  }, [zoom, length]);

  const vocalColor = (index: number) => TRACK_COLORS[index % TRACK_COLORS.length];
  let vocalIndex = -1;

  const pill = (on: boolean) =>
    `rounded-full border px-3 py-1.5 font-semibold transition-colors disabled:opacity-40 ${
      on ? 'border-orange-400/60 bg-orange-500/20 text-orange-100' : 'border-white/10 bg-white/5 text-slate-400 hover:bg-white/10 hover:text-white'
    }`;

  const iconBtn = (active: boolean, tone: 'amber' | 'sky' | 'rose') =>
    `flex h-8 min-w-8 items-center justify-center rounded-lg border px-1.5 text-[11px] font-bold transition-colors sm:h-7 sm:min-w-7 ${
      active
        ? tone === 'amber' ? 'border-amber-400/60 bg-amber-400/25 text-amber-100'
          : tone === 'sky' ? 'border-sky-400/60 bg-sky-400/25 text-sky-100'
            : 'border-rose-400/70 bg-rose-500/40 text-white'
        : 'border-white/10 bg-white/5 text-slate-400 hover:bg-white/10 hover:text-white'
    }`;

  const packLocked=isRecording||Boolean(busy);
  const activeClip=selectedClip;
  if(packDesign)return <PackMakeCapture
    name={beat.name} tempo={tempo} gridKnown={gridKnown} phase={phase} ask={askHeadphones} count={countBeat}
    countLength={recordingRef.current?.countTimes.length||4} recordingClipStart={recordingRef.current?.startAt??null}
    level={meterOf(micPeak)} hot={micPeak>.89} countIn={countInOn} click={clickOn} error={packMicError}
    message={message} length={length} playhead={playhead} playing={isPlaying} zoom={zoom}
    tracks={tracks} selected={selectedClip} canUndo={history.length>0} busy={busy} stage={busyStep?FINISH_STEP_WORDS[busyStep]:null}
    finished={finished} result={result?{before:result.before,after:result.after,changes:result.lines.map(line=>line.title+' · '+line.detail)}:null}
    stale={Boolean(result&&result.tracks!==tracks)} compare={abSide} comparePlaying={abPlaying} comparePosition={abPos}
    onRecord={toggleRecord} onAnswer={answerHeadphones} onDismissAsk={()=>setAskHeadphones(false)}
    onRetryMic={()=>void beginTake()} onBackMic={()=>{setPackMicError(null);setMessage(null);}}
    onPlay={togglePlay} onRewind={rewind} onSeek={value=>{if(packLocked)return;const from=Math.max(0,Math.min(length,value));stopPlayback();setPlayhead(from);if(isPlaying)void startPlayback(from);}}
    onCount={toggleCountIn} onClick={toggleClick} onZoom={setZoom} onSelect={setSelectedClipId}
    onAdd={addVocalTrack} onSplit={splitAtPlayhead} onDelete={deleteSelected} onUndo={undo}
    onArm={armTrack} onMute={id=>{const track=tracks.find(t=>t.id===id);if(track)patchTrack(id,{muted:!track.muted});}}
    onSolo={id=>{const track=tracks.find(t=>t.id===id);if(track)patchTrack(id,{solo:!track.solo});}}
    onVolume={(id,value)=>patchTrack(id,{volume:value})} onRemove={removeTrack}
    onClip={(kind,value)=>{if(!activeClip||packLocked)return;stopPlayback();remember();updateClip(activeClip.id,kind==='move'?moveClip(activeClip,value):kind==='start'?trimClipStart(activeClip,value):trimClipEnd(activeClip,value));}}
    onFinish={kind=>void finish(kind)} onCompare={chooseSide} onComparePlay={()=>{if(abPlaying)stopAB();else void playAB(abPos);}}
    onReset={onStartOver} referenceBuffer={record?.buffer??null}
    referenceTools={result?<RecordCompare record={record} onRecord={changeRecord} song={result.after} aimedAt={result.report.aim?.name??null}
      onAim={aimAt} busy={!!busy} getCtx={getCtx} packDesign/>:null}
    blindTools={<BlindTest pairs={blindPairs} audio={blindAudio} registerStop={registerBlindStop} busy={!!busy} packDesign/>}
  />;

  return (
    <div className="w-full">
      {/* transport */}
      <div className={`${appleCard} !p-3 sm:!p-4`}>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <button onClick={rewind} className={`${ctaGlass} !px-3 !py-2`} aria-label="Back to the start" title="Back to the start">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor"><rect x="5" y="5.5" width="2.4" height="13" rx="1" /><path d="M19 6.4v11.2a1 1 0 0 1-1.53.85l-8.9-5.6a1 1 0 0 1 0-1.7l8.9-5.6A1 1 0 0 1 19 6.4Z" /></svg>
          </button>
          <button onClick={togglePlay} disabled={isRecording} className={`${ctaGlass} !px-5 !py-2 min-w-[96px]`} data-testid="studio-play">
            {isPlaying && !isRecording ? 'Pause' : 'Play'}
          </button>
          <button
            onClick={toggleRecord}
            disabled={phase === 'opening' || phase === 'saving'}
            data-testid="studio-record"
            aria-pressed={phase === 'counting' || phase === 'recording'}
            title="Record (R)"
            className={`${ctaRecord} !w-auto !px-5 !py-2 !text-base ${phase === 'recording' ? 'animate-pulse' : ''}`}
          >
            <span aria-hidden="true" className={`h-2.5 w-2.5 ${phase === 'counting' || phase === 'recording' ? 'rounded-sm bg-white' : 'rounded-full bg-white/90'}`} />
            {phase === 'opening' ? 'Starting…' : phase === 'saving' ? 'Saving…' : phase === 'idle' ? 'Record' : 'Stop'}
          </button>
          <div className="ml-auto flex items-center gap-3">
            <span className="font-mono text-lg tabular-nums text-white" data-testid="studio-time">{fmt(playhead)}</span>
            <span className="hidden text-sm text-slate-500 sm:inline">of {fmt(length)}</span>
            <label className="hidden items-center gap-2 text-xs text-slate-500 sm:flex">
              Zoom
              <input type="range" min={8} max={200} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label="Zoom" className="h-1 w-24 accent-orange-500" />
            </label>
          </div>
        </div>

        {/* recording options */}
        {tempo && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              data-testid="studio-count-in-toggle"
              onClick={toggleCountIn}
              disabled={isRecording}
              aria-pressed={countInOn}
              title="Four clicks before you record, so you know when to come in"
              className={pill(countInOn)}
            >
              Count in
            </button>
            {gridKnown && (
              <button
                type="button"
                data-testid="studio-click-toggle"
                onClick={toggleClick}
                aria-pressed={clickOn}
                title="Hear a click on every beat while it plays"
                className={pill(clickOn)}
              >
                Click
              </button>
            )}
            <span className="text-slate-500">{gridKnown ? `${tempo} BPM` : `About ${Math.round(tempo)} BPM`}</span>
          </div>
        )}

        {phase === 'counting' && (
          <div data-testid="studio-count-in" className="mt-3 flex items-center justify-center gap-2 sm:gap-3" aria-live="polite">
            <span className="mr-1 text-sm text-slate-300">Get ready</span>
            {Array.from({ length: recordingRef.current?.countTimes.length || 4 }, (_, i) => i + 1).map((k) => (
              <span
                key={k}
                aria-hidden={countBeat !== k}
                className={`flex h-9 w-9 items-center justify-center rounded-full text-lg font-semibold transition-all duration-75 ${
                  countBeat === k ? 'scale-110 bg-orange-500 text-white shadow-[0_0_16px_rgba(249,115,22,0.6)]'
                    : countBeat !== null && k < countBeat ? 'bg-white/15 text-white' : 'bg-white/5 text-slate-500'
                }`}
              >
                {k}
              </span>
            ))}
          </div>
        )}

        {(phase === 'counting' || phase === 'recording') && (() => {
          const meter = meterOf(micPeak);
          const hot = micPeak > 0.89;
          return (
            <div className="mt-3 flex items-center gap-3" data-testid="studio-mic-level">
              <span className="w-8 shrink-0 text-xs text-slate-500">Mic</span>
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-white/10" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(meter * 100)}>
                <div className={`h-full rounded-full transition-[width] duration-75 ${hot ? 'bg-red-500' : meter > 0.8 ? 'bg-amber-400' : 'bg-emerald-400'}`} style={{ width: `${Math.max(2, meter * 100)}%` }} />
              </div>
              <span className={`w-24 shrink-0 text-right text-xs ${hot ? 'text-red-300' : 'text-slate-500'}`}>
                {hot ? 'Too loud' : phase === 'counting' && meter < 0.25 ? 'Sing to test' : ''}
              </span>
            </div>
          );
        })()}
      </div>

      {/* timeline */}
      <div className="mt-4 overflow-hidden rounded-3xl border border-white/10 bg-[#0a0c11] shadow-[0_20px_50px_-12px_rgba(0,0,0,0.6)]">
        <div ref={scrollRef} className="overflow-x-auto" data-testid="studio-scroll">
          <div className="relative" style={{ width: HEADER_W + laneWidth }}>
            {/* ruler */}
            <div className="flex" style={{ height: RULER_H }}>
              <div className="sticky left-0 z-30 shrink-0 border-b border-r border-white/10 bg-[#0a0c11]" style={{ width: HEADER_W }} />
              <div className="relative cursor-pointer border-b border-white/10 bg-white/[0.02]" style={{ width: laneWidth }} onClick={seekFromEvent} data-testid="studio-ruler">
                {ticks.map((t) => (
                  <div key={t} className="absolute top-0 h-full border-l border-white/10 pl-1 text-[10px] leading-[30px] text-slate-500" style={{ left: t * zoom }}>
                    {Math.floor(t / 60)}:{String(Math.floor(t % 60)).padStart(2, '0')}
                  </div>
                ))}
              </div>
            </div>

            {/* tracks */}
            {tracks.map((track) => {
              const color = track.kind === 'beat' ? BEAT_COLOR : vocalColor(++vocalIndex);
              const audible = isAudible(track, tracks);
              return (
                <div key={track.id} className="flex border-b border-white/5" style={{ height: LANE_H }}>
                  <div className="sticky left-0 z-30 flex shrink-0 flex-col justify-between border-r border-white/10 bg-[#0d1017] p-2" style={{ width: HEADER_W }}>
                    <div className="flex items-center gap-1.5">
                      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
                      {track.kind === 'vocal' ? (
                        <input value={track.name} onChange={(e) => patchTrack(track.id, { name: e.target.value })} aria-label="Track name" maxLength={20}
                          className="min-w-0 flex-1 rounded bg-transparent text-sm font-semibold text-white outline-none focus:bg-white/10" />
                      ) : (
                        <span className="truncate text-sm font-semibold text-white">{track.name}</span>
                      )}
                      {track.kind === 'vocal' && tracks.filter((t) => t.kind === 'vocal').length > 1 && (
                        <button onClick={() => removeTrack(track.id)} aria-label={`Remove ${track.name}`} className="text-slate-600 hover:text-red-300">×</button>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {track.kind === 'vocal' && (
                        <button onClick={() => armTrack(track.id)} className={iconBtn(track.armed, 'rose')} aria-pressed={track.armed} title="Record on this track" aria-label={`Record on ${track.name}`}>●</button>
                      )}
                      <button onClick={() => patchTrack(track.id, { muted: !track.muted })} className={iconBtn(track.muted, 'amber')} aria-pressed={track.muted} title="Mute" aria-label={`Mute ${track.name}`}>M</button>
                      <button onClick={() => patchTrack(track.id, { solo: !track.solo })} className={iconBtn(track.solo, 'sky')} aria-pressed={track.solo} title="Solo: hear only this track" aria-label={`Solo ${track.name}`}>S</button>
                    </div>
                    <input type="range" min={0} max={150} value={Math.round(track.volume * 100)} onChange={(e) => patchTrack(track.id, { volume: Number(e.target.value) / 100 })}
                      aria-label={`${track.name} volume`} className="h-1 w-full accent-orange-500" />
                  </div>

                  <div className={`relative ${audible ? '' : 'opacity-40'}`} style={{ width: laneWidth }} onClick={(e) => { setSelectedClipId(null); seekFromEvent(e); }}>
                    {track.clips.length === 0 && (
                      <div className="pointer-events-none absolute inset-0 flex items-center pl-4 text-sm text-slate-600">
                        {track.armed ? 'Press Record to add your vocal here' : 'Empty. Press the dot to record on this track'}
                      </div>
                    )}
                    {track.clips.map((clip) => {
                      const selected = clip.id === selectedClipId;
                      return (
                        <div
                          key={clip.id}
                          data-testid="studio-clip"
                          onPointerDown={(e) => beginDrag(e, 'move', clip)}
                          onClick={(e) => e.stopPropagation()}
                          className={`absolute overflow-hidden rounded-xl border ${selected ? 'border-white/80 shadow-[0_0_0_1px_rgba(255,255,255,0.4)]' : 'border-white/15'} touch-none select-none`}
                          style={{ left: clip.start * zoom, width: Math.max(2, clip.duration * zoom), top: 6, height: LANE_H - 12, background: `${color}26`, cursor: drag ? 'grabbing' : 'grab' }}
                        >
                          <ClipWave clip={clip} zoom={zoom} color={color} height={LANE_H - 14} />
                          <div onPointerDown={(e) => beginDrag(e, 'left', clip)} className="absolute inset-y-0 left-0 w-2.5 cursor-ew-resize bg-white/0 hover:bg-white/30" aria-label="Trim start" />
                          <div onPointerDown={(e) => beginDrag(e, 'right', clip)} className="absolute inset-y-0 right-0 w-2.5 cursor-ew-resize bg-white/0 hover:bg-white/30" aria-label="Trim end" />
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {/* playhead */}
            <div aria-hidden="true" data-testid="studio-playhead" className="pointer-events-none absolute top-0 bottom-0 z-20 w-px bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)]" style={{ left: HEADER_W + playhead * zoom }}>
              <div className="absolute -left-[5px] top-0 h-0 w-0 border-x-[5.5px] border-t-[8px] border-x-transparent border-t-white" />
            </div>
          </div>
        </div>
      </div>

      {/* edit tools */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button onClick={splitAtPlayhead} disabled={!selectedClip} className={`${ctaGlass} !px-4 !py-2 !text-sm`} title="Cut the selected clip at the white line (S)">Split</button>
        <button onClick={deleteSelected} disabled={!selectedClip} className={`${ctaGlass} !px-4 !py-2 !text-sm`} title="Delete the selected clip (Delete key)">Delete</button>
        <button onClick={undo} disabled={history.length === 0} className={`${ctaGlass} !px-4 !py-2 !text-sm`} title="Undo (Ctrl or Cmd + Z)">Undo</button>
        <button onClick={addVocalTrack} className={`${ctaGlass} !px-4 !py-2 !text-sm`}>+ Add a vocal track</button>
        <p className="ml-auto hidden text-xs text-slate-500 md:block">
          {selectedClip ? 'Drag the clip to move it. Drag its edges to trim.' : 'Tap a clip to edit it. Tap the ruler to move the white line.'}
        </p>
      </div>

      {message && (
        <p role="status" className="mt-4 rounded-2xl border border-white/10 bg-white/[0.05] px-4 py-3 text-sm text-slate-200">{message}</p>
      )}

      {/* finish */}
      <div className={`${appleCard} mt-5 text-center`}>
        <h2 className="text-xl font-semibold tracking-tight text-white">Happy with it?</h2>
        <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">We set your vocal against the beat, shape the tone, and make it loud. Then we show you what we did, and you can download it.</p>
        <button data-testid="studio-finish" onClick={() => { void finish('loud'); }} disabled={!!busy} className={`${ctaSuccess} mt-5 py-4`}>
          {busy === 'loud' ? 'Finishing your song…' : 'Finish my song'}
        </button>
        <button data-testid="studio-finish-soft" onClick={() => { void finish('streaming'); }} disabled={!!busy} className={`${ctaGlass} mt-3 w-full`}>
          {busy === 'streaming' ? 'Finishing your song…' : 'Finish it softer'}
        </button>
        {busy && busyStep && (
          <p data-testid="studio-finish-step" aria-live="polite" className="mt-3 text-sm text-slate-400">{FINISH_STEP_WORDS[busyStep]}</p>
        )}

        {result && (
          <section data-testid="studio-why" aria-labelledby="studio-why-title" className="mt-6 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-left sm:p-5">
            <h3 id="studio-why-title" className="text-base font-semibold tracking-tight text-white">What we did to your song</h3>
            {result.tracks !== tracks && (
              <p data-testid="studio-finish-stale" className="mt-1 text-xs text-amber-300">
                You changed your song since it was finished. Press Finish again to include your changes.
              </p>
            )}
            <ul className="mt-3 space-y-4">
              {result.lines.map((line) => (
                <li key={line.id} data-testid={`studio-why-${line.id}`} className="flex flex-wrap items-start gap-x-3 gap-y-2 sm:flex-nowrap">
                  <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${line.applied ? 'bg-emerald-400' : 'bg-slate-500'}`} />
                  <div className="min-w-0 flex-1 basis-[calc(100%-1.25rem)] sm:basis-0">
                    <p className="text-sm font-medium text-white">{line.title}</p>
                    <p className="mt-0.5 text-sm leading-relaxed text-slate-400">{line.detail}</p>
                    {line.chips.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {line.chips.map((chip) => (
                          <span key={chip} className="whitespace-nowrap rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-0.5 text-xs text-slate-200">{chip}</span>
                        ))}
                      </div>
                    )}
                  </div>
                  {line.undoable && line.id !== 'loudness' && (
                    <button
                      data-testid={`studio-why-undo-${line.id}`}
                      onClick={() => toggleKeep(line.id as 'vocal' | 'balance' | 'tone')}
                      disabled={!!busy}
                      className={`${ctaGlass} ml-5 shrink-0 !px-4 !py-2 !text-xs sm:ml-0 sm:!px-3 sm:!py-1.5`}
                    >
                      {line.applied ? 'Undo' : 'Put it back'}
                    </button>
                  )}
                </li>
              ))}
            </ul>

            <div className="mt-5 border-t border-white/10 pt-4">
              <p className="text-sm font-medium text-white">Hear the difference</p>
              <div className="mt-2 flex items-center gap-3">
                <button
                  data-testid="studio-ab-play"
                  onClick={() => { if (abPlaying) stopAB(); else void playAB(abPos >= result.after.duration - 0.1 ? 0 : abPos); }}
                  aria-label={abPlaying ? 'Stop' : 'Play before and after'}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-slate-900 transition hover:bg-slate-200"
                >
                  {abPlaying ? (
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5" /></svg>
                  ) : (
                    <svg viewBox="0 0 24 24" className="ml-0.5 h-4 w-4" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" /></svg>
                  )}
                </button>
                <div role="radiogroup" aria-label={record ? 'Before, after or the record' : 'Before or after'} className="flex rounded-full border border-white/10 bg-white/[0.04] p-1">
                  {(record ? (['before', 'after', 'record'] as const) : (['before', 'after'] as const)).map((side) => (
                    <button
                      key={side}
                      role="radio"
                      aria-checked={abSide === side}
                      data-testid={`studio-ab-${side}`}
                      onClick={() => chooseSide(side)}
                      className={`rounded-full px-3.5 py-2 text-sm font-medium transition sm:px-4 sm:py-1.5 ${abSide === side ? 'bg-white text-slate-900' : 'text-slate-300 hover:text-white'}`}
                    >
                      {side === 'before' ? 'Before' : side === 'after' ? 'After' : 'Record'}
                    </button>
                  ))}
                </div>
                <span className="ml-auto hidden shrink-0 font-mono text-xs tabular-nums text-slate-500 sm:inline">{fmt(abPos)}</span>
              </div>
              <input
                type="range"
                data-testid="studio-ab-seek"
                aria-label="Where to listen from"
                min={0}
                max={Math.max(0.1, result.after.duration)}
                step={0.1}
                value={Math.min(abPos, result.after.duration)}
                onChange={(e) => seekAB(Number(e.target.value))}
                className="mt-3 w-full accent-emerald-400"
              />
              <p aria-hidden="true" className="text-right font-mono text-xs tabular-nums text-slate-500 sm:hidden">{fmt(abPos)}</p>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                {record
                  ? 'All three play at the same loudness, so you hear the difference, not just louder. Switch while it plays (B).'
                  : 'Both play at the same loudness, so you hear what changed, not just louder. Switch while it plays (B).'}
              </p>
            </div>

            <RecordCompare
              record={record}
              onRecord={changeRecord}
              song={result.after}
              aimedAt={result.report.aim?.name ?? null}
              onAim={aimAt}
              busy={!!busy}
              getCtx={getCtx}
            />

            <BlindTest pairs={blindPairs} audio={blindAudio} registerStop={registerBlindStop} busy={!!busy} />
          </section>
        )}

        {finished && (
          <a data-testid="studio-download" href={finished.url} download={finished.name} className={`${ctaSuccess} mt-4 py-5 text-xl`}>
            Download your finished song
          </a>
        )}
        <button onClick={()=>{if(!packDesign||!vocalHasAudio||window.confirm('Changing the beat clears takes in this session. Continue?'))onStartOver();}} className={`${ctaQuiet} mt-5`}>Use a different beat</button>
      </div>

      {askHeadphones && (
        <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/65 p-4 backdrop-blur-sm sm:items-center" onClick={() => setAskHeadphones(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="studio-headphones-title"
            data-testid="studio-headphones"
            className={`${appleCard} w-full max-w-sm text-center`}
            onClick={(e) => e.stopPropagation()}
          >
            <HeadphonesIcon />
            <h2 id="studio-headphones-title" className="mt-3 text-xl font-semibold tracking-tight text-white">Headphones on?</h2>
            <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-slate-400">
              With headphones, the mic hears only you. Without them it hears the beat too, and your vocal can sound muddy.
            </p>
            <button data-testid="studio-headphones-yes" autoFocus onClick={() => answerHeadphones('yes')} className={`${ctaSuccess} mt-5 py-3`}>
              I have headphones on
            </button>
            <button data-testid="studio-headphones-no" onClick={() => answerHeadphones('no')} className={`${ctaGlass} mt-3 w-full`}>
              Record without them
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default Studio;
