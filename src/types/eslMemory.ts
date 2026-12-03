export interface MemoryEvent {
  id: string;
  projectId: string;
  timestamp: string;
  type: 'approval' | 'rejection' | 'override';
  /**
   * Which agent or surface produced this event.
   *
   * Widened from a three-member union: memory events are recorded from
   * `AIApprovalProposal.source`, which agents populate with their own `name`
   * ('Mix Director', 'Arrangement Director', ...). None of those were members,
   * so no agent-originated event could be typed.
   */
  source: string;
  targetFeature: string; // e.g. "De-esser", "Chorus Arrangement", "Mic Distance Calibration"
  context: string; // e.g. "User rejected de-esser on lead vocal"
}

export interface LearnedPattern {
  id: string;
  category: 'eq' | 'dynamics' | 'arrangement' | 'setup';
  confidence: number; // 0.0 to 1.0
  description: string; // e.g. "You normally end up cutting around 300 Hz."
  ruleKey: string; // Machine readable key for the engine to apply
}

export interface SessionMemoryGraph {
  totalSessions: number;
  genreStats: Record<string, number>;
  decisionHistory: MemoryEvent[];
  learnedPatterns: LearnedPattern[];
}

export interface ProjectSessionMemory {
  localDecisionHistory: MemoryEvent[];
  insightsUsedDuringInit: string[];
}
