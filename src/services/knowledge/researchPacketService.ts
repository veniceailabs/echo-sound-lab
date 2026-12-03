import { EngineeringRules, ENGINEERING_RULES_VERSION } from './engineeringRules';

export interface ResearchPacket {
  metadata: {
    engineeringRulesVersion: string;
    generatedAt: string;
    disclaimer: string;
    status: 'internal_evidence_lab';
  };
  reports: {
    benchmarkCorpus?: any;
    objectiveBenchmark?: any;
    blindListening?: any;
    knowledgeGraph?: any;
  };
}

export class ResearchPacketService {
  
  /**
   * Generates the exportable research packet containing all 4 pillars.
   */
  static async generatePacket(): Promise<ResearchPacket> {
    const packet: ResearchPacket = {
      metadata: {
        engineeringRulesVersion: ENGINEERING_RULES_VERSION,
        generatedAt: new Date().toISOString(),
        disclaimer: 'Internal validation packet. Fixture/internal data only unless otherwise marked.',
        status: 'internal_evidence_lab'
      },
      reports: {}
    };

    try {
      const res = await fetch('/artifacts/benchmark/benchmark-corpus-v0.json');
      if (res.ok) packet.reports.benchmarkCorpus = await res.json();
    } catch (e) {
      console.warn('Missing benchmark-corpus-v0.json');
    }

    try {
      const res = await fetch('/artifacts/benchmark/objective-benchmark-v0.json');
      if (res.ok) packet.reports.objectiveBenchmark = await res.json();
    } catch (e) {
      console.warn('Missing objective-benchmark-v0.json');
    }

    try {
      const res = await fetch('/artifacts/benchmark/blind-listening-v0.json');
      if (res.ok) packet.reports.blindListening = await res.json();
    } catch (e) {
      console.warn('Missing blind-listening-v0.json');
    }

    try {
      const res = await fetch('/artifacts/knowledge/engineering-knowledge-graph-v0.json');
      if (res.ok) packet.reports.knowledgeGraph = await res.json();
    } catch (e) {
      console.warn('Missing engineering-knowledge-graph-v0.json');
    }

    return packet;
  }
}
