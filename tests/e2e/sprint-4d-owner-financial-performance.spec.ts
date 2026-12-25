import { createHmac, randomUUID } from 'node:crypto';
import { expect, test, type Page, type Request } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { requireDisposableE2ETarget } from './support/disposable-target';
import { localSupabaseEnvironment } from '../../scripts/local-supabase-env.mjs';
import {
  ownerFinancialPerformanceV2Schema,
  type OwnerFinancialPerformanceV2,
} from '../../packages/sync-contracts/src/owner-financial-performance';

// Sprint 4D: the Owner Financial Performance screen against the live Sprint 4B reader on the
// approved disposable stack. Every business fact is written by accepted canonical writers.

type Target = ReturnType<typeof requireDisposableE2ETarget>;
const uid = () => randomUUID();
const READER = 'owner_financial_performance_v2';

function johannesburgDate(offsetDays = 0) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(
    new Date(),
  );
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

async function jsonRequest(
  target: Target,
  path: string,
  {
    token = target.anonKey,
    key = target.anonKey,
    method = 'GET',
    body,
  }: { token?: string; key?: string; method?: string; body?: unknown } = {},
) {
  const response = await fetch(`${target.apiUrl}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method === 'GET' ? {} : { Prefer: 'return=representation' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const value = (await response.json().catch(() => null)) as unknown;
  return { response, value };
}

async function createLogin(target: Target, prefix: string) {
  const email = `${prefix}-${uid()}@example.test`;
  const password = `Sprint4D-${uid()}-Aa9!`;
  const created = await jsonRequest(target, '/auth/v1/admin/users', {
    token: target.serviceRoleKey,
    key: target.serviceRoleKey,
    method: 'POST',
    body: { email, password, email_confirm: true },
  });
  expect(created.response.status).toBe(200);
  const login = await jsonRequest(target, '/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  expect(login.response.status).toBe(200);
  return {
    id: (created.value as { id: string }).id,
    email,
    password,
    token: (login.value as { access_token: string }).access_token,
  };
}

async function adminInsert(target: Target, table: string, row: unknown) {
  const result = await jsonRequest(target, `/rest/v1/${table}`, {
    token: target.serviceRoleKey,
    key: target.serviceRoleKey,
    method: 'POST',
    body: row,
  });
  expect(result.response.status, `${table}: ${JSON.stringify(result.value)}`).toBe(201);
  const value = result.value;
  return (Array.isArray(value) ? value[0] : value) as Record<string, unknown>;
}

async function membershipId(target: Target, shopId: string, userId: string) {
  const result = await jsonRequest(
    target,
    `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${userId}&select=id`,
    { token: target.serviceRoleKey, key: target.serviceRoleKey },
  );
  expect(result.response.status).toBe(200);
  const id = (result.value as Array<{ id: string }>)[0]?.id;
  expect(id).toBeTruthy();
  return id!;
}

async function rpc<T = Record<string, unknown>>(
  target: Target,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = await jsonRequest(target, `/rest/v1/rpc/${name}`, {
    token,
    method: 'POST',
    body: args,
  });
  expect(result.response.status, `${name}: ${JSON.stringify(result.value)}`).toBe(200);
  return (Array.isArray(result.value) ? result.value[0] : result.value) as T;
}

async function readerAs(target: Target, token: string, shopId: string, from: string, to: string) {
  return jsonRequest(target, `/rest/v1/rpc/${READER}`, {
    token,
    method: 'POST',
    body: { p_shop_id: shopId, p_from_date: from, p_to_date_exclusive: to },
  });
}

/** An HS256 access token for `sub` that expired a minute ago, signed with the local secret. */
function expiredAccessToken(sub: string) {
  const secret = String(localSupabaseEnvironment().JWT_SECRET);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    sub,
    role: 'authenticated',
    aud: 'authenticated',
    iat: now - 3600,
    exp: now - 60,
  })}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

function envelope(input: {
  operationType: string;
  payloadVersion?: number;
  shopId: string;
  actorId: string;
  deviceId: string;
  sessionId: string;
  localSequence: number;
  payload: Record<string, unknown>;
  actorMembershipId?: string;
}) {
  return {
    envelopeVersion: 1,
    operationId: uid(),
    operationType: input.operationType,
    payloadVersion: input.payloadVersion ?? 1,
    shopId: input.shopId,
    actorId: input.actorId,
    deviceId: input.deviceId,
    localSequence: input.localSequence,
    shopSessionId: input.sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: input.payload,
    ...(input.actorMembershipId ? { actorMembershipId: input.actorMembershipId } : {}),
  };
}

function isReaderRequest(request: Request, from?: string, to?: string) {
  if (!request.url().includes(`/rest/v1/rpc/${READER}`) || request.method() !== 'POST')
    return false;
  if (!from) return true;
  const body = request.postDataJSON() as { p_from_date: string; p_to_date_exclusive: string };
  return body.p_from_date === from && body.p_to_date_exclusive === to;
}

async function readerResponse(page: Page, from: string, to: string) {
  const response = await page.waitForResponse((candidate) =>
    isReaderRequest(candidate.request(), from, to),
  );
  expect(response.status(), `${READER} ${from}..${to}`).toBe(200);
  return ownerFinancialPerformanceV2Schema.parse(await response.json());
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(overflow.scroll, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.client + 1);
}

function card(page: Page, name: string) {
  return page.getByRole('article', { name });
}

test('Owner Financial Performance uses the live Sprint 4B reader end to end', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Live disposable integration runs once');
  test.setTimeout(300_000);
  const target = requireDisposableE2ETarget();

  // --- Canonical facts: one open trading session today with a cash sale and an expense. ---
  const owner = await createLogin(target, 's4d-owner');
  const worker = await createLogin(target, 's4d-worker');
  const otherOwner = await createLogin(target, 's4d-other-owner');
  const revokedOwner = await createLogin(target, 's4d-revoked-owner');
  const shopId = uid();
  const otherShopId = uid();
  const sessionId = uid();
  const productId = uid();
  const priceId = uid();
  const ownerDeviceId = uid();
  const workerDeviceId = uid();
  const shopName = `Sprint 4D ${uid().slice(0, 8)}`;
  const today = johannesburgDate();
  const tomorrow = johannesburgDate(1);
  const yesterday = johannesburgDate(-1);

  await adminInsert(target, 'shops', { id: shopId, name: shopName });
  await adminInsert(target, 'shops', { id: otherShopId, name: `${shopName} other` });
  await adminInsert(target, 'shop_memberships', {
    shop_id: shopId,
    user_id: owner.id,
    role: 'owner',
  });
  await adminInsert(target, 'shop_memberships', {
    shop_id: shopId,
    user_id: worker.id,
    role: 'worker',
  });
  await adminInsert(target, 'shop_memberships', {
    shop_id: otherShopId,
    user_id: otherOwner.id,
    role: 'owner',
  });
  await adminInsert(target, 'shop_memberships', {
    shop_id: shopId,
    user_id: revokedOwner.id,
    role: 'owner',
  });
  const ownerMembershipId = await membershipId(target, shopId, owner.id);
  const workerMembershipId = await membershipId(target, shopId, worker.id);
  const revokedMembershipId = await membershipId(target, shopId, revokedOwner.id);

  await rpc(target, owner.token, 'open_shop_session', {
    p_shop_id: shopId,
    p_session_id: sessionId,
  });
  await rpc(target, owner.token, 'activate_shop_session', { p_session_id: sessionId });
  await rpc(target, owner.token, 'create_product', {
    p_product_id: productId,
    p_shop_id: shopId,
    p_name: `${shopName} soap`,
    p_kind: 'physical',
    p_unit_code: 'each',
    p_pricing_mode: 'fixed',
    p_price_id: priceId,
    p_price_cents: '1000',
  });
  const opening = await rpc(target, owner.token, 'inventory_opening_balance', {
    p_envelope: envelope({
      operationType: 'inventory.opening_balance',
      shopId,
      actorId: owner.id,
      deviceId: ownerDeviceId,
      sessionId,
      localSequence: 1,
      payload: {
        openingId: uid(),
        lines: [{ lineId: uid(), productId, quantityThousandths: '5000' }],
      },
    }),
  });
  expect(opening.code).toBe('opening_recorded');
  const sale = await rpc(target, worker.token, 'create_sale', {
    p_envelope: envelope({
      operationType: 'sale.create',
      payloadVersion: 2,
      shopId,
      actorId: worker.id,
      deviceId: workerDeviceId,
      sessionId,
      localSequence: 1,
      actorMembershipId: workerMembershipId,
      payload: {
        saleId: uid(),
        payments: [{ paymentId: uid(), method: 'cash', amountCents: '2000' }],
        lines: [
          {
            lineId: uid(),
            productId,
            pricingMode: 'fixed',
            quantityThousandths: '2000',
            priceId,
            expectedLineTotalCents: '2000',
          },
        ],
      },
    }),
  });
  expect(sale.code).toBe('sale_recorded');
  const expense = await rpc(target, owner.token, 'owner_record_operating_expense_v1', {
    p_envelope: envelope({
      operationType: 'expense.record',
      shopId,
      actorId: owner.id,
      deviceId: ownerDeviceId,
      sessionId,
      localSequence: 2,
      actorMembershipId: ownerMembershipId,
      payload: {
        expenseId: uid(),
        categoryCode: 'supplies',
        amountCents: '500',
        description: 'Cleaning supplies',
        paymentSource: 'non_till',
      },
    }),
  });
  expect(expense.state).toBe('accepted');

  // --- Backend authorization contract through the real HTTP/Auth stack. ---
  const authorised = await readerAs(target, owner.token, shopId, today, tomorrow);
  expect(authorised.response.status).toBe(200);
  const todayDirect = ownerFinancialPerformanceV2Schema.parse(authorised.value);
  expect(todayDirect.shopId).toBe(shopId);
  expect(todayDirect.revenue.physicalOriginalGrossCents).toBe('2000');
  expect(todayDirect.operatingExpenses.totalCents).toBe('500');
  expect(todayDirect.period.sessionCount).toBe(1);

  for (const [label, token] of [
    ['worker', worker.token],
    ['other-shop owner', otherOwner.token],
  ] as const) {
    const denied = await readerAs(target, token, shopId, today, tomorrow);
    expect(denied.response.status, label).toBe(403);
    expect((denied.value as { code: string }).code, label).toBe('42501');
  }
  const revoke = await jsonRequest(
    target,
    `/rest/v1/shop_memberships?id=eq.${revokedMembershipId}`,
    {
      token: target.serviceRoleKey,
      key: target.serviceRoleKey,
      method: 'PATCH',
      body: { revoked_at: new Date().toISOString() },
    },
  );
  expect(revoke.response.status, JSON.stringify(revoke.value)).toBe(200);
  const revoked = await readerAs(target, revokedOwner.token, shopId, today, tomorrow);
  expect(revoked.response.status).toBe(403);
  expect((revoked.value as { code: string }).code).toBe('42501');
  const anonymous = await readerAs(target, target.anonKey, shopId, today, tomorrow);
  expect([401, 403]).toContain(anonymous.response.status);
  expect((anonymous.value as { code: string }).code).toBe('42501');
  const expired = await readerAs(target, expiredAccessToken(owner.id), shopId, today, tomorrow);
  expect(expired.response.status).toBe(401);
  // PostgREST 14 reports an expired JWT as PGRST303; the adapter maps PGRST301/303 and 401.
  expect((expired.value as { code: string }).code).toMatch(/^PGRST30[13]$/u);
  const future = await readerAs(target, owner.token, shopId, tomorrow, johannesburgDate(2));
  expect((future.value as { code: string }).code).toBe('22023');

  // --- The Owner reaches the screen through the established navigation. ---
  const readerRequests: Request[] = [];
  page.on('request', (request) => {
    if (isReaderRequest(request)) readerRequests.push(request);
  });
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible({
    timeout: 60_000,
  });
  const last7 = { from: johannesburgDate(-7), to: today };
  const last7Response = readerResponse(page, last7.from, last7.to);
  const priorResponse = readerResponse(page, johannesburgDate(-14), last7.from);
  const navLink = page
    .getByRole('navigation', { name: 'Owner' })
    .first()
    .getByRole('link', { name: 'Financial Position' });
  await navLink.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/owner\/financial-performance$/u);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Financial Performance' }),
  ).toBeVisible();
  const emptyPeriod = await last7Response;
  await priorResponse;

  // A brand-new shop: no sessions in the last 7 complete days.
  expect(emptyPeriod.period.sessionCount).toBe(0);
  await expect(page.getByText('No trading sessions in this period', { exact: true })).toBeVisible();
  expect(emptyPeriod.collections.creditRepaymentAvailability).toBe('UNAVAILABLE');
  const payments = page.getByRole('region', { name: 'Payments and customer credit' });
  const repaymentRow = payments.locator('.luna-fp-row', { hasText: 'Credit repayments collected' });
  await expect(repaymentRow).toContainText('Unavailable');
  await expect(repaymentRow).not.toContainText('R0.00');

  // --- Today: an open session with a real sale and expense. ---
  const todayResponse = readerResponse(page, today, tomorrow);
  await page.getByRole('radio', { name: 'Today' }).check();
  const todayReport: OwnerFinancialPerformanceV2 = await todayResponse;
  expect(todayReport.period.status).toBe('INCOMPLETE');
  expect(todayReport.revenue.physicalOriginalGrossCents).toBe('2000');
  await expect(page.getByText('Trading session open · will change')).toBeVisible();
  const physical = page.getByRole('region', { name: 'Physical sales' });
  await expect(physical.locator('.luna-fp-row', { hasText: 'Original sales' })).toContainText(
    'R20.00',
  );
  await expect(card(page, 'Operating expenses')).toContainText('R5.00');
  // Costing is not active for this shop: COGS and gross profit are not R0.00.
  expect(todayReport.physicalCogs.amountCents).toBeNull();
  await expect(card(page, 'Physical cost of goods sold')).not.toContainText('R0.00');
  await expect(card(page, 'Physical gross profit')).not.toContainText(/R\d/u);
  await expect(card(page, 'Physical cost of goods sold')).toContainText(
    /cannot be established|costing was not active/u,
  );
  await expect(card(page, 'Digital transaction value')).toContainText('R0.00');
  const comparison = page.getByRole('region', { name: 'Compared with the previous period' });
  await expect(
    comparison.getByText('Not comparable: a trading session is still open.').first(),
  ).toBeVisible();
  await expect(comparison).not.toContainText('%');

  // Accessibility of the loaded screen.
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations, JSON.stringify(axe.violations.map((item) => item.id))).toEqual([]);

  // Responsive layouts: no page-level horizontal overflow; screenshots kept as evidence.
  for (const [name, viewport] of [
    ['mobile-390', { width: 390, height: 844 }],
    ['tablet-768', { width: 768, height: 1024 }],
    ['desktop-1280', { width: 1280, height: 900 }],
  ] as const) {
    await page.setViewportSize(viewport);
    await expect(card(page, 'Physical net sales')).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Today' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`financial-${name}.png`), fullPage: true });
  }

  // --- Invalid custom ranges are refused in the browser before any request. ---
  const before = readerRequests.length;
  await page.getByRole('radio', { name: 'Custom range' }).check();
  await page.getByLabel('From').fill(yesterday);
  await page.getByLabel('To (included)').fill(johannesburgDate(-3));
  await page.getByRole('button', { name: 'Show period' }).click();
  await expect(page.getByText('The end date must be on or after the start date.')).toBeVisible();
  await page.getByLabel('From').fill(today);
  await page.getByLabel('To (included)').fill(tomorrow);
  await page.getByRole('button', { name: 'Show period' }).click();
  await expect(page.getByText('The period cannot include a future business date.')).toBeVisible();
  expect(readerRequests.length).toBe(before);

  // --- Network failure. An already-loaded period keeps its figures with an explicit as-of
  // alert; a never-loaded period shows no figures; retry repeats the same selected request. ---
  await page.route(`**/rest/v1/rpc/${READER}`, (route) => route.abort('internetdisconnected'));
  await page.getByRole('radio', { name: 'Previous business day' }).check();
  await expect(
    page.getByRole('alert').filter({ hasText: 'The latest update did not load' }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('radio', { name: 'Previous business day' })).toBeChecked();
  await page.getByRole('radio', { name: 'Last 30 days' }).check();
  const failure = page
    .getByRole('alert')
    .filter({ hasText: 'Could not reach the reporting service' });
  await expect(failure).toBeVisible({ timeout: 30_000 });
  await expect(card(page, 'Physical net sales')).toHaveCount(0);
  await page.unroute(`**/rest/v1/rpc/${READER}`);
  const last30 = { from: johannesburgDate(-30), to: today };
  const beforeLast30Requests = readerRequests.length;
  const last30StartedAt = Date.now();
  const retried = readerResponse(page, last30.from, last30.to);
  await failure.getByRole('button', { name: 'Try again' }).click();
  expect((await retried).period.from).toBe(last30.from);
  await expect(card(page, 'Physical net sales')).toBeVisible();
  const dailyTrend = page.getByRole('region', { name: 'Daily trend' });
  await dailyTrend.getByText('Show the figure for each day').click();
  const trendRows = dailyTrend.getByRole('table').locator('tbody tr');
  await expect(trendRows).toHaveCount(30);
  await expect(dailyTrend.getByText('Loading…')).toHaveCount(0, { timeout: 60_000 });
  await expect(dailyTrend.getByText('Could not be loaded')).toHaveCount(0);
  const last30Requests = readerRequests.slice(beforeLast30Requests);
  expect(last30Requests.length).toBeGreaterThan(0);
  expect(last30Requests.length).toBeLessThanOrEqual(32);
  const last30Responses = await Promise.all(
    last30Requests.map(async (request) => {
      const response = await request.response();
      if (!response) throw new Error('Last 30 Days reader request did not receive a response.');
      await response.finished();
      const timing = request.timing();
      return {
        status: response.status(),
        payloadBytes: (await response.body()).byteLength,
        durationMs: timing.responseEnd,
      };
    }),
  );
  expect(last30Responses.every((response) => response.status === 200)).toBe(true);
  const rpcDurations = last30Responses.map((response) => response.durationMs).sort((a, b) => a - b);
  process.stdout.write(
    `Last 30 Days reader benchmark: ${JSON.stringify({
      range: last30,
      rpcCalls: last30Responses.length,
      payloadBytes: last30Responses.reduce((total, response) => total + response.payloadBytes, 0),
      elapsedMs: Date.now() - last30StartedAt,
      medianRpcDurationMsRounded: Math.round(rpcDurations[Math.floor(rpcDurations.length / 2)]!),
      p95RpcDurationMsRounded: Math.round(rpcDurations[Math.ceil(rpcDurations.length * 0.95) - 1]!),
      maxRpcDurationMsRounded: Math.round(rpcDurations.at(-1)!),
      responseCountByStatus: last30Responses.reduce<Record<number, number>>((counts, response) => {
        counts[response.status] = (counts[response.status] ?? 0) + 1;
        return counts;
      }, {}),
    })}\n`,
  );

  // --- A late response for an earlier selection never replaces the newer period. ---
  const monthStart = `${today.slice(0, 7)}-01`;
  let releaseSlow: () => void = () => undefined;
  const slowGate = new Promise<void>((resolve) => (releaseSlow = resolve));
  let slowSeen = false;
  await page.route(`**/rest/v1/rpc/${READER}`, async (route) => {
    const body = route.request().postDataJSON() as { p_from_date: string };
    if (body.p_from_date === monthStart) {
      slowSeen = true;
      await slowGate;
    }
    await route.continue();
  });
  await page.getByRole('radio', { name: 'This month' }).check();
  await expect.poll(() => slowSeen).toBe(true);
  await page.getByRole('radio', { name: 'Previous month' }).check();
  const previousMonthStart = new Date(`${monthStart}T00:00:00Z`);
  previousMonthStart.setUTCMonth(previousMonthStart.getUTCMonth() - 1);
  const label = (date: Date) =>
    new Intl.DateTimeFormat('en-ZA', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  const previousMonthLabel = `${label(previousMonthStart)} – ${label(
    new Date(new Date(`${monthStart}T00:00:00Z`).getTime() - 86_400_000),
  )}`;
  await expect(page.locator('.luna-fp-period strong')).toHaveText(previousMonthLabel);
  await expect(card(page, 'Physical net sales')).toBeVisible();
  releaseSlow();
  await page.waitForTimeout(1_500);
  await expect(page.locator('.luna-fp-period strong')).toHaveText(previousMonthLabel);
  await expect(page.getByRole('radio', { name: 'Previous month' })).toBeChecked();
  await page.unroute(`**/rest/v1/rpc/${READER}`);

  // --- An expired sign-in reported by the reader is shown as such, never as missing data. ---
  await page.route(`**/rest/v1/rpc/${READER}`, (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      // The exact body the live stack returned for an expired token above.
      body: JSON.stringify(expired.value),
    }),
  );
  await page.getByRole('radio', { name: 'Custom range' }).check();
  await page.getByLabel('From').fill(johannesburgDate(-20));
  await page.getByLabel('To (included)').fill(johannesburgDate(-12));
  await page.getByRole('button', { name: 'Show period' }).click();
  const expiredAlert = page.getByRole('alert').filter({ hasText: 'Your sign-in has expired' });
  await expect(expiredAlert).toBeVisible();
  await expect(expiredAlert).not.toContainText(/PGRST|JWT/u);
  await expect(page.getByRole('link', { name: 'Sign in again' })).toHaveAttribute(
    'href',
    '/sign-in',
  );
  await expect(card(page, 'Physical net sales')).toHaveCount(0);
  await page.unroute(`**/rest/v1/rpc/${READER}`);

  // --- Revoking the signed-in Owner on the server removes figures already on screen. ---
  const lastMonth = readerResponse(page, `${today.slice(0, 7)}-01`, tomorrow);
  await page.getByRole('radio', { name: 'This month' }).check();
  await lastMonth;
  await expect(card(page, 'Physical net sales')).toBeVisible();
  const revokeSignedIn = await jsonRequest(
    target,
    `/rest/v1/shop_memberships?id=eq.${ownerMembershipId}`,
    {
      token: target.serviceRoleKey,
      key: target.serviceRoleKey,
      method: 'PATCH',
      body: { revoked_at: new Date().toISOString() },
    },
  );
  expect(revokeSignedIn.response.status).toBe(200);
  // Reads already in flight before the revocation may still return 200; wait for a denied one.
  const deniedRefresh = page.waitForResponse(
    (candidate) => isReaderRequest(candidate.request()) && candidate.status() === 403,
    { timeout: 30_000 },
  );
  await page.getByRole('button', { name: 'Refresh' }).click();
  await deniedRefresh;
  await expect(card(page, 'Physical net sales')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText(/R20\.00/u)).toHaveCount(0);

  // --- A Worker cannot open the Owner screen and never calls the reader. ---
  const workerContext = await browser.newContext();
  const workerPage = await workerContext.newPage();
  const workerReaderCalls: Request[] = [];
  workerPage.on('request', (request) => {
    if (isReaderRequest(request)) workerReaderCalls.push(request);
  });
  await workerPage.goto('/sign-in');
  await workerPage.getByLabel('Email').fill(worker.email);
  await workerPage.getByRole('textbox', { name: 'Password', exact: true }).fill(worker.password);
  await workerPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(workerPage).not.toHaveURL(/\/sign-in$/u, { timeout: 60_000 });
  await workerPage.goto('/owner/financial-performance');
  await expect(workerPage).not.toHaveURL(/\/owner\/financial-performance/u, { timeout: 30_000 });
  await expect(workerPage.getByRole('heading', { name: 'Financial Performance' })).toHaveCount(0);
  expect(workerReaderCalls).toHaveLength(0);
  await workerContext.close();
});
