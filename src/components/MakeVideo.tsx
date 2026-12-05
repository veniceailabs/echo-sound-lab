/**
 * Make a video: turn a finished song into a music video for Instagram, TikTok or YouTube.
 *
 * It runs on the person's own device and nothing is uploaded. It is deliberately light on the device:
 * 720p, 30 frames a second, one pass at the song's real length, small analyser, no heavy canvas filters.
 */

import React, { useEffect, useRef, useState } from 'react';
import PackVideo,{type PackVideoIssue} from './packEntry/PackVideo';

type Look = 'bars' | 'circle' | 'glow';
type Shape = 'vertical' | 'square' | 'wide';

const SHAPES: Record<Shape, { w: number; h: number; label: string; hint: string }> = {
  vertical: { w: 720, h: 1280, label: 'Tall', hint: 'TikTok, Reels, Shorts' },
  square: { w: 1080, h: 1080, label: 'Square', hint: 'Instagram posts' },
  wide: { w: 1280, h: 720, label: 'Wide', hint: 'YouTube' },
};

const LOOKS: Record<Look, { label: string; hint: string }> = {
  bars: { label: 'Bars', hint: 'Classic moving bars' },
  circle: { label: 'Circle', hint: 'A ring that pulses' },
  glow: { label: 'Glow', hint: 'Soft light that breathes' },
};

function pickMimeType(): { mime: string; ext: string } {
  const candidates: Array<[string, string]> = [
    ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'mp4'],
    ['video/webm;codecs=vp9,opus', 'webm'],
    ['video/webm;codecs=vp8,opus', 'webm'],
    ['video/webm', 'webm'],
  ];
  for (const [mime, ext] of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  }
  return { mime: '', ext: 'webm' };
}

function formatTime(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ── Scenes from words ───────────────────────────────────────────────────────────────────────────
// Each line of the description becomes a scene. Words pick the colors and the moving particles.
// This is a small local rule set (no AI model, nothing leaves the device), so it stays light.

type RGB = [number, number, number];
type Motif = 'embers' | 'stars' | 'rain' | 'bubbles' | 'dust';
interface SceneStyle { c1: RGB; c2: RGB; motif: Motif }
interface Scene { start: number; text: string; style: SceneStyle }

const COLOR_WORDS: Array<[RegExp, RGB, RGB]> = [
  [/red|crimson|blood|fire|flame/, [239, 68, 68], [127, 29, 29]],
  [/orange|sunset|amber/, [249, 115, 22], [124, 45, 18]],
  [/gold|yellow|sun/, [250, 204, 21], [133, 77, 14]],
  [/green|forest|nature|jungle/, [34, 197, 94], [20, 83, 45]],
  [/teal|ocean|sea|water|aqua/, [45, 212, 191], [19, 78, 74]],
  [/blue|ice|cold|night/, [59, 130, 246], [30, 58, 138]],
  [/purple|violet|galaxy|space/, [168, 85, 247], [76, 29, 149]],
  [/pink|rose|romantic|love/, [244, 114, 182], [131, 24, 67]],
  [/white|silver|clean|light/, [226, 232, 240], [71, 85, 105]],
  [/black|dark|noir|shadow/, [148, 163, 184], [15, 23, 42]],
];

const MOTIF_WORDS: Array<[RegExp, Motif]> = [
  [/fire|flame|ember|burn|hot|lava/, 'embers'],
  [/star|space|galaxy|night|sky|cosmic/, 'stars'],
  [/rain|storm|city|neon|street|cry|sad/, 'rain'],
  [/water|ocean|sea|bubble|dream|float/, 'bubbles'],
];

export function styleFromText(text: string, fallbackIndex: number): SceneStyle {
  const t = text.toLowerCase();
  let c1: RGB | null = null;
  let c2: RGB | null = null;
  for (const [re, a, b] of COLOR_WORDS) {
    if (re.test(t)) { c1 = a; c2 = b; break; }
  }
  if (!c1 || !c2) {
    const defaults: Array<[RGB, RGB]> = [[[249, 115, 22], [124, 45, 18]], [[99, 102, 241], [49, 46, 129]], [[244, 114, 182], [131, 24, 67]]];
    [c1, c2] = defaults[fallbackIndex % defaults.length];
  }
  let motif: Motif = 'dust';
  for (const [re, m] of MOTIF_WORDS) {
    if (re.test(t)) { motif = m; break; }
  }
  return { c1, c2, motif };
}

/** A line may start with a time (0:45) to say when the scene begins. Otherwise scenes share the song evenly. */
export function parseScenes(prompt: string, total: number): Scene[] {
  const lines = prompt.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) {
    return [{ start: 0, text: '', style: styleFromText('', 0) }];
  }
  const timed = lines.map((line) => {
    const m = line.match(/^(\d{1,2}):(\d{2})\s*[-–:]?\s*(.*)$/);
    return m ? { start: Number(m[1]) * 60 + Number(m[2]), text: m[3] } : { start: NaN, text: line };
  });
  const scenes: Scene[] = timed.map((t, i) => ({
    start: Number.isFinite(t.start) ? t.start : (i / timed.length) * total,
    text: t.text,
    style: styleFromText(t.text, i),
  }));
  scenes.sort((a, b) => a.start - b.start);
  scenes[0].start = 0;
  return scenes;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpRgb = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const rgba = (c: RGB, a: number) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`;

interface Particle { x: number; y: number; v: number; s: number }
function makeParticles(n: number): Particle[] {
  return Array.from({ length: n }, () => ({ x: Math.random(), y: Math.random(), v: 0.05 + Math.random() * 0.25, s: 0.5 + Math.random() }));
}

function drawParticles(ctx: CanvasRenderingContext2D, w: number, h: number, parts: Particle[], motif: Motif, c: RGB, bass: number, dt: number) {
  const base = Math.min(w, h);
  for (const p of parts) {
    const speed = p.v * (0.6 + bass * 2.2) * dt;
    if (motif === 'embers') { p.y -= speed; p.x += Math.sin(p.y * 9 + p.s * 6) * 0.0015; }
    else if (motif === 'rain') { p.y += speed * 3.2; p.x -= speed * 0.3; }
    else if (motif === 'bubbles') { p.y -= speed * 0.7; p.x += Math.sin(p.y * 6 + p.s * 5) * 0.002; }
    else if (motif === 'stars') { p.x -= speed * 0.15; }
    else { p.y -= speed * 0.25; p.x += speed * 0.1; }
    if (p.y < -0.05) p.y = 1.05;
    if (p.y > 1.05) p.y = -0.05;
    if (p.x < -0.05) p.x = 1.05;
    if (p.x > 1.05) p.x = -0.05;
    const px = p.x * w;
    const py = p.y * h;
    if (motif === 'rain') {
      ctx.strokeStyle = rgba(c, 0.35 + bass * 0.3);
      ctx.lineWidth = Math.max(1, base * 0.002);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px - base * 0.006, py - base * 0.03 * p.s);
      ctx.stroke();
    } else {
      const r = base * (motif === 'stars' ? 0.003 : 0.006) * p.s * (1 + bass * 1.6);
      ctx.fillStyle = rgba(c, motif === 'stars' ? 0.5 + 0.4 * Math.sin(p.s * 10 + px) : 0.5);
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawCover(ctx: CanvasRenderingContext2D, img: HTMLImageElement, w: number, h: number, zoom: number) {
  const scale = Math.max(w / img.width, h / img.height) * zoom;
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function draw(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  look: Look,
  freq: Uint8Array,
  elapsed: number,
  image: HTMLImageElement | null,
  title: string,
  artist: string,
  c1: RGB,
  c2: RGB,
  motif: Motif,
  particles: Particle[],
  dt: number,
) {
  const bins = freq.length;
  let bass = 0;
  for (let i = 0; i < 6; i++) bass += freq[i];
  bass = bass / (6 * 255);
  let highs = 0;
  for (let i = Math.floor(bins * 0.5); i < bins; i++) highs += freq[i];
  highs = highs / ((bins - Math.floor(bins * 0.5)) * 255);

  // background
  if (image) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    drawCover(ctx, image, w, h, 1.03 + 0.03 * Math.sin(elapsed / 9) + bass * 0.03);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(0, 0, w, h);
  } else {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#0b0d14');
    g.addColorStop(1, rgba(c2, 0.55 + bass * 0.35));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  if (look === 'bars') {
    const count = 48;
    const base = h * 0.8;
    const gap = w / count;
    const maxH = h * 0.3;
    for (let i = 0; i < count; i++) {
      const v = freq[Math.floor((i / count) * bins * 0.7)] / 255;
      const bh = Math.max(4, v * v * maxH + 4);
      ctx.fillStyle = rgba(c1, 0.55 + v * 0.45);
      ctx.fillRect(i * gap + gap * 0.18, base - bh, gap * 0.64, bh);
    }
  } else if (look === 'circle') {
    const cx = w / 2;
    const cy = h * 0.45;
    const r = Math.min(w, h) * 0.2 * (1 + bass * 0.25);
    const spokes = 96;
    ctx.lineWidth = Math.max(2, w * 0.004);
    ctx.lineCap = 'round';
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * Math.PI * 2 - Math.PI / 2;
      const v = freq[Math.floor((i / spokes) * bins * 0.7)] / 255;
      const len = 6 + v * v * Math.min(w, h) * 0.18;
      ctx.strokeStyle = rgba(c1, 0.5 + v * 0.5);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.lineTo(cx + Math.cos(a) * (r + len), cy + Math.sin(a) * (r + len));
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.96, 0, Math.PI * 2);
    ctx.fill();
  } else {
    const cx = w / 2;
    const cy = h * 0.45;
    const r1 = Math.min(w, h) * (0.28 + bass * 0.3);
    const g1 = ctx.createRadialGradient(cx, cy, 0, cx, cy, r1);
    g1.addColorStop(0, rgba(c1, 0.55 + bass * 0.4));
    g1.addColorStop(1, rgba(c1, 0));
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, w, h);
    const r2 = Math.min(w, h) * (0.18 + highs * 0.35);
    const g2 = ctx.createRadialGradient(cx + Math.sin(elapsed) * w * 0.12, cy + Math.cos(elapsed * 0.8) * h * 0.06, 0, cx, cy, r2);
    g2.addColorStop(0, rgba(c2, 0.5 + highs * 0.5));
    g2.addColorStop(1, rgba(c2, 0));
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, w, h);
  }

  drawParticles(ctx, w, h, particles, motif, c1, bass, dt);

  // title
  if (title || artist) {
    const fade = Math.min(1, elapsed / 1.5);
    ctx.globalAlpha = fade;
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.font = `700 ${Math.round(Math.min(w, h) * 0.06)}px -apple-system, system-ui, sans-serif`;
    if (title) ctx.fillText(title, w / 2, h * 0.9, w * 0.9);
    if (artist) {
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.font = `500 ${Math.round(Math.min(w, h) * 0.038)}px -apple-system, system-ui, sans-serif`;
      ctx.fillText(artist, w / 2, h * 0.9 + Math.min(w, h) * 0.06, w * 0.9);
    }
    ctx.globalAlpha = 1;
  }
}

export const MakeVideo: React.FC<{packDesign?:boolean;onPackLock?:(rendering:boolean)=>void}> = ({packDesign,onPackLock}) => {
  const [songFile, setSongFile] = useState<File | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [prompt, setPrompt] = useState('');
  const [look, setLook] = useState<Look>('bars');
  const [shape, setShape] = useState<Shape>('vertical');
  const [phase, setPhase] = useState<'setup' | 'making' | 'done'>('setup');
  const [progress, setProgress] = useState({ elapsed: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);
  const [packIssue,setPackIssue]=useState<PackVideoIssue|null>(null);
  const [result, setResult] = useState<{ url: string; ext: string } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cancelRef = useRef(false);
  const interrupted=useRef(false);
  const rendering=useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    cancelRef.current = true;
    cleanupRef.current?.();
  }, []);

  useEffect(()=>{onPackLock?.(phase==='making');},[onPackLock,phase]);
  useEffect(()=>()=>onPackLock?.(false),[onPackLock]);
  useEffect(()=>()=>{if(result?.url)URL.revokeObjectURL(result.url);},[result?.url]);
  useEffect(()=>()=>{if(imageUrl)URL.revokeObjectURL(imageUrl);},[imageUrl]);
  useEffect(()=>{
    if(!packDesign||phase!=='making')return;
    const lost=()=>{if(!document.hidden)return;interrupted.current=true;cancelRef.current=true;cleanupRef.current?.();};
    document.addEventListener('visibilitychange',lost);return()=>document.removeEventListener('visibilitychange',lost);
  },[packDesign,phase]);

  const handleImage = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    setImageUrl(URL.createObjectURL(file));
  };

  const makeVideo = async () => {
    if (!songFile||rendering.current) return;
    setError(null);setPackIssue(null);
    if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
      setPackIssue('unsupported');
      setError('This browser cannot make videos. Please use a recent version of Chrome, Edge, Safari or Firefox.');
      return;
    }
    cancelRef.current = false;interrupted.current=false;rendering.current=true;
    setProgress({elapsed:0,total:0});setPhase('making');
    setResult(null);

    let audioCtx: AudioContext | null = null;
    let encodedStream:MediaStream|null=null;
    let stopResources:(()=>void)|null=null;
    const ensureActive=()=>{if(cancelRef.current)throw new Error('render cancelled');};
    try {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new Ctor();
      const buffer = await audioCtx.decodeAudioData(await songFile.arrayBuffer());
      ensureActive();
      const { w, h } = SHAPES[shape];
      const canvas = canvasRef.current;
      if (!canvas) throw new Error('canvas missing');
      canvas.width = w;
      canvas.height = h;
      const ctx2d = canvas.getContext('2d', { alpha: false });
      if (!ctx2d) throw new Error('canvas unavailable');

      let image: HTMLImageElement | null = null;
      if (imageUrl) {
        image = await new Promise<HTMLImageElement | null>((resolve) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = imageUrl;
        });
      }

      ensureActive();
      const source = audioCtx.createBufferSource();
      source.buffer = buffer;
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512; // small and cheap
      const dest = audioCtx.createMediaStreamDestination();
      source.connect(analyser);
      analyser.connect(dest); // not connected to the speakers: it makes the video quietly

      const stream = canvas.captureStream(30);
      encodedStream=stream;
      dest.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
      const { mime, ext } = pickMimeType();
      const recorder = new MediaRecorder(stream, {
        ...(mime ? { mimeType: mime } : {}),
        videoBitsPerSecond: 2_500_000,
        audioBitsPerSecond: 192_000,
      });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      const finished = new Promise<void>((resolve,reject) => { recorder.onstop = () => resolve();recorder.onerror=()=>reject(Error('Video encoder stopped')); });
      void finished.catch(()=>{});

      const freq = new Uint8Array(analyser.frequencyBinCount);
      const total = buffer.duration;
      const scenes = parseScenes(prompt, total);
      const particles = makeParticles(70);
      let shownC1: RGB = scenes[0].style.c1;
      let shownC2: RGB = scenes[0].style.c2;
      let lastElapsed = 0;
      setProgress({ elapsed: 0, total });
      let raf = 0;
      let lastDraw = 0;
      let startedAt = 0;
      let stopped = false;

      const stopAll = () => {
        if (stopped) return;
        stopped = true;
        cancelAnimationFrame(raf);
        try { source.stop(); } catch { /* already stopped */ }
        if (recorder.state !== 'inactive') recorder.stop();
      };
      stopResources=stopAll;
      cleanupRef.current = () => { cancelRef.current = true; stopAll(); };

      const tick = (now: number) => {
        if (cancelRef.current) { stopAll(); return; }
        const elapsed = audioCtx!.currentTime - startedAt;
        if (now - lastDraw >= 33) { // about 30 frames a second
          lastDraw = now;
          analyser.getByteFrequencyData(freq);
          let current = scenes[0];
          for (const sc of scenes) if (elapsed >= sc.start) current = sc;
          // blend toward the current scene's colors over about a second, so scene changes feel smooth
          shownC1 = lerpRgb(shownC1, current.style.c1, 0.08);
          shownC2 = lerpRgb(shownC2, current.style.c2, 0.08);
          const dt = Math.min(0.1, Math.max(0, elapsed - lastElapsed));
          lastElapsed = elapsed;
          draw(ctx2d, w, h, look, freq, elapsed, image, title, artist, shownC1, shownC2, current.style.motif, particles, dt);
          setProgress({ elapsed, total });
        }
        if (elapsed >= total + 0.4) { stopAll(); return; }
        raf = requestAnimationFrame(tick);
      };

      await audioCtx.resume();
      ensureActive();
      recorder.start(1000);
      startedAt = audioCtx.currentTime;
      source.start();
      raf = requestAnimationFrame(tick);
      await finished;

      ensureActive();
      const type=recorder.mimeType||chunks[0]?.type||mime;
      const actualExt=type.includes('mp4')?'mp4':type.includes('webm')?'webm':ext;
      const blob = new Blob(chunks, { type: type || 'video/webm' });
      if(!blob.size)throw Error('No encoded video data');
      setResult({ url: URL.createObjectURL(blob), ext:actualExt });
      setPhase('done');
    } catch (e) {
      if(cancelRef.current){
        if(interrupted.current){setPackIssue('interrupted');setError('The browser put this tab in the background. Your settings are still here, but this export needs to restart.');}
      }else{
        const unreadable=e instanceof Error&&/decode/i.test(e.message);
        setPackIssue(unreadable?'unreadable':'render');
        setError(unreadable?'We could not open that song. Please choose a WAV, MP3 or M4A file.':'Something went wrong while making the video. Please try again.');
      }
      setPhase('setup');
    } finally {
      stopResources?.();
      cleanupRef.current = null;rendering.current=false;
      encodedStream?.getTracks().forEach(track=>track.stop());
      if(audioCtx&&audioCtx.state!=='closed')void audioCtx.close().catch(()=>{});
    }
  };

  const cancel = () => { cancelRef.current = true;cleanupRef.current?.(); };
  const reset=()=>{setPhase('setup');setResult(null);};
  const errorBack=()=>{setPackIssue(null);setError(null);};
  if(packDesign)return <PackVideo phase={phase} song={songFile} image={imageUrl} title={title} artist={artist} prompt={prompt}
    look={look} shape={shape} looks={LOOKS} shapes={SHAPES} progress={progress} result={result} issue={packIssue} error={error}
    canvasRef={canvasRef} onSong={file=>{errorBack();setSongFile(file);}} onImage={handleImage}
    onTitle={setTitle} onArtist={setArtist} onPrompt={setPrompt} onLook={setLook} onShape={setShape}
    onMake={()=>void makeVideo()} onCancel={cancel} onReset={reset} onErrorBack={errorBack}/>;

  const pct = progress.total > 0 ? Math.min(100, Math.round((progress.elapsed / progress.total) * 100)) : 0;
  const choiceClass = (active: boolean) =>
    `rounded-xl px-4 py-3 text-left border ${active ? 'border-orange-400 bg-orange-500/15 text-white' : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'}`;

  return (
    <div className="max-w-xl mx-auto w-full px-4 py-10">
      <div className="text-center mb-8">
        <h1 className="text-3xl sm:text-4xl font-bold text-white">Make a video</h1>
        <p className="mt-2 text-slate-400">Turn your song into a video for Instagram, TikTok or YouTube. It happens on your device, so nothing is uploaded.</p>
      </div>

      {phase === 'setup' && (
        <div className="space-y-6">
          <section className="rounded-3xl border border-white/10 bg-white/[0.03] p-5">
            <h2 className="text-lg font-semibold text-white">1. Choose your song</h2>
            <label className="mt-3 flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-orange-500 px-5 py-4 font-bold text-white hover:bg-orange-400">
              <span>{songFile ? songFile.name : 'Choose your song'}</span>
              <input data-testid="video-song-input" type="file" accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.aiff,.aif" className="hidden"
                onChange={(e) => { setSongFile(e.target.files?.[0] ?? null); e.target.value = ''; }} />
            </label>
          </section>

          <section className="rounded-3xl border border-white/10 bg-white/[0.03] p-5">
            <h2 className="text-lg font-semibold text-white">2. Add a picture, a title and a description <span className="text-sm font-normal text-slate-500">(optional)</span></h2>
            <label className="mt-3 flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-white/10 px-5 py-3 font-semibold text-white hover:bg-white/20">
              <span>{imageUrl ? 'Picture added. Tap to change it.' : 'Add a cover picture'}</span>
              <input type="file" accept="image/*" className="hidden" onChange={handleImage} />
            </label>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Song title" maxLength={60}
              className="mt-3 w-full rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-white placeholder:text-slate-500" />
            <input value={artist} onChange={(e) => setArtist(e.target.value)} placeholder="Your name" maxLength={60}
              className="mt-3 w-full rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-white placeholder:text-slate-500" />
            <label className="mt-5 block text-sm font-semibold text-white" htmlFor="video-prompt">Describe the video <span className="font-normal text-slate-500">(optional)</span></label>
            <textarea id="video-prompt" data-testid="video-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} maxLength={600}
              placeholder={'dark red neon city\n0:45 gold embers rising\n1:30 deep blue ocean'}
              className="mt-2 w-full rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-white placeholder:text-slate-600" />
            <p className="mt-2 text-xs text-slate-500">
              Write what you want to see. Colors and words like fire, stars, rain or ocean change the look. Use a new line for each scene.
              Start a line with a time, like 0:45, to change scenes at that moment.
            </p>
          </section>

          <section className="rounded-3xl border border-white/10 bg-white/[0.03] p-5">
            <h2 className="text-lg font-semibold text-white">3. Pick a look</h2>
            <div className="mt-3 grid grid-cols-3 gap-3">
              {(Object.keys(LOOKS) as Look[]).map((k) => (
                <button key={k} onClick={() => setLook(k)} className={choiceClass(look === k)}>
                  <div className="font-semibold">{LOOKS[k].label}</div>
                  <div className="text-xs text-slate-400">{LOOKS[k].hint}</div>
                </button>
              ))}
            </div>
            <h2 className="mt-5 text-lg font-semibold text-white">4. Pick a shape</h2>
            <div className="mt-3 grid grid-cols-3 gap-3">
              {(Object.keys(SHAPES) as Shape[]).map((k) => (
                <button key={k} onClick={() => setShape(k)} className={choiceClass(shape === k)}>
                  <div className="font-semibold">{SHAPES[k].label}</div>
                  <div className="text-xs text-slate-400">{SHAPES[k].hint}</div>
                </button>
              ))}
            </div>
          </section>

          {error && <p role="alert" className="rounded-xl bg-red-500/15 px-4 py-3 text-sm text-red-200">{error}</p>}
          <button data-testid="video-make" onClick={() => { void makeVideo(); }} disabled={!songFile}
            className="w-full rounded-2xl bg-emerald-500 px-6 py-5 text-xl font-bold text-white hover:bg-emerald-400 disabled:opacity-40">
            Make my video
          </button>
          <p className="text-center text-xs text-slate-500">It takes as long as your song. Keep this tab open while it works.</p>
        </div>
      )}

      {/* The canvas stays mounted so it can be drawn on; it is only visible while making the video. */}
      <div className={phase === 'making' ? 'block' : 'hidden'}>
        <canvas ref={canvasRef} className="mx-auto max-h-[60vh] w-auto max-w-full rounded-2xl border border-white/10 bg-black" />
        <div className="mt-4 h-2 overflow-hidden rounded-full bg-white/10">
          <div className="h-full bg-orange-500 transition-[width] duration-300" style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-2 text-center text-sm text-slate-400">Making your video… {formatTime(progress.elapsed)} of {formatTime(progress.total)}. Keep this tab open.</p>
        <button onClick={cancel} className="mx-auto mt-4 block text-sm text-slate-400 underline hover:text-white">Cancel</button>
      </div>

      {phase === 'done' && result && (
        <div className="text-center">
          <video src={result.url} controls playsInline className="mx-auto max-h-[60vh] max-w-full rounded-2xl border border-white/10 bg-black" />
          <a data-testid="video-download" href={result.url} download={`${(title || 'my-video').replace(/[^\w\- ]+/g, '').trim() || 'my-video'}.${result.ext}`}
            className="mt-6 block rounded-2xl bg-emerald-500 px-6 py-5 text-xl font-bold text-white hover:bg-emerald-400">
            Download your video
          </a>
          <button onClick={() => { setPhase('setup'); setResult(null); }} className="mt-4 text-sm text-slate-400 underline hover:text-white">Make another</button>
        </div>
      )}
    </div>
  );
};

export default MakeVideo;
