/**
 * consoleStyles.ts
 * 
 * "Apple 2035" Physical Minimalism Aesthetic.
 * Materials: Matte Ceramic (chassis), Dark Walnut (accents), Brushed Aluminum (interaction).
 */

import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// 1. Wood (Walnut Tray / Trim) - Dark, smooth, luxury speaker cabinet
export const consoleWalnut = 
  'bg-gradient-to-b from-[#1C1613] to-[#110D0A] border-t border-[#31251D] border-b border-[#0A0705] shadow-[inset_0_2px_10px_rgba(0,0,0,0.8),0_15px_30px_rgba(0,0,0,1)]';

// 2. Main Chassis (Matte Ceramic) - Soft, dark, monolithic
export const consolePanel = 
  'bg-[#141517] border border-[#1E2024] shadow-[inset_0_1px_0_rgba(255,255,255,0.03),0_20px_50px_rgba(0,0,0,1)]';

// 3. Inset Screens (Carved into the slab)
export const consoleGlass = 
  'bg-[#0C0D0E] border border-[#080809] rounded-md shadow-[inset_0_4px_15px_rgba(0,0,0,1),inset_0_1px_0_rgba(255,255,255,0.02)]';
export const consoleScreen = 
  cn(consoleGlass, 'text-amber-500 font-mono');

// 4. Aluminum (Interaction Points) - Brushed, machined precision
export const consoleAluminum = 
  'bg-gradient-to-b from-[#383A3F] to-[#1E2023] border border-[#141517] shadow-[inset_0_1px_2px_rgba(255,255,255,0.1),0_5px_15px_rgba(0,0,0,0.8)]';

// 5. Industrial Encoder Knobs
export const consoleKnob = 
  'rounded-full bg-gradient-to-br from-[#2D2F33] to-[#141517] border border-[#111214] shadow-[inset_0_1px_1px_rgba(255,255,255,0.08),0_4px_10px_rgba(0,0,0,0.8)]';

// 6. Tactile physical buttons
export const consoleButton = 
  'relative bg-gradient-to-b from-[#2A2C30] to-[#1A1C1F] border border-[#111214] rounded-sm shadow-[inset_0_1px_1px_rgba(255,255,255,0.1),0_6px_8px_rgba(0,0,0,0.6)] active:shadow-[inset_0_3px_8px_rgba(0,0,0,0.8),0_1px_1px_rgba(255,255,255,0.02)] active:translate-y-[2px] transition-all duration-75 text-slate-400 font-bold uppercase tracking-widest text-xs px-5 py-3 hover:text-white';

// Active toggle buttons (illuminated switch)
export const consoleToggleActive = 
  'bg-gradient-to-b from-[#1E2023] to-[#141517] border-amber-500/30 text-amber-500 shadow-[inset_0_4px_12px_rgba(0,0,0,0.9),0_0_15px_rgba(245,158,11,0.15)]';

// LED Indicators
export const ledIndicatorOff = 
  'w-2 h-2 rounded-full bg-[#111] border border-[#0A0B0C] shadow-[inset_0_1px_2px_rgba(0,0,0,0.8)]';
export const ledIndicatorOn = 
  'w-2 h-2 rounded-full bg-amber-500 border border-amber-300/20 shadow-[0_0_10px_rgba(245,158,11,0.8),inset_0_1px_2px_rgba(255,255,255,0.8)]';

// Hardware Typography
export const hardwareLabel = 
  'text-[9px] uppercase font-bold tracking-[0.2em] text-[#646A75]';
