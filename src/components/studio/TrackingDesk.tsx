import React, { useState, useRef } from 'react';
import { motion } from 'framer-motion';
import { useRecorder } from '../../hooks/useRecorder';
import { mixCombinerService, type MixdownReport } from '../../services/mixCombinerService';
import { consolePanel, consoleScreen, consoleButton, consoleToggleActive, hardwareLabel } from '../../utils/consoleStyles';
import { cn } from '../../utils/secondLightStyles';
import { isDesktop } from '../../utils/electronDesktopApi';
import { DesktopProjectService } from '../../services/desktopProjectService';
import { RecordingDevicePanel } from '../desktop/RecordingDevicePanel';
import { LiveCoachPanel } from './LiveCoachPanel';

interface TrackingDeskProps {
  onTakeConfirmed?: (mixedBuffer: AudioBuffer) => void;
}

export const TrackingDesk: React.FC<TrackingDeskProps> = ({ onTakeConfirmed }) => {
  const [instrumentalFile, setInstrumentalFile] = useState<File | null>(null);
  const [instrumentalBuffer, setInstrumentalBuffer] = useState<AudioBuffer | null>(null);
  
  const { startRecording, stopRecording, recordingState, audioBlob } = useRecorder();
  const [isProcessing, setIsProcessing] = useState(false);
  const [mixReport, setMixReport] = useState<MixdownReport | null>(null);
  const [mixError, setMixError] = useState<string | null>(null);
  const beatAudioRef = useRef<HTMLAudioElement | null>(null);
  
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement> | React.MouseEvent) => {
    if (isDesktop && 'type' in e && e.type === 'click') {
      e.preventDefault();
      const result = await DesktopProjectService.importAudioFile();
      if (result) {
        setInstrumentalFile(new File([result.buffer], result.name, { type: 'audio/wav' }));
        const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
        const decoded = await ctx.decodeAudioData(result.buffer);
        setInstrumentalBuffer(decoded);
        ctx.close();
      }
      return;
    }
    
    // Normal web upload fallback
    const file = (e as React.ChangeEvent<HTMLInputElement>).target.files?.[0];
    if (!file) return;

    setInstrumentalFile(file);
    const buffer = await file.arrayBuffer();
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const decoded = await ctx.decodeAudioData(buffer);
    setInstrumentalBuffer(decoded);
    ctx.close();
  };
  
  const handleToggleRecord = () => {
    if (recordingState === 'recording') {
      stopRecording();
      if (beatAudioRef.current) {
        beatAudioRef.current.pause();
        beatAudioRef.current.currentTime = 0;
      }
    } else {
      startRecording();
      if (beatAudioRef.current) {
        beatAudioRef.current.play();
      }
    }
  };

  const handleMixAndMaster = async () => {
    if (!instrumentalBuffer || !audioBlob) return;
    setIsProcessing(true);
    setMixError(null);
    setMixReport(null);
    let ctx: AudioContext | null = null;
    
    try {
      ctx = new AudioContext();
      
      // Decode the recorded vocal blob
      const vocalArrayBuf = await audioBlob.arrayBuffer();
      const vocalBuffer = await ctx.decodeAudioData(vocalArrayBuf);
      
      // Create a protected premaster before the mastering stage. The report
      // makes any headroom reduction visible instead of hiding it in a clipper.
      const result = await mixCombinerService.mixDownWithReport(ctx, instrumentalBuffer, vocalBuffer, {
        instrumentalGainDb: -3,
        vocalGainDb: 0,
        targetPeakDbfs: -1,
      });
      setMixReport(result);
      
      if (onTakeConfirmed) {
        onTakeConfirmed(result.buffer);
      }
    } catch (err) {
      console.error('Failed to mix down track', err);
      setMixError((err as Error).message || 'ESL could not create the premaster.');
    } finally {
      await ctx?.close();
      setIsProcessing(false);
    }
  };

  return (
    <motion.div 
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      className={cn(consolePanel, "p-8 space-y-8")}
    >
      {/* 0. Desktop Audio Device I/O Panel & Coach */}
      {isDesktop && (
        <div className="grid grid-cols-3 gap-6">
          <div className="col-span-2">
            <RecordingDevicePanel />
          </div>
          <div className="col-span-1">
            <LiveCoachPanel />
          </div>
        </div>
      )}

      {/* 1. Instrumental Upload */}
      <div>
        <h3 className={cn(hardwareLabel, "mb-4")}>1. Load Beat</h3>
        <label className={cn(consoleScreen, "flex items-center justify-center w-full h-32 cursor-pointer hover:border-amber-500/50 transition-all")} onClick={handleFileUpload}>
          <span className="text-sm">
            {instrumentalFile ? instrumentalFile.name : 'Click to Upload Instrumental'}
          </span>
          {!isDesktop && <input type="file" accept="audio/*" onChange={handleFileUpload as any} className="hidden" />}
        </label>
        {instrumentalFile && (
          <audio ref={beatAudioRef} src={URL.createObjectURL(instrumentalFile)} className="hidden" />
        )}
      </div>

      {/* 2. Recording Transport */}
      <div>
        <h3 className="text-xl font-bold text-white mb-4">2. Tracking Transport</h3>
        <div className="flex items-center gap-6 p-6 bg-black/40 rounded-2xl border border-white/5 shadow-inner">
          <button 
            onClick={handleToggleRecord}
            disabled={!instrumentalBuffer}
            className={`w-16 h-16 rounded-full flex items-center justify-center transition-all ${
              recordingState === 'recording' 
                ? 'bg-red-500/20 border-2 border-red-500 shadow-[0_0_30px_rgba(239,68,68,0.4)]' 
                : 'bg-white/5 border border-white/10 hover:bg-red-500/10 hover:border-red-500/30'
            }`}
          >
            <div className={`rounded-full transition-all ${
              recordingState === 'recording' ? 'w-6 h-6 bg-red-500' : 'w-5 h-5 bg-red-400 rounded-full'
            }`} />
          </button>
          
          <div className="flex-1">
            <p className="text-xs font-mono uppercase tracking-widest text-slate-500 mb-2">Status</p>
            <p className={`text-lg font-bold ${recordingState === 'recording' ? 'text-red-400 animate-pulse' : 'text-slate-300'}`}>
              {recordingState === 'recording' ? 'RECORDING VOCALS...' : audioBlob ? 'TAKE RECORDED' : 'READY TO TRACK'}
            </p>
          </div>
        </div>
      </div>

      {/* 3. Mix & Deliver */}
      {audioBlob && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
          <h3 className="text-xl font-bold text-white mb-4">3. Finalize Take</h3>
          <button 
            onClick={handleMixAndMaster}
            disabled={isProcessing}
            className="w-full py-4 rounded-xl font-bold uppercase tracking-widest transition-all bg-gradient-to-r from-orange-500 to-orange-600 hover:from-orange-400 hover:to-orange-500 text-white shadow-[0_0_20px_rgba(249,115,22,0.3)] disabled:opacity-50"
          >
            {isProcessing ? 'Creating Safe Premaster...' : 'Create Safe Premaster'}
          </button>
          <div className="mt-3 min-h-5" aria-live="polite">
            {mixReport && (
              <p className={`text-sm ${mixReport.normalizedForHeadroom ? 'text-amber-300' : 'text-emerald-300'}`}>
                {mixReport.normalizedForHeadroom
                  ? `Premaster protected: reduced ${Math.abs(mixReport.appliedGainDb).toFixed(1)} dB to leave -1.0 dBFS sample-peak headroom.`
                  : 'Premaster preserved: the combined take already has safe headroom.'}
              </p>
            )}
            {mixError && <p className="text-sm text-red-300">{mixError}</p>}
          </div>
        </motion.div>
      )}
    </motion.div>
  );
};
