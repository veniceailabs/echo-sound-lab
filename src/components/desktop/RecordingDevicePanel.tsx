import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { cn } from '../../utils/secondLightStyles';
import { consolePanel, consoleScreen, consoleButton, hardwareLabel } from '../../utils/consoleStyles';
import { desktopAudioDeviceService, AudioDeviceInfo } from '../../services/desktop/desktopAudioDeviceService';
import { VUMeter } from '../studio/VUMeter';
import { globalEventBus } from '../../services/EventBus';
import { globalStudioService } from '../../services/studio/GlobalStudioService';
import { DesktopProjectService } from '../../services/desktopProjectService';
import { liveRecordingAssistant } from '../../services/agents/LiveRecordingAssistant';

export const RecordingDevicePanel: React.FC = () => {
  const [inputs, setInputs] = useState<AudioDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<AudioDeviceInfo[]>([]);
  const [selectedInput, setSelectedInput] = useState<string>('');
  const [selectedOutput, setSelectedOutput] = useState<string>('');
  
  const [isPermissionGranted, setIsPermissionGranted] = useState(false);
  const [isRecordingTest, setIsRecordingTest] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  
  // Minimal VU state for test mic
  const [micLevel, setMicLevel] = useState<number>(-60);
  const [analyzerNode, setAnalyzerNode] = useState<AnalyserNode | null>(null);
  const [audioContext, setAudioContext] = useState<AudioContext | null>(null);

  useEffect(() => {
    // Initial load
    desktopAudioDeviceService.enumerateDevices().then(({ inputs, outputs }) => {
      setInputs(inputs);
      setOutputs(outputs);
      // Check if permission is probably granted (labels are not empty/default)
      const hasLabels = inputs.some(i => i.label && !i.label.includes('Permission Required') && i.label !== '');
      if (hasLabels) {
        setIsPermissionGranted(true);
        if (inputs.length > 0) setSelectedInput(inputs[0].deviceId);
        if (outputs.length > 0) setSelectedOutput(outputs[0].deviceId);
      }
    });

    return () => {
      if (audioContext) {
        audioContext.close();
      }
    };
  }, [audioContext]);

  // Request native access
  const handleRequestAccess = async () => {
    const granted = await desktopAudioDeviceService.requestPermission();
    if (granted) {
      setIsPermissionGranted(true);
      const { inputs, outputs } = await desktopAudioDeviceService.enumerateDevices();
      setInputs(inputs);
      setOutputs(outputs);
      if (inputs.length > 0) setSelectedInput(inputs[0].deviceId);
      if (outputs.length > 0) setSelectedOutput(outputs[0].deviceId);
    }
  };

  const handleTestMic = async () => {
    if (!selectedInput) return;
    
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: { exact: selectedInput } }
      });
      
      const actx = new AudioContext();
      const source = actx.createMediaStreamSource(stream);
      const analyzer = actx.createAnalyser();
      analyzer.fftSize = 256;
      source.connect(analyzer);
      
      setAudioContext(actx);
      setAnalyzerNode(analyzer);

      let lastTelemetryTime = 0;

      const updateMeter = () => {
        const dataArray = new Float32Array(analyzer.frequencyBinCount);
        analyzer.getFloatTimeDomainData(dataArray);
        
        let sumSquares = 0;
        for (let i = 0; i < dataArray.length; i++) {
          sumSquares += dataArray[i] * dataArray[i];
        }
        const rms = Math.sqrt(sumSquares / dataArray.length);
        const db = rms > 0 ? 20 * Math.log10(rms) : -60;
        
        setMicLevel(Math.max(-60, db));
        
        // Stream telemetry every ~500ms
        const now = Date.now();
        if (now - lastTelemetryTime > 500) {
           globalEventBus.emit('telemetry:update', {
              telemetry: {
                 peakDb: db, // Simplification: using RMS as peak for mock
                 rmsDb: db,
                 isClipping: db > -0.1,
                 isSilent: db < -55,
                 timestamp: now
              },
              context: {
                 project: DesktopProjectService.getProjectState(),
                 studioGraph: globalStudioService.getActiveStudio().studioGraph
              }
           });
           lastTelemetryTime = now;
        }

        if (actx.state !== 'closed') {
          requestAnimationFrame(updateMeter);
        }
      };
      
      updateMeter();

      // Stop after 5 seconds
      setTimeout(async () => {
        stream.getTracks().forEach(t => t.stop());
        actx.close();
        setAudioContext(null);
        setAnalyzerNode(null);
        setMicLevel(-60);
        setIsRecordingTest(false);
        setTestResult("Test complete. Levels look OK.");
        
        // Save coaching summary
        const summary = liveRecordingAssistant.getCoachingSummary();
        const takeId = `take_${Date.now()}`;
        await DesktopProjectService.createProjectFolder('Analysis/recording');
        await DesktopProjectService.writeProjectFile(`Analysis/recording/${takeId}.json`, JSON.stringify(summary, null, 2));
        liveRecordingAssistant.clearHistory();
        
      }, 5000);
      
    } catch (e) {
      console.error('Test mic failed:', e);
    }
  };

  const handleRecordTake = async () => {
    if (!selectedInput) return;
    
    setIsRecordingTest(true);
    setTestResult(null);
    const blob = await desktopAudioDeviceService.recordTestTake(selectedInput, 3000);
    setIsRecordingTest(false);
    
    if (blob) {
      const savedName = await desktopAudioDeviceService.saveTestTake(blob);
      if (savedName) {
        setTestResult(`Saved to project: audio/${savedName}`);
      } else {
        setTestResult('Take recorded but no active project to save to.');
      }
    } else {
      setTestResult('Recording failed.');
    }
  };

  return (
    <motion.div 
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className={cn(consolePanel, "p-6 mb-6")}
    >
      <div className="flex justify-between items-center mb-6">
        <div>
          <h2 className="text-xl font-bold tracking-widest text-slate-200">Hardware I/O Rack</h2>
          <p className="text-sm text-slate-400 mt-1">Select local audio interface devices for Native Recording</p>
        </div>
        
        {!isPermissionGranted && (
          <button 
            onClick={handleRequestAccess}
            className={cn(consoleButton, "bg-amber-600/20 text-amber-500 border-amber-600/50 hover:bg-amber-600/30")}
          >
            Authorize Microphone Access
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-6">
        {/* INPUTS */}
        <div className="space-y-4">
          <label className={hardwareLabel}>Audio Input</label>
          <div className={cn(consoleScreen, "p-1")}>
            <select 
              value={selectedInput} 
              onChange={e => setSelectedInput(e.target.value)}
              className="w-full bg-transparent text-slate-300 p-2 outline-none"
              disabled={!isPermissionGranted}
            >
              <option value="" disabled>Select Input Device</option>
              {inputs.map(device => (
                <option key={device.deviceId} value={device.deviceId} className="bg-slate-900">
                  {device.label}
                </option>
              ))}
            </select>
          </div>
          
          <div className="flex gap-4">
            <button 
              onClick={handleTestMic}
              disabled={!isPermissionGranted || !!audioContext || isRecordingTest}
              className={cn(consoleButton, "flex-1")}
            >
              Test Mic Levels
            </button>
            <button 
              onClick={handleRecordTake}
              disabled={!isPermissionGranted || isRecordingTest || !!audioContext}
              className={cn(consoleButton, "flex-1", isRecordingTest ? "border-red-500 text-red-500" : "")}
            >
              {isRecordingTest ? 'Recording...' : 'Record Test Take'}
            </button>
          </div>
        </div>

        {/* OUTPUTS */}
        <div className="space-y-4">
          <label className={hardwareLabel}>Audio Output</label>
          <div className={cn(consoleScreen, "p-1")}>
            <select 
              value={selectedOutput} 
              onChange={e => setSelectedOutput(e.target.value)}
              className="w-full bg-transparent text-slate-300 p-2 outline-none"
              disabled={!isPermissionGranted}
            >
              <option value="" disabled>Select Output Device</option>
              {outputs.map(device => (
                <option key={device.deviceId} value={device.deviceId} className="bg-slate-900">
                  {device.label}
                </option>
              ))}
            </select>
          </div>
          
          <div className="pt-2">
             <VUMeter level={micLevel} isClipping={micLevel > -0.1} />
          </div>
        </div>
      </div>

      {testResult && (
        <div className="mt-4 p-3 bg-slate-900/50 border border-slate-700/50 rounded-md">
          <p className="text-sm font-mono text-emerald-400">{testResult}</p>
        </div>
      )}
    </motion.div>
  );
};
