import React,{useEffect,useState} from 'react';
import JSZip from 'jszip';
import type {AlbumTrackMeta} from '../AlbumSequencerPanel';
import {albumExportService} from '../../services/albumExportService';
import {Glyph,PackHeading,PackShell,type PackWorkspace} from './PackEntry';
import {PackNotice,packTime} from './PackAudio';

type Phase='sequence'|'review'|'deliver';
type Decoded={buffer:AudioBuffer;rms:number|null;peak:number|null};
const trackTitle=(name:string)=>name.replace(/\.[^.]+$/,'').replace(/["\r\n]/g,' ').trim()||'Untitled';
const db=(n:number)=>n>0?20*Math.log10(n):null;
function sourceMetrics(buffer:AudioBuffer){
  let peak=0,sum=0,count=0;
  for(let ch=0;ch<buffer.numberOfChannels;ch++){
    const data=buffer.getChannelData(ch);
    for(let i=0;i<data.length;i++){const n=data[i];peak=Math.max(peak,Math.abs(n));sum+=n*n;}
    count+=data.length;
  }
  return {rms:db(Math.sqrt(sum/Math.max(1,count))),peak:db(peak)};
}
const numeric=(n:number|null)=>Number.isFinite(n)?Number(n).toFixed(1)+' dBFS':'Silence';
function loadSource(file:File){
  const ctx=new OfflineAudioContext(2,1,44100);
  return file.arrayBuffer().then(bytes=>ctx.decodeAudioData(bytes));
}
export function PackAlbum({files,onExit,onNavigate,onSettings}:{files:File[];onExit:()=>void;onNavigate:(workspace:PackWorkspace)=>void;onSettings:()=>void}){
  const [phase,setPhase]=useState<Phase>('sequence');
  const [tracks,setTracks]=useState<AlbumTrackMeta[]>(()=>files.map((file,i)=>({id:'album-source-'+i,file,title:trackTitle(file.name),artist:'',isrc:'',gapSeconds:0})));
  const [decoded,setDecoded]=useState<Record<string,Decoded>>({});
  const [busy,setBusy]=useState<'analysis'|'archive'|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [zip,setZip]=useState<Blob|null>(null);
  const [url,setUrl]=useState('');
  const [edited,setEdited]=useState(false);
  useEffect(()=>{
    if(!zip){setUrl('');return;}
    const address=URL.createObjectURL(zip);setUrl(address);
    return()=>URL.revokeObjectURL(address);
  },[zip]);
  const title='Your album';
  function leave(workspace?:PackWorkspace){
    if(busy)return;
    if((edited||zip)&&!window.confirm('Leave Album Mode? Unsaved sequence changes and the prepared archive will not be kept here.'))return;
    if(workspace)onNavigate(workspace);else onExit();
  }
  function move(index:number,direction:-1|1){
    const target=index+direction;
    if(target<0||target>=tracks.length)return;
    setTracks(current=>{
      const next=[...current];
      [next[index],next[target]]=[next[target],next[index]];
      return next;
    });
    setEdited(true);setZip(null);
  }
  async function analyze(){
    if(busy||!tracks.length)return;
    setPhase('review');setBusy('analysis');setError(null);
    const mapped:Record<string,Decoded>={};
    let unreadable:string|null=null;
    try{
      for(const t of tracks){
        unreadable=t.title;
        const buffer=await loadSource(t.file);
        mapped[t.id]={buffer,...sourceMetrics(buffer)};
      }
      setDecoded(mapped);
    }catch{
      setDecoded(mapped);
      setError((unreadable||'A track')+' could not be decoded. No album archive has been prepared.');
    }finally{setBusy(null);}
  }
  async function prepare(){
    if(busy||tracks.some(t=>!decoded[t.id]))return;
    setBusy('archive');setError(null);setZip(null);
    try{
      const archive=await albumExportService.generateDdpPrepZip(title,'',tracks,tracks.map(t=>decoded[t.id].buffer));
      if(!archive.size)throw Error('Archive is empty');
      const folder=await JSZip.loadAsync(await archive.arrayBuffer());
      const expected=tracks.map((t,i)=>(i+1).toString().padStart(2,'0')+'_'+t.title.replace(/[^a-zA-Z0-9]/g,'_')+'.wav');
      if(![...expected,'ESL_Master.cue','DDP_INFO.txt'].every(name=>folder.file(name)))throw Error('Archive contents are incomplete');
      setZip(archive);
    }catch{
      setError('The archive could not be prepared. The sequence and your source files are still available.');
    }finally{setBusy(null);}
  }
  const sequence=phase==='sequence',review=phase==='review',delivery=phase==='deliver';
  const decodedCount=tracks.filter(t=>Boolean(decoded[t.id])).length;
  const orderedDb=tracks.flatMap(t=>{const n=decoded[t.id]?.rms;return typeof n==='number'?[n]:[];});
  const gap=orderedDb.length>=2?Math.max(...orderedDb)-Math.min(...orderedDb):null;
  return <PackShell current="SINGLE" context="Album Mode" screen={sequence?'A01 Album sequence':review?'A02 Album review':'A03 Album delivery'} onNavigate={leave} onSettings={onSettings} onExit={()=>leave()}>
    <button type="button" className="esl-pack-back" disabled={Boolean(busy)} onClick={()=>sequence?leave():setPhase(review?'sequence':'review')}>← Back</button>
    <PackHeading eyebrow="ALBUM MODE" title={sequence?'Put the songs in order.':review?'Review album cohesion':'Album delivery'} subtitle={sequence?'Keep a consistent journey from the first track to the last.':review?'Review the decoded source tracks before preparing the archive.':'Review the archive contents before downloading.'}/>
    <div className="esl-pack-tabs" role="group" aria-label="Album steps">
      {([['sequence','1 · Sequence'],['review','2 · Fix Queue'],['deliver','3 · Deliver']] as const).map(([id,name])=><button type="button" key={id} aria-pressed={phase===id} disabled={Boolean(busy)||(id==='review'&&decodedCount!==tracks.length)||(id==='deliver'&&decodedCount!==tracks.length)} onClick={()=>setPhase(id)}>{name}</button>)}
    </div>
    {sequence&&<div data-testid="pack-album-sequence">
      <div className="esl-pack-roles">{tracks.map((track,i)=><div className="esl-pack-album-row" key={track.id}>
        <span>{String(i+1).padStart(2,'0')}</span><div><strong>{track.title}</strong><small>{track.file.name.split('.').at(-1)?.toUpperCase()} · {decoded[track.id]?packTime(decoded[track.id].buffer.duration):'Source file'}</small></div>
        <button className="esl-pack-quiet" type="button" aria-label={'Move '+track.title+' up'} disabled={i===0} onClick={()=>move(i,-1)}>Move up</button>
        <button className="esl-pack-quiet" type="button" aria-label={'Move '+track.title+' down'} disabled={i===tracks.length-1} onClick={()=>move(i,1)}>Move down</button>
      </div>)}</div>
      <button type="button" className="esl-pack-primary esl-pack-with-gap" onClick={()=>void analyze()}>Continue to Fix Queue</button>
    </div>}
    {review&&<div data-testid="pack-album-review" className="esl-pack-vactions">
      {busy==='analysis'&&<div className="esl-pack-stage-panel" role="status"><progress aria-label="Reading album audio"/><p>Reading the selected source files…</p></div>}
      {Object.keys(decoded).length>0&&<section className="esl-pack-export-card">
        <h2>Source level comparison</h2>
        <dl>{tracks.map(t=><div key={t.id}><dt>{t.title}</dt><dd>{decoded[t.id]?'RMS '+numeric(decoded[t.id].rms)+' · Peak '+numeric(decoded[t.id].peak):'Unavailable'}</dd></div>)}</dl>
      </section>}
      {gap!==null&&<PackNotice title="Level difference">{gap.toFixed(1)} dB RMS between the quietest and loudest measured source tracks. This is a relative level check, not a listening verdict.</PackNotice>}
      <PackNotice title="No automatic mastering">No track has been altered. Stereo translation and album mastering have not been verified here.</PackNotice>
      {!busy&&<div className="esl-pack-master-actions"><button type="button" className="esl-pack-primary" disabled={decodedCount!==tracks.length} onClick={()=>{setError(null);setPhase('deliver');}}>Review delivery</button><button type="button" className="esl-pack-secondary" onClick={()=>setPhase('sequence')}>Back to sequence</button></div>}
    </div>}
    {delivery&&<div data-testid="pack-album-delivery" className="esl-pack-export-card">
      <Glyph name="file" size={32}/><h2>Your album package</h2>
      <dl><div><dt>Audio</dt><dd>{tracks.length} WAVs converted from the selected originals</dd></div>
      <div><dt>Sequence</dt><dd>CUE sheet in your selected order</dd></div><div><dt>Preparation</dt><dd>DDP preparation notes, not a finished disc image</dd></div></dl>
      {busy==='archive'&&<div role="status" className="esl-pack-master-actions"><progress aria-label="Preparing album archive"/><span>Encoding the files and checking the ZIP…</span></div>}
      {zip&&url?<a className="esl-pack-primary esl-pack-file-link esl-pack-with-gap" href={url} download="ESL-Album-Prep.zip">Download album archive</a>:<button type="button" className="esl-pack-primary esl-pack-with-gap" disabled={Boolean(busy)||decodedCount!==tracks.length} onClick={()=>void prepare()}>Prepare album archive</button>}
    </div>}
    {error&&<p className="esl-pack-error" role="alert">{error}</p>}
  </PackShell>;
}
