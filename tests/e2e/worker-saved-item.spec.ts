import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { bridgeCall, CORS } from './support/inventory-browser';
import { expectNoHorizontalScroll, RESPONSIVE_WIDTHS } from './support/owner-resolution-browser';

// Sprint 13.4 Worker saved items in a real browser (design §6.1–§6.3): list → detail for a
// LOCAL_RECOVERY sale, A11Y-T1 (axe on detail and dialog), A11Y-T2 keyboard-only dialog,
// RESP-T1 widths and the "not on this tablet" route for an unknown id. No RPC is issued by viewing.

async function bootWorker(page: Page) {
  await page.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  const authority = await bridgeCall<{ userId: string; shopId: string; sessionId: string }>(
    page,
    'seedWorkerAuthority',
  );
  // The latest session read returns the seeded active session (W-WF4 precondition).
  await page.route('**/rest/v1/shop_sessions**', (route) =>
    route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify({
        id: authority.sessionId,
        shop_id: authority.shopId,
        state: 'active',
        business_date: '2026-10-22',
        opened_at: '2026-10-22T06:00:00.000Z',
        created_at: '2026-10-22T06:00:00.000Z',
      }),
    }),
  );
  await page.route('**/rest/v1/shop_session_state_history**', (route) =>
    route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '[]' }),
  );
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();
  return authority;
}

/**
 * A11Y-T1 requires zero serious or critical violations. The Worker shell's nested <main>
 * (App `main.app-shell` around WorkerShell `main.worker-main`) is a pre-existing moderate
 * best-practice finding on every Worker page, outside this sprint's scope.
 */
async function axeClean(page: Page, label: string) {
  const result = await new AxeBuilder({ page }).analyze();
  const blocking = result.violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical',
  );
  expect(blocking, `${label}: ${JSON.stringify(blocking)}`).toEqual([]);
}

test('Worker opens a kept sale, sees its status and tablet reference, and the send dialog is keyboard-accessible', async ({
  page,
}) => {
  const rpcCalls: string[] = [];
  await page.route('**/rest/v1/rpc/**', (route) => {
    rpcCalls.push(new URL(route.request().url()).pathname.split('/').pop() ?? '');
    return route.abort();
  });
  const authority = await bootWorker(page);
  const row = await bridgeCall<{ operationId: string }>(page, 'enqueueSale', {
    userId: authority.userId,
  });
  await bridgeCall(
    page,
    'markOutboxLocalRecoveryForTest',
    row.operationId,
    'local_sequence_conflict',
  );
  await page.evaluate(() => window.dispatchEvent(new Event('avyl:projection-changed')));

  const menu = page.getByRole('button', { name: 'Menu' });
  if (await menu.isVisible()) {
    await menu.click();
    await page
      .getByRole('navigation', { name: 'Worker menu navigation' })
      .getByRole('link', { name: 'Saved work & sync' })
      .click();
  } else {
    await page
      .getByRole('navigation', { name: 'Worker navigation' })
      .getByRole('link', { name: 'Saved work & sync' })
      .click();
  }
  const link = page.getByRole('link', { name: /Sale.*Kept on this tablet/ });
  await expect(link).toBeVisible();
  await expect(page.locator('body')).not.toContainText(row.operationId);
  await link.click();
  await expect(
    page.getByRole('status', { name: 'Status' }).getByText('Kept on this tablet'),
  ).toBeVisible();
  await expect(page.getByText("This tablet's numbering did not match the server.")).toBeVisible();
  await expect(page.getByText('On this tablet only — not a shop record')).toBeVisible();
  await expect(page.getByText(/^[0-9A-F]{6}-\d{6}$/u)).toBeVisible();
  await axeClean(page, 'local recovery detail');

  const send = page.getByRole('button', { name: 'Send to Owner for review' });
  await expect(send).toBeEnabled();
  await send.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Send this entry to the Owner?' });
  await expect(
    dialog.getByRole('heading', { name: 'Send this entry to the Owner?' }),
  ).toBeFocused();
  await axeClean(page, 'send dialog');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(send).toBeFocused();

  for (const width of RESPONSIVE_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoHorizontalScroll(page);
  }
  // Viewing never sends anything; nothing was confirmed.
  expect(rpcCalls.filter((name) => name === 'recovery_claim_submit')).toEqual([]);
  expect(
    await bridgeCall<Array<{ operationId: string; deliveryState: string }>>(page, 'readOutbox'),
  ).toEqual([
    expect.objectContaining({ operationId: row.operationId, deliveryState: 'LOCAL_RECOVERY' }),
  ]);
});

test('SEC-T5 another id on the Worker detail route reveals nothing', async ({ page }) => {
  await bootWorker(page);
  await page.evaluate(() => {
    window.history.pushState({}, '', '/worker/saved/2c000000-0000-4000-8000-0000000000ff');
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  });
  await expect(
    page.getByRole('heading', { name: 'This item is not on this tablet for your account.' }),
  ).toBeVisible();
  await axeClean(page, 'not on this tablet');
});
