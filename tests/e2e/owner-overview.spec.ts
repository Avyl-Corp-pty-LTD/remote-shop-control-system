import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  bootSignedIn,
  navigateInApp,
  stubRpc,
  type RecordedCall,
} from './support/inventory-browser';
import { overviewHandlers, type OverviewScenario } from './support/owner-overview-fixtures';

const SHOTS = process.env.OVERVIEW_SHOTS_OUT ?? 'test-results-overview/shots';

async function openOverview(page: Page, scenario: OverviewScenario) {
  const calls: RecordedCall[] = [];
  const { handlers, sessionState, sessionId } = overviewHandlers(scenario);
  await bootSignedIn(page, 'owner');
  const cors = { 'access-control-allow-origin': '*' };
  await page.route('**/rest/v1/shop_sessions**', (route) => {
    const row = sessionState
      ? {
          id: sessionId,
          shop_id: '00000000-0000-4000-8000-000000000000',
          state: sessionState.toLowerCase(),
          business_date: '2026-11-20',
          opened_at: '2026-11-20T05:58:00Z',
          created_at: '2026-11-20T05:58:00Z',
        }
      : null;
    const wantsObject = (route.request().headers()['accept'] ?? '').includes('pgrst.object');
    return route.fulfill({
      status: wantsObject && !row ? 406 : 200,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify(wantsObject ? (row ?? {}) : row ? [row] : []),
    });
  });
  await page.route('**/rest/v1/shop_session_state_history**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '[]' }),
  );
  await stubRpc(page, handlers, calls);
  await navigateInApp(page, '/owner');
  return calls;
}

test('a section reached from System status shows a visible focus ring', async ({ page }) => {
  await openOverview(page, 'trading');
  await expect(page.getByRole('heading', { name: 'System' })).toBeVisible();
  await navigateInApp(page, '/owner#system');
  const section = page.locator('#system');
  await expect(section).toBeFocused();
  const outline = await section.evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).toBe('solid');
});

test('Needs action opens Attention', async ({ page }) => {
  await openOverview(page, 'attention-heavy');
  await page.getByRole('link', { name: 'Needs action: 5 items. Open Attention' }).click();
  await expect(page).toHaveURL(/\/owner\/attention$/u);
});

for (const scenario of [
  'trading',
  'new-shop',
  'setup-open',
  'closing',
  'attention-heavy',
  'unavailable',
] as const) {
  test(`renders the ${scenario} Overview without horizontal overflow`, async ({ page }, info) => {
    await openOverview(page, scenario);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(400);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    if (overflow > 0) {
      const offenders = await page.evaluate(() => {
        const limit = document.documentElement.clientWidth;
        return [...document.querySelectorAll('.luna-ov *')]
          .filter((el) => el.getBoundingClientRect().right > limit + 0.5)
          .slice(0, 8)
          .map(
            (el) => `${el.tagName}.${el.className} ${Math.round(el.getBoundingClientRect().right)}`,
          );
      });
      console.log(`overflow ${overflow}px:`, offenders.join(' | '));
    }
    expect(overflow).toBeLessThanOrEqual(0);
    // The shell header landmark rule fails identically on the unchanged baseline; everything else
    // on the Overview must be clean.
    const axe = await new AxeBuilder({ page })
      .include('.luna-ov')
      .disableRules(['landmark-banner-is-top-level'])
      .analyze();
    expect(axe.violations, JSON.stringify(axe.violations, null, 1)).toEqual([]);
    await page.screenshot({
      path: `${SHOTS}/${info.project.name}-${scenario}.png`,
      fullPage: true,
    });
  });
}
