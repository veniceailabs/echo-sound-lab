import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { StereoVUMeter } from './VUMeter';

interface MachineBootSequenceProps {
  fileName: string;
  artistName?: string;
  onComplete: () => void;
}

export const MachineBootSequence: React.FC<MachineBootSequenceProps> = ({ 
  fileName, 
  artistName = 'Unknown', 
  onComplete 
}) => {
  const [step, setStep] = useState(0);

  useEffect(() => {
    // Sequence timing
    const sequence = [
      { delay: 400, action: () => setStep(1) }, // "Session initialized."
      { delay: 1000, action: () => setStep(2) }, // "INPUT DETECTED"
      { delay: 1400, action: () => setStep(3) }, // Artist / Song
      { delay: 1800, action: () => setStep(4) }, // Key / Tempo
      { delay: 2400, action: () => setStep(5) }, // "Preparing console..."
      { delay: 3500, action: () => onComplete() }, // Finish boot
    ];

    const timeouts = sequence.map((seq) => setTimeout(seq.action, seq.delay));
    return () => timeouts.forEach(clearTimeout);
  }, [onComplete]);

  return (
    <div className="flex flex-col items-center justify-center min-h-[500px] w-full max-w-3xl mx-auto px-4">
      {/* Matte Ceramic Chassis Base */}
      <motion.div
        initial={{ opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.8, ease: 'easeOut' }}
        className="w-full relative overflow-hidden rounded-md bg-[#F5F4F1] border-[4px] border-[#D1D1D5] shadow-[0_30px_80px_rgba(0,0,0,0.6)]"
        style={{ boxShadow: '0 30px 80px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.8) inset' }}
      >
        {/* Walnut accent strip on the left side */}
        <div className="absolute top-0 bottom-0 left-0 w-4 bg-[#2C1D11] border-r border-[#1a110a] shadow-[2px_0_4px_rgba(0,0,0,0.2)]" />
        
        {/* Subtly textured background overlay for the ceramic feel */}
        <div className="absolute inset-0 opacity-[0.03] pointer-events-none bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0IiBoZWlnaHQ9IjQiPjxyZWN0IHdpZHRoPSI0IiBoZWlnaHQ9IjQiIGZpbGw9IiNmZmYiLz48cmVjdCB3aWR0aD0iMSIgaGVpZ2h0PSIxIiBmaWxsPSIjMDAwIi8+PC9zdmc+')] mix-blend-multiply" />

        <div className="pl-12 pr-8 py-14 flex flex-col items-center z-10 relative">
          
          {/* Hardware VU Meters */}
          <div className="mb-12">
            <StereoVUMeter state={step >= 2 ? 'processing' : 'idle'} />
          </div>

          {/* Terminal Display Screen */}
          <div className="w-full max-w-lg bg-[#0A0B0D] rounded border-[3px] border-[#1C1C1E] p-6 shadow-[inset_0_0_20px_rgba(0,0,0,1)] relative overflow-hidden">
            {/* Scanline overlay */}
            <div className="absolute inset-0 pointer-events-none bg-[linear-gradient(rgba(18,16,16,0)_50%,rgba(0,0,0,0.25)_50%),linear-gradient(90deg,rgba(255,0,0,0.06),rgba(0,255,0,0.02),rgba(0,0,255,0.06))] bg-[length:100%_4px,3px_100%] z-10 opacity-40" />
            
            <div className="font-mono text-[13px] leading-relaxed text-amber-500/90 relative z-20 min-h-[140px] flex flex-col justify-end">
              <AnimatePresence>
                {step >= 1 && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="mb-3"
                  >
                    Session initialized.
                  </motion.div>
                )}
                
                {step >= 2 && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="mb-1 font-bold text-amber-400"
                  >
                    INPUT DETECTED
                  </motion.div>
                )}

                {step >= 3 && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="pl-4 border-l border-amber-500/30 mb-2"
                  >
                    <div>Artist: {artistName}</div>
                    <div className="truncate">Song: {fileName}</div>
                  </motion.div>
                )}

                {step >= 4 && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="pl-4 border-l border-amber-500/30 mb-4"
                  >
                    <div>Key: Analyzing...</div>
                    <div>Tempo: Analyzing...</div>
                  </motion.div>
                )}

                {step >= 5 && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="text-amber-300 animate-pulse font-bold"
                  >
                    Preparing production console...
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
