export type BlindChoice = 'A' | 'B' | 'tie' | 'unsure';

export type BlindReasonTag = 
  | 'clearer_vocal'
  | 'better_low_end'
  | 'less_harsh'
  | 'more_punch'
  | 'better_balance'
  | 'more_emotional'
  | 'release_ready';

export interface BlindVote {
  itemId: string; // Hash or ID of the corpus entry
  choice: BlindChoice;
  reasons: BlindReasonTag[];
  comment?: string;
  // Internal mapping to know which was actually ESL vs Reference (NOT exposed to UI)
  trueWinner: 'ESL' | 'Reference' | 'tie' | 'unsure';
}

export interface BlindTestItem {
  id: string; // ID of the test case
  audioPathA: string;
  audioPathB: string;
  // True mappings (hidden from user)
  isA_ESL: boolean;
}

export interface BlindTestSession {
  sessionId: string;
  items: BlindTestItem[];
  votes: BlindVote[];
}
