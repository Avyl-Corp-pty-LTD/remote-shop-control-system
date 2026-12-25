import { expect, type Page } from '@playwright/test';

/**
 * Shared browser fixtures for the Sprint 11.4 inventory specs. The browser proves routing, rendering,
 * interaction, client state, durable attempt wiring and request shape. Server authority (RLS, locks,
 * idempotency, state transitions, stock and cash effects) is proven by the pgTAP and API suites.
 */
type E2EBridge = Record<string, (...args: unknown[]) => unknown>;

export interface RecordedCall {
  readonly name: string;
  readonly body: unknown;
}

export interface SeededAuthority {
  readonly role: 'owner' | 'worker';
  readonly userId: string;
  readonly shopId: string;
  readonly membershipId: string;
  readonly deviceId: string;
  readonly sessionId: string;
}

export interface SeededAttempt {
  readonly attemptId: string;
  readonly operationId: string;
  readonly state: 'PREPARED' | 'SUBMITTED';
  readonly actorId: string;
  readonly shopId: string;
}

export interface LocalAttempt {
  readonly state: string;
  readonly terminalOutcome: string | null;
  readonly resultCode: string | null;
  readonly operationType: string;
  readonly localSequence: number;
}

export async function bridgeCall<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ callName, callArgs }) => {
      const bridge = (window as Window & { __avylE2E?: E2EBridge }).__avylE2E;
      if (!bridge) throw new Error('Production AVYL E2E bridge is unavailable.');
      return (await bridge[callName]!(...callArgs)) as T;
    },
    { callName: method, callArgs: args },
  );
}

export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

/** Boots a signed-in Owner or Worker through the bridge, with the auth user endpoint stubbed. */
export async function bootSignedIn(
  page: Page,
  role: 'owner' | 'worker',
  beforeAuthorityReady?: () => Promise<void>,
): Promise<SeededAuthority> {
  await page.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
  let userId = '';
  await page.route('**/auth/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/user'))
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: userId,
          aud: 'authenticated',
          role: 'authenticated',
          email: `${role}@example.test`,
          app_metadata: {},
          user_metadata: {},
          created_at: new Date().toISOString(),
        }),
      });
    return route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'invalid_grant', error_description: 'E2E stub' }),
    });
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  // Install per-test RPC handlers before the test bridge publishes ONLINE_READY. Otherwise the
  // app's eager Owner/Worker reads can race a fast local Supabase response and bypass the fixture.
  await beforeAuthorityReady?.();
  const authority = await bridgeCall<SeededAuthority>(
    page,
    role === 'owner' ? 'seedOwnerAuthority' : 'seedWorkerAuthority',
  );
  userId = authority.userId;
  await bridgeCall(page, 'setSupabaseIdentity', authority.userId);
  return authority;
}

/** Client-side navigation: the seeded authority is kept and the app does not reload. */
export async function navigateInApp(page: Page, path: string) {
  await page.evaluate((target) => {
    window.history.pushState({}, '', target);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, path);
}

/**
 * Records every inventory-related request and answers it from the given handlers. A missing handler
 * answers 404 so an unexpected call is visible in the test, not silently accepted.
 */
export async function stubRpc(
  page: Page,
  handlers: Record<string, (body: unknown) => unknown>,
  calls: RecordedCall[],
) {
  await page.route('**/rest/v1/rpc/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const name = new URL(request.url()).pathname.split('/').pop() ?? '';
    const body = request.postDataJSON() as unknown;
    calls.push({ name, body });
    const handler = handlers[name];
    if (!handler)
      return route.fulfill({
        status: 404,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'PGRST202', message: `Not stubbed: ${name}` }),
      });
    return route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify(handler(body)),
    });
  });
}

/** Answers the single read the Owner recovery panel makes for a SUBMITTED entry. */
export async function stubOperationsRead(page: Page, rows: unknown[], calls: RecordedCall[]) {
  await page.route('**/rest/v1/operations*', (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    calls.push({ name: 'operations', body: new URL(request.url()).search });
    return route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify(rows),
    });
  });
}

export async function readAttempt(page: Page, attemptId: string): Promise<LocalAttempt | null> {
  return bridgeCall<LocalAttempt | null>(page, 'readInventoryAttempt', attemptId);
}

export async function expectNoCall(calls: RecordedCall[], name: string) {
  expect(calls.filter((call) => call.name === name)).toHaveLength(0);
}

export async function expectOneCall(calls: RecordedCall[], name: string) {
  expect(calls.filter((call) => call.name === name)).toHaveLength(1);
}
