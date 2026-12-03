/**
 * ESL Engineering Rules
 * 
 * This file defines the strict, versioned engineering rules that govern the Engine's DSP decisions.
 * Every algorithmic threshold must be documented and traced back to physical audio traits.
 * 
 * TIER 3 (VERIFIED RULES) ONLY
 * No candidate rules (Tier 2) or research patterns (Tier 1) belong here.
 * Any modification to these thresholds requires a version bump and an accompanying ESL Engineering Bulletin.
 */

export const ENGINEERING_RULES_VERSION = 'v1.0.0';

export const EngineeringRules = {
  MASTERING: {
    // The absolute maximum true peak allowed to prevent inter-sample clipping on streaming platforms.
    maxTruePeak: -1.0, 
    // The target integrated LUFS for standard streaming distribution.
    targetLUFS: -14.0,
  },
  RECORDING: {
    // The threshold for high-frequency capsule distortion detection.
    sibilanceThreshold: 0.8,
  },
  MIX: {
    // Threshold where low-mid energy overwhelms mid energy, causing vocal masking.
    maskingRatioThreshold: 1.5,
  },
  PERCEPTION: {
    // The minimum transient density required before a track is considered 'lifeless'.
    minTransientDensity: 2.0,
    // Fatigue calculation thresholds (sibilance + high-mid/high balance).
    fatigueSibilanceMin: 0.6,
    fatigueHighEnergyMax: 0.4,
  }
} as const;
