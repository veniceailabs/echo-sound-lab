/**
 * Second Light OS Design System
 * Glassy textures, soft shadows, neon accents, neumorphic depth
 */

// Base glass card with depth (enhanced shadows)
export const glassCard =
  'bg-slate-900/60 backdrop-blur-xl rounded-2xl border border-white/10 shadow-[0_14px_36px_rgba(2,6,23,0.55)] transition-all duration-500 ease-out hover:border-white/20 hover:shadow-[0_16px_42px_rgba(2,6,23,0.65)]';

// Primary card with neon accent
export const neonCard = 'bg-gradient-to-br from-cyan-500/5 to-blue-500/10 backdrop-blur-xl rounded-3xl border border-cyan-500/20 shadow-[0_0_30px_rgba(6,182,212,0.15)]';

// Dark neumorphic card
export const neomorphCard = 'bg-slate-900 rounded-3xl shadow-[8px_8px_16px_#050710,-8px_-8px_16px_#0f1828] border border-slate-800/50';

// Interactive neumorphic button (pressed state)
export const neomorphButton = 'bg-slate-900 rounded-2xl shadow-[inset_6px_6px_12px_#050710,inset_-6px_-6px_12px_#0f1828] border border-slate-800/50';

// Elevated neumorphic button (default state)
export const neomorphButtonRaised = 'bg-slate-900 rounded-2xl shadow-[6px_6px_12px_#050710,-6px_-6px_12px_#0f1828] border border-slate-800/30 hover:shadow-[8px_8px_16px_#050710,-8px_-8px_16px_#0f1828] active:shadow-[inset_4px_4px_8px_#050710,inset_-4px_-4px_8px_#0f1828]';

// Primary action button with neumorphic style (Second Light OS)
export const glowButton = 'bg-slate-900 text-orange-400 font-bold rounded-xl shadow-[4px_4px_12px_rgba(0,0,0,0.5),_0_0_16px_rgba(245,158,11,0.12)] hover:shadow-[inset_2px_2px_6px_rgba(0,0,0,0.8),_0_0_22px_rgba(245,158,11,0.2)] hover:text-orange-300 active:shadow-[inset_3px_3px_8px_rgba(0,0,0,0.9)] active:translate-y-[1px] transition-all duration-200';

// Secondary action button (outlined style)
export const secondaryButton = 'bg-transparent hover:bg-slate-800/30 backdrop-blur-md text-slate-300 font-semibold rounded-xl border border-slate-600/50 hover:border-orange-500/50 shadow-md active:scale-[0.98] transition-all duration-300';
export const secondaryButtonGlass = 'bg-white/5 hover:bg-white/10 backdrop-blur-lg text-white font-semibold rounded-2xl border border-white/20 hover:border-white/40 shadow-[0_8px_18px_rgba(15,118,110,0.25)] transition-all duration-500 hover:scale-[1.01]';

// Danger button (outlined red)
export const dangerButton = 'bg-transparent hover:bg-red-500/10 text-red-400 font-semibold rounded-xl border border-red-500/30 hover:border-red-500/50 shadow-md active:scale-[0.98] transition-all duration-300';

// Success button with green glow
export const successButton = 'bg-gradient-to-r from-emerald-500/20 to-green-500/20 hover:from-emerald-500/30 hover:to-green-500/30 text-emerald-400 font-bold rounded-2xl border border-emerald-500/30 shadow-[0_0_15px_rgba(16,185,129,0.2)] hover:shadow-[0_0_25px_rgba(16,185,129,0.3)] transition-all duration-300';

// Input field with glass effect
export const glassInput = 'bg-slate-900/70 backdrop-blur-md text-slate-200 rounded-xl px-4 py-3 border border-slate-700/50 focus:border-orange-500/50 focus:ring-2 focus:ring-orange-500/20 shadow-inner transition-all duration-200 placeholder:text-slate-500';

// Slider track
export const sliderTrack = 'bg-gradient-to-r from-slate-800 to-slate-900 rounded-full shadow-inner border border-slate-700/30';

// Slider thumb with glow (orange gradient)
export const sliderThumb = 'bg-gradient-to-br from-orange-400 to-blue-500 rounded-full shadow-[0_0_12px_rgba(251,146,60,0.6)] border-2 border-white/20';

// Badge with subtle glow
export const glowBadge = 'px-3 py-1 bg-gradient-to-r from-cyan-500/20 to-blue-500/20 text-cyan-300 rounded-full text-xs font-bold border border-cyan-500/30 shadow-[0_0_10px_rgba(6,182,212,0.2)]';

// Section header (gradient text)
export const sectionHeader = 'text-lg font-bold bg-gradient-to-r from-cyan-400 to-blue-400 bg-clip-text text-transparent';

// Uppercase label (Second Light OS style)
export const upperLabel = 'text-xs font-bold tracking-widest uppercase text-slate-500';

// Page title with separator
export const pageTitle = 'text-2xl font-bold tracking-wide uppercase text-slate-200';

// Divider with gradient
export const gradientDivider = 'h-px bg-gradient-to-r from-transparent via-slate-700/50 to-transparent';

// Tooltip
export const glassTooltip = 'bg-slate-900/95 backdrop-blur-md text-slate-200 px-3 py-2 rounded-xl border border-slate-700/50 shadow-2xl text-sm';

// Panel section
export const panelSection = 'bg-slate-800/30 backdrop-blur-sm rounded-2xl p-6 border border-slate-700/20';

// Metric card
export const metricCard = 'bg-gradient-to-br from-slate-800/50 to-slate-900/70 backdrop-blur-md rounded-2xl p-4 border border-slate-700/30 shadow-lg';

// Active/selected state
export const activeState = 'bg-gradient-to-br from-cyan-500/20 to-blue-500/20 border-cyan-500/50 shadow-[0_0_20px_rgba(6,182,212,0.25)]';

// Disabled state
export const disabledState = 'opacity-40 cursor-not-allowed grayscale';

// Loading shimmer effect
export const shimmer = 'bg-gradient-to-r from-slate-800 via-slate-700 to-slate-800 bg-[length:200%_100%] animate-shimmer';

// Spacing utilities (Second Light OS standard scale)
export const spacing = {
  // Padding scales
  padding: {
    xs: 'p-2',      // 8px - Tight elements
    sm: 'p-3',      // 12px - Compact components
    md: 'p-4',      // 16px - Standard cards
    lg: 'p-6',      // 24px - Large panels
    xl: 'p-8',      // 32px - Main containers
  },
  // Margin scales
  margin: {
    xs: 'mb-2',     // 8px - Tight vertical spacing
    sm: 'mb-3',     // 12px - Between related items
    md: 'mb-4',     // 16px - Standard separation
    lg: 'mb-6',     // 24px - Section spacing
    xl: 'mb-8',     // 32px - Major sections
  },
  // Gap scales (for flex/grid)
  gap: {
    xs: 'gap-2',    // 8px
    sm: 'gap-3',    // 12px
    md: 'gap-4',    // 16px
    lg: 'gap-6',    // 24px
    xl: 'gap-8',    // 32px
  },
  // Combined (padding + gap)
  container: {
    xs: 'p-2 gap-2',
    sm: 'p-3 gap-3',
    md: 'p-4 gap-4',
    lg: 'p-6 gap-6',
    xl: 'p-8 gap-8',
  },
};

// Standardized component spacing
export const componentSpacing = {
  button: 'px-6 py-3',           // Standard button padding
  buttonSmall: 'px-4 py-2',      // Compact button
  buttonLarge: 'px-8 py-4',      // Large CTA button
  input: 'px-4 py-3',            // Input field padding
  card: 'p-6',                   // Standard card padding
  cardLarge: 'p-8',              // Large card/panel
  section: 'mb-8',               // Between major sections
  sectionLarge: 'mb-12',         // Between page sections
  element: 'mb-4',               // Between related elements
  elementTight: 'mb-3',          // Tight element spacing
};

// Animation utilities
export const animations = {
  fadeIn: 'animate-fade-in',
  slideUp: 'animate-slide-up',
  pulse: 'animate-pulse',
  spin: 'animate-spin',
};

// Color tokens
export const colors = {
  neon: {
    cyan: '#06b6d4',
    blue: '#3b82f6',
    purple: '#3b82f6',
    pink: '#f97316',
    orange: '#f97316',
  },
  glass: {
    light: 'rgba(148, 163, 184, 0.1)',
    medium: 'rgba(148, 163, 184, 0.2)',
    dark: 'rgba(15, 23, 42, 0.6)',
  },
};

/**
 * Combine multiple class names
 */
export const cn = (...classes: (string | boolean | undefined | null)[]) => {
  return classes.filter(Boolean).join(' ');
};

/**
 * Generate button classes based on variant
 */
export const getButtonVariant = (variant: 'primary' | 'secondary' | 'danger' | 'success' | 'glass' = 'secondary') => {
  switch (variant) {
    case 'primary':
      return glowButton;
    case 'danger':
      return dangerButton;
    case 'success':
      return successButton;
    case 'glass':
      return glassCard + ' hover:brightness-110';
    default:
      return secondaryButton;
  }
};

/**
 * Generate card classes based on variant
 */
export const getCardVariant = (variant: 'glass' | 'neon' | 'neomorph' = 'glass') => {
  switch (variant) {
    case 'neon':
      return neonCard;
    case 'neomorph':
      return neomorphCard;
    default:
      return glassCard;
  }
};

// ───────────── Polished primary controls (Make a Song, Finish, Download) ─────────────
// One consistent look: a lit, slightly raised surface with a soft colored glow, a gentle lift on hover,
// and a physical press. Sized for thumbs.

const ctaBase =
  'relative inline-flex w-full items-center justify-center gap-2 overflow-hidden rounded-2xl px-6 py-4 text-lg font-semibold tracking-tight ' +
  'transition-all duration-200 ease-out hover:-translate-y-px active:translate-y-px active:scale-[0.99] ' +
  'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:translate-y-0 ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:ring-offset-2 focus-visible:ring-offset-black';

/** The main thing to press on a screen. Warm amber. */
export const ctaPrimary =
  `${ctaBase} text-white bg-gradient-to-b from-orange-500 via-orange-600 to-orange-700 ` +
  'shadow-[0_8px_22px_-8px_rgba(234,88,12,0.45),inset_0_1px_0_rgba(255,255,255,0.28),inset_0_-2px_0_rgba(0,0,0,0.18)] ' +
  'hover:from-orange-400 hover:via-orange-500 hover:to-orange-600 hover:shadow-[0_10px_26px_-8px_rgba(234,88,12,0.55),inset_0_1px_0_rgba(255,255,255,0.35)]';

/** The "you are done, here is your song" button. Fresh green. */
export const ctaSuccess =
  `${ctaBase} text-white bg-gradient-to-b from-emerald-500 via-emerald-600 to-emerald-700 ` +
  'shadow-[0_8px_22px_-8px_rgba(16,185,129,0.45),inset_0_1px_0_rgba(255,255,255,0.28),inset_0_-2px_0_rgba(0,0,0,0.18)] ' +
  'hover:from-emerald-400 hover:via-emerald-500 hover:to-emerald-600 hover:shadow-[0_10px_26px_-8px_rgba(16,185,129,0.55),inset_0_1px_0_rgba(255,255,255,0.35)]';

/** Record. Red, with a heartbeat while it is recording. */
export const ctaRecord =
  `${ctaBase} text-white bg-gradient-to-b from-rose-500 via-rose-600 to-red-700 ` +
  'shadow-[0_8px_22px_-8px_rgba(244,63,94,0.45),inset_0_1px_0_rgba(255,255,255,0.28),inset_0_-2px_0_rgba(0,0,0,0.2)] ' +
  'hover:from-rose-400 hover:via-rose-500 hover:to-red-600';

/** Everything else. Frosted glass. */
export const ctaGlass =
  'inline-flex items-center justify-center gap-2 rounded-2xl border border-white/15 bg-white/[0.06] px-5 py-3.5 font-semibold text-white backdrop-blur-md ' +
  'shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_4px_14px_rgba(0,0,0,0.25)] transition-all duration-200 ' +
  'hover:bg-white/[0.12] hover:border-white/25 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-white/40';

/** A quiet text link-button for "Start over" and similar. */
export const ctaQuiet = 'py-2 text-sm font-medium text-slate-400 underline-offset-4 transition-colors hover:text-white hover:underline';

/** The main content card. Dark glass with a lit top edge. */
export const appleCard =
  'rounded-[28px] border border-white/10 bg-gradient-to-b from-white/[0.07] to-white/[0.02] p-4 min-[400px]:p-5 sm:p-8 backdrop-blur-xl ' +
  'shadow-[0_24px_60px_-12px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.09)]';

/** Big friendly page title. */
export const appleTitle = 'bg-gradient-to-b from-white to-slate-400 bg-clip-text text-4xl font-semibold tracking-tight text-transparent sm:text-5xl';
