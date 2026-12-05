import React,{useRef,useState} from 'react';
import {Glyph,PackHeading} from './PackEntry';
import {PACK_AUDIO_TYPES,PackNotice,packTime} from './PackAudio';
import './PackVoice.css';
import './PackVideo.css';

type Look='bars'|'circle'|'glow';
type Shape='vertical'|'square'|'wide';
type Result={url:string;ext:string};
export type PackVideoIssue='unsupported'|'unreadable'|'interrupted'|'render';

interface Props{
  phase:'setup'|'making'|'done'; song:File|null; image:string|null; title:string; artist:string; prompt:string;
  look:Look;shape:Shape;looks:Record<Look,{label:string;hint:string}>;
  shapes:Record<Shape,{w:number;h:number;label:string;hint:string}>;
  progress:{elapsed:number;total:number};result:Result|null;issue:PackVideoIssue|null;error:string|null;
  canvasRef:React.RefObject<HTMLCanvasElement|null>;
  onSong:(file:File)=>void;onImage:(event:React.ChangeEvent<HTMLInputElement>)=>void;onTitle:(value:string)=>void;onArtist:(value:string)=>void;
  onPrompt:(v:string)=>void;onLook:(v:Look)=>void;onShape:(v:Shape)=>void;onMake:()=>void;onCancel:()=>void;onReset:()=>void;onErrorBack:()=>void;
}
function Panel({title,children}:{title?:string;children:React.ReactNode}){return <section className="esl-pack-mix-panel esl-pack-voice-panel">{title&&<h2>{title}</h2>}{children}</section>;}
function Button({primary=false,children,...props}:React.ButtonHTMLAttributes<HTMLButtonElement>&{primary?:boolean}){return <button type="button" className={primary?'esl-pack-primary':'esl-pack-secondary'} {...props}>{children}</button>;}
function StyleTile({look,title,artist}:{look:Look;title?:string;artist?:string}){
  return <svg viewBox="0 0 300 168" role="img" aria-label={look+' static style preview'} className="esl-pack-video-tile">
    <rect x="12" y="12" width="276" height="144" rx="5" fill="none" stroke="#293e53"/>
    {look==='circle'?<><circle cx="150" cy="89" r="47" fill="none" stroke="#579dff" strokeWidth="5" strokeDasharray="2 3"/><circle cx="150" cy="89" r="35" fill="none" stroke="#ff7a36"/></>:look==='glow'?<><ellipse cx="150" cy="89" rx="90" ry="46" fill="#579dff" opacity=".12"/><ellipse cx="150" cy="89" rx="60" ry="31" fill="#579dff" opacity=".2"/><ellipse cx="150" cy="89" rx="32" ry="18" fill="#ff7a36" opacity=".7"/></>:Array.from({length:29},(_,i)=>{const h=9+Math.abs(Math.sin(i*.65)*Math.cos(i*.21))*41;return <rect key={i} x={42+i*7.5} y={116-h} width="3.5" height={h} rx="1.5" fill={i%5===0?'#ff7a36':'#579dff'}/>;})}
    {title&&<text x="23" y="37" fill="#f4f6f9" fontSize="12" fontWeight="600">{title.length>39?title.slice(0,36)+'…':title}</text>}
    {artist&&<text x="23" y="52" fill="#aebac6" fontSize="9">{artist.length>48?artist.slice(0,45)+'…':artist}</text>}
    <text x="23" y="146" fill="#8f9daa" fontSize="7">STYLE PREVIEW · STATIC EXAMPLE</text>
  </svg>;
}
export default function PackVideo(p:Props){
  const [screen,setScreen]=useState<'setup'|'look'|'shape'>('setup');
  const [waiting,setWaiting]=useState(false);
  const songPicker=useRef<HTMLInputElement>(null);
  const coverPicker=useRef<HTMLInputElement>(null);
  const format=p.shapes[p.shape];
  const progress=p.progress.total?Math.min(1,p.progress.elapsed/p.progress.total):0;
  const upload=<input data-testid="video-song-input" type="file" aria-label="Choose a song" ref={songPicker} accept={PACK_AUDIO_TYPES} hidden onChange={e=>{const file=e.currentTarget.files?.[0];if(file){p.onSong(file);setScreen('setup');}e.currentTarget.value='';}}/>;
  const go=(state:'setup'|'look'|'shape')=>{setScreen(state);};
  const goSetup=()=>{p.onErrorBack();go('setup');setWaiting(false);};
  const controls=(children:React.ReactNode)=><div className="esl-pack-voice-actions">{children}</div>;
  const split=(main:React.ReactNode,aside:React.ReactNode)=><div className="esl-pack-voice-split"><div className="esl-pack-vactions">{main}</div><aside className="esl-pack-vactions">{aside}</aside></div>;
  const back=<Button className="esl-pack-quiet" onClick={goSetup}>← Back to setup</Button>;
  const detail=<Panel title="This export"><dl className="esl-pack-voice-facts"><div><dt>Song</dt><dd>{p.song?.name}</dd></div><div><dt>Look</dt><dd>{p.looks[p.look].label}</dd></div><div><dt>Frame</dt><dd>{format.w} × {format.h}</dd></div><div><dt>Audio uploaded</dt><dd>No</dd></div></dl></Panel>;
  return <div className="esl-pack-voice esl-pack-video" data-testid={'pack-video-'+(p.phase==='setup'?(p.issue??screen):p.phase)}>
    {upload}
    {p.phase==='setup'&&p.issue&&<>{back}<PackHeading eyebrow="VIDEO SETUP" title={p.issue==='unsupported'?'This browser cannot make videos.':p.issue==='unreadable'?'We could not open that song.':p.issue==='interrupted'?'Rendering was interrupted.':'The video could not be completed.'} subtitle="Your setup is still here."/>
      <div className="esl-pack-narrow esl-pack-vactions"><Panel title={p.issue==='unreadable'?'Choose a different audio file':'No file was created'}><p role="alert">{p.error}</p>{controls(<><Button primary onClick={p.issue==='unreadable'?()=>songPicker.current?.click():goSetup}>{p.issue==='unreadable'?'Choose another song':'Return to Setup'}</Button>{p.issue==='unreadable'&&<Button onClick={goSetup}>Back to Setup</Button>}</>)}</Panel>{detail}</div></>}
    {p.phase==='setup'&&!p.issue&&screen==='setup'&&<><PackHeading eyebrow="MAKE A VIDEO" title="Turn your song into a video." subtitle="Choose your song, a look, and the place you want to share it."/>
      {split(<><Panel title="Choose your song"><Button className="esl-pack-upload" onClick={()=>songPicker.current?.click()}><span className="esl-pack-upload-icon"><Glyph name="upload" size={25}/></span><strong>{p.song?.name??'Choose your song'}</strong><small>{p.song?'Tap to choose a different file':'Select an audio file from your device'}</small></Button></Panel>
        <Panel title="Picture and text · Optional"><input data-testid="video-cover-input" aria-label="Cover picture" type="file" accept="image/*" hidden ref={coverPicker} onChange={p.onImage}/>
          <Button onClick={()=>coverPicker.current?.click()}>{p.image?'Change cover picture':'Add a cover picture'}</Button>{p.image&&<img className="esl-pack-video-cover" alt="Selected cover picture" src={p.image}/>}
          <label className="esl-pack-voice-field"><span>Song title</span><input maxLength={60} value={p.title} onChange={e=>p.onTitle(e.target.value)}/></label>
          <label className="esl-pack-voice-field"><span>Your name</span><input maxLength={60} value={p.artist} onChange={e=>p.onArtist(e.target.value)}/></label>
          <label className="esl-pack-voice-field"><span>Describe the video</span><textarea rows={4} maxLength={600} value={p.prompt} onChange={e=>p.onPrompt(e.target.value)} placeholder={'Blue night sky\n0:45 Warm orange light'}/></label>
          <p>Use a new line for each scene. Start a line with a timestamp like 0:45 to switch at that moment.</p>
        </Panel><Panel><Button onClick={()=>go('look')}>Pick a look · {p.looks[p.look].label}</Button><Button onClick={()=>go('shape')}>Pick a shape · {format.label}</Button></Panel>
        <Button primary data-testid="video-make" disabled={!p.song} onClick={()=>{setWaiting(false);p.onMake();}}>Make my video</Button>
        <p className="esl-pack-helper">It takes about as long as your song. Keep this tab open while it works.</p></>,
        <><Panel title="Selected look"><StyleTile look={p.look} title={p.title} artist={p.artist}/><p>{p.looks[p.look].label} · {format.label}</p><p>This style preview is static. The video reacts to the actual song when it renders.</p></Panel><PackNotice title="Made on your device">The video is rendered in this browser. Nothing is uploaded.</PackNotice></>)}</>}
    {p.phase==='setup'&&!p.issue&&screen==='look'&&<>{back}<PackHeading eyebrow="VIDEO STYLE" title="Pick a look" subtitle="Choose how the visualizer responds to your song."/>
      <div className="esl-pack-video-options">{(Object.keys(p.looks) as Look[]).map(key=><label key={key} className="esl-pack-mix-panel esl-pack-voice-panel" data-selected={p.look===key}><div><strong>{p.looks[key].label}</strong><input type="radio" name="video-look" aria-label={p.looks[key].label} checked={key===p.look} onChange={()=>p.onLook(key)}/></div><StyleTile look={key}/><p>{p.looks[key].hint}</p></label>)}</div>
      {controls(<><Button primary onClick={()=>go('setup')}>Use this look</Button><Button onClick={()=>go('shape')}>Choose output shape</Button></>)}</>}
    {p.phase==='setup'&&!p.issue&&screen==='shape'&&<>{back}<PackHeading eyebrow="VIDEO FORMAT" title="Pick a shape" subtitle="Match the frame to where you plan to post."/>
      <div className="esl-pack-video-options">{(Object.keys(p.shapes) as Shape[]).map(key=>{const frame=p.shapes[key],ratio=key==='vertical'?'9:16':key==='square'?'1:1':'16:9';return <label key={key} className="esl-pack-mix-panel esl-pack-voice-panel" data-selected={p.shape===key}><div><strong>{frame.label}</strong><input type="radio" name="video-shape" aria-label={frame.label} checked={p.shape===key} onChange={()=>p.onShape(key)}/></div><span className="esl-pack-video-shape"><span style={{aspectRatio:frame.w+'/'+frame.h,width:key==='vertical'?65:key==='wide'?136:104}}>{ratio}</span></span><strong>{frame.w} × {frame.h}</strong><p>{frame.hint}</p></label>;})}</div>
      <div className="esl-pack-vactions"><Button primary onClick={()=>go('setup')}>Use this shape</Button><PackNotice title="Format is confirmed after rendering">The result shows the video format the browser actually exported.</PackNotice></div></>}
    {p.phase==='making'&&<PackHeading eyebrow="MAKE A VIDEO" title="Making your video…" subtitle="Keep this tab open while it works."/>}
    <div className="esl-pack-voice-split" hidden={p.phase!=='making'} style={p.phase!=='making'?{display:'none'}:undefined}>
      <div className="esl-pack-vactions"><canvas ref={p.canvasRef} className="esl-pack-video-player" aria-label="Silent local render preview" />
      <Panel><p role="status">{p.progress.total?packTime(p.progress.elapsed)+' of '+packTime(p.progress.total):'Preparing the song…'}</p><progress aria-label="Video render progress" value={progress} max={1}/><p>The preview is silent while the video is being captured.</p></Panel>
      <Button disabled={waiting} onClick={()=>{setWaiting(true);p.onCancel();}}>{waiting?'Cancelling…':'Cancel'}</Button></div><aside className="esl-pack-vactions"><PackNotice title="Keep the screen awake">Switching apps or locking your phone can interrupt the render.</PackNotice>{detail}</aside>
    </div>
    {p.phase==='done'&&p.result&&<><PackHeading eyebrow="MAKE A VIDEO" title="Your video is ready." subtitle="Play it back, then take it with you."/>
      {split(<><video src={p.result.url} controls playsInline className="esl-pack-video-player" aria-label="Finished video"/>{controls(<><a className="esl-pack-result-link" data-testid="video-download" href={p.result.url} download={((p.title||'my-video').replace(/[^\w\- ]+/g,'').trim()||'my-video')+'.'+p.result.ext}>Download your video</a><Button onClick={()=>{p.onReset();go('setup');}}>Make another</Button></>)}</>,<><Panel title="Download details"><dl className="esl-pack-voice-facts"><div><dt>Container</dt><dd>{p.result.ext.toUpperCase()}</dd></div><div><dt>Frame</dt><dd>{format.w} × {format.h}</dd></div><div><dt>Source duration</dt><dd>{packTime(p.progress.total)}</dd></div></dl></Panel>{p.result.ext==='webm'&&<PackNotice title="WebM export">Check whether the platform you plan to use accepts WebM.</PackNotice>}</>)}
    </>}
  </div>;
}
