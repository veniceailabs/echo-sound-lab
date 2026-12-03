import React from 'react';
import { motion } from 'framer-motion';

interface FirstRecordCertificateProps {
  artistName: string;
  songTitle: string;
  onDownload: () => void;
  onPrint: () => void;
  onShare: () => void;
  onContinue: () => void;
}

export const FirstRecordCertificate: React.FC<FirstRecordCertificateProps> = ({
  artistName,
  songTitle,
  onDownload,
  onPrint,
  onShare,
  onContinue,
}) => {
  const dateStr = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  return (
    <div className="w-full max-w-2xl mx-auto flex flex-col items-center">
      {/* 
        The Certificate Card
        Matte ceramic look: very soft, warm off-white/light-grey, soft shadows
        Walnut accent: dark rich wood tones
        Brushed aluminum border: subtle metallic edge 
      */}
      <motion.div
        initial={{ opacity: 0, scale: 0.9, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 200, damping: 25 }}
        className="w-full relative overflow-hidden rounded-sm bg-[#F5F4F1] border-[4px] border-[#D1D1D5] shadow-[0_20px_60px_rgba(0,0,0,0.5)]"
        style={{ boxShadow: '0 20px 60px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.8) inset' }}
      >
        {/* Walnut accent strip on the left side */}
        <div className="absolute top-0 bottom-0 left-0 w-3 sm:w-4 bg-[#2C1D11] border-r border-[#1a110a] shadow-[2px_0_4px_rgba(0,0,0,0.2)]" />

        <div className="pl-8 sm:pl-12 pr-6 sm:pr-8 py-10 sm:py-14 relative z-10">
          
          <div className="flex justify-between items-start mb-12">
            <div>
              <p className="text-[10px] font-black uppercase tracking-[0.4em] text-[#8C8C8E] mb-2">Echo Sound Lab</p>
              <h2 className="text-3xl sm:text-4xl font-serif text-[#1C1C1E] tracking-tight">First Record</h2>
            </div>
            
            {/* Amber badge/seal */}
            <div className="w-16 h-16 rounded-full bg-gradient-to-br from-amber-400 to-amber-600 shadow-[0_4px_12px_rgba(245,158,11,0.4),_inset_0_2px_4px_rgba(255,255,255,0.4)] flex items-center justify-center border-2 border-[#F5F4F1]">
              <div className="w-12 h-12 rounded-full border border-amber-200/50 flex flex-col items-center justify-center">
                <span className="text-[8px] font-bold text-amber-950 uppercase tracking-widest">ESL</span>
                <span className="text-[6px] text-amber-900 uppercase tracking-widest mt-0.5">Cert</span>
              </div>
            </div>
          </div>

          <div className="space-y-6 sm:space-y-8">
            <div className="border-b border-[#D1D1D5] pb-2">
              <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-[#A1A1A5] mb-1">Artist</p>
              <p className="text-xl sm:text-2xl font-medium text-[#1C1C1E]">{artistName || 'Creator'}</p>
            </div>

            <div className="border-b border-[#D1D1D5] pb-2">
              <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-[#A1A1A5] mb-1">Song</p>
              <p className="text-xl sm:text-2xl font-medium text-[#1C1C1E]">{songTitle || 'Untitled Session'}</p>
            </div>

            <div className="flex flex-wrap gap-8">
              <div>
                <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-[#A1A1A5] mb-1">Date</p>
                <p className="text-sm font-medium text-[#48484A]">{dateStr}</p>
              </div>
              <div>
                <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-[#A1A1A5] mb-1">Mode</p>
                <p className="text-sm font-medium text-[#48484A]">Creator Mode</p>
              </div>
              <div>
                <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-[#A1A1A5] mb-1">Status</p>
                <p className="text-sm font-medium text-[#48484A]">Written • Recorded • Mixed • Mastered</p>
              </div>
            </div>
          </div>

          {/* Subtly textured background overlay for the ceramic feel */}
          <div className="absolute inset-0 opacity-[0.03] pointer-events-none bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0IiBoZWlnaHQ9IjQiPjxyZWN0IHdpZHRoPSI0IiBoZWlnaHQ9IjQiIGZpbGw9IiNmZmYiLz48cmVjdCB3aWR0aD0iMSIgaGVpZ2h0PSIxIiBmaWxsPSIjMDAwIi8+PC9zdmc+')] mix-blend-multiply" />
        </div>
      </motion.div>

      {/* Action Buttons */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.4 }}
        className="flex flex-wrap justify-center gap-3 mt-10 w-full"
      >
        <button
          onClick={onDownload}
          className="flex-1 min-w-[120px] py-3 px-4 rounded-xl border border-slate-700 bg-slate-800 text-slate-300 text-xs font-bold uppercase tracking-wider hover:bg-slate-700 transition-all flex items-center justify-center gap-2"
        >
          <span>↓</span> Download
        </button>
        <button
          onClick={onPrint}
          className="flex-1 min-w-[120px] py-3 px-4 rounded-xl border border-slate-700 bg-slate-800 text-slate-300 text-xs font-bold uppercase tracking-wider hover:bg-slate-700 transition-all flex items-center justify-center gap-2"
        >
          <span>🖨</span> Print
        </button>
        <button
          onClick={onShare}
          className="flex-1 min-w-[120px] py-3 px-4 rounded-xl border border-slate-700 bg-slate-800 text-slate-300 text-xs font-bold uppercase tracking-wider hover:bg-slate-700 transition-all flex items-center justify-center gap-2"
        >
          <span>↗</span> Share
        </button>
      </motion.div>

      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.6 }}
        className="mt-6"
      >
        <button
          onClick={onContinue}
          className="py-3 px-8 rounded-xl bg-gradient-to-b from-amber-500 to-amber-600 text-amber-950 text-sm font-black uppercase tracking-[0.2em] shadow-[0_0_24px_rgba(245,158,11,0.3)] hover:shadow-[0_0_32px_rgba(245,158,11,0.5)] transition-all"
        >
          Continue to Console
        </button>
      </motion.div>
    </div>
  );
};
