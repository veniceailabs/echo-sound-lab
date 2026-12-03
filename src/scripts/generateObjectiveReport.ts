import fs from 'fs';
import path from 'path';
import { CorpusBenchmarkRunner } from '../services/knowledge/corpusBenchmarkRunner';
import { fixtureCorpus } from '../services/knowledge/fixtureCorpus';

function generateReport() {
  console.log('Running Objective Benchmark Suite against Corpus v0...');
  
  const runRecords = CorpusBenchmarkRunner.runFixtureCorpus();

  const totalTested = runRecords.length;
  const passes = runRecords.filter(r => r.overallStatus === 'pass').length;
  const warnings = runRecords.filter(r => r.overallStatus === 'warning').length;
  const fails = runRecords.filter(r => r.overallStatus === 'fail').length;

  // Aggregate failure reasons
  const failureReasons: Record<string, number> = {};
  runRecords.forEach(record => {
    record.results.forEach(res => {
      if (res.status === 'fail' || res.status === 'warning') {
        failureReasons[res.benchmarkName] = (failureReasons[res.benchmarkName] || 0) + 1;
      }
    });
  });

  // Compute skipped from fixture length directly since runner filters it
  const totalInCorpus = fixtureCorpus.length;
  const rejectedSkipped = totalInCorpus - totalTested;

  const report = {
    metadata: {
      reportVersion: 'objective-benchmark-v0',
      corpusVersion: 'benchmark-corpus-v0',
      dataMode: 'simulated_fixture',
      generatedAt: new Date().toISOString()
    },
    metrics: {
      acceptedTested: totalTested,
      rejectedSkipped: rejectedSkipped,
      overallPasses: passes,
      overallWarnings: warnings,
      overallFails: fails
    },
    regressionWarnings: failureReasons,
    detailedRecords: runRecords
  };

  const outputDir = path.resolve(process.cwd(), 'artifacts/benchmark');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const outputPath = path.join(outputDir, 'objective-benchmark-v0.json');
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf-8');

  console.log(`Objective Benchmark Report generated successfully at: ${outputPath}`);
}

generateReport();
