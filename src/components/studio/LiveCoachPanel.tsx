import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '../../utils/secondLightStyles';
import { globalEventBus } from '../../services/EventBus';
import { CoachingEvent, LiveTelemetry } from '../../types/eslAgents';

export const LiveCoachPanel: React.FC = () => {
  const [telemetry, setTelemetry] = useState<LiveTelemetry | null>(null);
  const [activeMessage, setActiveMessage] = useState<CoachingEvent | null>(null);

  useEffect(() => {
    const onTelemetry = (data: { telemetry: LiveTelemetry }) => {
      setTelemetry(data.telemetry);
    };

    const onCoaching = (event: CoachingEvent) => {
      setActiveMessage(event);
      // Clear message after 4 seconds
      setTimeout(() => {
        setActiveMessage(current => current?.id === event.id ? null : current);
      }, 4000);
    };

    globalEventBus.on('telemetry:update', onTelemetry);
    globalEventBus.on('coaching_event', onCoaching);

    return () => {
      globalEventBus.off('telemetry:update', onTelemetry);
      globalEventBus.off('coaching_event', onCoaching);
    };
  }, []);

  return (
    <div className="bg-slate-900 border border-slate-700/50 rounded p-4 h-full flex flex-col relative overflow-hidden">
      <div className="flex justify-between items-center mb-4 relative z-10">
        <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider">Live Recording Coach</h3>
        <div className="flex items-center gap-2">
          {telemetry && !telemetry.isSilent && (
            <span className="flex h-2 w-2 relative">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500"></span>
            </span>
          )}
          <span className="text-[10px] text-slate-500">
            {telemetry && !telemetry.isSilent ? 'Observing' : 'Standby'}
          </span>
        </div>
      </div>

      <div className="flex-1 flex flex-col justify-center items-center relative z-10">
        <AnimatePresence mode="wait">
          {activeMessage ? (
            <motion.div
              key={activeMessage.id}
              initial={{ opacity: 0, y: 10, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.95 }}
              className={cn(
                "p-4 rounded text-center border shadow-lg max-w-full",
                activeMessage.severity === 'critical' && "bg-red-900/30 border-red-500/50 text-red-200",
                activeMessage.severity === 'warning' && "bg-amber-900/30 border-amber-500/50 text-amber-200",
                activeMessage.severity === 'info' && "bg-emerald-900/30 border-emerald-500/50 text-emerald-200"
              )}
            >
              <div className="text-[10px] uppercase font-bold tracking-widest opacity-70 mb-1">
                {activeMessage.type}
              </div>
              <div className="text-sm font-medium">
                {activeMessage.message}
              </div>
            </motion.div>
          ) : (
             <motion.div
               key="empty"
               initial={{ opacity: 0 }}
               animate={{ opacity: 1 }}
               exit={{ opacity: 0 }}
               className="text-slate-600 text-xs text-center"
             >
               Start recording to receive real-time coaching.
             </motion.div>
          )}
        </AnimatePresence>
      </div>

      {telemetry && (
        <div className="mt-4 pt-2 border-t border-slate-800/50 flex justify-between text-[9px] text-slate-500 relative z-10">
          <div>Peak: {telemetry.peakDb.toFixed(1)} dB</div>
          <div className={cn(telemetry.isClipping && "text-red-400 font-bold")}>
            {telemetry.isClipping ? 'CLIPPING DETECTED' : 'Headroom OK'}
          </div>
        </div>
      )}
      
      {/* Background flare when clipping */}
      {telemetry?.isClipping && (
        <div className="absolute inset-0 bg-red-500/5 pointer-events-none z-0 animate-pulse" />
      )}
    </div>
  );
};
