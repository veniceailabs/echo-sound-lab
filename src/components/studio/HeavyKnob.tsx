import React, { useState, useRef, useEffect } from 'react';
import { motion, useAnimation } from 'framer-motion';
import { cn, consoleKnob } from '../../utils/consoleStyles';

interface HeavyKnobProps {
  value: number;
  onChange: (val: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
  className?: string;
  size?: 'sm' | 'md' | 'lg';
}

export const HeavyKnob: React.FC<HeavyKnobProps> = ({ 
  value, 
  onChange, 
  min = 0, 
  max = 100, 
  step = 1, 
  label, 
  className, 
  size = 'md' 
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const knobRef = useRef<HTMLDivElement>(null);
  const controls = useAnimation();
  
  // Calculate rotation based on value
  // Normalize value to 0-1 range
  const normalizedValue = (value - min) / (max - min);
  // Map to -135deg to 135deg
  const rotation = normalizedValue * 270 - 135;

  const sizeClass = {
    sm: 'w-10 h-10',
    md: 'w-16 h-16',
    lg: 'w-24 h-24'
  }[size];

  useEffect(() => {
    if (!isDragging) {
      controls.start({ rotate: rotation, transition: { type: 'spring', stiffness: 200, damping: 15 } });
    }
  }, [value, isDragging, rotation, controls]);

  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    setIsDragging(true);
    const startY = e.clientY;
    const startValue = value;

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const deltaY = startY - moveEvent.clientY;
      
      // Calculate how much to change based on deltaY
      // A full drag of say 200px represents the full range
      const range = max - min;
      const sensitivity = range / 200; // Adjust this divisor for drag sensitivity
      
      let newValue = startValue + (deltaY * sensitivity);
      newValue = Math.max(min, Math.min(max, newValue));
      
      // Apply step
      if (step > 0) {
        newValue = Math.round(newValue / step) * step;
      }
      
      onChange(newValue);
      
      const newNormalized = (newValue - min) / range;
      controls.set({ rotate: newNormalized * 270 - 135 });
    };

    const handlePointerUp = () => {
      setIsDragging(false);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  // Generate tick marks for the encoder ring
  const ticks = Array.from({ length: 27 }).map((_, i) => {
    // 27 ticks total, spanning 270 degrees (-135 to +135)
    // 270 / 26 = ~10.38 degrees per tick
    const angle = -135 + (i * (270 / 26));
    return (
      <div 
        key={i}
        className="absolute w-[1.5px] h-1.5 bg-[#444] rounded-full shadow-[0_1px_0_rgba(255,255,255,0.05)] origin-bottom"
        style={{
          bottom: '50%',
          left: 'calc(50% - 0.75px)',
          height: '50%',
          transform: `rotate(${angle}deg)`,
          paddingBottom: 'calc(50% + 4px)', // pushes the tick mark out
          backgroundClip: 'content-box'
        }}
      />
    );
  });

  return (
    <div className={cn("flex flex-col items-center gap-3", className)}>
      <div 
        className={cn("relative rounded-full shadow-[0_15px_30px_rgba(0,0,0,1)] cursor-ns-resize", sizeClass)}
        onPointerDown={handlePointerDown}
      >
        {/* Base ring/dial markings */}
        <div className="absolute inset-[-8px] rounded-full border border-[#1E2024] bg-[#0C0D0E] shadow-[inset_0_2px_10px_rgba(0,0,0,1)]">
          {ticks}
        </div>
        
        {/* The actual encoder knob */}
        <motion.div 
          ref={knobRef}
          animate={controls}
          className={cn("absolute inset-0 flex items-center justify-center border border-[#111214] shadow-[0_5px_15px_rgba(0,0,0,0.9)]", consoleKnob)}
        >
          {/* Subtle radial concentric rings for machined texture */}
          <div className="absolute inset-1 rounded-full border border-white/5" />
          <div className="absolute inset-2 rounded-full border border-white/[0.03]" />
          <div className="absolute inset-3 rounded-full border border-white/[0.02]" />
          
          {/* Indicator divot (tiny orange indicator) */}
          <div className="absolute top-2 w-1 h-3 bg-[#f97316] rounded-sm shadow-[0_0_10px_rgba(249,115,22,0.8),inset_0_1px_1px_rgba(255,255,255,0.4)]" />
        </motion.div>
      </div>
      {label && (
        <span className="text-[9px] uppercase font-bold tracking-[0.2em] text-[#646A75]">
          {label}
        </span>
      )}
    </div>
  );
};
