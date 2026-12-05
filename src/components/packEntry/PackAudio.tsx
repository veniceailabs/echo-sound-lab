import React, { useEffect, useMemo, useRef, useState } from 'react';
import { classifySessionFiles } from '../../services/sessionImportService';
import { Glyph } from './PackEntry';
export const PACK_AUDIO_TYPES='audio/*,.wav,.wave,.mp3,.m4a,.aac,.flac,.aiff,.aif,.ogg';
export const isPackAudio=(file:File)=>file.type.startsWith('audio/')||/\.(wav|wave|mp3|m4a|aac|flac|aiff|aif|ogg)$/i.test(file.name);
export const packTime=(n:number)=>Number.isFinite(n)&&n>=0 ? Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0'):'--:--';
export const packRoleTypes=['Instrumental','Lead vocal','Double','Backing vocal','Other'] as const;
export type PackRole=(typeof packRoleTypes)[number];
export interface PackRoleFile {file:File; role:PackRole}
export function packRoles(files:File[]):PackRoleFile[]{
  const tracks=classifySessionFiles(files).tracks;
  return files.map(file=>{
    const item=tracks.find(t=>t.file===file);
    const role:PackRole=/\b(?:doubles?|dbl)\b/i.test(file.name)?'Double':/\b(?:harmon(?:y|ies)|backings?|adlibs?)\b/i.test(file.name)?'Backing vocal':item?.kind==='beat'?'Instrumental':item?.stemType==='vocals'?'Lead vocal':'Other';
    return {file,role};
  });
}
export type PackProbe={status:'pending'|'unavailable'}|{status:'ready';buffer:AudioBuffer};
export function usePackAudioProbe(file:File|null){
  const [result,setResult]=useState<{file:File;probe:PackProbe}|null>(null);
  useEffect(()=>{
    if(!file)return;
    let current=true;
    async function decode(){
      if(!file)return;
      try{
        if(!window.OfflineAudioContext||file.size>50*1024*1024)throw Error('Unavailable');
        const context=new OfflineAudioContext(1,1,44100);
        const buffer=await context.decodeAudioData(await file.arrayBuffer());
        if(current)setResult({file,probe:{status:'ready',buffer}});
      }catch{if(current)setResult({file,probe:{status:'unavailable'}});}
    }
    void decode();
    return()=>{current=false;};
  },[file]);
  return result?.file===file?result.probe:{status:'pending'} as PackProbe;
}
type WaveBuffer=Pick<AudioBuffer,'numberOfChannels'|'length'|'sampleRate'|'getChannelData'>;
export function PackWave({buffer,position=0,sourceStart=0,sourceLength,viewHeight=64,label='Audio waveform'}:{buffer:WaveBuffer;position?:number;sourceStart?:number;sourceLength?:number;viewHeight?:number;label?:string}){
  const line=useMemo(()=>{
    const stems=150, track=Array.from({length:buffer.numberOfChannels},(_,ch)=>buffer.getChannelData(ch));
    const origin=Math.max(0,Math.min(buffer.length-1,Math.floor(sourceStart*buffer.sampleRate)));
    const length=Math.max(1,Math.min(buffer.length-origin,sourceLength==null?buffer.length:Math.floor(sourceLength*buffer.sampleRate)));
    const windows=Array.from({length:stems},(_,index)=>{
      const start=origin+Math.floor(index*length/stems), end=origin+Math.floor((index+1)*length/stems);
      const step=Math.max(1,Math.floor((end-start)/128));
      let peak=0, sum=0, count=0;
      for(let i=start;i<end;i+=step)for(const channel of track){
        const level=Math.abs(channel[i]);
        peak=Math.max(peak,level);
        sum+=level*level;
        count++;
      }
      return .27*peak+.73*Math.sqrt(sum/Math.max(1,count));
    });
    const scale=Math.max(.012,[...windows].sort((a,b)=>a-b)[Math.floor(stems*.985)]);
    // The pack uses centered, round-capped two-unit strokes with four-unit
    // spacing. Heights are measured from the playback buffer, not a motif.
    return windows.map((level,index)=>{
      const normalized=Math.min(1,level/scale);
      const extent=(normalized<.005?.1:26.5*Math.pow(normalized,.80))*viewHeight/64;
      return 'M'+(index*4+2)+' '+(viewHeight/2-extent).toFixed(2)+'v'+(2*extent).toFixed(2);
    }).join('');
  },[buffer,sourceStart,sourceLength,viewHeight]);
  const playhead=Math.min(Math.max(0,position),1)*600;
  return <svg className="esl-pack-wave" viewBox={'0 0 600 '+viewHeight} preserveAspectRatio="none" role="img" aria-label={label}><path d={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>{playhead>0&&<line x1={playhead} x2={playhead} y1="2" y2={viewHeight-2} stroke="#ff803b" strokeWidth="1.25"/>}</svg>;
}
export function PackSource({file,probe,onRemove,onReplace}:{file:File;probe:PackProbe;onRemove:()=>void;onReplace:()=>void}){
  const audio=useRef<HTMLAudioElement>(null);
  const [url,setUrl]=useState('');
  const [playing,setPlaying]=useState(false);
  const [position,setPosition]=useState(0);
  const [error,setError]=useState(false);
  useEffect(()=>{
    const next=URL.createObjectURL(file);setUrl(next);setPosition(0);setPlaying(false);setError(false);
    return()=>URL.revokeObjectURL(next);
  },[file]);
  return <div className="esl-pack-staged">
    <div className="esl-pack-staged-row">
      <button className="esl-pack-audio-circle" type="button" aria-label={playing?'Pause source':'Play source'} disabled={probe.status!=='ready'||error} onClick={()=>{
        const element=audio.current;if(!element)return;
        if(!element.paused)element.pause();else void element.play().catch(()=>setError(true));
      }}><Glyph name={playing?'pause':'play'} size={20}/></button>
      <div><button type="button" className="esl-pack-source-name" title="Replace file" aria-label={'Replace file: '+file.name} onClick={onReplace}><strong>{file.name}</strong></button><small>{file.name.split('.').at(-1)?.toUpperCase()||'Audio'}{probe.status==='ready'?' · '+(probe.buffer.numberOfChannels===2?'Stereo':probe.buffer.numberOfChannels===1?'Mono':probe.buffer.numberOfChannels+' channels')+' · '+packTime(probe.buffer.duration):''}</small></div>
      <button className="esl-pack-settings" aria-label="Remove audio file" type="button" onClick={onRemove}><Glyph name="close" size={17}/></button>
    </div>
    {probe.status==='ready'&&<PackWave buffer={probe.buffer} position={position} viewHeight={52}/>}
    {error&&<p className="esl-pack-error" role="alert">This browser could not play the file preview.</p>}
    {url&&<audio ref={audio} src={url} preload="metadata" onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onEnded={()=>{setPlaying(false);setPosition(0);}} onTimeUpdate={e=>{const {duration,currentTime}=e.currentTarget;if(Number.isFinite(duration)&&duration>0)setPosition(currentTime/duration);}}/>}
  </div>;
}
export function PackDrop({label,onFiles,multiple=true,disabled=false,testId}:{label:string;onFiles:(files:File[])=>void;multiple?:boolean;disabled?:boolean;testId?:string}){
  const picker=useRef<HTMLInputElement>(null);
  const [drag,setDrag]=useState(false);
  return <>
    <input type="file" hidden ref={picker} data-testid={testId} aria-label={label} accept={PACK_AUDIO_TYPES} multiple={multiple} onChange={event=>{onFiles(Array.from(event.currentTarget.files??[]));event.currentTarget.value='';}}/>
    <button type="button" className="esl-pack-upload" disabled={disabled} data-dragging={drag} onClick={()=>picker.current?.click()}
      onDragOver={event=>{event.preventDefault();if(!disabled)setDrag(true);}} onDragLeave={()=>setDrag(false)}
      onDrop={event=>{event.preventDefault();setDrag(false);if(!disabled)onFiles(Array.from(event.dataTransfer.files));}}>
      <span className="esl-pack-upload-icon"><Glyph name="upload" size={28}/></span><strong>{label}</strong><span>Drop audio here, or tap to choose</span><small>WAV · MP3 · FLAC · AIFF</small>
    </button>
  </>;
}
export function PackNotice({title,children}:{title:string;children:React.ReactNode}){
  return <div className="esl-pack-notice" role="status"><Glyph name="info" size={20}/><div><strong>{title}</strong><p>{children}</p></div></div>;
}
export function PackRouteReview({files,onMix,onAlbum,onCancel}:{files:File[];onMix:()=>void;onAlbum:()=>void;onCancel:()=>void}){
  const first=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{first.current?.focus();},[]);
  const found=packRoles(files).map(item=>item.role);
  const stems=found.includes('Instrumental')||found.some(role=>role!=='Other');
  return <section className="esl-pack-route-stage" aria-labelledby="pack-route-title" onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();onCancel();}}}>
    <div className="esl-pack-route-dialog"><p className="esl-pack-eyebrow">ECHO SOUND LAB</p>
    <h2 id="pack-route-title" ref={first} tabIndex={-1}>How should ESL use these files?</h2>
    <p>{files.length} audio files were added.{stems?' Their names suggest separate audio sources.':''}</p>
    <PackNotice title={stems?'Suggested: Mix a Song':'Choose a destination'}>You decide where these files go. Nothing changes until you choose.</PackNotice>
    <div className="esl-pack-vactions"><button type="button" className="esl-pack-primary" onClick={onMix}>Open Mix a Song</button><button type="button" className="esl-pack-secondary" onClick={onAlbum}>Treat as an album</button><button type="button" className="esl-pack-quiet" onClick={onCancel}>Cancel import</button></div>
    </div>
  </section>;
}
