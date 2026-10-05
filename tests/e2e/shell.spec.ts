import { expect, test } from '@playwright/test';

test('shell and role placeholders remain available offline', async ({ page, context }) => {
  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.goto('/owner');
  await expect(page.getByRole('heading', { name: 'Owner home' })).toBeVisible();
  await page.goto('/worker');
  await expect(page.getByRole('heading', { name: 'Worker home' })).toBeVisible();
  await context.setOffline(true);
  await page.goto('/owner');
  await expect(page.getByRole('heading', { name: 'Owner home' })).toBeVisible();
  await page.goto('/worker');
  await expect(page.getByRole('heading', { name: 'Worker home' })).toBeVisible();
});
