import React,{useState} from 'react';
import type {BranchEntity,MergeStrategy} from '../../services/timelineBranchingService';
import {PackHeading} from './PackEntry';
import {PackNotice} from './PackAudio';
export type PackVersionView='branches'|'merge'|'history';
export type PackVersions={
  branches:BranchEntity[];active:string|null;busy:boolean;index:number;count:number;preview:boolean;hash:string;
  events:{proposalId:string;actionType:string;actorId:string;timestamp:number}[];
  error:string|null;mergeError:string|null;
  checkout:(id:string)=>Promise<void>;fork:(index:number,name:string)=>Promise<void>;
  merge:(request:{sourceBranchId:string;targetBranchId:string;strategy:MergeStrategy})=>Promise<boolean>;
  scrub:(index:number)=>void;restore:(index:number)=>void;latest:()=>void;
};
const strategies:[MergeStrategy,string,string][]=[
  ['OURS','Keep target changes','Prefer target changes when the same item conflicts.'],
  ['THEIRS','Use source changes','Prefer source changes when the same item conflicts.'],
  ['MANUAL','Stop on a conflict','Leave both branches untouched if any conflicting edits are detected.'],
];
const action=(type:string)=>type.toLowerCase().replaceAll('_',' ').replace(/^./,char=>char.toUpperCase());
export function PackProVersions({view,data:p,onView,onTimeline,preview}:{view:PackVersionView;data:PackVersions;onView:(view:PackVersionView)=>void;onTimeline:()=>void;preview:React.ReactNode}){
  const [name,setName]=useState('');
  const [source,setSource]=useState('');
  const [target,setTarget]=useState('');
  const [strategy,setStrategy]=useState<MergeStrategy>('MANUAL');
  const [mergeReady,setMergeReady]=useState(false);
  const [restoreReady,setRestoreReady]=useState(false);
  const current=p.branches.find(b=>b.id===p.active);
  const targetId=p.branches.some(b=>b.id===target)?target:current?.id??'';
  const sourceId=p.branches.some(b=>b.id===source)?source:p.branches.find(b=>b.id!==targetId)?.id??'';
  const sourceName=p.branches.find(b=>b.id===sourceId)?.name??'';
  const targetName=p.branches.find(b=>b.id===targetId)?.name??'';
  const available=!!current&&!p.busy;
  async function fork(evt:React.FormEvent,index:number){evt.preventDefault();if(!name.trim()||!available)return;await p.fork(index,name.trim());setName('');}
  const ForkForm=({index,label}:{index:number;label:string})=><form className="esl-pack-mix-panel esl-pack-pro-form" onSubmit={e=>void fork(e,index)}><strong>{label}</strong><label>New branch name<input value={name} maxLength={72} onChange={e=>setName(e.target.value)}/></label><p>The current branch stays unchanged.</p><button className="esl-pack-primary" type="submit" disabled={!available||!name.trim()}>Create new branch</button></form>;
  if(view==='branches')return <>
    <PackHeading eyebrow="TIMELINE" title="Branches" subtitle="Keep different versions of the same arrangement."/>
    <div className="esl-pack-pro-grid">
      <div className="esl-pack-vactions"><section className="esl-pack-mix-panel"><strong>Your branches</strong>
        {!p.branches.length&&<p>No branches are available until the session opens.</p>}
        <ul className="esl-pack-pro-branch-list">{p.branches.map(branch=><li key={branch.id} data-active={branch.id===p.active}><div><strong>{branch.name}</strong><small>{branch.headIndex} {branch.headIndex===1?'change':'changes'}{branch.parentBranchId?' · forked at '+branch.forkIndex:''}</small></div><button type="button" className="esl-pack-secondary" disabled={p.busy||branch.id===p.active} onClick={()=>void p.checkout(branch.id)}>{branch.id===p.active?'Current':'Open branch'}</button></li>)}</ul>
        <button type="button" className="esl-pack-primary esl-pack-with-gap" disabled={!available||p.branches.length<2} onClick={()=>{setMergeReady(false);onView('merge');}}>Merge branches</button>
      </section>{ForkForm({index:current?.headIndex??0,label:'Create a branch'})}</div>
      <aside className="esl-pack-vactions"><PackNotice title="Your versions stay separate">Switching a branch only changes which version you are working on. Merge into another version only when you choose.</PackNotice><button className="esl-pack-secondary" type="button" onClick={()=>onView('history')}>View branch history</button></aside>
    </div>
    {p.error&&<p className="esl-pack-error" role="alert">{p.error}</p>}
  </>;
  if(view==='merge')return <>
    <PackHeading eyebrow="BRANCHES" title="Merge two versions" subtitle="Choose a source, a target and how to handle conflicting edits."/>
    <section className="esl-pack-mix-panel esl-pack-pro-form">
      <div className="esl-pack-mix-export-grid">
        <label>Source branch<select value={sourceId} disabled={p.busy} onChange={e=>{setSource(e.target.value);setMergeReady(false);}}>{p.branches.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Target branch<select value={targetId} disabled={p.busy} onChange={e=>{setTarget(e.target.value);setMergeReady(false);}}>{p.branches.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </div>
      <fieldset className="esl-pack-pro-strategies"><legend>Conflict strategy</legend>{strategies.map(([id,label,note])=><label key={id}><input type="radio" name="esl-pack-pro-strategy" checked={strategy===id} disabled={p.busy} onChange={()=>{setStrategy(id);setMergeReady(false);}}/><span><strong>{label}</strong><small>{note}</small></span></label>)}</fieldset>
      <label className="esl-pack-pro-confirm"><input type="checkbox" checked={mergeReady} disabled={p.busy} onChange={e=>setMergeReady(e.target.checked)}/> Update {targetName||'the target'} with changes from {sourceName||'the source'}.</label>
      {p.mergeError&&<p className="esl-pack-error" role="alert">{p.mergeError.startsWith('MERGE_CONFLICT')?'These branches conflict. Nothing was merged. Choose a different strategy or return to the individual versions.':p.mergeError}</p>}
    </section>
    <div className="esl-pack-mix-export-buttons"><button type="button" className="esl-pack-primary" disabled={!available||!mergeReady||!sourceId||sourceId===targetId} onClick={()=>{void p.merge({sourceBranchId:sourceId,targetBranchId:targetId,strategy}).then(ok=>{if(ok){setMergeReady(false);onView('branches');}});}}>{p.busy?'Merging…':'Apply merge'}</button><button type="button" className="esl-pack-secondary" disabled={p.busy} onClick={()=>onView('branches')}>Cancel</button></div>
  </>;
  return <>
    <PackHeading eyebrow="TIMELINE" title="Time-travel history" subtitle="Preview a previous point before creating a branch or restoring it."/>
    <section className="esl-pack-mix-panel esl-pack-pro-form"><strong>Saved points</strong><p>{current?.name??'No branch selected'} · Point {p.index} of {p.count}</p>
      <label>Session history point<input aria-label="Session history point" type="range" min={0} max={p.count||1} step={1} value={p.index} disabled={!available||!p.count} onChange={e=>{p.scrub(Number(e.target.value));setRestoreReady(false);}}/></label>
      <div className="esl-pack-pro-history-steps"><button type="button" className="esl-pack-secondary" data-active={p.index===0} disabled={!available} onClick={()=>{p.scrub(0);setRestoreReady(false);}}>Start</button>{p.events.map((event,idx)=><button type="button" key={event.proposalId} className="esl-pack-secondary" aria-pressed={p.index===idx+1} disabled={!available} onClick={()=>{p.scrub(idx+1);setRestoreReady(false);}}>{idx+1} · {action(event.actionType)}</button>)}</div>
      {preview}
      {p.hash&&<p><b>State ID:</b> <code>{p.hash.slice(0,12)}</code></p>}
      <p>{p.preview?'Preview only. Editing is locked until you return to latest or create a branch.':'You are at the latest saved point on this branch.'}</p>
      <div className="esl-pack-pro-actions"><button type="button" className="esl-pack-secondary" onClick={onTimeline}>Open timeline at this point</button><button type="button" className="esl-pack-secondary" disabled={!available||!p.preview} onClick={()=>{p.latest();setRestoreReady(false);}}>Jump to latest</button></div>
    </section>
    <div className="esl-pack-mix-export-grid esl-pack-mix-next">{ForkForm({index:p.index,label:'Start a different version'})}
      <section className="esl-pack-mix-panel esl-pack-pro-form"><strong>Restore to this point</strong><p>Restoring removes later changes from the current branch. To preserve them, create a new branch from this point instead.</p><label className="esl-pack-pro-confirm"><input type="checkbox" disabled={!p.preview} checked={restoreReady} onChange={e=>setRestoreReady(e.target.checked)}/> Discard later changes on this branch</label><button type="button" className="esl-pack-secondary" disabled={!available||!p.preview||!restoreReady} onClick={()=>{p.restore(p.index);setRestoreReady(false);}}>Restore point</button></section>
    </div>
    {p.error&&<p className="esl-pack-error" role="alert">{p.error}</p>}
  </>;
}
