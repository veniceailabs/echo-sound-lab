import React,{Suspense,useEffect,useState} from 'react';
import './PackPro.css';
import type {DecodedAssetBuffer} from '../../services/AssetRegistry';
import type {OfflineRenderResult} from '../../services/OfflineRenderService';
import type {ReplayState} from '../../services/deterministicReplayService';
import type {TimelineActionRequest} from '../TimelineWorkspace';
import type {OfflineView} from './PackOfflineTools';
const PackOfflineTools=React.lazy(()=>import('./PackOfflineTools').then(m=>({default:m.PackOfflineTools})));
import {PackBeatStudio} from './PackBeatStudio';
import {usePackShared} from './PackSharedContext';
import {PackMasterDeliver} from './PackMasterDeliver';
import {PackProHardware} from './PackProHardware';
import {PackProVersions,type PackVersions,type PackVersionView} from './PackProVersions';
import {PackHeading,Glyph} from './PackEntry';
import {PackWave,PackNotice,packTime} from './PackAudio';
export type PackProTimeline={
  state:ReplayState; playing:boolean; position:number; ready:boolean;
  duration:number; busy:boolean; readOnly:boolean; exporting:boolean; error:string|null;
  onPlay:()=>Promise<void>;onPause:()=>void;onStop:()=>void;onSeek:(value:number)=>void;
  onExport:()=>Promise<OfflineRenderResult|undefined>;onAction:(action:TimelineActionRequest)=>Promise<boolean>;
  sourceBuffer:(id:string)=>DecodedAssetBuffer|null;
};
type Props={
  name:string;source:AudioBuffer;result:AudioBuffer|null;appliedRecipe:string|null;sourcePlaying:boolean;sourceChanged:boolean;sourceTime:number;
  onSourcePlay:()=>void;onCompare:()=>void;onSourceSeek:(value:number)=>void;onSimple:()=>void;onExisting:()=>void;
  onApply:(id:string)=>void;busy:boolean;recipeWorking:boolean;recipeError:string|null;recipes:ReadonlySet<string>;timeline:PackProTimeline;versions:PackVersions;
  metrics:{peak:number;rms:number;crest:number}|null;resumeGuard:React.ReactNode;
};
const promptRecipes=[['master-fast','Release ready','Balanced finish'],['master-loud','Loud & radio ready','More level and impact'],['pro-vocal-polish','Vocal polish','Clarity for a vocal'],['podcast-cleanup','Spoken voice','Clarity for narration']] as const;
const offlineViews=['combine','styles','report','benchmark','engine','advanced','collaboration','presets'] as const;
const isOffline=(value:string):value is OfflineView=>(offlineViews as readonly string[]).includes(value);
const phrase=(time:number)=>time<10?time.toFixed(1)+' s':packTime(time);
export function PackPro(p:Props){
  const [view,setView]=useState<'overview'|'timeline'|'edit'|'rack'|'routing'|'tools'|'toolset'|'diagnostics'|'delivery'|'measure'|'beat'|OfflineView|PackVersionView>('overview');
  const shared=usePackShared();
  const [renderHash,setRenderHash]=useState<string|null>(null);
  const [trackId,setTrackId]=useState<string|null>(null);
  const [clipId,setClipId]=useState<string|null>(null);
  const [zoom,setZoom]=useState(false);
  const [trackName,setTrackName]=useState('');
  const [artifact,setArtifact]=useState<OfflineRenderResult|null>(null);
  const [downloadError,setDownloadError]=useState(false);
  const [downloadLinks,setDownloadLinks]=useState<{wav:string;json:string}|null>(null);
  useEffect(()=>{
    if(!artifact){setDownloadLinks(null);return;}
    const wav=URL.createObjectURL(artifact.audioBlob),json=URL.createObjectURL(artifact.manifestBlob);
    setDownloadLinks({wav,json});
    return()=>{URL.revokeObjectURL(wav);URL.revokeObjectURL(json);};
  },[artifact]);
  const [marker,setMarker]=useState('');
  const [kind,setKind]=useState<'audio'|'midi'|'bus'>('audio');
  const {timeline:t}=p;
  const prepareExport=async()=>{
    setDownloadError(false);
    const result=await t.onExport();
    if(result?.audioBlob.size&&result?.manifestBlob.size){setArtifact(result);setRenderHash(p.versions.hash||null);}
    else setDownloadError(true);
  };
  const sourceForPlayback=p.sourceChanged&&p.result?p.result:p.source;
  const duration=Math.max(.01,t.duration,...t.state.regions.map(clip=>clip.startTimeSec+clip.durationSec));
  const focused=t.state.tracks.find(track=>track.trackId===trackId)??t.state.tracks.find(track=>track.kind!=='master');
  const selected=t.state.regions.find(region=>region.regionId===clipId)??null;
  const openTimeline=()=>{if(p.sourcePlaying)p.onSourcePlay();setView('timeline');};
  const openVersion=(next:PackVersionView)=>{if(t.playing)t.onPause();if(p.sourcePlaying)p.onSourcePlay();setView(next);};
  const openOverview=()=>{if(t.playing)t.onPause();setView('overview');};
  const switchSimple=()=>{if(t.playing)t.onStop();p.onSimple();};
  const seek=(seconds:number)=>t.onSeek(Math.max(0,Math.min(duration,seconds)));
  const sourceSeek=(seconds:number)=>p.onSourceSeek(Math.max(0,Math.min(sourceForPlayback.duration,seconds)));
  const fmt=(num:number|undefined,unit:string)=>Number.isFinite(num)?num!.toFixed(1)+' '+unit:'Not measured';
  const mode=<div className="esl-pack-workspace-mode esl-pack-pro-mode"><span>MASTER WORKSPACE</span><div aria-label="Workspace mode"><button type="button" aria-pressed={false} onClick={switchSimple}>Simple</button><button type="button" aria-pressed={true} onClick={openOverview}>Pro</button></div></div>;
  async function addTrack(){
    if(!trackName.trim())return;
    const name=trackName.trim();
    let index=t.state.tracks.length+1;
    while(t.state.tracks.some(item=>item.trackId===kind+'-track-'+index))index++;
    const id=kind+'-track-'+index;
    // Anchor this session action to an existing track and name the new track in the
    // payload. Otherwise the pre-action resolver creates an audio track first.
    const anchor=t.state.tracks.find(track=>track.kind==='audio')??t.state.tracks[0];
    if(!anchor)return;
    const ok=await t.onAction({actionType:'ADD_TRACK',trackId:anchor.trackId,trackName:anchor.trackName,description:'Add '+name,parameters:{trackId:id,trackName:name,trackType:kind}});
    if(ok){setTrackName('');setTrackId(id);}
  }
  async function addMarker(){
    const name=marker.trim();if(!name||!focused)return;
    const ok=await t.onAction({actionType:'ADD_MARKER',trackId:focused.trackId,trackName:focused.trackName,description:'Add marker '+name,parameters:{markerId:'pack-marker-'+Date.now(),label:name,timeSec:t.position,color:'#f27829'}});
    if(ok)setMarker('');
  }
  const sourceTape=<section className="esl-pack-tape" aria-label="Pro tape"><div className="esl-pack-tape-head"><strong>Tape</strong><button className="esl-pack-secondary" type="button" disabled={!p.result} onClick={p.onCompare}>{p.result?(p.sourceChanged?'A/B · Result':'A/B · Original'):'A/B · No changes'}</button></div>
    <div className="esl-pack-tape-deck"><div><strong>{p.name}</strong><small>Original source</small></div><PackWave buffer={p.source} viewHeight={100} position={p.sourceChanged?0:p.sourceTime/p.source.duration} label="Pro original waveform"/></div>
    {p.result&&<div className="esl-pack-tape-deck"><div><strong>Finished result</strong><small>Rendered audio</small></div><PackWave buffer={p.result} viewHeight={100} position={p.sourceChanged?p.sourceTime/p.result.duration:0} label="Pro result waveform"/></div>}
    <div className="esl-pack-pro-transport"><button type="button" className="esl-pack-audio-circle esl-pack-live-play" aria-label={p.sourcePlaying?'Pause tape':'Play tape'} onClick={p.onSourcePlay}><Glyph name={p.sourcePlaying?'pause':'play'} size={20}/></button><input type="range" aria-label="Seek Pro tape" min={0} max={sourceForPlayback.duration} step={.01} value={Math.min(sourceForPlayback.duration,p.sourceTime)} onChange={e=>sourceSeek(Number(e.target.value))}/><span>{packTime(p.sourceTime)} / {packTime(sourceForPlayback.duration)}</span></div>
    <div className="esl-pack-source-meters"><div><small>Source RMS</small><strong>{fmt(p.metrics?.rms,'dBFS')}</strong></div><div><small>Sample peak</small><strong>{fmt(p.metrics?.peak,'dBFS')}</strong></div><div><small>Dynamic range (crest)</small><strong>{fmt(p.metrics?.crest,'dB')}</strong></div></div>
  </section>;
  const deliverableCurrent=Boolean(artifact&&downloadLinks&&renderHash=== (p.versions.hash||null));
  const currentExport=artifact&&deliverableCurrent?artifact:null;
  const toolBack=()=>setView('toolset');
  const card=(label:string,description:string,onClick:()=>void)=><button type="button" className="esl-pack-secondary esl-pack-pro-tool-card" onClick={onClick}><span><strong>{label}</strong><small>{description}</small></span><span aria-hidden="true">›</span></button>;
  const dashboard=<div data-testid="pack-pro-P11">
    <PackHeading eyebrow="PRO HARDWARE" title="Pro Hardware Rack" subtitle="Open what is available for the current arrangement."/>
    <section className="esl-pack-pro-tool-grid">
      {card('Beat studio & drum machine','Sketch and export a local 16-step drum loop.',()=>setView('beat'))}
      {card('Plugin Rack','Add and adjust approved timeline inserts.',()=>setView('rack'))}
      {card('Routing Graph','Inspect the current signal path and destinations.',()=>setView('routing'))}
      {card('Pro diagnostics','Read real source and project details.',()=>setView('diagnostics'))}
      {card('Deliverables','Render the current timeline and download its receipt.',()=>setView('delivery'))}
      {card('Mix combiner','Bounce two local sources with level controls.',()=>setView('combine'))}
      {card('Engineer style direction','Compare a local source with a style target.',()=>setView('styles'))}
      {card('Echo Report','Get advisory findings from actual audio measurements.',()=>setView('report'))}
      {card('Benchmark and reference','Review the session and compare two local files.',()=>setView('benchmark'))}
      {card('Mastering Engine','See the actual local readiness and render path.',()=>setView('engine'))}
      {card('Advanced mastering','Choose a working recipe or inspect processor parameters.',()=>setView('advanced'))}
      {card('Local collaboration notes','Keep your own version notes on this device.',()=>setView('collaboration'))}
      {card('Presets','Save and apply named shortcuts to supported recipes.',()=>setView('presets'))}
      {card('Time-travel history','Inspect timeline versions and restore a point.',()=>openVersion('history'))}
      {shared&&card('Processing history','Open the separate list of processor actions.',()=>shared.open('history'))}
    </section>
    <PackNotice title="Connected tools only">Other catalog destinations have not been rebuilt in this review. This panel does not unlock unavailable processors.</PackNotice>
  </div>;
  const transport=<div className="esl-pack-pro-transport esl-pack-studio-bar" role="group" aria-label="Timeline transport"><div className="esl-pack-studio-caption"><strong>Timeline transport</strong>{t.ready?'Current arrangement':'No playable timeline'}</div><button type="button" className="esl-pack-audio-circle esl-pack-live-play" aria-label={t.playing?'Pause timeline':'Play timeline'} disabled={!t.ready||t.busy} onClick={()=>t.playing?t.onPause():void t.onPlay()}><Glyph name={t.playing?'pause':'play'} size={20}/></button><button type="button" className="esl-pack-secondary" disabled={!t.ready} onClick={t.onStop}>Stop</button><input type="range" aria-label="Timeline playhead" disabled={!t.ready} min={0} max={duration} step={.01} value={Math.min(duration,t.position)} onChange={event=>seek(Number(event.target.value))}/><time>{packTime(t.position)} / {packTime(duration)}</time></div>;
  return <div className="esl-pack-pro" data-testid="pack-pro">
    {mode}
    {view!=='overview'&&<button type="button" className="esl-pack-back" onClick={view==='edit'?()=>setView('timeline'):view==='merge'?()=>setView('branches'):view==='measure'?()=>setView('delivery'):(['diagnostics','delivery','beat'].includes(view)||isOffline(view))?toolBack:openOverview}>‹ Back</button>}
    {view==='overview'?<>
      <PackHeading eyebrow="MASTER A SONG" title="Master your song" subtitle="Work from a quick direction or shape the session in the timeline."/>
      <div className="esl-pack-pro-grid">
        <div className="esl-pack-vactions"><section className="esl-pack-mix-panel"><strong>Quick recipes</strong><p>Start a new result from the original source.</p>{p.recipeWorking&&<p role="status">Applying the chosen recipe…</p>}{p.recipeError&&<p role="alert" className="esl-pack-error">{p.recipeError}</p>}<div className="esl-pack-pro-recipes">{promptRecipes.map(([id,name,desc])=><button className="esl-pack-secondary" type="button" key={id} disabled={p.busy||!p.recipes.has(id)} onClick={()=>p.onApply(id)}><strong>{name}</strong><small>{desc}</small></button>)}</div></section>{sourceTape}</div>
        <aside className="esl-pack-vactions"><section className="esl-pack-mix-panel"><strong>Session tools</strong><div className="esl-pack-pro-tools"><button type="button" className="esl-pack-secondary" onClick={openTimeline}>Multitrack timeline</button><button type="button" className="esl-pack-secondary" onClick={()=>{openTimeline();setView('edit');}}>Tracks &amp; markers</button><button type="button" className="esl-pack-secondary" onClick={()=>openVersion('branches')}>Branches</button><button type="button" className="esl-pack-secondary" onClick={()=>openVersion('history')}>Time-travel history</button><button type="button" className="esl-pack-secondary" onClick={()=>setView('rack')}>Plugin Rack</button><button type="button" className="esl-pack-secondary" onClick={()=>setView('routing')}>Routing Graph</button><button type="button" className="esl-pack-secondary" onClick={()=>setView('tools')}>Advanced tools</button><button type="button" className="esl-pack-quiet" onClick={p.onExisting}>Open the current Pro studio</button></div></section><PackNotice title="Original stays available">Compare the original and the rendered file when a result is ready.</PackNotice></aside>
      </div>
    </>:view==='tools'?<div data-testid="pack-pro-P31"><PackHeading eyebrow="ADVANCED TOOLS" title="Advanced Tools" subtitle="Open timeline controls and export options without changing your source."/><section className="esl-pack-mix-panel esl-pack-pro-form"><strong>Tools for this session</strong><p>Open the tools that are connected in this build. Unavailable integrations stay unavailable.</p><button type="button" className="esl-pack-primary" onClick={toolBack}>Show available Pro tools</button></section></div>
    :view==='toolset'?dashboard
    :view==='beat'?<PackBeatStudio onBack={toolBack}/>
    :isOffline(view)?<Suspense fallback={<p role="status">Opening local Pro tools…</p>}><PackOfflineTools key={view} view={view} name={p.name} source={p.source} result={p.result} appliedRecipe={p.appliedRecipe} timeline={t} versions={p.versions}
      available={p.recipes} busy={p.busy} recipeWorking={p.recipeWorking} recipeError={p.recipeError} onApply={p.onApply}
      onDelivery={()=>setView('delivery')} onRack={()=>setView('rack')} onDiagnostics={()=>setView('diagnostics')} onHistory={()=>openVersion('history')}/></Suspense>
    :view==='diagnostics'?<div data-testid="pack-pro-P21">
      <PackHeading eyebrow="PRO DIAGNOSTICS" title="Understand the session" subtitle="Read the source and timeline before you make changes."/>
      <div className="esl-pack-pro-grid"><section className="esl-pack-mix-panel esl-pack-pro-form"><strong>Input audio</strong><p>{p.name}</p><p>{p.source.sampleRate.toLocaleString()} Hz · {p.source.numberOfChannels===1?'Mono':p.source.numberOfChannels===2?'Stereo':p.source.numberOfChannels+' channels'} · {packTime(p.source.duration)}</p><div className="esl-pack-source-meters"><div><small>RMS</small><strong>{fmt(p.metrics?.rms,'dBFS')}</strong></div><div><small>Sample peak</small><strong>{fmt(p.metrics?.peak,'dBFS')}</strong></div><div><small>Crest factor</small><strong>{fmt(p.metrics?.crest,'dB')}</strong></div></div></section>
        <section className="esl-pack-mix-panel esl-pack-pro-form"><strong>Current timeline</strong><p>{t.state.tracks.filter(track=>track.kind!=='master').length} tracks · {t.state.regions.length} audio regions</p><p>{t.ready?'Timeline playback available':'Timeline playback not ready'}</p><button type="button" className="esl-pack-secondary" onClick={()=>setView('delivery')}>Review deliverables</button></section></div>
    </div>
    :view==='delivery'?<div data-testid="pack-pro-P23">
      <PackHeading eyebrow="PRO DELIVERABLES" title="Deliverables" subtitle="Render this arrangement and keep its real audio and origin receipt."/>
      <div className="esl-pack-pro-grid"><section className="esl-pack-mix-panel esl-pack-pro-form"><strong>Timeline WAV and manifest</strong>
       {artifact&&!deliverableCurrent&&<PackNotice title="Earlier deliverable">The timeline changed after this export. Render again before downloading the current arrangement.</PackNotice>}
       <button type="button" className="esl-pack-primary" disabled={!t.ready||t.exporting||t.busy||t.readOnly} onClick={()=>void prepareExport()}>{t.exporting?'Rendering WAV…':'Prepare timeline WAV'}</button>
       {currentExport&&downloadLinks&&<><p>{currentExport.audioFileName}</p><div className="esl-pack-mix-export-buttons"><a className="esl-pack-result-link" href={downloadLinks.wav} download={currentExport.audioFileName}>Download timeline WAV</a><a className="esl-pack-result-link" href={downloadLinks.json} download={currentExport.manifestFileName}>Download timeline manifest</a></div><button className="esl-pack-secondary" type="button" onClick={()=>setView('measure')}>Measure this WAV</button></>}
       {downloadError&&<p role="alert" className="esl-pack-error">The arrangement could not be rendered. Review the session and try again.</p>}
      </section><aside><PackNotice title="Only the completed artifacts">This surface does not create a MIDI export, certificate, or platform-specific delivery bundle.</PackNotice></aside></div>
    </div>
    :view==='measure'&&currentExport?<PackMasterDeliver artifact={currentExport} onBack={()=>setView('delivery')} onPro={toolBack}/>
    :view==='measure'?<PackNotice title="A new render is required">Go back to Deliverables and render the current arrangement.</PackNotice>
    :view==='rack'||view==='routing'?<PackProHardware view={view} t={t} onRoute={()=>setView('routing')} onRack={()=>setView('rack')}/>:view==='branches'||view==='merge'||view==='history'?<PackProVersions view={view} data={p.versions} onView={openVersion} onTimeline={openTimeline} preview={<PackWave buffer={p.source} viewHeight={100} label="Original audio context for history"/>}/>:view==='timeline'?<>
      <PackHeading eyebrow="MASTER A SONG" title="Multitrack timeline" subtitle="Listen to the arrangement and inspect the actual source regions."/>
      <div className="esl-pack-pro-actions"><button type="button" className="esl-pack-secondary" onClick={()=>setView('edit')}>Tracks &amp; markers</button><button type="button" className="esl-pack-secondary" onClick={()=>openVersion('history')}>Time-travel history</button><button type="button" className="esl-pack-secondary" aria-pressed={zoom} onClick={()=>setZoom(!zoom)}>{zoom?'Fit timeline':'Zoom in'}</button><button type="button" className="esl-pack-primary" disabled={!t.ready||t.exporting||t.busy} onClick={()=>void prepareExport()}>{t.exporting?'Rendering WAV…':'Prepare timeline WAV'}</button></div>
      <div className="esl-pack-pro-arrangement">
        <section className="esl-pack-mix-panel">
        <strong>{p.name}</strong>
        <PackWave buffer={p.source} viewHeight={72} position={t.position/Math.max(duration,.01)} label="Timeline source waveform"/>
        <div className="esl-pack-layout-scroll" tabIndex={0} aria-label="Pro tracks">
          <div className="esl-pack-layout-grid" data-zoom={zoom}>
            <div className="esl-pack-layout-ruler"><small>Timeline</small><div>{Array.from({length:5},(_,idx)=><span key={idx}>{phrase(duration*idx/4)}</span>)}</div></div>
            {t.state.tracks.filter(track=>track.kind!=='master').map(track=><div key={track.trackId} className="esl-pack-layout-lane"><button type="button" className="esl-pack-layout-name" title={track.trackName} aria-pressed={focused?.trackId===track.trackId} onClick={()=>setTrackId(track.trackId)}>{track.trackName}</button><div className="esl-pack-layout-spans">{t.state.regions.filter(region=>region.trackId===track.trackId).map((region,index)=>{
              const audio=t.sourceBuffer(region.sourceId);
              return <button type="button" key={region.regionId} aria-label={track.trackName+' region '+(index+1)} aria-pressed={selected?.regionId===region.regionId} onClick={()=>{setClipId(region.regionId);setTrackId(track.trackId);}} style={{left:`${region.startTimeSec/duration*100}%`,width:`${Math.min(100,region.durationSec/duration*100)}%`}}>{audio?<PackWave buffer={audio} viewHeight={30} sourceStart={region.offsetSec} sourceLength={region.durationSec} label="Timeline region waveform"/>:<small>Audio asset unavailable</small>}</button>;
            })}<i className="esl-pro-playhead" aria-hidden="true" style={{left:`${Math.min(100,t.position/duration*100)}%`}}/></div></div>)}
          </div>
        </div>
        </section>
        <aside className="esl-pack-mix-panel esl-pack-studio-inspector" aria-label="Arrangement inspector">
          <p className="esl-pack-eyebrow">{selected?'REGION':'SESSION'}</p>
          <h2>{selected?'Selected region':'Arrangement details'}</h2>
          <dl className="esl-pack-inspector-data">
            {selected?<><div><dt>Track</dt><dd>{focused?.trackName??'Track'}</dd></div><div><dt>Start</dt><dd>{phrase(selected.startTimeSec)}</dd></div><div><dt>Length</dt><dd>{phrase(selected.durationSec)}</dd></div></>:<><div><dt>Tracks</dt><dd>{t.state.tracks.filter(track=>track.kind!=='master').length}</dd></div><div><dt>Regions</dt><dd>{t.state.regions.length}</dd></div><div><dt>Length</dt><dd>{packTime(duration)}</dd></div></>}
          </dl>
          {selected?<button type="button" className="esl-pack-secondary" onClick={()=>seek(selected.startTimeSec)}>Go to region start</button>:<p>Select a region to see its timing.</p>}
          <PackNotice title="Timeline and master are separate">Timeline export uses this arrangement. Use Simple to download your saved recipe result.</PackNotice>
        </aside>
        {transport}
      </div>
      {currentExport&&downloadLinks&&<section className="esl-pack-mix-panel esl-pack-mix-next"><strong>Timeline export ready</strong><p>{currentExport.audioFileName}</p><div className="esl-pack-mix-export-buttons"><a className="esl-pack-result-link" href={downloadLinks.wav} download={currentExport.audioFileName}>Download timeline WAV</a><a className="esl-pack-result-link" href={downloadLinks.json} download={currentExport.manifestFileName}>Download timeline manifest</a></div></section>}
      {downloadError&&<p className="esl-pack-error" role="alert">The arrangement could not be rendered. Review the session and try again.</p>}
    </>:<>
      <PackHeading eyebrow="MASTER A SONG" title="Tracks &amp; markers" subtitle="Add real tracks or mark the current playhead position."/>
      <div className="esl-pack-mix-export-grid">
        <form className="esl-pack-mix-panel esl-pack-pro-form" onSubmit={e=>{e.preventDefault();void addTrack();}}><strong>Add a track</strong><label>Track name<input value={trackName} maxLength={80} onChange={e=>setTrackName(e.target.value)}/></label><label>Track type<select aria-label="Track type" value={kind} onChange={e=>setKind(e.target.value as typeof kind)}><option value="audio">Audio</option><option value="midi">MIDI</option><option value="bus">Bus</option></select></label><button className="esl-pack-primary" type="submit" disabled={t.busy||t.readOnly||!trackName.trim()}>Add track</button></form>
        <form className="esl-pack-mix-panel esl-pack-pro-form" onSubmit={e=>{e.preventDefault();void addMarker();}}><strong>Add a marker</strong><label>Marker label<input value={marker} maxLength={80} onChange={e=>setMarker(e.target.value)}/></label><p>At {phrase(t.position)}</p><button className="esl-pack-primary" type="submit" disabled={t.busy||t.readOnly||!focused||!marker.trim()}>Save marker</button></form>
      </div>
      {(t.state.markers?.length??0)>0&&<section className="esl-pack-mix-panel esl-pack-mix-next"><strong>Session markers</strong>{t.state.markers?.map(item=><p key={item.id}><button type="button" className="esl-pack-secondary" onClick={()=>seek(item.timeSec)}>{item.label} · {phrase(item.timeSec)}</button></p>)}</section>}
      <div className="esl-pack-mix-next"><PackNotice title="Session editing">This pass can add tracks and markers. Advanced region edits remain in the current Pro studio.</PackNotice></div>
    </>}
    {['rack','routing','edit','delivery','diagnostics'].includes(view)&&transport}
    {view!=='overview'&&t.error&&<p role="alert" className="esl-pack-error">{t.error}</p>}
    {p.resumeGuard}
  </div>;
}
