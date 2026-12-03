import { describe, it, expect, beforeEach } from 'vitest';
import { EngineeringKnowledgeGraph } from '../services/knowledge/engineeringKnowledgeGraph';
import { EngineeringRuleCandidateData } from '../types/knowledgeGraph';

describe('Phase 19: Engineering Knowledge Graph', () => {
  let graph: EngineeringKnowledgeGraph;

  beforeEach(() => {
    graph = new EngineeringKnowledgeGraph();
  });

  it('creates graph nodes and edges deterministically', () => {
    graph.addNode({ id: 'corpus_1', type: 'CorpusRecord', data: {} });
    graph.addNode({ id: 'bench_1', type: 'BenchmarkOutcome', data: {} });
    graph.addEdge('corpus_1', 'bench_1', 'PRODUCED_BENCHMARK_DELTA');

    const nodes = graph.getNodesByType('CorpusRecord');
    const edges = graph.getEdgesByType('PRODUCED_BENCHMARK_DELTA');

    expect(nodes.length).toBe(1);
    expect(edges.length).toBe(1);
    expect(edges[0].sourceId).toBe('corpus_1');
    expect(edges[0].targetId).toBe('bench_1');
  });

  it('generates a rule candidate and tracks support vs contradiction', () => {
    graph.synthesizeRuleEvidence('rule_1', 'Test rule', 'Pop', 'mud', true, 'node_a');
    
    let rules = graph.getNodesByType('EngineeringRuleCandidate');
    expect(rules.length).toBe(1);
    let data = rules[0].data as EngineeringRuleCandidateData;
    expect(data.supportCount).toBe(1);
    expect(data.contradictionCount).toBe(0);
    expect(data.confidence).toBe(100);

    // Add contradiction
    graph.synthesizeRuleEvidence('rule_1', 'Test rule', 'Pop', 'mud', false, 'node_b');
    
    data = rules[0].data as EngineeringRuleCandidateData;
    expect(data.supportCount).toBe(1);
    expect(data.contradictionCount).toBe(1);
    expect(data.confidence).toBe(50);
  });

  it('escalates status to candidate only when thresholds are met', () => {
    graph.synthesizeRuleEvidence('rule_2', 'Desc', 'Rock', 'harsh', true, 'e1');
    graph.synthesizeRuleEvidence('rule_2', 'Desc', 'Rock', 'harsh', true, 'e2');
    
    let rules = graph.getNodesByType('EngineeringRuleCandidate');
    let data = rules[0].data as EngineeringRuleCandidateData;
    
    // Support = 2, Confidence = 100%. Status should still be research (< 3)
    expect(data.status).toBe('research');

    graph.synthesizeRuleEvidence('rule_2', 'Desc', 'Rock', 'harsh', true, 'e3');
    
    // Support = 3, Confidence = 100%. Status escalates to candidate.
    expect(data.status).toBe('candidate');
  });

  it('does not escalate to verified in v0', () => {
    // Prove it never marks 'verified'
    for(let i=0; i<10; i++) {
      graph.synthesizeRuleEvidence('rule_3', 'Desc', 'Trap', '808', true, `e${i}`);
    }
    
    const rules = graph.getNodesByType('EngineeringRuleCandidate');
    const data = rules[0].data as EngineeringRuleCandidateData;
    expect(data.status).not.toBe('verified');
    expect(data.status).toBe('candidate'); // Max allowed status
  });
});
