import React,{useEffect,useState} from 'react';
import {Glyph,PackHeading} from './PackEntry';
import {PackNotice,PackWave,packTime} from './PackAudio';
import {PackGenre} from './PackGenre';
import {PackMasterDeliver} from './PackMasterDeliver';
import type {OfflineRenderResult} from '../../services/OfflineRenderService';

const recipes=[
  ['podcast-cleanup','Spoken voice','Clean up spoken voice','For podcasts, voice notes and talking.','mic'],
  ['pro-vocal-polish','Vocal','Polish my vocal','For rap and singing with more clarity.','wave'],
  ['master-fast','Whole song','Get it ready to release','A balanced finish with room to breathe.','target'],
  ['master-loud','Whole song · Loud','Make it loud and radio-ready','A louder finish. Compare the impact.','sliders'],
] as const;
type Props={
  name:string; source:AudioBuffer; preview:AudioBuffer|null; artifact:OfflineRenderResult|null; recipeId:string|null;
  playing:boolean; playingChanged:boolean; canCompare:boolean; playhead:number;
  busy:boolean; workingLabel:string|null; error:string|null; canDownload:boolean;
  recipes:ReadonlySet<string>; measurements:{peak:number;rms:number;crest:number}|null;
  onChooseResult:(id:string)=>void;onRetry:()=>void;onKeep:()=>void;onPlay:()=>void;onPlayOriginal:()=>void;onCompare:()=>void;
  onSeek:(sec:number)=>void;onEdit:()=>void;onRemove:()=>void;resumeGuard:React.ReactNode;
};
function metric(value:number|undefined,unit:string){return typeof value==='number'&&Number.isFinite(value)?value.toFixed(1)+' '+unit:'Unavailable';}
export function PackMasterReady(p:Props){
  const [tab,setTab]=useState<'tape'|'rack'|'diagnostics'>('tape');
  const [view,setView]=useState<'main'|'export'|'timeline'|'genre'>('main');
  const [showRecipes,setShowRecipes]=useState(false);
  useEffect(()=>{if(p.artifact)setShowRecipes(false);},[p.artifact]);
  const rendered=recipes.find(recipe=>recipe[0]===p.recipeId);
  const output=p.playingChanged&&p.preview?p.preview:p.source;
  const seek=(delta:number)=>p.onSeek(Math.max(0,Math.min(output.duration,p.playhead+delta)));
  const chooseView=() => {setTab('tape');setShowRecipes(true);};
  const tabs=<div className="esl-pack-tabs" role="group" aria-label="Master panels">
    {([['tape','Tape'],['rack','Hardware rack'],['diagnostics','Diagnostics']] as const).map(([id,name])=><button type="button" key={id} aria-pressed={tab===id} onClick={()=>setTab(id)}>{name}</button>)}
  </div>;
  const recipeCards=<div className="esl-pack-recipes" aria-label="Mastering recipes">
    {recipes.map(([id,role,title,note,icon])=>{
      const found=p.recipes.has(id);
      return <button type="button" key={id} data-testid={'pack-master-recipe-'+id} className="esl-pack-recipe" disabled={p.busy||!found} onClick={()=>p.onChooseResult(id)}>
        <small>{role}</small><Glyph name={icon} size={23}/><strong>{title}</strong><span>{note}</span><em>{found?'Choose this result':'Unavailable in this build'}</em>
      </button>;
    })}
  </div>;
  const transport=<div className="esl-pack-center-player">
    <button type="button" className="esl-pack-settings" aria-label="Back 5 seconds" onClick={()=>seek(-5)}>−5</button>
    <button type="button" className="esl-pack-audio-circle esl-pack-live-play" aria-label={p.playing?'Pause song':'Play song'} onClick={p.onPlay}><Glyph name={p.playing?'pause':'play'} size={22}/></button>
    <button type="button" className="esl-pack-settings" aria-label="Forward 5 seconds" onClick={()=>seek(5)}>+5</button>
  </div>;
  const sourceMetrics=<div className="esl-pack-source-meters"><div><small title="Average level, measured as RMS relative to full scale">Average source level</small><strong>{metric(p.measurements?.rms,'dBFS')}</strong></div><div><small title="The highest digital sample in the source">Highest sample level</small><strong>{metric(p.measurements?.peak,'dBFS')}</strong></div><div><small>Finished file loudness</small><strong>Not measured</strong></div></div>;
  const tape=<section className="esl-pack-tape" aria-label="Waveform">
    <div className="esl-pack-tape-head"><strong>Waveform</strong><button className="esl-pack-secondary" type="button" onClick={p.onPlayOriginal}>RAW</button><button className="esl-pack-secondary" type="button" disabled={!p.canCompare} onClick={p.onCompare}>{p.canCompare?p.playingChanged?'A/B · Result':'A/B · Original':'A/B · No changes'}</button></div>
    <div className="esl-pack-tape-deck esl-pack-master-tape">
      <div><strong>{p.name}</strong><small>{p.playingChanged?'Result audio':'Original source'}</small></div>
      <PackWave buffer={output} viewHeight={72} position={Math.min(1,p.playhead/output.duration)}/>
      <input type="range" aria-label="Seek in song" min={0} max={Math.max(.01,output.duration)} step={.01} value={Math.min(output.duration,p.playhead)} onChange={e=>p.onSeek(Number(e.target.value))}/>
      <div className="esl-pack-time"><span>{packTime(p.playhead)}</span><span>{packTime(output.duration)}</span></div>
      {transport}
    </div>
    <div className="esl-pack-measure-head"><strong>Original</strong><small>Source measurements only</small></div>
    {sourceMetrics}
  </section>;
  if(p.workingLabel) return <div data-testid="pack-master-applying" className="esl-pack-master-progress">
    <PackHeading eyebrow="MASTER A SONG" title="Applying your result…" subtitle={p.workingLabel}/>
    <div className="esl-pack-stage-panel" role="status">
      <div><progress aria-label="Applying mastering recipe"/><p><strong>Apply the selected recipe</strong><small>Processing your audio. The original stays unchanged.</small></p></div>
      <div><span aria-hidden="true">○</span><p><strong>Next: listen and compare</strong><small>Check loudness and true peak in Downloads when you’re ready.</small></p></div>
    </div>
  </div>;
  if(view==='genre')return <PackGenre available={p.recipes} busy={p.busy} onApply={p.onChooseResult} onBack={()=>setView('main')}/>;
  if(view==='export'&&p.artifact) return <PackMasterDeliver artifact={p.artifact} onBack={()=>setView('main')} onPro={p.onEdit}/>;
  if(view==='timeline') return <div data-testid="pack-master-edit">
    <button type="button" className="esl-pack-back" onClick={()=>setView('main')}>← Back</button>
    <PackHeading eyebrow="MASTER A SONG" title="More editing tools" subtitle="The timeline is available when you need it."/>
    <section className="esl-pack-source-timeline" aria-label="Source timeline">
      <h2>Master source · {p.name}</h2>
      <PackWave buffer={p.source} position={Math.min(1,p.playhead/p.source.duration)}/>
      <input type="range" aria-label="Seek on timeline" min={0} max={p.source.duration} step={.01} value={Math.min(p.source.duration,p.playhead)} onChange={e=>p.onSeek(Number(e.target.value))}/>
      <div className="esl-pack-time"><span>{packTime(p.playhead)}</span><span>{packTime(p.source.duration)}</span></div>{transport}
    </section>
    <div className="esl-pack-master-actions"><button type="button" className="esl-pack-secondary" onClick={p.onEdit}>Open full timeline tools</button><button type="button" className="esl-pack-primary" disabled={!p.canDownload} onClick={()=>setView('export')}>Review final WAV</button><button type="button" className="esl-pack-quiet" onClick={()=>setView('main')}>Hide editing tools</button></div>
    <PackNotice title="Timeline preview">The waveform and seek control use your actual audio. Arrangement editing is in the full timeline tools.</PackNotice>
    {p.resumeGuard}
  </div>;
  if(p.error) return <div data-testid="pack-master-error">
    <PackHeading eyebrow="MASTER A SONG" title="Your song is still here." subtitle="The last operation did not finish."/>
    <div className="esl-pack-error-panel" role="alert"><Glyph name="alert"/><div><strong>Processing could not complete</strong><p>{p.error}</p></div></div>
    {tape}
    <div className="esl-pack-master-actions"><button type="button" className="esl-pack-primary" onClick={p.onRetry}>Try again</button><button type="button" className="esl-pack-secondary" onClick={p.onKeep}>Keep current version</button></div>
    {p.resumeGuard}
  </div>;
  return <div data-testid="pack-master-ready">
    {tab==='rack'?<PackHeading eyebrow="MASTER A SONG" title="Hardware rack" subtitle="Deeper controls, when you want them."/>
    :tab==='diagnostics'?<PackHeading eyebrow="MASTER A SONG" title="Understand your sound" subtitle="Read the measurements, then decide what to change."/>
    :rendered&&p.canCompare&&!showRecipes?<div className="esl-pack-result-selected" data-testid="pack-master-result"><div><small>{rendered[1]}</small><h2>{rendered[2]}</h2><p>Current result · choose another recipe to replace it.</p></div><button className="esl-pack-secondary" type="button" onClick={chooseView}>Change result</button></div>
    :<><PackHeading eyebrow="MASTER A SONG" title="Pick a result" subtitle="Choose what fits your song. Then listen and download."/>{recipeCards}<button type="button" className="esl-pack-secondary esl-pack-with-gap" onClick={()=>setView('genre')}>Browse genre directions</button></>}
    {tabs}
    {tab==='tape'&&tape}
    {tab==='rack'&&<section className="esl-pack-empty-rack"><Glyph name="lock" size={42}/><h2>The hardware rack is part of Pro mode.</h2><p>Compressors, EQ and the full mastering chain live there.</p><div className="esl-pack-vactions"><button type="button" className="esl-pack-primary" onClick={p.onEdit}>Switch to Pro</button><button type="button" className="esl-pack-quiet" onClick={()=>setTab('tape')}>Back to Tape</button></div></section>}
    {tab==='diagnostics'&&<div className="esl-pack-upload-split"><div className="esl-pack-vactions"><section className="esl-pack-export-card" aria-label="Sonic analysis"><h2>Sonic analysis</h2><div className="esl-pack-source-meters">
      <div><small title="Average level, measured as RMS relative to full scale">Average source level</small><strong>{metric(p.measurements?.rms,'dBFS')}</strong></div><div><small title="Difference between the peak and average level">Peak above average</small><strong>{metric(p.measurements?.crest,'dB')}</strong></div><div><small title="The highest digital sample in the source">Highest sample level</small><strong>{metric(p.measurements?.peak,'dBFS')}</strong></div></div></section>
      <section className="esl-pack-export-card"><h2>Ready to finish your track?</h2><p>Review available recipes before applying them.</p><button className="esl-pack-primary esl-pack-with-gap" type="button" onClick={chooseView}>Review recipes</button></section></div>
      <aside><PackNotice title="Original or processed?">These measurements describe your original source. For rendered delivery loudness and true peak, use the WAV measurement in Downloads.</PackNotice></aside></div>}
    {tab==='tape'&&<button type="button" className="esl-pack-more-edit" onClick={()=>setView('timeline')}><Glyph name="sliders"/><span><strong>More editing tools (optional)</strong><small>Open the timeline and arrangement controls.</small></span><span aria-hidden="true">›</span></button>}
    <div className="esl-pack-master-bottom">
      <div><strong>{p.name}</strong><small>{p.playingChanged?'Result audio':'Original version'}</small></div><button className="esl-pack-settings" type="button" onClick={()=>seek(-5)} aria-label="Back 5 seconds in player">−5</button>
      <button className="esl-pack-audio-circle esl-pack-live-play" type="button" aria-label={p.playing?'Pause bottom player':'Play bottom player'} onClick={p.onPlay}><Glyph name={p.playing?'pause':'play'}/></button>
      <button className="esl-pack-settings" type="button" onClick={()=>seek(5)} aria-label="Forward 5 seconds in player">+5</button><span>{packTime(p.playhead)} / {packTime(output.duration)}</span>
      <button className="esl-pack-primary" type="button" disabled={!p.canDownload} onClick={()=>setView('export')}>Download your song</button><button className="esl-pack-quiet" type="button" onClick={p.onRemove}>Remove source</button>
    </div>
    {p.resumeGuard}
  </div>;
}
