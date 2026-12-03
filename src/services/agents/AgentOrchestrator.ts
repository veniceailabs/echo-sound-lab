import { AgentContext, EslAgent, AIApprovalProposal } from '../../types/eslAgents';
import { globalEventBus } from '../EventBus';
import { v4 as uuidv4 } from 'uuid';
import { arrangementDirector } from './ArrangementDirector';
import { mixDirector } from './MixDirector';
import { regionAnalysisService } from '../session/RegionAnalysisService';
import { liveRecordingAssistant } from './LiveRecordingAssistant';

export class AgentOrchestrator {
  private static instance: AgentOrchestrator;
  private agents: EslAgent[] = [];

  private constructor() {
    this.registerAgent(arrangementDirector);
    this.registerAgent(mixDirector);
    this.registerAgent(regionAnalysisService);
    this.registerAgent(liveRecordingAssistant);
  }

  static getInstance(): AgentOrchestrator {
    if (!AgentOrchestrator.instance) {
      AgentOrchestrator.instance = new AgentOrchestrator();
    }
    return AgentOrchestrator.instance;
  }

  public registerAgent(agent: EslAgent) {
    if (!this.agents.find(a => a.name === agent.name)) {
      this.agents.push(agent);
    }
  }

  public getAgents(): EslAgent[] {
    return this.agents;
  }

  public async runAnalysisCycle(context: AgentContext): Promise<void> {
    console.log('[AgentOrchestrator] Starting analysis cycle...');
    const allProposals: AIApprovalProposal[] = [];

    // Run agents in parallel
    const agentPromises = this.agents.map(agent => {
      console.log(`[AgentOrchestrator] Running ${agent.name}...`);
      return agent.analyze(context).catch(err => {
        console.error(`[AgentOrchestrator] Agent ${agent.name} failed:`, err);
        return [] as AIApprovalProposal[];
      });
    });

    const results = await Promise.all(agentPromises);
    results.forEach(proposals => allProposals.push(...proposals));

    // Simple deduplication and contract enforcement
    const filteredProposals = this.filterProposals(allProposals, context);

    // Update project state
    if (context.project) {
      context.project.approvalQueue = [
        ...(context.project.approvalQueue || []),
        ...filteredProposals
      ];
      
      globalEventBus.emit('orchestrator:cycle_complete', {
        // `id` is not yet populated by every session write path; fall back to the
        // song name so the event always identifies something rather than emitting
        // `undefined`.
        projectId: context.project.metadata.id ?? context.project.metadata.songName,
        newProposals: filteredProposals.length
      });
      globalEventBus.emit('studio:stateChanged', context.project); // assuming global trigger
    }
  }

  private filterProposals(proposals: AIApprovalProposal[], context: AgentContext): AIApprovalProposal[] {
    const validProposals: AIApprovalProposal[] = [];
    const nonNegotiables = context.project.metadata.contract?.nonNegotiables || [];
    const contractText = nonNegotiables.map(n => n.toLowerCase());

    for (const p of proposals) {
      let isConflicting = false;
      
      // Intent Engine / Contract Enforcement (very basic v0)
      if (contractText.some(t => t.includes('distortion') || t.includes('saturation')) && p.description.toLowerCase().includes('de-esser')) {
        // Just an example rule, real engine would be an LLM or complex heuristic graph
        console.log(`[AgentOrchestrator] Rejected proposal from ${p.source} due to contract conflict: ${p.description}`);
        isConflicting = true;
      }

      if (!isConflicting) {
        // Tag with a new ID if it doesn't have one
        if (!p.id) p.id = uuidv4();
        validProposals.push(p);
      }
    }

    return validProposals;
  }
}

export const agentOrchestrator = AgentOrchestrator.getInstance();
