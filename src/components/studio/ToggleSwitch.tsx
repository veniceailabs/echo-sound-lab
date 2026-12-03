import React from 'react';
import { motion } from 'framer-motion';
import { cn } from '../../utils/consoleStyles';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  className?: string;
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({ checked, onChange, label, className }) => {
  return (
    <div className={cn("flex flex-col items-center gap-2", className)}>
      <div 
        className="relative w-8 h-12 bg-[#1a1c20] rounded-md border-2 border-[#111] shadow-[inset_0_4px_8px_rgba(0,0,0,0.8),0_1px_1px_rgba(255,255,255,0.05)] cursor-pointer overflow-hidden flex items-center justify-center"
        onClick={() => onChange(!checked)}
      >
        {/* The switch base hole */}
        <div className="absolute w-3 h-8 bg-black rounded-full shadow-[inset_0_2px_4px_rgba(0,0,0,1)]" />
        
        {/* The metal toggle lever */}
        <motion.div 
          initial={false}
          animate={{
            y: checked ? -8 : 8,
            rotateX: checked ? 25 : -25,
            boxShadow: checked 
              ? '0 6px 4px -2px rgba(0,0,0,0.8), inset 0 2px 5px rgba(255,255,255,0.8)' 
              : '0 -6px 4px -2px rgba(0,0,0,0.8), inset 0 -2px 5px rgba(255,255,255,0.8)'
          }}
          transition={{ type: 'spring', stiffness: 700, damping: 25 }}
          className="absolute w-3 h-5 bg-gradient-to-b from-[#e2e4e9] via-[#8b909a] to-[#5a5d64] rounded-sm z-10"
          style={{ transformOrigin: 'center center' }}
        />
      </div>
      {label && (
        <span className="text-[9px] uppercase font-bold tracking-[0.2em] text-[#6b7280]">
          {label}
        </span>
      )}
    </div>
  );
};
