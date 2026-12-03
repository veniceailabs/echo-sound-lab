import { EslAgent, AgentContext, AIApprovalProposal } from '../../types/eslAgents';
import { v4 as uuidv4 } from 'uuid';

export class MixDirector implements EslAgent {
  public name = 'Mix Director';
  public role = 'creative_mix_philosophy';

  async analyze(context: AgentContext): Promise<AIApprovalProposal[]> {
    const { project, studioGraph, globalMemory } = context;
    const proposals: AIApprovalProposal[] = [];

    // Mock processing delay
    await new Promise(resolve => setTimeout(resolve, 800));

    // Rule 1: Memory-based insight
    // Genre lives on the creative contract, not directly on metadata.
    if (globalMemory && globalMemory.genreStats[project.metadata.contract?.genre || 'unknown']) {
      const p = globalMemory.learnedPatterns.find(p => p.category === 'eq');
      if (p && p.confidence > 0.8) {
        proposals.push({
          id: uuidv4(),
          source: this.name,
          type: 'add_plugin',
          confidence: p.confidence,
          priority: 'low',
          timestamp: new Date().toISOString(),
          description: `Based on your history, I recommend a default EQ cut. (${p.description})`,
        });
      }
    }

    // Rule 2: Studio context integration (from Phase 28/29)
    // deskReflectionProximity is 'close' | 'moderate' | 'far' | 'none'. This read
    // `=== 'high'`, which is not a member of that union, so the rule could never
    // fire. 'close' is the high-risk case: the reflection point is near the desk.
    if (studioGraph?.twin?.deskReflectionProximity === 'close') {
      proposals.push({
        id: uuidv4(),
        source: this.name,
        type: 'add_plugin',
        confidence: 0.9,
        priority: 'high',
        timestamp: new Date().toISOString(),
        description: `Your desk reflection risk is high. Adding a dynamic EQ at ~300Hz to compensate for comb filtering.`,
      });
    }

    return proposals;
  }
}

export const mixDirector = new MixDirector();
