import { AudioFingerprint, SourceProfile } from '../../types';

class SourceAwarenessEngine {

  /**
   * Analyzes an AudioBuffer and its fingerprint to determine the recording environment
   * and the dominant instrumentation, bypassing the need to ask "What genre is this?"
   */
  public analyzeSource(buffer: AudioBuffer, fp: AudioFingerprint): SourceProfile {
    // In reality, this would use an ML classification pass or distinct spectral peak analysis.
    
    // Simulate Mic Profiling
    const micType = this.guessMicType(fp);
    
    // Simulate Room Profiling
    const roomType = this.guessRoomType(fp);
    
    // Simulate Instrumentation Classification
    const primaryInstrumentation = this.guessInstrumentation(fp);
    
    // Detect Anomalies (e.g. resonances, phase issues from recording)
    const detectedAnomalies = [];
    if (roomType === 'Closet') detectedAnomalies.push('7 dB room resonance at 315Hz');
    if (micType === 'iPhone') detectedAnomalies.push('Severe low-end roll-off below 150Hz');
    if (fp.sibilanceIndex > 0.7) detectedAnomalies.push('Capsule distortion in 5-8kHz range');

    return {
      micType,
      roomType,
      primaryInstrumentation,
      detectedAnomalies
    };
  }

  private guessMicType(fp: AudioFingerprint): SourceProfile['micType'] {
    if (fp.spectralBalance.high > 0.4) return 'C214'; // Bright condenser
    if (fp.spectralBalance.mid > 0.4 && fp.spectralBalance.high < 0.2) return 'SM7B'; // Dynamic, dark
    if (fp.lowEndTranslationScore < 0.1 && fp.spectralBalance.low < 0.1) return 'iPhone'; // No sub
    return 'U87'; // Default high quality
  }

  private guessRoomType(fp: AudioFingerprint): SourceProfile['roomType'] {
    if (fp.phaseCorrelation < 0.4) return 'Hall'; // Lots of diffuse reflections
    if (fp.spectralBalance.lowMid > 0.5) return 'Closet'; // Boxy build-up
    if (fp.spectralBalance.low > 0.3 && fp.spectralBalance.high < 0.2) return 'Bedroom'; // Untreated bass build-up
    return 'Treated';
  }

  private guessInstrumentation(fp: AudioFingerprint): SourceProfile['primaryInstrumentation'] {
    const instruments: SourceProfile['primaryInstrumentation'] = [];
    
    if (fp.spectralBalance.low > 0.4) instruments.push('808');
    if (fp.transientDensity > 5) instruments.push('LiveDrums');
    if (fp.spectralBalance.mid > 0.4) instruments.push('Vocal');
    
    if (instruments.length === 0) instruments.push('Synth');
    
    return instruments;
  }
}

export const sourceAwarenessEngine = new SourceAwarenessEngine();
