import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Request } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { localSupabaseEnvironment } from '../../scripts/local-supabase-env.mjs';
import {
  loadInternalProfile,
  verifyInternalTarget,
} from '../../scripts/internal-disposable-target.mjs';
import { ownerStockSummarySchema } from '../../packages/sync-contracts/src/owner-dashboard';
import { stockProductRowSchema } from '../../apps/web/src/features/inventory/inventory-client';
import { requireDisposableE2ETarget } from './support/disposable-target';

let shopId = '';
const uid = () => randomUUID();

type Target = ReturnType<typeof requireDisposableE2ETarget>;
let target: Target | undefined;
let createdUserIds: string[] = [];
let membershipIds: string[] = [];
let foreignShopId: string | null = null;
let fixtureWritesStarted = false;

function readOnlySql(statement: string): string {
  const local = localSupabaseEnvironment();
  const expectedWorkdir = process.env.RCSS_TEST_WORKDIR;
  if (!expectedWorkdir || !process.env.RCSS_INTERNAL_TEST_PROFILE)
    throw new Error('A verified internal E2E profile is required for disposable SQL assertions.');
  const profile = loadInternalProfile(process.env.RCSS_INTERNAL_TEST_PROFILE, expectedWorkdir);
  const runDocker = (
    command: string,
    args: string[],
    options: Parameters<typeof execFileSync>[2],
  ) =>
    execFileSync(
      command,
      command === 'docker' ? ['--context', 'desktop-linux', ...args] : args,
      options,
    );
  verifyInternalTarget(profile, { run: runDocker, expectedWorkdir });
  const projectId = String(local.E2E_PROJECT_ID);
  return runDocker(
    'docker',
    [
      'exec',
      `supabase_db_${projectId}`,
      'psql',
      '-X',
      '-A',
      '-t',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      statement,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

/** This E2E-only fixture write is allowed only after the unchanged profile guard passes. */
function fixtureSql(statement: string): string {
  const local = localSupabaseEnvironment();
  const expectedWorkdir = process.env.RCSS_TEST_WORKDIR;
  if (!expectedWorkdir || !process.env.RCSS_INTERNAL_TEST_PROFILE)
    throw new Error('A verified internal E2E profile is required for disposable SQL fixtures.');
  const profile = loadInternalProfile(process.env.RCSS_INTERNAL_TEST_PROFILE, expectedWorkdir);
  const runDocker = (
    command: string,
    args: string[],
    options: Parameters<typeof execFileSync>[2],
  ) =>
    execFileSync(
      command,
      command === 'docker' ? ['--context', 'desktop-linux', ...args] : args,
      options,
    );
  verifyInternalTarget(profile, { run: runDocker, expectedWorkdir });
  const projectId = String(local.E2E_PROJECT_ID);
  return runDocker(
    'docker',
    [
      'exec',
      `supabase_db_${projectId}`,
      'psql',
      '-X',
      '-A',
      '-t',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      statement,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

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
  if (fixtureWritesStarted && target) {
    const projectId = String(localSupabaseEnvironment().E2E_PROJECT_ID);
    console.info(
      `Disposable browser target ${projectId} is consumed; provision a fresh isolated target before rerunning this live fixture.`,
    );
  }
  target = undefined;
  createdUserIds = [];
  membershipIds = [];
  foreignShopId = null;
  fixtureWritesStarted = false;
});

test('Owner and Worker Stock journeys preserve live inventory and cost facts', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'One authenticated Owner per live run');
  test.setTimeout(180_000);
  target = requireDisposableE2ETarget();
  const current = target;
  expect(
    readOnlySql(
      "select count(*) from public.shops where id<>'00000000-0000-4000-8000-000000000001' or name<>'AVYL Local Demo Shop';",
    ),
    'live write test requires a fresh disposable database with only the repository seed shop',
  ).toBe('0');
  expect(readOnlySql('select count(*) from public.operations;')).toBe('0');
  expect(readOnlySql('select count(*) from public.shop_memberships;')).toBe('0');
  fixtureWritesStarted = true;
  shopId = uid();
  const createdShop = await api(current, '/rest/v1/shops', current.serviceRoleKey, 'POST', {
    id: shopId,
    name: 'Temporary live stock UI test shop',
  });
  expect(createdShop.response.status, JSON.stringify(createdShop.value)).toBe(201);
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
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible({
    timeout: 60_000,
  });
  await page.goto('/owner/stock?view=overview');
  const sections = page.getByRole('navigation', { name: 'Stock sections' });
  await expect(sections.getByRole('link')).toHaveCount(5, { timeout: 30_000 });
  await expect(sections.getByRole('link', { name: 'Overview' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('heading', { name: 'Stock at a glance' })).toBeVisible();
  if (summaryOracle.status === 'AVAILABLE') {
    if (summaryOracle.counts!.physical === 0) {
      await expect(page.getByRole('heading', { name: 'No stocked products yet' })).toBeVisible();
    } else {
      await expect(page.locator('#stock-physical-title').locator('..')).toContainText(
        String(summaryOracle.counts!.physical),
      );
    }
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

  const addedProductName = `Live stock ${uid().slice(0, 8)}`;
  await page.getByLabel('Product name').fill(addedProductName);
  await page.getByLabel('Selling price (R)').fill('25.00');
  await page.getByLabel('Starting stock').fill('10');
  await page.getByLabel('Cost of this stock').selectOption('known');
  await page.getByLabel(/Total paid for all 10 each/u).fill('40.00');
  await page.getByLabel('Where does this cost come from?').fill('Synthetic live-browser invoice');
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: `${addedProductName} was added` }),
  ).toBeVisible({
    timeout: 30_000,
  });
  const addedProductResponse = await api(
    current,
    `/rest/v1/products?shop_id=eq.${shopId}&name=eq.${encodeURIComponent(addedProductName)}&select=id,name`,
    current.serviceRoleKey,
  );
  expect(addedProductResponse.response.status).toBe(200);
  const addedProducts = addedProductResponse.value as { id: string; name: string }[];
  expect(addedProducts).toHaveLength(1);
  const addedProductId = addedProducts[0]!.id;
  const openingMovement = await api(
    current,
    `/rest/v1/inventory_movements?shop_id=eq.${shopId}&product_id=eq.${addedProductId}&select=quantity_delta,movement_type`,
    current.serviceRoleKey,
  );
  expect(openingMovement.response.status).toBe(200);
  expect(openingMovement.value).toEqual([{ quantity_delta: 10, movement_type: 'opening_balance' }]);

  // The costing release approval is synthetic test authorization for this new disposable database.
  // It exercises the real Owner activation screen and is never written to a shared environment.
  fixtureSql(
    "insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by) values ('luna.wac.bounded.v1','isolated stock Playwright fixture','test harness')",
  );
  await sections.getByRole('link', { name: 'Costing', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ready to activate' })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Activate costing' }).click();
  await expect(page.getByText('Costing activation confirmed by the server.')).toBeVisible({
    timeout: 30_000,
  });
  expect(
    readOnlySql(
      `select count(*) from private.inventory_costing_activations where shop_id='${shopId}'`,
    ),
  ).toBe('1');

  await sections.getByRole('link', { name: 'Products', exact: true }).click();
  const freeProductName = `Live free stock ${uid().slice(0, 8)}`;
  await page.getByLabel('Product name').fill(freeProductName);
  await page.getByLabel('Selling price (R)').fill('20.00');
  await page.getByLabel('Starting stock').fill('3');
  await page.getByLabel('Cost of this stock').selectOption('free');
  await page.getByLabel('Why was it free?').fill('Synthetic free sample');
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: `${freeProductName} was added` }),
  ).toBeVisible({
    timeout: 30_000,
  });
  const freeProductId = (
    (
      await api(
        current,
        `/rest/v1/products?shop_id=eq.${shopId}&name=eq.${encodeURIComponent(freeProductName)}&select=id`,
        current.serviceRoleKey,
      )
    ).value as { id: string }[]
  )[0]!.id;

  await page.getByRole('button', { name: 'Add another product' }).click();
  const unknownProductName = `Live unknown stock ${uid().slice(0, 8)}`;
  await page.getByLabel('Product name').fill(unknownProductName);
  await page.getByLabel('Selling price (R)').fill('30.00');
  await page.getByLabel('Starting stock').fill('5');
  await page.getByLabel('Cost of this stock').selectOption('unknown');
  await expect(page.getByText(/Profit on these units stays unavailable/u)).toBeVisible();
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: `${unknownProductName} was added` }),
  ).toBeVisible({
    timeout: 30_000,
  });
  const unknownProductId = (
    (
      await api(
        current,
        `/rest/v1/products?shop_id=eq.${shopId}&name=eq.${encodeURIComponent(unknownProductName)}&select=id`,
        current.serviceRoleKey,
      )
    ).value as { id: string }[]
  )[0]!.id;
  expect(
    readOnlySql(
      `select (select count(*) from private.inventory_cost_entries where shop_id='${shopId}' and product_id='${freeProductId}' and cost_state='KNOWN' and value_minor_numerator=0)||'|'||(select count(*) from private.inventory_cost_entries where shop_id='${shopId}' and product_id='${unknownProductId}' and cost_state='UNKNOWN');`,
    ),
  ).toBe('1|1');

  // A genuine Worker records quantity only. The app has no cost editor for this role.
  const workerContext = await browser.newContext();
  const workerPage = await workerContext.newPage();
  await workerPage.goto('/sign-in');
  await workerPage.getByLabel('Email').fill(worker.email);
  await workerPage.getByRole('textbox', { name: 'Password', exact: true }).fill(worker.password);
  await workerPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(workerPage.getByRole('heading', { name: /^Today at /u })).toBeVisible({
    timeout: 30_000,
  });
  const workerCostReaderDenied = await api(
    current,
    '/rest/v1/rpc/owner_unknown_cost_stock_v1',
    worker.token,
    'POST',
    { p_shop_id: shopId },
  );
  expect(workerCostReaderDenied.response.status).toBe(403);
  const openSessionId = readOnlySql(
    `select id from public.shop_sessions where shop_id='${shopId}' and state='open' order by opened_at desc limit 1`,
  );
  const activateSession = await api(
    current,
    '/rest/v1/rpc/activate_shop_session',
    owner.token,
    'POST',
    { p_session_id: openSessionId },
  );
  expect(activateSession.response.status, JSON.stringify(activateSession.value)).toBe(200);
  await workerPage.goto('/worker/receive');
  await expect(workerPage.getByRole('heading', { name: 'Receive stock' }).first()).toBeVisible();
  await expect(workerPage.getByLabel('Cost of this stock')).toHaveCount(0);
  await workerPage.getByRole('combobox', { name: 'Product' }).selectOption(unknownProductId);
  await workerPage.getByLabel(/^Quantity received/u).fill('2');
  await workerPage.getByRole('button', { name: 'Receive stock', exact: true }).click();
  await expect(workerPage.getByRole('status').filter({ hasText: 'Stock received:' })).toBeVisible({
    timeout: 30_000,
  });
  expect(
    readOnlySql(
      `select (select count(*) from public.inventory_movements where shop_id='${shopId}' and product_id='${unknownProductId}' and movement_type='receipt')||'|'||(select count(*) from public.cash_movements where shop_id='${shopId}')||'|'||(select count(*) from public.expenses where shop_id='${shopId}');`,
    ),
  ).toBe('1|0|0');

  await workerPage.goto('/worker/sale');
  await workerPage
    .getByRole('button', { name: new RegExp(`^Add ${unknownProductName},`, 'u') })
    .click();
  await workerPage.getByRole('button', { name: 'Cash', exact: true }).click();
  await workerPage.getByRole('button', { name: 'Record cash sale' }).click();
  await expect(workerPage.getByRole('heading', { name: 'Sale recorded' })).toBeVisible({
    timeout: 30_000,
  });
  const saleSnapshot = readOnlySql(
    `select (select count(*) from public.sale_lines where shop_id='${shopId}' and product_id='${unknownProductId}')||'|'||coalesce((select string_agg(row(cost_state,quantity_numerator,costed_quantity_numerator,uncosted_quantity_numerator,value_minor_numerator)::text,',' order by entry_id) from private.inventory_cost_entries where shop_id='${shopId}' and product_id='${unknownProductId}' and entry_purpose='sale_snapshot'),'none')||'|'||(select count(*) from public.cash_movements where shop_id='${shopId}')||'|'||(select count(*) from public.expenses where shop_id='${shopId}');`,
  );
  expect(saleSnapshot).toMatch(/^1\|.*UNKNOWN.*\|1\|0$/u);
  await page.goto('/owner/stock?view=costing');
  await expect(page.getByRole('heading', { name: 'Resolve unknown stock cost' })).toBeVisible();
  const resolutionForm = page.locator('form').filter({
    has: page.getByRole('heading', { name: unknownProductName, exact: true }),
  });
  await resolutionForm.getByLabel('Quantity to resolve').fill('6');
  await resolutionForm.getByLabel('Total paid (R)').fill('60.00');
  await resolutionForm.getByLabel('Reason or source').fill('Synthetic remaining-stock count');
  const resolutionRequests: string[] = [];
  await page.route('**/rest/v1/rpc/inventory_cost_resolve', async (route) => {
    resolutionRequests.push(route.request().postData() ?? '');
    if (resolutionRequests.length === 1) await route.abort('failed');
    else await route.continue();
  });
  await resolutionForm
    .getByRole('button', { name: 'Resolve unknown stock cost', exact: true })
    .click();
  await expect(
    resolutionForm.getByRole('status').filter({ hasText: 'result is still being checked' }),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Check unfinished stock work' }).click();
  await expect(page).toHaveURL(/view=reconciliation$/u);
  const savedResolution = page.getByRole('listitem').filter({ hasText: 'Stock cost resolved' });
  await savedResolution.getByRole('button', { name: 'Retry saved request' }).click();
  await expect
    .poll(
      () =>
        readOnlySql(
          `select state||'|'||result_code from public.operations where shop_id='${shopId}' and operation_type='inventory.cost_resolution'`,
        ),
      { timeout: 30_000 },
    )
    .toBe('accepted|cost_resolved');
  expect(resolutionRequests).toHaveLength(2);
  expect(JSON.parse(resolutionRequests[1]!)).toEqual(JSON.parse(resolutionRequests[0]!));
  await page.goto('/owner/stock?view=costing');
  await expect(page.getByRole('heading', { name: 'Resolve unknown stock cost' })).toBeVisible();
  const resolvedForm = page.locator('form').filter({
    has: page.getByRole('heading', { name: unknownProductName, exact: true }),
  });
  await expect(
    page.getByRole('listitem').filter({ hasText: 'Synthetic remaining-stock count' }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(resolvedForm).toHaveCount(0);
  expect(
    readOnlySql(
      `select (select count(*) from public.sale_lines where shop_id='${shopId}' and product_id='${unknownProductId}')||'|'||coalesce((select string_agg(row(cost_state,quantity_numerator,costed_quantity_numerator,uncosted_quantity_numerator,value_minor_numerator)::text,',' order by entry_id) from private.inventory_cost_entries where shop_id='${shopId}' and product_id='${unknownProductId}' and entry_purpose='sale_snapshot'),'none')||'|'||(select count(*) from public.cash_movements where shop_id='${shopId}')||'|'||(select count(*) from public.expenses where shop_id='${shopId}');`,
    ),
  ).toBe(saleSnapshot);
  expect(
    readOnlySql(
      `select resolved_quantity_milli||'|'||total_cost_cents||'|'||actor_user_id from public.inventory_cost_resolutions where shop_id='${shopId}' and product_id='${unknownProductId}'`,
    ),
  ).toBe(`6000|6000|${owner.id}`);
  await workerPage.getByRole('button', { name: 'New sale' }).click();
  await workerPage
    .getByRole('button', { name: new RegExp(`^Add ${unknownProductName},`, 'u') })
    .click();
  await workerPage.getByRole('button', { name: 'Cash', exact: true }).click();
  await workerPage.getByRole('button', { name: 'Record cash sale' }).click();
  await expect(workerPage.getByRole('heading', { name: 'Sale recorded' })).toBeVisible({
    timeout: 30_000,
  });
  expect(
    readOnlySql(
      `select string_agg(cost_state,',' order by recorded_at,entry_id) from private.inventory_cost_entries where shop_id='${shopId}' and product_id='${unknownProductId}' and entry_purpose='sale_snapshot'`,
    ),
  ).toBe('UNKNOWN,KNOWN');

  // Seed a valid pre-retirement accepted order as isolated historical data, then finish it through
  // the retained Worker delivery screen. The current policy remains retired throughout.
  const supplierId = uid();
  const supplierName = `Legacy supplier ${uid().slice(0, 6)}`;
  // Historical facts belong to their original device. Reusing the active Owner device would consume a
  // sequence unknown to its local allocator and make the next real operation collide.
  const historicalDeviceId = uid();
  const purchaseOperationId = uid();
  const orderId = uid();
  const orderLineId = uid();
  const createdAt = new Date().toISOString();
  const purchasePayload = JSON.stringify({
    purchaseId: orderId,
    supplierId,
    purchaseDate: createdAt.slice(0, 10),
    lines: [
      {
        lineId: orderLineId,
        productId: freeProductId,
        quantityThousandths: '2000',
        lineCostCents: '1000',
      },
    ],
  });
  fixtureSql(`
    do $fixture$
    declare
      order_envelope jsonb := jsonb_build_object(
        'envelopeVersion',1,'operationId','${purchaseOperationId}'::uuid,'operationType','purchase.record',
        'payloadVersion',1,'shopId','${shopId}'::uuid,'actorId','${owner.id}'::uuid,
        'deviceId','${historicalDeviceId}'::uuid,'localSequence',1,
        'shopSessionId','${openSessionId}'::uuid,'clientCreatedAt','${createdAt}'::timestamptz,
        'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload','${purchasePayload}'::jsonb
      );
      parsed jsonb;
      fingerprint bytea;
    begin
      parsed := private.parse_operation_envelope(order_envelope);
      fingerprint := private.operation_semantic_hash(parsed);
      perform set_config('request.jwt.claim.sub','${owner.id}',true);
      perform set_config('request.jwt.claims','{"sub":"${owner.id}","role":"authenticated","aud":"authenticated"}',true);
      perform set_config('avyl.supplier_write','${shopId}:${supplierId}',true);
      insert into public.suppliers(shop_id,id,name,created_by,updated_by)
        values('${shopId}','${supplierId}','${supplierName}','${owner.id}','${owner.id}');
      insert into public.devices(shop_id,id,first_seen_by)
        values('${shopId}','${historicalDeviceId}','${owner.id}');
      perform set_config('avyl.operation_claim','${shopId}:${purchaseOperationId}',true);
      insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,
        hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
        values('${shopId}','${purchaseOperationId}','purchase.record',1,1,fingerprint,1,'${owner.id}','owner',
          '${historicalDeviceId}',1,'${openSessionId}','${createdAt}'::timestamptz,'Africa/Johannesburg','claimed');
      insert into public.operation_payloads(shop_id,operation_id,payload)
        values('${shopId}','${purchaseOperationId}',order_envelope->'payload');
      perform set_config('avyl.operation_execute','${shopId}:${purchaseOperationId}',true);
      perform set_config('avyl.inventory_write','${shopId}:${purchaseOperationId}',true);
      insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_id,supplier_name,purchase_date)
        values('${orderId}','${shopId}','${purchaseOperationId}','${openSessionId}','${owner.id}','owner_procurement',
          '${supplierId}','${supplierName}',(order_envelope->'payload'->>'purchaseDate')::date);
      insert into public.purchase_lines(id,shop_id,purchase_id,product_id,unit_code,product_name,quantity)
        select '${orderLineId}','${shopId}','${orderId}',p.id,p.unit_code,p.name,2
        from public.products p where p.id='${freeProductId}' and p.shop_id='${shopId}';
      insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents)
        values('${shopId}','${orderLineId}',1000);
      perform private.finish_operation('${shopId}'::uuid,'${purchaseOperationId}'::uuid,'accepted','purchase_recorded',
        jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','purchase','id','${orderId}'))));
    end
    $fixture$;
  `);
  expect(
    readOnlySql(
      `select (select state from public.operations where shop_id='${shopId}' and operation_id='${purchaseOperationId}')||'|'||(select origin from public.purchases where shop_id='${shopId}' and id='${orderId}')||'|'||(select new_orders_allowed::text from private.procurement_policy);`,
    ),
  ).toBe('accepted|owner_procurement|false');
  await workerPage.goto('/worker/receive-orders');
  await expect(
    workerPage.getByRole('heading', { name: 'Receive expected delivery' }),
  ).toBeVisible();
  await workerPage.getByRole('button', { name: new RegExp(supplierName, 'u') }).click();
  await workerPage
    .getByRole('group', { name: `Confirm ${freeProductName}` })
    .getByRole('button', { name: 'Received', exact: true })
    .click();
  await workerPage.getByRole('button', { name: 'Review receipt' }).click();
  await workerPage.getByRole('button', { name: 'Record receipt' }).click();
  await expect(workerPage.getByRole('status').filter({ hasText: 'Receipt recorded.' })).toBeVisible(
    {
      timeout: 30_000,
    },
  );
  expect(
    readOnlySql(
      `select (select count(*) from public.receipts where shop_id='${shopId}' and purchase_id='${orderId}')||'|'||(select count(*) from public.cash_movements where shop_id='${shopId}')||'|'||(select count(*) from public.expenses where shop_id='${shopId}');`,
    ),
  ).toBe('1|2|0');
  await page.goto('/owner/stock?view=procurement&procurement=orders');
  await expect(page.getByText(supplierName, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Create purchase order' })).toHaveCount(0);
  await workerContext.close();

  await sections.getByRole('link', { name: 'Receive stock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Receive stock' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Product' }).selectOption(addedProductId, {
    timeout: 15_000,
  });
  await page.getByLabel(/^Quantity received/u).fill('2');
  await page.getByLabel('Cost of this stock').selectOption('known');
  await page.getByLabel(/Total paid for all 2 each/u).fill('9.00');
  await page.getByLabel('Where does this cost come from?').fill('Synthetic live-browser receipt');
  const cashExpenseBeforeOwnerReceipt = readOnlySql(
    `select (select count(*) from public.cash_movements where shop_id='${shopId}')||'|'||(select count(*) from public.expenses where shop_id='${shopId}');`,
  );
  await page.getByRole('button', { name: 'Receive stock', exact: true }).click();
  const uncertainReceipt = page
    .getByRole('alert')
    .filter({ hasText: 'This receipt may have been recorded.' });
  const recordedReceipt = page.getByRole('status').filter({
    hasText: /Stock received:|previous receipt was recorded/u,
  });
  await expect
    .poll(async () => (await uncertainReceipt.count()) + (await recordedReceipt.count()), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  if (await uncertainReceipt.isVisible()) {
    await uncertainReceipt.getByRole('button', { name: 'Check this receipt' }).click();
  }
  await expect(recordedReceipt).toBeVisible({
    timeout: 30_000,
  });
  const receivedMovements = await api(
    current,
    `/rest/v1/inventory_movements?shop_id=eq.${shopId}&product_id=eq.${addedProductId}&select=quantity_delta,movement_type`,
    current.serviceRoleKey,
  );
  expect(receivedMovements.response.status).toBe(200);
  expect(receivedMovements.value).toHaveLength(2);
  expect(receivedMovements.value).toEqual(
    expect.arrayContaining([
      { quantity_delta: 10, movement_type: 'opening_balance' },
      { quantity_delta: 2, movement_type: 'receipt' },
    ]),
  );
  expect(
    readOnlySql(
      `select (select count(*) from public.cash_movements where shop_id='${shopId}')||'|'||(select count(*) from public.expenses where shop_id='${shopId}');`,
    ),
  ).toBe(cashExpenseBeforeOwnerReceipt);

  await assertNoHorizontalOverflow(page);
  const productSnapshot = await new AxeBuilder({ page }).analyze();
  expect(
    productSnapshot.violations.filter((violation) =>
      ['critical', 'serious'].includes(violation.impact ?? ''),
    ),
  ).toEqual([]);

  await expect(page.getByRole('link', { name: 'Procurement', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Receive stock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Receive stock' })).toBeVisible();
  await assertNoHorizontalOverflow(page);

  await page.getByRole('link', { name: 'Reconciliation', exact: true }).click();
  await expect(page).toHaveURL(/view=reconciliation$/u);
  await expect(page.getByRole('heading', { name: 'Stock count reconciliation' })).toBeVisible();

  await page.getByRole('link', { name: 'Costing', exact: true }).click();
  await expect(page).toHaveURL(/view=costing$/u);
  await expect(page.getByRole('heading', { name: 'Stock costing' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Resolve unknown stock cost' })).toBeVisible();
  await assertNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Stock at a glance' })).toBeVisible();
  await assertNoHorizontalOverflow(page);
  await page.setViewportSize({ width: 768, height: 1024 });
  await sections.getByRole('link', { name: 'Products', exact: true }).click();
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
