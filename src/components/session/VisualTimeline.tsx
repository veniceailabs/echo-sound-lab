import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { cn } from '../../utils/secondLightStyles';
import { ESLProject, SessionTrack, TimelineRegion } from '../../types';
import { globalEventBus } from '../../services/EventBus';
import { DesktopProjectService } from '../../services/desktopProjectService';
import { timelinePlaybackService } from '../../services/session/timelinePlaybackService';
import { timelineIntegrityService, TimelineIntegrityReport } from '../../services/session/timelineIntegrityService';
import { regionAnalysisService, RegionAnalysisReport } from '../../services/session/RegionAnalysisService';
import { agentOrchestrator } from '../../services/agents/AgentOrchestrator';

export const VisualTimeline: React.FC = () => {
  const [project, setProject] = useState<ESLProject | null>(null);
  const [playheadTime, setPlayheadTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [integrityReport, setIntegrityReport] = useState<TimelineIntegrityReport | null>(null);
  
  // Selection & Drag State
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null);
  const [analyzingRegionId, setAnalyzingRegionId] = useState<string | null>(null);
  const [isAnalyzingArrangement, setIsAnalyzingArrangement] = useState(false);
  const [draggingRegionId, setDraggingRegionId] = useState<string | null>(null);
  const [dragStartX, setDragStartX] = useState(0);
  const [dragStartSample, setDragStartSample] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);

  // Constants
  const PIXELS_PER_SECOND = 100;
  const sampleRate = project?.metadata.sampleRate || 44100;

  // Initialize and subscribe
  useEffect(() => {
    setProject(DesktopProjectService.getProjectState());
    setIsPlaying(timelinePlaybackService.isPlaying);

    const onStateChanged = async (newState: ESLProject) => {
      setProject({ ...newState });
      const report = await timelineIntegrityService.validateTimeline(newState);
      setIntegrityReport(report);
    };
    const onPlayStarted = () => setIsPlaying(true);
    const onPlayStopped = () => {
      setIsPlaying(false);
      setPlayheadTime(0);
    };
    const onTimeUpdate = (e: { currentTime: number }) => setPlayheadTime(e.currentTime);

    globalEventBus.on('project:stateChanged', onStateChanged);
    globalEventBus.on('playback:started', onPlayStarted);
    globalEventBus.on('playback:stopped', onPlayStopped);
    globalEventBus.on('playback:timeUpdate', onTimeUpdate);

    return () => {
      globalEventBus.off('project:stateChanged', onStateChanged);
      globalEventBus.off('playback:started', onPlayStarted);
      globalEventBus.off('playback:stopped', onPlayStopped);
      globalEventBus.off('playback:timeUpdate', onTimeUpdate);
    };
  }, []);

  // Keyboard Shortcuts (Split & Delete)
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      if (!selectedRegionId || !project) return;
      
      // Delete Region
      if (e.key === 'Backspace' || e.key === 'Delete') {
        const newState = { ...project };
        for (const track of newState.tracks) {
          for (const lane of track.lanes) {
            const idx = lane.regions.findIndex(r => r.id === selectedRegionId);
            if (idx !== -1) {
              lane.regions.splice(idx, 1);
              await DesktopProjectService.updateProjectState(newState);
              setSelectedRegionId(null);
              return;
            }
          }
        }
      }

      // Split Region at playhead
      if (e.key === 's' || e.key === 'S') {
        const newState = { ...project };
        const currentSample = Math.floor(playheadTime * sampleRate);

        for (const track of newState.tracks) {
          for (const lane of track.lanes) {
            const idx = lane.regions.findIndex(r => r.id === selectedRegionId);
            if (idx !== -1) {
              const r1 = lane.regions[idx];
              // Check if playhead intersects
              if (currentSample > r1.startSample && currentSample < (r1.startSample + r1.durationSamples)) {
                const splitOffset = currentSample - r1.startSample;
                
                // Clone region for r2
                const r2: TimelineRegion = JSON.parse(JSON.stringify(r1));
                r2.id = `region_${Date.now()}`;
                
                // Update r1 (First half)
                r1.durationSamples = splitOffset;
                r1.clips.forEach(c => c.durationSamples = splitOffset);

                // Update r2 (Second half)
                r2.startSample = currentSample;
                r2.durationSamples = r2.durationSamples - splitOffset;
                r2.clips.forEach(c => {
                  c.offsetSamples += splitOffset;
                  c.durationSamples = r2.durationSamples;
                  // reset fades appropriately if needed, skipping for v0 simplicity
                });

                lane.regions.push(r2);
                await DesktopProjectService.updateProjectState(newState);
                return;
              }
            }
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedRegionId, project, playheadTime, sampleRate]);

  if (!project) return null;

  const handlePlay = () => timelinePlaybackService.play();
  const handleStop = () => timelinePlaybackService.stop();

  let regionCount = 0;
  project.tracks.forEach(t => t.lanes.forEach(l => regionCount += l.regions.length));

  // Determine if a region has integrity errors
  const getRegionErrors = (regionId: string) => {
    if (!integrityReport) return [];
    return integrityReport.errors.filter(e => e.regionId === regionId);
  };

  const handleAnalyzeRegion = async (region: TimelineRegion) => {
    setAnalyzingRegionId(region.id);
    await regionAnalysisService.analyzeRegion(project, region);
    setAnalyzingRegionId(null);
  };

  const handleAnalyzeArrangement = async () => {
    setIsAnalyzingArrangement(true);
    await agentOrchestrator.runAnalysisCycle({ project });
    setIsAnalyzingArrangement(false);
  };

  // --- Drag Handlers ---
  const handleRegionPointerDown = (e: React.PointerEvent, region: TimelineRegion) => {
    e.stopPropagation();
    setSelectedRegionId(region.id);
    setDraggingRegionId(region.id);
    setDragStartX(e.clientX);
    setDragStartSample(region.startSample);
    
    // Capture pointer to document so we can track moves outside the region
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handleRegionPointerMove = (e: React.PointerEvent, region: TimelineRegion) => {
    if (draggingRegionId !== region.id) return;
    const deltaX = e.clientX - dragStartX;
    const deltaSec = deltaX / PIXELS_PER_SECOND;
    const deltaSample = Math.floor(deltaSec * sampleRate);
    
    // Temp update for visual only, don't persist yet
    const newState = { ...project };
    for (const track of newState.tracks) {
      for (const lane of track.lanes) {
        const r = lane.regions.find(r => r.id === region.id);
        if (r) {
          r.startSample = Math.max(0, dragStartSample + deltaSample);
        }
      }
    }
    setProject(newState); // Optimistic UI update
  };

  const handleRegionPointerUp = async (e: React.PointerEvent) => {
    if (!draggingRegionId) return;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    setDraggingRegionId(null);
    // Persist optimistic state
    await DesktopProjectService.updateProjectState(project);
  };

  // --- Fade Handlers ---
  const handleFadePointerDown = (e: React.PointerEvent, regionId: string, clipIndex: number, type: 'in' | 'out') => {
    e.stopPropagation();
    setSelectedRegionId(regionId);
    
    const target = e.target as HTMLElement;
    target.setPointerCapture(e.pointerId);

    const startX = e.clientX;
    const originalProject = JSON.parse(JSON.stringify(project));

    target.onpointermove = (moveEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const deltaSec = deltaX / PIXELS_PER_SECOND;
      let deltaSamples = Math.floor(deltaSec * sampleRate);
      
      const newState = { ...project };
      for (const track of newState.tracks) {
        for (const lane of track.lanes) {
          const r = lane.regions.find(r => r.id === regionId);
          if (r && r.clips[clipIndex]) {
            const clip = r.clips[clipIndex];
            
            // Reconstruct from original base to avoid accumulating deltas incorrectly
            const origClip = originalProject.tracks
              .find((t: any) => t.id === track.id)
              .lanes.find((l: any) => l.id === lane.id)
              .regions.find((reg: any) => reg.id === regionId)
              .clips[clipIndex];

            if (type === 'in') {
              clip.fadeInSamples = Math.max(0, Math.min(clip.durationSamples, (origClip.fadeInSamples || 0) + deltaSamples));
            } else {
              clip.fadeOutSamples = Math.max(0, Math.min(clip.durationSamples, (origClip.fadeOutSamples || 0) - deltaSamples));
            }
          }
        }
      }
      setProject(newState);
    };

    target.onpointerup = async (upEvent) => {
      target.onpointermove = null;
      target.onpointerup = null;
      target.releasePointerCapture(upEvent.pointerId);
      await DesktopProjectService.updateProjectState(project);
    };
  };

  return (
    <div className="w-full bg-slate-900 border border-slate-800 rounded-lg overflow-hidden flex flex-col mt-4 select-none">
      
      {/* Transport Bar */}
      <div className="flex items-center gap-4 bg-slate-950 p-2 border-b border-slate-800">
        <button 
          onClick={isPlaying ? handleStop : handlePlay}
          className={cn(
            "px-4 py-1 text-xs font-bold rounded flex items-center justify-center min-w-[80px]",
            isPlaying ? "bg-red-900/50 text-red-400 border border-red-700/50" : "bg-emerald-900/50 text-emerald-400 border border-emerald-700/50"
          )}
        >
          {isPlaying ? 'STOP' : 'PLAY'}
        </button>
        <button 
          onClick={handleAnalyzeArrangement}
          disabled={isAnalyzingArrangement}
          className="px-3 py-1 bg-amber-900/50 hover:bg-amber-800/50 text-amber-300 text-xs rounded border border-amber-700/50 disabled:opacity-50"
        >
          {isAnalyzingArrangement ? 'Thinking...' : 'Producer Brain: Analyze Arrangement'}
        </button>
        <div className="flex-1 text-xs font-mono text-slate-400 flex items-center justify-between ml-4">
          <span>{playheadTime.toFixed(2)}s</span>
          <span className="text-slate-500">{regionCount} Regions | Select region, press 'S' to Split, 'Del' to Remove</span>
        </div>
        {selectedRegionId && (
          <div className="flex items-center gap-2 border-l border-slate-800 pl-4">
            {(() => {
              let selectedReg: TimelineRegion | undefined;
              project.tracks.forEach(t => t.lanes.forEach(l => {
                const r = l.regions.find(r => r.id === selectedRegionId);
                if (r) selectedReg = r;
              }));
              if (!selectedReg) return null;
              
              const isAnalyzing = analyzingRegionId === selectedRegionId;
              
              return (
                <>
                  <button 
                    onClick={() => handleAnalyzeRegion(selectedReg!)}
                    disabled={isAnalyzing}
                    className="px-3 py-1 bg-purple-900/50 hover:bg-purple-800/50 text-purple-300 text-xs rounded border border-purple-700/50 disabled:opacity-50"
                  >
                    {isAnalyzing ? 'Analyzing...' : 'Analyze Region'}
                  </button>
                  {selectedReg.analysisStatus && (
                    <span className={cn(
                      "text-[10px] px-2 py-0.5 rounded border uppercase",
                      selectedReg.analysisStatus === 'clean' ? "bg-emerald-900/30 border-emerald-700/50 text-emerald-400" :
                      selectedReg.analysisStatus === 'warning' ? "bg-yellow-900/30 border-yellow-700/50 text-yellow-400" :
                      "bg-slate-800 border-slate-700 text-slate-400"
                    )}>
                      {selectedReg.analysisStatus}
                    </span>
                  )}
                </>
              );
            })()}
          </div>
        )}
      </div>

      {/* Timeline View */}
      <div 
        ref={containerRef}
        className="relative min-h-[150px] p-2 overflow-x-auto bg-slate-900"
        onPointerDown={() => setSelectedRegionId(null)} // Deselect clicking empty space
      >
        
        {/* Playhead Line */}
        <div 
          className="absolute top-0 bottom-0 w-0.5 bg-yellow-400 z-50 pointer-events-none"
          style={{ 
            left: `${(playheadTime * PIXELS_PER_SECOND) + 8}px`,
            boxShadow: '0 0 8px rgba(250,204,21,0.5)' 
          }}
        />

        {project.tracks.filter(t => t.type === 'audio').map((track: SessionTrack) => (
          <div key={track.id} className="flex mb-1 h-20 bg-slate-950/50 border border-slate-800 rounded group relative">
            
            {/* Track Header */}
            <div className="w-32 flex-shrink-0 bg-slate-900 p-2 border-r border-slate-800 flex flex-col justify-center z-40 relative">
              <span className="text-xs font-bold text-slate-300 truncate">{track.name}</span>
              <span className="text-[10px] text-slate-500 mt-1 uppercase tracking-wider">{track.type}</span>
            </div>
            
            {/* Lane Area */}
            <div className="flex-1 relative overflow-hidden bg-[url('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAGXRFWHRTb2Z0d2FyZQBBZG9iZSBJbWFnZVJlYWR5ccllPAAAABZJREFUeNpi2rV7928GBgYQwgcsAAgwAAxEAwH1lq1dAAAAAElFTkSuQmCC')] bg-repeat">
              {track.lanes.length > 0 && track.lanes[0].regions.map(region => {
                const startSec = region.startSample / sampleRate;
                const durSec = region.durationSamples / sampleRate;
                const isSelected = selectedRegionId === region.id;
                
                const errors = getRegionErrors(region.id);
                const hasErrors = errors.length > 0;
                
                return (
                  <motion.div 
                    initial={false}
                    animate={{ 
                      left: startSec * PIXELS_PER_SECOND, 
                      width: Math.max(10, durSec * PIXELS_PER_SECOND),
                      boxShadow: isSelected ? '0 0 0 2px #818cf8' : (hasErrors ? '0 0 0 2px #ef4444' : 'none')
                    }}
                    transition={{ type: 'tween', duration: 0 }}
                    key={region.id}
                    onPointerDown={(e) => handleRegionPointerDown(e, region)}
                    onPointerMove={(e) => handleRegionPointerMove(e, region)}
                    onPointerUp={handleRegionPointerUp}
                    className={cn(
                      "absolute top-1 bottom-1 rounded-sm flex items-start px-2 overflow-hidden cursor-pointer",
                      hasErrors ? "bg-red-900/40 border border-red-500/80" : (isSelected ? "bg-indigo-500/50 border border-indigo-400" : "bg-indigo-600/30 border border-indigo-500/50 hover:bg-indigo-500/40")
                    )}
                  >
                    <div className="truncate text-[10px] text-indigo-100 font-bold mt-1 z-10 pointer-events-none flex items-center gap-1">
                      {hasErrors && <span className="text-red-400">⚠️</span>}
                      {region.name}
                    </div>

                    {/* Fades overlay (visual only v0) */}
                    {region.clips.length > 0 && (
                      <>
                        {/* Fade In Handle */}
                        <div 
                          onPointerDown={(e) => handleFadePointerDown(e, region.id, 0, 'in')}
                          className="absolute top-0 left-0 w-3 h-3 bg-white/50 rounded-br-full cursor-ew-resize z-20 hover:bg-white"
                        />
                        {/* Fade Out Handle */}
                        <div 
                          onPointerDown={(e) => handleFadePointerDown(e, region.id, 0, 'out')}
                          className="absolute top-0 right-0 w-3 h-3 bg-white/50 rounded-bl-full cursor-ew-resize z-20 hover:bg-white"
                        />

                        {/* Visual Fade Ramps */}
                        {region.clips[0].fadeInSamples && region.clips[0].fadeInSamples > 0 && (
                          <div className="absolute top-0 bottom-0 left-0 bg-slate-900/50 pointer-events-none border-r border-dashed border-white/30" style={{ width: (region.clips[0].fadeInSamples / sampleRate) * PIXELS_PER_SECOND }} />
                        )}
                        {region.clips[0].fadeOutSamples && region.clips[0].fadeOutSamples > 0 && (
                          <div className="absolute top-0 bottom-0 right-0 bg-slate-900/50 pointer-events-none border-l border-dashed border-white/30" style={{ width: (region.clips[0].fadeOutSamples / sampleRate) * PIXELS_PER_SECOND }} />
                        )}
                      </>
                    )}
                  </motion.div>
                );
              })}
            </div>
          </div>
        ))}
        
        {project.tracks.filter(t => t.type === 'audio').length === 0 && (
          <div className="h-full flex items-center justify-center text-xs text-slate-600 italic mt-8">
            No audio tracks in project.
          </div>
        )}
      </div>
    </div>
  );
};
