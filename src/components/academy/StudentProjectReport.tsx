import React from 'react';
import { motion } from 'framer-motion';
import { CouncilVerdict } from '../../types';
// TruthGateResult is declared by the service that produces it, not by the barrel.
import type { TruthGateResult } from '../../services/knowledge/sonicTruthGate';
import { EngineeringIndexScorecard } from './EngineeringIndexScorecard';
import { ENGINEERING_RULES_VERSION } from '../../services/knowledge/engineeringRules';

export interface StudentProjectData {
  studentName?: string;
  songTitle?: string;
  mood: string;
  genre: string;
  beatName: string;
  truthResult: TruthGateResult;
  councilVerdict: CouncilVerdict;
}

export const StudentProjectReport: React.FC<{ data: StudentProjectData }> = ({ data }) => {
  return (
    <div className="bg-[#FAF9F6] text-slate-900 p-10 max-w-3xl mx-auto rounded-lg shadow-2xl relative overflow-hidden font-sans border-8 border-slate-900">
      
      {/* Header */}
      <div className="border-b-4 border-slate-900 pb-6 mb-8 flex justify-between items-end">
        <div>
          <h1 className="text-4xl font-black uppercase tracking-tighter mb-2">Echo Sound Lab</h1>
          <h2 className="text-xl font-bold uppercase tracking-widest text-slate-500">Student Project Report</h2>
        </div>
        <div className="text-right">
          <p className="font-mono text-sm font-bold text-slate-500">ID: {Math.random().toString(36).substr(2, 8).toUpperCase()}</p>
          <p className="font-mono text-sm text-slate-400">{new Date().toLocaleDateString()}</p>
        </div>
      </div>

      {/* Project Metadata */}
      <div className="grid grid-cols-2 gap-8 mb-10">
        <div>
          <span className="block text-xs font-bold uppercase tracking-widest text-slate-500 mb-1">Song Concept</span>
          <p className="text-2xl font-bold">{data.songTitle || 'Untitled Record'}</p>
          <p className="text-lg text-slate-600 capitalize">{data.mood} {data.genre}</p>
        </div>
        <div>
          <span className="block text-xs font-bold uppercase tracking-widest text-slate-500 mb-1">Sonic Canvas</span>
          <p className="text-2xl font-bold">{data.beatName}</p>
          <p className="text-lg text-slate-600">Generated Instrumental</p>
        </div>
      </div>

      {/* Engineering Council Summary */}
      <div className="mb-10">
        <h3 className="text-lg font-black uppercase tracking-widest border-b-2 border-slate-900 pb-2 mb-4">Engineering Council Verdict</h3>
        
        <div className="bg-slate-100 p-6 rounded-md border-2 border-slate-200">
          <div className="mb-4">
            <span className="block text-xs font-bold uppercase tracking-widest text-slate-500 mb-1">Final Consensus</span>
            <p className="text-xl font-bold text-slate-900">{data.councilVerdict.primaryRecommendation}</p>
          </div>
          
          <div className="grid grid-cols-2 gap-4 pt-4 border-t-2 border-slate-200">
            <div>
              <span className="block text-xs font-bold uppercase tracking-widest text-slate-500 mb-1">Overall Confidence</span>
              <p className="font-mono text-2xl font-bold">{Math.round(data.councilVerdict.verdicts.reduce((s, v) => s + v.confidence, 0)/5)}%</p>
            </div>
            <div>
              <span className="block text-xs font-bold uppercase tracking-widest text-slate-500 mb-1">Translation Score</span>
              <p className="font-mono text-2xl font-bold">A-</p>
            </div>
          </div>
        </div>
      </div>

      {/* Virtual Engineer Decisions */}
      <div className="mb-12">
        <h3 className="text-lg font-black uppercase tracking-widest border-b-2 border-slate-900 pb-2 mb-4">Engineering Diagnostics</h3>
        {data.councilVerdict.engineeringIndex && (
          <EngineeringIndexScorecard index={data.councilVerdict.engineeringIndex} />
        )}
      </div>

      {/* Footer & QR */}
      <div className="flex justify-between items-center pt-8 border-t-4 border-slate-900">
        <div>
          <p className="font-bold text-lg">Scan to Download Masters</p>
          <p className="text-slate-500 text-sm mb-2">Includes WAV, MP3, and Stems.</p>
          <span className="px-2 py-1 bg-slate-200 text-slate-500 text-xs font-bold font-mono rounded border border-slate-300">
            RULES: {ENGINEERING_RULES_VERSION}
          </span>
        </div>
        <div className="w-24 h-24 bg-slate-200 flex items-center justify-center rounded-md border-2 border-slate-300">
          <span className="text-xs font-bold text-slate-400 uppercase tracking-widest">QR CODE</span>
        </div>
      </div>

    </div>
  );
};
