import { expect, test, type Page } from '@playwright/test';
import {
  bootSignedIn,
  navigateInApp,
  stubRpc,
  type RecordedCall,
} from './support/inventory-browser';

/**
 * Shop Cash: Overview stays read-only; Movements holds the actions, starting with opening cash.
 * Every backend response is a stub, so this proves rendering, wiring and the exact request sent. Server
 * authority (who may set opening cash, when, and idempotency) is proven by pgTAP suite 558.
 */
const SHOTS = process.env.CASH_SHOTS_OUT ?? 'test-results-cash/shots';
const SESSION = '5c000000-0000-4000-8000-000000000001';
const AS_OF = '2026-11-20T10:00:00Z';

type Server = {
  session: 'OPEN' | 'ACTIVE' | null;
  floatRecorded: boolean;
  writeError: string | null;
  summaryFailsAfterWrite: boolean;
  wrote: boolean;
};

const cashSummary = (server: Server) =>
  server.session === null
    ? {
        asOf: AS_OF,
        contractVersion: 2,
        status: 'NO_CURRENT_BUSINESS_SESSION',
        quality: 'UNKNOWN',
        custody: { outstandingHandoverCents: '0', items: [] },
      }
    : {
        asOf: AS_OF,
        contractVersion: 2,
        custody: { outstandingHandoverCents: '0', items: [] },
        status: 'AVAILABLE',
        quality: server.floatRecorded ? 'GOOD' : 'UNKNOWN',
        sessionId: SESSION,
        basisState: server.floatRecorded ? 'ESTABLISHED' : 'EXPECTED_UNKNOWN',
        basisSource: server.floatRecorded ? 'opening_float' : 'no_basis',
        expectedCents: server.floatRecorded ? '50000' : null,
        retainedTargetCents: null,
        expectedDepositCents: null,
        movementNetCents: '0',
        countState: 'NOT_SUBMITTED',
        possibleUnsynced: false,
        latestCount: null,
        deposits: [],
        movementTotals: {
          cashSalesCents: '0',
          cashExpensesCents: '0',
          depositsCents: '0',
          repaymentsCents: '0',
          cashCorrectionsNetCents: '0',
          cashRefundsNetCents: '0',
        },
        openRefundLifecycleItems: 0,
        awaitingCashOperations: 0,
      };

const sessionWindows = (server: Server) => ({
  asOf: AS_OF,
  status: server.session ? 'AVAILABLE' : 'NO_CURRENT_BUSINESS_SESSION',
  currentSession: server.session
    ? {
        sessionId: SESSION,
        state: server.session,
        businessDate: '2026-11-20',
        openedAt: '2026-11-20T06:00:00Z',
        closedAt: null,
        ordinal: 1,
        orderBasis: 'allocated',
        inProgress: true,
        continuesPastMidnight: false,
      }
    : null,
  windows: { TODAY: null, '7_TRADING_SESSIONS': null, '30_TRADING_SESSIONS': null },
  sessionCount: server.session ? 1 : 0,
});

async function boot(page: Page, server: Server) {
  const calls: RecordedCall[] = [];
  await bootSignedIn(page, 'owner');
  // The shop-session hook reads PostgREST tables rather than RPCs.
  await page.route('**/rest/v1/shop_sessions**', (route) => {
    const row = server.session
      ? {
          id: SESSION,
          shop_id: '00000000-0000-4000-8000-000000000000',
          state: server.session.toLowerCase(),
          business_date: '2026-11-20',
          opened_at: '2026-11-20T06:00:00Z',
          created_at: '2026-11-20T06:00:00Z',
        }
      : null;
    const wantsObject = (route.request().headers()['accept'] ?? '').includes('pgrst.object');
    return route.fulfill({
      status: wantsObject && !row ? 406 : 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(wantsObject ? (row ?? {}) : row ? [row] : []),
    });
  });
  await page.route('**/rest/v1/shop_session_state_history**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: '[]',
    }),
  );
  await stubRpc(
    page,
    {
      owner_cash_summary_v2: () => {
        if (server.wrote && server.summaryFailsAfterWrite) return { malformed: true };
        return cashSummary(server);
      },
      owner_session_windows: () => sessionWindows(server),
      luna_owner_setup_readiness_v1: () => ({ openingFloatRecorded: server.floatRecorded }),
    },
    calls,
  );
  // The write gets its own route (later routes win) so a refusal is a real HTTP error, as PostgREST sends.
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': '*',
  };
  await page.route('**/rest/v1/rpc/record_opening_cash_float', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    calls.push({ name: 'record_opening_cash_float', body: request.postDataJSON() as unknown });
    if (server.writeError) {
      return route.fulfill({
        status: 400,
        headers: cors,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'P0001', message: server.writeError }),
      });
    }
    server.floatRecorded = true;
    server.wrote = true;
    return route.fulfill({
      status: 200,
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'f', amount_cents: '0' }),
    });
  });
  return calls;
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-${name}.png` });
}
const noHorizontalScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

const fresh = (over: Partial<Server> = {}): Server => ({
  session: 'OPEN',
  floatRecorded: false,
  writeError: null,
  summaryFailsAfterWrite: false,
  wrote: false,
  ...over,
});
const writesOf = (calls: RecordedCall[]) =>
  calls.filter((call) => call.name === 'record_opening_cash_float');

test.describe('Shop Cash: opening cash on the Movements tab', () => {
  test('Overview is read-only and links an unset opening cash to Movements', async ({ page }) => {
    await boot(page, fresh());
    await navigateInApp(page, '/owner/cash/overview');
    await expect(page.getByText('Opening cash is not set')).toBeVisible();
    await expect(page.getByRole('textbox')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Opening cash' })).toHaveCount(0);
    await noHorizontalScroll(page);
    await shot(page, '1-overview-read-only-with-link');
    await page.getByRole('link', { name: 'Set opening cash' }).click();
    await expect(page).toHaveURL(/\/owner\/cash\/movements/u);
    await expect(page.getByRole('region', { name: 'Opening cash' })).toBeVisible();
  });

  test('sets R0.00 for an empty till after confirming, and sends exactly zero cents', async ({
    page,
  }) => {
    const calls = await boot(page, fresh());
    await navigateInApp(page, '/owner/cash/movements');
    const panel = page.getByRole('region', { name: 'Opening cash' });
    await expect(panel).toBeVisible();
    // The cash summary itself must have loaded: this guards against a stub the app silently rejects.
    await expect(page.getByText('Cash movements this session')).toBeVisible();
    await expect(page.getByRole('region', { name: 'What do you want to record?' })).toBeVisible();
    await noHorizontalScroll(page);
    await shot(page, '2-movements-opening-cash-form');

    await panel.getByLabel('Cash in the till (R)').fill('0');
    await panel.getByRole('button', { name: 'Set opening cash' }).click();
    await expect(panel.getByRole('group', { name: 'Confirm opening cash' })).toContainText('R0.00');
    expect(writesOf(calls)).toHaveLength(0);
    await shot(page, '3-confirm-r0');

    await panel.getByRole('button', { name: 'Confirm opening cash' }).click();
    await expect(panel.getByText(/Opening cash set to/u)).toContainText('R0.00');
    expect(writesOf(calls)).toHaveLength(1);
    expect(writesOf(calls)[0]!.body).toMatchObject({
      p_amount_cents: '0',
      p_shop_session_id: SESSION,
    });
    await expect(panel.getByRole('textbox')).toHaveCount(0);
    await noHorizontalScroll(page);
    await shot(page, '4-opening-cash-set');
  });

  test('refuses an invalid amount without sending anything', async ({ page }) => {
    const calls = await boot(page, fresh());
    await navigateInApp(page, '/owner/cash/movements');
    const panel = page.getByRole('region', { name: 'Opening cash' });
    await panel.getByLabel('Cash in the till (R)').fill('12.345');
    await panel.getByRole('button', { name: 'Set opening cash' }).click();
    await expect(panel.getByRole('alert')).toBeVisible();
    expect(writesOf(calls)).toHaveLength(0);
    await shot(page, '5-invalid-amount');
  });

  test('once trading has started, opening cash is not offered and the reason is clear', async ({
    page,
  }) => {
    const calls = await boot(page, fresh({ session: 'ACTIVE' }));
    await navigateInApp(page, '/owner/cash/movements');
    const panel = page.getByRole('region', { name: 'Opening cash' });
    await expect(panel).toContainText('Trading has started');
    await expect(panel.getByRole('textbox')).toHaveCount(0);
    expect(writesOf(calls)).toHaveLength(0);
    await shot(page, '6-trading-started-not-offered');
  });

  test('a shop that already has opening cash is shown it as set, with no form', async ({
    page,
  }) => {
    await boot(page, fresh({ floatRecorded: true }));
    await navigateInApp(page, '/owner/cash/movements');
    const panel = page.getByRole('region', { name: 'Opening cash' });
    await expect(panel).toContainText('Opening cash is set for this shop');
    await expect(panel.getByRole('textbox')).toHaveCount(0);
    await shot(page, '7-already-set');
  });

  test('a server refusal is explained and nothing is claimed as recorded', async ({ page }) => {
    await boot(page, fresh({ writeError: 'opening_float_already_initialized' }));
    await navigateInApp(page, '/owner/cash/movements');
    const panel = page.getByRole('region', { name: 'Opening cash' });
    await panel.getByLabel('Cash in the till (R)').fill('500');
    await panel.getByRole('button', { name: 'Set opening cash' }).click();
    await panel.getByRole('button', { name: 'Confirm opening cash' }).click();
    await expect(panel.getByRole('alert')).toContainText('cannot be changed');
    await expect(panel.getByText(/Opening cash set to/u)).toHaveCount(0);
    await shot(page, '8-server-refusal');
  });

  test('an accepted write followed by a failed refresh is still shown as recorded', async ({
    page,
  }) => {
    const calls = await boot(page, fresh({ summaryFailsAfterWrite: true }));
    await navigateInApp(page, '/owner/cash/movements');
    const panel = page.getByRole('region', { name: 'Opening cash' });
    await panel.getByLabel('Cash in the till (R)').fill('500');
    await panel.getByRole('button', { name: 'Set opening cash' }).click();
    await panel.getByRole('button', { name: 'Confirm opening cash' }).click();
    await expect(panel.getByText(/Opening cash set to/u)).toContainText('R500.00');
    await expect(panel.getByText(/could not refresh the figures/u)).toBeVisible({
      timeout: 20_000,
    });
    expect(writesOf(calls)).toHaveLength(1);
    await shot(page, '9-recorded-then-refresh-failed');
  });

  test('Add cash to the till and Owner withdrawal are honestly shown as not available', async ({
    page,
  }) => {
    await boot(page, fresh());
    await navigateInApp(page, '/owner/cash/movements');
    const guide = page.getByRole('region', { name: 'What do you want to record?' });
    await expect(guide.getByText('Not available yet')).toHaveCount(2);
    await expect(guide.getByRole('button')).toHaveCount(0);
    await guide.scrollIntoViewIfNeeded();
    await noHorizontalScroll(page);
    await shot(page, '10-record-guide');
  });
});
