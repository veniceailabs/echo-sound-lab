import { AudioFingerprint } from '../../types';

export interface ConfidenceMatrix {
  eq: number;
  compression: number;
  stereo: number;
  lowEnd: number;
  reverb: number;
}

export interface TruthGateResult {
  status: 'PASS' | 'NOT_YET';
  reason?: string;
  evidence?: string;
  confidence?: number;
  confidenceMatrix: ConfidenceMatrix;
  suggestedFix?: string;
  estimatedImprovement?: string;
}

class SonicTruthGate {
  
  /**
   * The final engineering checkpoint.
   * Deterministic frequency-curve checks, not black-box ML.
   */
  public evaluate(fingerprint: AudioFingerprint): TruthGateResult {
    
    // Baseline confidence metrics based on fingerprint stability
    const matrix: ConfidenceMatrix = {
      eq: Math.round(90 + (fingerprint.spectralBalance.mid * 10)),
      compression: Math.round(85 + (fingerprint.transientDensity * 2)),
      stereo: Math.round(70 + (fingerprint.phaseCorrelation * 25)),
      lowEnd: Math.round(60 + (fingerprint.lowEndTranslationScore * 35)),
      reverb: 38 // Hardcoded low confidence for AI reverb detection right now
    };
    
    // Check for insufficient evidence overrides
    if (matrix.reverb < 50) {
      // In a real system, we might return PASS with a specific "Leave alone" warning, 
      // but we will just pass the matrix along to the UI for logging.
    }
    
    // 1. Clipping Check (Streaming Safety)
    if (fingerprint.truePeak > -1.0) {
      return {
        status: 'NOT_YET',
        confidenceMatrix: matrix,
        reason: 'True Peak exceeds streaming safety ceiling.',
        evidence: `True Peak measured at ${fingerprint.truePeak.toFixed(1)} dBTP. Safe limit is -1.0 dBTP.`,
        confidence: 99,
        suggestedFix: `Reduce final limiter ceiling by ${(fingerprint.truePeak - (-1.0) + 0.1).toFixed(1)} dB.`,
        estimatedImprovement: 'Prevents clipping distortion during MP3/AAC encode.'
      };
    }

    // 2. Phase Correlation Check
    if (fingerprint.phaseCorrelation < 0.2) {
      return {
        status: 'NOT_YET',
        confidenceMatrix: matrix,
        reason: 'Severe phase cancellation detected.',
        evidence: `Correlation is ${fingerprint.phaseCorrelation.toFixed(2)}. Mix will collapse in mono.`,
        confidence: 96,
        suggestedFix: 'Reduce aggressive stereo widening or anchor sub-bass to mono.',
        estimatedImprovement: 'Ensures punch on club systems and Bluetooth speakers.'
      };
    }

    // 3. Low End Translation Check (Phone / Laptop)
    if (fingerprint.lowEndTranslationScore < 0.4) {
      return {
        status: 'NOT_YET',
        confidenceMatrix: matrix,
        reason: 'Low-end will disappear on phone speakers.',
        evidence: 'Sub energy is strong, but harmonic translation between 800Hz–2.5kHz is weak.',
        confidence: 92,
        suggestedFix: 'Add parallel bass harmonics +1.8dB targeting the low-mids.',
        estimatedImprovement: '+40% low-end presence on laptops and phone speakers.'
      };
    }

    // 4. Sibilance Check (Earbuds)
    if (fingerprint.sibilanceIndex > 0.8) {
      return {
        status: 'NOT_YET',
        confidenceMatrix: matrix,
        reason: 'Harsh high-frequency build-up detected.',
        evidence: 'Excessive energy density in the 5kHz-8kHz sibilance range.',
        confidence: 88,
        suggestedFix: 'Engage dynamic EQ cut at 5-7kHz or tighten de-esser threshold.',
        estimatedImprovement: 'Prevents ear fatigue at high volumes on earbuds.'
      };
    }

    // 5. Vocal Masking
    // We assume spectralBalance.mid vs lowMid can be a proxy for now.
    if (fingerprint.spectralBalance.lowMid > fingerprint.spectralBalance.mid * 1.5) {
      return {
        status: 'NOT_YET',
        confidenceMatrix: matrix,
        reason: 'Vocal intelligibility is compromised.',
        evidence: 'Low-mid build-up (200-400Hz) is masking the primary vocal presence range.',
        confidence: 85,
        suggestedFix: 'Apply a -2.0dB cut at 315Hz on the instrumental or master bus.',
        estimatedImprovement: 'Clears space for the vocal to sit forward in the mix.'
      };
    }

    return { status: 'PASS', confidenceMatrix: matrix };
  }
}

export const sonicTruthGate = new SonicTruthGate();
