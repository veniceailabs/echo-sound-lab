import { EslAgent, AgentContext, AIApprovalProposal } from '../../types/eslAgents';
import { TimelineRegion } from '../../types';
import { v4 as uuidv4 } from 'uuid';

export class ArrangementDirector implements EslAgent {
  public name = 'Arrangement Director';
  public role = 'song_structure_and_pacing';

  async analyze(context: AgentContext): Promise<AIApprovalProposal[]> {
    const { project } = context;
    const proposals: AIApprovalProposal[] = [];

    // Mock processing delay
    await new Promise(resolve => setTimeout(resolve, 1000));

    // Flatten all regions across tracks for structural analysis
    const allRegions: TimelineRegion[] = [];
    for (const track of project.tracks) {
      for (const lane of track.lanes) {
        allRegions.push(...lane.regions);
      }
    }

    if (allRegions.length === 0) return proposals;

    // Rule 1: First region starts too late
    // TimelineRegion's field is `startSample`. `startPosition` does not exist, so
    // this produced NaN and the rule below could never fire.
    const earliestStart = Math.min(...allRegions.map(r => r.startSample));
    if (earliestStart > 200000) {
      proposals.push({
        id: uuidv4(),
        source: this.name,
        type: 'structural_change',
        confidence: 0.85,
        priority: 'medium',
        timestamp: new Date().toISOString(),
        description: `Intro feels slightly long (${(earliestStart / 44100).toFixed(1)}s). Consider trimming the dead space before the first downbeat.`,
      });
    }

    // Rule 2: Too many regions overlapping (crowded arrangement)
    if (allRegions.length > 20) {
      proposals.push({
        id: uuidv4(),
        source: this.name,
        type: 'edit_region',
        confidence: 0.7,
        priority: 'high',
        timestamp: new Date().toISOString(),
        description: 'Dense arrangement detected. Ensure elements are not fighting for frequency space in the hook.',
      });
    }

    return proposals;
  }
}

export const arrangementDirector = new ArrangementDirector();
