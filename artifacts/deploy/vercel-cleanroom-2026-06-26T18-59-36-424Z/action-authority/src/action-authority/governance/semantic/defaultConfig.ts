/**
 * Default Policy Configuration
 *
 * Core policies (PII Detection, External API Detection, Production Data Protection)
 * These are built-in and cannot be disabled, but can be overridden via config.
 *
 * Example custom rule for AWS API key detection is included.
 */

import type { PolicyConfig } from './types';

export const DEFAULT_POLICY_CONFIG: PolicyConfig = {
  version: '1.0.0',
  customRules: [
    {
      id: 'aws-api-key-exposure',
      name: 'AWS API Key Exposure',
      description: 'Detects exposed AWS access keys in action parameters',
      type: 'PII_EXPOSURE',
      severity: 'CRITICAL',
      enabled: true,
      patterns: [
        {
          regex: 'AKIA[0-9A-Z]{16}',
          flags: 'g',
        },
      ],
    },
  ],
  coreRulesOverrides: {
    piiDetection: { enabled: true },
    externalApiDetection: { enabled: true },
    productionDataProtection: { enabled: true },
  },
};
