import React,{useMemo,useState} from 'react';
import type {EchoPluginParameterSchema} from '../../services/plugins/echoPlugin';
import {pluginRegistry} from '../../services/plugins/pluginRegistry';
import {PackHeading,Glyph} from './PackEntry';
import {PackSharedModal} from './PackShared';
import {PackNotice} from './PackAudio';
import type {PackProTimeline} from './PackPro';
const additions=['echo.utility.gain.v1','echo.vocal.comp.fet','echo.vocal.eq.clean'];
function ReadValue({parameter,value}:{parameter:EchoPluginParameterSchema;value:unknown}){
  return <span>{typeof value==='number'?Number(value.toFixed(4)):String(value)}{parameter.unit?' '+parameter.unit:''}</span>;
}
export function PackProHardware({view,t,onRoute,onRack}:{view:'rack'|'routing';t:PackProTimeline;onRoute:()=>void;onRack:()=>void}){
  const [selected,setSelected]=useState('');
  const [manifestId,setManifestId]=useState(additions[0]);
  const [catalog,setCatalog]=useState(false);
  const [instanceId,setInstanceId]=useState('');
  const [draft,setDraft]=useState<Record<string,number|string|boolean>>({});
  const tracks=t.state.tracks;
  const track=tracks.find(item=>item.trackId===selected)??tracks.find(item=>item.kind==='audio')??tracks.find(item=>item.kind!=='master');
  const disabled=t.busy||t.readOnly||!track;
  const manifests=useMemo(()=>additions.flatMap(id=>pluginRegistry.getManifest(id)??[]),[]);
  const inserts=track?.inserts??[];
  const active=inserts.find(plugin=>plugin.instanceId===instanceId);
  const activeManifest=active?pluginRegistry.getManifest(active.manifestId):null;
  const dispatch=async(actionType:Parameters<typeof t.onAction>[0]['actionType'],parameters:Record<string,unknown>)=>{
    if(!track||disabled)return false;
    return t.onAction({actionType,trackId:track.trackId,trackName:track.trackName,description:actionType.toLowerCase().replaceAll('_',' ')+' · '+track.trackName,parameters:{...parameters,trackId:track.trackId}});
  };
  const addInsert=async()=>{
    const id='pack-insert-'+Date.now();
    if(await dispatch('ADD_PLUGIN',{manifestId,instanceId:id})){setCatalog(false);setInstanceId(id);setDraft({});}
  };
  const chooseTrack=<label className="esl-pack-hardware-track">Track<select aria-label="Rack track" value={track?.trackId??''} onChange={e=>{setSelected(e.target.value);setInstanceId('');setDraft({});}}>{tracks.filter(item=>item.kind!=='master').map(item=><option key={item.trackId} value={item.trackId}>{item.trackName}</option>)}</select></label>;
  const pluginName=(id:string)=>pluginRegistry.getManifest(id)?.displayName??id;
  const output=track?.outputBusId?tracks.find(item=>item.trackId===track.outputBusId)?.trackName??'Unavailable bus':'Master';
  if(view==='routing')return <>
    <PackHeading eyebrow="TIMELINE" title="Routing Graph" subtitle="See where the track’s audio goes."/>
    <div className="esl-pack-mix-next"><PackNotice title="Interactive graph is unavailable">The signal path below is read from the session. Routing edits and cable-style editing are not available in this build.</PackNotice></div>
    <section className="esl-pack-mix-panel esl-pack-pro-form esl-pack-mix-next">{chooseTrack}<strong>Signal path preview</strong>
      <div className="esl-pack-mix-export-grid esl-pack-hardware-path"><div><Glyph name="wave"/><b>Audio tracks</b><small>{track?.trackName??'No source track'}</small></div><div><Glyph name="sliders"/><b>Insert processing</b><small>{inserts.length?inserts.map(item=>pluginName(item.manifestId)).join(' → '):'No inserts'}</small></div><div><Glyph name="target"/><b>Track output</b><small>{output}</small></div></div>
      {track?.sends?.length?<p>{track.sends.length} configured {track.sends.length===1?'send':'sends'}. Send editing is not part of this preview.</p>:null}
      <button type="button" className="esl-pack-secondary" onClick={onRack}>Open Plugin Rack</button>
    </section>
  </>;
  return <>
    <PackHeading eyebrow="TIMELINE" title="Plugin Rack" subtitle="See the insert order and make changes to the selected track."/>
    <div className="esl-pack-pro-grid">
      <div className="esl-pack-vactions">
        <section className="esl-pack-mix-panel esl-pack-pro-form">{chooseTrack}<strong>{track?.trackName??'Track'} · inserts</strong>
          {inserts.length?<ol className="esl-pack-pro-branch-list" aria-label="Insert order">{inserts.map((item,index)=><li key={item.instanceId} data-active={item.instanceId===active?.instanceId}>
            <button type="button" className="esl-pack-quiet" onClick={()=>{setInstanceId(item.instanceId);setDraft({});}}>{index+1}. {pluginName(item.manifestId)}</button><span>{item.enabled?'On':'Bypassed'}</span>
          </li>)}</ol>:<p>No inserts on this track yet.</p>}
          <label>Choose an insert<select aria-label="Choose an insert" value={manifestId} disabled={disabled} onChange={e=>setManifestId(e.target.value)}>{manifests.map(item=><option value={item.manifestId} key={item.manifestId}>{item.displayName}</option>)}</select></label>
          <div className="esl-pack-mix-export-buttons"><button type="button" className="esl-pack-primary" disabled={disabled} onClick={()=>void addInsert()}>Add insert</button><button type="button" className="esl-pack-secondary" disabled={disabled} onClick={()=>setCatalog(true)}>Browse plugin catalog</button></div>
        </section>
        {active&&activeManifest&&<section className="esl-pack-mix-panel esl-pack-pro-form"><strong>{activeManifest.displayName}</strong>
          {activeManifest.parameters.map(parameter=>{
            const applied=active.parameters[parameter.id]??parameter.defaultValue;
            const value=draft[parameter.id]??applied;
            return <div className="esl-pack-hardware-param" key={parameter.id}><label>{parameter.label}
              {parameter.type==='boolean'?<input type="checkbox" checked={Boolean(value)} disabled={disabled} onChange={e=>setDraft({...draft,[parameter.id]:e.target.checked})}/>
                :parameter.type==='enum'?<select value={String(value)} disabled={disabled} onChange={e=>setDraft({...draft,[parameter.id]:e.target.value})}>{parameter.options?.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}</select>
                :<input type="number" value={String(value)} min={parameter.min} max={parameter.max} step={parameter.step??1} disabled={disabled} onChange={e=>setDraft({...draft,[parameter.id]:e.target.value})}/>}
              </label><div><small>Applied: <ReadValue parameter={parameter} value={applied}/></small><button type="button" className="esl-pack-secondary" disabled={disabled||draft[parameter.id]===undefined||value===''||((parameter.type==='float'||parameter.type==='int')&&!Number.isFinite(Number(value)))} onClick={()=>void dispatch('SET_PLUGIN_PARAM',{instanceId:active.instanceId,paramId:parameter.id,value}).then(ok=>{if(ok)setDraft(previous=>{const next={...previous};delete next[parameter.id];return next;});})}>Apply {parameter.label}</button></div></div>;
          })}
          <div className="esl-pack-pro-actions"><button type="button" className="esl-pack-secondary" disabled={disabled||inserts.indexOf(active)<1} onClick={()=>void dispatch('REORDER_PLUGIN',{instanceId:active.instanceId,toIndex:inserts.indexOf(active)-1})}>Move earlier</button><button type="button" className="esl-pack-secondary" disabled={disabled||inserts.indexOf(active)>=inserts.length-1} onClick={()=>void dispatch('REORDER_PLUGIN',{instanceId:active.instanceId,toIndex:inserts.indexOf(active)+1})}>Move later</button><button type="button" className="esl-pack-quiet" disabled={disabled} onClick={()=>{if(window.confirm('Remove '+activeManifest.displayName+' from this track?'))void dispatch('REMOVE_PLUGIN',{instanceId:active.instanceId}).then(ok=>{if(ok){setInstanceId('');setDraft({});}});}}>Remove insert</button></div>
        </section>}
      </div>
      <aside className="esl-pack-vactions">
        <section className="esl-pack-mix-panel esl-pack-studio-inspector" aria-label="Insert signal path">
          <p className="esl-pack-eyebrow">SIGNAL PATH</p><h2>{track?.trackName??'No track selected'}</h2>
          <dl className="esl-pack-inspector-data"><div><dt>Active inserts</dt><dd>{inserts.filter(item=>item.enabled).length} / {inserts.length}</dd></div><div><dt>Output</dt><dd>{output}</dd></div></dl>
          <button type="button" className="esl-pack-secondary" onClick={onRoute}>View signal path</button>
          <PackNotice title="Changes affect the timeline">Audition the new chain below. The Simple Master result is not replaced.</PackNotice>
        </section>
      </aside>
    </div>
    {catalog&&<div className="esl-pack-share-root"><PackSharedModal id="P30" title="Add a plugin" onClose={()=>{if(!t.busy)setCatalog(false);}}>
      <PackHeading eyebrow="PLUGIN CATALOG" title="Add a plugin" subtitle={'Choose a supported insert for '+(track?.trackName??'this track')+'.'}/>
      <section data-testid="pack-pro-P30" className="esl-pack-mix-panel esl-pack-share-card">{manifests.map(item=><label key={item.manifestId} className="esl-pack-share-option">
        <input type="radio" name="pack-plugin-catalog" aria-label={item.displayName} checked={manifestId===item.manifestId} onChange={()=>setManifestId(item.manifestId)}/><strong>{item.displayName}</strong>
      </label>)}</section>
      <div className="esl-pack-share-actions"><button type="button" className="esl-pack-secondary" disabled={t.busy} onClick={()=>setCatalog(false)}>Cancel</button><button type="button" className="esl-pack-primary" disabled={disabled} onClick={()=>void addInsert()}>Insert selected plugin</button></div>
    </PackSharedModal></div>}
  </>;
}
