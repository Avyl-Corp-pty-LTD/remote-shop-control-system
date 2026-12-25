import { expect, test } from '@playwright/test';
import {
  bootSignedIn,
  navigateInApp,
  stubRpc,
  type RecordedCall,
} from './support/inventory-browser';

function expectOwnerReadsAfterMutation(calls: RecordedCall[], mutation: string) {
  const mutationIndex = calls.findIndex((call) => call.name === mutation);
  expect(mutationIndex).toBeGreaterThanOrEqual(0);
  for (const readName of ['owner_session_windows', 'owner_home_summary', 'owner_cash_summary_v2']) {
    const lastReadIndex = calls
      .map((call, index) => (call.name === readName ? index : -1))
      .reduce((latest, index) => Math.max(latest, index), -1);
    expect(lastReadIndex, `${readName} should refetch after ${mutation}`).toBeGreaterThan(
      mutationIndex,
    );
  }
}

async function prepareOwnerClosing(page: Parameters<typeof bootSignedIn>[0]) {
  const authority = await bootSignedIn(page, 'owner');
  let sessionState = 'closing';
  let canonicalReads = 0;
  const readCanonicalSession = () => {
    canonicalReads += 1;
    const state = sessionState.toUpperCase();
    return {
      asOf: new Date(Date.parse('2026-10-16T10:00:00.000Z') + canonicalReads * 1000).toISOString(),
      status: 'AVAILABLE',
      currentSession: {
        sessionId: authority.sessionId,
        state,
        businessDate: '2026-10-13',
        openedAt: '2026-10-13T08:00:00.000Z',
        closedAt: state === 'CLOSED' ? '2026-10-13T17:00:00.000Z' : null,
        ordinal: 1,
        orderBasis: 'allocated',
        inProgress: state !== 'CLOSED',
        continuesPastMidnight: false,
      },
      windows: {
        TODAY: {
          sessionIds: [authority.sessionId],
          count: 1,
          inProgress: state !== 'CLOSED',
          orderUncertain: false,
        },
        '7_TRADING_SESSIONS': null,
        '30_TRADING_SESSIONS': null,
      },
      sessionCount: 1,
    };
  };
  const calls: RecordedCall[] = [];
  return {
    authority,
    calls,
    readCanonicalSession,
    getCanonicalReadCount: () => canonicalReads,
    getReadCount: (name: string) => calls.filter((call) => call.name === name).length,
    readHomeSummary: () => ({
      asOf: new Date(Date.parse('2026-10-16T10:10:00.000Z') + canonicalReads * 1000).toISOString(),
      quality: 'GOOD',
      currentSession: {
        status: 'AVAILABLE',
        session: {
          sessionId: authority.sessionId,
          state: sessionState.toUpperCase(),
          businessDate: '2026-10-13',
          inProgress: sessionState !== 'closed',
        },
      },
      sales: {
        status: 'NO_CURRENT_BUSINESS_SESSION',
        quality: 'GOOD',
        grossSalesCents: '0',
        transactionCount: 0,
      },
      cash: {
        status: 'AVAILABLE',
        quality: 'GOOD',
        basisState: 'ESTABLISHED',
        expectedCents: '0',
        countState: 'NOT_SUBMITTED',
        varianceCents: null,
        possibleUnsynced: false,
      },
      stock: {
        status: 'AVAILABLE',
        quality: 'GOOD',
        counts: {
          physical: 0,
          active: 0,
          inactive: 0,
          negative: 0,
          notInitialized: 0,
          sellable: 0,
          inStockWithThreshold: 0,
          outOfStock: 0,
          lowStock: 0,
          missingThreshold: 0,
        },
        countState: 'NO_CLOSING_IN_PROGRESS',
        possibleUnsynced: false,
      },
      credit: {
        status: 'AVAILABLE',
        quality: 'GOOD',
        outstandingCents: '0',
        overdueCents: '0',
        bannedCustomers: 0,
      },
      attention: { status: 'AVAILABLE', actionableCount: 0, hasMore: false },
      freshness: { status: 'AVAILABLE', quality: 'GOOD', devices: [] },
    }),
    readCashSummary: () => ({
      asOf: new Date(Date.parse('2026-10-16T10:20:00.000Z') + canonicalReads * 1000).toISOString(),
      status: 'AVAILABLE',
      quality: 'GOOD',
      sessionId: authority.sessionId,
      basisState: 'ESTABLISHED',
      expectedCents: '0',
      countState: 'NOT_SUBMITTED',
      possibleUnsynced: false,
      latestCount: null,
    }),
    setSessionState: (next: string) => {
      sessionState = next;
    },
    getSessionState: () => sessionState,
  };
}

test('Owner resume warns that the closing attempt is cancelled', async ({ page }) => {
  const {
    authority,
    calls,
    setSessionState,
    readCanonicalSession,
    getCanonicalReadCount,
    getReadCount,
    readHomeSummary,
    readCashSummary,
    getSessionState,
  } = await prepareOwnerClosing(page);
  await stubRpc(
    page,
    {
      owner_session_windows: readCanonicalSession,
      owner_closing_context: () => ({
        asOf: new Date(Date.parse('2026-10-16T10:05:00.000Z') + calls.length * 1000).toISOString(),
        sessionId: authority.sessionId,
        state: getSessionState(),
        closingAttemptSeq: getSessionState() === 'closing' ? 4 : null,
        closingStartedAt: getSessionState() === 'closing' ? '2026-10-13T09:00:00.000Z' : null,
      }),
      owner_home_summary: readHomeSummary,
      owner_cash_summary_v2: readCashSummary,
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
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resume shop trading' })).toBeVisible();
  const homeReadsBeforeResume = getReadCount('owner_home_summary');
  const cashReadsBeforeResume = getReadCount('owner_cash_summary_v2');
  await page.getByRole('button', { name: 'Resume shop trading' }).click();
  await expect(page.getByRole('heading', { name: 'Resume this closing attempt?' })).toBeVisible();
  await expect(page.getByText(/Closing started/)).toBeVisible();
  await page.getByRole('button', { name: 'Confirm resume' }).click();
  await expect(page.getByText(/Trading · \d{4}-\d{2}-\d{2}/u)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resume shop trading' })).toHaveCount(0);
  await expect.poll(() => getCanonicalReadCount()).toBeGreaterThan(1);
  await expect
    .poll(() => getReadCount('owner_home_summary'))
    .toBeGreaterThan(homeReadsBeforeResume);
  await expect
    .poll(() => getReadCount('owner_cash_summary_v2'))
    .toBeGreaterThan(cashReadsBeforeResume);
  expectOwnerReadsAfterMutation(calls, 'resume_shop_trading');
  expect(calls.map((call) => call.name)).toContain('resume_shop_trading');
});

test('Owner exception close requires deliberate acknowledgement of the exact missing set', async ({
  page,
}) => {
  const {
    calls,
    setSessionState,
    readCanonicalSession,
    getCanonicalReadCount,
    getReadCount,
    readHomeSummary,
    readCashSummary,
  } = await prepareOwnerClosing(page);
  let acknowledged: unknown;
  await stubRpc(
    page,
    {
      owner_session_windows: readCanonicalSession,
      owner_home_summary: readHomeSummary,
      owner_cash_summary_v2: readCashSummary,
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
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible();

  await expect(page.getByText('Missing: cash count, stock count')).toBeVisible();
  const homeReadsBeforeClose = getReadCount('owner_home_summary');
  const cashReadsBeforeClose = getReadCount('owner_cash_summary_v2');
  await expect(page.getByText(/will not invent a cash count, stock count/)).toBeVisible();
  const close = page.getByRole('button', { name: 'Close with missing evidence' });
  await expect(close).toBeDisabled();
  await page.getByLabel('Reason').selectOption('device_or_system_failure');
  await page.getByLabel('I understand these exact items will stay missing.').check();
  await expect(close).toBeEnabled();
  await close.click();
  await expect.poll(() => acknowledged).toEqual(['cash_count_missing', 'stock_count_missing']);
  await expect(page.getByText('Close type')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Close result' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close with missing evidence' })).toHaveCount(0);
  await expect.poll(() => getCanonicalReadCount()).toBeGreaterThan(1);
  await expect.poll(() => getReadCount('owner_home_summary')).toBeGreaterThan(homeReadsBeforeClose);
  await expect
    .poll(() => getReadCount('owner_cash_summary_v2'))
    .toBeGreaterThan(cashReadsBeforeClose);
  expectOwnerReadsAfterMutation(calls, 'close_shop_session_with_exception');
  await expect(page.getByText('exception', { exact: true })).toBeVisible();
  expect(calls.map((call) => call.name)).toContain('close_shop_session_with_exception');
  await expect(page.getByText('Not counted')).toBeVisible();
  await expect(page.getByText('Not available')).toHaveCount(3);
});
