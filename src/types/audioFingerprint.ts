/**
 * AudioFingerprint — the objective engineering measurements taken from a mix.
 *
 * This type was imported by nine modules but never declared anywhere, so every
 * consumer failed to compile against it. The shape here is the one the
 * extractor and the engineering-rule consumers already agreed on in practice.
 *
 * Every field is a measurement. Nothing here is a score, a grade, or an opinion.
 */

/**
 * Fractional distribution of energy across five bands. The five values sum to 1.
 * Fractions rather than absolute levels so the balance is comparable between
 * mixes recorded at different levels.
 */
export interface SpectralBalance {
  /** 20-150 Hz */
  low: number;
  /** 150-500 Hz */
  lowMid: number;
  /** 500 Hz - 2 kHz */
  mid: number;
  /** 2-6 kHz */
  highMid: number;
  /** 6 kHz and above */
  high: number;
}

export interface AudioFingerprint {
  /** Integrated loudness, LUFS, gated per ITU-R BS.1770. */
  lufs: number;
  /** Full-programme RMS in dBFS. */
  rms: number;
  /** True peak in dBTP, measured with oversampling. */
  truePeak: number;
  /** Energy distribution across the five analysis bands. */
  spectralBalance: SpectralBalance;
  /**
   * Stereo width, 0-1. 0 is mono; 1 is fully decorrelated channels.
   * Derived from the side/mid energy ratio.
   */
  stereoWidth: number;
  /**
   * Inter-channel correlation, -1 to +1. +1 is mono-compatible, 0 is
   * uncorrelated, negative values indicate phase cancellation in mono.
   */
  phaseCorrelation: number;
  /** Detected transient onsets per second. */
  transientDensity: number;
  /** Fraction of total energy in the 5-10 kHz sibilance region, 0-1. */
  sibilanceIndex: number;
  /**
   * Degree to which loud bands obscure quieter adjacent bands, 0-1.
   * Higher means more spectral masking and a less articulate mix.
   */
  maskingIndicators: number;
  /**
   * How well low-end survives reproduction on small speakers, 0-1. Compares
   * fundamental sub energy against the harmonic content that lets a small
   * driver imply the fundamental it cannot reproduce.
   */
  lowEndTranslationScore: number;
}
