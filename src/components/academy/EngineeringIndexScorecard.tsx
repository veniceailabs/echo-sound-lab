import React from 'react';
import { EngineeringIndex } from '../../types';

export const EngineeringIndexScorecard: React.FC<{ index: EngineeringIndex }> = ({ index }) => {
  const metrics = [
    { label: 'Recording Quality', value: index.recordingQuality },
    { label: 'Vocal Intelligibility', value: index.vocalIntelligibility },
    { label: 'Translation', value: index.translation },
    { label: 'Stereo Integrity', value: index.stereoIntegrity },
    { label: 'Dynamics', value: index.dynamics },
    { label: 'Low-End Control', value: index.lowEndControl },
    { label: 'Master Readiness', value: index.masterReadiness },
  ];

  return (
    <div className="bg-[#1C1C1E] text-white p-6 rounded-lg border border-white/10 mt-6">
      <h4 className="text-sm font-bold uppercase tracking-widest text-slate-400 mb-6">ESL Engineering Index</h4>
      <div className="space-y-4">
        {metrics.map((m, i) => (
          <div key={i} className="flex items-center gap-4">
            <span className="w-40 text-xs font-bold uppercase tracking-widest text-slate-300">{m.label}</span>
            <div className="flex-1 h-3 bg-black rounded-full overflow-hidden border border-white/10">
              <div 
                className="h-full bg-amber-500 rounded-full"
                style={{ width: `${m.value}%` }}
              />
            </div>
            <span className="w-10 text-right font-mono text-sm font-bold text-amber-500">{m.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
};
