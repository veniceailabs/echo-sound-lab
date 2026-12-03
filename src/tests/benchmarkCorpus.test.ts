import { describe, it, expect } from 'vitest';
import { CorpusValidationGate } from '../services/knowledge/corpusValidationGate';
import { BenchmarkEntry } from '../services/knowledge/benchmarkCorpusRegistry';
import { fixtureCorpus } from '../services/knowledge/fixtureCorpus';

describe('Phase 16: Benchmark Corpus Registry & Validation Gate', () => {

  it('rejects entries with unclear or commercial licenses', () => {
    const invalidLicenseEntry: BenchmarkEntry = {
      filePath: 'test/path.wav',
      source: 'royalty_free_pack',
      licenseType: 'copyrighted_commercial', // Not allowed
      usageRights: ['machine_learning'],
      genre: 'Pop',
      bpm: 120,
      key: 'C'
    };

    const result = CorpusValidationGate.evaluateEntry(invalidLicenseEntry);
    expect(result.permissionStatus).toBe('rejected');
    expect(result.rejectionReason).toContain('Unclear or commercial license');
  });

  it('rejects entries without explicit usage rights', () => {
    const noRightsEntry: BenchmarkEntry = {
      filePath: 'test/path.wav',
      source: 'royalty_free_pack',
      licenseType: 'commercial_royalty_free',
      usageRights: [], // Missing rights
      genre: 'Pop',
      bpm: 120,
      key: 'C'
    };

    const result = CorpusValidationGate.evaluateEntry(noRightsEntry);
    expect(result.permissionStatus).toBe('rejected');
    expect(result.rejectionReason).toContain('Missing usage rights');
  });

  it('rejects missing core metadata', () => {
    const missingMeta: any = {
      // Missing filePath
      source: 'royalty_free_pack',
      licenseType: 'commercial_royalty_free',
      usageRights: ['machine_learning'],
      genre: 'Pop',
      bpm: 120,
      key: 'C'
    };

    const result = CorpusValidationGate.evaluateEntry(missingMeta as BenchmarkEntry);
    expect(result.permissionStatus).toBe('rejected');
    expect(result.rejectionReason).toContain('Missing core metadata');
  });

  it('generates a deterministic hash based on metadata', () => {
    const validEntry: BenchmarkEntry = {
      filePath: 'test/path.wav',
      source: 'royalty_free_pack',
      licenseType: 'commercial_royalty_free',
      usageRights: ['machine_learning'],
      genre: 'Pop',
      bpm: 120,
      key: 'C'
    };

    const result1 = CorpusValidationGate.evaluateEntry(validEntry);
    const result2 = CorpusValidationGate.evaluateEntry(validEntry);
    
    expect(result1.permissionStatus).toBe('accepted');
    expect(result1.hash).toBeDefined();
    expect(result1.hash).toBe(result2.hash);
    expect(result1.hash?.startsWith('esl_hash_')).toBe(true);
  });

  it('processes the fixture corpus with correct acceptance/rejection counts', () => {
    const processed = fixtureCorpus.map(entry => CorpusValidationGate.evaluateEntry(entry));
    
    const accepted = processed.filter(e => e.permissionStatus === 'accepted');
    const rejected = processed.filter(e => e.permissionStatus === 'rejected');
    
    // There are 9 items in the fixture. 1 is intentionally invalid (index 8).
    expect(processed.length).toBe(9);
    expect(accepted.length).toBe(8);
    expect(rejected.length).toBe(1);
    expect(rejected[0].filePath).toBe('datasets/raw/mixes/mix_pop_03.wav');
  });
});
