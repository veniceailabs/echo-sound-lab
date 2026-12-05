/**
 * Make a Song: pick a beat (or bring your own), then record, see, edit and finish your song in the Studio timeline.
 * Plain words on purpose. If a label needs explaining, the label is wrong.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Studio } from './Studio';
import { appleCard, appleTitle, ctaGlass, ctaQuiet } from '../utils/secondLightStyles';
import { STARTER_BEATS, type StarterBeatId, type StarterBeatInfo } from '../services/starterBeatCatalog';
import { getStarterBeatBuffer } from '../services/starterBeatRenderer';
import { PackMakePicker, type MakeSessionGuard } from './packEntry/PackMake';

interface ChosenBeat { name: string; buffer: AudioBuffer; starter?: StarterBeatInfo }

/** How much of the hook a preview plays, and how it fades in and out (seconds). */
const PREVIEW_SECONDS = 16;
const PREVIEW_FADE_IN = 0.04;
const PREVIEW_FADE_OUT = 1.5;

const PlayIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 translate-x-[1px]" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" /></svg>
);
const StopIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
);
const Spinner = () => (
  <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-white/25 border-t-white" />
);

/** Each starter beat has its own colour, so a beat is easy to find again and to tell apart at a glance. */
const BEAT_LOOK: Record<StarterBeatId, { tile: string; card: string; bar: string }> = {
  'night-drive': { tile: 'border-indigo-300/35 bg-indigo-500/35 text-indigo-50', card: 'border-indigo-300/40 bg-indigo-400/[0.07]', bar: 'bg-indigo-200' },
  'golden-hour': { tile: 'border-amber-200/35 bg-amber-400/30 text-amber-50', card: 'border-amber-300/40 bg-amber-400/[0.07]', bar: 'bg-amber-200' },
  'sunny-side': { tile: 'border-lime-200/35 bg-lime-400/25 text-lime-50', card: 'border-lime-200/40 bg-lime-300/[0.06]', bar: 'bg-lime-200' },
  'dance-floor': { tile: 'border-fuchsia-300/35 bg-fuchsia-500/35 text-fuchsia-50', card: 'border-fuchsia-300/40 bg-fuchsia-400/[0.07]', bar: 'bg-fuchsia-200' },
};

/** Resting heights of the four little bars on a beat's tile (out of 1). */
const BAR_REST = [0.45, 0.8, 0.6, 0.95];

/**
 * Four bars along the bottom of a beat's tile. While the beat plays they bounce at its own tempo (each bar a
 * sixteenth later than the last), so you can see how fast it goes. Still when the device asks for less motion.
 */
const BeatBars: React.FC<{ bpm: number; on: boolean; className: string }> = ({ bpm, on, className }) => {
  const beat = 60 / bpm;
  return (
    <span aria-hidden="true" data-on={on} className="esl-beat-bars pointer-events-none absolute inset-x-0 bottom-2 flex h-3.5 items-end justify-center gap-[3px]">
      {BAR_REST.map((rest, i) => (
        <span
          key={i}
          className={`esl-beat-bar w-[3px] rounded-full ${className} ${on ? 'opacity-95' : 'opacity-50'}`}
          style={{ height: `${Math.round(rest * 100)}%`, ['--esl-beat' as string]: `${beat}s`, animationDelay: `${(i * beat) / 4}s` }}
        />
      ))}
    </span>
  );
};

type CreatorModeProps={packDesign?:boolean;onPackSession?:(state:MakeSessionGuard)=>void};
export const CreatorMode: React.FC<CreatorModeProps> = ({packDesign,onPackSession}) => {
  const [beat, setBeat] = useState<ChosenBeat | null>(null);
  const [beatError, setBeatError] = useState<string | null>(null);
  const [makingId, setMakingId] = useState<StarterBeatId | null>(null);
  const [playingId, setPlayingId] = useState<StarterBeatId | null>(null);
  const [importing,setImporting]=useState(false);
  const [badFile,setBadFile]=useState<string|null>(null);
  const [building,setBuilding]=useState(false);
  const openRef=useRef(true);
  useEffect(()=>{openRef.current=true;return()=>{openRef.current=false;};},[]);
  const ctxRef = useRef<AudioContext | null>(null);
  const previewRef = useRef<{ source: AudioBufferSourceNode; gain: GainNode } | null>(null);

  const ensureContext = useCallback((): AudioContext => {
    if (!ctxRef.current || ctxRef.current.state === 'closed') {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctxRef.current = new Ctor();
    }
    // Phones start audio suspended until a tap; every caller runs inside one.
    if (ctxRef.current.state === 'suspended') void ctxRef.current.resume();
    return ctxRef.current;
  }, []);

  const stopPreview = useCallback(() => {
    const preview = previewRef.current;
    previewRef.current = null;
    setPlayingId(null);
    if (!preview) return;
    try {
      const now = preview.gain.context.currentTime;
      preview.gain.gain.cancelScheduledValues(now);
      preview.gain.gain.setTargetAtTime(0, now, 0.03);
      preview.source.stop(now + 0.15);
    } catch {
      // already stopped
    }
  }, []);

  useEffect(() => () => {
    stopPreview();
    void ctxRef.current?.close();
  }, [stopPreview]);

  const handleBeatFile = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    stopPreview();
    setBeatError(null);
    setBadFile(null);
    setImporting(true);
    try {
      const buffer = await ensureContext().decodeAudioData(await file.arrayBuffer());
      if(openRef.current)setBeat({ name: file.name.replace(/\.[^.]+$/, ''), buffer });
    } catch {
      if(openRef.current){
        setBeatError('We could not open that file. Please choose a WAV, MP3, M4A or AIFF file.');
        setBadFile(file.name);
      }
    } finally {
      if(openRef.current)setImporting(false);
    }
  }, [ensureContext, stopPreview]);

  const togglePreview = useCallback(async (info: StarterBeatInfo) => {
    if (playingId === info.id) { stopPreview(); return; }
    stopPreview();
    setBeatError(null);
    const ctx = ensureContext();
    setMakingId(info.id);
    try {
      const { buffer, beat: rendered } = await getStarterBeatBuffer(info.id, ctx);
      if(!openRef.current)return;
      const hook = rendered.sections.find((s) => s.name === 'Hook');
      const offset = hook ? hook.startBar * rendered.barSeconds : 0;
      const length = Math.min(PREVIEW_SECONDS, buffer.duration - offset);
      const gain = ctx.createGain();
      const now = ctx.currentTime + 0.02;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(1, now + PREVIEW_FADE_IN);
      gain.gain.setValueAtTime(1, now + length - PREVIEW_FADE_OUT);
      gain.gain.linearRampToValueAtTime(0, now + length);
      gain.connect(ctx.destination);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.onended = () => {
        gain.disconnect();
        if (previewRef.current?.source === source) { previewRef.current = null; setPlayingId(null); }
      };
      source.start(now, offset, length);
      previewRef.current = { source, gain };
      setPlayingId(info.id);
    } catch (error) {
      console.warn('[StarterBeats] preview failed', error);
      setBeatError(`We could not play ${info.name}. Please try again, or use your own beat file.`);
    } finally {
      setMakingId((current) => (current === info.id ? null : current));
    }
  }, [ensureContext, playingId, stopPreview]);

  const chooseStarterBeat = useCallback(async (info: StarterBeatInfo) => {
    stopPreview();
    setBeatError(null);
    setMakingId(info.id);
    setBuilding(true);
    try {
      const { buffer } = await getStarterBeatBuffer(info.id, ensureContext());
      if(openRef.current)setBeat({ name: info.name, buffer, starter: info });
    } catch (error) {
      console.warn('[StarterBeats] could not make beat', error);
      setBeatError(`We could not make ${info.name}. Please try again, or use your own beat file.`);
    } finally {
      if(openRef.current){setBuilding(false);setMakingId(null);}
    }
  }, [ensureContext, stopPreview]);

  if(packDesign){
    if(beat)return <Studio key={beat.name} packDesign onPackSession={onPackSession} beat={{name:beat.name,buffer:beat.buffer,bpm:beat.starter?.bpm}} onStartOver={()=>setBeat(null)}/>;
    return <PackMakePicker making={makingId} playing={playingId} building={building} importing={importing} error={beatError} badFile={badFile}
      onPreview={info=>void togglePreview(info)} onBuild={info=>void chooseStarterBeat(info)} onFile={event=>void handleBeatFile(event)}
      onStop={stopPreview} onDismiss={()=>{setBadFile(null);setBeatError(null);}}/>;
  }

  if (beat) {
    return (
      <div className="relative mx-auto w-full max-w-5xl px-3 py-6 sm:px-6 sm:py-10">
        <header className="mb-5 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Make a song</h1>
            <p data-testid="creator-beat-summary" className="mt-1 text-sm text-slate-400">
              Beat: <span className="text-slate-200">{beat.name}</span>
              {beat.starter && <span className="text-slate-500"> ({beat.starter.style}, {beat.starter.bpm} BPM)</span>}.
              {' '}Press <span className="text-white">Record</span> to add your vocal.
            </p>
          </div>
        </header>
        <Studio key={beat.name} beat={{ name: beat.name, buffer: beat.buffer, bpm: beat.starter?.bpm }} onStartOver={() => setBeat(null)} />
      </div>
    );
  }

  return (
    <div className="relative mx-auto w-full max-w-xl px-4 py-10 sm:py-14">
      <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-0 h-48 w-[24rem] max-w-full -translate-x-1/2 rounded-full bg-orange-500/[0.08] blur-3xl" />
      <header className="relative mb-9 text-center">
        <h1 className={appleTitle}>Make a song</h1>
        <p className="mx-auto mt-3 max-w-sm text-base leading-relaxed text-slate-400">
          Pick a beat, record your vocal, see it on a timeline, and we will finish it for you.
        </p>
      </header>
      <section className={`${appleCard} relative`} aria-labelledby="pick-a-beat">
        <h2 id="pick-a-beat" className="text-center text-2xl font-semibold tracking-tight text-white">Pick a beat</h2>
        <p className="mx-auto mt-2 max-w-sm text-center text-slate-400">Made right here for you. Press play to hear one.</p>
        <ul className="mt-6 space-y-3">
          {STARTER_BEATS.map((info) => {
            const making = makingId === info.id;
            const playing = playingId === info.id;
            return (
              <li
                key={info.id}
                data-testid={`starter-beat-${info.id}`}
                className={`flex items-center gap-3 rounded-2xl border p-3 transition-colors duration-300 sm:gap-4 sm:p-4 ${playing ? BEAT_LOOK[info.id].card : 'border-white/10 bg-white/[0.03] hover:border-white/20'}`}
              >
                <button
                  type="button"
                  data-testid={`starter-beat-preview-${info.id}`}
                  onClick={() => void togglePreview(info)}
                  disabled={makingId !== null && !making}
                  aria-label={playing ? `Stop ${info.name}` : `Play a bit of ${info.name}`}
                  aria-pressed={playing}
                  className={`relative flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border pb-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] transition duration-200 hover:brightness-125 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50 disabled:opacity-40 ${BEAT_LOOK[info.id].tile}`}
                >
                  {making ? <Spinner /> : playing ? <StopIcon /> : <PlayIcon />}
                  <BeatBars bpm={info.bpm} on={playing} className={BEAT_LOOK[info.id].bar} />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-white">{info.name}</p>
                  {/* the style gives way on narrow phones; the tempo always shows */}
                  <p className="flex min-w-0 text-xs text-slate-400"><span className="truncate">{info.style}</span><span className="shrink-0 whitespace-pre"> · {info.bpm} BPM</span></p>
                  <p className="mt-0.5 hidden text-sm text-slate-400 sm:block">{info.feel}</p>
                </div>
                <button
                  type="button"
                  data-testid={`starter-beat-use-${info.id}`}
                  onClick={() => void chooseStarterBeat(info)}
                  disabled={makingId !== null}
                  aria-label={`Use ${info.name}`}
                  className={`${ctaGlass} shrink-0 !px-3.5 py-2.5 text-sm sm:!px-4`}
                >
                  {making ? 'Making it…' : <><span className="sm:hidden">Use it</span><span className="hidden sm:inline">Use this beat</span></>}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="mt-7 border-t border-white/10 pt-6 text-center">
          <p className="text-sm text-slate-400">Have your own beat? A WAV or MP3 file works.</p>
          <label className={`${ctaQuiet} mt-2 inline-block cursor-pointer text-base text-slate-200`}>
            Choose a beat file
            <input data-testid="creator-beat-input" type="file" accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.aiff,.aif" className="hidden" onChange={handleBeatFile} />
          </label>
        </div>
        {beatError && <p role="alert" className="mt-4 rounded-xl border border-red-400/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">{beatError}</p>}
      </section>
    </div>
  );
};

export default CreatorMode;
