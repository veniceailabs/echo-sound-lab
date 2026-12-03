import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: 'desktop-qa.spec.ts',
  timeout: 30000,
});
