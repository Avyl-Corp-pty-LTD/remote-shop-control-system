import { expect, test } from '@playwright/test';
import {
  bootSignedIn,
  CORS,
  navigateInApp,
  stubRpc,
  type RecordedCall,
} from './support/inventory-browser';

async function prepareOwnerClosing(page: Parameters<typeof bootSignedIn>[0]) {
  const authority = await bootSignedIn(page, 'owner');
  let sessionState = 'closing';
  await page.route('**/rest/v1/shop_sessions*', (route) =>
    route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify({
        id: authority.sessionId,
        shop_id: authority.shopId,
        state: sessionState,
        business_date: '2026-10-13',
        opened_at: '2026-10-13T08:00:00Z',
        closed_at: sessionState === 'closed' ? '2026-10-13T17:00:00Z' : null,
        opened_by: authority.userId,
        closed_by: sessionState === 'closed' ? authority.userId : null,
        created_at: '2026-10-13T08:00:00Z',
      }),
    }),
  );
  await page.route('**/rest/v1/shop_session_state_history*', (route) =>
    route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '[]' }),
  );
  const calls: RecordedCall[] = [];
  return {
    authority,
    calls,
    setSessionState: (next: string) => {
      sessionState = next;
    },
  };
}

test('Owner resume warns that the closing attempt is cancelled', async ({ page }) => {
  const { calls, setSessionState } = await prepareOwnerClosing(page);
  await stubRpc(
    page,
    {
      get_session_close_prerequisites: () => ({
        state: 'closing',
        closingAttemptSeq: 4,
        missingItems: ['cash_count_missing', 'stock_count_missing'],
      }),
      resume_shop_trading: () => {
        setSessionState('active');
        return { state: 'active' };
      },
    },
    calls,
  );
  await navigateInApp(page, '/owner');
  await expect(page.getByRole('heading', { name: 'Owner home' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resume shop trading' })).toBeVisible();
  let confirmation = '';
  page.on('dialog', async (dialog) => {
    confirmation = dialog.message();
    await dialog.accept();
  });
  await page.getByRole('button', { name: 'Resume shop trading' }).click();
  await expect.poll(() => confirmation).toContain('This cancels the current closing attempt.');
  await expect(page.getByText('State: active')).toBeVisible();
  expect(calls.map((call) => call.name)).toContain('resume_shop_trading');
});

test('Owner exception close requires deliberate acknowledgement of the exact missing set', async ({
  page,
}) => {
  const { calls, setSessionState } = await prepareOwnerClosing(page);
  let acknowledged: unknown;
  await stubRpc(
    page,
    {
      get_session_close_prerequisites: () => ({
        state: 'closing',
        closingAttemptSeq: 4,
        missingItems: ['cash_count_missing', 'stock_count_missing'],
        cashStatus: 'missing',
        stockStatus: 'missing',
      }),
      close_shop_session_with_exception: (body) => {
        acknowledged = (body as { p_acknowledged_items: unknown }).p_acknowledged_items;
        setSessionState('closed');
        return { closed: true };
      },
      get_session_close_result: () => ({
        closeId: '6a1f0000-0000-4000-8000-000000000097',
        mode: 'exception',
        exception: true,
        cashStatus: 'missing_excepted',
        stockStatus: 'missing_excepted',
        expectedCents: null,
        countedCents: null,
        varianceCents: null,
      }),
    },
    calls,
  );

  await navigateInApp(page, '/owner');
  await expect(page.getByRole('heading', { name: 'Owner home' })).toBeVisible();

  await expect(page.getByText('Missing: cash count, stock count')).toBeVisible();
  await expect(page.getByText(/will not invent a cash count, stock count/)).toBeVisible();
  const close = page.getByRole('button', { name: 'Close with missing evidence' });
  await expect(close).toBeDisabled();
  await page.getByLabel('Reason').selectOption('device_or_system_failure');
  await page.getByLabel('I understand these exact items will stay missing.').check();
  await expect(close).toBeEnabled();
  await close.click();
  await expect.poll(() => acknowledged).toEqual(['cash_count_missing', 'stock_count_missing']);
  await expect(page.getByText('Close type')).toBeVisible();
  await expect(page.getByText('exception', { exact: true })).toBeVisible();
  expect(calls.map((call) => call.name)).toContain('close_shop_session_with_exception');
  await expect(page.getByText('Not counted')).toBeVisible();
  await expect(page.getByText('Not available')).toHaveCount(3);
});
