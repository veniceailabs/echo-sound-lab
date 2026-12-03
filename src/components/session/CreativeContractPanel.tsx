import React, { useState, useEffect } from 'react';
import { cn } from '../../utils/secondLightStyles';
import { ESLProject, CreativeContract } from '../../types';
import { globalEventBus } from '../../services/EventBus';
import { DesktopProjectService } from '../../services/desktopProjectService';

export const CreativeContractPanel: React.FC = () => {
  const [project, setProject] = useState<ESLProject | null>(null);
  const [contract, setContract] = useState<CreativeContract>({
    genre: '',
    emotion: '',
    references: [],
    priority: '',
    nonNegotiables: [],
    optimizationGoal: ''
  });

  const [isEditing, setIsEditing] = useState(false);

  useEffect(() => {
    const initialState = DesktopProjectService.getProjectState();
    if (initialState) {
      setProject(initialState);
      if (initialState.metadata.contract) {
        setContract(initialState.metadata.contract);
      }
    }

    const onStateChanged = (newState: ESLProject) => {
      setProject({ ...newState });
      if (newState.metadata.contract) {
        setContract(newState.metadata.contract);
      }
    };

    globalEventBus.on('project:stateChanged', onStateChanged);
    return () => globalEventBus.off('project:stateChanged', onStateChanged);
  }, []);

  if (!project) return null;

  const handleSave = async () => {
    const newState = { ...project };
    newState.metadata.contract = contract;
    await DesktopProjectService.updateProjectState(newState);
    setIsEditing(false);
  };

  const handleArrayChange = (field: 'references' | 'nonNegotiables', val: string) => {
    setContract(prev => ({
      ...prev,
      [field]: val.split(',').map(s => s.trim()).filter(Boolean)
    }));
  };

  return (
    <div className="flex flex-col h-full bg-slate-950 border-r border-slate-800 text-slate-300 p-4 font-mono text-xs w-72 shrink-0 overflow-y-auto">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h2 className="text-slate-100 font-bold tracking-widest uppercase">Creative Contract</h2>
          <div className="text-[10px] text-slate-500 mt-1">Intent Engine Sandbox</div>
        </div>
        <button
          onClick={() => isEditing ? handleSave() : setIsEditing(true)}
          className="px-3 py-1 bg-indigo-900/40 hover:bg-indigo-800/60 border border-indigo-700/50 rounded text-indigo-300 font-bold"
        >
          {isEditing ? 'SAVE' : 'EDIT'}
        </button>
      </div>

      <div className="space-y-5">
        <div>
          <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">Genre</label>
          {isEditing ? (
            <input
              type="text"
              value={contract.genre}
              onChange={e => setContract({ ...contract, genre: e.target.value })}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200"
              placeholder="e.g. Dark Hip-Hop"
            />
          ) : (
            <div className="text-slate-200">{contract.genre || 'Not set'}</div>
          )}
        </div>

        <div>
          <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">Emotion</label>
          {isEditing ? (
            <input
              type="text"
              value={contract.emotion}
              onChange={e => setContract({ ...contract, emotion: e.target.value })}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200"
              placeholder="e.g. Isolation"
            />
          ) : (
            <div className="text-slate-200">{contract.emotion || 'Not set'}</div>
          )}
        </div>

        <div>
          <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">References (comma separated)</label>
          {isEditing ? (
            <input
              type="text"
              value={contract.references.join(', ')}
              onChange={e => handleArrayChange('references', e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200"
              placeholder="e.g. Head High, Blonde"
            />
          ) : (
            <div className="flex flex-wrap gap-1">
              {contract.references.length > 0 ? contract.references.map((r, i) => (
                <span key={i} className="px-2 py-0.5 bg-slate-800 rounded text-slate-300 text-[10px]">{r}</span>
              )) : 'None'}
            </div>
          )}
        </div>

        <div>
          <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">Priority</label>
          {isEditing ? (
            <input
              type="text"
              value={contract.priority}
              onChange={e => setContract({ ...contract, priority: e.target.value })}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200"
              placeholder="e.g. Vocals first"
            />
          ) : (
            <div className="text-slate-200">{contract.priority || 'Not set'}</div>
          )}
        </div>

        <div>
          <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">Non-Negotiables (comma separated)</label>
          {isEditing ? (
            <textarea
              value={contract.nonNegotiables.join(', ')}
              onChange={e => handleArrayChange('nonNegotiables', e.target.value)}
              className="w-full h-20 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200 resize-none"
              placeholder="e.g. Keep breaths, Keep tape saturation"
            />
          ) : (
            <ul className="list-disc pl-4 space-y-1 text-slate-300">
              {contract.nonNegotiables.length > 0 ? contract.nonNegotiables.map((nn, i) => (
                <li key={i}>{nn}</li>
              )) : 'None'}
            </ul>
          )}
        </div>

        <div>
          <label className="block text-[10px] uppercase tracking-wider text-slate-500 mb-1">Optimization Goal</label>
          {isEditing ? (
            <input
              type="text"
              value={contract.optimizationGoal}
              onChange={e => setContract({ ...contract, optimizationGoal: e.target.value })}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-200"
              placeholder="e.g. Streaming"
            />
          ) : (
            <div className="text-slate-200">{contract.optimizationGoal || 'Not set'}</div>
          )}
        </div>
      </div>
      
      {!isEditing && (
        <div className="mt-8 pt-4 border-t border-slate-800 text-[10px] text-slate-600 italic">
          The Engineering Council and Producer Brain will prioritize these constraints during all autonomous analyses and actions.
        </div>
      )}
    </div>
  );
};
