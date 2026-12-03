import React, { useState, useEffect } from 'react';
import { cn } from '../../utils/secondLightStyles';
import { ESLProject, AIApprovalProposal } from '../../types';
import { globalEventBus } from '../../services/EventBus';
import { DesktopProjectService } from '../../services/desktopProjectService';

export const AIApprovalQueue: React.FC = () => {
  const [project, setProject] = useState<ESLProject | null>(null);
  
  useEffect(() => {
    setProject(DesktopProjectService.getProjectState());

    const onStateChanged = (newState: ESLProject) => {
      setProject({ ...newState });
    };

    globalEventBus.on('project:stateChanged', onStateChanged);
    return () => globalEventBus.off('project:stateChanged', onStateChanged);
  }, []);

  if (!project) return null;

  const queue = project.approvalQueue || [];

  const handlePreview = (proposal: AIApprovalProposal) => {
    // In Phase 26/27, this will temporarily apply the state delta to playback
    console.log('Previewing proposal:', proposal.id);
  };

  const handleApprove = async (proposal: AIApprovalProposal) => {
    // In Phase 26/27, this will apply the state delta permanently and remove from queue
    console.log('Approving proposal:', proposal.id);
    const newState = { ...project };
    newState.approvalQueue = (newState.approvalQueue || []).filter(p => p.id !== proposal.id);
    // EventBus.emit takes a single payload; the third argument was silently
    // dropped, so listeners recorded memory events with projectId undefined.
    globalEventBus.emit('ai_proposal:approved', { proposal, projectId: project.metadata.id });
    await DesktopProjectService.updateProjectState(newState);
  };

  const handleReject = async (proposal: AIApprovalProposal) => {
    const newState = { ...project };
    newState.approvalQueue = (newState.approvalQueue || []).filter(p => p.id !== proposal.id);
    globalEventBus.emit('ai_proposal:rejected', { proposal, projectId: project.metadata.id });
    await DesktopProjectService.updateProjectState(newState);
  };

  return (
    <div className="flex flex-col h-full bg-slate-900 border-l border-slate-800 text-slate-300 p-4 font-sans w-80 shrink-0 overflow-y-auto">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h2 className="text-slate-100 font-bold tracking-tight">Approval Queue</h2>
          <div className="text-xs text-slate-500 mt-1">{queue.length} Pending Actions</div>
        </div>
      </div>

      {queue.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-sm text-slate-600 italic text-center p-4">
          No pending suggestions from the Producer Brain or Council.
        </div>
      ) : (
        <div className="space-y-4">
          {queue.map(proposal => (
            <div key={proposal.id} className="bg-slate-950 border border-slate-800 rounded p-3 shadow-lg">
              <div className="flex justify-between items-start mb-2">
                <span className={cn(
                  "text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded",
                  proposal.source === 'Engineering Council' 
                    ? "bg-blue-900/30 text-blue-400 border border-blue-700/50" 
                    : "bg-amber-900/30 text-amber-400 border border-amber-700/50"
                )}>
                  {proposal.source}
                </span>
                <span className="text-[10px] text-slate-500">
                  {new Date(proposal.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <p className="text-sm text-slate-200 mb-4">{proposal.description}</p>
              
              <div className="grid grid-cols-3 gap-2">
                <button 
                  onClick={() => handlePreview(proposal)}
                  className="col-span-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 rounded border border-slate-700 transition-colors"
                >
                  Preview
                </button>
                <button 
                  onClick={() => handleReject(proposal)}
                  className="col-span-1 py-1.5 bg-red-900/20 hover:bg-red-900/40 text-red-400 text-xs rounded border border-red-900/50 transition-colors"
                >
                  Reject
                </button>
                <button 
                  onClick={() => handleApprove(proposal)}
                  disabled={proposal.source !== 'Engineering Council'}
                  className={cn(
                    "col-span-2 py-1.5 text-xs rounded border font-bold transition-colors",
                    proposal.source !== 'Engineering Council' 
                      ? "bg-slate-800 text-slate-500 border-slate-700 cursor-not-allowed" 
                      : "bg-emerald-900/40 hover:bg-emerald-800/60 text-emerald-400 border-emerald-700/50"
                  )}
                >
                  {proposal.source !== 'Engineering Council' ? 'Queue for Future Edit' : 'Approve'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
