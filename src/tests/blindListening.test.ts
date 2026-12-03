import { describe, it, expect, beforeEach } from 'vitest';
import { BlindListeningService } from '../services/knowledge/blindListeningService';

describe('Phase 18: Blind Listening Portal', () => {
  let service: BlindListeningService;

  beforeEach(() => {
    service = new BlindListeningService();
  });

  it('randomizes A/B order deterministically based on seed ID', () => {
    const item1 = service.generateTestItem('item_1', '/esl1', '/ref1');
    const item2 = service.generateTestItem('item_2', '/esl2', '/ref2');
    
    // Using simple character code sum:
    // 'item_1' sum is 105+116+101+109+95+49 = 575 (odd -> false)
    // 'item_2' sum is 105+116+101+109+95+50 = 576 (even -> true)
    
    expect(item1.isA_ESL).toBe(false);
    expect(item2.isA_ESL).toBe(true);

    expect(item1.audioPathA).toBe('/ref1');
    expect(item1.audioPathB).toBe('/esl1');

    expect(item2.audioPathA).toBe('/esl2');
    expect(item2.audioPathB).toBe('/ref2');
  });

  it('stores votes and accurately tracks the true winner', () => {
    const itemA_ESL = service.generateTestItem('even_seed', '/esl', '/ref'); // Forcing even sum? Wait, let's just use the boolean.
    itemA_ESL.isA_ESL = true; // Override for strict testing

    // User chooses A, which is ESL
    service.submitVote(itemA_ESL, 'A', ['better_balance']);
    
    // User chooses B, which is Reference
    service.submitVote(itemA_ESL, 'B', ['more_punch']);

    // User chooses tie
    service.submitVote(itemA_ESL, 'tie', ['less_harsh']);

    const votes = service.getVotes();
    expect(votes.length).toBe(3);
    
    expect(votes[0].trueWinner).toBe('ESL');
    expect(votes[1].trueWinner).toBe('Reference');
    expect(votes[2].trueWinner).toBe('tie');
  });

  it('calculates preference rates correctly', () => {
    const item = service.generateTestItem('item_1', '/esl', '/ref');
    item.isA_ESL = true;

    service.submitVote(item, 'A', []); // ESL
    service.submitVote(item, 'A', []); // ESL
    service.submitVote(item, 'B', []); // Ref
    service.submitVote(item, 'unsure', []); // Unsure

    const rates = service.getPreferenceRates();
    
    // Total = 4
    expect(rates.esl).toBe(50); // 2/4
    expect(rates.reference).toBe(25); // 1/4
    expect(rates.tie).toBe(0);
    expect(rates.unsure).toBe(25); // 1/4
  });

  it('aggregates reason tag counts correctly', () => {
    const item = service.generateTestItem('item_1', '/esl', '/ref');
    item.isA_ESL = true;

    service.submitVote(item, 'A', ['clearer_vocal', 'release_ready']);
    service.submitVote(item, 'B', ['clearer_vocal', 'better_low_end']);
    service.submitVote(item, 'A', ['release_ready']);

    const tags = service.getReasonTagCounts();
    
    expect(tags['clearer_vocal']).toBe(2);
    expect(tags['release_ready']).toBe(2);
    expect(tags['better_low_end']).toBe(1);
    expect(tags['more_punch']).toBeUndefined();
  });
});
