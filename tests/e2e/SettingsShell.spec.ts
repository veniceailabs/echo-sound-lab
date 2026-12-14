import { expect, test } from '@playwright/test';

test('settings uses one surface and keeps its navigation', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('heading', { name: 'Settings', exact: true })).toHaveCount(1);
  await expect(settings.getByText('STUDIO SETTINGS', { exact: true })).toHaveCount(0);
  if (process.env.SETTINGS_SCREENSHOT_PATH && testInfo.project.name === 'iPhone 13') {
    await settings.screenshot({ path: process.env.SETTINGS_SCREENSHOT_PATH, animations: 'disabled' });
  }
  await expect(settings.locator('.esl-pack-mix-panel')).toHaveCount(0);
  await expect(settings.locator('.esl-pack-share-row')).toHaveCount(7);
  await expect.poll(() => settings.locator('.esl-pack-share-row').evaluateAll(rows => rows.every(row => {
    const label = row.querySelector('small');
    return !!label && label.getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom;
  }))).toBe(true);
  await expect(settings.locator('.esl-pack-share-settings-list')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect.poll(() => settings.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth + 1)).toBe(true);

  await settings.getByRole('button', { name: /Language/ }).click();
  const language = page.getByRole('dialog', { name: 'Choose your language' });
  await expect(language).toBeVisible();
  await expect(language.getByRole('radio', { name: 'English' })).toBeVisible();
  await language.getByRole('button', { name: /Back to Settings/ }).click();
  await expect(settings.getByRole('heading', { name: 'Your studio' })).toBeVisible();
  await settings.getByRole('button', { name: 'Close dialog' }).click();
  await expect(settings).toBeHidden();
});
