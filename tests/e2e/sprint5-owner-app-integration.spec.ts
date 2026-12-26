import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Request } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { ownerFinancialPerformanceV2Schema } from '../../packages/sync-contracts/src/owner-financial-performance';
import { ownerShopAnalyticsV1Schema } from '../../packages/sync-contracts/src/owner-shop-analytics';
import { requireDisposableE2ETarget } from './support/disposable-target';

const uid = () => randomUUID();
const analyticsReader = 'owner_shop_analytics_v1';

type Target = ReturnType<typeof requireDisposableE2ETarget>;
let cleanupTarget: Target | undefined;
let cleanupMembershipIds: string[] = [];

async function request(
  target: Target,
  path: string,
  {
    token = target.anonKey,
    method = 'GET',
    body,
  }: { token?: string; method?: string; body?: unknown } = {},
) {
  const response = await fetch(`${target.apiUrl}${path}`, {
    method,
    headers: {
      apikey: target.anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method === 'GET' ? {} : { Prefer: 'return=representation' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, value: (await response.json().catch(() => null)) as unknown };
}

async function admin(target: Target, path: string, method: string, body: unknown) {
  const response = await fetch(`${target.apiUrl}${path}`, {
    method,
    headers: {
      apikey: target.serviceRoleKey,
      Authorization: `Bearer ${target.serviceRoleKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(body),
  });
  return { response, value: (await response.json().catch(() => null)) as unknown };
}

function johannesburgDate(offset: number) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(
    new Date(),
  );
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function money(cents: string | null) {
  if (cents === null) return 'Unavailable';
  const amount = BigInt(cents);
  const whole = new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 0 }).format(
    (amount < 0n ? -amount : amount) / 100n,
  );
  return `${amount < 0n ? '−' : ''}R\u00a0${whole}.${String((amount < 0n ? -amount : amount) % 100n).padStart(2, '0')}`;
}

function quantity(value: string | null) {
  if (value === null) return 'Unavailable';
  return new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 3 }).format(Number(value));
}

function isRpcRequest(request: Request, reader: string, fromDate?: string, toDate?: string) {
  if (!request.url().includes(`/rest/v1/rpc/${reader}`) || request.method() !== 'POST')
    return false;
  if (!fromDate) return true;
  const body = request.postDataJSON() as {
    p_from_date?: string;
    p_to_date_exclusive?: string;
  };
  return body.p_from_date === fromDate && body.p_to_date_exclusive === toDate;
}

async function noHorizontalOverflow(page: Page) {
  const width = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(width.scroll, JSON.stringify(width)).toBeLessThanOrEqual(width.client + 1);
}

test.afterEach(async () => {
  if (cleanupTarget) {
    for (const membershipId of cleanupMembershipIds) {
      await admin(cleanupTarget, `/rest/v1/shop_memberships?id=eq.${membershipId}`, 'PATCH', {
        revoked_at: new Date().toISOString(),
      });
    }
  }
  cleanupTarget = undefined;
  cleanupMembershipIds = [];
});

test('Owner navigation opens accepted financial screens with validated live reader responses', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'One live integration session per run');
  test.setTimeout(180_000);
  const target = requireDisposableE2ETarget();
  cleanupTarget = target;
  const shopId = uid();
  const shop = await admin(target, '/rest/v1/shops', 'POST', {
    id: shopId,
    name: `Owner integration ${shopId.slice(0, 8)}`,
  });
  expect(shop.response.status, JSON.stringify(shop.value)).toBe(201);

  const email = `owner-integration-${uid()}@example.test`;
  const password = `LunaIntegration-${uid()}-Aa9!`;
  const created = await admin(target, '/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  expect(created.response.status).toBe(200);
  const ownerId = (created.value as { id: string }).id;
  const membership = await admin(target, '/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: ownerId,
    role: 'owner',
  });
  expect(membership.response.status).toBe(201);
  const membershipId = (membership.value as Array<{ id: string }>)[0]!.id;
  cleanupMembershipIds.push(membershipId);

  const workerEmail = `worker-integration-${uid()}@example.test`;
  const workerPassword = `LunaWorker-${uid()}-Aa9!`;
  const workerCreated = await admin(target, '/auth/v1/admin/users', 'POST', {
    email: workerEmail,
    password: workerPassword,
    email_confirm: true,
  });
  expect(workerCreated.response.status).toBe(200);
  const workerId = (workerCreated.value as { id: string }).id;
  const workerMembership = await admin(target, '/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: workerId,
    role: 'worker',
  });
  expect(workerMembership.response.status).toBe(201);
  const workerMembershipId = (workerMembership.value as Array<{ id: string }>)[0]!.id;
  cleanupMembershipIds.push(workerMembershipId);

  const login = await request(target, '/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  expect(login.response.status).toBe(200);
  const accessToken = (login.value as { access_token: string }).access_token;
  const fromDate = johannesburgDate(0);
  const toDateExclusive = johannesburgDate(1);
  const sessionId = uid();
  const opened = await request(target, '/rest/v1/rpc/open_shop_session', {
    token: accessToken,
    method: 'POST',
    body: { p_session_id: sessionId, p_shop_id: shopId },
  });
  expect(opened.response.ok, JSON.stringify(opened.value)).toBeTruthy();
  const activated = await request(target, '/rest/v1/rpc/activate_shop_session', {
    token: accessToken,
    method: 'POST',
    body: { p_session_id: sessionId },
  });
  expect(activated.response.ok, JSON.stringify(activated.value)).toBeTruthy();
  const productId = uid();
  const priceId = uid();
  const ownerDeviceId = uid();
  const workerDeviceId = uid();
  const product = await request(target, '/rest/v1/rpc/create_product', {
    token: accessToken,
    method: 'POST',
    body: {
      p_product_id: productId,
      p_shop_id: shopId,
      p_name: `Owner integration product ${productId.slice(0, 8)}`,
      p_kind: 'physical',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: priceId,
      p_price_cents: '1000',
    },
  });
  expect(product.response.status, JSON.stringify(product.value)).toBe(200);
  const ownerDevice = await request(target, '/rest/v1/rpc/register_device_actor', {
    token: accessToken,
    method: 'POST',
    body: { p_shop_id: shopId, p_device_id: ownerDeviceId },
  });
  expect(ownerDevice.response.ok, JSON.stringify(ownerDevice.value)).toBeTruthy();
  const opening = await request(target, '/rest/v1/rpc/inventory_opening_balance', {
    token: accessToken,
    method: 'POST',
    body: {
      p_envelope: {
        envelopeVersion: 1,
        operationId: uid(),
        operationType: 'inventory.opening_balance',
        payloadVersion: 1,
        shopId,
        actorId: ownerId,
        actorMembershipId: membershipId,
        deviceId: ownerDeviceId,
        localSequence: 1,
        shopSessionId: sessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          openingId: uid(),
          lines: [{ lineId: uid(), productId, quantityThousandths: '5000' }],
        },
      },
    },
  });
  expect(opening.response.status, JSON.stringify(opening.value)).toBe(200);
  const workerLogin = await request(target, '/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email: workerEmail, password: workerPassword },
  });
  expect(workerLogin.response.status).toBe(200);
  const workerToken = (workerLogin.value as { access_token: string }).access_token;
  const workerDevice = await request(target, '/rest/v1/rpc/register_device_actor', {
    token: workerToken,
    method: 'POST',
    body: { p_shop_id: shopId, p_device_id: workerDeviceId },
  });
  expect(workerDevice.response.ok, JSON.stringify(workerDevice.value)).toBeTruthy();
  const sale = await request(target, '/rest/v1/rpc/create_sale', {
    token: workerToken,
    method: 'POST',
    body: {
      p_envelope: {
        envelopeVersion: 1,
        operationId: uid(),
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId,
        actorId: workerId,
        actorMembershipId: workerMembershipId,
        deviceId: workerDeviceId,
        localSequence: 1,
        shopSessionId: sessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          saleId: uid(),
          payments: [{ paymentId: uid(), method: 'cash', amountCents: '1000' }],
          lines: [
            {
              lineId: uid(),
              productId,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId,
              expectedLineTotalCents: '1000',
            },
          ],
        },
      },
    },
  });
  expect(sale.response.status, JSON.stringify(sale.value)).toBe(200);
  expect(sale.value).toMatchObject({ code: 'sale_recorded' });
  const direct = await request(target, `/rest/v1/rpc/${analyticsReader}`, {
    token: accessToken,
    method: 'POST',
    body: {
      p_shop_id: shopId,
      p_from_date: fromDate,
      p_to_date_exclusive: toDateExclusive,
      p_granularity: 'DAY',
    },
  });
  expect(direct.response.status).toBe(200);
  const oracle = ownerShopAnalyticsV1Schema.parse(direct.value);
  expect(oracle.shop.id).toBe(shopId);
  expect(oracle.period.sessionCount).toBeGreaterThan(0);
  const foreignOwner = await admin(target, '/auth/v1/admin/users', 'POST', {
    email: `foreign-owner-${uid()}@example.test`,
    password: `LunaForeign-${uid()}-Aa9!`,
    email_confirm: true,
  });
  expect(foreignOwner.response.status).toBe(200);
  const foreignShopId = uid();
  const foreignShop = await admin(target, '/rest/v1/shops', 'POST', {
    id: foreignShopId,
    name: `Foreign test shop ${uid().slice(0, 8)}`,
  });
  expect(foreignShop.response.status).toBe(201);
  const foreignMembership = await admin(target, '/rest/v1/shop_memberships', 'POST', {
    shop_id: foreignShopId,
    user_id: (foreignOwner.value as { id: string }).id,
    role: 'owner',
  });
  expect(foreignMembership.response.status).toBe(201);
  const foreignMembershipId = (foreignMembership.value as Array<{ id: string }>)[0]!.id;
  cleanupMembershipIds.push(foreignMembershipId);
  const crossShop = await request(target, `/rest/v1/rpc/${analyticsReader}`, {
    token: accessToken,
    method: 'POST',
    body: {
      p_shop_id: foreignShopId,
      p_from_date: fromDate,
      p_to_date_exclusive: toDateExclusive,
      p_granularity: 'DAY',
    },
  });
  expect(crossShop.response.status).toBe(403);

  const ownerCalls: Request[] = [];
  page.on('request', (candidate) => {
    if (isRpcRequest(candidate, analyticsReader)) ownerCalls.push(candidate);
  });
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible({
    timeout: 60_000,
  });

  const analyticsLink = page
    .getByRole('navigation', { name: 'Dashboard views' })
    .getByRole('link', { name: 'Analytics' });
  await analyticsLink.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/owner\?view=analytics$/u);
  await expect(page.getByRole('navigation', { name: 'Dashboard views' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Shop analytics' })).toBeVisible();
  // Let the dashboard's default 30-day snapshot finish before changing the range.
  // The isolated database uses a deliberately bounded PostgREST statement timeout.
  await expect(page.getByRole('region', { name: 'Selected period summary' })).toBeVisible({
    timeout: 60_000,
  });
  const dashboardViews = page.getByRole('navigation', { name: 'Dashboard views' });
  const assertSelectedPurple = async (name: string) => {
    const links = dashboardViews.getByRole('link');
    const selected = dashboardViews.getByRole('link', { name });
    await expect(selected).toHaveAttribute('aria-current', 'page');
    await expect(selected).toHaveCSS('background-color', 'rgb(123, 63, 152)');
    for (let index = 0; index < (await links.count()); index += 1) {
      const link = links.nth(index);
      if ((await link.getAttribute('aria-current')) !== 'page') {
        await expect(link).not.toHaveAttribute('aria-current', 'page');
        await expect(link).not.toHaveCSS('background-color', 'rgb(123, 63, 152)');
      }
    }
  };
  await assertSelectedPurple('Analytics');
  const analyticsResponse = page.waitForResponse((candidate) =>
    isRpcRequest(candidate.request(), analyticsReader, fromDate, toDateExclusive),
  );
  await page.getByLabel('From business date').fill(fromDate);
  await page.getByLabel('Through business date').fill(fromDate);
  const liveResponse = await analyticsResponse;
  expect(liveResponse.status()).toBe(200);
  const liveReport = ownerShopAnalyticsV1Schema.parse(await liveResponse.json());
  expect({ ...liveReport, asOf: oracle.asOf }).toEqual(oracle);
  await expect(page.getByText('This view is being developed.')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Selected period summary' })).toContainText(
    money(oracle.sales.salesCents),
  );
  await expect(
    page.getByRole('table', { name: 'Products ranked by net sales value' }),
  ).toBeVisible();
  await expect(
    page.getByRole('table', { name: 'Inventory movements and ledger-derived remaining quantity' }),
  ).toBeVisible();
  const firstProduct = oracle.products.items[0];
  expect(firstProduct).toBeTruthy();
  const productRow = page
    .getByRole('table', { name: 'Products ranked by net sales value' })
    .locator('tbody tr')
    .first();
  await expect(productRow).toContainText(firstProduct!.name);
  await expect(productRow).toContainText(money(firstProduct!.salesCents));
  const firstInventoryItem = oracle.inventory.items[0];
  if (firstInventoryItem) {
    const inventoryRow = page
      .getByRole('table', { name: 'Inventory movements and ledger-derived remaining quantity' })
      .locator('tbody tr')
      .filter({ has: page.getByRole('rowheader', { name: firstInventoryItem.name, exact: true }) });
    await expect(inventoryRow).toBeVisible();
    for (const amount of [
      firstInventoryItem.received,
      firstInventoryItem.sold,
      firstInventoryItem.writtenOff,
      firstInventoryItem.countAdjustment,
      firstInventoryItem.otherAdjustment,
      firstInventoryItem.remainingQuantity,
    ]) {
      await expect(inventoryRow).toContainText(quantity(amount));
    }
  }
  for (const tender of oracle.payments.tenders) {
    await expect(page.getByText(tender.method, { exact: true })).toBeVisible();
    await expect(
      page
        .locator('.luna-analytics-payment-list')
        .getByRole('listitem')
        .filter({ hasText: tender.method }),
    ).toContainText(money(tender.amountCents));
  }
  const axe = await new AxeBuilder({ page }).analyze();
  expect(
    axe.violations.filter((violation) => ['critical', 'serious'].includes(violation.impact ?? '')),
  ).toEqual([]);
  const browserAnalyticsRequest = ownerCalls.find((candidate) =>
    isRpcRequest(candidate, analyticsReader),
  );
  expect(browserAnalyticsRequest).toBeTruthy();
  expect(new URL(browserAnalyticsRequest!.url()).origin).toBe(target.apiUrl);
  for (const [name, viewport] of [
    ['mobile', { width: 390, height: 844 }],
    ['tablet', { width: 768, height: 1024 }],
    ['desktop', { width: 1280, height: 900 }],
  ] as const) {
    await page.setViewportSize(viewport);
    await noHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`analytics-${name}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  const emptyDate = johannesburgDate(-1);
  const emptyResponse = page.waitForResponse((candidate) =>
    isRpcRequest(candidate.request(), analyticsReader, emptyDate, fromDate),
  );
  await page.getByLabel('From business date').fill(emptyDate);
  await page.getByLabel('Through business date').fill(emptyDate);
  const emptyReport = ownerShopAnalyticsV1Schema.parse(await (await emptyResponse).json());
  expect(emptyReport.period.sessionCount).toBe(0);
  expect(emptyReport.sales.status).toBe('UNAVAILABLE');
  expect(emptyReport.sales.salesCents).toBeNull();
  expect(emptyReport.products.status).toBe('UNAVAILABLE');
  expect(emptyReport.payments.status).toBe('UNAVAILABLE');
  expect(emptyReport.inventory.status).toBe('UNAVAILABLE');
  expect(emptyReport.completeness.classification).toBe('UNAVAILABLE');
  await expect(page.getByRole('region', { name: 'Selected period summary' })).toContainText(
    'Unavailable',
  );
  await expect(page.getByText('No product sales are available for this period.')).toBeVisible();
  await expect(
    page.getByText('No recorded inventory movements are available for this period.'),
  ).toBeVisible();

  const restoredResponse = page.waitForResponse((candidate) =>
    isRpcRequest(candidate.request(), analyticsReader, fromDate, toDateExclusive),
  );
  await page.getByLabel('From business date').fill(fromDate);
  await page.getByLabel('Through business date').fill(fromDate);
  const restoredReport = ownerShopAnalyticsV1Schema.parse(await (await restoredResponse).json());
  expect({ ...restoredReport, asOf: oracle.asOf }).toEqual(oracle);

  const performanceResponse = page.waitForResponse((candidate) =>
    isRpcRequest(candidate.request(), 'owner_financial_performance_v2'),
  );
  await dashboardViews.getByRole('link', { name: 'Performance' }).click();
  await expect(page).toHaveURL(/\/owner\?view=performance$/u);
  await expect(dashboardViews).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Financial Performance' }),
  ).toBeVisible();
  const performance = await performanceResponse;
  expect(performance.status()).toBe(200);
  ownerFinancialPerformanceV2Schema.parse(await performance.json());
  await assertSelectedPurple('Performance');

  await dashboardViews.getByRole('link', { name: 'Operations' }).click();
  await expect(page).toHaveURL(/\/owner\?view=operations$/u);
  await expect(page.getByText('This view is being developed.')).toBeVisible();
  await assertSelectedPurple('Operations');
  await expect(page.getByRole('navigation', { name: 'Dashboard views' })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Shop analytics' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Financial Performance' })).toHaveCount(0);

  await dashboardViews.getByRole('link', { name: 'Overview' }).click();
  await expect(page).toHaveURL(/\/owner$/u);
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible();
  await assertSelectedPurple('Overview');
  await page.goBack();
  await expect(page).toHaveURL(/\/owner\?view=operations$/u);
  await assertSelectedPurple('Operations');
  await page.goForward();
  await expect(page).toHaveURL(/\/owner$/u);
  await assertSelectedPurple('Overview');

  await page.goto('/owner?view=performance');
  await expect(page).toHaveURL(/\/owner\?view=performance$/u);
  await expect(dashboardViews).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Financial Performance' }),
  ).toBeVisible();
  await assertSelectedPurple('Performance');
  await page.reload();
  await expect(page).toHaveURL(/\/owner\?view=performance$/u);
  await expect(dashboardViews).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Financial Performance' }),
  ).toBeVisible();

  await page.goto('/owner/financial-performance');
  await expect(page).toHaveURL(/\/owner\?view=performance$/u);
  await expect(dashboardViews).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Financial Performance' }),
  ).toBeVisible();

  await page.goto('/owner?view=analytics');
  await expect(page).toHaveURL(/\/owner\?view=analytics$/u);
  await expect(dashboardViews).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Shop analytics' })).toBeVisible();
  await assertSelectedPurple('Analytics');
  await page.goto('/owner/analytics');
  await expect(page).toHaveURL(/\/owner\?view=analytics$/u);
  await expect(dashboardViews).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Shop analytics' })).toBeVisible();

  const positionResponse = page.waitForResponse((candidate) =>
    isRpcRequest(candidate.request(), 'owner_financial_position_v1'),
  );
  await page
    .getByRole('navigation', { name: 'Owner' })
    .first()
    .getByRole('link', { name: 'Financial Position' })
    .click();
  await expect(page).toHaveURL(/\/owner\/financial-position$/u);
  await expect(page.getByRole('heading', { level: 1, name: 'Financial Position' })).toBeVisible();
  expect((await positionResponse).status()).toBe(200);

  await page
    .getByRole('navigation', { name: 'Owner' })
    .first()
    .getByRole('link', { name: 'Home' })
    .click();
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible();
  await dashboardViews.getByRole('link', { name: 'Analytics' }).click();
  await expect(page).toHaveURL(/\/owner\?view=analytics$/u);
  const filters = page.getByRole('region', { name: 'Reporting period controls' });
  await expect(filters.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  const revoke = await admin(target, `/rest/v1/shop_memberships?id=eq.${membershipId}`, 'PATCH', {
    revoked_at: new Date().toISOString(),
  });
  expect(revoke.response.status).toBe(200);
  cleanupMembershipIds = cleanupMembershipIds.filter((id) => id !== membershipId);
  const denied = page.waitForResponse(
    (candidate) =>
      isRpcRequest(candidate.request(), analyticsReader) && [401, 403].includes(candidate.status()),
    { timeout: 30_000 },
  );
  await filters.getByRole('button', { name: 'Refresh' }).click();
  await denied;
  await expect(page.getByRole('heading', { name: 'Shop access changed' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Selected period summary' })).toHaveCount(0);
  await expect(page.getByText(money(oracle.sales.salesCents), { exact: true })).toHaveCount(0);

  const workerEmail = `worker-integration-${uid()}@example.test`;
  const workerPassword = `LunaWorker-${uid()}-Aa9!`;
  const worker = await admin(target, '/auth/v1/admin/users', 'POST', {
    email: workerEmail,
    password: workerPassword,
    email_confirm: true,
  });
  expect(worker.response.status).toBe(200);
  const workerMembership = await admin(target, '/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: (worker.value as { id: string }).id,
    role: 'worker',
  });
  expect(workerMembership.response.status).toBe(201);
  const workerMembershipId = (workerMembership.value as Array<{ id: string }>)[0]!.id;
  cleanupMembershipIds.push(workerMembershipId);
  const workerContext = await page.context().browser()!.newContext();
  const workerPage = await workerContext.newPage();
  const workerReaderCalls: Request[] = [];
  workerPage.on('request', (candidate) => {
    if (isRpcRequest(candidate, analyticsReader)) workerReaderCalls.push(candidate);
  });
  await workerPage.goto('/sign-in');
  await workerPage.getByLabel('Email').fill(workerEmail);
  await workerPage.getByRole('textbox', { name: 'Password', exact: true }).fill(workerPassword);
  await workerPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(workerPage).not.toHaveURL(/\/sign-in$/u, { timeout: 60_000 });
  await workerPage.goto('/owner?view=analytics');
  await expect(workerPage).not.toHaveURL(/\/owner\?view=analytics$/u);
  await expect(workerPage.getByRole('heading', { name: 'Shop analytics' })).toHaveCount(0);
  expect(workerReaderCalls).toHaveLength(0);
  await workerContext.close();
});
