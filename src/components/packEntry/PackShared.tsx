import React,{useEffect,useRef,useState} from 'react';
import i18n from '../../i18n';
import {listCapabilitiesForTemplate,type AccPolicyTemplateName} from '../../services/capabilities';
import {type EngineMode,type HistoryEntry} from '../../types';
import type {SessionState} from '../../services/sessionManager';
import {historyManager} from '../../services/historyManager';
import {Glyph,PackHeading} from './PackEntry';
import {PackNotice} from './PackAudio';
import './PackShared.css';

import type {Section} from './PackSharedContext';
export type Confirmation={id:string;title:string;detail:string;button:string;run:()=>void};
const panels=[
  ['mode','Simple or Pro','Choose your Master workspace','sliders'],
  ['governance','Review preferences','Choose when the studio asks for approval','lock'],
  ['display','Display preferences','Review the studio palette','screen'],
  ['language','Language','Choose an interface language','file'],
  ['network','Network diagnostics','Manage optional connection notes','wave'],
  ['system','System status','Check features available in this browser','target'],
  ['about','About and support','Version, feedback and help','info'],
] as const;
const modes=[['FRIENDLY','Simple','Guided mastering, quick choices and comparison'],['ADVANCED','Pro','Detailed tracks, processing controls and timeline']] as const;
const reviews=[['FULL_AUTONOMY','Full Autonomy','Low and medium risk actions can run without a prompt. High risk actions still require review.'],['CO_PILOT','Co-Pilot','Low risk actions can run without a prompt. Medium and high risk actions need review.'],['STRICT_REVIEW','Strict Review','Every governed action requires review.']] as const;
const language=[['en','English'],['es','Español'],['ko','한국어']] as const;
const stages=[
 ['Add your song','Start with your original WAV or another supported audio file.','Open Master a Song'],
 ['Pick a result','Try a quick recipe in Simple mode or open the Pro timeline to choose what changes.','Open Master a Song'],
 ['Listen','Play the result. Check what changed before deciding if it serves the song.','Open Master a Song'],
 ['Compare','Use Original and Result to hear the change. Your original remains unchanged.','Open Master a Song'],
 ['Download','When a completed render is available, review the WAV and download it.','Open Master a Song']
] as const;
const sectionIds:Record<Section,string>={settings:'G01',mode:'G02',governance:'G03',display:'G04',language:'G05',network:'G06',system:'G07',history:'G08',about:'G22',feedback:'G13',restore:'G11',tour:'G12',chat:'G10'};
const formatDate=(n:number)=>Number.isFinite(n)?new Date(n).toLocaleString():'Unknown';
const networkDefaults={ssid:'',proxy:'',isLocal:true};
type Network=typeof networkDefaults;
type Props={
 section:Section|null;open:(s:Section|null)=>void;mode:EngineMode;onMode:(x:EngineMode)=>void;
 review:AccPolicyTemplateName;onReview:(x:AccPolicyTemplateName)=>void;version:string;session:SessionState|null;
 onRestore:()=>void;onForget:()=>Promise<void>;onOpenMaster:()=>void;onCopyDebug:()=>void;onHome?:()=>void;
 confirmation:Confirmation|null;onAsk:(c:Confirmation|null)=>void;
 chat:React.ReactNode;onHistoryRestore:(entry:HistoryEntry)=>void;canRestoreHistory:(entry:HistoryEntry)=>boolean;
};
type ButtonProps=React.ButtonHTMLAttributes<HTMLButtonElement>&{kind?:'primary'|'secondary'|'quiet';key?:React.Key};
const Button=({kind='secondary',children,...rest}:ButtonProps)=><button type="button" className={'esl-pack-'+kind} {...rest}>{children}</button>;
function Card({title,children}:{title?:string;children?:React.ReactNode;key?:React.Key}){return <section className="esl-pack-mix-panel esl-pack-share-card">{title&&<h2>{title}</h2>}{children}</section>;}
const Action=({children}:{children:React.ReactNode})=><div className="esl-pack-share-actions">{children}</div>;
export function PackSharedModal({id,title,onClose,children}:{id:string;title:string;onClose:()=>void;children:React.ReactNode;key?:React.Key}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const d=ref.current;d?.showModal();return()=>d?.close();},[]);
 return <dialog ref={ref} className="esl-pack-share-dialog" data-testid={'pack-shared-'+id} aria-label={title} onCancel={e=>{e.preventDefault();onClose();}}>
  <button type="button" aria-label="Close dialog" className="esl-pack-settings esl-pack-share-close" onClick={onClose}><Glyph name="close" size={20}/></button>
  {children}
 </dialog>;
}
function getNotes():Network{try{const n=JSON.parse(localStorage.getItem('esl-pack-network-notes')||'null');return typeof n?.ssid==='string'&&typeof n?.proxy==='string'&&typeof n?.isLocal==='boolean'?n:networkDefaults;}catch{return networkDefaults;}}
function browserStatus(){
 return [
  ['Browser online',navigator.onLine?'Reported online':'Reported offline'],
  ['Web Audio',typeof AudioContext==='function'?'Browser supports Web Audio':'Not detected in this browser'],
  ['Microphone capture',navigator.mediaDevices?.getUserMedia?'Supported · site permission not checked':'Not detected in this browser'],
  ['Local video',typeof MediaRecorder==='function'&&typeof HTMLCanvasElement.prototype.captureStream==='function'?'Browser APIs supported':'Not detected in this browser'],
  ['External processing','Not checked by this screen'],
 ] as [string,string][];
}
export function PackShared(p:Props){
 const [filter,setFilter]=useState('all');
 const [entries,setEntries]=useState<HistoryEntry[]>([]);
 const [tour,setTour]=useState(0);
 const [locale,setLocale]=useState(i18n.resolvedLanguage?.slice(0,2)||i18n.language?.slice(0,2)||'en');
 const [notice,setNotice]=useState('');
 const [network,setNetwork]=useState<Network>(getNotes);
 const [system,setSystem]=useState(browserStatus);
 const [subject,setSubject]=useState('');
 const [feedback,setFeedback]=useState('');
 const section=p.section;
 useEffect(()=>{setNotice('');if(section==='history'){setEntries(historyManager.getAllEntries().reverse());setFilter('all');}if(section==='tour')setTour(0);if(section==='system')setSystem(browserStatus());},[section]);
 const close=()=>p.open(null);
 const caption=section==='settings'?['Settings','Tune the interface. Keep your sound in your hands.']:section==='mode'?['Simple and Pro','Choose the Master workspace controls you want.']:section==='governance'?['Keep control of changes','Choose how ESL asks before a governed action.']:section==='display'?['Make the room yours','Orange for actions. Blue for audio and information.']:section==='language'?['Choose your language','Choose a language for the supported parts of the studio.']:section==='network'?['Network diagnostics','Optional local connection notes.']:section==='system'?['What is available here','Check capabilities without uploading anything.']:section==='history'?['Processing history','See recorded actions and open an available point.']:section==='about'?['Echo Sound Lab','VENICEAI LABS · Second Light OS']:section==='feedback'?['Send feedback','Write down what happened and where.']:section==='chat'?['Echo Chat','A local guide to the current song. This review chat cannot change the audio.']:section==='restore'?['Restore session?','A previous session’s settings were found in this browser.']:[stages[tour][0],stages[tour][1]];
 const modalTitle=caption[0];
 const dataTest=section==='history'&&!entries.some(e=>filter==='all'||e.action===filter)?'G09':section==='tour'?['G12','G12b','G12c','G12d','G12e'][tour]:section?sectionIds[section]:'';
 const visibleHistory=entries.filter(e=>filter==='all'||e.action===filter);
 const ask=(c:Confirmation)=>p.onAsk(c);
 const feedbackContent=`Echo Sound Lab ${p.version}\n${subject.trim()}\n\n${feedback.trim()}`;
 const submit=async()=>{try{await navigator.clipboard.writeText(feedbackContent);setNotice('Feedback copied. Nothing was sent.');}catch{setNotice('Clipboard unavailable. Select and copy the feedback text manually.');}};
 if(!section&&!p.confirmation)return null;
 return <div className="esl-pack-share-root">
  {section&&<PackSharedModal key={section} id={dataTest} title={modalTitle} onClose={close}>
   {section!=='settings'&&!['history','tour','restore'].includes(section)&&<Button kind="quiet" onClick={()=>p.open('settings')}>← Back to Settings</Button>}
   {section==='settings'?<h1 className="esl-pack-share-settings-title">{modalTitle}</h1>:<PackHeading eyebrow={section==='tour'?'STUDIO TOUR':section==='history'?'YOUR WORKSPACE':'STUDIO SETTINGS'} title={modalTitle} subtitle={caption[1]}/>}
   {notice&&<p role="status" className="esl-pack-share-note">{notice}</p>}
   {section==='settings'&&<div className="esl-pack-share-grid">
    <div className="esl-pack-share-settings-list">{panels.map(([s,label,description,icon])=><button className="esl-pack-share-row" type="button" key={s} onClick={()=>p.open(s)}><Glyph name={icon} size={21}/><span><strong>{label}</strong><small>{description}</small></span><span aria-hidden="true">›</span></button>)}</div>
    <aside className="esl-pack-share-settings-actions" aria-labelledby="pack-your-studio"><h2 id="pack-your-studio">Your studio</h2><Button onClick={()=>p.open('history')}>Processing history</Button><Button onClick={()=>p.open('tour')}>Replay studio tour</Button><Button onClick={()=>p.open('chat')}>Echo Chat</Button><Button disabled={!p.session} onClick={()=>p.open('restore')}>Restore saved session</Button><Button onClick={()=>p.open('feedback')}>Send feedback</Button>{p.onHome&&<Button onClick={()=>{close();p.onHome?.();}}>Studio Home</Button>}</aside>
   </div>}
   {section==='mode'&&<><Card>{modes.map(([id,label,hint])=><label className="esl-pack-share-option" key={id}><input type="radio" name="pack-engine-mode" aria-label={label} checked={p.mode===id} onChange={()=>p.onMode(id)}/><span><strong>{label}</strong><small>{hint}</small></span></label>)}</Card><PackNotice title="Your source does not change">Selecting a workspace does not process or replace the audio.</PackNotice></>}
   {section==='governance'&&<><Card>{reviews.map(([id,label,hint])=><label className="esl-pack-share-option" key={id}><input type="radio" name="pack-review-mode" aria-label={label} checked={p.review===id} onChange={()=>p.onReview(id)}/><span><strong>{label}</strong><small>{hint}</small></span></label>)}</Card><Card title="Effective policy">{listCapabilitiesForTemplate(p.review).map(entry=><div className="esl-pack-share-fact" key={entry.capability}><span>{entry.capability.replace(/_/g,' ').toLowerCase()}</span><strong>{entry.riskTier} · {entry.requiresACC?'Needs approval':'Allowed'}</strong></div>)}</Card></>}
   {section==='display'&&<Card title="Dark theme"><div className="esl-pack-share-color"><span style={{background:'var(--pack-orange)'}}/> Action orange <span style={{background:'#66a9ff'}}/> Audio blue</div><p>This redesign uses the dark palette. A light-theme version is not available in this review.</p></Card>}
   {section==='language'&&<><Card>{language.map(([id,label])=><label className="esl-pack-share-option" key={id}><input type="radio" name="pack-language" aria-label={label} checked={locale===id} onChange={()=>{void i18n.changeLanguage(id).then(()=>{setLocale(id);setNotice('Saved for interface text with translations. Some review screens remain in English.');}).catch(()=>setNotice('The language preference could not be changed.'));}}/><strong>{label}</strong></label>)}</Card><PackNotice title="Translation coverage varies">These review labels remain in English until translated. Your preference applies where translations are available.</PackNotice></>}
   {section==='network'&&<><Card title="Local routing notes"><label className="esl-pack-share-field"><span>SSID</span><input value={network.ssid} maxLength={100} onChange={e=>setNetwork({...network,ssid:e.target.value})}/></label><label className="esl-pack-share-field"><span>Proxy / Gateway</span><input value={network.proxy} maxLength={180} onChange={e=>setNetwork({...network,proxy:e.target.value})}/></label><label><input type="checkbox" checked={network.isLocal} onChange={e=>setNetwork({...network,isLocal:e.target.checked})}/> Local connection note</label><Button kind="primary" onClick={()=>{try{localStorage.setItem('esl-pack-network-notes',JSON.stringify(network));setNotice('Notes saved in this browser.');}catch{setNotice('Browser storage is unavailable.');}}}>Save diagnostic notes</Button></Card><PackNotice title="Notes only">Do not enter credentials. These notes stay in this browser and do not change the device’s proxy, gateway or network.</PackNotice></>}
   {section==='system'&&<><Card title="This browser">{system.map(([label,value])=><div className="esl-pack-share-fact" key={label}><span>{label}</span><strong>{value}</strong></div>)}<Button onClick={()=>setSystem(browserStatus())}>Run checks again</Button></Card><PackNotice title="Checked on this device">No provider, desktop engine or microphone permission is probed here.</PackNotice></>}
   {section==='history'&&<><Action><label className="esl-pack-share-field"><span>Filter actions</span><select aria-label="Filter actions" value={filter} onChange={e=>setFilter(e.target.value)}>{[['all','All actions'],['upload','Uploads'],['preset_apply','Presets'],['eq_change','EQ adjustments'],['echo_action','Echo actions'],['commit','Committed changes']].map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label><Button disabled={!entries.length} onClick={()=>ask({id:'G15',title:'Clear all history?',detail:'This removes the processing history in this browser. It does not delete your original files.',button:'Clear all history',run:()=>{historyManager.clear();setEntries([]);}})}>Clear history</Button></Action>
     {visibleHistory.length?<Card title="Recent actions">{visibleHistory.map(e=><div key={e.id} className="esl-pack-share-history"><div><strong>{e.description}</strong><small>{formatDate(e.timestamp)}</small></div><Button disabled={!p.canRestoreHistory(e)} onClick={()=>ask({id:'G16',title:'Restore this point?',detail:'Use this processing configuration for the current matching source. It does not restore a deleted audio file.',button:'Restore this point',run:()=>{p.onHistoryRestore(e);close();}})}>Restore point</Button></div>)}</Card>:<Card title={entries.length?'No matching history':'No processing history yet'}><p>{entries.length?'Try another filter.':'Actions recorded by the workspace will appear here.'}</p></Card>}
     <PackNotice title="History is not a backup">Saved entries do not include audio. Restore is only offered for an applicable point in the current source’s active session.</PackNotice></>}
   {section==='restore'&&<><Card title={p.session?.fileName||'No saved session'}>{p.session&&<><p>Saved {formatDate(p.session.savedAt)} · {p.session.activeMode}</p><p>The source audio is not saved here. Re-import the original file if requested.</p></>}</Card><Action><Button onClick={close}>Not now</Button>{p.session&&<><Button kind="primary" onClick={p.onRestore}>Restore session</Button><Button kind="quiet" onClick={()=>ask({id:'G14',title:'Discard saved session?',detail:'This removes the saved settings from this browser. It does not delete the original audio file.',button:'Discard saved settings',run:()=>{void p.onForget();close();}})}>Discard saved settings</Button></>}</Action></>}
   {section==='tour'&&<><Card title={'Step '+(tour+1)+' of '+stages.length}><p>{caption[1]}</p><Button onClick={()=>{close();p.onOpenMaster();}}>{stages[tour][2]}</Button></Card><Action><Button disabled={tour===0} onClick={()=>setTour(n=>n-1)}>Back</Button><Button kind="primary" onClick={()=>tour===stages.length-1?close():setTour(n=>n+1)}>{tour===stages.length-1?'Finish tour':'Next'}</Button></Action></>}
   {section==='about'&&<><Card title="We protect your sound before we change it."><p>Version {p.version}</p><p>Compare with the original. Keep the export you choose.</p></Card><Action><Button onClick={()=>p.open('feedback')}>Send feedback</Button><Button onClick={()=>p.open('system')}>View system status</Button><Button onClick={p.onCopyDebug}>Copy debug info</Button></Action><p>Debug info may include the file name or browser details. Review it before sharing.</p></>}
   {section==='chat'&&<div className="esl-pack-share-chat">{p.chat}</div>}
   {section==='feedback'&&<><Card><label className="esl-pack-share-field"><span>What were you doing?</span><input value={subject} maxLength={120} onChange={e=>setSubject(e.target.value)}/></label><label className="esl-pack-share-field"><span>What happened?</span><textarea rows={5} value={feedback} maxLength={2000} onChange={e=>setFeedback(e.target.value)}/></label><p>No audio or diagnostic information is attached automatically.</p></Card><Action><Button kind="primary" disabled={!subject.trim()||!feedback.trim()} onClick={()=>void submit()}>Copy feedback</Button><Button disabled={!subject.trim()||!feedback.trim()} onClick={()=>{window.location.href='mailto:liveconsciouslyllc@gmail.com?subject='+encodeURIComponent('Echo Sound Lab feedback: '+subject.trim())+'&body='+encodeURIComponent(feedbackContent);}}>Open email draft</Button></Action></>}
  </PackSharedModal>}
  {p.confirmation&&<PackSharedModal key={p.confirmation.id} id={p.confirmation.id} title={p.confirmation.title} onClose={()=>p.onAsk(null)}>
    <PackHeading eyebrow="REVIEW YOUR CHOICE" title={p.confirmation.title} subtitle={p.confirmation.detail}/>
    <Action><Button autoFocus onClick={()=>p.onAsk(null)}>Cancel</Button><Button kind="primary" onClick={()=>{const run=p.confirmation?.run;p.onAsk(null);run?.();}}>{p.confirmation.button}</Button></Action>
  </PackSharedModal>}
 </div>;
}
