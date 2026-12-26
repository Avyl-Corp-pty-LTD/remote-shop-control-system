import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { localSupabaseEnvironment, requireLocalUrl } from '../../scripts/local-supabase-env.mjs';
import { bridgeCall, navigateInApp } from './support/inventory-browser';

const local = localSupabaseEnvironment();
const url = requireLocalUrl(local.API_URL);
const anon = local.ANON_KEY;
const service = local.SERVICE_ROLE_KEY;

async function request(path: string, token = anon, key = anon, method = 'GET', body?: unknown) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method !== 'GET' ? { Prefer: 'return=representation' } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  return { response, data };
}

async function makeUser(id: string, role: 'owner' | 'worker') {
  const email = `sprint115-${role}-${id}@example.test`;
  const password = `Sprint115-${id.slice(0, 8)}-Aa9!`;
  const made = await request('/auth/v1/admin/users', service, service, 'POST', {
    id,
    email,
    password,
    email_confirm: true,
  });
  expect(made.response.ok, JSON.stringify(made.data)).toBeTruthy();
  const login = await request('/auth/v1/token?grant_type=password', anon, anon, 'POST', {
    email,
    password,
  });
  expect(login.response.ok, JSON.stringify(login.data)).toBeTruthy();
  return login.data as { access_token: string; refresh_token: string };
}

async function rpc<T>(token: string, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await request(`/rest/v1/rpc/${name}`, token, anon, 'POST', args);
  expect(result.response.ok, `${name}: ${JSON.stringify(result.data)}`).toBeTruthy();
  return result.data as T;
}

async function submitCurrentStockCount(
  token: string,
  authority: {
    userId: string;
    shopId: string;
    membershipId: string;
    deviceId: string;
    sessionId: string;
  },
  localSequence: number,
) {
  const scope = await rpc<{
    blindContext: { closingAttemptSeq: number; visibilityGeneration: number; contextId: string };
    products: { productId: string; unitCode: string }[];
  }>(token, 'list_count_scope', {
    p_shop_id: authority.shopId,
    p_session_id: authority.sessionId,
  });
  const envelope = {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'stock.count_submit',
    payloadVersion: 1,
    shopId: authority.shopId,
    actorId: authority.userId,
    actorMembershipId: authority.membershipId,
    deviceId: authority.deviceId,
    localSequence,
    shopSessionId: authority.sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      countId: randomUUID(),
      closingAttemptSeq: scope.blindContext.closingAttemptSeq,
      blindContext: scope.blindContext,
      localUnsyncedPhysicalCount: 0,
      lines: scope.products.map((product) => ({
        productId: product.productId,
        unitCode: product.unitCode,
        entryMarker: 'entered',
        countedQuantityThousandths: '1000',
      })),
    },
  };
  return rpc<{ code: string }>(token, 'stock_count_submit', { p_envelope: envelope });
}

async function submitCurrentCashCount(
  token: string,
  authority: { userId: string; shopId: string; deviceId: string; sessionId: string },
  localSequence: number,
) {
  const context = await rpc<Record<string, unknown>>(token, 'get_cash_count_context', {
    p_shop_id: authority.shopId,
    p_session_id: authority.sessionId,
  });
  const envelope = {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'cash.count',
    payloadVersion: 2,
    shopId: authority.shopId,
    actorId: authority.userId,
    deviceId: authority.deviceId,
    localSequence,
    shopSessionId: authority.sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      countId: randomUUID(),
      countedCents: '10000',
      blindContext: context,
      localPhysicalOperationAttestation: {
        queued: 0,
        leased: 0,
        awaitingDependencies: 0,
        needsAttention: 0,
        rejected: 0,
        localRecovery: 0,
      },
    },
  };
  return rpc<{ code: string }>(token, 'cash_count', { p_envelope: envelope });
}

async function realWorker(page: Page) {
  const ids = {
    userId: randomUUID(),
    shopId: randomUUID(),
    membershipId: randomUUID(),
    deviceId: randomUUID(),
    sessionId: randomUUID(),
    productId: randomUUID(),
  };
  await page.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  const authority = await bridgeCall<{
    userId: string;
    shopId: string;
    membershipId: string;
    deviceId: string;
    sessionId: string;
    productId: string;
  }>(page, 'seedWorkerAuthority', true, false, ids);

  const ownerId = randomUUID();
  const ownerMembershipId = randomUUID();
  const workerAuth = await makeUser(authority.userId, 'worker');
  const ownerAuth = await makeUser(ownerId, 'owner');
  const shop = await request('/rest/v1/shops', service, service, 'POST', {
    id: authority.shopId,
    name: 'Sprint 11.5 integrated browser shop',
  });
  expect(shop.response.status, JSON.stringify(shop.data)).toBe(201);
  const members = await request('/rest/v1/shop_memberships', service, service, 'POST', [
    {
      id: authority.membershipId,
      shop_id: authority.shopId,
      user_id: authority.userId,
      role: 'worker',
    },
    { id: ownerMembershipId, shop_id: authority.shopId, user_id: ownerId, role: 'owner' },
  ]);
  expect(members.response.ok, JSON.stringify(members.data)).toBeTruthy();
  await rpc(workerAuth.access_token, 'register_device_actor', {
    p_shop_id: authority.shopId,
    p_device_id: authority.deviceId,
  });

  const owner = ownerAuth.access_token;
  await rpc(owner, 'open_shop_session', {
    p_session_id: authority.sessionId,
    p_shop_id: authority.shopId,
  });
  const priceId = randomUUID();
  await rpc(owner, 'create_product', {
    p_product_id: authority.productId,
    p_shop_id: authority.shopId,
    p_name: 'Integrated count item',
    p_kind: 'physical',
    p_unit_code: 'each',
    p_pricing_mode: 'fixed',
    p_price_id: priceId,
    p_price_cents: 100,
  });
  const openingEnvelope = {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'inventory.opening_balance',
    payloadVersion: 1,
    shopId: authority.shopId,
    actorId: ownerId,
    deviceId: randomUUID(),
    localSequence: 1,
    shopSessionId: authority.sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      openingId: randomUUID(),
      lines: [
        { lineId: randomUUID(), productId: authority.productId, quantityThousandths: '1000' },
      ],
    },
  };
  await rpc(owner, 'inventory_opening_balance', { p_envelope: openingEnvelope });
  await rpc(owner, 'record_opening_cash_float', {
    p_shop_id: authority.shopId,
    p_float_id: randomUUID(),
    p_shop_session_id: authority.sessionId,
    p_amount_cents: '10000',
  });
  await rpc(owner, 'set_cash_policy', {
    p_shop_id: authority.shopId,
    p_policy_id: randomUUID(),
    p_petty_cash_target_cents: '5000',
    p_banking_weekdays: [1, 2, 3, 4, 5],
  });
  await rpc(owner, 'activate_shop_session', { p_session_id: authority.sessionId });
  const enabled = await request(
    '/rest/v1/rpc/enable_closing_regime_activation',
    service,
    service,
    'POST',
    { p_capability_version: 'sprint-11.5-real-e2e-v1', p_enabled_by: ownerId },
  );
  expect(enabled.response.ok, JSON.stringify(enabled.data)).toBeTruthy();
  const activated = await request(
    '/rest/v1/rpc/activate_stock_count_regime',
    service,
    service,
    'POST',
    { p_shop_id: authority.shopId, p_activated_by: ownerId },
  );
  expect(activated.response.ok, JSON.stringify(activated.data)).toBeTruthy();
  await bridgeCall(page, 'setSupabaseSession', workerAuth.access_token, workerAuth.refresh_token);
  const visibleSession = await request(
    `/rest/v1/shop_sessions?select=id,state&shop_id=eq.${authority.shopId}`,
    workerAuth.access_token,
  );
  expect(visibleSession.response.ok, JSON.stringify(visibleSession.data)).toBeTruthy();
  expect(visibleSession.data).toHaveLength(1);
  await bridgeCall(page, 'requestStartup');
  await bridgeCall(page, 'requestRuntimeRefresh');
  await page.evaluate(() => window.dispatchEvent(new Event('avyl:projection-changed')));
  return {
    authority,
    worker: workerAuth.access_token,
    workerRefreshToken: workerAuth.refresh_token,
    owner: ownerAuth,
    ownerId,
    ownerMembershipId,
  };
}

test('real Worker closes a shop with blind cash count and canonical result', async ({ page }) => {
  const { authority, worker } = await realWorker(page);
  await expect(
    page.getByRole('heading', { name: /Today at Sprint 11\.5 integrated browser shop/i }),
  ).toBeVisible();
  await navigateInApp(page, '/worker/operations');
  await expect(page.getByText('Expected cash')).toBeVisible();

  await page.getByRole('button', { name: 'Start closing' }).click();
  await expect
    .poll(async () =>
      rpc(worker, 'get_cash_visibility_state', {
        p_shop_id: authority.shopId,
        p_session_id: authority.sessionId,
      }).then((value) => (value as { state: string }).state),
    )
    .toContain('CASH_BLIND_CLOSING_PRECOUNT');

  for (const path of [
    '/worker',
    '/worker/cash',
    '/worker/close',
    '/worker/cash-count',
    '/worker/deposit',
    '/worker/history',
  ]) {
    await navigateInApp(page, path);
    await expect(page.getByText(/Expected deposit|bankable amount|Available cash: R/i)).toHaveCount(
      0,
    );
    if (path === '/worker/cash-count')
      await expect(page.getByText('Expected cash', { exact: true })).toHaveCount(0);
    for (const sensitiveAmount of ['R100.00', 'R50.00', 'R0.00'])
      await expect(page.getByText(sensitiveAmount, { exact: true })).toHaveCount(0);
  }

  const scope = await rpc<{
    blindContext: { closingAttemptSeq: number; visibilityGeneration: number; contextId: string };
    products: { productId: string; unitCode: string }[];
  }>(worker, 'list_count_scope', {
    p_shop_id: authority.shopId,
    p_session_id: authority.sessionId,
  });
  const operationId = randomUUID();
  const stockEnvelope = {
    envelopeVersion: 1,
    operationId,
    operationType: 'stock.count_submit',
    payloadVersion: 1,
    shopId: authority.shopId,
    actorId: authority.userId,
    actorMembershipId: authority.membershipId,
    deviceId: authority.deviceId,
    localSequence: 1,
    shopSessionId: authority.sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      countId: randomUUID(),
      closingAttemptSeq: scope.blindContext.closingAttemptSeq,
      blindContext: scope.blindContext,
      localUnsyncedPhysicalCount: 0,
      lines: scope.products.map((product) => ({
        productId: product.productId,
        unitCode: product.unitCode,
        entryMarker: 'entered',
        countedQuantityThousandths: '1000',
      })),
    },
  };
  const stockResult = await rpc<{ code: string }>(worker, 'stock_count_submit', {
    p_envelope: stockEnvelope,
  });
  expect(stockResult.code).toBe('stock_count_recorded');
  // The stock RPC above ran through the real backend transport from this harness, so advance the
  // real browser device's durable sequence before its cash-count client submits the next operation.
  await bridgeCall(page, 'advanceDeviceSequenceAfterServerOperationForTest', 2);

  await navigateInApp(page, '/worker/cash-count');
  await expect(page.getByRole('heading', { name: 'Count cash' })).toBeVisible();
  await expect(page.getByText('Expected cash')).toHaveCount(0);
  await page.getByLabel('Total cash counted (R)').fill('100.00');
  await page.route('**/rest/v1/rpc/cash_count', async (route) => {
    const committed = await route.fetch();
    expect(committed.status()).toBe(200);
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'simulated response loss after server commit' }),
    });
  });
  await page.getByRole('button', { name: 'Submit count' }).click();
  const recoveryButton = page.getByRole('button', { name: 'Check saved result' });
  await expect(recoveryButton).toBeVisible();
  await recoveryButton.click();
  await page.unroute('**/rest/v1/rpc/cash_count');
  await expect(page.getByText('Expected cash')).toBeVisible();
  await expect(page.getByText('R100.00', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Difference')).toBeVisible();
  await expect(page.getByText('Expected deposit')).toBeVisible();
  await page.route('**/rest/v1/rpc/close_shop_session_v2', async (route) => {
    const committed = await route.fetch();
    expect(committed.status()).toBe(200);
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'simulated response loss after close commit' }),
    });
  });
  await page.getByRole('button', { name: 'Close shop' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: /no active closing count/i }),
  ).toBeVisible();
  const canonical = await rpc<{ mode: string; cashStatus: string }>(
    worker,
    'get_session_close_result',
    {
      p_shop_id: authority.shopId,
      p_session_id: authority.sessionId,
    },
  );
  expect(canonical.mode).toBe('normal');
  expect(canonical.cashStatus).toBe('satisfied');
  await bridgeCall(page, 'requestRuntimeRefresh');
  await page.evaluate(() => window.dispatchEvent(new Event('avyl:projection-changed')));
  await navigateInApp(page, '/worker');
  await expect(page.getByRole('button', { name: 'Start closing' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Count cash' })).toHaveCount(0);
  for (const actionName of ['New sale', 'Record expense']) {
    const actions = page.getByRole('button', { name: actionName, exact: true });
    await expect.poll(() => actions.count()).toBeGreaterThan(0);
    for (const action of await actions.all()) await expect(action).toBeDisabled();
  }
});

test('real Owner sees and closes the exact changing exception set without fabricated cash', async ({
  page,
}) => {
  const { authority, worker, owner, ownerId, ownerMembershipId } = await realWorker(page);
  await rpc(worker, 'begin_shop_closing_v2', {
    p_session_id: authority.sessionId,
    p_blind_contract: 3,
  });
  const ownerAuthority = {
    userId: ownerId,
    shopId: authority.shopId,
    membershipId: ownerMembershipId,
    deviceId: randomUUID(),
    sessionId: authority.sessionId,
    productId: authority.productId,
  };
  await bridgeCall(page, 'seedOwnerAuthority', ownerAuthority);
  await bridgeCall(page, 'setSupabaseSession', owner.access_token, owner.refresh_token);
  await page.evaluate(() => window.dispatchEvent(new Event('avyl:projection-changed')));
  await navigateInApp(page, '/owner');
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible();
  await expect(page.getByText('Missing: cash count, stock count')).toBeVisible();

  const prereq = await rpc<{ closingAttemptSeq: number }>(
    owner.access_token,
    'get_session_close_prerequisites',
    {
      p_shop_id: authority.shopId,
      p_session_id: authority.sessionId,
    },
  );
  const blockedClose = await request(
    '/rest/v1/rpc/close_shop_session_v2',
    owner.access_token,
    anon,
    'POST',
    {
      p_session_id: authority.sessionId,
      p_closing_attempt_seq: prereq.closingAttemptSeq,
      p_close_id: randomUUID(),
      p_blind_contract: {},
    },
  );
  expect(blockedClose.response.ok).toBeFalsy();
  expect(JSON.stringify(blockedClose.data)).toContain('close_blocked');

  await page.getByLabel('Reason').selectOption('device_or_system_failure');
  const acknowledgement = page.getByLabel('I understand these exact items will stay missing.');
  await acknowledgement.check();
  const close = page.getByRole('button', { name: 'Close with missing evidence' });
  await expect(close).toBeEnabled();

  const scope = await rpc<{
    blindContext: { closingAttemptSeq: number; visibilityGeneration: number; contextId: string };
    products: { productId: string; unitCode: string }[];
  }>(worker, 'list_count_scope', {
    p_shop_id: authority.shopId,
    p_session_id: authority.sessionId,
  });
  const stockEnvelope = {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'stock.count_submit',
    payloadVersion: 1,
    shopId: authority.shopId,
    actorId: authority.userId,
    actorMembershipId: authority.membershipId,
    deviceId: authority.deviceId,
    localSequence: 1,
    shopSessionId: authority.sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      countId: randomUUID(),
      closingAttemptSeq: scope.blindContext.closingAttemptSeq,
      blindContext: scope.blindContext,
      localUnsyncedPhysicalCount: 0,
      lines: scope.products.map((product) => ({
        productId: product.productId,
        unitCode: product.unitCode,
        entryMarker: 'entered',
        countedQuantityThousandths: '1000',
      })),
    },
  };
  const stockResult = await rpc<{ code: string }>(worker, 'stock_count_submit', {
    p_envelope: stockEnvelope,
  });
  expect(stockResult.code).toBe('stock_count_recorded');
  await page.evaluate(() => window.dispatchEvent(new Event('avyl:projection-changed')));
  await navigateInApp(page, '/owner/stock');
  // Let the Stock page actually render before returning: two back-to-back history pushes can be
  // batched into one render, in which case Home never remounts and keeps its earlier prerequisite read.
  await expect(
    page.getByRole('heading', { name: 'Shop Stock', exact: true, level: 1 }),
  ).toBeVisible();
  await navigateInApp(page, '/owner');
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible();
  await expect(page.getByText('Missing: cash count', { exact: true })).toBeVisible();
  await expect(acknowledgement).not.toBeChecked();
  await expect(close).toBeDisabled();
  await acknowledgement.check();
  await expect(close).toBeEnabled();
  await close.click();
  await expect(page.getByRole('heading', { name: 'Close result' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close with missing evidence' })).toHaveCount(0);

  const result = await rpc<{
    state: string;
    mode: string;
    cashCountId: string | null;
    countedCents: string | null;
    exception: { missingItems: string[] };
  }>(owner.access_token, 'get_session_close_result', {
    p_shop_id: authority.shopId,
    p_session_id: authority.sessionId,
  });
  expect(result).toMatchObject({
    state: 'closed',
    mode: 'exception',
    cashCountId: null,
    countedCents: null,
    exception: { missingItems: ['cash_count_missing'] },
  });
});

test('real Owner resume invalidates both evidence types for the next Worker attempt', async ({
  page,
}) => {
  const { authority, worker, workerRefreshToken, owner } = await realWorker(page);
  await page.getByRole('button', { name: 'Start closing' }).click();
  await expect
    .poll(async () =>
      rpc<{ state: string }>(worker, 'get_cash_visibility_state', {
        p_shop_id: authority.shopId,
        p_session_id: authority.sessionId,
      }).then((value) => value.state),
    )
    .toBe('CASH_BLIND_CLOSING_PRECOUNT');
  const closing = await rpc<{ closingAttemptSeq: number }>(worker, 'get_cash_count_context', {
    p_shop_id: authority.shopId,
    p_session_id: authority.sessionId,
  });
  const firstStock = await submitCurrentStockCount(worker, authority, 1);
  expect(firstStock.code).toBe('stock_count_recorded');
  const firstCash = await submitCurrentCashCount(worker, authority, 2);
  expect(firstCash.code).toBe('cash_counted');

  await bridgeCall(page, 'setSupabaseSession', owner.access_token, owner.refresh_token);
  await bridgeCall(page, 'requestStartup');
  await bridgeCall(page, 'requestRuntimeRefresh');
  await expect
    .poll(() => bridgeCall(page, 'readStartupState'))
    .toMatchObject({ state: 'ONLINE_READY', account: { role: 'owner' } });
  await page.evaluate(() => window.dispatchEvent(new Event('avyl:projection-changed')));
  await navigateInApp(page, '/owner');
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resume shop trading' })).toBeVisible();
  await page.getByRole('button', { name: 'Resume shop trading' }).click();
  await expect(page.getByRole('heading', { name: 'Resume this closing attempt?' })).toBeVisible();
  await expect(page.getByText(/Closing started/)).toBeVisible();
  await page.getByRole('button', { name: 'Confirm resume' }).click();
  await expect(page.getByText(/Trading · \d{4}-\d{2}-\d{2}/u)).toBeVisible();

  await bridgeCall(page, 'setSupabaseSession', worker, workerRefreshToken);
  await bridgeCall(page, 'requestStartup');
  await bridgeCall(page, 'requestRuntimeRefresh');
  await page.evaluate(() => window.dispatchEvent(new Event('avyl:projection-changed')));
  await navigateInApp(page, '/worker');
  await expect(page.getByRole('button', { name: 'Start closing' })).toBeVisible();
  await page.getByRole('button', { name: 'Start closing' }).click();
  await expect
    .poll(async () =>
      rpc<{ state: string }>(worker, 'get_cash_visibility_state', {
        p_shop_id: authority.shopId,
        p_session_id: authority.sessionId,
      }).then((value) => value.state),
    )
    .toBe('CASH_BLIND_CLOSING_PRECOUNT');
  const next = await rpc<{
    closingAttemptSeq: number;
    missingItems: string[];
    cashStatus: string;
    stockStatus: string;
  }>(owner.access_token, 'get_session_close_prerequisites', {
    p_shop_id: authority.shopId,
    p_session_id: authority.sessionId,
  });
  expect(next.closingAttemptSeq).toBeGreaterThan(closing.closingAttemptSeq);
  expect(next.missingItems).toContain('cash_count_missing');
  expect(next.missingItems).toContain('stock_count_missing');
  expect(next.cashStatus).toBe('missing');
  expect(next.stockStatus).toBe('missing');
});

test('real Worker visibility lease hides stale Expected when renewal cannot reach server', async ({
  page,
}) => {
  await page.clock.install({ time: new Date() });
  const { authority, worker } = await realWorker(page);
  await navigateInApp(page, '/worker/operations');
  await expect(page.getByText('R100.00', { exact: true })).toBeVisible();
  await page.route('**/rest/v1/rpc/get_cash_visibility_state', (route) =>
    route.fulfill({ status: 503, body: JSON.stringify({ message: 'renewal unavailable' }) }),
  );
  await rpc(worker, 'begin_shop_closing_v2', {
    p_session_id: authority.sessionId,
    p_blind_contract: 3,
  });
  // This second browser context changed canonical session state. Simulate the
  // supported cross-tab projection signal; it triggers a read but cannot renew
  // visibility on its own. The intercepted server read remains unavailable.
  await page.evaluate(() => window.dispatchEvent(new Event('avyl:projection-changed')));
  await page.clock.fastForward(31_000);
  await expect(
    page.getByText('Expected cash stays hidden while the shop is closing.'),
  ).toBeVisible();
  await expect(page.getByText('R100.00', { exact: true })).toHaveCount(0);
});
