import { AudioFingerprint } from '../../types';
import { BenchmarkRunResult, BenchmarkStatus } from '../../types/benchmark';
import { EngineeringRules } from './engineeringRules';

export class ObjectiveBenchmarkSuite {
  
  static evaluate(before: AudioFingerprint, after: AudioFingerprint): BenchmarkRunResult[] {
    return [
      this.evaluateTruePeakSafety(before, after),
      this.evaluateTranslationImprovement(before, after),
      this.evaluateStereoIntegrityRegression(before, after),
      this.evaluateCrestFactorCollapse(before, after),
      this.evaluateIntelligibility(before, after)
    ];
  }

  private static evaluateTruePeakSafety(before: AudioFingerprint, after: AudioFingerprint): BenchmarkRunResult {
    const isSafe = after.truePeak <= EngineeringRules.MASTERING.maxTruePeak;
    const delta = after.truePeak - before.truePeak;
    let status: BenchmarkStatus = 'pass';
    if (!isSafe) status = 'fail';

    return {
      benchmarkName: 'True Peak Safety',
      status,
      beforeScore: before.truePeak,
      afterScore: after.truePeak,
      delta,
      evidence: isSafe ? 'Remains within streaming limits.' : `Exceeds streaming limit of ${EngineeringRules.MASTERING.maxTruePeak} dBTP.`,
      recommendation: isSafe ? undefined : 'Reduce limiter ceiling.'
    };
  }

  private static evaluateTranslationImprovement(before: AudioFingerprint, after: AudioFingerprint): BenchmarkRunResult {
    const delta = after.lowEndTranslationScore - before.lowEndTranslationScore;
    let status: BenchmarkStatus = 'pass';
    if (delta < 0) status = 'fail'; // Regression
    else if (delta === 0 && before.lowEndTranslationScore < 0.8) status = 'warning'; // No improvement on a weak mix

    return {
      benchmarkName: 'Translation Improvement',
      status,
      beforeScore: before.lowEndTranslationScore,
      afterScore: after.lowEndTranslationScore,
      delta,
      evidence: delta > 0 ? 'Low-end predictability improved.' : (delta < 0 ? 'Translation degraded post-processing.' : 'Translation unchanged.'),
      recommendation: delta < 0 ? 'Check for phase cancellation or low-end buildup.' : undefined
    };
  }

  private static evaluateStereoIntegrityRegression(before: AudioFingerprint, after: AudioFingerprint): BenchmarkRunResult {
    const delta = after.phaseCorrelation - before.phaseCorrelation;
    let status: BenchmarkStatus = 'pass';
    if (after.phaseCorrelation < 0.5 && before.phaseCorrelation >= 0.5) status = 'fail'; // Collapsed to out-of-phase
    else if (delta < -0.2) status = 'warning'; // Significant widening risk

    return {
      benchmarkName: 'Stereo Integrity Regression',
      status,
      beforeScore: before.phaseCorrelation,
      afterScore: after.phaseCorrelation,
      delta,
      evidence: status === 'fail' ? 'Phase correlation collapsed to negative territory.' : 'Phase relationships preserved.',
      recommendation: status === 'fail' ? 'Reduce stereo widening immediately.' : undefined
    };
  }

  private static evaluateCrestFactorCollapse(before: AudioFingerprint, after: AudioFingerprint): BenchmarkRunResult {
    const beforeCrest = before.truePeak - before.rms;
    const afterCrest = after.truePeak - after.rms;
    const delta = afterCrest - beforeCrest;
    
    let status: BenchmarkStatus = 'pass';
    if (afterCrest < 4.0) status = 'fail'; // Brick-walled
    else if (delta < -6.0) status = 'warning'; // Heavy compression

    return {
      benchmarkName: 'Crest Factor Collapse',
      status,
      beforeScore: beforeCrest,
      afterScore: afterCrest,
      delta,
      evidence: status === 'fail' ? 'Mix dynamics completely collapsed.' : 'Dynamic range preserved safely.',
      recommendation: status === 'fail' ? 'Reduce macro compression and limiting.' : undefined
    };
  }

  private static evaluateIntelligibility(before: AudioFingerprint, after: AudioFingerprint): BenchmarkRunResult {
    const beforeIntell = 1.0 - before.maskingIndicators;
    const afterIntell = 1.0 - after.maskingIndicators;
    const delta = afterIntell - beforeIntell;
    
    let status: BenchmarkStatus = 'pass';
    if (delta < 0) status = 'fail'; // Made masking worse
    else if (delta === 0 && before.maskingIndicators > 0.5) status = 'warning'; // Failed to fix severe masking

    return {
      benchmarkName: 'Vocal Intelligibility',
      status,
      beforeScore: beforeIntell,
      afterScore: afterIntell,
      delta,
      evidence: delta > 0 ? 'Masking reduced, clarity improved.' : (delta < 0 ? 'Processing increased vocal masking.' : 'Intelligibility unchanged.'),
      recommendation: delta < 0 ? 'Verify low-mid compression or EQ boosts.' : undefined
    };
  }
}
