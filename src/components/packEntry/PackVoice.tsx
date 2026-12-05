import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Glyph,PackHeading} from './PackEntry';
import {PackNotice,PackWave,packTime,usePackAudioProbe} from './PackAudio';
import './PackVoice.css';

const personas=['Smooth R&B Singer','Aggressive Rapper','Pop Diva','Rock Vocalist','Indie Crooner','Country Storyteller','EDM Vocalist'];
const styles=['Trap','R&B','Pop','Rock','Ambient','Synthwave'];
const textures=['Natural texture','Gospel choir','R&B silk','Gritty soul'];
type Phase='library'|'name'|'ready'|'capturing'|'review'|'confirm'|'mic'|'create'|'songs'|'personas'|'engine';
type Sample={audio:Blob;name:string;persona:string;created:number;id:string;duration:number};
type Settings={direction:string;style:string;bpm:number;texture:string;instrumental:boolean};
type SavedPersona=Settings&{id:string;name:string};
const defaults:Settings={direction:'',style:'Trap',bpm:110,texture:'Natural texture',instrumental:false};

function inBrowser<T>(store:'samples'|'personas',method:'readonly'|'readwrite',query:(table:IDBObjectStore)=>IDBRequest<T>){
  return new Promise<T>((resolve,reject)=>{
    const open=indexedDB.open('esl-pack-voice-beta',1);
    open.onupgradeneeded=()=>{for(const table of ['samples','personas'])open.result.createObjectStore(table,{keyPath:'id'});};
    open.onerror=()=>reject(open.error);
    open.onblocked=()=>reject(Error('Browser storage is busy.'));
    open.onsuccess=()=>{
      const db=open.result;
      try{
        const tx=db.transaction(store,method);
        const read=query(tx.objectStore(store));
        tx.oncomplete=()=>{db.close();resolve(read.result);};
        tx.onabort=()=>{db.close();reject(tx.error);};
      }catch(error){db.close();reject(error);}
    };
  });
}
const BrowserOnly=()=> <PackNotice title="Recorded samples, stored here">Adding a voice saves your recording in this browser. Voice cloning and song generation are not connected here.</PackNotice>;
const EngineNotice=()=> <PackNotice title="Song engine unavailable on this site">A compatible connected desktop engine is required. No voice clone or song is created by this workspace.</PackNotice>;
function Panel({title,children,extra=''}:{title?:string;children:React.ReactNode;extra?:string;key?:React.Key}){
  return <section className={'esl-pack-mix-panel esl-pack-voice-panel '+extra}>{title&&<h2>{title}</h2>}{children}</section>;
}
type VoiceButton=React.ButtonHTMLAttributes<HTMLButtonElement>&{kind?:'primary'|'secondary'|'quiet'};
function Key({kind='secondary',children,...rest}:VoiceButton){return <button type="button" className={'esl-pack-'+kind} {...rest}>{children}</button>;}
function Facts({values}:{values:[string,string][]}){return <dl className="esl-pack-voice-facts">{values.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;}
function SamplePlayer({sample}:{sample:Sample;key?:React.Key}){
  const element=useRef<HTMLAudioElement>(null);
  const extension=sample.audio.type.includes('mp4')?'m4a':sample.audio.type.includes('ogg')?'ogg':'webm';
  const file=useMemo(()=>new File([sample.audio],sample.name+'.'+extension,{type:sample.audio.type}),[sample.audio,sample.name,extension]);
  const probe=usePackAudioProbe(file);
  const [url,setUrl]=useState('');
  const [playing,setPlaying]=useState(false);
  const [position,setPosition]=useState(0);
  const [error,setError]=useState(false);
  useEffect(()=>{const href=URL.createObjectURL(sample.audio);setUrl(href);setPlaying(false);setPosition(0);setError(false);return()=>URL.revokeObjectURL(href);},[sample.audio]);
  function toggle(){
    const audio=element.current;
    if(!audio)return;
    if(!audio.paused)audio.pause();else void audio.play().catch(()=>setError(true));
  }
  return <div className="esl-pack-staged esl-pack-voice-sample">
    <div className="esl-pack-staged-row"><Key className="esl-pack-audio-circle" aria-label={playing?'Pause recorded sample':'Play recorded sample'} disabled={!url} onClick={toggle}><Glyph name={playing?'pause':'play'} size={20}/></Key><div><strong>Voice sample 01</strong><small>Your recording · {packTime(probe.status==='ready'?probe.buffer.duration:sample.duration)}</small></div><span className="esl-pack-voice-chip">Local</span></div>
    {probe.status==='ready'&&<PackWave buffer={probe.buffer} position={position/probe.buffer.duration} viewHeight={62} label="Recorded voice waveform"/>}
    {error&&<p role="alert">This browser couldn’t play the sample.</p>}
    {url&&<audio ref={element} src={url} preload="metadata" onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onEnded={()=>{setPlaying(false);setPosition(0);}} onTimeUpdate={e=>setPosition(e.currentTarget.currentTime)}/>}
  </div>;
}
type NativeCapture={stream:MediaStream;recorder:MediaRecorder;context?:AudioContext;frame?:number;started:number;chunks:Blob[]};
function dispose(c?:NativeCapture|null){
  if(!c)return;
  if(c.frame!=null)cancelAnimationFrame(c.frame);
  for(const track of c.stream.getTracks())track.stop();
  if(c.context&&c.context.state!=='closed')void c.context.close().catch(()=>{});
}
type Props={onLock:(state:{locked:boolean;unsaved:boolean})=>void};
export default function PackVoice({onLock}:Props){
  const [phase,setPhase]=useState<Phase>('library');
  const [records,setRecords]=useState<Sample[]>([]);
  const [presets,setPresets]=useState<SavedPersona[]>([]);
  const [loading,setLoading]=useState(true);
  const [selected,setSelected]=useState('');
  const [name,setName]=useState('');
  const [persona,setPersona]=useState('');
  const [sample,setSample]=useState<Sample|null>(null);
  const [requesting,setRequesting]=useState(false);
  const [ending,setEnding]=useState(false);
  const [elapsed,setElapsed]=useState(0);
  const [level,setLevel]=useState(0);
  const [issue,setIssue]=useState('');
  const [storageIssue,setStorageIssue]=useState('');
  const [saving,setSaving]=useState(false);
  const [settings,setSettings]=useState<Settings>(defaults);
  const [presetName,setPresetName]=useState('');
  const [remove,setRemove]=useState<SavedPersona|null>(null);
  const deletion=useRef<HTMLDialogElement>(null);
  const actor=useRef<NativeCapture|null>(null);
  const generation=useRef(0);
  const isMounted=useRef(false);
  useEffect(()=>{
    isMounted.current=true;
    void Promise.all([inBrowser('samples','readonly',t=>t.getAll()),inBrowser('personas','readonly',t=>t.getAll())]).then(([voices,profiles])=>{
      if(!isMounted.current)return;
      setRecords((voices as Sample[]).sort((a,b)=>b.created-a.created));
      setPresets(profiles as SavedPersona[]);
    }).catch(()=>{if(isMounted.current)setStorageIssue('Browser storage is not accessible. You can record and listen, but saving may not work.');}).finally(()=>{if(isMounted.current)setLoading(false);});
    return()=>{isMounted.current=false;generation.current++;const capture=actor.current;actor.current=null;if(capture?.recorder.state==='recording')capture.recorder.stop();dispose(capture);};
  },[]);
  useEffect(()=>{onLock({locked:requesting||phase==='capturing'||saving,unsaved:Boolean(sample)});},[onLock,requesting,phase,saving,sample]);
  useEffect(()=>()=>onLock({locked:false,unsaved:false}),[onLock]);
  useEffect(()=>{const modal=deletion.current;if(remove&&modal&&!modal.open)modal.showModal();else if(!remove&&modal?.open)modal.close();},[remove]);
  const current=records.find(x=>x.id===selected)??records[0];
  const title=phase==='library'?'My voices':phase==='name'?'Add a voice':phase==='ready'?'Record a sample':phase==='capturing'?'Recording…':phase==='review'?'Recording complete':phase==='confirm'?'Save this voice recording?':phase==='mic'?'Microphone not available':phase==='create'?'Echo Production Console':phase==='songs'?'Song library':phase==='personas'?'Personas':'Song building is unavailable here.';
  const sub=phase==='library'?(current?'Your saved recordings, kept on this device.':'Save your own voice recordings on this device.'):phase==='name'?'Start with a name you will recognize.':phase==='ready'?'Use your own voice, in a quiet moment.':phase==='capturing'?'Keep speaking in your normal voice.':phase==='review'?'Listen once before you save this sample.':phase==='confirm'?'Check the details before adding it to My voices.':phase==='mic'?'Your name and persona are still here.':phase==='create'?'Set up the song you want to make.':phase==='songs'?'Real songs built in this workspace would appear here.':phase==='personas'?'Save a repeatable starting point for the console.':'Your recordings and console settings remain available.';
  const onConsole=['create','songs','personas'].includes(phase);
  const onSteps=['name','ready','capturing','review','confirm'].includes(phase);
  const saveReady=Boolean(sample&&sample.duration>=10);
  const minuteCap=120;
  function addNew(){setSample(null);setName('');setPersona('');setIssue('');setPhase('name');}
  function goBack(){
    if(requesting||phase==='capturing'||saving)return;
    if(phase==='review'&&sample&&!window.confirm('Discard this unsaved recording?'))return;
    if(phase==='review')setSample(null);
    setPhase(phase==='name'?'library':phase==='ready'?'name':phase==='review'?'ready':phase==='confirm'?'review':phase==='engine'?'create':'library');
  }
  function stop(){
    const cap=actor.current;
    if(cap?.recorder.state==='recording'){setEnding(true);cap.recorder.stop();}
  }
  async function start(){
    if(requesting||actor.current)return;
    setIssue('');setRequesting(true);setEnding(false);setElapsed(0);setLevel(0);
    const token=++generation.current;
    let stream:MediaStream|undefined;
    try{
      if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined')throw Error('This browser does not support microphone recording.');
      stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(token!==generation.current){stream.getTracks().forEach(t=>t.stop());return;}
      const format=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(x=>MediaRecorder.isTypeSupported(x));
      const recorder=new MediaRecorder(stream,format?{mimeType:format}:undefined);
      const capture:NativeCapture={stream,recorder,started:performance.now(),chunks:[]};
      actor.current=capture;
      recorder.ondataavailable=event=>{if(event.data.size)capture.chunks.push(event.data);};
      recorder.onerror=()=>{
        if(token!==generation.current)return;
        generation.current++;
        dispose(capture);actor.current=null;setEnding(false);setRequesting(false);setIssue('The browser stopped the recording. Please try again.');setPhase('mic');
      };
      recorder.onstop=()=>{
        const duration=(performance.now()-capture.started)/1000;
        dispose(capture);
        if(token!==generation.current)return;
        actor.current=null;setEnding(false);
        const audio=new Blob(capture.chunks,{type:recorder.mimeType||capture.chunks[0]?.type||'audio/webm'});
        if(!audio.size){setIssue('No audio data was captured. Please try another recording.');setPhase('mic');return;}
        const created=Date.now();
        setSample({audio,name:name.trim(),persona,created,id:crypto.randomUUID(),duration});
        setPhase('review');
      };
      let analyser:AnalyserNode|undefined;
      try{
        const context=new AudioContext();capture.context=context;
        analyser=context.createAnalyser();analyser.fftSize=512;
        context.createMediaStreamSource(stream).connect(analyser);
        void context.resume().catch(()=>{});
      }catch{/* Capture can continue without the optional live meter. */}
      const bins=new Float32Array(512);
      const update=()=>{
        if(token!==generation.current||actor.current!==capture||recorder.state!=='recording')return;
        const now=(performance.now()-capture.started)/1000;
        setElapsed(now);
        if(analyser){
          analyser.getFloatTimeDomainData(bins);
          setLevel(Math.min(1,4*Math.sqrt(bins.reduce((sum,x)=>sum+x*x,0)/bins.length)));
        }
        if(now>=minuteCap){stop();return;}
        capture.frame=requestAnimationFrame(update);
      };
      recorder.start(250);setPhase('capturing');capture.frame=requestAnimationFrame(update);
    }catch(error){
      stream?.getTracks().forEach(t=>t.stop());
      dispose(actor.current);actor.current=null;
      if(token!==generation.current)return;
      const blocked=error instanceof DOMException&&error.name==='NotAllowedError';
      setIssue(blocked?'Microphone access was blocked. Allow it in your browser’s site settings, then try again.':error instanceof DOMException&&error.name==='NotFoundError'?'No input device was found. Connect a microphone and try again.':error instanceof Error?error.message:'Unable to start the microphone.');
      setPhase('mic');
    }finally{if(token===generation.current)setRequesting(false);}
  }
  async function save(){
    if(!sample||sample.duration<10||saving)return;
    setSaving(true);setStorageIssue('');
    try{
      await inBrowser('samples','readwrite',t=>t.add(sample));
      if(!isMounted.current)return;
      setRecords(list=>[sample,...list]);setSelected(sample.id);setSample(null);setPhase('library');
    }catch{setStorageIssue('The browser couldn’t save the recording. The sample is still available in this session; try again before leaving.');}
    finally{setSaving(false);}
  }
  async function savePreset(){
    if(!presetName.trim()||saving)return;
    setSaving(true);setStorageIssue('');
    const entry={...settings,name:presetName.trim(),id:crypto.randomUUID()};
    try{await inBrowser('personas','readwrite',t=>t.add(entry));setPresets(list=>[...list,entry]);setPresetName('');setPhase('personas');}
    catch{setStorageIssue('This browser couldn’t save the persona settings.');}finally{setSaving(false);}
  }
  async function deletePreset(){
    if(!remove||saving)return;
    setSaving(true);setStorageIssue('');
    try{await inBrowser('personas','readwrite',t=>t.delete(remove.id));setPresets(items=>items.filter(x=>x.id!==remove.id));setRemove(null);}
    catch{setStorageIssue('This browser couldn’t delete the persona settings.');}finally{setSaving(false);}
  }
  const actions=(items:React.ReactNode)=><div className="esl-pack-voice-actions">{items}</div>;
  const split=(main:React.ReactNode,side:React.ReactNode)=><div className="esl-pack-voice-split"><div className="esl-pack-vactions">{main}</div><aside className="esl-pack-vactions">{side}</aside></div>;
  const empty=(icon:'mic'|'wave',heading:string,message:string,button:React.ReactNode)=><Panel extra="esl-pack-voice-empty"><Glyph name={icon} size={46}/><h2>{heading}</h2><p>{message}</p>{button}</Panel>;
  const voiceNav=(selectedTab:'library'|'name'|'create')=><nav aria-label="AI Voice" className="esl-pack-voice-tabs">{([['library','My voices'],['name','Record a voice'],['create','Make a song']] as const).map(([item,label])=><Key key={item} aria-current={selectedTab===item?'page':undefined} onClick={()=>item==='name'?addNew():setPhase(item)}>{label}</Key>)}</nav>;
  const consoleNav=<nav aria-label="Song console" className="esl-pack-voice-tabs">{([['create','Create'],['songs','Library'],['personas','Personas']] as const).map(([item,label])=><Key key={item} aria-current={phase===item?'page':undefined} onClick={()=>setPhase(item)}>{label}</Key>)}</nav>;
  return <div className="esl-pack-voice" data-testid={'pack-voice-'+phase}>
    {!['library','capturing'].includes(phase)&&<Key kind="quiet" disabled={requesting||saving} onClick={goBack}>← Back</Key>}
    <PackHeading eyebrow={phase==='engine'?'AI VOICE · CONNECTION':phase==='library'||onConsole?'AI VOICE · BETA':'AI VOICE'} title={title} subtitle={sub}/>
    {phase==='library'&&voiceNav('library')}
    {phase==='library'&&current&&<div className="esl-pack-voice-library-actions">{actions(<><Key kind="primary" onClick={addNew}>Add a voice</Key><Key onClick={()=>setPhase('create')}>Open song console</Key></>)}</div>}
    {onConsole&&consoleNav}
    {storageIssue&&<p className="esl-pack-error" role="alert">{storageIssue}</p>}
    {onSteps&&<ol aria-label="Add voice steps" className="esl-pack-voice-steps">{['Name','Record','Confirm'].map((step,i)=><li key={step} aria-current={(phase==='name'?0:phase==='confirm'?2:1)===i?'step':undefined}>{step}</li>)}</ol>}
    {phase==='library'&&(loading?<p role="status">Opening local recordings…</p>:split(
      current?<>
        {records.length>1&&<label className="esl-pack-voice-field"><span>Saved recordings</span><select aria-label="Saved recordings" value={current.id} onChange={e=>setSelected(e.target.value)}>{records.map(record=><option key={record.id} value={record.id}>{record.name}</option>)}</select></label>}
        <Panel extra="esl-pack-voice-library-card"><div className="esl-pack-voice-card-head"><span className="esl-pack-upload-icon"><Glyph name="mic" size={26}/></span><span className="esl-pack-voice-selected">Selected</span></div><h2>{current.name}</h2><p>1 sample · saved on this device</p><SamplePlayer key={current.id} sample={current}/><Facts values={[[ 'Saved',new Date(current.created).toLocaleDateString() ],['Voice persona',current.persona||'None'],['Generation connection','Unavailable']]}/><Key kind="primary" disabled>Generate with this voice</Key><p>These recordings are not being used to generate songs.</p></Panel></>:<>{empty('mic','No voices yet','Add your first recording to get started.',<Key kind="primary" onClick={addNew}>Add a voice</Key>)}<BrowserOnly/></>,
      current?<><BrowserOnly/><Key onClick={()=>setPhase('engine')}>About voice generation</Key></>:<><Panel title="How it works"><ol><li><strong>Record your voice</strong><p>Give the recording a name and capture a clear sample.</p></li><li><strong>Build with a local engine</strong><p>A compatible desktop engine is not connected on this site.</p></li><li><strong>Finish the song</strong><p>Available audio can be opened in Mix a Song or Master a Song.</p></li></ol></Panel><Key disabled>Make a song</Key></>))}
    {phase==='name'&&<div className="esl-pack-narrow esl-pack-vactions">
      <Panel title="Name your recording"><label className="esl-pack-voice-field"><span>Voice Model Name</span><input value={name} maxLength={80} placeholder="For example, Dra · Main voice" onChange={e=>setName(e.target.value)}/></label><p>This identifies the recording saved on your device.</p></Panel>
      <Panel title="Voice Persona · Optional"><div className="esl-pack-voice-choices">{personas.map(x=><label key={x}><input type="radio" name="voice-persona" value={x} checked={persona===x} onChange={()=>setPersona(x)}/>{x}</label>)}</div>{persona&&<Key kind="quiet" onClick={()=>setPersona('')}>Clear voice persona</Key>}<p>This is a descriptive label, not a trained model.</p></Panel>
      <Key kind="primary" disabled={!name.trim()} onClick={()=>setPhase('ready')}>Next: Record Sample</Key></div>}
    {phase==='ready'&&split(empty('mic','Ready to Record','Record at least 10 seconds of clear speech, in your own voice.',<Key kind="primary" disabled={requesting} onClick={()=>void start()}>{requesting?'Opening microphone…':'Start Recording'}</Key>),<><PackNotice title="A useful sample">Speak naturally. Avoid music or other people in the background.</PackNotice><BrowserOnly/></>)}
    {phase==='capturing'&&<div className="esl-pack-narrow esl-pack-vactions"><Panel title="Voice sample" extra="esl-pack-voice-count"><span className="esl-pack-voice-rec">Recording</span><strong>{packTime(elapsed)}</strong><p>{elapsed>=10?'10-second minimum reached':'Record at least 10 seconds'}</p><meter aria-label="Live microphone level" min={0} max={1} value={level}/><Key kind="primary" disabled={ending} onClick={stop}>{ending?'Finishing recording…':'Stop Recording'}</Key><p>Microphone input stays in this browser. Record up to 2 minutes.</p></Panel></div>}
    {(phase==='review'||phase==='confirm')&&sample&&<div className="esl-pack-narrow esl-pack-vactions">
      <Panel title={phase==='confirm'?sample.name:'Your recording'}>{phase==='confirm'&&<Facts values={[[ 'Samples','1 recording' ],['Duration',packTime(sample.duration)],['Storage','This browser, this device'],['Song generation','Not connected']]}/>}<SamplePlayer sample={sample}/>{phase==='review'&&<p>{saveReady?'Check for clear speech and unwanted background sound.':'This recording is under 10 seconds. Re-record to continue.'}</p>}</Panel>
      {phase==='review'?<>{actions(<><Key onClick={()=>{setSample(null);setPhase('ready');}}>Re-record</Key><Key kind="primary" disabled={!saveReady} onClick={()=>setPhase('confirm')}>Continue</Key></>)}<PackNotice title="Keep the sample yours">Use a recording you made and have permission to use.</PackNotice></>:<><BrowserOnly/>{actions(<><Key disabled={saving} onClick={()=>setPhase('review')}>Review sample</Key><Key kind="primary" disabled={saving||!saveReady} onClick={()=>void save()}>{saving?'Saving…':'Add a voice'}</Key></>)}</>}
    </div>}
    {phase==='mic'&&<div className="esl-pack-narrow esl-pack-vactions"><Panel title="Check your microphone"><p role="alert">{issue}</p><ol><li>Allow microphone access for this site.</li><li>Check your device and browser permissions.</li><li>Return here and start a new recording.</li></ol>{actions(<><Key kind="primary" disabled={requesting} onClick={()=>void start()}>{requesting?'Opening microphone…':'Try recording again'}</Key><Key disabled={requesting} onClick={()=>setPhase('ready')}>Back to recording setup</Key></>)}</Panel></div>}
    {phase==='create'&&split(<><EngineNotice/><Panel title="Production direction"><label className="esl-pack-voice-field"><span>Describe the song</span><textarea rows={4} maxLength={1500} value={settings.direction} onChange={e=>setSettings(old=>({...old,direction:e.target.value}))}/></label><div className="esl-pack-voice-choices">
      <label className="esl-pack-voice-field"><span>Style</span><select aria-label="Style" value={settings.style} onChange={e=>setSettings(old=>({...old,style:e.target.value}))}>{styles.map(x=><option key={x}>{x}</option>)}</select></label>
      <label className="esl-pack-voice-field"><span>Tempo (BPM)</span><input type="number" min={40} max={240} value={settings.bpm||''} onChange={e=>setSettings(old=>({...old,bpm:e.target.valueAsNumber||0}))}/></label>
      <label className="esl-pack-voice-field"><span>Vocal texture</span><select aria-label="Vocal texture" value={settings.texture} disabled={settings.instrumental} onChange={e=>setSettings(old=>({...old,texture:e.target.value}))}>{textures.map(x=><option key={x}>{x}</option>)}</select></label>
      <label className="esl-pack-voice-toggle"><input type="checkbox" checked={settings.instrumental} onChange={e=>setSettings(old=>({...old,instrumental:e.target.checked}))}/> Instrumental only</label></div><Key kind="primary" disabled>Build song</Key></Panel></>,
      <><Panel title="Save a persona"><p>Keep these settings for next time. This does not create a voice clone.</p><label className="esl-pack-voice-field"><span>Persona name</span><input maxLength={80} value={presetName} onChange={e=>setPresetName(e.target.value)}/></label><Key disabled={saving||!presetName.trim()||settings.bpm<40||settings.bpm>240} onClick={()=>void savePreset()}>Save persona</Key></Panel><Key onClick={()=>setPhase('engine')}>Review connection details</Key></>)}
    {phase==='songs'&&split(<>{empty('wave','No songs built this visit','This website does not have a connected song engine.',<Key onClick={()=>setPhase('create')}>Return to Create</Key>)}<EngineNotice/></>,<Panel title="After a real build"><p>Mix and Master need actual files. No example is presented as a generated song.</p><Key disabled>Route To Stems</Key><Key disabled>Open In Single Track</Key><Key disabled>Extend</Key></Panel>)}
    {phase==='personas'&&split(presets.length?presets.map(preset=><Panel key={preset.id} title={preset.name}><Facts values={[[ 'Style',preset.style ],['Tempo',preset.bpm+' BPM'],['Vocal texture',preset.texture],['Instrumental',preset.instrumental?'On':'Off']]}/>{actions(<><Key kind="primary" onClick={()=>{setSettings({direction:preset.direction,style:preset.style,bpm:preset.bpm,texture:preset.texture,instrumental:preset.instrumental});setPhase('create');}}>Use Persona</Key><Key onClick={()=>setRemove(preset)}>Delete persona</Key></>)}</Panel>):empty('wave','No saved personas','Set up your preferences in Create and save them as a persona.',<Key onClick={()=>setPhase('create')}>Return to Create</Key>),<PackNotice title="Settings, not a voice clone">Using a persona fills the console’s saved preferences. It does not activate training or connect a song engine.</PackNotice>)}
    {phase==='engine'&&<div className="esl-pack-narrow esl-pack-vactions"><Panel title="A desktop engine is required"><Facts values={[[ 'Record a sample','Browser feature' ],['Save recordings','This browser'],['Build with your voice','Unavailable']]}/>{actions(<><Key kind="primary" onClick={()=>setPhase('library')}>Return to My voices</Key><Key onClick={()=>setPhase('create')}>Return to Create</Key></>)}</Panel><EngineNotice/></div>}
    <dialog ref={deletion} aria-label="Delete this persona?" className="esl-pack-mix-dialog" onCancel={e=>{e.preventDefault();if(!saving)setRemove(null);}}><h2>Delete {remove?.name}?</h2><p>This removes the saved settings. It does not delete any voice recordings.</p>{actions(<><Key disabled={saving} onClick={()=>setRemove(null)}>Keep persona</Key><Key kind="primary" disabled={saving} onClick={()=>void deletePreset()}>Delete saved persona</Key></>)}</dialog>
  </div>;
}
