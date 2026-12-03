import React from 'react';
import { cn } from '../../utils/consoleStyles';

interface ReadyButtonProps {
  onClick: () => void;
  disabled?: boolean;
  isProcessing?: boolean;
  label?: string;
  className?: string;
  title?: string;
}

export const ReadyButton: React.FC<ReadyButtonProps> = ({ 
  onClick, 
  disabled, 
  isProcessing,
  label = "READY",
  className,
  title
}) => {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        "relative group flex items-center justify-center w-full py-6 rounded-xl overflow-hidden transition-all duration-300",
        "border-2",
        disabled 
          ? "bg-[#111] border-[#222] cursor-not-allowed"
          : "bg-[#1A120A] border-[#3A2208] hover:border-amber-700/60 cursor-pointer active:translate-y-[2px]",
        className
      )}
    >
      {/* The massive arcade button housing */}
      <div className={cn(
        "absolute inset-2 rounded-lg border-b-4 transition-all duration-300 flex items-center justify-center overflow-hidden",
        disabled 
          ? "bg-[#1A1A1A] border-[#111]"
          : isProcessing
            ? "bg-amber-600 border-amber-800 shadow-[0_0_40px_rgba(245,158,11,0.6),inset_0_5px_15px_rgba(255,255,255,0.3)] animate-pulse"
            : "bg-gradient-to-b from-amber-500 to-amber-600 border-amber-800 shadow-[0_0_30px_rgba(245,158,11,0.4),inset_0_5px_15px_rgba(255,255,255,0.4)] group-hover:bg-gradient-to-b group-hover:from-amber-400 group-hover:to-amber-500 group-hover:shadow-[0_0_50px_rgba(245,158,11,0.7),inset_0_5px_20px_rgba(255,255,255,0.6)] group-active:border-b-0 group-active:translate-y-[4px]"
      )}>
        {/* Button reflection / glossy surface */}
        <div className="absolute top-0 left-0 right-0 h-1/2 bg-gradient-to-b from-white/30 to-transparent pointer-events-none" />
        
        {/* The Text */}
        <span className={cn(
          "text-2xl font-black uppercase tracking-[0.4em] transition-all",
          disabled 
            ? "text-[#444]"
            : "text-amber-100 drop-shadow-[0_0_12px_rgba(255,255,255,0.9)]"
        )}>
          {isProcessing ? 'WORKING' : label}
        </span>
      </div>
    </button>
  );
};
