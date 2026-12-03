import { SessionMemoryGraph, MemoryEvent, LearnedPattern } from '../../types/eslMemory';
import { ESLProject } from '../../types/eslSession';
import { AIApprovalProposal } from '../../types/eslAgents';
import { globalEventBus } from '../EventBus';
import { v4 as uuidv4 } from 'uuid';

/** Payload for the ai_proposal:* events. */
interface ProposalEventPayload {
  proposal: AIApprovalProposal;
  projectId?: string;
}

export class SessionMemoryEngine {
  private static instance: SessionMemoryEngine;
  private memoryGraph: SessionMemoryGraph;

  private constructor() {
    this.memoryGraph = this.loadMemory();
    
    // Listen for AI proposal decisions
    globalEventBus.on('ai_proposal:approved', this.handleApproval.bind(this));
    globalEventBus.on('ai_proposal:rejected', this.handleRejection.bind(this));
  }

  static getInstance(): SessionMemoryEngine {
    if (!SessionMemoryEngine.instance) {
      SessionMemoryEngine.instance = new SessionMemoryEngine();
    }
    return SessionMemoryEngine.instance;
  }

  private loadMemory(): SessionMemoryGraph {
    const stored = localStorage.getItem('esl_global_memory');
    if (stored) {
      try {
        return JSON.parse(stored);
      } catch (e) {
        console.warn('Failed to parse global memory');
      }
    }
    return {
      totalSessions: 142, // Mocking the "143rd hip-hop project" concept
      genreStats: { 'hip-hop': 142 },
      decisionHistory: [],
      learnedPatterns: [
        {
          id: 'lp_1',
          category: 'eq',
          confidence: 0.85,
          description: "You normally end up cutting around 300 Hz.",
          ruleKey: 'eq_cut_300hz'
        },
        {
          id: 'lp_2',
          category: 'arrangement',
          confidence: 0.92,
          description: "You always reject heavy Auto-Tune on ad-libs.",
          ruleKey: 'reject_heavy_autotune_adlibs'
        }
      ]
    };
  }

  private saveMemory() {
    localStorage.setItem('esl_global_memory', JSON.stringify(this.memoryGraph));
    globalEventBus.emit('memory:updated', this.memoryGraph);
  }

  // The event bus delivers one payload, so the proposal and project id arrive
  // together rather than as separate arguments.
  private handleApproval({ proposal, projectId }: ProposalEventPayload) {
    this.recordEvent({
      id: uuidv4(),
      projectId,
      timestamp: new Date().toISOString(),
      type: 'approval',
      source: proposal.source,
      targetFeature: proposal.type,
      context: `Approved: ${proposal.description}`
    });
  }

  private handleRejection({ proposal, projectId }: ProposalEventPayload) {
    this.recordEvent({
      id: uuidv4(),
      projectId,
      timestamp: new Date().toISOString(),
      type: 'rejection',
      source: proposal.source,
      targetFeature: proposal.type,
      context: `Rejected: ${proposal.description}`
    });
  }

  public recordEvent(event: MemoryEvent) {
    this.memoryGraph.decisionHistory.push(event);
    this.analyzePatterns();
    this.saveMemory();
  }

  public registerNewSession(genre: string) {
    this.memoryGraph.totalSessions++;
    this.memoryGraph.genreStats[genre] = (this.memoryGraph.genreStats[genre] || 0) + 1;
    this.saveMemory();
  }

  public generateInitializationInsights(genre: string): string[] {
    const count = this.memoryGraph.genreStats[genre] || 0;
    const insights: string[] = [];

    insights.push(`This is your ${count + 1}${this.getOrdinalSuffix(count + 1)} ${genre} project.`);
    
    if (count > 0) {
      insights.push(`Based on your previous ${count} songs...`);
      // Pull high confidence patterns
      const relevantPatterns = this.memoryGraph.learnedPatterns
        .filter(p => p.confidence > 0.7)
        .slice(0, 3); // Max 3
        
      relevantPatterns.forEach(p => {
        insights.push(p.description);
      });
      
      if (relevantPatterns.length > 0) {
        insights.push("Want me to initialize the session the way you typically finish it?");
      }
    }

    return insights;
  }

  public getGlobalMemory(): SessionMemoryGraph {
    return { ...this.memoryGraph };
  }

  private analyzePatterns() {
    // In a real app, this would run heuristics on `decisionHistory` to find new LearnedPatterns.
    // E.g., if there are 3 rejections of "De-Esser" in a row, add a pattern.
  }

  private getOrdinalSuffix(n: number): string {
    const s = ["th", "st", "nd", "rd"];
    const v = n % 100;
    return s[(v - 20) % 10] || s[v] || s[0];
  }
}

export const sessionMemoryEngine = SessionMemoryEngine.getInstance();
