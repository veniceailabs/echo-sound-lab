import React, { useState, useEffect } from 'react';
import { cn } from '../../utils/secondLightStyles';
import { ESLStudio, HardwareProfile, AcousticProfile, VisionProviderConfig } from '../../types';
import { DEFAULT_VISION_PROVIDER_CONFIG } from '../../types/eslStudio';
import { globalEventBus } from '../../services/EventBus';
import { globalStudioService } from '../../services/studio/GlobalStudioService';
import { studioVisionCalibrationService, StudioCalibrationDraft, ProviderStatus, VisionQAResult } from '../../services/studio/studioVisionCalibrationService';

export const StudioInspectorPanel: React.FC = () => {
  const [studio, setStudio] = useState<ESLStudio | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [calibrationDraft, setCalibrationDraft] = useState<StudioCalibrationDraft | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [hints, setHints] = useState('');
  const [pendingImages, setPendingImages] = useState<string[]>([]);
  const [providerConfig, setProviderConfig] = useState<VisionProviderConfig>(
    studioVisionCalibrationService.getProviderConfig()
  );
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const [isTestingProvider, setIsTestingProvider] = useState(false);
  const [showProviderSettings, setShowProviderSettings] = useState(false);
  const [qaResults, setQaResults] = useState<VisionQAResult[] | null>(null);
  const [isRunningQA, setIsRunningQA] = useState(false);

  useEffect(() => {
    setStudio(globalStudioService.getActiveStudio());

    const onStudioChanged = (newStudio: ESLStudio) => {
      setStudio({ ...newStudio });
    };

    globalEventBus.on('studio:stateChanged', onStudioChanged);
    return () => globalEventBus.off('studio:stateChanged', onStudioChanged);
  }, []);

  if (!studio) return null;

  const handleSave = () => {
    globalStudioService.updateActiveStudio(studio);
    setIsEditing(false);
  };

  const updateHardware = (field: keyof HardwareProfile, val: string) => {
    setStudio(prev => {
      if (!prev) return prev;
      return { ...prev, hardware: { ...prev.hardware, [field]: val } };
    });
  };

  const updateAcoustics = (field: keyof AcousticProfile, val: any) => {
    setStudio(prev => {
      if (!prev) return prev;
      return { ...prev, acoustics: { ...prev.acoustics, [field]: val } };
    });
  };

  const handleTestProvider = async () => {
    setIsTestingProvider(true);
    const status = await studioVisionCalibrationService.testProviderConnection();
    setProviderStatus(status);
    setIsTestingProvider(false);
  };

  const handleSaveProviderConfig = () => {
    studioVisionCalibrationService.setProviderConfig(providerConfig);
    setShowProviderSettings(false);
    setProviderStatus(null);
  };

  const handleRunQA = async () => {
    setIsRunningQA(true);
    const results = await studioVisionCalibrationService.runQA();
    setQaResults(results);
    setIsRunningQA(false);
  };

  const triggerFileInput = () => {
    if (fileInputRef.current) {
      fileInputRef.current.click();
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const newImages: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const base64 = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = (event) => resolve(event.target?.result as string);
        reader.readAsDataURL(file);
      });
      newImages.push(base64);
    }
    
    setPendingImages(prev => [...prev, ...newImages].slice(0, 3)); // Max 3 images
    e.target.value = ''; // Reset
  };

  const handleRunCalibration = async () => {
    if (pendingImages.length === 0) return;
    setIsCalibrating(true);
    const draft = await studioVisionCalibrationService.analyzeStudioImage(pendingImages, hints);
    setCalibrationDraft(draft);
    setPendingImages([]);
    setIsCalibrating(false);
  };

  const handleApplyDraft = () => {
    if (calibrationDraft && studio) {
      const newStudio = { ...studio };
      newStudio.hardware = calibrationDraft.detectedHardware;
      newStudio.acoustics = calibrationDraft.detectedAcoustics;
      
      // Preserve or set twin
      if (calibrationDraft.twin) {
        if (!newStudio.studioGraph) {
          newStudio.studioGraph = {
            fingerprints: {},
            recordingRiskScore: 0,
            monitoringBiasScore: 0,
            recommendedSetupMoves: [],
            councilContextNotes: []
          };
        }
        newStudio.studioGraph.twin = calibrationDraft.twin;
      }
      
      globalStudioService.updateActiveStudio(newStudio);
      setCalibrationDraft(null);
    }
  };

  return (
    <div className="flex flex-col h-full bg-slate-900 border-r border-slate-800 text-slate-300 p-4 font-mono text-xs w-72 shrink-0 overflow-y-auto">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h2 className="text-emerald-400 font-bold tracking-widest uppercase">Studio</h2>
          <div className="text-[10px] text-slate-500 mt-1">Environment Context</div>
        </div>
        <button
          onClick={() => isEditing ? handleSave() : setIsEditing(true)}
          className="px-3 py-1 bg-emerald-900/40 hover:bg-emerald-800/60 border border-emerald-700/50 rounded text-emerald-300 font-bold transition-colors"
        >
          {isEditing ? 'SAVE' : 'EDIT'}
        </button>
      </div>

      {!isEditing && !calibrationDraft && (
        <div className="mb-6 space-y-2">
          <input 
            type="text" 
            placeholder="Optional hint (e.g. 'I am in a garage')" 
            value={hints}
            onChange={e => setHints(e.target.value)}
            className="w-full bg-slate-950/50 border border-slate-800 rounded px-2 py-1.5 text-[10px] text-slate-300 placeholder-slate-600"
          />
          <div className="flex gap-2 mb-2">
            {[0, 1, 2].map(i => (
              <div 
                key={i} 
                className="flex-1 aspect-square bg-slate-950/50 border border-slate-800 rounded flex flex-col items-center justify-center text-slate-600 relative overflow-hidden"
              >
                {pendingImages[i] ? (
                  <img src={pendingImages[i]} alt="Upload" className="w-full h-full object-cover" />
                ) : (
                  <span className="text-[8px] uppercase">{['Front', 'Left', 'Right'][i]}</span>
                )}
                {pendingImages[i] && (
                  <button 
                    onClick={() => setPendingImages(prev => prev.filter((_, idx) => idx !== i))}
                    className="absolute top-0 right-0 bg-red-900/80 text-white w-4 h-4 text-[8px] flex items-center justify-center"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <button
              onClick={triggerFileInput}
              disabled={isCalibrating || pendingImages.length >= 3}
              className="flex-1 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-slate-300 font-bold uppercase disabled:opacity-50 transition-colors text-[9px]"
            >
              Add Image
            </button>
            <button
              onClick={handleRunCalibration}
              disabled={isCalibrating || pendingImages.length === 0}
              className="flex-[2] py-1.5 bg-blue-900/30 hover:bg-blue-800/50 border border-blue-700/50 rounded text-blue-400 font-bold tracking-wider uppercase disabled:opacity-50 transition-colors"
            >
              {isCalibrating ? 'Analyzing...' : 'Auto-Calibrate Studio'}
            </button>
          </div>
          <input 
            type="file" 
            accept="image/*" 
            multiple
            ref={fileInputRef} 
            onChange={handleFileUpload} 
            className="hidden" 
          />
          {/* Provider settings toggle */}
          <button
            onClick={() => setShowProviderSettings(v => !v)}
            className="w-full py-1 text-[9px] text-slate-500 hover:text-slate-300 border border-slate-800 rounded transition-colors"
          >
            {showProviderSettings ? 'Hide Provider Settings' : 'Configure Provider'}
          </button>
          {showProviderSettings && (
            <div className="space-y-2 p-2 bg-slate-950/50 rounded border border-slate-800">
              <div className="text-[9px] text-slate-400 font-bold uppercase">Vision Provider</div>
              <select
                value={providerConfig.provider}
                onChange={e => setProviderConfig(p => ({ ...p, provider: e.target.value as any }))}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[10px] text-slate-200"
              >
                <option value="ollama">Ollama (Local)</option>
                <option value="nexus">NEXUS (Remote)</option>
              </select>
              <input
                type="text"
                placeholder="http://localhost:11434"
                value={providerConfig.ollamaEndpoint}
                onChange={e => setProviderConfig(p => ({ ...p, ollamaEndpoint: e.target.value }))}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[10px] text-slate-200"
              />
              <input
                type="text"
                placeholder="Model name (e.g. llava)"
                value={providerConfig.ollamaModel}
                onChange={e => setProviderConfig(p => ({ ...p, ollamaModel: e.target.value }))}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[10px] text-slate-200"
              />
              {providerConfig.provider === 'nexus' && (
                <input
                  type="text"
                  placeholder="NEXUS endpoint URL"
                  value={providerConfig.nexusEndpoint || ''}
                  onChange={e => setProviderConfig(p => ({ ...p, nexusEndpoint: e.target.value }))}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[10px] text-slate-200"
                />
              )}
              <div className="flex gap-1">
                <button
                  onClick={handleTestProvider}
                  disabled={isTestingProvider}
                  className="flex-1 py-1 bg-indigo-900/40 hover:bg-indigo-800/60 border border-indigo-700/50 text-indigo-300 rounded text-[9px] font-bold disabled:opacity-50"
                >
                  {isTestingProvider ? 'Testing...' : 'Test Provider'}
                </button>
                <button
                  onClick={handleSaveProviderConfig}
                  className="flex-1 py-1 bg-emerald-900/40 hover:bg-emerald-800/60 border border-emerald-700/50 text-emerald-300 rounded text-[9px] font-bold"
                >
                  Save
                </button>
              </div>
              {providerStatus && (
                <div className={`text-[9px] p-2 rounded border ${providerStatus.reachable ? 'bg-emerald-950/40 border-emerald-800 text-emerald-400' : 'bg-red-950/40 border-red-800 text-red-400'}`}>
                  <div>{providerStatus.reachable ? '● Connected' : '● Unreachable'}</div>
                  {providerStatus.modelAvailable && <div>Model: {providerStatus.modelName} ✓</div>}
                  {providerStatus.error && <div className="mt-1 text-[8px] opacity-70">{providerStatus.error}</div>}
                </div>
              )}
              {/* QA runner */}
              <button
                onClick={handleRunQA}
                disabled={isRunningQA}
                className="w-full py-1 bg-amber-900/30 hover:bg-amber-800/50 border border-amber-700/50 text-amber-400 rounded text-[9px] font-bold disabled:opacity-50"
              >
                {isRunningQA ? 'Running QA...' : 'Run Vision QA Gate'}
              </button>
              {qaResults && (
                <div className="space-y-1">
                  {qaResults.map((r, i) => (
                    <div key={i} className={`text-[9px] flex gap-1 ${r.passed ? 'text-emerald-400' : 'text-red-400'}`}>
                      <span>{r.passed ? '✓' : '✗'}</span>
                      <span className="flex-1 truncate" title={r.detail}>{r.testName}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {/* Privacy Note */}
          <div className="text-[9px] text-slate-600 italic">
            Images are processed locally when using Ollama. Review draft before applying.
          </div>
        </div>
      )}

      {calibrationDraft ? (
        <div className="space-y-4 bg-blue-950/30 p-3 rounded border border-blue-900/50">
          <div className="text-blue-400 font-bold uppercase text-[10px] tracking-wider mb-2 flex justify-between">
            <span>Studio Vision Calibration v0</span>
            <span>Draft</span>
          </div>
          
          <div className="text-[10px] text-slate-400 italic">
            Provider: <span className="font-bold text-blue-300">{calibrationDraft.provider.toUpperCase()}</span>
          </div>

          <div className="space-y-2">
            <h4 className="text-slate-300 font-bold">Detected Hardware</h4>
            <div className="text-emerald-400">{calibrationDraft.detectedHardware.microphone}</div>
            <div className="text-emerald-400">{calibrationDraft.detectedHardware.audioInterface}</div>
            <div className="text-emerald-400">{calibrationDraft.detectedHardware.headphones}</div>
          </div>

          <div className="space-y-2 pt-2 border-t border-slate-800">
            <h4 className="text-slate-300 font-bold">Acoustic Assessment</h4>
            <div className="text-amber-400 capitalize">Room: {calibrationDraft.detectedAcoustics.roomType} ({calibrationDraft.detectedAcoustics.noiseFloorDb} dB)</div>
            <div className="text-slate-400">{calibrationDraft.detectedAcoustics.description}</div>
            {calibrationDraft.warnings && calibrationDraft.warnings.length > 0 && (
              <div className="text-red-400 text-[10px]">
                Warnings: {calibrationDraft.warnings.join(', ')}
              </div>
            )}
          </div>

          <div className="space-y-2 pt-2 border-t border-slate-800">
            <h4 className="text-slate-300 font-bold">Placement Notes</h4>
            <div className="text-slate-400">{calibrationDraft.placementNotes}</div>
            {calibrationDraft.recommendedMoves && calibrationDraft.recommendedMoves.length > 0 && (
              <ul className="text-[9px] text-slate-500 list-disc pl-4 space-y-1 mt-1">
                {calibrationDraft.recommendedMoves.map((move, i) => (
                  <li key={i}>{move}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex gap-2 pt-4">
            <button
              onClick={() => setCalibrationDraft(null)}
              className="flex-1 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded border border-slate-700"
            >
              Discard
            </button>
            <button
              onClick={handleApplyDraft}
              className="flex-1 py-1.5 bg-emerald-900/40 hover:bg-emerald-800/60 text-emerald-400 rounded border border-emerald-700/50 font-bold"
            >
              Apply to Profile
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Basic Info */}
          <div>
          <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">Studio Name</label>
          {isEditing ? (
            <input
              type="text"
              value={studio.name}
              onChange={e => setStudio({ ...studio, name: e.target.value })}
              className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200"
            />
          ) : (
            <div className="text-slate-200">{studio.name}</div>
          )}
        </div>

        {/* Hardware Profile */}
        <div className="pt-4 border-t border-slate-800">
          <h3 className="text-[10px] font-bold text-slate-400 uppercase mb-3">Hardware Profile</h3>
          
          <div className="space-y-3">
            <div>
              <label className="block text-[10px] text-slate-500 mb-1">Microphone</label>
              {isEditing ? (
                <input type="text" value={studio.hardware.microphone} onChange={e => updateHardware('microphone', e.target.value)} className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200" />
              ) : (
                <div className="text-slate-200">{studio.hardware.microphone}</div>
              )}
            </div>

            <div>
              <label className="block text-[10px] text-slate-500 mb-1">Audio Interface</label>
              {isEditing ? (
                <input type="text" value={studio.hardware.audioInterface} onChange={e => updateHardware('audioInterface', e.target.value)} className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200" />
              ) : (
                <div className="text-slate-200">{studio.hardware.audioInterface}</div>
              )}
            </div>

            <div>
              <label className="block text-[10px] text-slate-500 mb-1">Monitors / Headphones</label>
              {isEditing ? (
                <input type="text" value={studio.hardware.headphones} onChange={e => updateHardware('headphones', e.target.value)} className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200" />
              ) : (
                <div className="text-slate-200">{studio.hardware.headphones}</div>
              )}
            </div>
          </div>
        </div>

        {/* Acoustic Profile */}
        <div className="pt-4 border-t border-slate-800">
          <h3 className="text-[10px] font-bold text-slate-400 uppercase mb-3">Acoustic Profile</h3>
          
          <div className="space-y-3">
            <div>
              <label className="block text-[10px] text-slate-500 mb-1">Room Type</label>
              {isEditing ? (
                <select 
                  value={studio.acoustics.roomType} 
                  onChange={e => updateAcoustics('roomType', e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200"
                >
                  <option value="untreated">Untreated / Bedroom</option>
                  <option value="treated">Treated Room</option>
                  <option value="professional">Professional Facility</option>
                  <option value="mobile">Mobile / Car</option>
                </select>
              ) : (
                <div className="text-slate-200 capitalize">{studio.acoustics.roomType}</div>
              )}
            </div>

            <div>
              <label className="block text-[10px] text-slate-500 mb-1">Noise Floor (dB)</label>
              {isEditing ? (
                <input type="number" value={studio.acoustics.noiseFloorDb} onChange={e => updateAcoustics('noiseFloorDb', parseFloat(e.target.value))} className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200" />
              ) : (
                <div className="text-slate-200">{studio.acoustics.noiseFloorDb} dB</div>
              )}
            </div>
          </div>
        </div>

        {/* Studio Graph */}
        {!isEditing && studio.studioGraph && (
          <div className="pt-4 border-t border-slate-800">
            <h3 className="text-[10px] font-bold text-slate-400 uppercase mb-3 flex items-center justify-between">
              <span>Studio Graph</span>
              <span className={`px-1.5 py-0.5 rounded text-[8px] ${studio.studioGraph.recordingRiskScore > 30 ? 'bg-amber-900/40 text-amber-400 border border-amber-800' : 'bg-emerald-900/40 text-emerald-400 border border-emerald-800'}`}>
                Risk: {studio.studioGraph.recordingRiskScore}
              </span>
            </h3>
            
            <div className="space-y-4">
              {studio.studioGraph.fingerprints.microphone && (
                <div className="bg-slate-800/30 p-2 rounded border border-slate-700/50">
                  <div className="text-[9px] font-bold text-emerald-400 mb-1">
                    🎤 {studio.studioGraph.fingerprints.microphone.displayName}
                  </div>
                  <div className="text-[9px] text-slate-400">
                    <span className="text-slate-500">Bias:</span> {studio.studioGraph.fingerprints.microphone.frequencyBias}
                  </div>
                  {studio.studioGraph.fingerprints.microphone.knownIssues.length > 0 && (
                    <div className="text-[9px] text-amber-500 mt-1">
                      ! {studio.studioGraph.fingerprints.microphone.knownIssues[0]}
                    </div>
                  )}
                </div>
              )}

              {studio.studioGraph.fingerprints.headphones && (
                <div className="bg-slate-800/30 p-2 rounded border border-slate-700/50">
                  <div className="text-[9px] font-bold text-emerald-400 mb-1">
                    🎧 {studio.studioGraph.fingerprints.headphones.displayName}
                  </div>
                  <div className="text-[9px] text-slate-400">
                    <span className="text-slate-500">Bias:</span> {studio.studioGraph.fingerprints.headphones.frequencyBias}
                  </div>
                </div>
              )}

              {studio.studioGraph.fingerprints.room && (
                <div className="bg-slate-800/30 p-2 rounded border border-slate-700/50">
                  <div className="text-[9px] font-bold text-emerald-400 mb-1">
                    🏠 {studio.studioGraph.fingerprints.room.displayName}
                  </div>
                  <div className="text-[9px] text-slate-400">
                    <span className="text-slate-500">Risk:</span> {studio.studioGraph.fingerprints.room.reflectionRisk}
                  </div>
                </div>
              )}
            </div>

            {/* Acoustic Digital Twin */}
            {studio.studioGraph.twin && (
              <div className="mt-4 bg-indigo-950/20 p-2 rounded border border-indigo-900/50">
                <div className="text-[9px] font-bold text-indigo-400 mb-2 uppercase tracking-wider flex justify-between">
                  <span>Acoustic Digital Twin</span>
                  <span className="text-[8px] text-indigo-500 normal-case italic">Estimated from images</span>
                </div>
                <div className="space-y-2 text-[9px]">
                  <div className="flex justify-between items-center group">
                    <span className="text-slate-500 cursor-help" title="Distance from mouth to microphone.">Mic Distance:</span>
                    <span className="text-slate-300">~{studio.studioGraph.twin.microphoneProximityInches} in</span>
                  </div>
                  <div className="flex justify-between items-center group">
                    <span className="text-slate-500 cursor-help" title="Angle of the mic relative to your mouth.">Mic Angle:</span>
                    <span className="text-slate-300">{studio.studioGraph.twin.microphoneOffAxisAngle}° off-axis</span>
                  </div>
                  <div className="flex justify-between items-center group">
                    <span className="text-slate-500 cursor-help" title="Difference in distance between left/right speakers and the center.">Monitor Asymmetry:</span>
                    <span className="text-slate-300">{studio.studioGraph.twin.monitorAsymmetryInches} in</span>
                  </div>
                  <div className="flex justify-between items-center group">
                    <span className="text-slate-500 cursor-help" title="Distance from left speaker to the wall behind it.">L Monitor to Wall:</span>
                    <span className="text-slate-300">~{studio.studioGraph.twin.leftMonitorWallDistanceInches} in</span>
                  </div>
                  <div className="flex justify-between items-center group">
                    <span className="text-slate-500 cursor-help" title="Distance from right speaker to the wall behind it.">R Monitor to Wall:</span>
                    <span className="text-slate-300">~{studio.studioGraph.twin.rightMonitorWallDistanceInches} in</span>
                  </div>
                  <div className="flex justify-between items-center group">
                    <span className="text-slate-500 cursor-help" title="Risk of sound bouncing off your desk into the mic.">Desk Reflection:</span>
                    <span className="text-slate-300 capitalize">{studio.studioGraph.twin.deskReflectionProximity}</span>
                  </div>
                  <div className="flex justify-between items-center group">
                    <span className="text-slate-500 cursor-help" title="Risk of low frequencies building up in the room.">Standing Wave Risk:</span>
                    <span className="text-slate-300 capitalize">{studio.studioGraph.twin.standingWaveRisk}</span>
                  </div>
                </div>
                <div className="mt-2 text-[8px] text-indigo-500/80 italic text-center">
                  Confirm measurements when possible
                </div>
              </div>
            )}
            
            {/* Setup Moves */}
            {studio.studioGraph.recommendedSetupMoves.length > 0 && (
              <div className="mt-4">
                <h4 className="text-[9px] font-bold text-slate-400 uppercase mb-2">Setup Recommendations</h4>
                <div className="bg-slate-900 border border-slate-700/50 p-2 rounded">
                  <ul className="text-[9px] text-emerald-400/90 list-disc pl-3 space-y-1">
                    {studio.studioGraph.recommendedSetupMoves.map((m, i) => (
                      <li key={i}>{m}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      )}
      
      {!isEditing && !calibrationDraft && (
        <div className="mt-8 pt-4 border-t border-slate-800 text-[10px] text-slate-600 italic">
          Intelligence nodes will calibrate their analysis based on this environment.
        </div>
      )}
    </div>
  );
};
