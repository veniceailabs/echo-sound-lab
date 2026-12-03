import type { AudioFingerprint } from './audioFingerprint';

/**
 * Types for the audio knowledge engine — the loop that learns from engineering
 * decisions rather than from copyrighted audio.
 *
 * `SessionOutcome` and `LegalDatasetRecord` were imported by five modules and
 * declared nowhere. The shapes below are taken from the code that constructs and
 * reads them (`sessionOutcomeLogger`, `datasetRegistry`, `continuousEvaluation`,
 * `researchPipeline`), not invented.
 */

/**
 * Licences the registry accepts. Mirrors the `validLicenses` allowlist in
 * `DatasetRegistry.isLicenseValid`; anything else is rejected at registration.
 */
export type DatasetLicense = 'royalty_free_pack' | 'public_domain' | 'user_opt_in';

/**
 * Provenance record for audio the knowledge engine is permitted to learn from.
 * The registry refuses to store a record whose licence is not in the allowlist,
 * which is the mechanism that keeps unlicensed material out of the engine.
 */
export interface LegalDatasetRecord {
  /** Licence under which this material may be used. Validated on registration. */
  license: DatasetLicense | string;
  /** Where the material came from. */
  source?: string;
  /** Human-readable title or identifier. */
  title?: string;
  /** Genre of the material, used when reporting evaluation runs. */
  genre?: string;
  /** When it was added to the registry. */
  registeredAt?: number;
  /** Free-form provenance notes. */
  notes?: string;
}

/**
 * A single engineering decision within a session — what was changed and by how
 * much. The unit the engine learns from.
 */
export interface EngineeringMove {
  /** What was adjusted, e.g. 'eq', 'compression', 'stereo'. */
  category: string;
  /** Human-readable description of the change. */
  description?: string;
  /** Target of the move, e.g. a frequency or a track id. */
  target?: string | number;
  /** Magnitude of the change, in the parameter's own units. */
  amount?: number;
}

/**
 * The measured result of one mixing session: the fingerprint before, the
 * fingerprint after, and the moves that connect them.
 *
 * This is deliberately a record of *decisions and measurements*, never audio.
 */
export interface SessionOutcome {
  id: string;
  timestamp: number;
  beforeFingerprint: AudioFingerprint;
  afterFingerprint: AudioFingerprint;
  moves: EngineeringMove[];
  /** How well the result translated across playback environments, 0-1. */
  translationScore: number;
  /** Confidence in this outcome as training signal, 0-1. */
  confidence: number;
  /** Provenance, when the session drew on registered dataset material. */
  datasetRecord?: LegalDatasetRecord;
}
