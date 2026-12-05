import React,{useEffect,useRef,useState} from 'react';
import type {Stem} from '../../types';
import type {LocalStemMixAnalysis} from '../../services/localStemMixAnalysisService';
import {Glyph,PackHeading,PackProcessing} from './PackEntry';
import {PackWave,PackNotice,packTime} from './PackAudio';
import {PackMixTimingView,type PackMixTiming} from './PackMixTiming';
type Channel={gain:number;pan:number;muted:boolean;solo:boolean};
type Move={id:string;db:number};
type Page='overview'|'detail'|'diagnostics'|'record'|'finish'|'download'|'timeline'|'takes';
type Props={
  stems:Stem[]; channels:Record<string,Channel>; seconds:number; playing:boolean; soloSource:string|null;
  onPlay:()=>void;onPlayTrack:(id:string)=>void;onMute:(id:string)=>void;onSolo:(id:string)=>void;
  onGain:(id:string,gain:number)=>void;onPan:(id:string,pan:number)=>void;onRemove:(id:string)=>void;onRename:(id:string,name:string)=>void;
  onCheck:()=>void;onApplyMoves:(moves:Move[])=>void;onRecord:()=>Promise<void>;onFinish:(target:'loud'|'streaming')=>void;
  onDownload:(format:'wav'|'mp3')=>Promise<void>;
  isRecording:boolean;inputLevel:number;busy:boolean;status:string|null;finished:{url:string;name:string}|null;
  analysis:LocalStemMixAnalysis|null; timing:PackMixTiming;
  needsAudio:boolean;onCancelAudio:()=>void;onResume:()=>Promise<void>;
};
function channelTitle(stem:Stem){
  const type=stem.type.toLowerCase();
  return type.includes('lead')?'Lead vocal':type.includes('double')?'Double':type.includes('backing')?'Backing vocal':type.includes('drum')||type.includes('beat')?'Instrumental':type.includes('voc')?'Vocal':'Other';
}
function MixModal({eyebrow,title,onBack,children}:{eyebrow:string;title:string;onBack:()=>void;children:React.ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const element=dialog.current;element?.showModal();return()=>{element?.close();};},[]);
  return <dialog ref={dialog} className="esl-pack-mix-dialog" aria-labelledby="esl-mix-modal-title" onCancel={e=>{e.preventDefault();onBack();}}>
    <p className="esl-pack-eyebrow">{eyebrow}</p><h2 id="esl-mix-modal-title">{title}</h2>{children}
  </dialog>;
}
export function PackMixReady(p:Props){
  const [page,setPage]=useState<Page>('overview');
  const view=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(page==='overview')return;
    const heading=view.current?.querySelector('h1');
    heading?.setAttribute('tabindex','-1');
    heading?.focus({preventScroll:true});
    view.current?.scrollIntoView({block:'start'});
  },[page]);
  const [detailId,setDetailId]=useState('');
  const [draft,setDraft]=useState('');
  const [remove,setRemove]=useState<Stem|null>(null);
  const [selected,setSelected]=useState<Set<string>>(()=>new Set());
  const [recordPending,setRecordPending]=useState(false);
  const [elapsed,setElapsed]=useState(0);
  const [target,setTarget]=useState<'loud'|'streaming'>('loud');
  const [op,setOp]=useState<'finish'|'wav'|'mp3'>('finish');
  const detail=p.stems.find(stem=>stem.id===detailId);
  const channels=(stem:Stem)=>({gain:1,pan:0,muted:false,solo:false,...p.channels[stem.id]});
  const back=()=>setPage('overview');
  const openTrack=(stem:Stem)=>{setDetailId(stem.id);setDraft(stem.name);setPage('detail');};
  const openDiagnostics=()=>{setSelected(new Set());p.onCheck();setPage('diagnostics');};
  const beginFinish=(next:'loud'|'streaming')=>{setTarget(next);setOp('finish');setPage('finish');p.onFinish(next);};
  const download=(format:'wav'|'mp3')=>{setOp(format);void p.onDownload(format);};
  const failure=p.status?.startsWith('Mix export failed:')?p.status:null;
  useEffect(()=>{
    if(!p.isRecording)return;
    const start=Date.now();
    const timer=setInterval(()=>setElapsed((Date.now()-start)/1000),200);
    return()=>clearInterval(timer);
  },[p.isRecording]);
  const record=async()=>{
    setRecordPending(true);
    try{setElapsed(0);await p.onRecord();}
    finally{setRecordPending(false);}
  };
  const controls=(stem:Stem,channel:Channel)=><>
    <div className="esl-pack-track-controls"><button type="button" className="esl-pack-audio-circle" onClick={()=>p.onPlayTrack(stem.id)} aria-label={(p.soloSource===stem.id?'Stop ':'Play ')+stem.name}><Glyph name={p.soloSource===stem.id?'pause':'play'} size={18}/></button><button type="button" aria-pressed={channel.muted} onClick={()=>p.onMute(stem.id)}>Mute</button><button type="button" aria-pressed={channel.solo} onClick={()=>p.onSolo(stem.id)}>Solo</button></div>
    <label>Volume <output>{Math.round(channel.gain*100)}%</output><input type="range" aria-label={'Volume for '+stem.name} min={0} max={2} step={.01} value={channel.gain} onChange={e=>p.onGain(stem.id,Number(e.target.value))}/></label>
    <label>Pan <output>{Math.round(channel.pan*100)}</output><input type="range" aria-label={'Pan for '+stem.name} min={-1} max={1} step={.01} value={channel.pan} onChange={e=>p.onPan(stem.id,Number(e.target.value))}/></label>
  </>;
  const backButton=<button type="button" className="esl-pack-back" onClick={back} disabled={p.isRecording||recordPending||p.busy}>‹ Back</button>;
  const moveList=p.analysis?.stemSuggestions.flatMap((move,index)=>Number.isFinite(move.suggestedVolumeDb)
    ?[{key:move.stemId+':'+index,id:move.stemId,db:move.suggestedVolumeDb!,reason:move.reasoning}]:[])??[];
  const picked=moveList.filter(move=>selected.has(move.key));
  return <div ref={view} data-testid="pack-mix-ready" className="esl-pack-mix-views">
    {page==='takes'||page==='timeline'?<>{backButton}<PackMixTimingView view={page} stems={p.stems} channels={p.channels} onMute={p.onMute} onSolo={p.onSolo} timing={p.timing} onTakes={()=>setPage('takes')} onTimeline={()=>setPage('timeline')} onRecord={()=>setPage('record')}/>{p.status?.startsWith('Could not add')&&<p role="alert" className="esl-pack-error">{p.status}</p>}</>:page==='detail'&&detail?<>{backButton}<PackHeading eyebrow="FILE DETAIL" title={detail.name} subtitle="A closer view of this source."/>
      <div className="esl-pack-mix-detail-grid">
        <section className="esl-pack-mix-track esl-pack-mix-panel">
          <label className="esl-pack-mix-name-label">Track name<input value={draft} maxLength={150} onChange={e=>setDraft(e.target.value)}/></label>
          <PackWave buffer={detail.buffer} viewHeight={80}/>{controls(detail,channels(detail))}
        </section>
        <aside className="esl-pack-mix-panel"><strong>Quick notes</strong><p>{channelTitle(detail)} · {packTime(detail.buffer.duration)} · {detail.buffer.numberOfChannels===1?'Mono':detail.buffer.numberOfChannels===2?'Stereo':detail.buffer.numberOfChannels+' channels'}</p><p>These controls change the mix, not the original file.</p></aside>
        <div className="esl-pack-vactions">
          <button className="esl-pack-primary" type="button" disabled={!draft.trim()} onClick={()=>{p.onRename(detail.id,draft.trim());back();}}>Save track name</button>
          <button className="esl-pack-quiet" type="button" onClick={()=>setRemove(detail)}>Remove this file</button>
        </div>
      </div>
    </>:page==='diagnostics'?<>{backButton}<PackHeading eyebrow="CHECK MY FILES" title="Check my files" subtitle="Review suggested volume changes before applying them."/>
      <section className="esl-pack-mix-panel"><strong>Suggested adjustments</strong>
        {moveList.length?moveList.map(move=><label className="esl-pack-mix-suggestion" key={move.key}><span><b>{p.stems.find(stem=>stem.id===move.id)?.name??'Track'} · {move.db>0?'+':''}{move.db.toFixed(1)} dB</b><small>{move.reason}</small></span><input type="checkbox" role="switch" checked={selected.has(move.key)} onChange={e=>{const checked=e.target.checked;setSelected(value=>{const next=new Set(value);if(checked)next.add(move.key);else next.delete(move.key);return next;});}}/></label>):<p>{p.analysis?'No level moves were suggested for these settings.':'Diagnostics did not return a result.'}</p>}
        {p.analysis?.conflicts.map((note,index)=><p key={'conflict'+index}>{note}</p>)}{p.analysis?.masterSuggestions.map((note,index)=><p key={'master'+index}>{note}</p>)}
      </section>
      <div className="esl-pack-vactions esl-pack-mix-next"><button className="esl-pack-secondary" type="button" disabled={!picked.length} onClick={()=>{p.onApplyMoves(picked);setSelected(new Set());back();}}>Apply selected level moves</button><PackNotice title="Confirm what changes">Only selected volume moves change the mix. Source files stay untouched.</PackNotice><button className="esl-pack-secondary" type="button" onClick={back}>Return to mixing</button></div>
    </>:page==='record'?<>{backButton}<PackHeading eyebrow="MIX A SONG" title="Record a vocal" subtitle="Add a new take to this mix."/>
      <section className="esl-pack-mix-record esl-pack-mix-panel" aria-label="Recording controls">
        <i data-recording={p.isRecording}/><strong>{p.isRecording?'Recording your take':recordPending?'Waiting for microphone…':'Ready to record'}</strong>
        <b>{packTime(elapsed)}</b><meter min={0} max={1} value={p.isRecording?Math.max(0,Math.min(1,p.inputLevel)):0} aria-label="Microphone input level"/>
        <button className="esl-pack-primary" type="button" disabled={recordPending} onClick={()=>void record()}>{p.isRecording?'Stop recording':'Start recording'}</button>
        {p.status&&<p role="status">{p.status}</p>}
      </section>
      <div className="esl-pack-mix-next"><PackNotice title="Permission first">Microphone access is requested when you start. Use headphones to keep the backing track out of your mic.</PackNotice></div>
    </>:page==='finish'||page==='download'?<>
      {backButton}
      {failure?<><PackHeading eyebrow="RECOVERY" title="Mixing hit a problem." subtitle="The mix workspace stays open with its available tracks."/>
        <section className="esl-pack-mix-panel"><strong>Audio operation interrupted</strong><details><summary>Technical details</summary><p role="alert">{failure}</p></details></section>
        <div className="esl-pack-mix-export-buttons"><button type="button" className="esl-pack-primary" disabled={p.busy} onClick={()=>op==='finish'?beginFinish(target):download(op)}>Try again</button><button className="esl-pack-secondary" type="button" onClick={back}>Return to mixing</button>{p.finished&&<a className="esl-pack-result-link" href={p.finished.url} download={p.finished.name}>Download last finished WAV</a>}</div>
      </>:page==='finish'&&!p.finished?<><PackHeading eyebrow="MIX A SONG" title="Finishing your song…" subtitle="Balance the files, then prepare the finished mix."/>
        <PackProcessing title="Processing and encoding your mix" detail="The download appears when the finished audio is ready."/>
      </>:<><PackHeading eyebrow="MIX A SONG" title="Take your song with you." subtitle="Choose the finished version or export your current balance."/>
        <div className="esl-pack-mix-export-grid">
          {p.finished&&<section className="esl-pack-mix-panel"><p className="esl-pack-eyebrow">FINISHED VERSION</p><strong>Your finished song</strong><p>{target==='loud'?'Mixed and mastered to the louder setting.':'Mixed and mastered to the softer setting.'}</p><a className="esl-pack-result-link" href={p.finished.url} download={p.finished.name}>Download your finished song</a></section>}
          <section className="esl-pack-mix-panel"><p className="esl-pack-eyebrow">CURRENT BALANCE</p><strong>Download as is</strong><p>Export the current mix with peak headroom, without mastering.</p><div className="esl-pack-mix-export-buttons"><button className="esl-pack-secondary" type="button" disabled={p.busy} onClick={()=>download('wav')}>WAV</button><button className="esl-pack-secondary" type="button" disabled={p.busy} onClick={()=>download('mp3')}>MP3</button></div></section>
        </div>
        <div className="esl-pack-mix-next"><PackNotice title="Two ways to leave with a mix">The finished song and current balance options are separate.</PackNotice></div>
        {p.busy?<PackProcessing title={'Encoding your '+op.toUpperCase()} detail="Your download will start when the file is ready."/>:p.status&&<p className="esl-pack-helper" role="status">{p.status}</p>}
      </>}
    </>:<>
      <PackHeading eyebrow="MIX A SONG" title="Mix your song" subtitle={p.stems.length+' '+(p.stems.length===1?'file':'files')+' added'}/>
      <div className="esl-pack-align"><Glyph name="sliders"/><div><strong>Track timing</strong><p>Review your sources before you finish.</p></div><button type="button" className="esl-pack-quiet" onClick={()=>setPage('timeline')}>Review timing</button></div>
      <div className="esl-pack-mix-stats"><div><small>Your song</small><strong>{p.stems.length} files</strong><p>{packTime(p.seconds)} session duration</p></div><div><small>Levels</small><strong>Review</strong><p>Balance every source</p></div><div><small>File check</small><strong>{p.analysis?'Reviewed':'Not run'}</strong><p>Run a local check</p></div></div>
      <div className="esl-pack-mix-tracks">
        {p.stems.map(stem=><article className="esl-pack-mix-track" key={stem.id}>
          <div className="esl-pack-track-name"><button type="button" className="esl-pack-mix-track-link" onClick={()=>openTrack(stem)}><strong>{stem.name}</strong><small>{channelTitle(stem)}</small></button><button type="button" className="esl-pack-settings" aria-label={'Remove '+stem.name} onClick={()=>setRemove(stem)}><Glyph name="close" size={16}/></button></div>
          <PackWave buffer={stem.buffer} viewHeight={45}/>{controls(stem,channels(stem))}
        </article>)}
      </div>
      <div className="esl-pack-mix-dock">
        <div><button type="button" className="esl-pack-secondary" onClick={openDiagnostics}>Check my files</button><button type="button" className="esl-pack-secondary" onClick={()=>setPage('record')}>Record a vocal</button></div>
        <div><button type="button" className="esl-pack-primary" disabled={p.busy} onClick={()=>beginFinish('loud')}>Finish my song</button><button type="button" className="esl-pack-secondary" disabled={p.busy} onClick={()=>beginFinish('streaming')}>Finish it softer</button><button type="button" className="esl-pack-quiet" onClick={()=>setPage('download')}>Download options</button></div>
        {p.status&&<p className="esl-pack-helper" role="status">{p.status}</p>}
      </div>
      <div className="esl-pack-studio-bar esl-pack-mix-transport" role="group" aria-label="Mix playback">
        <button type="button" className="esl-pack-audio-circle esl-pack-live-play" aria-label={p.playing?'Stop':'Play'} onClick={p.onPlay}><Glyph name={p.playing?'pause':'play'}/></button>
        <div className="esl-pack-studio-caption"><strong>{p.playing?'Playing the mix':'Mix playback'}</strong>{p.stems.length} {p.stems.length===1?'track':'tracks'}</div>
        <p className="esl-pack-make-time">{packTime(p.seconds)} <small>total</small></p>
      </div>
    </>}
    {remove&&<MixModal eyebrow="TRACK ACTION" title={channelTitle(remove).includes('vocal')?'Remove this vocal?':'Remove this file?'} onBack={()=>setRemove(null)}>
      <p className="esl-pack-mix-remove-name">{remove.name}</p><p>The track disappears from this mix. The original file is not deleted.</p>
      <div className="esl-pack-vactions"><button type="button" autoFocus className="esl-pack-secondary" onClick={()=>setRemove(null)}>Keep file</button><button type="button" className="esl-pack-mix-danger" onClick={()=>{p.onRemove(remove.id);setRemove(null);back();}}>Remove from mix</button></div>
    </MixModal>}
    {p.needsAudio&&!remove&&<MixModal eyebrow="AUDIO PERMISSION" title="Tap to enable playback" onBack={p.onCancelAudio}>
      <p>Your browser paused audio. Choose Enable Audio to resume it.</p><div className="esl-pack-vactions"><button type="button" autoFocus className="esl-pack-secondary" onClick={()=>void p.onResume()}>Enable Audio</button><button type="button" className="esl-pack-secondary" onClick={p.onCancelAudio}>Back to mix</button></div>
    </MixModal>}
  </div>;
}
