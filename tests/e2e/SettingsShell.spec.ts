import { expect, test } from '@playwright/test';

test('settings uses one surface and keeps its navigation', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('heading', { name: 'Settings', exact: true })).toHaveCount(1);
  await expect(settings.getByText('STUDIO SETTINGS', { exact: true })).toHaveCount(0);
  const close = settings.getByRole('button', { name: 'Close dialog' });
  await expect(close).toHaveCSS('width', '44px');
  await expect(close).toHaveCSS('height', '44px');
  await expect(close.locator('svg')).toHaveCSS('width', '16px');
  const studio = settings.getByRole('complementary', { name: 'Your studio' });
  await expect(studio.getByRole('button', { name: 'Processing history' })).toHaveCSS('font-size', '13px');
  await expect(studio.getByRole('button', { name: 'Processing history' })).toHaveCSS('background-color', 'rgba(27, 39, 51, 0.24)');
  await expect(studio.getByRole('button', { name: 'Processing history' })).toHaveCSS('border-top-color', 'rgb(80, 98, 119)');
  await expect.poll(() => studio.evaluate(group => {
    const rows = [...group.querySelectorAll('button')].map(button => button.getBoundingClientRect());
    return rows.length >= 5 && rows.every((row, i) =>
      row.height >= 44 && Math.abs(row.width - group.clientWidth) <= 1 &&
      (i === 0 || row.top >= rows[i - 1].bottom)
    );
  })).toBe(true);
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
