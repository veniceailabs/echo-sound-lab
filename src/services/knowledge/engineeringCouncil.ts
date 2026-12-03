import { AudioFingerprint, CouncilVerdict, SpecialistVerdict } from '../../types';
import { EngineeringRules } from './engineeringRules';

class EngineeringCouncil {

  /**
   * Evaluates the audio fingerprint through 5 distinct deterministic specialists.
   * If >= 3 specialists agree, consensus is reached. Otherwise, the debate is surfaced.
   */
  public evaluate(fingerprint: AudioFingerprint): CouncilVerdict {
    const verdicts: SpecialistVerdict[] = [
      this.getMixVerdict(fingerprint),
      this.getMasteringVerdict(fingerprint),
      this.getRecordingVerdict(fingerprint),
      this.getProducerVerdict(fingerprint),
      this.getListenerVerdict(fingerprint)
    ];

    const agreeingCount = verdicts.filter(v => v.agreeWithConsensus).length;
    const consensusReached = agreeingCount >= 3;

    // The primary recommendation is drawn from the Mix Specialist if they agree with consensus,
    // otherwise fallback to the most confident agreeing specialist.
    let primaryRecommendation = 'Proceed with render.';
    let reason = 'All specialists agree the mix is stable.';
    if (!consensusReached) {
      primaryRecommendation = 'Council debate unresolved. Review specialist feedback.';
      reason = 'Significant disagreement among specialists regarding phase, transients, and balance.';
    } else {
      const bestSpecialist = verdicts.find(v => v.agreeWithConsensus && v.role === 'Mix') 
        || verdicts.find(v => v.agreeWithConsensus);
      if (bestSpecialist) {
        primaryRecommendation = bestSpecialist.recommendation;
        reason = bestSpecialist.evidence;
      }
    }

    // Calculate Engineering Index deterministically based on physical audio traits
    const engineeringIndex = {
      recordingQuality: Math.round(100 - (fingerprint.sibilanceIndex * 30)),
      vocalIntelligibility: Math.round(100 - (fingerprint.maskingIndicators * 40)),
      translation: Math.round(fingerprint.lowEndTranslationScore * 100),
      stereoIntegrity: Math.round(fingerprint.phaseCorrelation * 100),
      dynamics: Math.round(Math.min(100, fingerprint.transientDensity * 20)),
      lowEndControl: Math.round((1 - Math.abs(fingerprint.spectralBalance.low - 0.25)) * 100),
      masterReadiness: fingerprint.truePeak > -1.0 ? 60 : 98
    };

    return {
      consensusReached,
      verdicts,
      primaryRecommendation,
      reason,
      engineeringIndex
    };
  }

  private getMixVerdict(fp: AudioFingerprint): SpecialistVerdict {
    const isMasked = fp.spectralBalance.lowMid > fp.spectralBalance.mid * EngineeringRules.MIX.maskingRatioThreshold;
    return {
      role: 'Mix',
      confidence: 94,
      evidence: isMasked ? 'Vocal presence is masked by 200-400Hz build-up.' : 'Frequency balance is stable.',
      recommendation: isMasked ? 'Cut 315Hz by 2dB to clear vocal space.' : 'Mix balance approved.',
      agreeWithConsensus: !isMasked,
      riskIfIgnored: 'Vocals will be buried in the mix.'
    };
  }

  private getMasteringVerdict(fp: AudioFingerprint): SpecialistVerdict {
    const isClipping = fp.truePeak > EngineeringRules.MASTERING.maxTruePeak;
    return {
      role: 'Mastering',
      confidence: 99,
      evidence: isClipping ? `True peak at ${fp.truePeak.toFixed(1)} dBTP exceeds ${EngineeringRules.MASTERING.maxTruePeak.toFixed(1)} streaming limit.` : 'True peak is safe.',
      recommendation: isClipping ? `Reduce limiter ceiling to ${EngineeringRules.MASTERING.maxTruePeak.toFixed(1)} dBTP.` : 'Loudness and translation approved.',
      agreeWithConsensus: !isClipping,
      riskIfIgnored: 'Distortion during streaming encode.'
    };
  }

  private getRecordingVerdict(fp: AudioFingerprint): SpecialistVerdict {
    const isHarsh = fp.sibilanceIndex > EngineeringRules.RECORDING.sibilanceThreshold;
    return {
      role: 'Recording',
      confidence: 88,
      evidence: isHarsh ? 'Harsh 5-8kHz capsule distortion detected.' : 'Source recording is clean.',
      recommendation: isHarsh ? 'This is mic distortion, not mix imbalance. De-ess heavily.' : 'Source approved.',
      agreeWithConsensus: !isHarsh,
      riskIfIgnored: 'High frequencies will cause ear pain on earbuds.'
    };
  }

  private getProducerVerdict(fp: AudioFingerprint): SpecialistVerdict {
    const lacksTransients = fp.transientDensity < EngineeringRules.PERCEPTION.minTransientDensity;
    return {
      role: 'Producer',
      confidence: 75,
      evidence: lacksTransients ? 'Mix lacks rhythmic energy and bounce.' : 'Transient density drives the groove well.',
      recommendation: lacksTransients ? 'Ease up on the bus compression to let transients breathe.' : 'Energy approved.',
      agreeWithConsensus: !lacksTransients,
      riskIfIgnored: 'The track will sound flat and lifeless.'
    };
  }

  private getListenerVerdict(fp: AudioFingerprint): SpecialistVerdict {
    const isFatiguing = fp.sibilanceIndex > EngineeringRules.PERCEPTION.fatigueSibilanceMin && (fp.spectralBalance.highMid + fp.spectralBalance.high) > EngineeringRules.PERCEPTION.fatigueHighEnergyMax;
    return {
      role: 'Listener',
      confidence: 82,
      evidence: isFatiguing ? 'High-end energy is exhausting at high volumes.' : 'Mix is pleasant and clear.',
      recommendation: isFatiguing ? 'Roll off highs to prevent ear fatigue.' : 'Vibe approved.',
      agreeWithConsensus: !isFatiguing,
      riskIfIgnored: 'Listeners will skip the song before it finishes due to fatigue.'
    };
  }
}

export const engineeringCouncil = new EngineeringCouncil();
