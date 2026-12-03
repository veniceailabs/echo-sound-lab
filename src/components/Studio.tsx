/**
 * Studio: a small multitrack timeline, in the spirit of GarageBand.
 *
 * You see your beat and your vocals as waveforms on tracks. Press Record to add a vocal on the armed track
 * while the beat plays. Drag a clip to move it, drag its edges to trim it, split it at the playhead, delete it,
 * mute or solo a track, change its volume, and undo. When it sounds right, press Finish: the song is balanced,
 * made loud, and ready to download.
 *
 * All the editing rules live in services/timelineProject.ts (pure and tested). This file is the screen and the audio.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRecorder } from '../hooks/useRecorder';
import { computeAutoBalance } from '../services/stemAutoBalance';
import { applyTruePeakLimiter, masterToTargetLoudness } from '../services/postProcessing';
import {
  clipEnd, computePeaks, isAudible, moveClip, projectLength, rulerStep, scheduleClip, splitClip,
  trimClipEnd, trimClipStart, type TLClip, type TLTrack,
} from '../services/timelineProject';
import { appleCard, ctaGlass, ctaQuiet, ctaRecord, ctaSuccess } from '../utils/secondLightStyles';

interface StudioProps {
  beat: { name: string; buffer: AudioBuffer };
  onStartOver: () => void;
}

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

export const Studio: React.FC<StudioProps> = ({ beat, onStartOver }) => {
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
  const [busy, setBusy] = useState<null | 'loud' | 'streaming'>(null);
  const [finished, setFinished] = useState<{ url: string; name: string } | null>(null);
  const [drag, setDrag] = useState<null | { mode: 'move' | 'left' | 'right'; clipId: string; startX: number; orig: TLClip }>(null);

  const recorder = useRecorder();
  const isRecording = recorder.recordingState === 'recording';
  const level = Math.max(0, Math.min(1, recorder.inputLevel ?? 0));

  const ctxRef = useRef<AudioContext | null>(null);
  const sourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const gainsRef = useRef<Map<string, GainNode>>(new Map());
  const rafRef = useRef(0);
  const playStartRef = useRef({ ctxTime: 0, head: 0 });
  const recordingRef = useRef<{ trackId: string; startAt: number; latency: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tracksRef = useRef(tracks);
  const playheadRef = useRef(0);
  tracksRef.current = tracks;
  playheadRef.current = playhead;

  const length = useMemo(() => Math.max(projectLength(tracks), beatLength), [tracks, beatLength]);
  const laneWidth = Math.ceil((length + 4) * zoom);
  const selectedClip = useMemo(() => tracks.flatMap((t) => t.clips).find((c) => c.id === selectedClipId) ?? null, [tracks, selectedClipId]);
  const vocalHasAudio = tracks.some((t) => t.kind === 'vocal' && t.clips.length > 0);

  const getCtx = useCallback((): AudioContext => {
    if (!ctxRef.current || ctxRef.current.state === 'closed') {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctxRef.current = new Ctor();
    }
    return ctxRef.current;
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

  // ── playback ──
  const stopPlaybackRef = useRef<() => void>(() => {});
  const stopPlayback = useCallback(() => {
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

  const startPlayback = useCallback(async (from: number) => {
    const ctx = getCtx();
    await ctx.resume();
    stopPlayback();
    const t0 = ctx.currentTime + 0.06;
    for (const track of tracksRef.current) {
      let gain = gainsRef.current.get(track.id);
      if (!gain) {
        gain = ctx.createGain();
        gain.connect(ctx.destination);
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
    setIsPlaying(true);
    const tick = () => {
      const head = playStartRef.current.head + Math.max(0, ctx.currentTime - playStartRef.current.ctxTime);
      const end = Math.max(projectLength(tracksRef.current), beatLength);
      setPlayhead(head);
      const box = scrollRef.current;
      if (box) {
        const x = HEADER_W + head * zoomRef.current;
        if (x > box.scrollLeft + box.clientWidth - 40) box.scrollLeft = x - HEADER_W - 40;
      }
      if (head >= end + 0.2) {
        if (recordingRef.current) recorder.stopRecording();
        stopPlayback();
        setPlayhead(Math.min(head, end));
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [beatLength, getCtx, recorder, stopPlayback]);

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
  const toggleRecord = async () => {
    if (isRecording) {
      recorder.stopRecording();
      stopPlayback();
      return;
    }
    const armed = tracksRef.current.find((t) => t.armed && t.kind === 'vocal');
    if (!armed) {
      setMessage('Choose a vocal track to record on. Press the red dot on a track.');
      return;
    }
    setMessage(null);
    setFinished(null);
    const ctx = getCtx();
    await ctx.resume();
    await recorder.startRecording({ channelCount: 1 });
    recordingRef.current = {
      trackId: armed.id,
      startAt: playheadRef.current >= beatLength - 0.1 ? 0 : playheadRef.current,
      // the beat reaches the ears a moment after we ask for it and the mic hears it a moment later still
      latency: (ctx.outputLatency || 0) + (ctx.baseLatency || 0) + 0.012,
    };
    await startPlayback(recordingRef.current.startAt);
  };

  useEffect(() => {
    if (recorder.recordingState !== 'stopped' || !recorder.audioBlob) return;
    const blob = recorder.audioBlob;
    const info = recordingRef.current;
    recordingRef.current = null;
    recorder.resetRecording();
    if (!info) return;
    void (async () => {
      try {
        const ctx = getCtx();
        const raw = await ctx.decodeAudioData(await blob.arrayBuffer());
        const trim = Math.min(Math.round(info.latency * raw.sampleRate), Math.max(0, raw.length - 1));
        const aligned = ctx.createBuffer(raw.numberOfChannels, raw.length - trim, raw.sampleRate);
        for (let ch = 0; ch < raw.numberOfChannels; ch++) aligned.getChannelData(ch).set(raw.getChannelData(ch).subarray(trim));
        let peak = 0;
        for (let i = 0; i < aligned.length; i += 7) peak = Math.max(peak, Math.abs(aligned.getChannelData(0)[i]));
        if (peak < 0.003) {
          setMessage('We could not hear anything. Check that the right microphone is selected, then try again.');
          return;
        }
        const clip: TLClip = { id: newId('clip'), trackId: info.trackId, buffer: aligned, start: info.startAt, offset: 0, duration: aligned.duration };
        remember();
        setTracks((prev) => prev.map((t) => (t.id === info.trackId ? { ...t, clips: [...t.clips, clip] } : t)));
        setSelectedClipId(clip.id);
        setMessage(peak > 0.97 ? 'That take is very loud and may have distorted. Step back from the mic, or turn the mic volume down, and try again.' : null);
      } catch {
        setMessage('That recording could not be read. Please try again.');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recorder.recordingState, recorder.audioBlob]);

  useEffect(() => { if (recorder.error) setMessage(recorder.error.message); }, [recorder.error]);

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
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); }
      else if (e.key.toLowerCase() === 's' && !e.metaKey && !e.ctrlKey) { splitAtPlayhead(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteSelected, splitAtPlayhead, togglePlay, undo]);

  useEffect(() => () => {
    cancelAnimationFrame(rafRef.current);
    for (const s of sourcesRef.current) { try { s.stop(); } catch { /* ignore */ } }
    void ctxRef.current?.close();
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

  const finish = async (kind: 'loud' | 'streaming') => {
    if (busy) return;
    stopPlayback();
    if (!vocalHasAudio) {
      setMessage('Record a vocal first. Press the red Record button, then come back to finish.');
      return;
    }
    setMessage(null);
    setBusy(kind);
    await new Promise((r) => setTimeout(r, 60)); // let the screen show "Finishing" before the heavy work
    try {
      const sr = beat.buffer.sampleRate;
      const [beatBuf, vocalBuf] = await Promise.all([renderRole('beat', sr), renderRole('vocal', sr)]);
      if (!vocalBuf) throw new Error('No vocal is playing. Check that your vocal track is not muted.');
      const frames = Math.max(beatBuf?.length ?? 0, vocalBuf.length);
      const planes = (b: AudioBuffer | null) => [0, 1].map((c) => (b ? b.getChannelData(Math.min(c, b.numberOfChannels - 1)) : new Float32Array(frames)));
      const balance = computeAutoBalance([
        { id: 'beat', name: 'Beat', channels: planes(beatBuf), sampleRate: sr },
        { id: 'vocal', name: 'Lead Vocal', channels: planes(vocalBuf), sampleRate: sr },
      ]);
      const gb = balance.gains.beat ?? 1;
      const gv = balance.gains.vocal ?? 1;
      const out = new OfflineAudioContext(2, frames, sr).createBuffer(2, frames, sr);
      const bp = planes(beatBuf);
      const vp = planes(vocalBuf);
      for (let c = 0; c < 2; c++) {
        const o = out.getChannelData(c);
        for (let i = 0; i < frames; i++) o[i] = (bp[c][i] ?? 0) * gb + (vp[c][i] ?? 0) * gv;
      }
      const channels = [out.getChannelData(0), out.getChannelData(1)];
      masterToTargetLoudness(channels, sr, kind === 'loud' ? -9.5 : -14, -1, { tone: true });
      applyTruePeakLimiter(out, { enabled: true, ceiling: -1, oversampleFactor: 4 });
      const { encodeToWav } = await import('../services/encoderService');
      const encoded = await encodeToWav(out);
      if (!encoded.success || !encoded.blob) throw new Error('Could not save the song.');
      setFinished((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { url: URL.createObjectURL(encoded.blob as Blob), name: `my-song-${kind === 'loud' ? 'loud' : 'soft'}.wav` };
      });
      setMessage(`${balance.note} Your song is finished: ${kind === 'loud' ? 'loud, clean and ready to release.' : 'a little softer, a good fit for streaming.'}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Something went wrong while finishing your song. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  // ── ruler ticks ──
  const ticks = useMemo(() => {
    const step = rulerStep(zoom);
    const out: number[] = [];
    for (let t = 0; t <= length + 4; t += step) out.push(t);
    return out;
  }, [zoom, length]);

  const vocalColor = (index: number) => TRACK_COLORS[index % TRACK_COLORS.length];
  let vocalIndex = -1;

  const iconBtn = (active: boolean, tone: 'amber' | 'sky' | 'rose') =>
    `flex h-7 min-w-7 items-center justify-center rounded-lg border px-1.5 text-[11px] font-bold transition-colors ${
      active
        ? tone === 'amber' ? 'border-amber-400/60 bg-amber-400/25 text-amber-100'
          : tone === 'sky' ? 'border-sky-400/60 bg-sky-400/25 text-sky-100'
            : 'border-rose-400/70 bg-rose-500/40 text-white'
        : 'border-white/10 bg-white/5 text-slate-400 hover:bg-white/10 hover:text-white'
    }`;

  return (
    <div className="w-full">
      {/* transport */}
      <div className={`${appleCard} !p-3 sm:!p-4`}>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <button onClick={rewind} className={`${ctaGlass} !px-3 !py-2`} aria-label="Back to the start" title="Back to the start">⏮</button>
          <button onClick={togglePlay} disabled={isRecording} className={`${ctaGlass} !px-5 !py-2 min-w-[96px]`} data-testid="studio-play">
            {isPlaying && !isRecording ? 'Pause' : 'Play'}
          </button>
          <button
            onClick={() => { void toggleRecord(); }}
            data-testid="studio-record"
            className={`${ctaRecord} !w-auto !px-5 !py-2 !text-base ${isRecording ? 'animate-pulse' : ''}`}
          >
            <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${isRecording ? 'bg-white' : 'bg-white/90'}`} />
            {isRecording ? 'Stop' : 'Record'}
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
        {isRecording && (
          <div className="mt-3" role="img" aria-label="Microphone level">
            <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
              <div className={`h-full rounded-full transition-[width] duration-100 ${level > 0.85 ? 'bg-red-500' : level > 0.6 ? 'bg-amber-400' : 'bg-emerald-400'}`} style={{ width: `${Math.max(3, level * 100)}%` }} />
            </div>
          </div>
        )}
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
        <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">We set your vocal against the beat, balance the sound, and make it loud. Then you can download it.</p>
        <button data-testid="studio-finish" onClick={() => { void finish('loud'); }} disabled={!!busy} className={`${ctaSuccess} mt-5 py-4`}>
          {busy === 'loud' ? 'Finishing your song…' : 'Finish my song'}
        </button>
        <button onClick={() => { void finish('streaming'); }} disabled={!!busy} className={`${ctaGlass} mt-3 w-full`}>
          {busy === 'streaming' ? 'Finishing your song…' : 'Finish it softer'}
        </button>
        {finished && (
          <a data-testid="studio-download" href={finished.url} download={finished.name} className={`${ctaSuccess} mt-4 py-5 text-xl`}>
            Download your finished song
          </a>
        )}
        <button onClick={onStartOver} className={`${ctaQuiet} mt-5`}>Use a different beat</button>
      </div>
    </div>
  );
};

export default Studio;
