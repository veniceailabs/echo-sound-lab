import { LegalDatasetRecord } from '../../types';

class DatasetRegistry {
  private records: Map<string, LegalDatasetRecord> = new Map();

  /**
   * Register a new dataset entry.
   * Throws an error if the license is not strictly permitted.
   */
  public register(id: string, record: LegalDatasetRecord) {
    if (!this.isLicenseValid(record.license)) {
      throw new Error(`[DatasetRegistry] Rejected: License '${record.license}' is not permitted for the Audio Knowledge Engine.`);
    }
    
    this.records.set(id, record);
    console.log(`[DatasetRegistry] Registered safe audio dataset: ${id} (${record.license})`);
  }

  public get(id: string): LegalDatasetRecord | undefined {
    return this.records.get(id);
  }

  private isLicenseValid(license: string): boolean {
    const validLicenses = ['royalty_free_pack', 'public_domain', 'user_opt_in'];
    return validLicenses.includes(license);
  }
}

export const datasetRegistry = new DatasetRegistry();
