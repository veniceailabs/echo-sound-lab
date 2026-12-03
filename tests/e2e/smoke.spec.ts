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
  await page.waitForTimeout(4000);
  await page.getByTestId('studio-record').click();
  await expect(page.getByTestId('studio-clip')).toHaveCount(2, { timeout: 15_000 });
  await page.getByTestId('studio-finish').click();
  const download = page.getByTestId('studio-download');
  await expect(download).toBeVisible({ timeout: 120_000 });
  const bytes = await download.evaluate(async (a) => (await (await fetch((a as HTMLAnchorElement).href)).arrayBuffer()).byteLength);
  expect(bytes).toBeGreaterThan(1_000_000);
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
  await expect(page.getByText('Simple mode', { exact: true })).toBeVisible();
  await expect(page.getByTestId('advanced-tools-toggle')).toBeDisabled();

  // Toggle to Pro.
  await page.getByTestId('engine-mode-toggle').click();
  await expect(page.getByText('Pro mode', { exact: true })).toBeVisible();
  await expect(page.getByTestId('advanced-tools-toggle')).toBeEnabled();

  // Open Advanced Tools modal.
  await page.getByTestId('advanced-tools-toggle').click();
  await expect(page.getByTestId('advanced-tools-modal')).toBeVisible();

  // Close it.
  await page.getByTestId('advanced-tools-close').click();
  await expect(page.getByTestId('advanced-tools-modal')).toHaveCount(0);
});
