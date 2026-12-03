import { CorpusValidationGate } from './corpusValidationGate';
import { fixtureCorpus } from './fixtureCorpus';
import { AudioFingerprint } from '../../types';
import { CorpusBenchmarkRecord } from '../../types/benchmark';
import { ObjectiveBenchmarkSuite } from './objectiveBenchmarkSuite';

export class CorpusBenchmarkRunner {
  
  static runFixtureCorpus(): CorpusBenchmarkRecord[] {
    const validEntries = fixtureCorpus
      .map(entry => CorpusValidationGate.evaluateEntry(entry))
      .filter(entry => entry.permissionStatus === 'accepted');

    return validEntries.map(entry => {
      // For Phase 17, we mock the before/after physical fingerprints since we aren't loading actual audio files yet.
      const before: AudioFingerprint = this.generateMockFingerprint(entry.genre, 'before');
      const after: AudioFingerprint = this.generateMockFingerprint(entry.genre, 'after');
      
      const results = ObjectiveBenchmarkSuite.evaluate(before, after);
      
      const hasFail = results.some(r => r.status === 'fail');
      const hasWarning = results.some(r => r.status === 'warning');
      const overallStatus = hasFail ? 'fail' : (hasWarning ? 'warning' : 'pass');

      return {
        entryHash: entry.hash!,
        genre: entry.genre,
        results,
        overallStatus
      };
    });
  }

  private static generateMockFingerprint(genre: string, state: 'before' | 'after'): AudioFingerprint {
    // Generate an illustrative fingerprint. The 'after' state generally improves, 
    // but we can inject regressions for testing based on genre.
    const isRock = genre === 'Rock';
    const isHipHop = genre === 'Hip Hop';
    
    const before: AudioFingerprint = {
      lufs: -18,
      rms: -20,
      truePeak: -0.5, // Fails streaming limits
      spectralBalance: { low: 0.3, lowMid: 0.4, mid: 0.2, highMid: 0.1, high: 0.1 },
      stereoWidth: 0.8,
      phaseCorrelation: 0.8,
      transientDensity: 3.5,
      sibilanceIndex: 0.5,
      maskingIndicators: 0.6,
      lowEndTranslationScore: 0.5
    };

    if (state === 'before') return before;

    // 'After' state applies "Virtual Engineer" processing
    const after = { ...before };
    after.truePeak = -1.0; // Fixed clipping
    after.lufs = -14;
    after.rms = -16;
    after.lowEndTranslationScore = 0.9; // Improved translation
    after.maskingIndicators = 0.2; // Improved intelligibility
    
    // Inject regressions based on genre to prove the benchmark suite works
    if (isRock) {
      after.rms = -3.5; // Over-compressed
      after.truePeak = -1.0; 
      // Crest factor = 2.5 (Fails crest factor)
    }
    
    if (isHipHop) {
      after.phaseCorrelation = 0.55; // Collapsed stereo integrity (Warning)
    }

    return after;
  }
}
