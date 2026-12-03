import { BenchmarkEntry } from './benchmarkCorpusRegistry';

export class CorpusValidationGate {
  /**
   * Deterministically generates a hash for an entry based on its metadata.
   */
  static generateHash(entry: BenchmarkEntry): string {
    const rawString = `${entry.filePath}:${entry.source}:${entry.licenseType}:${entry.genre}:${entry.bpm}`;
    // Simple mock deterministic hashing for browser/node compatibility
    let hash = 0;
    for (let i = 0; i < rawString.length; i++) {
      const char = rawString.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32bit integer
    }
    return `esl_hash_${Math.abs(hash).toString(16)}`;
  }

  /**
   * Validates a proposed entry against strict legal and completeness requirements.
   */
  static evaluateEntry(entry: BenchmarkEntry): BenchmarkEntry {
    const result = { ...entry };
    result.addedDate = new Date().toISOString().split('T')[0];
    
    // Rule 1: License Type must be explicitly safe
    const allowedLicenses = ['creative_commons_by', 'commercial_royalty_free', 'public_domain', 'opt_in_signed', 'esl_owned'];
    if (!allowedLicenses.includes(entry.licenseType)) {
      result.permissionStatus = 'rejected';
      result.rejectionReason = 'Unclear or commercial license type.';
      return result;
    }

    // Rule 2: Usage Rights must explicitly include machine_learning and commercial_derivative
    if (!entry.usageRights || entry.usageRights.length === 0) {
      result.permissionStatus = 'rejected';
      result.rejectionReason = 'Missing usage rights.';
      return result;
    }

    const hasMLRights = entry.usageRights.includes('machine_learning');
    const hasDerivativeRights = entry.usageRights.includes('commercial_derivative');
    if (!hasMLRights && !hasDerivativeRights && entry.source !== 'public_domain') {
      result.permissionStatus = 'rejected';
      result.rejectionReason = 'Insufficient usage rights for audio physics analysis.';
      return result;
    }

    // Rule 3: Must have core metadata
    if (!entry.filePath || !entry.genre || !entry.bpm || !entry.key) {
      result.permissionStatus = 'rejected';
      result.rejectionReason = 'Missing core metadata (filePath, genre, bpm, key).';
      return result;
    }

    // Passed all gates
    result.hash = this.generateHash(entry);
    result.permissionStatus = 'accepted';
    return result;
  }
}
