import React from 'react';
import { motion } from 'framer-motion';
import { cn, consoleAluminum } from '../../utils/consoleStyles';
import { useHardwareSounds } from '../../hooks/useHardwareSounds';

interface AircraftSwitchProps {
  leftLabel: string;
  rightLabel: string;
  isRight: boolean;
  onChange: (isRight: boolean) => void;
  className?: string;
}

export const AircraftSwitch: React.FC<AircraftSwitchProps> = ({ leftLabel, rightLabel, isRight, onChange, className }) => {
  const { playClunk } = useHardwareSounds();

  const handleToggle = () => {
    playClunk();
    onChange(!isRight);
  };

  return (
    <div className={cn("flex items-center gap-6", className)}>
      <span className={cn("text-xs font-black tracking-[0.2em]", !isRight ? "text-amber-500 shadow-amber-500/20 drop-shadow-[0_0_8px_rgba(245,158,11,0.5)]" : "text-[#5a5d64]")}>
        {leftLabel}
      </span>
      
      {/* The lever housing */}
      <div 
        className="relative w-24 h-12 bg-[#0C0D0E] rounded-md border border-[#1E2024] shadow-[inset_0_4px_10px_rgba(0,0,0,1)] flex items-center px-1 cursor-pointer"
        onClick={handleToggle}
      >
        {/* Track groove */}
        <div className="absolute left-4 right-4 h-3 bg-black rounded-sm shadow-[inset_0_2px_6px_rgba(0,0,0,1)]" />
        
        {/* The aluminum switch handle */}
        <motion.div 
          animate={{ x: isRight ? 48 : 0 }}
          transition={{ type: 'spring', stiffness: 500, damping: 20 }}
          className={cn("relative w-10 h-10 rounded-sm flex items-center justify-center z-10 border border-[#222]", consoleAluminum)}
        >
          {/* Subtle horizontal grip lines */}
          <div className="flex flex-col gap-1 w-6">
            <div className="h-0.5 w-full bg-black/40 rounded-full shadow-[0_1px_0_rgba(255,255,255,0.1)]" />
            <div className="h-0.5 w-full bg-black/40 rounded-full shadow-[0_1px_0_rgba(255,255,255,0.1)]" />
            <div className="h-0.5 w-full bg-black/40 rounded-full shadow-[0_1px_0_rgba(255,255,255,0.1)]" />
          </div>
        </motion.div>
      </div>

      <span className={cn("text-xs font-black tracking-[0.2em]", isRight ? "text-amber-500 shadow-amber-500/20 drop-shadow-[0_0_8px_rgba(245,158,11,0.5)]" : "text-[#5a5d64]")}>
        {rightLabel}
      </span>
    </div>
  );
};
