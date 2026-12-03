import fs from 'fs';
import path from 'path';
import { EngineeringKnowledgeGraph } from '../services/knowledge/engineeringKnowledgeGraph';

function generateReport() {
  console.log('Generating Engineering Knowledge Graph v0...');

  const graph = new EngineeringKnowledgeGraph();

  // 1. Seed some mock Corpus Records
  graph.addNode({ id: 'corpus_1', type: 'CorpusRecord', data: { genre: 'Rock', filePath: '/mix_rock_01.wav' }});
  
  // 2. Add DSP Moves
  graph.addNode({ id: 'dsp_cut_315', type: 'DSPMove', data: { type: 'EQ', freq: 315, gain: -2.0, q: 1.5 }});

  // 3. Add Benchmark Outcomes
  graph.addNode({ id: 'bench_1', type: 'BenchmarkOutcome', data: { name: 'Vocal Intelligibility', status: 'pass', delta: 0.2 }});
  
  // Connect: corpus -> benchmark
  graph.addEdge('corpus_1', 'bench_1', 'PRODUCED_BENCHMARK_DELTA');
  // Connect: dsp -> benchmark
  graph.addEdge('dsp_cut_315', 'bench_1', 'APPLIED_MOVE');

  // 4. Synthesize Rule Candidate (Support)
  graph.synthesizeRuleEvidence(
    'rule_lowmid_cut',
    'When lowMid masking > threshold and vocal intelligibility improves after 315Hz cut, recommend dynamic EQ.',
    'Rock',
    'masking',
    true, // isSupport
    'bench_1'
  );

  // 5. Add a Contradicting Blind Vote
  graph.addNode({ id: 'blind_1', type: 'BlindVoteOutcome', data: { trueWinner: 'Reference', reason: 'less_harsh' }});
  graph.addEdge('corpus_1', 'blind_1', 'RECEIVED_BLIND_VOTE');
  
  // Rule contradiction based on human vote overriding the benchmark win
  graph.synthesizeRuleEvidence(
    'rule_lowmid_cut',
    'When lowMid masking > threshold and vocal intelligibility improves after 315Hz cut, recommend dynamic EQ.',
    'Rock',
    'masking',
    false, // contradicts
    'blind_1'
  );

  // 6. Generate Report
  const report = {
    metadata: {
      reportVersion: 'engineering-knowledge-graph-v0',
      dataMode: 'fixture_internal',
      corpusVersion: 'benchmark-corpus-v0',
      objectiveBenchmarkVersion: 'objective-benchmark-v0',
      blindListeningVersion: 'blind-listening-v0',
      generatedAt: new Date().toISOString()
    },
    graphStats: {
      totalNodes: graph.exportGraph().nodes.length,
      totalEdges: graph.exportGraph().edges.length,
      ruleCandidates: graph.getNodesByType('EngineeringRuleCandidate').length
    },
    topRules: graph.getTopSupportedRules().map(r => r.data),
    contradictedRules: graph.getContradictedRules().map(r => r.data)
  };

  const outputDir = path.resolve(process.cwd(), 'artifacts/knowledge');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const outputPath = path.join(outputDir, 'engineering-knowledge-graph-v0.json');
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf-8');

  console.log(`Knowledge Graph Report generated successfully at: ${outputPath}`);
}

generateReport();
