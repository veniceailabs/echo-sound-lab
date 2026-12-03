export type GraphNodeType = 
  | 'CorpusRecord'
  | 'SourceProfile'
  | 'AudioFingerprint'
  | 'DSPMove'
  | 'BenchmarkOutcome'
  | 'BlindVoteOutcome'
  | 'EngineeringRuleCandidate';

export type GraphEdgeType = 
  | 'HAS_SOURCE_PROFILE'
  | 'HAS_FINGERPRINT'
  | 'APPLIED_MOVE'
  | 'PRODUCED_BENCHMARK_DELTA'
  | 'RECEIVED_BLIND_VOTE'
  | 'SUPPORTS_RULE'
  | 'CONTRADICTS_RULE';

export type RuleStatus = 'research' | 'candidate';

export interface GraphNode {
  id: string;
  type: GraphNodeType;
  data: any;
}

export interface GraphEdge {
  id: string;
  sourceId: string;
  targetId: string;
  type: GraphEdgeType;
  metadata?: any;
}

export interface EngineeringRuleCandidateData {
  description: string;
  genreContext?: string;
  problemContext?: string;
  supportCount: number;
  contradictionCount: number;
  confidence: number;
  evidenceSummary: string;
  status: RuleStatus;
}
