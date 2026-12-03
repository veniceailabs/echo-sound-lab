const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');

(async () => {
  console.log('Starting Desktop QA Gate...');
  const appPath = '/tmp/ESL_QA_Test/Echo Sound Lab.app/Contents/MacOS/Echo Sound Lab';
  
  if (!fs.existsSync(appPath)) {
    console.error('App executable not found at', appPath);
    process.exit(1);
  }

  const electronApp = await electron.launch({
    executablePath: appPath,
    args: []
  });

  console.log('App launched. Waiting for ready...');
  const isAppReady = await electronApp.evaluate(async ({ app }) => {
    return app.isReady();
  });
  
  if (!isAppReady) {
    console.error('App is not ready');
    process.exit(1);
  }

  console.log('App is ready. Getting first window...');
  const window = await electronApp.firstWindow();
  
  window.on('console', msg => {
    console.log(`[Window Console ${msg.type()}] ${msg.text()}`);
  });

  await window.waitForLoadState('networkidle');

  const title = await window.title();
  console.log('Window Title:', title);

  console.log('Verifying desktop API injection...');
  
  const content = await window.content();
  console.log('HTML CONTENT:', content.substring(0, 500));
  
  const hasDesktopAPI = await window.evaluate(() => {
    return !!(window.electronAPI);
  });
  
  if (!hasDesktopAPI) {
    console.error('Desktop API not found');
    process.exit(1);
  }
  
  console.log('Desktop API is injected.');

  console.log('QA Gate Passed Successfully.');
  await electronApp.close();
  process.exit(0);
})().catch(e => {
  console.error('Fatal error:', e);
  process.exit(1);
});
