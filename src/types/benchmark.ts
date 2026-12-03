import { AudioFingerprint } from '../types';
import { BenchmarkEntry } from '../services/knowledge/benchmarkCorpusRegistry';

export type BenchmarkStatus = 'pass' | 'warning' | 'fail';

export interface BenchmarkRunResult {
  benchmarkName: string;
  status: BenchmarkStatus;
  beforeScore: number;
  afterScore: number;
  delta: number;
  evidence: string;
  recommendation?: string;
}

export interface CorpusBenchmarkRecord {
  entryHash: string;
  genre: string;
  results: BenchmarkRunResult[];
  overallStatus: BenchmarkStatus;
}
