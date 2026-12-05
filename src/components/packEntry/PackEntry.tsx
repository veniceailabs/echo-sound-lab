import React, { useEffect, useRef, useState } from 'react';
import { PackRouteReview, PackNotice, PackSource, PACK_AUDIO_TYPES, isPackAudio, usePackAudioProbe } from './PackAudio';
import {usePackShared} from './PackSharedContext';
import logo from './esl-mark.svg';
import './PackEntry.css';
import './PackFidelity.css';

export type PackWorkspace = 'CREATOR' | 'SINGLE' | 'MULTI' | 'AI_STUDIO' | 'VIDEO';
type Choice = 'MULTI' | 'SINGLE';
type IconName = 'mic' | 'target' | 'sliders' | 'wave' | 'screen' | 'settings' | 'upload' | 'file' | 'close' | 'play' | 'pause' | 'info' | 'lock' | 'alert' | 'history' | 'restore';
const glyphs: Record<IconName, string> = {
  mic: 'M8 5a4 4 0 0 1 8 0v7a4 4 0 0 1-8 0zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8',
  target: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20m0 5a5 5 0 1 0 0 10 5 5 0 0 0 0-10m0 4a1 1 0 1 0 0 2 1 1 0 0 0 0-2',
  sliders: 'M4 4v7m0 4v5M12 4v1m0 4v11M20 4v9m0 4v3M1 11h6M9 5h6M17 13h6',
  wave: 'M3 9v6M7 5v14M11 2v20M15 7v10M19 4v16M23 9v6',
  screen: 'M2 3h20v14H2zM12 17v4M7 21h10',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M9 3l1-2h4l1 2 3 2 2 0 2 4-1 2v3l1 2-2 4h-2l-3 2-1 2h-4l-1-2-3-2H4l-2-4 1-2v-3L2 9l2-4h2z',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v6h16v-6',
  file: 'M6 2h8l5 5v15H6zM14 2v6h5M9 13h7m-7 4h7',
  play: 'M8 5v14l12-7z',
  pause: 'M9 5v14M15 5v14',
  info: 'M12 11v6m0-10h.01M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20',
  lock: 'M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  alert: 'M12 2 1 21h22zM12 8v6m0 3h.01',
  close: 'M5 5l14 14M19 5 5 19',
  history: 'M3 12a9 9 0 1 1 2.7 6.4M3 4v8h7M12 7v5l3 2',
  restore: 'M3 6h7l2 2h9v12H3zM12 17v-6m-3 3 3-3 3 3',
};
export const Glyph = ({ name, size = 22 }: { name: IconName; size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round"><path d={glyphs[name]} /></svg>
);
const workspaces: ReadonlyArray<{ mode: PackWorkspace; label: string; icon: IconName }> = [
  { mode: 'CREATOR', label: 'Make a Song', icon: 'mic' },
  { mode: 'SINGLE', label: 'Master a Song', icon: 'target' },
  { mode: 'MULTI', label: 'Mix a Song', icon: 'sliders' },
  { mode: 'AI_STUDIO', label: 'AI Voice', icon: 'wave' },
  { mode: 'VIDEO', label: 'Make a Video', icon: 'screen' },
];
type ShellProps = {current?: PackWorkspace; context:string; screen:string; onNavigate:(mode:PackWorkspace)=>void; onSettings:()=>void; onExit:()=>void;children:React.ReactNode};
export function PackShell({current,context,onNavigate,onSettings,children}:ShellProps){
  const shared=usePackShared();
  const navRef=useRef<HTMLElement>(null);
  useEffect(()=>{
    const nav=navRef.current;
    const active=nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if(!nav||!active||nav.scrollWidth<=nav.clientWidth)return;
    const rail=nav.getBoundingClientRect(), tab=active.getBoundingClientRect();
    if(tab.left<rail.left+8)nav.scrollLeft+=tab.left-rail.left-8;
    else if(tab.right>rail.right-8)nav.scrollLeft+=tab.right-rail.right+8;
  },[current]);
  return (
    <div className="esl-pack-entry" data-testid={current?"esl-pack-workspace":"esl-pack-entry"}>
      <header className="esl-pack-top">
        <div className="esl-pack-brand">
          <img src={logo} alt="" width="42" height="42" />
          <div><strong>ESL</strong><small>Echo Sound Lab</small></div>
        </div>
        <div className="esl-pack-credit">VENICEAI LABS<strong>Second Light OS</strong></div>
        <span className="esl-pack-context">{context}</span>
        <button className="esl-pack-settings" type="button" onClick={onSettings} aria-label="Settings"><Glyph name="settings" /></button>
      </header>
      <aside className="esl-pack-rail">
        <span className="esl-pack-rail-label">YOUR STUDIO</span>
        <nav ref={navRef} aria-label="Studio workspaces">
          {workspaces.map(({ mode, label, icon }) => (
            <button key={mode} type="button" aria-current={mode===current?"page":undefined} onClick={() => onNavigate(mode)}><Glyph name={icon} size={20} /><span>{label}{mode === 'AI_STUDIO' && <small>beta</small>}</span></button>
          ))}
        </nav>
        {shared && (
          <section className="esl-pack-rail-tools" aria-label="Studio tools">
            <p>STUDIO TOOLS</p>
            <button type="button" onClick={() => shared.open('history')}><Glyph name="history" size={18} />Processing history</button>
            <button type="button" onClick={() => shared.open('restore')}><Glyph name="restore" size={18} />Restore a session</button>
          </section>
        )}
        <div className="esl-pack-rail-foot">
          <strong>STAY IN THE MUSIC</strong>
          <p>Your sound.<br />Your decisions.</p>
          {shared&&current&&<button type="button" onClick={shared.home}>Studio Home</button>}
        </div>
      </aside>
      <main className="esl-pack-main">
        <article>
          {children}
          <footer className="esl-pack-foot"><div><p>Echo Sound Lab</p></div><div><p>Second Light OS</p></div></footer>
        </article>
      </main>
    </div>
  );
}

export function PackHeading({eyebrow,title,subtitle}:{eyebrow:string;title:string;subtitle:string}){
  return <div className="esl-pack-heading"><p className="esl-pack-eyebrow">{eyebrow}</p><h1 id="esl-pack-title">{title}</h1><p className="esl-pack-subtitle">{subtitle}</p></div>;
}
interface PackEntryProps {
  onEnter: (workspace: PackWorkspace, sources?: File[]) => void;
  onAlbum: (files:File[])=>void;
  onSettings: () => void;
  onExit: () => void;
}
export function PackEntry({onEnter,onAlbum,onSettings,onExit}:PackEntryProps) {
  const [choice,setChoice]=useState<Choice|null>(null);
  const [source,setSource]=useState<File|null>(null);
  const [route,setRoute]=useState<File[]>([]);
  const [fileError,setFileError]=useState('');
  const [showHelp,setShowHelp]=useState(false);
  const [dragging,setDragging]=useState(false);
  const probe=usePackAudioProbe(source);
  const picker=useRef<HTMLInputElement>(null);
  function stage(files:FileList|null){
    setDragging(false);
    if(!files?.length)return;
    const list=Array.from(files);
    if(!list.every(isPackAudio)){setFileError('Choose audio files in a supported format. Nothing was imported.');return;}
    setFileError('');
    if(list.length>1)setRoute(list);
    else setSource(list[0]);
  }
  const choices=(
    <div className="esl-pack-options" role="group" aria-label="Workflow">
      {([
        {mode:'MULTI', title:'Mix', description:source?'Balance separate sources.':'Balance a beat and separate vocals.', icon:'sliders'},
        {mode:'SINGLE', title:'Master', description:source?'Finish a stereo mix.':'Finish an already mixed song.', icon:'target'},
      ] as const).map(({mode,title,description,icon})=>(
        <button key={mode} type="button" aria-pressed={choice===mode} className="esl-pack-choice" onClick={()=>setChoice(mode)}>
          <span className="esl-pack-choice-top"><Glyph name={icon} size={source?28:30}/><i aria-hidden="true"/></span><strong>{title}</strong><span>{description}</span>
        </button>
      ))}
    </div>
  );
  const next=<button type="button" className="esl-pack-continue" disabled={!choice} onClick={()=>choice&&onEnter(choice,source?[source]:undefined)}>Continue</button>;
  return <PackShell screen={route.length?'X03 Import review':source?'X02 File suggestion':'X01 Mix or master'} context="Studio home" onNavigate={workspace=>onEnter(workspace)} onSettings={onSettings} onExit={onExit}>
    <input hidden type="file" ref={picker} aria-label="Choose audio files" multiple accept={PACK_AUDIO_TYPES} onChange={event=>{stage(event.currentTarget.files);event.currentTarget.value='';}}/>
    {route.length>0 ? <PackRouteReview files={route} onMix={()=>onEnter('MULTI',route)} onAlbum={()=>onAlbum(route)} onCancel={()=>setRoute([])}/> :
      <>
        <PackHeading eyebrow="STUDIO HOME" title="Mix or master?" subtitle={source?'A file can suggest the starting point. You decide.':'Choose the work you want to do.'}/>
        {source ? <div className="esl-pack-narrow esl-pack-file-flow">
          {choices}
          <React.Fragment key={source.name+source.lastModified}><PackSource file={source} probe={probe} onRemove={()=>{setSource(null);setFileError('');}} onReplace={()=>picker.current?.click()}/></React.Fragment>
          {probe.status==='ready'&&probe.buffer.numberOfChannels===2
           ? <PackNotice title="Suggested: Master">One stereo file detected. Either workflow is still available.</PackNotice>
           : <PackNotice title={probe.status==='pending'?'Reading audio channels':'No workflow suggested'}>{probe.status==='pending'?'Your choice stays in control.':probe.status==='unavailable'?'Channels could not be confirmed here. Either workflow is available.':'Either workflow is still available.'}</PackNotice>}
          {next}{fileError&&<p className="esl-pack-error" role="alert">{fileError}</p>}
        </div> : <div className="esl-pack-grid">
          <div>{choices}{next}<p className="esl-pack-helper">{choice?'Your choice stays in control.':'Choose a workflow to continue.'}</p></div>
          <aside aria-label="Optional source audio">
            <button className="esl-pack-upload" type="button" data-dragging={dragging} onDragOver={e=>{e.preventDefault();setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={e=>{e.preventDefault();stage(e.dataTransfer.files);}} onClick={()=>picker.current?.click()}>
              <span className="esl-pack-upload-icon"><Glyph name="upload" size={28}/></span><strong>Add audio to get a suggestion</strong><span>Drop audio here, or tap to choose</span><small>WAV · MP3 · FLAC · AIFF</small>
            </button>
            {fileError&&<p className="esl-pack-error" role="alert">{fileError}</p>}
            <button className="esl-pack-explain" type="button" aria-expanded={showHelp} onClick={()=>setShowHelp(!showHelp)}>See how stereo suggestions work</button>
            {showHelp&&<p className="esl-pack-helper">A verified stereo file can suggest Master. It never selects a workflow for you.</p>}
          </aside>
        </div>}
      </>}
  </PackShell>;
}

export function PackProcessing({title,detail}:{title:string;detail:string}){
  return <section className="esl-pack-mix-panel esl-pack-process-card" role="status" aria-busy="true">
    <p className="esl-pack-eyebrow">WORKING ON YOUR AUDIO</p>
    <strong>{title}</strong><progress aria-label={title}/><p>{detail}</p>
  </section>;
}
