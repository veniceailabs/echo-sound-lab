import { describe, it, expect } from 'vitest';
import { sourceAwarenessEngine } from '../services/knowledge/sourceAwareness';
import { engineeringCouncil } from '../services/knowledge/engineeringCouncil';
import { AudioFingerprint } from '../types';

describe('Phase 10.5 Trust Audit: Source Awareness', () => {
  it('detects mocked poor room and cheap mic (Bedroom / iPhone)', () => {
    // Mock a terrible recording (low sub, boxy low-mids, high sibilance)
    const fp: AudioFingerprint = {
      lufs: -18,
      rms: -20,
      truePeak: -6,
      spectralBalance: {
        low: 0.05,
        lowMid: 0.6,
        mid: 0.2,
        highMid: 0.1,
        high: 0.05
      },
      stereoWidth: 0.5,
      phaseCorrelation: 0.8,
      transientDensity: 2.0,
      sibilanceIndex: 0.85,
      maskingIndicators: 0.9,
      lowEndTranslationScore: 0.05
    };

    const profile = sourceAwarenessEngine.analyzeSource(null as unknown as AudioBuffer, fp);
    
    expect(profile.micType).toBe('iPhone');
    expect(profile.roomType).toBe('Closet'); // Based on logic: lowMid > 0.5 = Closet
    expect(profile.detectedAnomalies.length).toBeGreaterThan(0);
    expect(profile.detectedAnomalies.some(a => a.includes('capsule distortion') || a.includes('Capsule distortion'))).toBe(true);
  });
});

describe('Phase 10.5 Trust Audit: Engineering Council Consensus', () => {
  it('reaches consensus when specialists agree on a clean, balanced mix', () => {
    const cleanFp: AudioFingerprint = {
      lufs: -12,
      rms: -14,
      truePeak: -1.2, // Safe
      spectralBalance: {
        low: 0.3,
        lowMid: 0.2,
        mid: 0.25, // No masking
        highMid: 0.15,
        high: 0.1
      },
      stereoWidth: 0.8,
      phaseCorrelation: 0.9,
      transientDensity: 5.0, // Good energy
      sibilanceIndex: 0.2, // Clean highs
      maskingIndicators: 0.1,
      lowEndTranslationScore: 0.8
    };

    const verdict = engineeringCouncil.evaluate(cleanFp);
    
    expect(verdict.consensusReached).toBe(true);
    expect(verdict.verdicts.filter(v => v.agreeWithConsensus).length).toBeGreaterThanOrEqual(3);
    
    // Explicitly verify Mix and Mastering agree
    const mix = verdict.verdicts.find(v => v.role === 'Mix');
    const master = verdict.verdicts.find(v => v.role === 'Mastering');
    
    expect(mix?.agreeWithConsensus).toBe(true);
    expect(master?.agreeWithConsensus).toBe(true);
  });
});

describe('Phase 10.5 Trust Audit: Engineering Council Disagreement', () => {
  it('shows disagreement and blocks export on a loud, harsh mix', () => {
    const harshFp: AudioFingerprint = {
      lufs: -6, // Too loud
      rms: -8,
      truePeak: +1.5, // CLIPPING
      spectralBalance: {
        low: 0.2,
        lowMid: 0.2,
        mid: 0.2,
        highMid: 0.3,
        high: 0.2
      },
      stereoWidth: 1.0,
      phaseCorrelation: 0.3, // Phase issues
      transientDensity: 4.0,
      sibilanceIndex: 0.9, // HARSH
      maskingIndicators: 0.2,
      lowEndTranslationScore: 0.5
    };

    const verdict = engineeringCouncil.evaluate(harshFp);
    
    expect(verdict.consensusReached).toBe(false);
    
    const master = verdict.verdicts.find(v => v.role === 'Mastering');
    const listener = verdict.verdicts.find(v => v.role === 'Listener');
    
    // Mastering should definitely block it (True peak > -1.0)
    expect(master?.agreeWithConsensus).toBe(false);
    expect(master?.recommendation).toContain('Reduce limiter ceiling');
    
    // Listener should complain about fatigue
    expect(listener?.agreeWithConsensus).toBe(false);
    expect(listener?.recommendation).toContain('Roll off highs');
  });
});
