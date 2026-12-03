import React from 'react';
import { motion } from 'framer-motion';
import { Brain, FileAudio, ArrowRight, Zap, Target } from 'lucide-react';
import { cn, consoleWalnut } from '../utils/consoleStyles';
import { StereoVUMeter } from '../components/studio/VUMeter';

interface UploadViewProps {
  onFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  t: (key: string) => string;
  addNextUploadToAlbum: boolean;
  onToggleAddNextUpload: () => void;
}

export const UploadView: React.FC<UploadViewProps> = ({
  onFileUpload,
  t,
  addNextUploadToAlbum,
  onToggleAddNextUpload,
}) => {
  const [isInserting, setIsInserting] = React.useState(false);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setIsInserting(true);
      // Let the meter spike visually before triggering the real upload
      setTimeout(() => {
        onFileUpload(e);
      }, 150);
    }
  };

  return (
    <motion.div 
      initial={{ opacity: 0, y: 30 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
      className="mt-10 sm:mt-20 w-full max-w-4xl"
    >
      <section className="mb-12 text-center">
        <motion.h1 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1, duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
          className="text-4xl sm:text-5xl md:text-7xl font-semibold tracking-[-0.04em] text-transparent bg-clip-text bg-gradient-to-br from-white to-slate-400 leading-[1.05] pb-2"
        >
          Make your song sound finished.
        </motion.h1>
        <motion.p 
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.3, duration: 0.8 }}
          className="mt-4 text-base md:text-lg text-slate-400 font-medium"
        >
          Add your song. We make it loud, clean and ready to release.
        </motion.p>
        <div className="mt-7 flex items-center justify-center gap-3 md:gap-4 text-[11px] md:text-xs uppercase tracking-[0.22em] text-slate-500">
          <span>Add your song</span>
          <span className="text-slate-700">•</span>
          <span>Pick a result</span>
          <span className="text-slate-700">•</span>
          <span>Download it</span>
        </div>
      </section>
      
      {/* VU Meters above the tray */}
      <div className="flex justify-center mb-6">
        <StereoVUMeter state={isInserting ? 'processing' : 'idle'} />
      </div>

      <label
        id="studio-upload-card"
        data-testid="studio-upload-card"
        className="relative cursor-pointer group block"
        title="Drop a WAV, folder, or stems set to begin mastering."
      >
        <motion.div 
          whileHover={{ y: 2 }}
          whileTap={{ scale: 0.995 }}
          className={cn(
            consoleWalnut,
            "relative rounded-xl p-8 sm:p-12 md:p-20 group-hover:shadow-[inset_0_2px_10px_rgba(0,0,0,0.8),0_25px_50px_rgba(0,0,0,1)] transition-all duration-500 overflow-hidden"
          )}
        >
          {/* Subtle vignette/burn on the wood edges */}
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_0%,rgba(0,0,0,0.7)_100%)] pointer-events-none" />
          
          <div className="relative z-10 text-center flex flex-col items-center">
            {/* Minimalist target/tray icon instead of tape spool */}
            <div className="w-16 h-16 sm:w-24 sm:h-24 mx-auto mb-8 rounded-full border border-white/5 bg-[#111]/30 shadow-[inset_0_2px_10px_rgba(0,0,0,1)] flex items-center justify-center transition-all duration-300 relative group-hover:bg-[#111]/50">
              <div className="absolute w-2 h-2 bg-amber-500 rounded-full shadow-[0_0_10px_rgba(245,158,11,0.5)] group-hover:shadow-[0_0_20px_rgba(245,158,11,0.9)] transition-all duration-300" />
            </div>

            <h2 className="text-xl sm:text-2xl font-bold text-amber-500/90 uppercase tracking-[0.3em] mb-3 drop-shadow-[0_2px_4px_rgba(0,0,0,1)]">
              <span data-tour-target="studio-upload-title" className="inline-block">
                Insert Music
              </span>
            </h2>
            <p className="text-[10px] uppercase tracking-[0.3em] text-[#646A75] font-bold">Slide files into tray</p>

            {/* Supported formats - Hardware style labels */}
            <div className="mt-8 flex gap-3 justify-center flex-wrap">
              {['WAV', 'MP3', 'FLAC', 'AIFF'].map((fmt) => (
                <span
                  key={fmt}
                  className="text-[9px] px-2 py-1 bg-[#141517] rounded-sm text-[#646A75] border border-[#1E2024] shadow-[inset_0_1px_1px_rgba(255,255,255,0.02)] font-bold tracking-[0.2em]"
                >
                  {fmt}
                </span>
              ))}
            </div>
          </div>
        </motion.div>
        <input
          data-testid="single-upload-input"
          type="file"
          multiple
          onChange={handleFileUpload}
          className="hidden"
          accept="audio/*,.wav,.wave,.mp3,.m4a,.aac,.flac,.aiff,.aif,.ogg,.caf,.alac,.json,.esl-session.json,.esl-recovery.json"
        />
      </label>

      <motion.div 
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.5 }}
        className="mt-6 flex items-center justify-center"
      >
        <button
          type="button"
          onClick={onToggleAddNextUpload}
          className={`inline-flex items-center gap-2.5 rounded-full border px-5 py-2.5 text-xs font-semibold uppercase tracking-[0.14em] transition-all duration-300 ${
            addNextUploadToAlbum
              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300 shadow-[0_0_20px_rgba(16,185,129,0.2)]'
              : 'border-white/10 bg-white/5 text-slate-400 hover:border-orange-500/40 hover:bg-orange-500/10 hover:text-orange-300 hover:shadow-[0_0_20px_rgba(249,115,22,0.15)]'
          }`}
        >
          <span
            className={`h-2.5 w-2.5 rounded-full shadow-[inset_0_1px_1px_rgba(255,255,255,0.5)] ${
              addNextUploadToAlbum ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.8)]' : 'bg-slate-500'
            }`}
          />
          This song is part of an album
        </button>
      </motion.div>

      <motion.div 
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6 }}
        className="mt-8 flex justify-center"
      >
        
      </motion.div>

      <section className="mt-12 grid gap-4 md:grid-cols-3">
        {[
          { step: '01', title: 'Analyze', desc: 'Read loudness, dynamics, spectral balance, and transient behavior in seconds.', color: 'orange', icon: <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" /> },
          { step: '02', title: 'Feel the Auto-Boost', desc: 'See your Match Score and the extra magic the engine can safely add.', color: 'cyan', icon: <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /> },
          { step: '03', title: 'Deliver', desc: 'Export a studio-grade master that translates perfectly everywhere.', color: 'emerald', icon: <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /> }
        ].map((item, i) => (
          <motion.article
            key={item.step}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.6 + (i * 0.1), duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
            className="group rounded-[1.5rem] border border-white/[0.04] bg-gradient-to-b from-[#1a1c23]/60 to-[#12141a]/60 backdrop-blur-2xl p-6 shadow-[0_8px_24px_rgba(0,0,0,0.4),inset_0_1px_1px_rgba(255,255,255,0.05)] hover:border-white/10 hover:shadow-[0_16px_40px_rgba(0,0,0,0.6),inset_0_1px_1px_rgba(255,255,255,0.1)] transition-all duration-500 relative overflow-hidden"
          >
            <div className={`absolute top-0 right-0 w-32 h-32 bg-${item.color}-500/5 rounded-full blur-[40px] group-hover:bg-${item.color}-500/10 transition-colors duration-500`} />
            <div className={`w-10 h-10 rounded-[0.85rem] bg-${item.color}-500/10 border border-${item.color}-500/20 flex items-center justify-center mb-5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.1)] group-hover:bg-${item.color}-500/20 group-hover:scale-110 transition-all duration-300`}>
              <svg className={`w-5 h-5 text-${item.color}-400`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                {item.icon}
              </svg>
            </div>
            <p className="text-[10px] uppercase tracking-[0.22em] text-white/30 font-bold">Step {item.step}</p>
            <h3 className="mt-2 text-base font-bold text-slate-100 tracking-tight">{item.title}</h3>
            <p className="mt-2 text-[13px] text-white/40 leading-relaxed font-medium">
              {item.desc}
            </p>
          </motion.article>
        ))}
      </section>
    </motion.div>
  );
};
