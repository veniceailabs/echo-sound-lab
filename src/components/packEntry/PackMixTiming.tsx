import React,{useState} from 'react';
import type {Stem} from '../../types';
import type {CanonicalStemRenderPlan} from '../../services/canonicalStemRenderService';
import type {ProofTrainerCompLane,ProofTrainerCompLaneCandidate,ProofTrainerCompSegment,ProofTrainerTrackAnalysis} from '../../services/sessionAlignmentService';
import {PackHeading} from './PackEntry';
import {PackNotice,PackWave,packTime} from './PackAudio';
export type PackTakeLane=ProofTrainerCompLane&{activeCandidateId:string|null};
export type PackMixTiming={
  plan:CanonicalStemRenderPlan|null;
  tracks:ProofTrainerTrackAnalysis[];
  lanes:PackTakeLane[];
  playingSegment:string|null;
  onChoose:(laneId:string,candidateId:string)=>void;
  onResetTake:(laneId:string)=>void;
  onAudition:(candidate:ProofTrainerCompLaneCandidate,lane:PackTakeLane)=>void;
  onSegment:(segment:ProofTrainerCompSegment)=>void;
  onTrim:(segmentId:string,edge:'start'|'end',delta:number)=>void;
  onResetTrim:(segmentId:string)=>void;
  onSlip:(id:string,nextStartMs:number)=>void;
  onResetSlip:(id:string)=>void;
  onAdd:(e:React.ChangeEvent<HTMLInputElement>)=>Promise<void>;
  uploading:boolean;
};
const ms=(n:number)=>(n/1000).toFixed(2)+' s';
type Sources={stems:Stem[];channels:Record<string,{muted:boolean;solo:boolean}>;onMute:(id:string)=>void;onSolo:(id:string)=>void;timing:PackMixTiming;onTakes:()=>void;onTimeline:()=>void;onRecord:()=>void;view:'takes'|'timeline'};
export function PackMixTimingView(p:Sources){
  const {timing:t}=p;
  const [selected,setSelected]=useState<string|null>(null);
  const [zoom,setZoom]=useState(false);
  const active=t.tracks.find(track=>track.trackId===selected);
  const activeComp=t.lanes.some(lane=>lane.candidates.some(candidate=>candidate.track_id===selected));
  const seconds=Math.max(.01,t.plan?.durationSec??1);
  if(p.view==='takes')return <>
    <PackHeading eyebrow="MIX A SONG" title="Choose your vocal takes" subtitle="Audition the detected slices and choose what goes into the mix."/>
    <div className="esl-pack-mix-take-grid">
      <div className="esl-pack-vactions">
      {!t.lanes.length&&<PackNotice title="No vocal takes found">Add or record a vocal source with detectable audio first.</PackNotice>}
      {t.lanes.map(lane=><section className="esl-pack-mix-panel" key={lane.lane_id}><strong>{lane.section_name} · {lane.lane_role}</strong>
        {lane.candidates.map(candidate=>{const source=p.stems.find(stem=>stem.id===candidate.track_id);const active=lane.activeCandidateId===candidate.candidate_id;const track=t.tracks.find(track=>track.trackId===candidate.track_id);
          return <article className="esl-pack-mix-take" key={candidate.candidate_id}>
            <div><b>{source?.name??candidate.file_name}</b><span>{active?'Selected take':ms(candidate.duration_ms)}</span></div>
            {source&&<PackWave buffer={source.buffer} viewHeight={56} sourceStart={Math.max(0,candidate.start_ms-(track?.start_timestamp_ms??0))/1000} sourceLength={candidate.duration_ms/1000} label={'Detected slice in '+source.name}/>}
            <div><small>{ms(candidate.start_ms)} to {ms(candidate.end_ms)}</small><button type="button" className="esl-pack-secondary" onClick={()=>t.onAudition(candidate,lane)}>Audition take</button><button type="button" className="esl-pack-secondary" disabled={active} onClick={()=>t.onChoose(lane.lane_id,candidate.candidate_id)}>Use this take</button></div>
          </article>;
        })}
        {lane.assembled_segments.map(segment=><div key={segment.segment_id} className="esl-pack-mix-trims"><p><b>Selected slice:</b> {ms(segment.comp_start_ms)} to {ms(segment.comp_end_ms)}</p>
          <button type="button" className="esl-pack-secondary" onClick={()=>t.onSegment(segment)}>{t.playingSegment===segment.segment_id?'Stop slice':'Audition selected slice'}</button>
          {(['start','end'] as const).flatMap(edge=>[-10,10].map(delta=><button type="button" className="esl-pack-secondary" key={edge+delta} onClick={()=>t.onTrim(segment.segment_id,edge,delta)}>{edge==='start'?'Start':'End'} {delta>0?'+':''}{delta} ms</button>))}
          <button type="button" className="esl-pack-quiet" onClick={()=>t.onResetTrim(segment.segment_id)}>Reset trim</button>
        </div>)}
        <button type="button" className="esl-pack-quiet" onClick={()=>t.onResetTake(lane.lane_id)}>Reset take choice</button>
      </section>)}</div>
      <aside className="esl-pack-mix-panel"><strong>Session notes</strong><p>Only the chosen sections go into the render. Auditioning a take does not select it.</p><button type="button" className="esl-pack-secondary" onClick={p.onTimeline}>Open session layout</button></aside>
    </div>
  </>;
  return <>
    <PackHeading eyebrow="MIX A SONG" title="Session layout" subtitle="Review the timing and levels of the regions used in the mix."/>
    <section className="esl-pack-mix-panel">
      <div className="esl-pack-layout-head"><strong>Aligned sources</strong><div><label className="esl-pack-mix-add esl-pack-secondary">{t.uploading?'Adding…':'+ Track'}<input aria-label="Add track" type="file" accept="audio/*,.wav,.mp3,.aiff,.flac,.m4a" multiple disabled={t.uploading} onChange={event=>{const input=event.currentTarget;void t.onAdd(event).finally(()=>{input.value='';});}}/></label><button type="button" className="esl-pack-secondary" aria-pressed={zoom} onClick={()=>setZoom(!zoom)}>{zoom?'Fit timeline':'Zoom in'}</button></div></div>
      <div className="esl-pack-layout-scroll" tabIndex={0} aria-label="Mix timeline">
        <div className="esl-pack-layout-grid" data-zoom={zoom}>
          <div className="esl-pack-layout-ruler"><small>Timeline</small><div>{Array.from({length:5},(_,idx)=><span key={idx}>{seconds<10?(seconds*idx/4).toFixed(1)+'s':packTime(seconds*idx/4)}</span>)}</div></div>
          {t.tracks.map(track=>{
            const source=p.stems.find(stem=>stem.id===track.trackId);if(!source)return null;
            const channel=p.channels[track.trackId];const entries=t.plan?.entries.filter(item=>item.stemId===track.trackId)??[];
            return <div className="esl-pack-layout-lane" key={track.trackId}>
              <div><button type="button" aria-pressed={selected===track.trackId} className="esl-pack-layout-name" title={source.name} onClick={()=>setSelected(track.trackId)}>{source.name}</button><span className="esl-pack-layout-toggle"><button type="button" aria-label={'Mute '+source.name} aria-pressed={channel?.muted??false} onClick={()=>p.onMute(track.trackId)}>M</button><button type="button" aria-label={'Solo '+source.name} aria-pressed={channel?.solo??false} onClick={()=>p.onSolo(track.trackId)}>S</button></span></div>
              <div className="esl-pack-layout-spans">{entries.length?entries.map((region,index)=><button type="button" key={index} aria-pressed={selected===track.trackId} aria-label={source.name+' region '+(index+1)} title={source.name+' · '+ms(region.startTimeSec*1000)} onClick={()=>setSelected(track.trackId)} data-vocal={track.kind==='vocal'} style={{left:`${100*region.startTimeSec/seconds}%`,width:`${Math.min(100-100*region.startTimeSec/seconds,100*region.durationSec/seconds)}%`}}><PackWave buffer={region.buffer} viewHeight={30} sourceStart={region.offsetSec} sourceLength={region.durationSec} label="Region waveform"/></button>):<small>Not included in the current mix</small>}</div>
            </div>;
          })}
        </div>
      </div>
      {active&&<div className="esl-pack-mix-trims"><p><strong>{p.stems.find(stem=>stem.id===active.trackId)?.name}</strong> · {activeComp?'Timing follows the chosen vocal slice.':'Start '+ms(active.start_timestamp_ms)}</p>
        {!activeComp&&[-10,10].map(delta=><button type="button" className="esl-pack-secondary" key={delta} disabled={delta<0?active.start_timestamp_ms<=0:active.start_timestamp_ms>=Math.max(0,Math.round(seconds*1000)-(active.trim_end_ms-active.trim_start_ms))} onClick={()=>t.onSlip(active.trackId,Math.max(0,active.start_timestamp_ms+delta))}>Slip {delta>0?'+':''}{delta} ms</button>)}
        {!activeComp&&<button type="button" className="esl-pack-quiet" onClick={()=>t.onResetSlip(active.trackId)}>Reset timing</button>}
      </div>}
    </section>
    <div className="esl-pack-mix-next"><PackNotice title="Split is unavailable">The timeline displays the regions used by playback and export. Choose or trim vocal slices in vocal takes.</PackNotice></div>
    <div className="esl-pack-mix-export-buttons"><button type="button" className="esl-pack-secondary" onClick={p.onTakes}>Choose vocal takes</button><button type="button" className="esl-pack-secondary" onClick={p.onRecord}>Record a vocal</button></div>
  </>;
}
