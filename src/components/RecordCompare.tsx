/**
 * "Compare with a record you love": pick a released song from your device, and see where your finished song
 * differs from it, in plain words, at the same loudness. Then aim for it: the finisher shapes your tone toward
 * the record and matches its loudness, within what is safe. The record never leaves the device.
 *
 * The measuring and the words live in services/recordCompare.ts (pure and tested). The Studio plays the record
 * next to your song in its before-and-after player.
 */

import React, { useEffect, useRef, useState } from 'react';
import { aimFor, AIM_LOUDEST_LUFS, compareWithRecord, type FinishAim, type RecordLine, type RecordProfile } from '../services/recordCompare';
import { measureForCompare } from '../services/recordProfileClient';
import { fmtDb } from '../services/finishSong';
import { ctaGlass, ctaQuiet } from '../utils/secondLightStyles';

export interface LoadedRecord { name: string; buffer: AudioBuffer; profile: RecordProfile }

interface RecordCompareProps {
  record: LoadedRecord | null;
  onRecord: (record: LoadedRecord | null) => void;
  /** Your finished song, as it plays now. */
  song: AudioBuffer;
  /** The record the finish was aimed at, by name, or null. */
  aimedAt: string | null;
  onAim: (aim: FinishAim | null) => void;
  busy: boolean;
  getCtx: () => AudioContext;
  packDesign?:boolean;
}

const LONGEST_SECONDS = 8 * 60;
const SHORTEST_SECONDS = 10;
/** A bar reaches its end at this many dB (or DR points). */
const BAR_FULL = 6;

const nameOf = (file: File) => file.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_]+/g, ' ').trim().slice(0, 60) || 'Your record';

function amountText(line: RecordLine, song: RecordProfile, record: RecordProfile): string | null {
  // the words already say how much louder, and width has no number a listener can use
  if (line.id === 'width' || line.id === 'loudness') return null;
  if (line.id === 'punch') return `DR ${Math.round(record.dr)} · ${Math.round(song.dr)}`;
  return `${fmtDb(line.amount)} dB`;
}

export const RecordCompare: React.FC<RecordCompareProps> = ({ record, onRecord, song, aimedAt, onAim, busy, getCtx,packDesign }) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [songProfile, setSongProfile] = useState<{ buffer: AudioBuffer; profile: RecordProfile } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const aliveRef = useRef(true);
  useEffect(() => {aliveRef.current=true;return () => { aliveRef.current = false; };}, []);

  // measure the finished song whenever it changes and there is a record to set it against
  useEffect(() => {
    if (!record || songProfile?.buffer === song) return;
    let cancelled = false;
    measureForCompare(song)
      .then((profile) => { if (!cancelled && aliveRef.current) setSongProfile({ buffer: song, profile }); })
      .catch((e) => console.warn('[Compare] could not measure the finished song', e));
    return () => { cancelled = true; };
  }, [record, song, songProfile]);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setLoading(true);
    try {
      const data = await file.arrayBuffer();
      let buffer: AudioBuffer;
      try {
        buffer = await getCtx().decodeAudioData(data);
      } catch {
        throw new Error('We could not read that file. Try an MP3, WAV or M4A.');
      }
      if (buffer.duration > LONGEST_SECONDS) throw new Error('Pick a song under 8 minutes.');
      if (buffer.duration < SHORTEST_SECONDS) throw new Error('That is too short to compare. Pick a whole song.');
      const profile = await measureForCompare(buffer);
      if (!aliveRef.current) return;
      if (!Number.isFinite(profile.lufs)) throw new Error('That file is silent. Pick a song with sound in it.');
      const name = nameOf(file);
      console.info(`[Compare] ${name}: ${profile.lufs.toFixed(1)} LUFS, DR ${profile.dr.toFixed(1)}, ${buffer.duration.toFixed(0)} s`);
      onRecord({ name, buffer, profile });
    } catch (e) {
      if (aliveRef.current) setError(e instanceof Error ? e.message : 'We could not read that file.');
    } finally {
      if (aliveRef.current) setLoading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const current = songProfile && songProfile.buffer === song ? songProfile.profile : null;
  const lines = record && current ? compareWithRecord(current, record.profile) : null;
  const aimed = !!record && aimedAt === record.name;

  if(packDesign)return <div data-testid="studio-compare" className="esl-pack-mix-panel esl-pack-reference-panel">
    <strong>Your reference</strong>
    <input ref={inputRef} type="file" accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg" data-testid="studio-compare-input" hidden onChange={e=>{void choose(e.target.files?.[0]);}}/>
    {record?<><div className="esl-pack-reference-label"><strong data-testid="studio-compare-name">{record.name}</strong><span>{fmtDb(record.profile.lufs)} LUFS</span></div>
      <div className="esl-pack-mix-export-buttons"><button type="button" className="esl-pack-secondary" disabled={loading||busy} onClick={()=>inputRef.current?.click()}>{loading?'Reading…':'Change reference'}</button><button type="button" className="esl-pack-quiet" data-testid="studio-compare-remove" disabled={busy||loading} onClick={()=>{onRecord(null);if(aimed)onAim(null);}}>Remove reference</button></div>
      {!lines?<p role="status">Measuring your finished song…</p>:!lines.length?<p data-testid="studio-compare-close">Your song sits close to the record in loudness, punch, width and tone.</p>:<div className="esl-pack-reference-findings">{lines.map(line=><div data-testid={'studio-compare-'+line.id} key={line.id}><strong>{line.label}</strong><span>{line.words}{current&&amountText(line,current,record.profile)?' · '+amountText(line,current,record.profile):''}</span></div>)}</div>}
      <button type="button" data-testid={aimed?'studio-compare-unaim':'studio-compare-aim'} className="esl-pack-primary" disabled={busy||loading} onClick={()=>onAim(aimed?null:aimFor(record.name,record.profile))}>{aimed?'Stop aiming':'Aim for this reference'}</button>
      <p>{aimed?'Aimed at this reference.':'Aiming shapes your result toward the record without adding its audio.'} Loudness stays within the existing limiter.</p>
    </>:<><p>Pick a whole song you want yours to stand next to. The browser compares it locally.</p><button type="button" className="esl-pack-primary" data-testid="studio-compare-choose" disabled={busy||loading} onClick={()=>inputRef.current?.click()}>{loading?'Reading reference…':'Choose a reference'}</button></>}
    {error&&<p role="alert" className="esl-pack-error">{error}</p>}
  </div>;

  return (
    <div data-testid="studio-compare" className="mt-5 border-t border-white/10 pt-4">
      <p className="text-sm font-medium text-white">Compare with a record you love</p>
      <input
        ref={inputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"
        data-testid="studio-compare-input"
        className="hidden"
        onChange={(e) => { void choose(e.target.files?.[0]); }}
      />

      {!record && (
        <>
          <p className="mt-1 text-sm leading-relaxed text-slate-400">
            Pick a song you want yours to stand next to. We show where they differ and play them at the same loudness. It stays on your device.
          </p>
          <button data-testid="studio-compare-choose" onClick={() => inputRef.current?.click()} disabled={loading || busy} className={`${ctaGlass} mt-3 w-full sm:w-auto`}>
            {loading ? 'Listening to your record…' : 'Choose a record'}
          </button>
        </>
      )}

      {record && (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <p data-testid="studio-compare-name" className="min-w-0 truncate text-sm text-slate-200">“{record.name}”</p>
            <span className="font-mono text-xs tabular-nums text-slate-500">{fmtDb(record.profile.lufs)} LUFS</span>
            <span className="ml-auto flex gap-3">
              <button onClick={() => inputRef.current?.click()} disabled={loading || busy} className={ctaQuiet}>{loading ? 'Listening…' : 'Change'}</button>
              <button data-testid="studio-compare-remove" onClick={() => { onRecord(null); if (aimed) onAim(null); }} disabled={busy} className={ctaQuiet}>Remove</button>
            </span>
          </div>

          {!lines && <p className="mt-3 text-sm text-slate-400">Measuring your song…</p>}

          {lines && lines.length === 0 && (
            <p data-testid="studio-compare-close" className="mt-3 text-sm leading-relaxed text-slate-300">
              Your song sits close to the record in loudness, punch, width and tone.
            </p>
          )}

          {lines && lines.length > 0 && current && (
            <>
              <div aria-hidden="true" className="mt-3 flex justify-between text-[11px] font-medium uppercase tracking-[0.12em] text-slate-500 sm:ml-28">
                <span>More in yours</span>
                <span>More in the record</span>
              </div>
              <ul className="mt-1.5 space-y-3">
                {lines.map((line) => {
                  const size = Math.min(1, (line.id === 'width' ? BAR_FULL / 2 : line.amount) / BAR_FULL);
                  const amount = amountText(line, current, record.profile);
                  return (
                    <li key={line.id} data-testid={`studio-compare-${line.id}`} className="sm:flex sm:items-center sm:gap-4">
                      <p className="text-xs font-medium text-slate-300 sm:w-24 sm:shrink-0">{line.label}</p>
                      <div className="mt-1 min-w-0 flex-1 sm:mt-0">
                        <div aria-hidden="true" className="relative h-1.5 rounded-full bg-white/[0.06]">
                          <span className="absolute inset-y-[-3px] left-1/2 w-px bg-white/25" />
                          <span
                            className={`absolute inset-y-0 rounded-full ${line.recordMore ? 'left-1/2 bg-sky-300/80' : 'right-1/2 bg-emerald-400/80'}`}
                            style={{ width: `${50 * size}%` }}
                          />
                        </div>
                        <p className="mt-1.5 text-sm leading-snug text-slate-300">
                          {line.words}
                          {amount && <span className="ml-2 whitespace-nowrap font-mono text-xs tabular-nums text-slate-500">{amount}</span>}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {aimed ? (
              <>
                <span data-testid="studio-compare-aimed" className="inline-flex items-center gap-1.5 rounded-full border border-sky-300/30 bg-sky-300/10 px-3 py-1.5 text-xs font-medium text-sky-100">
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-sky-300" />
                  Aimed at this record
                </span>
                <button data-testid="studio-compare-unaim" onClick={() => onAim(null)} disabled={busy} className={`${ctaGlass} !px-4 !py-2 !text-sm`}>
                  Stop aiming
                </button>
              </>
            ) : (
              <button data-testid="studio-compare-aim" onClick={() => onAim(aimFor(record.name, record.profile))} disabled={busy || loading} className={`${ctaGlass} !px-4 !py-2 !text-sm`}>
                Aim for this record
              </button>
            )}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-500">
            Aiming shapes your tone toward the record and matches its loudness, up to {fmtDb(AIM_LOUDEST_LUFS)} LUFS. Your voice, your beat and your words are what make it yours.
          </p>
        </>
      )}

      {error && <p role="alert" className="mt-2 text-sm text-amber-300">{error}</p>}
    </div>
  );
};

export default RecordCompare;
