/**
 * Blind test: two versions of your song, hidden behind A and B, at the same loudness. Each round tosses a fresh
 * coin for which is which. Tap A or B to hear it (switching keeps your place), pick the one you like, and after
 * six rounds it shows what you picked and whether that could still be luck. The scoring lives in
 * services/blindTest.ts (pure and tested); this is the screen and the sound.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BLIND_MORE_ROUNDS, BLIND_ROUNDS, blindVerdict, newRound, type BlindRound } from '../services/blindTest';
import {Glyph,PackHeading} from './packEntry/PackEntry';
import {PackNotice} from './packEntry/PackAudio';
import { matchedGains } from '../services/finishSong';
import { ctaGlass, ctaSuccess } from '../utils/secondLightStyles';

export interface BlindPair {
  id: string;
  /** What to call the choice ("Before or after"). */
  title: string;
  /** The two versions' names, revealed only at the end. */
  labels: [string, string];
  versions: [{ buffer: AudioBuffer; lufs: number }, { buffer: AudioBuffer; lufs: number }];
  /** Keep the version you picked. Missing when there is nothing to change (the first one is what you have). */
  onKeep?: (version: 0 | 1) => void;
  /** What the keep button says for each version, when it shows. */
  keepWords?: [string, string];
}

interface BlindTestProps {
  pairs: BlindPair[];
  /** The Studio's audio: its context, its safety limiter, and a way to stop anything else playing. */
  audio: { getCtx: () => AudioContext; getMaster: (ctx: AudioContext) => AudioNode; stopOthers: () => void };
  /** Lets the Studio stop this test's sound when something else starts. */
  registerStop: (stop: () => void) => void;
  busy: boolean;
  packDesign?:boolean;
}

interface Playing { sources: AudioBufferSourceNode[]; gains: GainNode[]; ctxTime: number; from: number }

export const BlindTest: React.FC<BlindTestProps> = ({ pairs, audio, registerStop, busy,packDesign }) => {
  const [pairId, setPairId] = useState(pairs[0]?.id ?? '');
  const [rounds, setRounds] = useState<BlindRound[] | null>(null); // null: not started
  const [length, setLength] = useState(BLIND_ROUNDS);
  const [hearing, setHearing] = useState<'A' | 'B' | null>(null);
  const [heard,setHeard]=useState<{round:BlindRound;slots:('A'|'B')[]}|null>(null);
  const playingRef = useRef<Playing | null>(null);
  const audioRef = useRef(audio);
  audioRef.current = audio;
  const posRef = useRef(0);
  const pair = pairs.find((p) => p.id === pairId) ?? pairs[0];

  const stop = useCallback(() => {
    const p = playingRef.current;
    if (!p) return;
    playingRef.current = null;
    const ctx = audioRef.current.getCtx();
    posRef.current = p.from + Math.max(0, ctx.currentTime - p.ctxTime);
    for (const s of p.sources) {
      s.onended = null;
      try { s.stop(); } catch { /* already stopped */ }
    }
    for (const g of p.gains) g.disconnect();
    setHearing(null);
  }, []);

  useEffect(() => { registerStop(stop); }, [registerStop, stop]);
  useEffect(() => () => stop(), [stop]);

  // a pair that went away (the song was finished again) ends the test
  useEffect(() => {
    if (!pairs.some((p) => p.id === pairId)) {
      stop();
      setPairId(pairs[0]?.id ?? '');
      setRounds(null);
    }
  }, [pairs, pairId, stop]);

  // finishing the song again makes new versions: a test half done on the old ones starts over
  const versionA = pair?.versions[0].buffer;
  const versionB = pair?.versions[1].buffer;
  useEffect(() => {
    stop();
    posRef.current = 0;
    setRounds(null);
  }, [versionA, versionB, stop]);

  const current = rounds && rounds.length > 0 && rounds[rounds.length - 1].pick === undefined ? rounds[rounds.length - 1] : null;
  const picked = rounds ? rounds.filter((r) => r.pick !== undefined).length : 0;
  const finished = !!rounds && picked >= length;

  /** Plays both versions in step, with only the one behind `slot` audible; switching crossfades without a jump. */
  const hear = async (slot: 'A' | 'B') => {
    if (!pair || !current) return;
    const ctx = audio.getCtx();
    const version = slot === 'A' ? current.aIs : 1 - current.aIs;
    const noteHeard=()=>{if(packDesign)setHeard(old=>({round:current,slots:[...new Set([...(old?.round===current?old.slots:[]),slot])] as ('A'|'B')[]}));};
    const levels = matchedGains(pair.versions.map((v) => v.lufs));
    const p = playingRef.current;
    if (p) {
      if (hearing === slot) { stop(); return; }
      p.gains.forEach((g, i) => g.gain.setTargetAtTime(i === version ? levels[i] : 0, ctx.currentTime, 0.012));
      setHearing(slot);noteHeard();
      return;
    }
    audio.stopOthers();
    await ctx.resume();
    const master = audio.getMaster(ctx);
    const duration = Math.min(...pair.versions.map((v) => v.buffer.duration));
    const from = posRef.current >= duration - 0.2 ? 0 : posRef.current;
    const at = ctx.currentTime + 0.05;
    const sources: AudioBufferSourceNode[] = [];
    const gains: GainNode[] = [];
    pair.versions.forEach((v, i) => {
      const gain = ctx.createGain();
      gain.gain.value = i === version ? levels[i] : 0;
      gain.connect(master);
      const src = ctx.createBufferSource();
      src.buffer = v.buffer;
      src.connect(gain);
      src.start(at, Math.min(from, v.buffer.duration));
      sources.push(src);
      gains.push(gain);
    });
    sources[0].onended = () => {
      if (playingRef.current?.sources === sources) {
        stop();
        posRef.current = 0;
      }
    };
    playingRef.current = { sources, gains, ctxTime: at, from };
    setHearing(slot);noteHeard();
  };

  const start = () => {
    stop();
    posRef.current = 0;
    setLength(BLIND_ROUNDS);
    setRounds([newRound()]);
  };

  const pick = (choice: 'A' | 'B') => {
    if (!rounds || !current || (packDesign&&(heard?.round!==current||heard.slots.length!==2))) return;
    stop();
    const done = rounds.map((r, i) => (i === rounds.length - 1 ? { ...r, pick: choice } : r));
    const more = done.length < length;
    setRounds(more ? [...done, newRound()] : done);
    if (!more && pair) {
      const v = blindVerdict(done, pair.labels);
      console.info(`[Blind] ${pair.title}: ${pair.labels[0]} ${v.picks[0]}, ${pair.labels[1]} ${v.picks[1]} (chance of luck ${(v.chance * 100).toFixed(1)}%)`);
    }
  };

  const extend = () => {
    if (!rounds) return;
    setLength((n) => n + BLIND_MORE_ROUNDS);
    setRounds([...rounds, newRound()]);
  };

  if (!pair) return null;
  const verdict = finished && rounds ? blindVerdict(rounds, pair.labels) : null;

  if(packDesign){
    const canPick=heard?.round===current&&heard?.slots.length===2;
    return <div data-testid={verdict?'pack-make-blind-result':'pack-make-blind-test'}>
      <PackHeading eyebrow="BLIND LISTENING" title={verdict?'Trust what you heard.':'Which version do you prefer?'} subtitle={verdict?'Your preferences guide the next decision.':'Listen to both, then choose what you would keep.'}/>
      <div className="esl-pack-narrow esl-pack-vactions">
       {!rounds&&<section className="esl-pack-mix-panel esl-pack-reference-panel"><Glyph name="wave" size={35}/><strong>Listening test</strong><p>At matched playback levels, neither side gives its version away. The choices shuffle every round.</p>
        {pairs.length>1&&<div className="esl-pack-mix-export-buttons" role="radiogroup" aria-label="What to compare">{pairs.map(item=><button type="button" key={item.id} role="radio" aria-checked={item.id===pair.id} className="esl-pack-secondary" onClick={()=>setPairId(item.id)}>{item.title}</button>)}</div>}
        <button type="button" className="esl-pack-primary" data-testid="studio-blind-start" disabled={busy} onClick={start}>Start a blind test</button>
       </section>}
       {rounds&&!verdict&&current&&<section className="esl-pack-mix-panel esl-pack-reference-panel">
        <strong data-testid="studio-blind-round">Round {picked+1} of {length}</strong><progress aria-label="Blind test rounds completed" max={length} value={picked}/>
        <div className="esl-pack-blind-choices">{(['A','B'] as const).map(slot=><div key={slot}><button type="button" className="esl-pack-secondary" data-testid={'studio-blind-hear-'+slot} aria-pressed={hearing===slot} onClick={()=>void hear(slot)}><strong>{slot}</strong><span>{hearing===slot?'Playing':heard?.round===current&&heard.slots.includes(slot)?'Heard · Play again':'Tap to hear'}</span></button>
         <button type="button" className="esl-pack-primary" data-testid={'studio-blind-pick-'+slot} disabled={!canPick} onClick={()=>pick(slot)}>I like {slot}</button></div>)}</div>
         {!canPick&&<p role="status">Play both versions to unlock your choice.</p>}
        </section>}
       {verdict&&<section className="esl-pack-mix-panel esl-pack-reference-panel" aria-live="polite" data-testid="studio-blind-result"><Glyph name="wave" size={35}/><h2>{verdict.title}</h2><p>{verdict.detail}</p>
        {pair.labels.map((label,i)=><div className="esl-pack-blind-score" key={label}><span>{label}</span><meter min={0} max={length} value={verdict.picks[i]} aria-label={label+' picks'}/><strong>{verdict.picks[i]}</strong></div>)}
        <div className="esl-pack-mix-export-buttons">
        {verdict.winner!==null&&pair.onKeep&&<button type="button" className="esl-pack-primary" data-testid="studio-blind-keep" disabled={busy} onClick={()=>{pair.onKeep?.(verdict.winner as 0|1);setRounds(null);}}>{pair.keepWords?.[verdict.winner]??'Keep this version'}</button>}
        {!verdict.clear&&length<BLIND_ROUNDS+BLIND_MORE_ROUNDS&&<button type="button" className="esl-pack-secondary" data-testid="studio-blind-more" onClick={extend}>{BLIND_MORE_ROUNDS} more rounds</button>}
        <button type="button" className="esl-pack-primary" data-testid="studio-blind-again" onClick={()=>setRounds(null)}>Done</button></div></section>}
       <PackNotice title="You decide">Your blind preferences do not overwrite your recording or automatically replace your export.</PackNotice>
      </div>
    </div>;
  }

  return (
    <div data-testid="studio-blind" className="mt-5 border-t border-white/10 pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-medium text-white">Blind test</p>
        {rounds && !finished && (
          <p data-testid="studio-blind-round" className="font-mono text-xs tabular-nums text-slate-400">Round {picked + 1} of {length}</p>
        )}
      </div>

      {!rounds && (
        <>
          <p className="mt-1 text-sm leading-relaxed text-slate-400">
            Hear two versions without knowing which is which, and pick the one you like. Your ears decide, not the numbers.
          </p>
          {pairs.length > 1 && (
            <div role="radiogroup" aria-label="What to compare" className="mt-3 flex flex-wrap gap-2">
              {pairs.map((p) => (
                <button
                  key={p.id}
                  role="radio"
                  aria-checked={p.id === pair.id}
                  data-testid={`studio-blind-pair-${p.id}`}
                  onClick={() => setPairId(p.id)}
                  className={`rounded-full border px-3.5 py-1.5 text-sm font-medium transition ${p.id === pair.id ? 'border-white/40 bg-white text-slate-900' : 'border-white/10 bg-white/[0.04] text-slate-300 hover:text-white'}`}
                >
                  {p.title}
                </button>
              ))}
            </div>
          )}
          <button data-testid="studio-blind-start" onClick={start} disabled={busy} className={`${ctaGlass} mt-3 w-full sm:w-auto`}>
            Start a blind test{pairs.length > 1 ? `: ${pair.title.toLowerCase()}` : ''}
          </button>
        </>
      )}

      {rounds && !finished && current && (
        <>
          <div aria-hidden="true" className="mt-3 flex gap-1.5">
            {Array.from({ length }, (_, i) => (
              <span key={i} className={`h-1 flex-1 rounded-full ${i < picked ? 'bg-emerald-400/80' : i === picked ? 'bg-white/50' : 'bg-white/10'}`} />
            ))}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            {(['A', 'B'] as const).map((slot) => (
              <button
                key={slot}
                data-testid={`studio-blind-hear-${slot}`}
                aria-pressed={hearing === slot}
                aria-label={hearing === slot ? `Playing ${slot}. Tap to stop.` : `Hear ${slot}`}
                onClick={() => { void hear(slot); }}
                className={`group relative flex h-24 flex-col items-center justify-center rounded-2xl border text-3xl font-semibold tracking-tight transition-all duration-200 ${
                  hearing === slot
                    ? 'border-white/50 bg-white/[0.14] text-white shadow-[0_0_0_4px_rgba(255,255,255,0.06)]'
                    : 'border-white/10 bg-white/[0.04] text-slate-300 hover:border-white/25 hover:text-white'
                }`}
              >
                {slot}
                <span className="mt-1 text-[11px] font-medium uppercase tracking-[0.14em] text-slate-400">{hearing === slot ? 'Playing' : 'Tap to hear'}</span>
              </button>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3">
            {(['A', 'B'] as const).map((slot) => (
              <button
                key={slot}
                data-testid={`studio-blind-pick-${slot}`}
                onClick={() => pick(slot)}
                className={`${ctaGlass} !py-3 !text-sm`}
              >
                I like {slot}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-500">Both play at the same loudness. Switch as often as you like; A and B swap at random every round.</p>
        </>
      )}

      {verdict && (
        <div data-testid="studio-blind-result" aria-live="polite" className="mt-3 rounded-2xl border border-white/10 bg-white/[0.04] p-4">
          <p className="text-sm font-medium text-white">{verdict.title}</p>
          <p className="mt-1 text-sm leading-relaxed text-slate-400">{verdict.detail}</p>
          <div className="mt-3 space-y-1.5">
            {pair.labels.map((label, i) => (
              <div key={label} className="flex items-center gap-3 text-xs text-slate-300">
                <span className="w-28 shrink-0 truncate">{label}</span>
                <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                  <span className={`absolute inset-y-0 left-0 rounded-full ${verdict.winner === i ? 'bg-emerald-400' : 'bg-slate-500'}`} style={{ width: `${(100 * verdict.picks[i]) / Math.max(1, verdict.picks[0] + verdict.picks[1])}%` }} />
                </span>
                <span className="w-6 shrink-0 text-right font-mono tabular-nums">{verdict.picks[i]}</span>
              </div>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {verdict.winner !== null && pair.onKeep && (
              <button
                data-testid="studio-blind-keep"
                onClick={() => { pair.onKeep?.(verdict.winner as 0 | 1); setRounds(null); }}
                disabled={busy}
                className={`${ctaSuccess} !w-auto !px-5 !py-2.5 !text-sm`}
              >
                {pair.keepWords?.[verdict.winner] ?? `Keep ${pair.labels[verdict.winner].toLowerCase()}`}
              </button>
            )}
            {!verdict.clear && length < BLIND_ROUNDS + BLIND_MORE_ROUNDS && (
              <button data-testid="studio-blind-more" onClick={extend} className={`${ctaGlass} !px-4 !py-2.5 !text-sm`}>
                {BLIND_MORE_ROUNDS} more rounds
              </button>
            )}
            <button data-testid="studio-blind-again" onClick={() => setRounds(null)} className={`${ctaGlass} !px-4 !py-2.5 !text-sm`}>
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default BlindTest;
