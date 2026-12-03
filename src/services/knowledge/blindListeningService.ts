import { BlindChoice, BlindReasonTag, BlindTestItem, BlindVote } from '../../types/blindListening';

export class BlindListeningService {
  private votes: BlindVote[] = [];

  /**
   * Deterministically randomizes the A/B order based on a seed string (e.g. hash).
   */
  public generateTestItem(id: string, eslAudioPath: string, referenceAudioPath: string): BlindTestItem {
    // Simple deterministic boolean based on character codes of the ID
    const seed = id.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
    const isA_ESL = seed % 2 === 0;

    return {
      id,
      audioPathA: isA_ESL ? eslAudioPath : referenceAudioPath,
      audioPathB: isA_ESL ? referenceAudioPath : eslAudioPath,
      isA_ESL
    };
  }

  public submitVote(item: BlindTestItem, choice: BlindChoice, reasons: BlindReasonTag[], comment?: string): void {
    let trueWinner: BlindVote['trueWinner'] = choice === 'tie' || choice === 'unsure' ? choice : 'Reference';
    
    if (choice === 'A' && item.isA_ESL) trueWinner = 'ESL';
    if (choice === 'B' && !item.isA_ESL) trueWinner = 'ESL';

    this.votes.push({
      itemId: item.id,
      choice,
      reasons,
      comment,
      trueWinner
    });
  }

  public getPreferenceRates() {
    const total = this.votes.length;
    if (total === 0) return { esl: 0, reference: 0, tie: 0, unsure: 0 };

    const counts = { esl: 0, reference: 0, tie: 0, unsure: 0 };
    this.votes.forEach(v => {
      if (v.trueWinner === 'ESL') counts.esl++;
      else if (v.trueWinner === 'Reference') counts.reference++;
      else if (v.trueWinner === 'tie') counts.tie++;
      else counts.unsure++;
    });

    return {
      esl: (counts.esl / total) * 100,
      reference: (counts.reference / total) * 100,
      tie: (counts.tie / total) * 100,
      unsure: (counts.unsure / total) * 100
    };
  }

  public getReasonTagCounts(): Record<BlindReasonTag, number> {
    const counts: Partial<Record<BlindReasonTag, number>> = {};
    this.votes.forEach(v => {
      v.reasons.forEach(r => {
        counts[r] = (counts[r] || 0) + 1;
      });
    });
    return counts as Record<BlindReasonTag, number>;
  }

  public getVotes(): BlindVote[] {
    return [...this.votes];
  }
}

export const blindListeningService = new BlindListeningService();
