import { test, expect } from '@playwright/test';
import path from 'node:path';

test('opens on Make a Song with four starter beats, and the mode tabs are usable', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Pick a beat' })).toBeVisible();
  for (const id of ['night-drive', 'golden-hour', 'sunny-side', 'dance-floor']) {
    await expect(page.getByTestId(`starter-beat-${id}`)).toBeVisible();
  }
  await expect(page.getByTestId('mode-tab-creator')).toBeVisible();
  await expect(page.getByTestId('mode-tab-single')).toBeVisible();
  await expect(page.getByTestId('mode-tab-multi')).toBeVisible();
  await expect(page.getByTestId('mode-tab-ai_studio')).toBeVisible();
  await expect(page.getByTestId('mode-tab-video')).toBeVisible();
});

test('it remembers the tab you last used', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('mode-tab-single').click();
  await expect(page.getByTestId('studio-upload-card')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('studio-upload-card')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pick a beat' })).toHaveCount(0);
});

test('a starter beat plays a preview and stops again', async ({ page }) => {
  await page.goto('/');
  const play = page.getByTestId('starter-beat-preview-golden-hour');
  await play.click();
  await expect(play).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await play.click();
  await expect(play).toHaveAttribute('aria-pressed', 'false');
});

test('a new visitor makes a whole song from a starter beat, with no files', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await page.getByTestId('starter-beat-use-night-drive').click();
  await expect(page.getByTestId('creator-beat-summary')).toContainText('Night Drive', { timeout: 30_000 });
  await expect(page.getByTestId('creator-beat-summary')).toContainText('140 BPM');

  // Record a few seconds over the beat (the test browser's microphone is a steady tone), then finish.
  await page.getByTestId('studio-record').click();
  await page.getByTestId('studio-headphones-yes').click();
  await expect(page.getByTestId('studio-count-in')).toBeVisible();
  await page.waitForTimeout(4000);
  await page.getByTestId('studio-record').click();
  await expect(page.getByTestId('studio-clip')).toHaveCount(2, { timeout: 15_000 });
  await page.getByTestId('studio-finish').click();
  const download = page.getByTestId('studio-download');
  await expect(download).toBeVisible({ timeout: 120_000 });
  const bytes = await download.evaluate(async (a) => (await (await fetch((a as HTMLAnchorElement).href)).arrayBuffer()).byteLength);
  expect(bytes).toBeGreaterThan(1_000_000);

  // It says what it did, in plain words.
  await expect(page.getByTestId('studio-why')).toBeVisible();
  const vocal = page.getByTestId('studio-why-vocal');
  await expect(vocal).toContainText('We polished your vocal');
  await expect(page.getByTestId('studio-why-balance')).toBeVisible();
  await expect(page.getByTestId('studio-why-loudness')).toContainText('LUFS');
  const tone = page.getByTestId('studio-why-tone');
  await expect(tone).toContainText('We shaped the tone');

  // Before and after play, and switch sides while playing, with the B key too.
  const play = page.getByTestId('studio-ab-play');
  await play.click();
  await expect(play).toHaveAttribute('aria-label', 'Stop');
  await page.getByTestId('studio-ab-before').click();
  await expect(page.getByTestId('studio-ab-before')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('b');
  await expect(page.getByTestId('studio-ab-after')).toHaveAttribute('aria-checked', 'true');
  await play.click();
  await expect(play).toHaveAttribute('aria-label', 'Play before and after');

  // Undo the tone, then put it back: the same song comes back.
  await page.getByTestId('studio-why-undo-tone').click();
  await expect(tone).toContainText('Tone left as you made it', { timeout: 120_000 });
  await expect(page.getByTestId('studio-why-undo-tone')).toHaveText('Put it back');
  await page.getByTestId('studio-why-undo-tone').click();
  await expect(tone).toContainText('We shaped the tone', { timeout: 120_000 });
  await expect(page.getByTestId('studio-why-undo-tone')).toHaveText('Undo');

  // The vocal polish undoes and comes back the same way.
  await page.getByTestId('studio-why-undo-vocal').click();
  await expect(vocal).toContainText('Vocal left as you recorded it', { timeout: 120_000 });
  await page.getByTestId('studio-why-undo-vocal').click();
  await expect(vocal).toContainText('We polished your vocal', { timeout: 120_000 });
  await expect(download).toBeVisible();
});

test('recording counts you in, lands the take where you started, and a new take replaces what it covers', async ({ page }) => {
  test.setTimeout(120_000);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto('/');
  await page.getByTestId('starter-beat-use-night-drive').click();
  const record = page.getByTestId('studio-record');
  await expect(record).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('studio-count-in-toggle')).toHaveAttribute('aria-pressed', 'true');
  const click = page.getByTestId('studio-click-toggle');
  await click.click();
  await expect(click).toHaveAttribute('aria-pressed', 'true');

  // first take, from the start: the headphones question comes once, then one bar of count-in with the mic meter showing
  await record.click();
  await expect(page.getByTestId('studio-headphones')).toBeVisible();
  await page.getByTestId('studio-headphones-yes').click();
  await expect(page.getByTestId('studio-count-in')).toBeVisible();
  await expect(page.getByTestId('studio-mic-level')).toBeVisible();
  await expect(page.getByTestId('studio-count-in')).toBeHidden({ timeout: 6_000 });
  await expect(page.getByTestId('studio-mic-level')).toBeVisible();
  await page.waitForTimeout(3000);
  await record.click();
  const clips = page.getByTestId('studio-clip');
  await expect(clips).toHaveCount(2, { timeout: 15_000 });
  const beatBox = (await clips.nth(0).boundingBox())!;
  const takeBox = (await clips.nth(1).boundingBox())!;
  expect(Math.abs(takeBox.x - beatBox.x)).toBeLessThan(1.5); // the take starts exactly where recording began
  await expect(record).toHaveText(/Record/);

  // second, shorter take over the start of the first: it replaces only what it covers
  await page.getByRole('button', { name: 'Back to the start' }).click();
  await record.click();
  await expect(page.getByTestId('studio-headphones')).toHaveCount(0);
  await expect(page.getByTestId('studio-count-in')).toBeVisible();
  await expect(page.getByTestId('studio-count-in')).toBeHidden({ timeout: 6_000 });
  await page.waitForTimeout(1200);
  await record.click();
  await expect(clips).toHaveCount(3, { timeout: 15_000 });
  const parts = await Promise.all([1, 2].map(async (i) => (await clips.nth(i).boundingBox())!));
  expect(Math.abs(parts[0].x - beatBox.x)).toBeLessThan(1.5);
  expect(Math.abs(parts[0].x + parts[0].width - parts[1].x)).toBeLessThan(1.5); // the rest of the first take follows on, no gap, no overlap

  // undo brings the first take back whole
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(clips).toHaveCount(2);
  const restored = (await clips.nth(1).boundingBox())!;
  expect(Math.abs(restored.width - takeBox.width)).toBeLessThan(1.5);
  expect(problems).toEqual([]);
});

test('studio onboarding tour does not cover the upload card', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('mode-tab-single').click();

  const tour = page.getByTestId('studio-tour-tooltip');
  const uploadCard = page.getByTestId('studio-upload-card');
  await expect(uploadCard).toBeVisible();

  const width = page.viewportSize()?.width ?? 1280;
  if (width < 900) {
    // On a phone the upload card already says what to do, so the tour waits until a song is added.
    await page.waitForTimeout(1500);
    await expect(tour).toHaveCount(0);
    return;
  }

  await expect(tour).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('studio-tour-title')).toContainText('Add your song');

  const [tourBox, uploadBox] = await Promise.all([
    tour.boundingBox(),
    uploadCard.boundingBox(),
  ]);

  expect(tourBox).not.toBeNull();
  expect(uploadBox).not.toBeNull();
  if (tourBox && uploadBox) {
    const intersects = !(
      tourBox.x > uploadBox.x + uploadBox.width ||
      tourBox.x + tourBox.width < uploadBox.x ||
      tourBox.y > uploadBox.y + uploadBox.height ||
      tourBox.y + tourBox.height < uploadBox.y
    );
    expect(intersects).toBe(false);
  }
});

test('single track upload advances to ready UI', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('mode-tab-single').click();

  const audioPath = path.resolve(process.cwd(), 'structure_test.wav');
  await page.getByTestId('single-upload-input').setInputFiles(audioPath);

  // Prove the upload reaches the actionable ready state: the result buttons, and the export behind
  // "More editing tools" (Simple mode keeps the timeline folded away).
  await expect(page.getByTestId('service-template-bar')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('service-template-master-loud')).toBeEnabled();
  await page.getByText('More editing tools (optional)').click();
  await expect(page.getByTestId('timeline-export-wav')).toBeVisible({ timeout: 30_000 });
});

test('friendly/advanced toggle works and advanced tools is not dead', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('mode-tab-single').click();

  const audioPath = path.resolve(process.cwd(), 'structure_test.wav');
  await page.getByTestId('single-upload-input').setInputFiles(audioPath);
  await expect(page.getByTestId('service-template-bar')).toBeVisible({ timeout: 60_000 });

  // Starts in Simple by default.
  const modeToggle = page.getByTestId('engine-mode-toggle');
  await expect(modeToggle).toHaveAttribute('aria-label', /^Simple mode/);
  await expect(page.getByTestId('advanced-tools-toggle')).toBeDisabled();

  // Toggle to Pro.
  await page.getByTestId('engine-mode-toggle').click();
  await expect(modeToggle).toHaveAttribute('aria-label', /^Pro mode/);
  await expect(page.getByTestId('advanced-tools-toggle')).toBeEnabled();

  // Open Advanced Tools modal.
  await page.getByTestId('advanced-tools-toggle').click();
  await expect(page.getByTestId('advanced-tools-modal')).toBeVisible();

  // Close it.
  await page.getByTestId('advanced-tools-close').click();
  await expect(page.getByTestId('advanced-tools-modal')).toHaveCount(0);
});
