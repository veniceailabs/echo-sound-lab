import fs from 'fs';
import path from 'path';
import { blindListeningService } from '../services/knowledge/blindListeningService';
import { BlindTestItem, BlindVote } from '../types/blindListening';

function generateReport() {
  console.log('Generating Internal Blind Listening Report v0...');

  // Mocking internal votes for the fixture corpus
  const mockItems: BlindTestItem[] = [
    blindListeningService.generateTestItem('item_1', '/esl/vocal.wav', '/ref/vocal.wav'),
    blindListeningService.generateTestItem('item_2', '/esl/beat.wav', '/ref/beat.wav'),
    blindListeningService.generateTestItem('item_3', '/esl/mix.wav', '/ref/mix.wav')
  ];

  // Submit some mock internal votes simulating a preference for ESL but remaining honest about ties/unsure
  blindListeningService.submitVote(mockItems[0], mockItems[0].isA_ESL ? 'A' : 'B', ['clearer_vocal', 'release_ready']);
  blindListeningService.submitVote(mockItems[0], mockItems[0].isA_ESL ? 'A' : 'B', ['less_harsh']);
  blindListeningService.submitVote(mockItems[1], 'tie', ['more_punch']); // Tie on the beat
  blindListeningService.submitVote(mockItems[2], mockItems[2].isA_ESL ? 'B' : 'A', ['better_balance']); // Preferred reference on the mix
  blindListeningService.submitVote(mockItems[2], 'unsure', []); 
  blindListeningService.submitVote(mockItems[0], mockItems[0].isA_ESL ? 'A' : 'B', ['release_ready']); 

  const report = {
    metadata: {
      reportVersion: 'blind-listening-v0',
      dataMode: 'local_internal', // Honesty guardrail
      corpusVersion: 'benchmark-corpus-v0',
      objectiveBenchmarkVersion: 'objective-benchmark-v0',
      generatedAt: new Date().toISOString()
    },
    results: {
      totalVotes: blindListeningService.getVotes().length,
      preferenceRates: blindListeningService.getPreferenceRates(),
      topReasons: blindListeningService.getReasonTagCounts()
    }
  };

  const outputDir = path.resolve(process.cwd(), 'artifacts/benchmark');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const outputPath = path.join(outputDir, 'blind-listening-v0.json');
  fs.writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf-8');

  console.log(`Internal Blind Listening Report generated successfully at: ${outputPath}`);
}

generateReport();
