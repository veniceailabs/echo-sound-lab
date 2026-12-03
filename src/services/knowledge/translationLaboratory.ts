import { AudioFingerprint } from '../../types';

export interface TranslationScores {
  phone: number;  // 0 to 1
  car: number;
  club: number;
  tv: number;
  laptop: number;
}

class TranslationLaboratory {
  
  /**
   * Evaluates an audio fingerprint across 5 real-world playback targets.
   * Returns a score for each target, representing how well the mix translates.
   */
  public evaluateTranslation(fingerprint: AudioFingerprint): TranslationScores {
    // 1. Phone Speaker (Requires harmonic saturation in the upper-midrange to hear bass)
    // We look at spectral balance between lowMid and highMid.
    const phoneScore = this.calculatePhoneScore(fingerprint);

    // 2. Car Stereo (Requires strong sub/low-mid balance and mono correlation)
    const carScore = this.calculateCarScore(fingerprint);

    // 3. Club System (Requires safe true peak, strong transient density, and mono low-end)
    const clubScore = this.calculateClubScore(fingerprint);

    // 4. TV Broadcast (Requires vocal intelligibility and no masking)
    const tvScore = this.calculateTvScore(fingerprint);

    // 5. Laptop Speakers (Requires midrange clarity and 150-300Hz audibility)
    const laptopScore = this.calculateLaptopScore(fingerprint);

    return {
      phone: phoneScore,
      car: carScore,
      club: clubScore,
      tv: tvScore,
      laptop: laptopScore
    };
  }

  private calculatePhoneScore(fp: AudioFingerprint): number {
    // Punish weak upper-mids or extreme low-end reliance
    const base = fp.lowEndTranslationScore;
    const harmonicPresence = fp.spectralBalance.highMid * 1.5;
    return Math.min(1.0, Math.max(0.1, (base * 0.4) + (harmonicPresence * 0.6)));
  }

  private calculateCarScore(fp: AudioFingerprint): number {
    // Punish phase cancellation (stereo width over-extension)
    const phasePenalty = fp.phaseCorrelation < 0.5 ? 0.3 : 0;
    const lowEndStability = (fp.spectralBalance.low + fp.spectralBalance.lowMid) / 2;
    return Math.min(1.0, Math.max(0.1, lowEndStability * 2.5 - phasePenalty));
  }

  private calculateClubScore(fp: AudioFingerprint): number {
    // Club needs safe peaks, high correlation, and transients
    const peakPenalty = fp.truePeak > -0.5 ? 0.4 : 0;
    const correlationScore = fp.phaseCorrelation > 0.8 ? 1.0 : fp.phaseCorrelation;
    const transientScore = Math.min(1.0, fp.transientDensity / 6.0); // Normalize around 6 hits/sec
    return Math.min(1.0, Math.max(0.1, ((correlationScore + transientScore) / 2) - peakPenalty));
  }

  private calculateTvScore(fp: AudioFingerprint): number {
    // TV needs high intelligibility (mid > lowMid) and low sibilance
    const maskingRatio = fp.spectralBalance.mid / Math.max(0.01, fp.spectralBalance.lowMid);
    const maskingScore = Math.min(1.0, maskingRatio / 1.5);
    const sibilancePenalty = fp.sibilanceIndex > 0.6 ? (fp.sibilanceIndex - 0.6) : 0;
    return Math.min(1.0, Math.max(0.1, maskingScore - sibilancePenalty));
  }

  private calculateLaptopScore(fp: AudioFingerprint): number {
    // Laptop needs low-mids (150-300Hz) more than subs
    const audibilityScore = fp.spectralBalance.lowMid * 2.0;
    return Math.min(1.0, Math.max(0.1, audibilityScore));
  }
}

export const translationLaboratory = new TranslationLaboratory();
