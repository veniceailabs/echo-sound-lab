import React,{useEffect,useRef,useState} from 'react';
import type {StarterBeatId,StarterBeatInfo} from '../../services/starterBeatCatalog';
import {STARTER_BEATS} from '../../services/starterBeatCatalog';
import type {TLTrack,TLClip} from '../../services/timelineProject';
import {PackHeading,PackProcessing,Glyph} from './PackEntry';
import {PACK_AUDIO_TYPES,PackNotice,PackWave,packTime} from './PackAudio';
import './PackMake.css';
const names = {
  play:'Play',pause:'Pause',record:'Record',
} as const;
export type MakeSessionGuard={locked:boolean;hasTakes:boolean};
type PickerProps={making:StarterBeatId|null;playing:StarterBeatId|null;importing:boolean;error:string|null;badFile:string|null;
  onPreview:(info:StarterBeatInfo)=>void;onBuild:(info:StarterBeatInfo)=>void;onFile:(event:React.ChangeEvent<HTMLInputElement>)=>void;onStop:()=>void;onDismiss:()=>void;building:boolean;};
export function PackMakePicker(p:PickerProps){
  const input=useRef<HTMLInputElement>(null);
  const working=Boolean(p.making)||p.importing;
  const active=STARTER_BEATS.find(item=>item.id===(p.playing||p.making));
  const title=p.badFile?'That beat could not be opened.':p.building?'Making your beat':p.playing?'Find your starting point':'Make a song';
  const subtitle=p.badFile?'Choose another file or start with a built-in beat.':p.building?(active?.name??'Your beat')+' is becoming a full-length instrumental.':p.playing?'Listen to the hook. Use the full beat when it feels right.':'Pick a beat, record your vocal, and finish your song.';
  const picker=<input ref={input} data-testid="creator-beat-input" type="file" accept={PACK_AUDIO_TYPES} hidden onChange={p.onFile}/>;
  return <div data-testid="pack-make-picker">
    {p.playing&&!p.building&&<button type="button" className="esl-pack-back" onClick={p.onStop}>← Back</button>}
    <PackHeading eyebrow="MAKE A SONG" title={title} subtitle={subtitle}/>
    {picker}
    {p.badFile?<div className="esl-pack-narrow esl-pack-vactions">
      <section className="esl-pack-mix-panel"><strong>We could not read this audio</strong><p role="alert">{p.error}</p><p>{p.badFile}</p></section>
      <button className="esl-pack-primary" type="button" disabled={working} onClick={()=>input.current?.click()}>Choose another beat file</button>
      <button className="esl-pack-secondary" type="button" onClick={p.onDismiss}>Browse starter beats</button>
    </div>:<div className="esl-pack-make-layout">
      <div className="esl-pack-vactions">
        {!p.playing&&!p.building&&<div className="esl-pack-make-heading"><div><h2>Pick a beat</h2><p>Made right here for you. Press play to hear one.</p></div><span className="esl-pack-make-badge">4 starters</span></div>}
        <section className="esl-pack-make-beats" aria-label="Starter beats">
          {STARTER_BEATS.map(info=><article key={info.id} className="esl-pack-make-beat" data-active={p.playing===info.id}>
            <button type="button" className="esl-pack-make-preview" disabled={working} onClick={()=>p.onPreview(info)} aria-label={p.playing===info.id?'Stop '+info.name+' preview':'Preview '+info.name} aria-pressed={p.playing===info.id}><Glyph name={p.playing===info.id?'pause':'play'} size={22}/></button>
            <div><strong>{info.name}</strong><small>{info.style} · {info.bpm} BPM</small><p>{info.feel}</p></div>
            <button type="button" className="esl-pack-secondary" disabled={working} onClick={()=>p.onBuild(info)} aria-label={'Use '+info.name}>{p.making===info.id?(p.building?'Making it…':'Loading…'):'Use this beat'}</button>
          </article>)}
        </section>
        {p.error&&<p role="alert" className="esl-pack-error">{p.error}</p>}
        {p.playing&&<PackNotice title={active?.name+' is previewing'}>Hear a short hook here. Use this beat to open its full arrangement.</PackNotice>}
        {p.building?<PackProcessing title="Building the arrangement" detail="The recording studio opens once the full beat is ready."/>:
          <section className="esl-pack-mix-panel esl-pack-make-own"><div><strong>Have your own beat?</strong><Glyph name="upload" size={20}/></div><p>A WAV or MP3 file works.</p><button type="button" className="esl-pack-secondary" disabled={working} onClick={()=>input.current?.click()}>{p.importing?'Reading your beat…':'Choose a beat file'}</button></section>}
      </div>
      <aside className="esl-pack-mix-panel esl-pack-make-steps">
        <p className="esl-pack-eyebrow">FROM IDEA TO SONG</p><h2>{p.building?'Keep this tab open.':'Make space for your voice.'}</h2>
        {p.building?<p>Your beat is made locally, then loaded into the recording studio.</p>:
          <><div><strong>Pick a beat</strong><p>Play a short hook, then use the full beat.</p></div><div><strong>Record your vocal</strong><p>Take your time. Add another take or another track.</p></div><div><strong>Finish and download</strong><p>Listen before and after. Keep the version you like.</p></div></>}
      </aside>
    </div>}
  </div>;
}

export type MakeCaptureProps={
  name:string;tempo:number|null|undefined;gridKnown:boolean;phase:'idle'|'opening'|'counting'|'recording'|'saving';ask:boolean;count:number|null;countLength:number;
  recordingClipStart:number|null;level:number;hot:boolean;countIn:boolean;click:boolean;
  error:string|null;message:string|null;length:number;playhead:number;playing:boolean;zoom:number;tracks:TLTrack[];selected:TLClip|null;canUndo:boolean;
  busy:string|null;stage:string|null;finished:{url:string;name:string}|null;result:{before:AudioBuffer;after:AudioBuffer;changes:string[]}|null;stale:boolean;
  compare:'before'|'after'|'record';comparePlaying:boolean;comparePosition:number;referenceBuffer:AudioBuffer|null;referenceTools:React.ReactNode;blindTools:React.ReactNode;
  onRecord:()=>void;onAnswer:(answer:'yes'|'no')=>void;onDismissAsk:()=>void;onRetryMic:()=>void;onBackMic:()=>void;onPlay:()=>void;onRewind:()=>void;onSeek:(value:number)=>void;
  onCount:()=>void;onClick:()=>void;onZoom:(value:number)=>void;onSelect:(id:string)=>void;onAdd:()=>void;onSplit:()=>void;onDelete:()=>void;onUndo:()=>void;
  onArm:(id:string)=>void;onMute:(id:string)=>void;onSolo:(id:string)=>void;onVolume:(id:string,value:number)=>void;onRemove:(id:string)=>void;
  onClip:(kind:'move'|'start'|'end',value:number)=>void;
  onFinish:(kind:'loud'|'streaming')=>void;onCompare:(side:'before'|'after'|'record')=>void;onComparePlay:()=>void;
  onReset:()=>void;
};
function MakeModal({label,title,onCancel,children}:{label:string;title:string;onCancel:()=>void;children:React.ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const item=dialog.current;item?.showModal();return()=>item?.close();},[]);
  return <dialog ref={dialog} aria-label={title} className="esl-pack-mix-dialog esl-pack-make-modal" onCancel={e=>{e.preventDefault();onCancel();}}>
    <p className="esl-pack-eyebrow">{label}</p><h2>{title}</h2>{children}
  </dialog>;
}
const s=(value:number)=>value.toFixed(2)+' s';
export function PackMakeCapture(p:MakeCaptureProps){
  const [change,setChange]=useState(false);
  const [resultOpen,setResultOpen]=useState(false);
  const [resultTab,setResultTab]=useState<'listen'|'reference'|'blind'>('listen');
  const [edit,setEdit]=useState(false);
  const [draft,setDraft]=useState('');
  const locked=p.phase!=='idle'||Boolean(p.busy);
  const hasTakes=p.tracks.some(t=>t.kind==='vocal'&&t.clips.length>0);
  const armed=p.tracks.find(t=>t.armed&&t.kind==='vocal');
  const track=p.tracks.find(t=>t.id===p.selected?.trackId)??armed;
  const finish=(kind:'loud'|'streaming')=>{setResultOpen(true);p.onFinish(kind);};
  const notice=p.message&&<p className="esl-pack-helper" role="status">{p.message}</p>;
  const canPlayFinish=hasTakes&&!locked;
  const finishCard=<section className="esl-pack-mix-panel esl-pack-make-finish"><p className="esl-pack-eyebrow">HAPPY WITH IT?</p><strong>Let’s finish your song.</strong><p>A loud finish, or a gentler version with more space.</p>
    <button type="button" className="esl-pack-primary" disabled={!canPlayFinish} onClick={()=>finish('loud')}>Finish my song</button>
    <button type="button" className="esl-pack-secondary" disabled={!canPlayFinish} onClick={()=>finish('streaming')}>Finish it softer</button>
    {p.result&&!p.stale&&<button type="button" className="esl-pack-secondary" onClick={()=>setResultOpen(true)}>Open result</button>}
    <button type="button" className="esl-pack-quiet" disabled={locked} onClick={()=>setChange(true)}>Use a different beat</button>
  </section>;
  if(p.error)return <div data-testid="pack-make-mic-error"><PackHeading eyebrow="MAKE A SONG" title="Let’s get your mic connected." subtitle="Your beat and any saved takes stay in this session."/>
    <div className="esl-pack-narrow esl-pack-vactions"><section className="esl-pack-mix-panel"><strong>Microphone not available</strong><p role="alert">{p.error}</p></section>
      <PackNotice title="Choose a microphone">Check your browser’s permissions and make sure your input is connected.</PackNotice>
      <div className="esl-pack-mix-export-buttons"><button type="button" className="esl-pack-primary" onClick={p.onRetryMic}>Try recording again</button><button type="button" className="esl-pack-secondary" onClick={p.onBackMic}>Return to studio</button></div>
    </div></div>;
  if(p.phase==='counting')return <div data-testid="pack-make-count-in"><PackHeading eyebrow="MAKE A SONG" title="Get ready" subtitle="Your recording starts after the count-in."/>
    <div className="esl-pack-narrow esl-pack-vactions"><section className="esl-pack-mix-panel esl-pack-make-count"><p className="esl-pack-eyebrow">{p.name}</p><strong>Your take starts in…</strong><div aria-live="polite">{Array.from({length:p.countLength},(_,i)=><span key={i} data-current={p.count===i+1} aria-hidden={p.count!==i+1}>{i+1}</span>)}</div><p>{armed?.name??'Vocal track'} armed · Count in on</p></section>
      <PackNotice title="The timeline is protected during a take">Rewind, split and track deletion are paused until recording ends.</PackNotice>
      <button type="button" className="esl-pack-secondary" onClick={p.onRecord}>Cancel count-in</button>
    </div></div>;
  if(p.busy)return <div data-testid="pack-make-finishing"><PackHeading eyebrow="MAKE A SONG" title="Finishing your song…" subtitle="The audio is being processed locally."/><PackProcessing title="Finishing the audio" detail="Your result appears when the audio is ready."/></div>;
  if(resultOpen&&p.result&&!p.stale){
    const buffer=p.compare==='before'?p.result.before:p.compare==='record'?p.referenceBuffer??p.result.after:p.result.after;
    function openTab(tab:'listen'|'reference'|'blind'){
      if(p.comparePlaying)p.onComparePlay();
      if(tab==='listen'&&p.compare==='record')p.onCompare('after');
      setResultTab(tab);
    }
    const playback=<section className="esl-pack-mix-panel"><strong>Hear the difference</strong>
        <div className="esl-pack-mix-export-buttons"><button type="button" className="esl-pack-secondary" aria-pressed={p.compare==='before'} onClick={()=>p.onCompare('before')}>A · Before</button><button type="button" className="esl-pack-secondary" aria-pressed={p.compare==='after'} onClick={()=>p.onCompare('after')}>B · After</button>{p.referenceBuffer&&resultTab==='reference'&&<button type="button" className="esl-pack-secondary" aria-pressed={p.compare==='record'} onClick={()=>p.onCompare('record')}>R · Reference</button>}</div>
        <PackWave buffer={buffer} viewHeight={90} position={p.comparePosition/buffer.duration} label={p.compare==='record'?'Reference waveform':'Finished song waveform'}/>
        <div className="esl-pack-time"><span>{packTime(p.comparePosition)}</span><span>{packTime(buffer.duration)}</span></div>
        <button type="button" className="esl-pack-secondary" onClick={p.onComparePlay}>{p.comparePlaying?'Pause result':'Play result'}</button>
    </section>;
    return <div data-testid={resultTab==='reference'?'pack-make-reference':resultTab==='blind'?'pack-make-blind':'pack-make-result'}>
      <button type="button" className="esl-pack-back" onClick={()=>{if(resultTab!=='listen')openTab('listen');else{if(p.comparePlaying)p.onComparePlay();setResultOpen(false);}}}>{resultTab==='listen'?'← Back to studio':'← Back to result'}</button>
      {resultTab==='blind'?p.blindTools:<>
        <PackHeading eyebrow="MAKE A SONG" title={resultTab==='reference'?'Compare with a record you love':'Your song is ready.'} subtitle={resultTab==='reference'?'Listen for the relationship, not just the louder version.':'Listen before and after at matched playback levels.'}/>
        <div className="esl-pack-make-layout"><div className="esl-pack-vactions">
          {resultTab==='reference'?p.referenceTools:null}
          {playback}
          {resultTab==='listen'&&<section className="esl-pack-mix-panel"><strong>What changed</strong>{p.result.changes.map((x,i)=><p key={i}>{x}</p>)}</section>}
        </div><aside className="esl-pack-vactions">
          {resultTab==='reference'?<PackNotice title="Kept on this device">The reference stays in this browser and is not included in your download.</PackNotice>:<section className="esl-pack-mix-panel"><strong>Take your song with you.</strong>{p.finished&&<a className="esl-pack-result-link" href={p.finished.url} download={p.finished.name}>Download your finished song</a>}</section>}
          {resultTab==='listen'&&<button type="button" className="esl-pack-secondary" onClick={()=>openTab('reference')}>Compare with a reference</button>}
          <button type="button" className="esl-pack-secondary" onClick={()=>openTab('blind')}>Open blind test</button>
        </aside></div>
      </>}
    </div>;
  }
  const viewport=Math.max(1,p.length);
  const editClip=p.selected;
  return <div data-testid="pack-make-studio">
    <PackHeading eyebrow="MAKE A SONG" title={edit?'Shape the take':hasTakes?'Your take is on the timeline':'Make a song'} subtitle={'Beat: '+p.name+(p.tempo&&p.gridKnown?' · '+p.tempo+' BPM':'')+'. '+(hasTakes?'Listen, edit, or record again.':'Press Record to add your vocal.')}/>
    {p.stale&&<PackNotice title="This finish is out of date">Your arrangement changed. Finish it again before downloading.</PackNotice>}
    <section className="esl-pack-studio-bar esl-pack-make-sticky" data-capturing={p.phase==='recording'} aria-label="Recording transport">
        <div className="esl-pack-pro-actions"><button type="button" className="esl-pack-secondary" disabled={locked} onClick={p.onRewind}>Rewind</button><button type="button" className="esl-pack-secondary" disabled={locked} onClick={p.onPlay}>{p.playing?names.pause:names.play}</button>
          <button type="button" className="esl-pack-primary" aria-pressed={p.phase==='recording'} disabled={p.phase==='opening'||p.phase==='saving'} onClick={p.onRecord}>{p.phase==='idle'?names.record:p.phase==='opening'?'Starting…':p.phase==='saving'?'Saving…':'Stop recording'}</button></div>
        <p className="esl-pack-make-time">{packTime(p.playhead)} <small>/ {packTime(p.length)}</small></p>
    </section>
    <section className="esl-pack-mix-panel esl-pack-make-transport" aria-label="Recording setup">
      <div className="esl-pack-make-options">
        <div><label><input type="checkbox" disabled={locked||!p.tempo} checked={p.countIn} onChange={p.onCount}/><span><strong>Count in</strong><small>Four beats before recording when tempo is available.</small></span></label>
        <label><input type="checkbox" disabled={locked||!p.gridKnown} checked={p.click} onChange={p.onClick}/><span><strong>Click</strong><small>{p.gridKnown?'Metronome · '+p.tempo+' BPM':'Available on starter beats'}</small></span></label></div>
        <div className="esl-pack-make-meter" data-signal-hot={p.hot}><strong>Mic level</strong><meter min={0} max={1} value={p.level} aria-label="Microphone level"/><p>{p.hot?'Too loud. Lower the input gain.':p.phase==='recording'?'Listening to the microphone.':'Microphone is not being monitored.'}</p></div>
      </div>
    </section>
    {p.phase==='recording'&&<PackNotice title={'Recording on '+(armed?.name??'Vocal')}>Stop recording to place the take on the timeline.</PackNotice>}
    <section className="esl-pack-mix-panel esl-pack-make-timeline">
      <div className="esl-pack-layout-head"><strong>Session timeline</strong><button type="button" className="esl-pack-secondary" disabled={locked} onClick={p.onAdd}>+ Add a vocal track</button></div>
      <label className="esl-pack-make-range">Playhead <input aria-label="Session playhead" type="range" min={0} max={viewport} step={.01} value={Math.min(p.playhead,viewport)} disabled={locked} onChange={e=>p.onSeek(Number(e.target.value))}/></label>
      <div className="esl-pack-layout-scroll" tabIndex={0} aria-label="Make a Song tracks">
        <div className="esl-pack-layout-grid esl-pack-make-lane-grid" style={{minWidth:Math.max(260,Math.min(2800,100+p.length*p.zoom))}}>
          <div className="esl-pack-layout-ruler"><small>Timeline</small><div>{Array.from({length:5},(_,i)=><span key={i}>{p.length<8?s(i*viewport/4):packTime(i*viewport/4)}</span>)}</div></div>
          {p.tracks.map(t=><div className="esl-pack-layout-lane" key={t.id}><div><strong className="esl-pack-make-track-name">{t.name}</strong>{t.armed&&<small className="esl-pack-make-badge is-armed">Armed</small>}</div><div className="esl-pack-layout-spans">
            {t.clips.map((clip,i)=><button type="button" disabled={locked} data-vocal={t.kind==='vocal'} aria-pressed={p.selected?.id===clip.id} aria-label={t.kind==='vocal'?t.name+' take '+(i+1):'Beat clip'} key={clip.id} onClick={()=>p.onSelect(clip.id)} style={{left:(100*clip.start/viewport)+'%',width:(100*clip.duration/viewport)+'%'}}><PackWave viewHeight={30} buffer={clip.buffer} sourceStart={clip.offset} sourceLength={clip.duration} label={t.name+' waveform'}/></button>)}
            {!t.clips.length&&<small>{p.phase==='recording'&&t.armed?'Recording…':'No takes yet'}</small>}
            <i className="esl-pro-playhead" aria-hidden="true" style={{left:(100*Math.min(viewport,p.playhead)/viewport)+'%'}}/>
          </div></div>)}
        </div>
      </div>
      <div className="esl-pack-mix-export-buttons"><button type="button" className="esl-pack-secondary" disabled={locked||!p.selected} onClick={p.onSplit}>Split</button><button type="button" className="esl-pack-secondary" disabled={locked||!p.selected} onClick={p.onDelete}>Delete clip</button><button type="button" className="esl-pack-secondary" disabled={locked||!p.canUndo} onClick={p.onUndo}>Undo</button>
        <button type="button" className="esl-pack-quiet" disabled={locked||!p.selected} onClick={()=>{setDraft(String(p.selected?.start??0));setEdit(!edit);}}>{edit?'Done editing':'Edit a clip'}</button></div>
    </section>
    {edit&&editClip&&<section className="esl-pack-mix-panel esl-pack-pro-form"><strong>Selected clip</strong><p>Starts at {s(editClip.start)} · Length {s(editClip.duration)}</p>
      <label>Move start to (seconds)<input type="number" min={0} step={.05} value={draft} disabled={locked} onChange={e=>setDraft(e.target.value)}/></label>
      <div className="esl-pack-mix-export-buttons"><button type="button" className="esl-pack-secondary" disabled={locked||!draft||!Number.isFinite(+draft)||+draft<0||+draft>p.length+60} onClick={()=>p.onClip('move',+draft)}>Move clip</button><button type="button" className="esl-pack-secondary" disabled={locked||editClip.duration<=.12} onClick={()=>p.onClip('start',editClip.start+.1)}>Trim start 0.1s</button><button type="button" className="esl-pack-secondary" disabled={locked||editClip.duration<=.12} onClick={()=>p.onClip('end',editClip.start+editClip.duration-.1)}>Trim end 0.1s</button></div>
    </section>}
    <div className="esl-pack-make-layout esl-pack-mix-next">
      <section className="esl-pack-mix-panel esl-pack-pro-form"><strong>{track?.name??'Vocal track'}</strong>
        <div className="esl-pack-pro-actions">{p.tracks.filter(t=>t.kind==='vocal').map(t=><button type="button" key={t.id} className="esl-pack-secondary" aria-pressed={t.armed} disabled={locked} onClick={()=>p.onArm(t.id)}>Arm {t.name}</button>)}</div>
        {track&&<><div className="esl-pack-pro-actions"><button className="esl-pack-secondary" type="button" aria-pressed={track.muted} disabled={locked} onClick={()=>p.onMute(track.id)}>Mute track</button><button className="esl-pack-secondary" type="button" aria-pressed={track.solo} disabled={locked} onClick={()=>p.onSolo(track.id)}>Solo track</button>{track.kind==='vocal'&&<button className="esl-pack-quiet" type="button" disabled={locked} onClick={()=>{if(!track.clips.length||window.confirm('Remove this track and its takes from the session?'))p.onRemove(track.id);}}>Remove track</button>}</div>
        <label>Volume · {Math.round(track.volume*100)}%<input aria-label="Track volume" type="range" min={0} max={1.5} step={.01} value={track.volume} disabled={locked} onChange={e=>p.onVolume(track.id,Number(e.target.value))}/></label></>}
        <label>Timeline zoom<input aria-label="Timeline zoom" type="range" min={8} max={200} value={p.zoom} disabled={locked} onChange={e=>p.onZoom(Number(e.target.value))}/></label>
      </section>
      {locked?<PackNotice title="Focus on the take">Track and timeline editing is locked during capture.</PackNotice>:finishCard}
    </div>
    {notice}
    {p.ask&&<MakeModal label="ECHO SOUND LAB" title="Headphones on?" onCancel={p.onDismissAsk}>
      <p>Headphones keep the beat out of your microphone. You can record without them if you need to.</p><div className="esl-pack-vactions"><button type="button" autoFocus className="esl-pack-primary" onClick={()=>p.onAnswer('yes')}>I have headphones on</button><button type="button" className="esl-pack-secondary" onClick={()=>p.onAnswer('no')}>Record without them</button><button type="button" className="esl-pack-quiet" onClick={p.onDismissAsk}>Not yet</button></div>
    </MakeModal>}
    {change&&<MakeModal label="MAKE A SONG" title="Change the beat?" onCancel={()=>setChange(false)}>
      <p>{hasTakes?'Choosing another beat clears the takes in this session. Download a finished song first if you want to keep it.':'Changing the beat starts a new session.'}</p><div className="esl-pack-vactions"><button type="button" autoFocus className="esl-pack-primary" onClick={()=>setChange(false)}>Keep working</button>{hasTakes&&<button className="esl-pack-secondary" type="button" onClick={()=>{setChange(false);finish('loud');}}>Finish this song first</button>}<button type="button" className="esl-pack-mix-danger" onClick={p.onReset}>{hasTakes?'Discard takes and choose a beat':'Choose another beat'}</button></div>
    </MakeModal>}
  </div>;
}
