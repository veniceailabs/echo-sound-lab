import { ESLProject } from './eslSession';
import { StudioGraph } from './eslStudio';
import { SessionMemoryGraph } from './eslMemory';

export interface AIApprovalProposal {
  id: string;
  source: string; // e.g. 'Arrangement Director', 'Mix Director', 'Engineering Council'
  type: 'edit_region' | 'add_plugin' | 'add_automation' | 'structural_change' | 'setup_recommendation';
  description: string;
  targetId?: string; // e.g. regionId or trackId
  proposedState?: any; // The delta or new state
  timestamp: string;
  confidence: number;
  priority: 'low' | 'medium' | 'high' | 'critical';
}

export interface AgentContext {
  project: ESLProject;
  studioGraph?: StudioGraph;
  globalMemory?: SessionMemoryGraph;
}

export interface EslAgent {
  name: string;
  role: string;
  analyze(context: AgentContext): Promise<AIApprovalProposal[]>;
}

export interface LiveTelemetry {
  peakDb: number;
  rmsDb: number;
  isClipping: boolean;
  isSilent: boolean;
  timestamp: number;
}

export interface CoachingEvent {
  id: string;
  timestamp: number;
  message: string;
  type: 'level' | 'room' | 'distance' | 'performance';
  severity: 'info' | 'warning' | 'critical';
}
