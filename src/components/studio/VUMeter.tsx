import React from 'react';
import { motion } from 'framer-motion';
import { cn, consoleGlass } from '../../utils/consoleStyles';
import { useVUMeter, VUMeterState } from '../../hooks/useVUMeter';

interface VUMeterProps {
  value: number; // dB value, typically -60 to +3
  label?: string;
  className?: string;
}

export const VUMeter: React.FC<VUMeterProps> = ({ value, label = 'VU', className }) => {
  // Map dB value to rotation angle (roughly -45deg to +45deg)
  const dbToRotation = (db: number) => {
    const minDb = -60;
    const maxDb = 3;
    const minAngle = -45;
    const maxAngle = 45;
    
    if (db <= minDb) return minAngle;
    if (db >= maxDb) return maxAngle;
    
    // Non-linear mapping for VU meter feel (logarithmic)
    const ratio = (db - minDb) / (maxDb - minDb);
    // Add a slight curve so -20dB sits closer to center
    const curve = Math.pow(ratio, 0.7); 
    return minAngle + (curve * (maxAngle - minAngle));
  };

  const rotation = dbToRotation(value);

  return (
    <div className={cn("flex flex-col items-center", className)}>
      <div className={cn("relative w-32 h-24 overflow-hidden p-[2px] flex flex-col items-center", consoleGlass)}>
        {/* Meter scale background - Amber/Warm Vintage feel */}
        <div className="relative w-full h-full bg-[#E5D7BA] rounded-[4px] shadow-[inset_0_2px_10px_rgba(0,0,0,0.6)] overflow-hidden">
          
          {/* Internal Amber Backlight */}
          <div className="absolute bottom-0 w-full h-2/3 bg-gradient-to-t from-amber-500/40 to-transparent blur-md rounded-full" />
          
          {/* Tick marks */}
          <div className="absolute top-2 w-full flex justify-center opacity-80">
            <svg width="100" height="40" viewBox="0 0 100 40">
              {/* Arc */}
              <path d="M 10 30 Q 50 0 90 30" fill="none" stroke="#222" strokeWidth="1.5" />
              {/* Labels */}
              <text x="10" y="38" fontSize="6" fontWeight="bold" fill="#222" textAnchor="middle">-20</text>
              <text x="35" y="24" fontSize="6" fontWeight="bold" fill="#222" textAnchor="middle">-10</text>
              <text x="50" y="18" fontSize="6" fontWeight="bold" fill="#222" textAnchor="middle">-3</text>
              <text x="65" y="24" fontSize="6" fontWeight="bold" fill="#cc0000" textAnchor="middle">0</text>
              <text x="90" y="38" fontSize="6" fontWeight="bold" fill="#cc0000" textAnchor="middle">+3</text>
            </svg>
          </div>

          {/* The Needle */}
          <motion.div 
            className="absolute bottom-[-10px] left-1/2 w-[3px] h-20 bg-[#111] origin-bottom shadow-[3px_0_4px_rgba(0,0,0,0.4)]"
            initial={{ rotate: -45 }}
            animate={{ rotate: rotation }}
            // Use spring physics to simulate needle mass and inertia (no twitching)
            transition={{ type: 'spring', stiffness: 200, damping: 20, mass: 0.8 }}
            style={{ x: '-50%' }} // Center the needle
          >
            {/* Needle tip (red) */}
            <div className="w-full h-6 bg-red-600 rounded-t-sm" />
          </motion.div>

          {/* Pivot cover (Brushed aluminum cap) */}
          <div className="absolute bottom-[-6px] left-1/2 w-6 h-6 bg-gradient-to-br from-[#444] to-[#111] rounded-full -translate-x-1/2 shadow-[0_2px_6px_rgba(0,0,0,0.6)] border-2 border-[#222]" />
        </div>
      </div>
      
      {/* Name plate */}
      <div className="mt-2 px-3 py-1 bg-[#141517] border border-[#1E2024] rounded-sm shadow-[inset_0_1px_1px_rgba(255,255,255,0.02)]">
        <span className="text-[9px] uppercase font-bold tracking-[0.2em] text-[#646A75]">{label}</span>
      </div>
    </div>
  );
};

interface StereoVUMeterProps {
  state: VUMeterState;
  className?: string;
}

export const StereoVUMeter: React.FC<StereoVUMeterProps> = ({ state, className }) => {
  const { left, right } = useVUMeter(state);

  return (
    <div className={cn("flex items-center gap-4 p-4 rounded-xl bg-[#0a0a0c] border border-[#1E2024] shadow-[inset_0_5px_15px_rgba(0,0,0,0.6)]", className)}>
      <VUMeter value={left} label="L" />
      <VUMeter value={right} label="R" />
    </div>
  );
};
