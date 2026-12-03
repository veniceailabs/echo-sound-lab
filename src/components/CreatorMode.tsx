/**
 * Make a Song: add a beat, then record, see, edit and finish your song in the Studio timeline.
 * Plain words on purpose. If a label needs explaining, the label is wrong.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Studio } from './Studio';
import { appleCard, appleTitle, ctaPrimary } from '../utils/secondLightStyles';

export const CreatorMode: React.FC = () => {
  const [beat, setBeat] = useState<{ name: string; buffer: AudioBuffer } | null>(null);
  const [beatError, setBeatError] = useState<string | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);

  useEffect(() => () => { void ctxRef.current?.close(); }, []);

  const handleBeatFile = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBeatError(null);
    try {
      if (!ctxRef.current || ctxRef.current.state === 'closed') {
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        ctxRef.current = new Ctor();
      }
      const buffer = await ctxRef.current.decodeAudioData(await file.arrayBuffer());
      setBeat({ name: file.name.replace(/\.[^.]+$/, ''), buffer });
    } catch {
      setBeatError('We could not open that file. Please choose a WAV, MP3, M4A or AIFF file.');
    }
  }, []);

  if (beat) {
    return (
      <div className="relative mx-auto w-full max-w-5xl px-3 py-6 sm:px-6 sm:py-10">
        <header className="mb-5 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Make a song</h1>
            <p className="mt-1 text-sm text-slate-400">
              Beat: <span className="text-slate-200">{beat.name}</span>. Press <span className="text-white">Record</span> to add your vocal.
            </p>
          </div>
        </header>
        <Studio key={beat.name} beat={beat} onStartOver={() => setBeat(null)} />
      </div>
    );
  }

  return (
    <div className="relative mx-auto w-full max-w-xl px-4 py-10 sm:py-14">
      <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-0 h-56 w-[28rem] -translate-x-1/2 rounded-full bg-orange-500/20 blur-3xl" />
      <header className="relative mb-9 text-center">
        <h1 className={appleTitle}>Make a song</h1>
        <p className="mx-auto mt-3 max-w-sm text-base leading-relaxed text-slate-400">
          Add a beat, record your vocal, see it on a timeline, and we will finish it for you.
        </p>
      </header>
      <section className={`${appleCard} relative text-center`}>
        <h2 className="text-2xl font-semibold tracking-tight text-white">Add your beat</h2>
        <p className="mx-auto mt-2 max-w-sm text-slate-400">Choose the beat you want to rap or sing over. A WAV or MP3 file works.</p>
        <label className={`${ctaPrimary} mt-7 cursor-pointer`}>
          Choose your beat
          <input data-testid="creator-beat-input" type="file" accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.aiff,.aif" className="hidden" onChange={handleBeatFile} />
        </label>
        {beatError && <p role="alert" className="mt-4 rounded-xl border border-red-400/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">{beatError}</p>}
      </section>
    </div>
  );
};

export default CreatorMode;
