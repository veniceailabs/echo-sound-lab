import puppeteer from 'puppeteer';
import path from 'path';

(async () => {
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 512, height: 512 });
  
  const imgPath = path.resolve('public/icon.png');
  
  await page.setContent(`
    <style>
      body { margin: 0; padding: 0; background: transparent; }
      img { 
        width: 512px; 
        height: 512px; 
        image-rendering: pixelated; 
        display: block;
      }
    </style>
    <img src="file://${imgPath}" />
  `);
  
  await page.screenshot({ path: 'public/icon-512.png', omitBackground: true });
  await page.screenshot({ path: 'public/icon.png', omitBackground: true });
  await page.screenshot({ path: 'public/icon-192.png', clip: {x: 0, y: 0, width: 192, height: 192}, omitBackground: true });
  
  await browser.close();
})();
