export type CorpusSource = 
  | 'royalty_free_pack'
  | 'public_domain'
  | 'owned'
  | 'commissioned'
  | 'user_opt_in';

export type CorpusStatus = 'accepted' | 'rejected' | 'needs_review';

export interface BenchmarkEntry {
  filePath: string;
  source: CorpusSource;
  licenseType: string;
  usageRights: string[];
  genre: string;
  bpm: number;
  key: string;
  vocalType?: string;
  instrumentation?: string[];
  recordingChain?: string;
  hash?: string;
  permissionStatus?: CorpusStatus;
  addedDate?: string;
  rejectionReason?: string;
}
