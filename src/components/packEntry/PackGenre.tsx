import React,{useState} from 'react';
import {PackHeading} from './PackEntry';
import './PackOfflineTools.css';
import {PackNotice} from './PackAudio';

export const localRecipes=[
 ['master-fast','Balanced release','Keep space and balance across the song'],
 ['master-loud','Loud & radio-ready','Bring out more level and impact'],
 ['pro-vocal-polish','Vocal polish','Bring vocals into focus'],
 ['podcast-cleanup','Spoken voice','Prioritize clarity in spoken audio'],
] as const;
export const localGenres=[
 ['General','master-fast'],['Rap / Hip Hop','master-loud'],['Electronic','master-loud'],
 ['Pop','master-fast'],['Rock','master-fast'],['R&B / Soul','master-fast'],['Vocals','pro-vocal-polish'],['Spoken / Broadcast','podcast-cleanup'],
] as const;
export function PackGenre({available,busy,onApply,onBack}:{available:ReadonlySet<string>;busy:boolean;onApply:(recipe:string)=>void;onBack:()=>void}){
 const [genre,setGenre]=useState('General');
 const mapped=localGenres.find(row=>row[0]===genre)?.[1]??'master-fast';
 const recipe=localRecipes.find(row=>row[0]===mapped)!;
 return <div data-testid="pack-M15"><button type="button" className="esl-pack-back" onClick={onBack}>‹ Back to Simple Master</button>
  <PackHeading eyebrow="MASTER A SONG" title="Pick a genre direction" subtitle="Choose a starting point, then listen to the real result."/>
  <div className="esl-pack-pro-grid"><section className="esl-pack-mix-panel esl-pack-pro-form">
   <strong>Music and voice</strong>
   <div className="esl-pack-offline-options" role="radiogroup" aria-label="Genre direction">{localGenres.map(([label])=><button type="button" className="esl-pack-secondary" key={label} role="radio" aria-checked={genre===label} onClick={()=>setGenre(label)}>{label}</button>)}</div>
  </section><section className="esl-pack-mix-panel esl-pack-pro-form">
   <strong>{recipe[1]}</strong><p>{recipe[2]}</p><button type="button" className="esl-pack-primary" disabled={busy||!available.has(mapped)} onClick={()=>{onBack();onApply(mapped);}}>Apply genre direction</button>
   <PackNotice title="Starting point, not a genre model">Several genres use the same available recipe. Your source is preserved.</PackNotice>
  </section></div>
 </div>;
}
