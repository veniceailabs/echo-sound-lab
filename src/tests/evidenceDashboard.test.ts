import { describe, it, expect, vi } from 'vitest';
import { ResearchPacketService } from '../services/knowledge/researchPacketService';
import { ENGINEERING_RULES_VERSION } from '../services/knowledge/engineeringRules';

describe('Phase 20: Evidence Dashboard & Research Packet', () => {
  it('generates a packet with correct top-level metadata and strict disclaimers', async () => {
    const packet = await ResearchPacketService.generatePacket();
    
    // Previously compared against `EngineeringRules.ENGINEERING_RULES_VERSION`,
    // which is not a member of that object — so this asserted undefined ===
    // undefined and passed no matter what the service produced. The version is a
    // sibling export.
    expect(ENGINEERING_RULES_VERSION).toBeTruthy();
    expect(packet.metadata.engineeringRulesVersion).toBe(ENGINEERING_RULES_VERSION);
    expect(packet.metadata.status).toBe('internal_evidence_lab');
    expect(packet.metadata.disclaimer).toContain('Internal validation packet');
    expect(packet.metadata.disclaimer).toContain('Fixture/internal data only');
  });

  it('gracefully handles missing reports without throwing', async () => {
    // If the artifacts aren't generated yet or are missing, it should just leave those fields undefined
    const packet = await ResearchPacketService.generatePacket();
    
    expect(packet.reports).toBeDefined();
    // In a real environment, they might or might not be populated depending on the file system state.
    // The key test is that the generation doesn't throw a fatal error.
  });
});
