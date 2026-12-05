import React,{useEffect,useState} from 'react';
import {Glyph,PackHeading} from './PackEntry';
import {PackNotice,packTime} from './PackAudio';
import {PackSharedModal} from './PackShared';
import type {OfflineRenderResult} from '../../services/OfflineRenderService';

export interface PackMeasurements {lufs:number;peak:number;channels:number;seconds:number;rate:number}
async function measureExactWav(blob:Blob):Promise<PackMeasurements>{
  const bytes=await blob.arrayBuffer(), header=new DataView(bytes);
  if(bytes.byteLength<44||header.getUint32(0)!==0x52494646||header.getUint32(8)!==0x57415645||header.getUint32(12)!==0x666d7420)throw Error('WAV header not recognized');
  const rate=header.getUint32(24,true);
  if(rate<8000||rate>384000)throw Error('WAV sample rate is invalid');
  const wave=await new OfflineAudioContext(1,1,rate).decodeAudioData(bytes);
  if(wave.sampleRate!==rate)throw Error('WAV measurement decoder changed sample rate');
  const channels=Array.from({length:wave.numberOfChannels},(_,ch)=>wave.getChannelData(ch).slice());
  if(!channels.length||channels.length>2)throw Error('Stereo or mono required for this meter');
  return await new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./packMeasure.worker.ts',import.meta.url),{type:'module'});
    const timer=window.setTimeout(()=>{worker.terminate();reject(Error('Measurement not available'));},30000);
    const stop=()=>{window.clearTimeout(timer);worker.terminate();};
    worker.onerror=()=>{stop();reject(Error('Measurement could not complete'));};
    worker.onmessage=e=>{
      stop();
      const {lufs,peak}=e.data??{};
      if(!Number.isFinite(lufs)||!Number.isFinite(peak)){reject(Error('Measurement could not complete'));return;}
      resolve({lufs,peak,channels:channels.length,seconds:wave.duration,rate});
    };
    worker.postMessage({sampleRate:rate,channels},channels.map(channel=>channel.buffer));
  });
}
export function PackMasterDeliver({artifact,onBack,onPro}:{artifact:OfflineRenderResult;onBack:()=>void;onPro:()=>void}){
  const [receipt,setReceipt]=useState(false);
  const [state,setState]=useState<'choose'|'measuring'|'ready'|'unavailable'>('choose');
  const [metrics,setMetrics]=useState<PackMeasurements|null>(null);
  const [files,setFiles]=useState<{wave:string;manifest:string}|null>(null);
  useEffect(()=>{
    const wave=URL.createObjectURL(artifact.audioBlob),manifest=URL.createObjectURL(artifact.manifestBlob);
    setFiles({wave,manifest});setMetrics(null);setState('choose');
    return()=>{URL.revokeObjectURL(wave);URL.revokeObjectURL(manifest);};
  },[artifact]);
  useEffect(()=>{
    if(state!=='measuring')return;
    let active=true;
    void measureExactWav(artifact.audioBlob).then(result=>{
      if(active){setMetrics(result);setState('ready');}
    }).catch(()=>{if(active){setMetrics(null);setState('unavailable');}});
    return()=>{active=false;};
  },[state,artifact]);
  const audioAvailable=Boolean(files&&artifact.audioBlob.size>0);
  const hasReceipt=Boolean(files&&artifact.manifestBlob.size>0);
  const downloads=<div className="esl-pack-vactions">
    {audioAvailable&&<a className="esl-pack-primary esl-pack-file-link" href={files!.wave} download={artifact.audioFileName}>Download WAV</a>}
    {hasReceipt&&<a className="esl-pack-secondary esl-pack-file-link" href={files!.manifest} download={artifact.manifestFileName}>Download manifest</a>}
    <button className="esl-pack-secondary" type="button" onClick={onBack}>Back to listening</button>
  </div>;
  if(state==='measuring') return <div data-testid="pack-master-saving">
    <PackHeading eyebrow="DOWNLOAD" title="Getting your song ready…" subtitle="Checking the exact WAV before handing it back."/>
    <div className="esl-pack-stage-panel">
      <div><span aria-hidden="true">✓</span><p><strong>Render the chosen version</strong><small>Use the exact version you just heard.</small></p></div>
      <div><progress aria-label="Measuring WAV"/><p><strong>Measure the final artifact</strong><small>Reading loudness and true peak from the encoded file.</small></p></div>
      <div><span aria-hidden="true">○</span><p><strong>Prepare downloads</strong><small>WAV and a separate manifest.</small></p></div>
    </div>
  </div>;
  if(state==='unavailable') return <div data-testid="pack-master-measurement-unavailable">
    <button type="button" className="esl-pack-back" onClick={onBack}>← Back</button>
    <PackHeading eyebrow="AUDIO MEASUREMENTS" title="Still listening. Still yours." subtitle="The meter did not produce a valid result."/>
    <div className="esl-pack-source-meters"><div><small>Integrated loudness</small><strong>Unavailable</strong></div><div><small>True peak</small><strong>Unavailable</strong></div><div><small>Delivery check</small><strong>Not measured</strong></div></div>
    <PackNotice title="Your audio is still available">You can download the rendered WAV. Do not treat the measurements as verified.</PackNotice>
    <button className="esl-pack-primary esl-pack-with-gap" type="button" onClick={()=>setState('measuring')}>Retry measurement</button>
    {downloads}
  </div>;
  return <div data-testid="pack-master-export">
    <button type="button" className="esl-pack-back" onClick={onBack}>← Back</button>
    <PackHeading eyebrow="KEEP THIS VERSION" title="Download your song" subtitle="Your audio and its origin receipt."/>
    <div className="esl-pack-upload-split">
      <div className="esl-pack-vactions">
        <section className="esl-pack-export-card">
          <div className="esl-pack-export-name"><Glyph name="file"/><strong>{artifact.audioFileName}</strong></div>
          <dl>
            <div><dt>Audio</dt><dd>{metrics?'WAV · '+(metrics.channels===2?'stereo':'mono')+' · '+packTime(metrics.seconds):'WAV · '+packTime(artifact.durationSec)}</dd></div>
            <div><dt>Companion file</dt><dd>{artifact.manifestFileName||'Unavailable'}</dd></div>
            <div><dt>Source</dt><dd>Original file preserved</dd></div>
            {metrics&&<div data-testid="pack-export-measured"><dt>Measured from this WAV</dt><dd>{metrics.lufs.toFixed(1)} LUFS · {metrics.peak.toFixed(1)} dBTP</dd></div>}
          </dl>
        </section>
        {state==='choose'?<>
          <button className="esl-pack-primary" type="button" disabled={!audioAvailable} onClick={()=>setState('measuring')}>Prepare downloads</button>
          <button className="esl-pack-secondary" type="button" onClick={onBack}>Back to listening</button>
        </>:downloads}
      </div>
      <aside className="esl-pack-vactions">
        <PackNotice title="Why two files?">The WAV is your song. Its manifest is a machine-readable origin receipt. You choose which files to download.</PackNotice>
        {hasReceipt&&<button className="esl-pack-secondary" type="button" onClick={()=>setReceipt(true)}>View export receipt</button>}
        <button className="esl-pack-quiet" type="button" onClick={onPro}>Pro export options</button>
      </aside>
    </div>
    {receipt&&hasReceipt&&<div className="esl-pack-share-root"><PackSharedModal id="G21" title="Your export receipt" onClose={()=>setReceipt(false)}>
      <PackHeading eyebrow="EXPORT RECEIPT" title="Your export receipt" subtitle="These names come from your completed audio export."/>
      <section className="esl-pack-mix-panel esl-pack-share-card"><p>Audio: {artifact.audioFileName}</p><p>Manifest: {artifact.manifestFileName}</p><p>Keep the files together if you need to retain the origin details with the exported WAV.</p></section>
      <a className="esl-pack-secondary esl-pack-file-link" href={files!.manifest} download={artifact.manifestFileName}>Download origin manifest</a>
    </PackSharedModal></div>}
  </div>;
}
