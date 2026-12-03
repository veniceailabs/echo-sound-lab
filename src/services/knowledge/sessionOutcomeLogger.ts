import { SessionOutcome, AudioFingerprint, LegalDatasetRecord } from '../../types';

class SessionOutcomeLogger {
  private outcomes: SessionOutcome[] = [];

  /**
   * Log a completed session mixing outcome.
   * This is where ESL learns from engineering decisions instead of copying audio.
   */
  public logOutcome(
    before: AudioFingerprint,
    after: AudioFingerprint,
    moves: SessionOutcome['moves'],
    translationScore: number,
    confidence: number,
    datasetRecord?: LegalDatasetRecord
  ) {
    const outcome: SessionOutcome = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      beforeFingerprint: before,
      afterFingerprint: after,
      moves,
      translationScore,
      confidence,
      datasetRecord
    };

    this.outcomes.push(outcome);
    console.log(`[OutcomeLogger] Stored engineering decision matrix. Translation score: ${(translationScore * 100).toFixed(1)}%`);
    
    // In a real system, this would batch and sync to a secure backend 
    // to improve the deterministic reasoning engine.
  }

  public getSessionHistory(): SessionOutcome[] {
    return [...this.outcomes];
  }
}

export const outcomeLogger = new SessionOutcomeLogger();
