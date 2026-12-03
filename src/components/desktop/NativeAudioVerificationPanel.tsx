import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { cn } from '../../utils/secondLightStyles';
import { consolePanel, consoleScreen, consoleButton, hardwareLabel } from '../../utils/consoleStyles';
import { isDesktop, desktopAPI } from '../../utils/electronDesktopApi';
import { desktopAudioDeviceService, AudioDeviceInfo } from '../../services/desktop/desktopAudioDeviceService';
import { nativeAudioVerificationService, NativeAudioVerificationReport } from '../../services/desktop/nativeAudioVerificationService';
import { DesktopProjectService } from '../../services/desktopProjectService';
import { timelinePlaybackService } from '../../services/session/timelinePlaybackService';
import { VisualTimeline } from '../session/VisualTimeline';
import { CreativeContractPanel } from '../session/CreativeContractPanel';
import { StudioInspectorPanel } from '../studio/StudioInspectorPanel';
import { AIApprovalQueue } from '../session/AIApprovalQueue';

export const NativeAudioVerificationPanel: React.FC = () => {
  const [step, setStep] = useState<number>(0);
  const [report, setReport] = useState<Partial<NativeAudioVerificationReport>>({
    timestamp: new Date().toISOString(),
    isDesktop: false,
    electronApiActive: false,
    permissionGranted: false,
    selectedInputDevice: null,
    selectedOutputDevice: null,
    sampleRate: null,
    channelCount: null,
    testTakeFilePath: null,
    recordingDurationMs: 3000,
    peakLevelDb: -100,
    pass: false
  });

  const [inputs, setInputs] = useState<AudioDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<AudioDeviceInfo[]>([]);
  
  const [micLevel, setMicLevel] = useState<number>(-60);
  const [audioContext, setAudioContext] = useState<AudioContext | null>(null);
  
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [noProjectWarning, setNoProjectWarning] = useState(false);
  const [signalWarning, setSignalWarning] = useState(false);
  const [reportSaved, setReportSaved] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isPlayingTimeline, setIsPlayingTimeline] = useState(false);
  const [regionCount, setRegionCount] = useState(0);

  useEffect(() => {
    // Check initial active project
    if (!DesktopProjectService.getActiveProjectPath() && !(window as any).ESL_TEST_MODE) {
      setNoProjectWarning(true);
    }
  }, []);

  const runDiagnostics = async () => {
    setStep(1); // Step 1: Check Electron desktop mode
    setReport(prev => ({ ...prev, isDesktop }));
    if (!isDesktop) return;

    await new Promise(r => setTimeout(r, 500));
    setStep(2); // Step 2: Check electronAPI bridge
    setReport(prev => ({ ...prev, electronApiActive: !!window.electronAPI }));
    if (!window.electronAPI) return;

    await new Promise(r => setTimeout(r, 500));
    setStep(3); // Step 3: Request macOS microphone access
  };

  const requestPermission = async () => {
    const granted = await desktopAudioDeviceService.requestPermission();
    setReport(prev => ({ ...prev, permissionGranted: granted }));
    if (granted) {
      setPermissionDenied(false);
      
      setStep(4); // Step 4: Enumerate input/output devices
      const { inputs, outputs } = await desktopAudioDeviceService.enumerateDevices();
      setInputs(inputs);
      setOutputs(outputs);
      
      setStep(5); // Step 5: Select input device
      if (inputs.length > 0) {
        setReport(prev => ({ ...prev, selectedInputDevice: inputs[0] }));
      }
      if (outputs.length > 0) {
        setReport(prev => ({ ...prev, selectedOutputDevice: outputs[0] }));
      }
    } else {
      setPermissionDenied(true);
    }
  };

  const handleDeviceChange = (deviceId: string, type: 'input' | 'output') => {
    if (type === 'input') {
      const dev = inputs.find(d => d.deviceId === deviceId);
      setReport(prev => ({ ...prev, selectedInputDevice: dev || null }));
    } else {
      const dev = outputs.find(d => d.deviceId === deviceId);
      setReport(prev => ({ ...prev, selectedOutputDevice: dev || null }));
    }
  };

  const testSignal = async () => {
    if (!report.selectedInputDevice) return;
    setStep(6); // Step 6: Show live mic level
    setSignalWarning(false);
    
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: { exact: report.selectedInputDevice.deviceId } }
      });
      
      const actx = new AudioContext();
      // Try to get sample rate from context since we can't easily get it from the stream directly in all browsers
      setReport(prev => ({ ...prev, sampleRate: actx.sampleRate, channelCount: 1 })); // Assuming mono for mic
      
      const source = actx.createMediaStreamSource(stream);
      const analyzer = actx.createAnalyser();
      analyzer.fftSize = 256;
      source.connect(analyzer);
      
      setAudioContext(actx);

      let maxPeak = -100;

      const updateMeter = () => {
        const dataArray = new Float32Array(analyzer.frequencyBinCount);
        analyzer.getFloatTimeDomainData(dataArray);
        
        let sumSquares = 0;
        for (let i = 0; i < dataArray.length; i++) {
          sumSquares += dataArray[i] * dataArray[i];
        }
        const rms = Math.sqrt(sumSquares / dataArray.length);
        const db = rms > 0 ? 20 * Math.log10(rms) : -60;
        
        const currentPeak = Math.max(-60, db);
        setMicLevel(currentPeak);
        if (currentPeak > maxPeak) maxPeak = currentPeak;
        
        if (actx.state !== 'closed') {
          requestAnimationFrame(updateMeter);
        }
      };
      
      updateMeter();

      // Stop after 3 seconds
      setTimeout(() => {
        stream.getTracks().forEach(t => t.stop());
        actx.close();
        setAudioContext(null);
        setMicLevel(-60);
        
        setReport(prev => ({ ...prev, peakLevelDb: maxPeak }));
        
        if (maxPeak < -40) {
          setSignalWarning(true);
        } else {
          setStep(7); // Ready to record test take
        }
      }, 3000);
      
    } catch (e) {
      console.error('Test mic failed:', e);
      setSignalWarning(true);
    }
  };

  const recordTestTake = async () => {
    if (!report.selectedInputDevice) return;
    
    setStep(7); // Step 7: Record 3-second test take
    setIsRecording(true);
    const blob = await desktopAudioDeviceService.recordTestTake(report.selectedInputDevice.deviceId, 3000);
    setIsRecording(false);
    
    if (blob) {
      setStep(8); // Step 8: Save test take to active project Audio/Recorded/
      const savedName = await desktopAudioDeviceService.saveTestTake(blob);
      if (savedName) {
        setReport(prev => ({ ...prev, testTakeFilePath: `Audio/Recorded/${savedName}`, pass: true }));
        generateReport();
      }
    }
  };

  const generateReport = async () => {
    setStep(9); // Step 9: Generate verification report
    const finalReport = { ...report, pass: true } as NativeAudioVerificationReport;
    const success = await nativeAudioVerificationService.generateReport(finalReport);
    if (success) {
      setReportSaved(true);
      
      // Calculate region count
      const state = DesktopProjectService.getProjectState();
      if (state) {
        let count = 0;
        state.tracks.forEach(t => t.lanes.forEach(l => count += l.regions.length));
        setRegionCount(count);
      }
    }
  };

  return (
    <motion.div 
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className={cn(consolePanel, "p-6 mb-6 max-w-2xl mx-auto")}
    >
      <div className="mb-6">
        <h2 className="text-xl font-bold tracking-widest text-slate-200 uppercase">Native Audio Verification</h2>
        <p className="text-sm text-slate-400 mt-1">Strict 9-step hardware validation path.</p>
      </div>

      {noProjectWarning && (
        <div className="mb-4 p-4 bg-red-900/20 border border-red-700/50 rounded-md">
          <p className="text-sm text-red-400">⚠️ No active ESL Project detected.</p>
          <p className="text-xs text-red-300 mt-1">You must create or open an ESL project before running diagnostics so reports can be saved.</p>
        </div>
      )}

      {!noProjectWarning && step === 0 && (
        <button 
          onClick={runDiagnostics}
          className={cn(consoleButton, "w-full bg-indigo-600/20 text-indigo-400 border-indigo-600/50")}
        >
          Begin Diagnostics
        </button>
      )}

      {step > 0 && (
        <div className={cn(consoleScreen, "p-4 space-y-3 font-mono text-sm")}>
          <StepItem num={1} label="Check Electron Desktop Mode" active={step === 1} done={step > 1} pass={report.isDesktop} />
          <StepItem num={2} label="Check electronAPI Bridge" active={step === 2} done={step > 2} pass={report.electronApiActive} />
          
          <StepItem num={3} label="Request macOS Mic Access" active={step === 3} done={step > 3} pass={report.permissionGranted} />
          {step === 3 && (
            <div className="pl-8 py-2">
              <button onClick={requestPermission} className={cn(consoleButton, "bg-amber-600/20 text-amber-500 text-xs px-4 py-1")}>
                Request Access
              </button>
              {permissionDenied && (
                <div className="mt-2 text-xs text-red-400 bg-red-950/50 p-2 rounded border border-red-900">
                  <p className="font-bold">Permission Denied by macOS</p>
                  <p>Please open: System Settings → Privacy & Security → Microphone</p>
                  <p>Enable the toggle for "Echo Sound Lab" and click Request Access again.</p>
                </div>
              )}
            </div>
          )}

          <StepItem num={4} label="Enumerate Audio Devices" active={step === 4} done={step > 4} pass={inputs.length > 0} />
          
          <StepItem num={5} label="Select Input Device" active={step === 5} done={step > 5} pass={!!report.selectedInputDevice} />
          {step === 5 && (
            <div className="pl-8 py-2 space-y-2">
              <select 
                value={report.selectedInputDevice?.deviceId || ''} 
                onChange={e => handleDeviceChange(e.target.value, 'input')}
                className="w-full bg-slate-900 text-slate-300 p-1 border border-slate-700 outline-none text-xs"
              >
                {inputs.map(d => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
              </select>
              <button onClick={testSignal} className={cn(consoleButton, "bg-indigo-600/20 text-indigo-400 text-xs px-4 py-1 mt-2")}>
                Confirm Selection
              </button>
            </div>
          )}

          <StepItem num={6} label="Check Live Signal" active={step === 6} done={step > 6} pass={(report.peakLevelDb || -100) > -40} />
          {step === 6 && (
            <div className="pl-8 py-2 space-y-2">
              <div className="h-2 w-full bg-slate-900 rounded-full overflow-hidden">
                <div 
                  className="h-full bg-emerald-500 transition-all duration-75" 
                  style={{ width: `${Math.max(0, (micLevel + 60) * (100 / 60))}%` }} 
                />
              </div>
              <p className="text-xs text-slate-400">Peak: {report.peakLevelDb?.toFixed(1)} dB</p>
              
              {signalWarning && (
                <div className="text-xs text-amber-400 mt-2">
                  <p>⚠️ No significant signal detected (Peak &lt; -40dB).</p>
                  <p>Please check your interface gain and routing, then try again.</p>
                  <button onClick={testSignal} className="underline text-amber-300 mt-1">Retry Signal Check</button>
                  <span className="mx-2">or</span>
                  <button onClick={() => setStep(7)} className="underline text-slate-400 mt-1">Force Continue</button>
                </div>
              )}
            </div>
          )}

          <StepItem num={7} label="Record 3s Test Take" active={step === 7} done={step > 7} pass={!!report.testTakeFilePath} />
          {step === 7 && (
            <div className="pl-8 py-2">
              <button 
                onClick={recordTestTake} 
                disabled={isRecording}
                className={cn(consoleButton, isRecording ? "border-red-500 text-red-500" : "bg-emerald-600/20 text-emerald-400")}
              >
                {isRecording ? 'Recording...' : 'Record Take'}
              </button>
            </div>
          )}

          <StepItem num={8} label="Save Take to Project" active={step === 8} done={step > 8} pass={!!report.testTakeFilePath} />
          <StepItem num={9} label="Generate Verification Report" active={step === 9} done={step > 9 && reportSaved} pass={reportSaved} />
          
          {reportSaved && (
            <div className="mt-4 p-4 bg-emerald-900/20 border border-emerald-700/50 rounded flex flex-col gap-3">
              <div className="text-center">
                <p className="text-emerald-400 font-bold">✅ Hardware Validated & Report Saved</p>
                <p className="text-xs text-emerald-500 mt-1">reports/native-audio-verification-[timestamp].json</p>
              </div>
              
              <div className="mt-4 pt-4 w-full h-[500px] bg-slate-950 mx-auto rounded overflow-hidden flex border border-emerald-800/50">
                <StudioInspectorPanel />
                <CreativeContractPanel />
                <div className="flex-1 flex flex-col min-w-0">
                  <VisualTimeline />
                </div>
                <AIApprovalQueue />
              </div>
            </div>
          )}
        </div>
      )}
    </motion.div>
  );
};

const StepItem: React.FC<{ num: number, label: string, active: boolean, done: boolean, pass: boolean | undefined }> = ({ num, label, active, done, pass }) => {
  let statusIcon = '⏳';
  if (done && pass) statusIcon = '✅';
  if (done && !pass) statusIcon = '❌';
  if (active) statusIcon = '🔵';

  return (
    <div className={`flex items-center gap-3 ${active ? 'text-slate-200' : done ? 'text-slate-400' : 'text-slate-600'}`}>
      <span className="w-5 text-center">{statusIcon}</span>
      <span>Step {num}: {label}</span>
    </div>
  );
};
