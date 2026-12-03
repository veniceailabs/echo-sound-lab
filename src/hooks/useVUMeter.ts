import { useState, useEffect, useRef } from 'react';

export type VUMeterState = 'idle' | 'processing' | 'ready';

interface VUMeterValues {
  left: number;
  right: number;
}

export function useVUMeter(state: VUMeterState, isActive: boolean = true): VUMeterValues {
  const [values, setValues] = useState<VUMeterValues>({ left: -60, right: -60 });
  const requestRef = useRef<number>();
  const lastTimeRef = useRef<number>(0);

  useEffect(() => {
    if (!isActive) {
      setValues({ left: -60, right: -60 });
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
      return;
    }

    const updateMeter = (time: number) => {
      // Limit updates to ~30fps for smooth but not CPU intensive animation
      if (time - lastTimeRef.current > 32) {
        lastTimeRef.current = time;

        let newLeft = -60;
        let newRight = -60;

        switch (state) {
          case 'idle':
            // Subtle system noise/hum between -60 and -55 dB
            newLeft = -60 + (Math.random() * 5);
            newRight = -60 + (Math.random() * 5);
            break;
          case 'processing':
            // Energetic music signal simulation between -20 and -2 dB
            // Using a mix of sine waves and noise to look somewhat musical
            const t = time / 1000;
            const signalL = Math.sin(t * 3.1) * Math.sin(t * 5.7) * 0.5 + 0.5; // 0 to 1
            const signalR = Math.sin(t * 3.2) * Math.sin(t * 6.1) * 0.5 + 0.5; // 0 to 1
            
            // Add some erratic spikes (transients)
            const transientL = Math.random() > 0.8 ? Math.random() * 0.3 : 0;
            const transientR = Math.random() > 0.8 ? Math.random() * 0.3 : 0;

            const finalL = Math.min(1, signalL + transientL);
            const finalR = Math.min(1, signalR + transientR);

            // Map [0, 1] to [-30, -2]
            newLeft = -30 + (finalL * 28);
            newRight = -30 + (finalR * 28);
            break;
          case 'ready':
            // Settle exactly at 0 dB (or slightly below) to show it's energized and ready
            newLeft = -3 + (Math.random() * 0.5);
            newRight = -3 + (Math.random() * 0.5);
            break;
        }

        setValues({ left: newLeft, right: newRight });
      }

      requestRef.current = requestAnimationFrame(updateMeter);
    };

    requestRef.current = requestAnimationFrame(updateMeter);

    return () => {
      if (requestRef.current) {
        cancelAnimationFrame(requestRef.current);
      }
    };
  }, [state, isActive]);

  return values;
}
