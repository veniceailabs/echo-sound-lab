import { describe, it, expect } from 'vitest';
import { ObjectiveBenchmarkSuite } from '../services/knowledge/objectiveBenchmarkSuite';
import { CorpusBenchmarkRunner } from '../services/knowledge/corpusBenchmarkRunner';
import { AudioFingerprint } from '../types';

describe('Phase 17: Objective Benchmark Suite', () => {

  const baseBefore: AudioFingerprint = {
    lufs: -18,
    rms: -20,
    truePeak: -0.5,
    spectralBalance: { low: 0.3, lowMid: 0.4, mid: 0.2, highMid: 0.1, high: 0.1 },
    stereoWidth: 0.8,
    phaseCorrelation: 0.8,
    transientDensity: 3.5,
    sibilanceIndex: 0.5,
    maskingIndicators: 0.6,
    lowEndTranslationScore: 0.5
  };

  it('detects true peak failures correctly', () => {
    const after = { ...baseBefore, truePeak: -0.5 }; // Still failing > -1.0
    const results = ObjectiveBenchmarkSuite.evaluate(baseBefore, after);
    const tpResult = results.find(r => r.benchmarkName === 'True Peak Safety');
    expect(tpResult?.status).toBe('fail');
    expect(tpResult?.recommendation).toBeDefined();
  });

  it('detects crest factor collapse', () => {
    // base crest: -0.5 - (-20) = 19.5
    // brickwalled crest: -1.0 - (-4.0) = 3.0 (Fails < 4.0)
    const after = { ...baseBefore, truePeak: -1.0, rms: -4.0 }; 
    const results = ObjectiveBenchmarkSuite.evaluate(baseBefore, after);
    const cfResult = results.find(r => r.benchmarkName === 'Crest Factor Collapse');
    expect(cfResult?.status).toBe('fail');
    expect(cfResult?.evidence).toContain('collapsed');
  });

  it('detects translation improvement correctly', () => {
    const after = { ...baseBefore, lowEndTranslationScore: 0.9 }; // Improved from 0.5
    const results = ObjectiveBenchmarkSuite.evaluate(baseBefore, after);
    const transResult = results.find(r => r.benchmarkName === 'Translation Improvement');
    expect(transResult?.status).toBe('pass');
    expect(transResult?.delta).toBeCloseTo(0.4);
  });

  it('detects stereo regression correctly', () => {
    const after = { ...baseBefore, phaseCorrelation: 0.4 }; // Collapsed from 0.8 to 0.4
    const results = ObjectiveBenchmarkSuite.evaluate(baseBefore, after);
    const stereoResult = results.find(r => r.benchmarkName === 'Stereo Integrity Regression');
    expect(stereoResult?.status).toBe('fail');
  });

});

describe('Phase 17: Corpus Benchmark Runner', () => {
  it('processes only accepted entries and injects genre-specific regressions', () => {
    const records = CorpusBenchmarkRunner.runFixtureCorpus();
    
    // Fixture corpus has 9 items, 1 rejected. So 8 processed.
    expect(records.length).toBe(8);

    // Rock mix should fail due to crest factor regression injected in runner
    const rockMix = records.find(r => r.genre === 'Rock');
    expect(rockMix).toBeDefined();
    expect(rockMix?.overallStatus).toBe('fail');
    
    // Hip Hop mix should have a warning due to stereo regression injected in runner
    const hipHopMix = records.find(r => r.genre === 'Hip Hop');
    expect(hipHopMix).toBeDefined();
    expect(hipHopMix?.overallStatus).toBe('warning');
    
    // Pop mix (accepted one, not the rejected one) should pass cleanly
    const popMix = records.find(r => r.genre === 'Pop');
    expect(popMix).toBeDefined();
    expect(popMix?.overallStatus).toBe('pass');
  });
});
