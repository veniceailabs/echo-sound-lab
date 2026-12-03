const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');

(async () => {
  console.log('Starting Native Audio QA Automation...');
  const appPath = path.resolve(__dirname, '../dist-electron/mac-arm64/Echo Sound Lab.app/Contents/MacOS/Echo Sound Lab');
  
  if (!fs.existsSync(appPath)) {
    console.error('App executable not found at', appPath);
    process.exit(1);
  }

  // Force fake device for getUserMedia, and fake audio file so it passes the -40dB VU meter test
  const electronApp = await electron.launch({
    executablePath: appPath,
    env: { ...process.env, ESL_TEST_MODE: '1' },
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream'
    ]
  });

  console.log('App launched. Waiting for ready...');
  const window = await electronApp.firstWindow();
  
  window.on('console', msg => {
    console.log(`[Window Console ${msg.type()}] ${msg.text()}`);
  });

  await window.waitForLoadState('networkidle');

  // Navigate to Creator Mode
  console.log('Setting QA Mock Project and navigating to Creator Mode...');
  await window.evaluate(() => { window.ESL_TEST_MODE = true; });
  await window.click('button:has-text("Creator Mode")');

  // Click Hardware Diagnostics
  console.log('Opening Hardware Diagnostics...');
  await window.click('button:has-text("Hardware Diagnostics")');

  // Run the sequence
  console.log('Running diagnostics sequence...');
  
  await window.click('button:has-text("Begin Diagnostics")');
  await window.waitForTimeout(1200); // Wait for steps 1-3
  
  console.log('Requesting access...');
  await window.click('button:has-text("Request Access")');
  await window.waitForTimeout(500); // Wait for steps 4-5
  
  console.log('Confirming device selection and starting signal test...');
  await window.click('button:has-text("Confirm Selection")');
  
  console.log('Waiting 4 seconds for signal test to complete...');
  await window.waitForTimeout(4000); // 3 seconds + buffer
  
  // Fake device produces a beep which is loud enough to pass the > -40dB check
  console.log('Recording 3s take...');
  await window.click('button:has-text("Record Take")');
  
  console.log('Waiting for recording and save...');
  await window.waitForTimeout(4000); // 3 seconds + buffer
  
  console.log('Checking for report success...');
  await window.waitForSelector('text=Hardware Validated & Report Saved', { timeout: 5000 });
  console.log('QA Automaton confirms UI showed success message!');

  console.log('Native Audio Verification QA Passed Successfully.');
  await electronApp.close();
  process.exit(0);
})().catch(e => {
  console.error('Native Audio QA failed:', e);
  process.exit(1);
});
