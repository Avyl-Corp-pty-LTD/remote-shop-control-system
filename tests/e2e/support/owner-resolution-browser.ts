import { expect, type BrowserContext, type Page } from '@playwright/test';
import { CORS, bridgeCall } from './inventory-browser';

// Sprint 13.4 E2E support: stubbed Owner reads, a test session token for the frozen transport,
// context-level RPC routing (shared by every tab of the context) and layout checks.

export const asOf = '2026-10-22T08:06:00.000Z';
export const zeroCounts = {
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
};
export function totals(count: number) {
  return {
    openParents: count,
    critical: count,
    actionRequired: 0,
    warning: 0,
    informational: 0,
    actionable: count,
    categories: {
      cashIntegrity: 0,
      stockIntegrity: 0,
      unresolvedOperations: count,
      credit: 0,
      stockLevel: 0,
      freshness: 0,
    },
    effectRisk: {
      NO_EXTERNAL_EFFECT: 0,
      POSSIBLE_CASH_CUSTODY: 0,
      POSSIBLE_EXTERNAL_PAYMENT: 0,
      POSSIBLE_PHYSICAL_GOODS: 0,
      POSSIBLE_COMBINED: count,
      UNKNOWN_EFFECT: 0,
    },
  };
}
export function attentionPage(items: unknown[]) {
  return {
    asOf,
    status: 'AVAILABLE',
    items,
    count: items.length,
    totals: totals(items.length),
    hasMore: false,
    nextCursor: null,
  };
}

export type Handler = (body: Record<string, unknown>) => unknown | Promise<unknown>;
export type Reply =
  | { status: number; body: unknown }
  | { hold: Promise<{ status: number; body: unknown }> };

/** Owner reads every Owner page may issue; specs override what they exercise. */
export function baseOwnerReads(sessionActive: boolean): Record<string, Handler> {
  const sessionId = '2e000000-0000-4000-8000-0000000000f1';
  return {
    owner_home_summary: () => ({
      asOf,
      quality: 'GOOD',
      currentSession: { status: 'NO_CURRENT_BUSINESS_SESSION', session: null },
      sales: {
        status: 'NO_CURRENT_BUSINESS_SESSION',
        quality: 'GOOD',
        grossSalesCents: '0',
        transactionCount: 0,
      },
      cash: {
        status: 'NO_CURRENT_BUSINESS_SESSION',
        quality: 'GOOD',
        basisState: null,
        expectedCents: null,
        countState: null,
        varianceCents: null,
        possibleUnsynced: false,
      },
      stock: {
        status: 'AVAILABLE',
        quality: 'GOOD',
        counts: zeroCounts,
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
      refundLifecycle: {
        unresolvedAttempts: 0,
        executedNotCompleted: 0,
        revokedAuthorizerUntouched: 0,
        nearExpiry: 0,
      },
    }),
    owner_session_windows: () => ({
      asOf,
      status: sessionActive ? 'AVAILABLE' : 'NO_CURRENT_BUSINESS_SESSION',
      currentSession: sessionActive
        ? {
            sessionId,
            state: 'ACTIVE',
            businessDate: '2026-10-22',
            openedAt: '2026-10-22T06:00:00.000Z',
            closedAt: null,
            ordinal: 1,
            orderBasis: 'allocated',
            inProgress: true,
            continuesPastMidnight: false,
          }
        : null,
      windows: { TODAY: null, '7_TRADING_SESSIONS': null, '30_TRADING_SESSIONS': null },
      sessionCount: sessionActive ? 1 : 0,
    }),
    owner_freshness_summary: () => ({
      asOf,
      status: 'AVAILABLE',
      quality: 'GOOD',
      lastOperationAt: null,
      devices: [],
    }),
    owner_attention_page: () => attentionPage([]),
    owner_activity_page: () => ({
      asOf,
      status: 'AVAILABLE',
      items: [],
      limit: 5,
      hasMore: false,
      nextCursor: null,
    }),
    owner_sales_summary: (body) => ({
      asOf,
      status: 'NO_CURRENT_BUSINESS_SESSION',
      quality: 'GOOD',
      window: body.p_window,
      grossSalesCents: '0',
      transactionCount: 0,
      cashCents: '0',
      cardCents: '0',
      creditCents: '0',
      unallocatedTenderCents: '0',
      averageBasketNumeratorCents: '0',
      averageBasketDenominator: 0,
      sessions: [],
      topProductsByQuantity: [],
      topProductsByRevenue: [],
      recentSales: [],
    }),
    owner_cash_summary_v2: () => ({ asOf, status: 'NO_CURRENT_BUSINESS_SESSION', quality: 'GOOD' }),
    owner_stock_summary: () => ({
      asOf,
      sourceAsOf: asOf,
      status: 'AVAILABLE',
      quality: 'GOOD',
      countState: 'NO_CLOSING_IN_PROGRESS',
      countSessionId: null,
      closingAttemptSeq: null,
      counts: zeroCounts,
      unresolvedDiscrepancyCount: 0,
      reconciliationRequiredCount: 0,
      receivingExceptionCount: 0,
      inTransitThousandths: '0',
      possibleUnsynced: false,
    }),
    owner_credit_summary: () => ({
      asOf,
      asOfDate: '2026-10-22',
      status: 'AVAILABLE',
      quality: 'GOOD',
      outstandingCents: '0',
      customerCount: 0,
      overdueCents: '0',
      overdueCustomers: 0,
      bannedCustomers: 0,
      repaymentsCurrentSessionCents: '0',
      customersWithHeadroom: 0,
      recentCreditSales: [],
      customers: [],
    }),
    get_session_close_prerequisites: () => ({ state: 'closed', missingItems: [] }),
    list_stock_products: () => [],
    list_excess_delivery_attention: () => ({
      items: [],
      hasMore: false,
      nextCursor: null,
      totalCount: '0',
    }),
    list_emergency_cost_attention: () => [],
    list_stock_reconciliation: () => [],
    get_stock_reconciliation_status: () => ({ status: 'AVAILABLE' }),
  };
}

export interface RoutedCall {
  readonly name: string;
  readonly body: Record<string, unknown>;
}

/**
 * Routes every RPC of the context (all tabs) through `handlers`. A handler may return
 * `{ reply }` with a status, or `{ hold }` to keep the response pending until the test releases it.
 */
export async function routeRpc(
  target: BrowserContext | Page,
  handlers: Record<string, Handler>,
  calls: RoutedCall[],
) {
  await target.route('**/rest/v1/rpc/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const name = new URL(request.url()).pathname.split('/').pop() ?? '';
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
    calls.push({ name, body });
    const handler = handlers[name];
    if (!handler)
      return route.fulfill({
        status: 404,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'PGRST202', message: `Not stubbed: ${name}` }),
      });
    const value = await handler(body);
    const reply =
      value && typeof value === 'object' && 'hold' in value
        ? await (value as { hold: Promise<{ status: number; body: unknown }> }).hold
        : value && typeof value === 'object' && 'reply' in value
          ? (value as { reply: { status: number; body: unknown } }).reply
          : { status: 200, body: value };
    try {
      await route.fulfill({
        status: reply.status,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify(reply.body),
      });
    } catch {
      // The page was closed or reloaded while the response was held (J-T56 crash run).
    }
  });
}

/** A deferred response the test releases explicitly (delay, reorder or drop). */
export function heldResponse() {
  let release: (value: { status: number; body: unknown }) => void = () => undefined;
  const hold = new Promise<{ status: number; body: unknown }>((resolve) => {
    release = resolve;
  });
  return { hold, release };
}

export function outcome(
  envelope: Record<string, unknown>,
  state: 'accepted' | 'rejected',
  code: string,
  replayed = false,
) {
  return {
    kind: 'result',
    operationId: envelope.operationId,
    state,
    code,
    metadata: {},
    payloadHash: 'e'.repeat(64),
    receivedAt: '2026-10-22T08:10:00.000Z',
    processedAt: '2026-10-22T08:10:01.000Z',
    replayed,
  };
}

function base64Url(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** Installs a live auth session so the frozen transport can send (signature is not checked). */
export async function installTestSession(page: Page, userId: string) {
  const token = `${base64Url({ alg: 'HS256', typ: 'JWT' })}.${base64Url({
    sub: userId,
    aud: 'authenticated',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.e2e`;
  await bridgeCall(page, 'setSupabaseSession', token, 'e2e-refresh-token');
}

/** RESP-T1: no horizontal page scroll at the current viewport. */
export async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

export const RESPONSIVE_WIDTHS = [360, 768, 900, 1280] as const;
