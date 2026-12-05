import React, {useState} from 'react';
import {Glyph,PackHeading,PackShell,type PackWorkspace} from './PackEntry';
import {PackDrop,PackNotice,PackRouteReview,isPackAudio,type PackRoleFile,type PackRole,packRoles,packRoleTypes} from './PackAudio';

type UploadProps={
  mode:'MULTI'|'SINGLE'; loading:boolean; label:string; loadError?:string|null;
  albumChecked:boolean; onAlbumChecked:()=>void; onAlbum:(files:File[])=>void;
  restoreAvailable:boolean; onRestore:()=>void; onMaster:(file:File)=>void; onMix:(files:PackRoleFile[])=>Promise<boolean>;
  onNavigate:(mode:PackWorkspace)=>void;onNavigateMixReview:(files:File[])=>void;onSettings:()=>void;onExit:()=>void;onPro:()=>void;
  master?:React.ReactNode; mix?:React.ReactNode; staged?:File[];isPro?:boolean;onSimple?:()=>void;
};
const steps=[['Add your song','Your original file is never changed.'],['Pick a result','Start with one clear goal for this version.'],['Listen and download','Compare with the original before keeping it.']];
export function PackWorkspaceFlow(p:UploadProps){
  const [staged,setStaged]=useState<File[]>(p.staged??[]);
  const [roles,setRoles]=useState<PackRoleFile[]>(p.staged?.length?packRoles(p.staged):[]);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const mix=p.mode==='MULTI';
  function selectFiles(files:File[]){
    if(!files.length)return;
    if(!files.every(isPackAudio)){setError('Choose audio files in a supported format. No files have been imported.');return;}
    setError('');
    if(mix){setRoles(packRoles(files));return;}
    if(files.length===1){p.onMaster(files[0]);return;}
    setStaged(files);
  }
  const screen=mix?(roles.length?'S03 Check file roles':p.mix?'S02 Mix workspace':'S01 Mix upload'):(staged.length?'X03 Import review':p.loading?'M02 Master loading':p.master?p.isPro?'P01 Master Pro':'M03 Simple Master':'M01 Master upload');
  return <PackShell context={mix?'Mix a Song':'Master a Song'} current={p.mode} screen={screen} onNavigate={p.onNavigate} onSettings={p.onSettings} onExit={p.onExit}>
    {mix ? (roles.length>0 ?
      <>
        <button type="button" className="esl-pack-back" disabled={busy} onClick={()=>{setRoles([]);setError('');}}>← Back</button>
        <PackHeading eyebrow="MIX IMPORT" title="Check the file roles" subtitle="Names can suggest a role. Your confirmation decides."/>
        <div className="esl-pack-roles">
          {roles.map(({file,role},index)=><div className="esl-pack-role-row" key={file.name+index}><span className={role==='Instrumental'?'pack-role-blue':'pack-role-orange'} aria-hidden="true"/><div><strong>{file.name}</strong><small>{packRoles([file])[0].role==='Other'?'No clear filename suggestion':'Suggested from the filename'}</small></div><select aria-label={'Role for '+file.name} disabled={busy} value={role} onChange={e=>setRoles(current=>current.map((item,i)=>i===index?{...item,role:e.target.value as PackRole}:item))}>{packRoleTypes.map(item=><option key={item}>{item}</option>)}</select></div>)}
        </div>
        <button type="button" className="esl-pack-primary" disabled={busy} onClick={async()=>{setBusy(true);setError('');try{const ok=await p.onMix(roles);if(ok)setRoles([]);else setError('The files could not be loaded. Check their format or go back and choose different files.');}finally{setBusy(false);}}}>{busy?'Loading your files…':'Use these roles'}</button>
        <PackNotice title="You approve the roles">Nothing is imported until you confirm. Your original recordings are unchanged.</PackNotice>
      </> : p.mix??<>
        <PackHeading eyebrow="MIX A SONG" title="Mix your song" subtitle="0 files added"/>
        <div className="esl-pack-narrow"><PackDrop label="Add your beat and your vocal" testId="pack-mix-input" onFiles={selectFiles}/><p className="esl-pack-helper">Choose your beat and your vocal recordings. Review their timing and balance before finishing.</p></div>
      </>) : (staged.length ?
      <PackRouteReview files={staged} onCancel={()=>setStaged([])} onAlbum={()=>{p.onAlbum(staged);setStaged([]);}} onMix={()=>p.onNavigateMixReview(staged)}/>
      : <>
        {(!p.isPro||!p.master)&&<div className="esl-pack-workspace-mode"><span>MASTER WORKSPACE</span><div aria-label="Workspace mode"><button type="button" aria-pressed={!p.isPro} onClick={p.onSimple}>Simple</button><button type="button" aria-pressed={!!p.isPro} onClick={p.onPro}>Pro</button></div></div>}
        {p.loading ? <>
          <PackHeading eyebrow="MASTER A SONG" title="Preparing your song." subtitle="Loading the source and reading its audio details."/>
          <div className="esl-pack-loading" role="status" data-testid="pack-shared-G23"><div className="esl-pack-loading-logo"><Glyph name="wave" size={42}/></div><div><span className="esl-pack-eyebrow">INPUT DETECTED</span><h2>{p.label||'Audio track'}</h2><p>Reading the source audio…</p><progress aria-label="Preparing audio"/><p>Preparing the console…</p></div></div>
        </> : p.master?? <>
          <PackHeading eyebrow="MASTER A SONG" title="Make your song sound finished." subtitle="Add your song. Choose a result. Listen and download."/>
          <div className="esl-pack-upload-split">
            <div className="esl-pack-vactions">
              <div id="studio-upload-card" data-testid="studio-upload-card"><PackDrop label="Add your song" testId="single-upload-input" onFiles={selectFiles}/></div>
              <button type="button" className="esl-pack-toggle" role="switch" aria-checked={p.albumChecked} onClick={p.onAlbumChecked}><span><strong>This song is part of an album</strong><small>Review a group of songs together.</small></span><i aria-hidden="true"/></button>
              <button type="button" className="esl-pack-quiet" disabled={!p.restoreAvailable} onClick={p.onRestore}>Restore saved settings</button>
            </div>
            <aside className="esl-pack-steps">{steps.map(([title,description],i)=><div key={title}><small>0{i+1}</small><strong>{title}</strong><p>{description}</p></div>)}</aside>
          </div>
        </>}
      </>)}
    {(error||p.loadError)&&<p className="esl-pack-error" role="alert">{error||p.loadError}</p>}
    </PackShell>;
}
