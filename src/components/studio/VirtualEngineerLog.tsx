import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

export interface VirtualEngineerLogProps {
  currentLufs?: number | null;
  currentTruePeak?: number | null;
  currentTrackTitle?: string | null;
  currentPhase?: string | null;
  hasReference?: boolean;
  albumTrackCount?: number | null;
  eliteProfile?: string | null;
}

interface LogSection {
  id: string;
  lines: string[];
}

export const VirtualEngineerLog: React.FC<VirtualEngineerLogProps> = ({
  currentLufs,
  currentTruePeak,
  currentTrackTitle,
  currentPhase,
  hasReference,
  eliteProfile
}) => {
  const [sections, setSections] = useState<LogSection[]>([
    {
      id: 'init',
      lines: [
        'Recording chain healthy.',
        'Awaiting session data.'
      ]
    }
  ]);
  
  const bottomRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to bottom
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [sections]);

  // Simulate engineering notes based on prop changes
  useEffect(() => {
    if (!currentTrackTitle && !currentPhase) return;
    
    const newLines: string[] = [];
    
    if (currentPhase === 'uploading') {
      newLines.push('Intake conditioning started.');
      newLines.push('Checking gain staging.');
    } else if (currentPhase === 'analyzing') {
      newLines.push('Spectral analysis running.');
      newLines.push('Identifying problematic resonances.');
    } else if (currentPhase === 'processing') {
      newLines.push('Applying dynamic EQ adjustments.');
      if (eliteProfile) {
        newLines.push(`Loading ${eliteProfile} signal chain.`);
        if (eliteProfile.toLowerCase().includes('dre')) {
          newLines.push('Anchoring sub-bass to mono.');
          newLines.push('Applying parallel transient expansion.');
        } else if (eliteProfile.toLowerCase().includes('40')) {
          newLines.push('Applying 4kHz instrumental low-pass.');
          newLines.push('Exciting sub-harmonics.');
        } else if (eliteProfile.toLowerCase().includes('manny')) {
          newLines.push('Driving tube saturation to side channel.');
        }
      }
      if (hasReference) {
        newLines.push('Aligning tonal balance to reference track.');
      }
    } else if (currentPhase === 'ready' || currentLufs != null) {
      if (currentLufs != null) {
        newLines.push(`Integrated LUFS: ${currentLufs.toFixed(1)}`);
      }
      if (currentTruePeak != null) {
        newLines.push(`True Peak: ${currentTruePeak.toFixed(1)} dBTP`);
        if (currentTruePeak > -1) {
          newLines.push('WARNING: True Peak exceeds -1 dBTP ceiling.');
        } else {
          newLines.push('True Peak protected.');
        }
      }
      newLines.push('Ready for review.');
    }

    if (newLines.length > 0) {
      setSections(prev => {
        // Prevent duplicate sections if props haven't really changed
        const lastSection = prev[prev.length - 1];
        if (lastSection && lastSection.lines.join('|') === newLines.join('|')) {
          return prev;
        }
        return [...prev, { id: Date.now().toString(), lines: newLines }];
      });
    }
  }, [currentPhase, currentLufs, currentTruePeak, hasReference, eliteProfile, currentTrackTitle]);

  return (
    <div className="flex flex-col h-full bg-[#F5F4F1] border-l-4 border-[#2C1D11] shadow-[-10px_0_30px_rgba(0,0,0,0.5)]">
      {/* Matte Ceramic / Receipt Paper Header */}
      <div className="px-6 pt-8 pb-4 border-b border-[#D1D1D5]/50 flex items-center justify-between">
        <div>
          <p className="text-[10px] font-black uppercase tracking-[0.4em] text-[#8C8C8E]">ESL Console</p>
          <h2 className="text-xl font-serif text-[#1C1C1E] tracking-tight">Session Log</h2>
        </div>
        <div className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
      </div>

      {/* Log Output */}
      <div className="flex-1 overflow-y-auto p-6 font-mono text-[11px] leading-relaxed text-[#2C2C2E] bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0IiBoZWlnaHQ9IjQiPjxyZWN0IHdpZHRoPSI0IiBoZWlnaHQ9IjQiIGZpbGw9IiNmZmYiLz48cmVjdCB3aWR0aD0iMSIgaGVpZ2h0PSIxIiBmaWxsPSIjMDAwIi8+PC9zdmc+')] bg-blend-multiply">
        
        <div className="mb-4 text-[#8C8C8E] opacity-70">
          ────────────────────────
        </div>

        <AnimatePresence initial={false}>
          {sections.map((section, index) => (
            <motion.div
              key={section.id}
              initial={{ opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              className="mb-4"
            >
              {section.lines.map((line, i) => (
                <div key={i} className="mb-1">{line}</div>
              ))}
              
              {/* Divider between sections, except the last one */}
              {index < sections.length - 1 && (
                <div className="mt-4 text-[#8C8C8E] opacity-70">
                  ──────────────
                </div>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
        
        <div ref={bottomRef} className="h-4" />
      </div>

    </div>
  );
};
