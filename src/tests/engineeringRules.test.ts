import { describe, it, expect } from 'vitest';
import { ENGINEERING_RULES_VERSION, EngineeringRules } from '../services/knowledge/engineeringRules';
import { engineeringCouncil } from '../services/knowledge/engineeringCouncil';
import { AudioFingerprint } from '../types';

describe('Phase 15.5 Verification: Engineering Rules Architecture', () => {
  it('exports a defined ENGINEERING_RULES_VERSION', () => {
    expect(ENGINEERING_RULES_VERSION).toBeDefined();
    expect(typeof ENGINEERING_RULES_VERSION).toBe('string');
    expect(ENGINEERING_RULES_VERSION.length).toBeGreaterThan(0);
  });

  it('defines safe, non-null thresholds for all rule categories', () => {
    // Mastering
    expect(EngineeringRules.MASTERING.maxTruePeak).toBe(-1.0); // Industry standard streaming ceiling
    expect(EngineeringRules.MASTERING.targetLUFS).toBeLessThanOrEqual(-10);
    
    // Mix
    expect(EngineeringRules.MIX.maskingRatioThreshold).toBe(1.5);
    
    // Recording
    expect(EngineeringRules.RECORDING.sibilanceThreshold).toBeGreaterThan(0);
    expect(EngineeringRules.RECORDING.sibilanceThreshold).toBeLessThanOrEqual(1.0);
    
    // Perception
    expect(EngineeringRules.PERCEPTION.minTransientDensity).toBeGreaterThan(0);
    expect(EngineeringRules.PERCEPTION.fatigueSibilanceMin).toBeGreaterThan(0);
    expect(EngineeringRules.PERCEPTION.fatigueHighEnergyMax).toBeGreaterThan(0);
  });
});

describe('Phase 15.5 Verification: Council Regression Harness', () => {
  const baseFp: AudioFingerprint = {
    lufs: -14,
    rms: -16,
    truePeak: -2.0,
    spectralBalance: { low: 0.2, lowMid: 0.2, mid: 0.2, highMid: 0.2, high: 0.2 },
    stereoWidth: 0.8,
    phaseCorrelation: 0.9,
    transientDensity: 3.0,
    sibilanceIndex: 0.2,
    maskingIndicators: 0.1,
    lowEndTranslationScore: 0.8
  };

  it('reaches consensus on a clean fingerprint conforming to all rules', () => {
    const verdict = engineeringCouncil.evaluate(baseFp);
    expect(verdict.consensusReached).toBe(true);
    // Mix, Mastering, Recording, Producer, Listener should all agree
    expect(verdict.verdicts.every(v => v.agreeWithConsensus)).toBe(true);
  });

  it('fractures consensus and triggers Mastering Specialist when true peak exceeds rule', () => {
    // We must trigger at least 3 specialists to disagree to break consensus.
    const clippingFp = { 
      ...baseFp, 
      truePeak: EngineeringRules.MASTERING.maxTruePeak + 1.0, // Mastering disagrees
      spectralBalance: { ...baseFp.spectralBalance, lowMid: baseFp.spectralBalance.mid * (EngineeringRules.MIX.maskingRatioThreshold + 0.5) }, // Mix disagrees
      sibilanceIndex: EngineeringRules.RECORDING.sibilanceThreshold + 0.1 // Recording disagrees
    };
    const verdict = engineeringCouncil.evaluate(clippingFp);
    
    expect(verdict.consensusReached).toBe(false);
    
    const master = verdict.verdicts.find(v => v.role === 'Mastering');
    expect(master?.agreeWithConsensus).toBe(false);
    expect(master?.evidence).toContain(EngineeringRules.MASTERING.maxTruePeak.toFixed(1));
  });

  it('fractures consensus and triggers Mix Specialist when masking exceeds rule', () => {
    const maskingFp = { 
      ...baseFp, 
      spectralBalance: { 
        ...baseFp.spectralBalance, 
        lowMid: baseFp.spectralBalance.mid * (EngineeringRules.MIX.maskingRatioThreshold + 0.5) // Mix disagrees
      },
      truePeak: EngineeringRules.MASTERING.maxTruePeak + 1.0, // Mastering disagrees
      transientDensity: EngineeringRules.PERCEPTION.minTransientDensity - 0.5 // Producer disagrees
    };
    const verdict = engineeringCouncil.evaluate(maskingFp);
    
    expect(verdict.consensusReached).toBe(false);
    
    const mix = verdict.verdicts.find(v => v.role === 'Mix');
    expect(mix?.agreeWithConsensus).toBe(false);
  });

  it('fractures consensus and triggers Listener Specialist when fatigue exceeds rules', () => {
    const fatigueFp = { 
      ...baseFp, 
      sibilanceIndex: 0.9, // > 0.8 so Recording disagrees, > 0.6 so Listener disagrees
      spectralBalance: {
        ...baseFp.spectralBalance,
        highMid: EngineeringRules.PERCEPTION.fatigueHighEnergyMax,
        high: EngineeringRules.PERCEPTION.fatigueHighEnergyMax
      },
      transientDensity: EngineeringRules.PERCEPTION.minTransientDensity - 0.5 // Producer disagrees
    };
    // Recording, Listener, and Producer disagree -> 3 disagree -> consensus broken.
    const verdict = engineeringCouncil.evaluate(fatigueFp);
    
    expect(verdict.consensusReached).toBe(false);
    
    const listener = verdict.verdicts.find(v => v.role === 'Listener');
    expect(listener?.agreeWithConsensus).toBe(false);
  });
});
