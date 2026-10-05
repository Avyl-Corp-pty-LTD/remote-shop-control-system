import { expect, test } from '@playwright/test';

test('unconfigured build gives an explicit configuration state and protects routes', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.goto('/owner');
  await expect(page.getByRole('heading', { name: 'Configuration needed' })).toBeVisible();
  await page.goto('/worker');
  await expect(page.getByRole('heading', { name: 'Configuration needed' })).toBeVisible();
  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});
