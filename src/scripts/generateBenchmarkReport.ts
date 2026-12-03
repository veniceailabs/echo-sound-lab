import fs from 'fs';
import path from 'path';
import { CorpusValidationGate } from '../services/knowledge/corpusValidationGate';
import { fixtureCorpus } from '../services/knowledge/fixtureCorpus';
import { BenchmarkEntry } from '../services/knowledge/benchmarkCorpusRegistry';

function generateReport() {
  console.log('Generating Benchmark Corpus v0 Report...');
  
  const processedCorpus: BenchmarkEntry[] = fixtureCorpus.map(entry => 
    CorpusValidationGate.evaluateEntry(entry)
  );

  const accepted = processedCorpus.filter(e => e.permissionStatus === 'accepted');
  const rejected = processedCorpus.filter(e => e.permissionStatus === 'rejected');

  const licenseDistribution = processedCorpus.reduce((acc, entry) => {
    acc[entry.licenseType] = (acc[entry.licenseType] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  const genreDistribution = processedCorpus.reduce((acc, entry) => {
    acc[entry.genre] = (acc[entry.genre] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  const report = {
    metadata: {
      generatedAt: new Date().toISOString(),
      version: 'v0 (Fixture Corpus)',
      status: 'Initial Verification Harness'
    },
    metrics: {
      totalEvaluated: processedCorpus.length,
      acceptedCount: accepted.length,
      rejectedCount: rejected.length,
    },
    distributions: {
      licenses: licenseDistribution,
      genres: genreDistribution
    },
    registry: processedCorpus
  };

  const outputDir = path.resolve(process.cwd(), 'artifacts/benchmark');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const outputPath = path.join(outputDir, 'benchmark-corpus-v0.json');
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf-8');

  console.log(`Report generated successfully at: ${outputPath}`);
}

// Run immediately when executed
generateReport();

export { generateReport };
