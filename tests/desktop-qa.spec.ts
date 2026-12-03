import { _electron as electron, test, expect } from '@playwright/test';
import path from 'path';

test('Desktop QA Gate', async () => {
  // 1. Launch the packaged app
  const appPath = '/tmp/ESL_QA_Test/Echo Sound Lab.app/Contents/MacOS/Echo Sound Lab';
  
  const electronApp = await electron.launch({
    executablePath: appPath,
    args: []
  });

  // Check if it opens a window
  const isAppReady = await electronApp.evaluate(async ({ app }) => {
    return app.isReady();
  });
  expect(isAppReady).toBeTruthy();

  const window = await electronApp.firstWindow();
  await window.waitForLoadState('networkidle');

  // Verify Title or DOM Element indicating the app rendered without path errors
  const title = await window.title();
  expect(title).toBe('Echo Sound Lab');

  // Capture console errors
  const errors: string[] = [];
  window.on('console', msg => {
    if (msg.type() === 'error') {
      errors.push(msg.text());
    }
  });

  // Verify desktop API is injected
  const hasDesktopAPI = await window.evaluate(() => {
    return !!(window as any).electronAPI;
  });
  expect(hasDesktopAPI).toBe(true);

  // Close
  await electronApp.close();

  // If we made it here without hanging or throwing, the smoke test passes.
});
