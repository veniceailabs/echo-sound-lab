import { GraphNode, GraphEdge, GraphNodeType, GraphEdgeType, EngineeringRuleCandidateData } from '../../types/knowledgeGraph';

export class EngineeringKnowledgeGraph {
  private nodes: Map<string, GraphNode> = new Map();
  private edges: Map<string, GraphEdge> = new Map();

  public addNode(node: GraphNode): void {
    this.nodes.set(node.id, node);
  }

  public addEdge(sourceId: string, targetId: string, type: GraphEdgeType, metadata?: any): void {
    const id = `${sourceId}_${type}_${targetId}`;
    this.edges.set(id, { id, sourceId, targetId, type, metadata });
  }

  public getNode(id: string): GraphNode | undefined {
    return this.nodes.get(id);
  }

  public getEdgesByType(type: GraphEdgeType): GraphEdge[] {
    return Array.from(this.edges.values()).filter(e => e.type === type);
  }

  public getNodesByType(type: GraphNodeType): GraphNode[] {
    return Array.from(this.nodes.values()).filter(n => n.type === type);
  }

  /**
   * Generates or updates a Rule Candidate based on an evidence node (Benchmark or BlindVote).
   */
  public synthesizeRuleEvidence(ruleId: string, description: string, genre: string, problem: string, isSupport: boolean, evidenceNodeId: string): void {
    let ruleNode = this.getNode(ruleId);
    
    if (!ruleNode) {
      const initialData: EngineeringRuleCandidateData = {
        description,
        genreContext: genre,
        problemContext: problem,
        supportCount: 0,
        contradictionCount: 0,
        confidence: 0,
        evidenceSummary: 'Initial research.',
        status: 'research'
      };
      ruleNode = { id: ruleId, type: 'EngineeringRuleCandidate', data: initialData };
      this.addNode(ruleNode);
    }

    const data = ruleNode.data as EngineeringRuleCandidateData;
    
    if (isSupport) {
      data.supportCount++;
      this.addEdge(evidenceNodeId, ruleId, 'SUPPORTS_RULE');
    } else {
      data.contradictionCount++;
      this.addEdge(evidenceNodeId, ruleId, 'CONTRADICTS_RULE');
    }

    // Recalculate confidence
    const total = data.supportCount + data.contradictionCount;
    data.confidence = total > 0 ? (data.supportCount / total) * 100 : 0;
    
    // Escalate status if sufficient evidence
    if (data.supportCount >= 3 && data.confidence >= 80) {
      data.status = 'candidate';
      data.evidenceSummary = `Strong support (${data.supportCount} receipts). Escalate for human verification.`;
    } else if (data.contradictionCount > data.supportCount) {
      data.evidenceSummary = `Rule contradicted heavily. Back to research.`;
    }
  }

  public getTopSupportedRules(): GraphNode[] {
    return this.getNodesByType('EngineeringRuleCandidate')
      .sort((a, b) => b.data.supportCount - a.data.supportCount);
  }

  public getContradictedRules(): GraphNode[] {
    return this.getNodesByType('EngineeringRuleCandidate')
      .filter(n => n.data.contradictionCount > 0)
      .sort((a, b) => b.data.contradictionCount - a.data.contradictionCount);
  }

  public getRulesForGenre(genre: string): GraphNode[] {
    return this.getNodesByType('EngineeringRuleCandidate')
      .filter(n => n.data.genreContext === genre);
  }

  public getRulesForProblem(problem: string): GraphNode[] {
    return this.getNodesByType('EngineeringRuleCandidate')
      .filter(n => n.data.problemContext === problem);
  }

  public exportGraph() {
    return {
      nodes: Array.from(this.nodes.values()),
      edges: Array.from(this.edges.values())
    };
  }
}

export const engineeringKnowledgeGraph = new EngineeringKnowledgeGraph();
