import React,{useEffect,useMemo,useRef,useState} from 'react';
import type {AudioMetrics,EchoReport} from '../../types';
import {audioEngine} from '../../services/audioEngine';
import {mixCombinerService,type MixdownReport} from '../../services/mixCombinerService';
import {analyzeMastering} from '../../services/masteringAnalyzer';
import {buildSessionBenchmarkPlan,type SessionBenchmarkPlan} from '../../services/sessionBenchmarkService';
import {buildSessionScaleProfile} from '../../services/sessionScaleService';
import {measureForCompare} from '../../services/recordProfileClient';
import {ENGINEER_PROFILES,styleMatchingEngine,type MixAnalysisResult} from '../../services/engineerStyleEngine';
import type {RecordProfile} from '../../services/recordCompare';
import {PackHeading} from './PackEntry';
import {PackDrop,PackNotice,PackSource,isPackAudio,packTime,usePackAudioProbe} from './PackAudio';
import {localRecipes} from './PackGenre';
import type {PackVersions} from './PackProVersions';
import type {PackProTimeline} from './PackPro';
import './PackOfflineTools.css';

export type OfflineView='combine'|'styles'|'report'|'benchmark'|'engine'|'advanced'|'collaboration'|'presets';
type Props={key?:React.Key;view:OfflineView;name:string;source:AudioBuffer;result:AudioBuffer|null;appliedRecipe:string|null;timeline:PackProTimeline;versions:PackVersions;
 available:ReadonlySet<string>;busy:boolean;recipeWorking:boolean;recipeError:string|null;
 onApply:(recipe:string)=>void;onDelivery:()=>void;onRack:()=>void;onDiagnostics:()=>void;onHistory:()=>void};
type ReportView={finding:EchoReport;lufs:number;peak:number;rms:number;sourceType:string};
type Preset={id:string;name:string;recipe:string};
type Note={id:string;text:string;date:number;version:string};
const titles:Record<OfflineView,[string,string,string]>={
 combine:['P13','Mix combiner','Bounce an instrumental and a vocal on this device.'],
 styles:['P15','Engineer style direction','Measure your audio against a listening target.'],
 report:['P16','Echo Report','Review advisory findings from measured audio.'],
 benchmark:['P17','Benchmark, voice and reference','Inspect the timeline and compare a reference without paying or uploading.'],
 engine:['P18','Mastering Engine','Check readiness from the running session.'],
 advanced:['P22','Advanced Mastering Controls','Choose an available method and verify the actual render.'],
 collaboration:['P24','Local collaboration notes','Keep your notes and version references on this device.'],
 presets:['P26','Advanced Tools: presets','Save named shortcuts to real mastering recipes.'],
};
const units=(v:number,u:string)=>Number.isFinite(v)?v.toFixed(1)+' '+u:'Not measured';
const Panel=({title,children}:{title:string;children:React.ReactNode})=><section className="esl-pack-mix-panel esl-pack-offline-panel"><h2>{title}</h2>{children}</section>;
const Action=({label,onClick,disabled,primary}:{label:string;onClick:()=>void;disabled?:boolean;primary?:boolean})=><button type="button" className={primary?'esl-pack-primary':'esl-pack-secondary'} onClick={onClick} disabled={disabled}>{label}</button>;
const Row=({name,children}:{name:string;children:React.ReactNode})=><div className="esl-pack-offline-row"><span>{name}</span><strong>{children}</strong></div>;
const safeLoad=<T,>(key:string):T[]=>{try{const raw:unknown=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(raw)?raw as T[]:[];}catch{return [];}};
const safeStore=<T,>(key:string,data:T[])=>localStorage.setItem(key,JSON.stringify(data));
const later=()=>new Promise<void>(resolve=>window.setTimeout(resolve,25));
const scopedKey=(name:string,source:AudioBuffer)=>{
 let hash=2166136261;const samples=source.getChannelData(0);
 for(let i=0;i<32;i++)hash=Math.imul(hash^(Math.round(samples[Math.floor((samples.length-1)*i/31)]*100000)|0),16777619);
 return 'esl-pack-pro-notes:'+JSON.stringify([name,source.length,source.sampleRate,hash>>>0]);
};
function SourceBox({label,file,setFile,probe,inputId}:{label:string;file:File|null;setFile:(file:File|null)=>void;probe:ReturnType<typeof usePackAudioProbe>;inputId:string}){
 const [showPicker,setShowPicker]=useState(false);
 return <Panel title={label}>
  {(!file||showPicker)&&<PackDrop testId={inputId} multiple={false} label={'Choose '+label.toLowerCase()} onFiles={files=>{if(files[0]&&isPackAudio(files[0])){setFile(files[0]);setShowPicker(false);}}}/>}
  {file&&<PackSource file={file} probe={probe} onRemove={()=>setFile(null)} onReplace={()=>setShowPicker(true)}/>}
  {file&&probe.status==='unavailable'&&<p role="alert">This file could not be decoded. Choose another audio file.</p>}
 </Panel>;
}
function Combiner(){
 const [beat,setBeat]=useState<File|null>(null),[vocal,setVocal]=useState<File|null>(null);
 const first=usePackAudioProbe(beat),second=usePackAudioProbe(vocal);
 const [beatGain,setBeatGain]=useState(-3),[vocalGain,setVocalGain]=useState(0);
 const [artifact,setArtifact]=useState<{report:MixdownReport;file:File;url:string}|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const seq=useRef(0),url=useRef<string|null>(null);
 useEffect(()=>()=>{seq.current++;if(url.current)URL.revokeObjectURL(url.current);},[]);
 function invalidate(){seq.current++;if(url.current)URL.revokeObjectURL(url.current);url.current=null;setArtifact(null);setBusy(false);setError('');}
 const tooLong=first.status==='ready'&&first.buffer.duration>300||second.status==='ready'&&second.buffer.duration>300;
 async function render(){
  if(first.status!=='ready'||second.status!=='ready'||busy||tooLong)return;
  const id=++seq.current;setBusy(true);setError('');
  try{
   await later();
   if(seq.current!==id)return;
   const ctx=new OfflineAudioContext(2,1,44100);
   const report=await mixCombinerService.mixDownWithReport(ctx as unknown as AudioContext, first.buffer,second.buffer,{instrumentalGainDb:beatGain,vocalGainDb:vocalGain});
   const {encodeToWav}=await import('../../services/encoderService');
   const wav=await encodeToWav(report.buffer);
   if(seq.current!==id)return;
   if(!wav.success||!wav.blob?.size)throw Error();
   if(url.current)URL.revokeObjectURL(url.current);
   const file=new File([wav.blob],'esl-local-premaster.wav',{type:'audio/wav'});
   url.current=URL.createObjectURL(file);setArtifact({report,file,url:url.current});
  }catch{if(seq.current===id)setError('This browser could not prepare the premaster. Try shorter WAV sources.');}
  finally{if(seq.current===id)setBusy(false);}
 }
 return <>
  <div className="esl-pack-offline-grid"><SourceBox label="Instrumental" file={beat} setFile={file=>{invalidate();setBeat(file);}} probe={first} inputId="offline-combine-beat"/>
   <SourceBox label="Vocal" file={vocal} setFile={file=>{invalidate();setVocal(file);}} probe={second} inputId="offline-combine-vocal"/></div>
  <Panel title="Two-source mix">
   <div className="esl-pack-offline-grid">{[['Instrumental gain',beatGain,setBeatGain],['Vocal gain',vocalGain,setVocalGain]].map(([label,gain,setter])=><label key={String(label)} className="esl-pack-offline-field"><span>{String(label)} · {Number(gain)} dB</span><input type="range" aria-label={String(label)} min={-18} max={6} value={Number(gain)} onChange={e=>{invalidate();(setter as (n:number)=>void)(Number(e.target.value));}}/></label>)}</div>
   <p>Both files start at zero. Line up offsets, extra tracks and edits in Mix a Song.</p>
   {tooLong&&<p role="alert">Choose sources under five minutes for this local preview.</p>}
   <Action label={busy?'Rendering premaster…':'Render premaster WAV'} primary disabled={busy||first.status!=='ready'||second.status!=='ready'||tooLong} onClick={()=>void render()}/>
   {artifact&&<div data-testid="offline-combine-done"><Row name="Sample peak">{units(20*Math.log10(artifact.report.outputPeak),'dBFS')}</Row><Row name="Headroom pass">{artifact.report.normalizedForHeadroom?units(artifact.report.appliedGainDb,'dB'):'Not needed'}</Row><Row name="Format">Stereo · {artifact.report.outputSampleRate.toLocaleString()} Hz</Row>
    <audio aria-label="Premaster playback" src={artifact.url} controls preload="metadata"/><a className="esl-pack-result-link" href={artifact.url} download={artifact.file.name}>Download premaster WAV</a></div>}
   {error&&<p role="alert">{error}</p>}
  </Panel>
 </>;
}
function Styles({source}:{source:AudioBuffer}){
 const profiles=Object.values(ENGINEER_PROFILES);
 const [id,setId]=useState(profiles[0]?.id??''),[analysis,setAnalysis]=useState<MixAnalysisResult|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const selected=ENGINEER_PROFILES[id];const alive=useRef(true);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 async function measure(){setBusy(true);setError('');try{const measured=await styleMatchingEngine.analyzeCurrentMix(source);if(alive.current)setAnalysis(measured);}catch{if(alive.current)setError('Local style measurements could not be made.');}finally{if(alive.current)setBusy(false);}}
 return <div className="esl-pack-offline-grid"><Panel title="Style target">{profiles.map(profile=><label className="esl-pack-offline-option" key={profile.id}><input type="radio" name="offline-style" aria-label={profile.name} checked={profile.id===id} onChange={()=>setId(profile.id)}/><strong>{profile.name}</strong></label>)}<p>Listening targets, not copies or endorsements. No processing is applied here.</p></Panel>
  <Panel title={selected?.name??'Style analysis'}><p>{selected?.signature}</p><Action label={busy?'Measuring locally…':'Measure source against target'} primary disabled={busy} onClick={()=>void measure()}/>
   {analysis&&selected&&<div data-testid="offline-style-measured"><Row name="Source integrated loudness">{units(analysis.lufs,'LUFS')}</Row><Row name="Target loudness">{units(selected.dynamicTarget.targetLUFS,'LUFS')}</Row><Row name="Target minus source">{units(selected.dynamicTarget.targetLUFS-analysis.lufs,'dB')}</Row><Row name="Source crest factor">{units(analysis.crest,'dB')}</Row></div>}
   {error&&<p role="alert">{error}</p>}<Action label="AI style advice unavailable" disabled onClick={()=>{}}/>
  </Panel></div>;
}
function Report({source,result}:{source:AudioBuffer;result:AudioBuffer|null}){
 const [which,setWhich]=useState<'source'|'result'>('source'),[review,setReview]=useState<ReportView|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const current=which==='result'&&result?result:source;
 const sequence=useRef(0);
 useEffect(()=>{sequence.current++;setReview(null);setError('');setBusy(false);return()=>{sequence.current++;};},[current]);
 async function run(){
  const id=++sequence.current;setBusy(true);setError('');
  try{
   const profile=await measureForCompare(current);
   if(!Number.isFinite(profile.lufs))throw Error();
   const actual=audioEngine.analyzeStaticMetrics(current);
   const metrics={...actual,lufs:{...(actual.lufs||{}),integrated:profile.lufs}} as AudioMetrics;
   const finding=analyzeMastering(metrics);
   if(sequence.current===id)setReview({finding,lufs:profile.lufs,peak:actual.peak,rms:actual.rms,sourceType:current===source?'Original source':'Rendered result'});
  }catch{if(sequence.current===id)setError('No reliable loudness measurement was available. No report was generated.');}
  finally{if(sequence.current===id)setBusy(false);}
 }
 return <><Panel title="Measure a source"><div className="esl-pack-mix-export-buttons"><label className="esl-pack-offline-option"><input type="radio" name="offline-report-source" checked={which==='source'} onChange={()=>setWhich('source')}/> Original source</label><label className="esl-pack-offline-option"><input type="radio" name="offline-report-source" checked={which==='result'} disabled={!result} onChange={()=>setWhich('result')}/> Rendered result</label></div>
   <Action label={busy?'Measuring audio…':'Generate local Echo Report'} primary disabled={busy} onClick={()=>void run()}/>
   {error&&<p role="alert">{error}</p>}
  </Panel>{review&&<div data-testid="offline-report-evidence" className="esl-pack-offline-grid">
   <Panel title={review.sourceType}><Row name="Integrated loudness">{units(review.lufs,'LUFS')}</Row><Row name="Sample peak">{units(review.peak,'dBFS')}</Row><Row name="RMS">{units(review.rms,'dBFS')}</Row></Panel>
   <Panel title="Advisory findings">{review.finding.explanation.length?<ul>{review.finding.explanation.slice(0,6).map((line,i)=><li key={i}>{line}</li>)}</ul>:<p>No advisory findings returned by the local analyzer.</p>}<p>{review.finding.recommended_actions.length} proposed actions, none applied.</p></Panel>
  </div>}<PackNotice title="Evidence, not a score">These are local measurements and listening suggestions. No grade, automated fix, or platform compliance is asserted.</PackNotice></>;
}
function Benchmark({source,timeline,versions}:Pick<Props,'source'|'timeline'|'versions'>){
 const [plan,setPlan]=useState<SessionBenchmarkPlan|null>(null);
 const [reference,setReference]=useState<File|null>(null);
 const probe=usePackAudioProbe(reference);
 const [measured,setMeasured]=useState<{source:RecordProfile;reference:RecordProfile}|null>(null);
 const [working,setWorking]=useState(false),[error,setError]=useState('');
 const serial=useRef(0);
 useEffect(()=>()=>{serial.current++;},[]);
 function benchmark(){
  const engineSnapshot=audioEngine.getEngineSnapshot();
  const source={timelineState:timeline.state,compareState:null,branches:versions.branches,engineSnapshot};
  setPlan(buildSessionBenchmarkPlan({...source,scaleProfile:buildSessionScaleProfile(source)}));
 }
 async function compare(){
  if(probe.status!=='ready')return;
  const id=++serial.current;setWorking(true);setError('');
  try{const [a,b]=await Promise.all([measureForCompare(source),measureForCompare(probe.buffer)]);if(!Number.isFinite(a.lufs)||!Number.isFinite(b.lufs))throw Error();if(serial.current===id)setMeasured({source:a,reference:b});}
  catch{if(serial.current===id)setError('Comparison needs two non-silent audio files.');}
  finally{if(serial.current===id)setWorking(false);}
 }
 return <div className="esl-pack-offline-grid"><Panel title="Session benchmark plan"><Action label="Build local benchmark plan" primary onClick={benchmark}/>
  {plan&&<div data-testid="offline-benchmark-plan"><Row name="Planning mode">{plan.mode}</Row><Row name="Actual timeline duration">{packTime(plan.durationSec)}</Row><Row name="Regions">{plan.scaleProfile.regionCount}</Row><Row name="Analysis segments">{plan.binCount}</Row><p>Planning estimate, not measured CPU performance.</p></div>}</Panel>
  <div className="esl-pack-vactions"><SourceBox label="Reference file" file={reference} setFile={file=>{serial.current++;setMeasured(null);setWorking(false);setError('');setReference(file);}} probe={probe} inputId="offline-benchmark-reference"/>
   <Panel title="Compare recordings"><Action label={working?'Measuring both files…':'Measure source and reference'} disabled={working||probe.status!=='ready'} onClick={()=>void compare()}/>
   {measured&&<div data-testid="offline-reference-measured"><Row name="Source loudness">{units(measured.source.lufs,'LUFS')}</Row><Row name="Reference loudness">{units(measured.reference.lufs,'LUFS')}</Row><Row name="Source dynamic range estimate">{units(measured.source.dr,'dB')}</Row><Row name="Reference dynamic range estimate">{units(measured.reference.dr,'dB')}</Row></div>}
   {error&&<p role="alert">{error}</p>}{<p>Voice identification and account benchmark sharing are not connected here.</p>}</Panel></div>
 </div>;
}
function Engine({p}:{p:Props}){
 const [snapshot,setSnapshot]=useState(()=>audioEngine.getEngineSnapshot());
 return <div className="esl-pack-offline-grid"><Panel title="Local readiness"><div data-testid="offline-engine-status"><Row name="Timeline playback">{p.timeline.ready?'Ready':'Not ready'}</Row><Row name="Recommended local render path">{snapshot.recommendedRenderPath}</Row><Row name="Mastering quality mode">{snapshot.masteringQualityMode}</Row><Row name="Current output">{p.result?'Recipe result available':'No recipe result yet'}</Row></div><Action label="Refresh local status" onClick={()=>setSnapshot(audioEngine.getEngineSnapshot())}/></Panel><Panel title="Verify the file"><p>Browser state is separate from an external service or an output quality verdict.</p><Action label="Open measured deliverables" onClick={p.onDelivery}/></Panel></div>;
}
function Advanced({p}:{p:Props}){
 const [recipe,setRecipe]=useState<string>('master-fast');
 return <div className="esl-pack-offline-grid"><Panel title="Processing direction"><label className="esl-pack-offline-field">Recipe<select aria-label="Processing recipe" value={recipe} onChange={e=>setRecipe(e.target.value)}>{localRecipes.filter(row=>p.available.has(row[0])).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
  <Action label={p.recipeWorking?'Applying recipe…':'Apply mastering recipe'} primary disabled={p.busy||!p.available.has(recipe)} onClick={()=>p.onApply(recipe)}/>
  {p.recipeError&&<p role="alert">{p.recipeError}</p>}{p.result&&p.appliedRecipe===recipe&&!p.recipeWorking&&!p.recipeError&&<p role="status" data-testid="offline-advanced-current">Recipe result available. Review it on the Pro tape before keeping it.</p>}</Panel>
  <Panel title="Real advanced controls"><Action label="Open supported processor parameters" onClick={p.onRack}/><Action label="Render and measure timeline WAV" onClick={p.onDelivery}/><p>Recipe audition and timeline inserts are separate workflows. A rendered measurement belongs only to that file.</p></Panel>
 </div>;
}
function Collaboration({p}:{p:Props}){
 const key=useMemo(()=>scopedKey(p.name,p.source),[p.name,p.source]);
 const [notes,setNotes]=useState<Note[]>(()=>safeLoad(key));
 const [draft,setDraft]=useState(''),[error,setError]=useState('');
 useEffect(()=>{setNotes(safeLoad(key));setDraft('');setError('');},[key]);
 function save(){
  if(!draft.trim())return;
  const next=[{id:crypto.randomUUID(),text:draft.trim(),date:Date.now(),version:p.versions.hash||'Unhashed timeline'},...notes].slice(0,50);
  try{safeStore(key,next);setNotes(next);setDraft('');setError('');}
  catch{setError('Browser storage could not save this note.');}
 }
 return <div className="esl-pack-offline-grid"><Panel title="Device-local notes"><label className="esl-pack-offline-field">Session note<textarea value={draft} onChange={e=>setDraft(e.target.value)} maxLength={1000} rows={5}/></label><Action label="Save local note" primary disabled={!draft.trim()} onClick={save}/>
   {error&&<p role="alert">{error}</p>}{notes.length?<ul data-testid="offline-local-notes">{notes.map(note=><li key={note.id}><strong>{note.text}</strong><small>{new Date(note.date).toLocaleString()} · Version {note.version.slice(0,16)}</small></li>)}</ul>:<p>No local notes for this source.</p>}</Panel>
  <Panel title="Version and sharing"><Row name="Current branch">{p.versions.branches.find(b=>b.id===p.versions.active)?.name??'Current branch'}</Row><Action label="Open real version history" onClick={p.onHistory}/><Action label="Invite or sync unavailable" disabled onClick={()=>{}}/><p>No person is invited and no file is shared. Notes stay in this browser.</p></Panel></div>;
}
const presetKey='esl-pack-pro-recipe-presets-v1';
function Presets({p}:{p:Props}){
 const [presets,setPresets]=useState<Preset[]>(()=>safeLoad(presetKey));
 const [recipe,setRecipe]=useState<string>('master-fast'),[name,setName]=useState(''),[notice,setNotice]=useState(''),[requested,setRequested]=useState<string|null>(null);
 function save(){
  if(!name.trim()||!p.available.has(recipe))return;
  const next=[{id:crypto.randomUUID(),name:name.trim(),recipe},...presets].slice(0,50);
  try{safeStore(presetKey,next);setPresets(next);setName('');setNotice('Recipe preset saved in this browser.');}
  catch{setNotice('Browser storage could not save the preset.');}
 }
 return <div className="esl-pack-offline-grid"><Panel title="Save a named recipe"><label className="esl-pack-offline-field">Preset name<input value={name} maxLength={70} onChange={e=>setName(e.target.value)}/></label><label className="esl-pack-offline-field">Recipe<select aria-label="Recipe to store" value={recipe} onChange={e=>setRecipe(e.target.value)}>{localRecipes.filter(item=>p.available.has(item[0])).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
   <Action label="Save preset" primary disabled={!name.trim()||!p.available.has(recipe)} onClick={save}/>{notice&&<p role="status">{notice}</p>}</Panel>
  <Panel title="Saved in this browser">{presets.length?<ul data-testid="offline-local-presets">{presets.map(preset=><li key={preset.id}><strong>{preset.name}</strong><small>{localRecipes.find(row=>row[0]===preset.recipe)?.[1]??'Recipe unavailable'}</small><Action label={'Apply '+preset.name} disabled={p.busy||!p.available.has(preset.recipe)} onClick={()=>{setRequested(preset.recipe);p.onApply(preset.recipe);}}/></li>)}</ul>:<p>No saved recipe presets.</p>}<p>These save a supported recipe choice, not a hardware or timeline snapshot.</p>{p.recipeWorking&&<p role="status">Applying preset recipe…</p>}{p.result&&requested===p.appliedRecipe&&!p.recipeWorking&&!p.recipeError&&<p role="status" data-testid="offline-preset-current">A recipe result is available on the Pro tape.</p>}{p.recipeError&&<p role="alert">{p.recipeError}</p>}</Panel>
 </div>;
}
export function PackOfflineTools(p:Props){
 const [id,title,subtitle]=titles[p.view];
 return <div data-testid={'pack-'+id}><PackHeading eyebrow="PRO HARDWARE" title={title} subtitle={subtitle}/>
  <div className="esl-pack-vactions">{p.view==='combine'?<Combiner/>:p.view==='styles'?<Styles source={p.source}/>:p.view==='report'?<Report source={p.source} result={p.result}/>:p.view==='benchmark'?<Benchmark source={p.source} timeline={p.timeline} versions={p.versions}/>:p.view==='engine'?<Engine p={p}/>:p.view==='advanced'?<Advanced p={p}/>:p.view==='collaboration'?<Collaboration p={p}/>:<Presets p={p}/>}</div>
 </div>;
}
