import React,{useEffect,useRef,useState} from 'react';
import {drumMachineService,type DrumKit,type DrumPattern,type DrumSound} from '../../services/drumMachineService';
import {PackHeading} from './PackEntry';
import {PackNotice} from './PackAudio';

const drumLanes=[['kick','Kick'],['snare','Snare'],['hihat','Hi-hat'],['perc','Perc'],['clap','Clap'],['tom','Tom']] as const;
const onsets=(p:DrumPattern)=>p.steps.reduce((n,step)=>n+Object.values(step.sounds).filter(Boolean).length,0);
export function PackBeatStudio({onBack}:{onBack:()=>void}){
  const [pattern,setPattern]=useState(()=>drumMachineService.createPattern('Custom drum pattern','trap',88));
  const [bpm,setBpm]=useState('88');
  const [preset,setPreset]=useState('empty');
  const [artifact,setArtifact]=useState<string|null>(null);
  const [playing,setPlaying]=useState(false);
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  const player=useRef<HTMLAudioElement>(null);
  const held=useRef<string|null>(null);
  const generation=useRef(0);
  const presets=drumMachineService.getPresets();
  const kits=drumMachineService.getKits();
  const number=Number(bpm),valid=Number.isInteger(number)&&number>=40&&number<=220;
  function release(){
    generation.current++;
    if(player.current){player.current.pause();player.current.removeAttribute('src');}
    if(held.current)URL.revokeObjectURL(held.current);
    held.current=null;
  }
  useEffect(()=>()=>release(),[]);
  function invalidate(){release();setPlaying(false);setArtifact(null);setError('');setWorking(false);}
  function changePreset(id:string){
    const selected=presets.find(item=>item.id===id);
    invalidate();setPreset(id);
    if(!selected){setPattern(drumMachineService.createPattern('Custom drum pattern',pattern.kit,valid?number:88));return;}
    const empty=drumMachineService.createPattern(selected.name,selected.kit,selected.bpm);
    setPattern({...empty,steps:empty.steps.map(step=>({...step,sounds:{...selected.steps.find(other=>other.stepIndex===step.stepIndex)?.sounds}}))});
    setBpm(String(selected.bpm));
  }
  function toggle(sound:DrumSound,i:number){
    invalidate();setPreset('custom');
    const sounds={...pattern.steps[i].sounds,[sound]:!pattern.steps[i].sounds[sound]} as Record<DrumSound,boolean>;
    setPattern(drumMachineService.updateStep(pattern,i,sounds));
  }
  async function produce(play:boolean){
    if(!valid||!onsets(pattern)||working)return;
    const token=generation.current;
    setWorking(true);setError('');
    try{
      let href=held.current;
      if(!href){
        const audio=await drumMachineService.exportPattern({...pattern,bpm:number},1);
        if(generation.current!==token)return;
        if(audio.size<=44)throw Error('No audio data');
        href=URL.createObjectURL(audio);held.current=href;
      }
      setArtifact(href);
      if(play&&player.current){
        if(player.current.getAttribute('src')!==href)player.current.src=href;
        await player.current.play();
      }
    }catch{
      if(generation.current===token)setError(play?'The pattern could not play here. If the WAV is ready, you can still download it.':'The pattern WAV could not be prepared.');
    }finally{if(generation.current===token)setWorking(false);}
  }
  function stop(){const audio=player.current;if(audio){audio.pause();audio.currentTime=0;}setPlaying(false);}
  return <div data-testid="pack-pro-P12">
    <PackHeading eyebrow="PRO HARDWARE" title="Beat studio" subtitle="Sketch a groove inside the rack."/>
    <div className="esl-pack-vactions">
      <section className="esl-pack-mix-panel esl-pack-pro-form">
        <h2>Drum machine</h2>
        <div className="esl-pack-beat-fields">
          <label>Pattern<select aria-label="Pattern" value={preset} onChange={e=>changePreset(e.target.value)}><option value="empty">Empty</option>{preset==='custom'&&<option value="custom" disabled>Custom pattern</option>}{presets.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label>Tempo · BPM<input aria-label="Tempo · BPM" type="number" min={40} max={220} step={1} value={bpm} onChange={e=>{invalidate();setPreset('custom');setBpm(e.target.value);}}/></label>
          <label>Kit<select aria-label="Drum kit" value={pattern.kit} onChange={e=>{invalidate();setPreset('custom');setPattern({...pattern,kit:e.target.value as DrumKit});}}>{kits.map(kit=><option key={kit.id} value={kit.id}>{kit.name}</option>)}</select></label>
        </div>
        <small>Timing: Straight. This renderer does not add swing.</small>
        <div className="esl-pack-layout-scroll" tabIndex={0} role="region" aria-label="16-step drum pattern"><div className="esl-pack-beat-grid">
          <div className="esl-pack-beat-lane esl-pack-beat-ruler"><strong>Step</strong>{Array.from({length:16},(_,i)=><span key={i}>{i+1}</span>)}</div>
          {drumLanes.map(([sound,label])=><div key={sound} className="esl-pack-beat-lane" data-kick={sound==='kick'}><strong>{label}</strong>{pattern.steps.map((step,i)=><button type="button" key={step.stepIndex} aria-label={label+' step '+(i+1)} aria-pressed={Boolean(step.sounds[sound])} onClick={()=>toggle(sound,i)}/>)}</div>)}
        </div></div>
        <div className="esl-pack-mix-export-buttons">
          <button type="button" className="esl-pack-secondary" disabled={!valid||!onsets(pattern)||working||playing} onClick={()=>void produce(true)}>Play pattern</button>
          <button type="button" className="esl-pack-secondary" disabled={!playing} onClick={stop}>Stop</button>
          {artifact?<a className="esl-pack-result-link" href={artifact} download="esl-drum-pattern.wav">Download pattern WAV</a>:<button type="button" className="esl-pack-primary" disabled={!valid||!onsets(pattern)||working} onClick={()=>void produce(false)}>{working?'Preparing…':'Prepare pattern WAV'}</button>}
        </div>
        <p role="status">{valid?onsets(pattern)+' hits across one bar.':'Enter a whole tempo between 40 and 220 BPM.'}</p>
        {error&&<p className="esl-pack-error" role="alert">{error}</p>}
        <audio ref={player} loop preload="none" onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)}/>
      </section>
      <PackNotice title="Local drum pattern">Preview and download use the same one-bar WAV. Downloading does not insert it into your timeline. Drag it into Mix if you want to use it.</PackNotice>
      <button type="button" className="esl-pack-secondary" onClick={onBack}>Back to Hardware Rack</button>
    </div>
  </div>;
}
