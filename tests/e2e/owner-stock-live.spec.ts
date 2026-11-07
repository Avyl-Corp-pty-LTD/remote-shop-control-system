import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Request } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { ownerStockSummarySchema } from '../../packages/sync-contracts/src/owner-dashboard';
import { stockProductRowSchema } from '../../apps/web/src/features/inventory/inventory-client';
import { requireDisposableE2ETarget } from './support/disposable-target';

const shopId = 'd36b097f-aed0-424c-9abf-a2cf2c460794';
const uid = () => randomUUID();

type Target = ReturnType<typeof requireDisposableE2ETarget>;
let target: Target | undefined;
let createdUserIds: string[] = [];
let membershipIds: string[] = [];
let foreignShopId: string | null = null;

async function api(
  current: Target,
  path: string,
  token = current.anonKey,
  method = 'GET',
  body?: unknown,
) {
  const response = await fetch(`${current.apiUrl}${path}`, {
    method,
    headers: {
      apikey: current.anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method === 'GET' ? {} : { Prefer: 'return=representation' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, value: (await response.json().catch(() => null)) as unknown };
}

async function createIdentity(current: Target, role: 'owner' | 'worker', assignedShop = shopId) {
  const email = `owner-stock-${role}-${uid()}@example.test`;
  const password = `LunaStock-${uid()}-Aa9!`;
  const created = await api(current, '/auth/v1/admin/users', current.serviceRoleKey, 'POST', {
    email,
    password,
    email_confirm: true,
  });
  expect(created.response.status).toBe(200);
  const id = (created.value as { id: string }).id;
  createdUserIds.push(id);
  const membership = await api(
    current,
    '/rest/v1/shop_memberships',
    current.serviceRoleKey,
    'POST',
    { shop_id: assignedShop, user_id: id, role },
  );
  expect(membership.response.status).toBe(201);
  const membershipId = (membership.value as Array<{ id: string }>)[0]!.id;
  membershipIds.push(membershipId);
  const login = await api(current, '/auth/v1/token?grant_type=password', current.anonKey, 'POST', {
    email,
    password,
  });
  expect(login.response.status).toBe(200);
  return { id, email, password, token: (login.value as { access_token: string }).access_token };
}

async function assertNoHorizontalOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(dimensions.scrollWidth, JSON.stringify(dimensions)).toBeLessThanOrEqual(
    dimensions.clientWidth + 1,
  );
}

test.afterEach(async () => {
  if (!target) return;
  for (const membershipId of membershipIds) {
    await api(
      target,
      `/rest/v1/shop_memberships?id=eq.${membershipId}`,
      target.serviceRoleKey,
      'PATCH',
      { revoked_at: new Date().toISOString() },
    );
  }
  for (const userId of createdUserIds)
    await api(target, `/auth/v1/admin/users/${userId}`, target.serviceRoleKey, 'DELETE');
  if (foreignShopId)
    await api(target, `/rest/v1/shops?id=eq.${foreignShopId}`, target.serviceRoleKey, 'DELETE');
  target = undefined;
  createdUserIds = [];
  membershipIds = [];
  foreignShopId = null;
});

test('Owner Stock reads real data, shows reader failures correctly, and stays inside the Stock shell', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'One authenticated Owner per live run');
  test.setTimeout(180_000);
  target = requireDisposableE2ETarget();
  const current = target;
  const owner = await createIdentity(current, 'owner');
  const worker = await createIdentity(current, 'worker');
  foreignShopId = uid();
  const otherShop = await api(current, '/rest/v1/shops', current.serviceRoleKey, 'POST', {
    id: foreignShopId,
    name: 'Temporary stock access test shop',
  });
  expect(otherShop.response.status).toBe(201);
  const otherOwner = await createIdentity(current, 'owner', foreignShopId);

  const summaryResponse = await api(
    current,
    '/rest/v1/rpc/owner_stock_summary',
    owner.token,
    'POST',
    { p_shop_id: shopId },
  );
  expect(summaryResponse.response.status).toBe(200);
  const summaryOracle = ownerStockSummarySchema.parse(summaryResponse.value);
  const productsResponse = await api(
    current,
    '/rest/v1/rpc/list_stock_products',
    owner.token,
    'POST',
    { p_shop_id: shopId },
  );
  expect(productsResponse.response.status).toBe(200);
  const productOracle = stockProductRowSchema.array().parse(productsResponse.value);

  const actualDelivery = await api(
    current,
    '/rest/v1/rpc/list_excess_delivery_attention',
    owner.token,
    'POST',
    { p_shop_id: shopId, p_limit: 25, p_cursor: null },
  );
  expect(actualDelivery.response.status).toBe(200);
  expect(actualDelivery.value).toMatchObject({ items: [], hasMore: false, totalCount: '0' });
  const workerDenied = await api(
    current,
    '/rest/v1/rpc/list_excess_delivery_attention',
    worker.token,
    'POST',
    { p_shop_id: shopId, p_limit: 25, p_cursor: null },
  );
  expect(workerDenied.response.status).toBe(403);
  const crossShopDenied = await api(
    current,
    '/rest/v1/rpc/list_excess_delivery_attention',
    otherOwner.token,
    'POST',
    { p_shop_id: shopId, p_limit: 25, p_cursor: null },
  );
  expect(crossShopDenied.response.status).toBe(403);

  const stockRequests: Request[] = [];
  page.on('request', (request) => {
    if (
      /\/rpc\/(owner_stock_summary|list_stock_products|list_excess_delivery_attention)$/u.test(
        request.url(),
      )
    )
      stockRequests.push(request);
  });
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible({
    timeout: 60_000,
  });
  await page.goto('/owner/stock?view=overview');
  const sections = page.getByRole('navigation', { name: 'Stock sections' });
  await expect(sections.getByRole('link')).toHaveCount(5);
  await expect(sections.getByRole('link', { name: 'Overview' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('heading', { name: 'Stock at a glance' })).toBeVisible();
  if (summaryOracle.status === 'AVAILABLE') {
    await expect(page.getByText('Physical products').locator('..').locator('strong')).toHaveText(
      String(summaryOracle.counts!.physical),
    );
  } else {
    await expect(
      page.getByText('Stock summary is unavailable. Retry when the connection is restored.'),
    ).toBeVisible();
  }
  await expect
    .poll(() => stockRequests.some((request) => request.url().includes('/rpc/list_stock_products')))
    .toBeTruthy();

  const productsTab = sections.getByRole('link', { name: 'Products' });
  await productsTab.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/owner\/stock\?view=products$/u);
  await expect(productsTab).toHaveAttribute('aria-current', 'page');
  await expect(page.getByLabel('Search products')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Manage product catalogue' })).toBeVisible();
  if (productOracle[0]) {
    await expect(page.getByText(productOracle[0].name, { exact: true }).first()).toBeVisible();
    await page.getByLabel('Search products').fill(productOracle[0].name);
    await expect(page.getByText(productOracle[0].name, { exact: true }).first()).toBeVisible();
  } else {
    await expect(
      page.getByText('No physical products are available in the catalogue.'),
    ).toBeVisible();
  }
  await assertNoHorizontalOverflow(page);
  const productSnapshot = await new AxeBuilder({ page }).analyze();
  expect(
    productSnapshot.violations.filter((violation) =>
      ['critical', 'serious'].includes(violation.impact ?? ''),
    ),
  ).toEqual([]);

  await page.getByRole('link', { name: 'Procurement', exact: true }).click();
  await expect(page).toHaveURL(/view=procurement$/u);
  await expect(page.getByRole('heading', { name: 'Procurement' })).toBeVisible();
  await expect(page.getByText('Loading purchase history…')).toHaveCount(0, { timeout: 30_000 });
  await expect(
    page.getByText(
      'Purchase history could not be loaded. The list below is not confirmed. Retry to check again.',
    ),
  ).toHaveCount(0);
  await assertNoHorizontalOverflow(page);

  await page.route('**/rest/v1/rpc/list_excess_delivery_attention', (route) => route.abort());
  await page.getByRole('link', { name: 'Reconciliation', exact: true }).click();
  await expect(page).toHaveURL(/view=reconciliation$/u);
  await page.reload();
  await expect(page.getByText('Delivery reports could not be loaded.')).toBeVisible({
    timeout: 30_000,
  });
  await page.unroute('**/rest/v1/rpc/list_excess_delivery_attention');
  await page.getByRole('button', { name: 'Retry delivery reports' }).click();
  await expect(page.getByText('No reports.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Delivery reports could not be loaded.')).toHaveCount(0);

  await page.getByRole('link', { name: 'Costing', exact: true }).click();
  await expect(page).toHaveURL(/view=costing$/u);
  await expect(page.getByRole('heading', { name: 'Stock Valuation' })).toBeVisible();
  await expect(
    page.getByText(/Costing activation is unavailable until the costing contract is released/u),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('group', { name: 'Operational checkpoint' })).toHaveCount(0);
  await assertNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Stock at a glance' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByRole('link', { name: 'Products', exact: true }).click();
  await assertNoHorizontalOverflow(page);
  await page.setViewportSize({ width: 1365, height: 900 });
  await page.goBack();
  await expect(page).toHaveURL(/view=overview$/u);
  await page.goForward();
  await expect(page).toHaveURL(/view=products$/u);

  await api(
    current,
    `/rest/v1/shop_memberships?id=eq.${membershipIds[0]}`,
    current.serviceRoleKey,
    'PATCH',
    { revoked_at: new Date().toISOString() },
  );
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Shop access ended' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText('Manage product catalogue')).toHaveCount(0);
});
