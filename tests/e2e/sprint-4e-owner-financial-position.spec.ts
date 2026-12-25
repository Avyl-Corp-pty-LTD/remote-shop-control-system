import { createHmac, randomUUID } from 'node:crypto';
import { expect, test, type Page, type Request } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { ownerFinancialPositionV1Schema } from '../../packages/sync-contracts/src/owner-financial-position';
import { ownerFinancialPerformanceV1Schema } from '../../packages/sync-contracts/src/owner-financial-performance';
import { localSupabaseEnvironment } from '../../scripts/local-supabase-env.mjs';
import { requireDisposableE2ETarget } from './support/disposable-target';

const READER = 'owner_financial_position_v1';
const PERFORMANCE_READER = 'owner_financial_performance_v1';
const uid = () => randomUUID();
type Target = ReturnType<typeof requireDisposableE2ETarget>;

function johannesburgDate(offset = 0) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(
    new Date(),
  );
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

async function request(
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
  return { response, value: (await response.json().catch(() => null)) as unknown };
}

async function makeUser(target: Target, label: string) {
  const email = `${label}-${uid()}@example.test`;
  const password = `Sprint4E-${uid()}-Aa9!`;
  const created = await request(target, '/auth/v1/admin/users', {
    token: target.serviceRoleKey,
    key: target.serviceRoleKey,
    method: 'POST',
    body: { email, password, email_confirm: true },
  });
  expect(created.response.status).toBe(200);
  return { id: (created.value as { id: string }).id, email, password };
}

async function makeShop(
  target: Target,
  user: { id: string },
  role: 'owner' | 'worker',
  name: string,
) {
  const shopId = uid();
  const shop = await request(target, '/rest/v1/shops', {
    token: target.serviceRoleKey,
    key: target.serviceRoleKey,
    method: 'POST',
    body: { id: shopId, name },
  });
  expect(shop.response.status).toBe(201);
  const membership = await request(target, '/rest/v1/shop_memberships', {
    token: target.serviceRoleKey,
    key: target.serviceRoleKey,
    method: 'POST',
    body: { shop_id: shopId, user_id: user.id, role },
  });
  expect(membership.response.status).toBe(201);
  return { shopId, membershipId: (membership.value as Array<{ id: string }>)[0].id };
}

async function rpc(target: Target, token: string, name: string, args: Record<string, unknown>) {
  const result = await request(target, `/rest/v1/rpc/${name}`, {
    token,
    method: 'POST',
    body: args,
  });
  expect(result.response.status, `${name} returned ${result.response.status}`).toBe(200);
  return (Array.isArray(result.value) ? result.value[0] : result.value) as Record<string, unknown>;
}

function syntheticSaId() {
  const digits = `800101${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}0${Math.floor(Math.random() * 10)}`;
  let sum = 0;
  for (let index = 0; index < 12; index += 1) {
    let digit = Number(digits[index]);
    if ((index + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

function readerRequest(request: Request, date?: string) {
  if (!request.url().includes(`/rest/v1/rpc/${READER}`) || request.method() !== 'POST')
    return false;
  if (!date) return true;
  return (
    (request.postDataJSON() as { p_as_of_business_date: string }).p_as_of_business_date === date
  );
}

async function waitForReader(page: Page, date: string) {
  const response = await page.waitForResponse((response) =>
    readerRequest(response.request(), date),
  );
  expect(response.status(), `${READER} for ${date}`).toBe(200);
  return ownerFinancialPositionV1Schema.parse(await response.json());
}

async function waitForPerformance(page: Page, from: string, to: string) {
  const response = await page.waitForResponse((candidate) => {
    const request = candidate.request();
    if (
      !request.url().includes(`/rest/v1/rpc/${PERFORMANCE_READER}`) ||
      request.method() !== 'POST'
    )
      return false;
    const body = request.postDataJSON() as {
      p_from_date: string;
      p_to_date_exclusive: string;
    };
    return body.p_from_date === from && body.p_to_date_exclusive === to;
  });
  expect(response.status(), `${PERFORMANCE_READER} for ${from}..${to}`).toBe(200);
  return ownerFinancialPerformanceV1Schema.parse(await response.json());
}

function money(cents: string) {
  const amount = BigInt(cents);
  const whole = new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 0 }).format(amount / 100n);
  return `R\u00a0${whole}.${String(amount % 100n).padStart(2, '0')}`;
}

async function noHorizontalOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(dimensions.scroll, JSON.stringify(dimensions)).toBeLessThanOrEqual(dimensions.client + 1);
}

test('Sprint 4E Owner Financial Position uses the live reader and remains accessible at this viewport', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  const target = requireDisposableE2ETarget();
  const config = localSupabaseEnvironment();
  const owner = await makeUser(target, 's4e-ui-owner');
  const worker = await makeUser(target, 's4e-ui-worker');
  const ownerMembership = await makeShop(target, owner, 'owner', `Sprint 4E ${uid().slice(0, 8)}`);
  const workerMembership = await request(target, '/rest/v1/shop_memberships', {
    token: target.serviceRoleKey,
    key: target.serviceRoleKey,
    method: 'POST',
    body: { shop_id: ownerMembership.shopId, user_id: worker.id, role: 'worker' },
  });
  expect(workerMembership.response.status).toBe(201);

  const ownerResponse = await request(target, '/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email: owner.email, password: owner.password },
  });
  expect(ownerResponse.response.status).toBe(200);
  const ownerToken = (ownerResponse.value as { access_token: string }).access_token;
  const workerResponse = await request(target, '/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email: worker.email, password: worker.password },
  });
  expect(workerResponse.response.status).toBe(200);
  const workerToken = (workerResponse.value as { access_token: string }).access_token;
  const businessDate = johannesburgDate();

  const sessionId = uid();
  const deviceId = uid();
  const productId = uid();
  const priceId = uid();
  await rpc(target, ownerToken, 'set_credit_policy', {
    p_shop_id: ownerMembership.shopId,
    p_request_id: uid(),
    p_default_limit_cents: '20000',
  });
  await rpc(target, ownerToken, 'open_shop_session', {
    p_shop_id: ownerMembership.shopId,
    p_session_id: sessionId,
  });
  await rpc(target, ownerToken, 'activate_shop_session', { p_session_id: sessionId });
  await rpc(target, ownerToken, 'create_product', {
    p_product_id: productId,
    p_shop_id: ownerMembership.shopId,
    p_name: `4E browser item ${uid().slice(0, 6)}`,
    p_kind: 'physical',
    p_unit_code: 'each',
    p_pricing_mode: 'fixed',
    p_price_id: priceId,
    p_price_cents: '3000',
  });
  const opening = await rpc(target, ownerToken, 'inventory_opening_balance', {
    p_envelope: {
      envelopeVersion: 1,
      operationId: uid(),
      operationType: 'inventory.opening_balance',
      payloadVersion: 1,
      shopId: ownerMembership.shopId,
      actorId: owner.id,
      deviceId,
      localSequence: 1,
      shopSessionId: sessionId,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: {
        openingId: uid(),
        lines: [{ lineId: uid(), productId, quantityThousandths: '10000' }],
      },
    },
  });
  expect(opening.code).toBe('opening_recorded');
  const customerId = uid();
  await rpc(target, ownerToken, 'register_customer', {
    p_shop_id: ownerMembership.shopId,
    p_customer_id: customerId,
    p_name: 'Browser',
    p_surname: 'Customer',
    p_phone: '0821234567',
    p_id_number: syntheticSaId(),
    p_identity_inspected: true,
  });
  await rpc(target, ownerToken, 'set_customer_credit_access', {
    p_shop_id: ownerMembership.shopId,
    p_customer_id: customerId,
    p_request_id: uid(),
    p_credit_enabled: true,
    p_limit_cents: '10000',
    p_expected_version: 1,
  });
  const reservation = await rpc(target, workerToken, 'reserve_credit_sale_operation', {
    p_shop_id: ownerMembership.shopId,
    p_reservation_request_id: uid(),
    p_operation_type: 'sale.create',
    p_payload_version: 3,
  });
  expect(reservation.kind).toBe('reserved');
  const sale = await rpc(target, workerToken, 'create_sale', {
    p_envelope: {
      envelopeVersion: 1,
      operationId: reservation.operationId as string,
      operationType: 'sale.create',
      payloadVersion: 3,
      shopId: ownerMembership.shopId,
      actorId: worker.id,
      actorMembershipId: (workerMembership.value as Array<{ id: string }>)[0].id,
      deviceId: uid(),
      localSequence: 1,
      shopSessionId: sessionId,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: {
        saleId: uid(),
        customerId,
        lines: [
          {
            lineId: uid(),
            productId,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId,
            expectedLineTotalCents: '3000',
          },
        ],
        payments: [
          { paymentId: uid(), method: 'cash', amountCents: '1800' },
          { paymentId: uid(), method: 'credit', amountCents: '1200' },
        ],
      },
    },
  });
  expect(sale.state).toBe('accepted');
  const directResult = await request(target, `/rest/v1/rpc/${READER}`, {
    token: ownerToken,
    method: 'POST',
    body: { p_shop_id: ownerMembership.shopId, p_as_of_business_date: businessDate },
  });
  expect(directResult.response.status).toBe(200);
  const direct = ownerFinancialPositionV1Schema.parse(directResult.value);
  expect(direct.cash.recordedReceiptsCents).toBe('1800');
  expect(direct.customerReceivables.outstandingCents).toBe('1200');
  const performanceResult = await request(target, `/rest/v1/rpc/${PERFORMANCE_READER}`, {
    token: ownerToken,
    method: 'POST',
    body: {
      p_shop_id: ownerMembership.shopId,
      p_from_date: businessDate,
      p_to_date_exclusive: johannesburgDate(1),
    },
  });
  expect(performanceResult.response.status).toBe(200);
  const performance = ownerFinancialPerformanceV1Schema.parse(performanceResult.value);
  expect(performance.revenue.physicalOriginalGrossCents).toBe('3000');

  const seenOrigins = new Set<string>();
  page.on('request', (browserRequest) => {
    if (/^https?:/u.test(browserRequest.url()))
      seenOrigins.add(new URL(browserRequest.url()).origin);
  });
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible({
    timeout: 60_000,
  });
  if (
    testInfo.project.name === 'android-chrome' ||
    testInfo.project.name === 'tablet-768-chromium'
  ) {
    await page.getByRole('button', { name: 'Menu' }).click();
    await page
      .getByRole('dialog', { name: 'Owner navigation' })
      .getByRole('link', { name: 'Financial Position' })
      .click();
  } else {
    await page.getByRole('link', { name: 'Financial Position' }).click();
  }
  const rendered = await waitForReader(page, businessDate);
  expect(rendered.shopId).toBe(ownerMembership.shopId);
  expect(rendered.asOfBusinessDate).toBe(businessDate);
  await expect(page.getByRole('heading', { name: 'Financial Position' })).toBeVisible();
  await expect(page.getByLabel('As-of business date')).toHaveValue(businessDate);

  const cash = page.getByRole('region', { name: 'Cash and custody' });
  const credit = page.getByRole('region', { name: 'Customer receivables' });
  const inventory = page.getByRole('region', { name: 'Inventory carrying value' });
  const obligations = page.getByRole('region', { name: 'Recorded obligations' });
  await expect(cash.getByText(money(direct.cash.recordedReceiptsCents!)).first()).toBeVisible();
  await expect(
    credit.getByText(money(direct.customerReceivables.outstandingCents!)).first(),
  ).toBeVisible();
  await expect(inventory.getByText('Not reported').first()).toBeVisible();
  await expect(obligations.getByText('Not reported')).toBeVisible();
  await expect(page.locator('.luna-financial-position [aria-live="polite"]')).toContainText(
    'Financial position loaded',
  );
  expect(direct.inventory.carryingValueCents).toBeNull();
  expect(direct.recordedObligations.totalCents).toBeNull();
  await expect(page.getByText(/complete balance sheet/u).first()).toBeVisible();

  // Reconcile the exact same canonical sale through the Performance UI before returning to
  // Position. Cash and credit are each represented once in physical sales; the credit portion
  // remains a receivable and does not inflate physical cash receipts.
  if (
    testInfo.project.name === 'android-chrome' ||
    testInfo.project.name === 'tablet-768-chromium'
  ) {
    await page.getByRole('button', { name: 'Menu' }).click();
    await page
      .getByRole('dialog', { name: 'Owner navigation' })
      .getByRole('link', { name: 'Financial Position' })
      .click();
  } else {
    await page.getByRole('link', { name: 'Financial Position' }).click();
  }
  await expect(page.getByRole('heading', { name: 'Financial Performance' })).toBeVisible();
  const performanceRead = waitForPerformance(page, businessDate, johannesburgDate(1));
  await page.getByRole('radio', { name: 'Today' }).check();
  const renderedPerformance = await performanceRead;
  expect(renderedPerformance.revenue.physicalOriginalGrossCents).toBe('3000');
  await expect(page.getByText('R30.00').first()).toBeVisible();
  if (
    testInfo.project.name === 'android-chrome' ||
    testInfo.project.name === 'tablet-768-chromium'
  ) {
    await page.getByRole('button', { name: 'Menu' }).click();
    await page
      .getByRole('dialog', { name: 'Owner navigation' })
      .getByRole('link', { name: 'Financial Position' })
      .click();
  } else {
    await page.getByRole('link', { name: 'Financial Position' }).click();
  }
  await waitForReader(page, businessDate);
  await expect(page.getByRole('heading', { name: 'Financial Position' })).toBeVisible();

  const dateInput = page.getByLabel('As-of business date');
  const refreshButton = page.locator('.luna-position-toolbar .luna-position-refresh');
  await expect(refreshButton).toBeEnabled();
  await refreshButton.focus();
  await expect(refreshButton).toBeFocused();
  const keyboardRefresh = waitForReader(page, businessDate);
  await refreshButton.press('Enter');
  await keyboardRefresh;
  const priorDate = johannesburgDate(-1);
  const priorResponse = waitForReader(page, priorDate);
  await dateInput.fill(priorDate);
  const priorReport = await priorResponse;
  expect(priorReport.asOfBusinessDate).toBe(priorDate);
  await expect(dateInput).toHaveValue(priorDate);

  const axe = await new AxeBuilder({ page }).analyze();
  expect(
    axe.violations
      .filter((violation) => ['critical', 'serious'].includes(violation.impact ?? ''))
      .map(({ id, impact, description }) => ({ id, impact, description })),
  ).toEqual([]);
  await noHorizontalOverflow(page);

  // A transport failure hides unverified figures, then retry fetches the real reader result.
  await page.route(`**/rest/v1/rpc/${READER}`, (route) => route.abort('internetdisconnected'));
  await refreshButton.click();
  await expect(page.getByRole('status').filter({ hasText: 'latest refresh failed' })).toBeVisible();
  await page.unroute(`**/rest/v1/rpc/${READER}`);
  const retried = waitForReader(page, priorDate);
  await page.getByRole('button', { name: 'Try again' }).click();
  await retried;
  await expect(credit).toBeVisible();

  // Revocation is checked by the real server; the refresh removes the previously loaded values.
  const revokedAt = new Date().toISOString();
  const revoke = await request(
    target,
    `/rest/v1/shop_memberships?id=eq.${ownerMembership.membershipId}`,
    {
      token: target.serviceRoleKey,
      key: target.serviceRoleKey,
      method: 'PATCH',
      body: { revoked_at: revokedAt },
    },
  );
  expect(revoke.response.status).toBe(200);
  const deniedReader = page.waitForResponse(
    (response) => readerRequest(response.request()) && response.status() === 403,
  );
  await refreshButton.click();
  await deniedReader;
  await expect(page.getByText('Owner access could not be confirmed')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Customer receivables' })).toHaveCount(0);

  // An expired-token response is obtained from Auth/PostgREST, then replayed only to exercise the browser error UI.
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner.id, role: 'authenticated', aud: 'authenticated', iat: now - 3600, exp: now - 60 })}`;
  const expiredToken = `${unsigned}.${createHmac('sha256', String(config.JWT_SECRET)).update(unsigned).digest('base64url')}`;
  const expiredResponse = await request(target, `/rest/v1/rpc/${READER}`, {
    token: expiredToken,
    method: 'POST',
    body: { p_shop_id: ownerMembership.shopId, p_as_of_business_date: businessDate },
  });
  expect(expiredResponse.response.status).toBe(401);
  await page.route(`**/rest/v1/rpc/${READER}`, (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify(expiredResponse.value),
    }),
  );
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('heading', { name: 'Sign-in expired' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in again' })).toBeVisible();
  await page.unroute(`**/rest/v1/rpc/${READER}`);

  // Worker navigation is rejected before it can request the financial reader.
  const workerContext = await browser.newContext();
  const workerPage = await workerContext.newPage();
  const workerResponses: number[] = [];
  workerPage.on('response', (response) => {
    if (readerRequest(response.request())) workerResponses.push(response.status());
  });
  await workerPage.goto('/sign-in');
  await workerPage.getByLabel('Email').fill(worker.email);
  await workerPage.getByRole('textbox', { name: 'Password', exact: true }).fill(worker.password);
  await workerPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(workerPage).not.toHaveURL(/\/sign-in$/u, { timeout: 60_000 });
  await workerPage.goto('/owner/financial-position');
  await expect
    .poll(
      () =>
        workerPage.url() !==
          `${testInfo.project.use.baseURL ?? 'http://127.0.0.1:4173'}/owner/financial-position` ||
        workerResponses.length > 0,
      { timeout: 20_000 },
    )
    .toBe(true);
  if (workerResponses.length > 0) expect(workerResponses.at(-1)).toBe(403);
  await expect(workerPage.getByRole('region', { name: 'Customer receivables' })).toHaveCount(0);
  expect(workerPage.url()).not.toContain(':54441');
  await workerContext.close();

  expect(
    [...seenOrigins].every(
      (origin) => origin === new URL(target.apiUrl).origin || origin === 'http://127.0.0.1:4173',
    ),
  ).toBe(true);
  expect([...seenOrigins].some((origin) => /:54441$|:54331$/u.test(origin))).toBe(false);
  process.stdout.write(
    `Sprint 4E browser checks passed at ${testInfo.project.name}; API origin ${new URL(target.apiUrl).origin}.\n`,
  );
});
