import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { requireDisposableE2ETarget } from './support/disposable-target';

type RpcBody = Record<string, unknown>;
type SalesResponse = { metrics: { netCompletedSalesCents: string } };
type CashResponse = { quality: string };
type ProcurementResponse = {
  metrics: {
    purchases: Array<{
      purchaseId: string;
      lines: Array<{ receivedQuantity: string; inTransitQuantity: string }>;
    }>;
  };
};
type CreditResponse = { report: string };
type StockResponse = {
  metrics: { products: Array<{ productId: string; endingQuantity: string }> };
};
type ActivityResponse = {
  items: Array<{
    eventType: string;
    canonicalRef: { id: string };
    eventClass: string;
    detailRoute: string;
  }>;
};
type AttentionResponse = {
  status: string;
  assessedCount: number;
  couldNotBeFullyAssessed: number;
  openParents: number;
};

const uid = () => randomUUID();

function fixtureSql(
  target: ReturnType<typeof requireDisposableE2ETarget>,
  statement: string,
): string {
  return execFileSync(
    'docker',
    [
      'exec',
      `supabase_db_${target.projectId}`,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-X',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      statement,
    ],
    { encoding: 'utf8' },
  ).trim();
}

async function jsonRequest(
  target: ReturnType<typeof requireDisposableE2ETarget>,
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

async function createLogin(target: ReturnType<typeof requireDisposableE2ETarget>, prefix: string) {
  const email = `${prefix}-${uid()}@example.test`;
  const password = `Sprint135-${uid()}-Aa9!`;
  const created = await jsonRequest(target, '/auth/v1/admin/users', {
    token: target.serviceRoleKey,
    key: target.serviceRoleKey,
    method: 'POST',
    body: { email, password, email_confirm: true },
  });
  expect(created.response.status).toBe(200);
  const user = created.value as { id: string };
  const login = await jsonRequest(target, '/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  expect(login.response.status).toBe(200);
  return {
    id: user.id,
    email,
    password,
    token: (login.value as { access_token: string }).access_token,
  };
}

async function adminInsert(
  target: ReturnType<typeof requireDisposableE2ETarget>,
  table: string,
  row: unknown,
) {
  const result = await jsonRequest(target, `/rest/v1/${table}`, {
    token: target.serviceRoleKey,
    key: target.serviceRoleKey,
    method: 'POST',
    body: row,
  });
  expect(result.response.status, `${table}: ${JSON.stringify(result.value)}`).toBe(201);
  return result.value;
}

async function rpc<T = RpcBody>(
  target: ReturnType<typeof requireDisposableE2ETarget>,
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

function envelope({
  operationType,
  shopId,
  actorId,
  deviceId,
  sessionId,
  localSequence,
  payload,
}: {
  operationType: string;
  shopId: string;
  actorId: string;
  deviceId: string;
  sessionId: string;
  localSequence: number;
  payload: Record<string, unknown>;
}) {
  return {
    envelopeVersion: 1,
    operationId: uid(),
    operationType,
    payloadVersion: operationType === 'sale.create' ? 2 : 1,
    shopId,
    actorId,
    deviceId,
    localSequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}

async function responseForRpc<T extends object = Record<string, unknown>>(
  page: Page,
  name: string,
): Promise<T> {
  const response = await page.waitForResponse(
    (candidate) =>
      candidate.url().includes(`/rest/v1/rpc/${name}`) && candidate.request().method() === 'POST',
  );
  expect(response.status(), `${name} live RPC status`).toBe(200);
  return response.json() as Promise<T>;
}

test('Owner reporting, Activity detail and Attention use live disposable canonical records', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Live disposable integration runs once');
  test.setTimeout(300_000);
  const target = requireDisposableE2ETarget();
  const owner = await createLogin(target, 's135-live-owner');
  const worker = await createLogin(target, 's135-live-worker');
  const shopId = uid();
  const sessionId = uid();
  const productId = uid();
  const priceId = uid();
  const supplierId = uid();
  const purchaseId = uid();
  const purchaseLineId = uid();
  const purchaseOperationId = uid();
  const historicalDeviceId = uid();
  const ownerDeviceId = uid();
  const workerDeviceId = uid();
  const shopName = `Live Sprint 13.5 ${uid().slice(0, 8)}`;
  const businessDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(
    new Date(),
  );
  const historicalPurchase = JSON.parse(
    fixtureSql(
      target,
      `select json_build_object(
        'createdAt',to_char((retired_at-interval '1 second') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'businessDate',((retired_at-interval '1 second') at time zone 'Africa/Johannesburg')::date::text
      )::text from private.procurement_policy where singleton;`,
    ),
  ) as { createdAt: string; businessDate: string };
  const historicalCreatedAt = historicalPurchase.createdAt;
  const historicalPurchaseBusinessDate = historicalPurchase.businessDate;

  await adminInsert(target, 'shops', { id: shopId, name: shopName });
  await adminInsert(target, 'shop_memberships', {
    shop_id: shopId,
    user_id: owner.id,
    role: 'owner',
  });
  const workerMembershipValue = await adminInsert(target, 'shop_memberships', {
    shop_id: shopId,
    user_id: worker.id,
    role: 'worker',
  });
  const workerMembership = (
    Array.isArray(workerMembershipValue) ? workerMembershipValue[0] : workerMembershipValue
  ) as { id?: string };
  let workerMembershipId = workerMembership.id;
  if (!workerMembershipId) {
    const membership = await jsonRequest(
      target,
      `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${worker.id}&select=id`,
      { token: target.serviceRoleKey, key: target.serviceRoleKey },
    );
    expect(membership.response.status).toBe(200);
    workerMembershipId = (membership.value as Array<{ id: string }>)[0]?.id;
  }
  expect(workerMembershipId).toBeTruthy();

  await rpc(target, owner.token, 'open_shop_session', {
    p_shop_id: shopId,
    p_session_id: sessionId,
  });
  await rpc(target, owner.token, 'activate_shop_session', { p_session_id: sessionId });
  await rpc(target, owner.token, 'create_product', {
    p_product_id: productId,
    p_shop_id: shopId,
    p_name: shopName,
    p_kind: 'physical',
    p_unit_code: 'each',
    p_pricing_mode: 'fixed',
    p_price_id: priceId,
    p_price_cents: '100',
  });
  const opening = await rpc<RpcBody>(target, owner.token, 'inventory_opening_balance', {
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
  const supplierName = `Supplier ${shopName}`;
  const purchasePayload = JSON.stringify({
    purchaseId,
    supplierId,
    purchaseDate: historicalPurchaseBusinessDate,
    lines: [
      {
        lineId: purchaseLineId,
        productId,
        quantityThousandths: '10000',
        lineCostCents: '5000',
      },
    ],
  });
  fixtureSql(
    target,
    `
    do $fixture$
    declare
      order_envelope jsonb := jsonb_build_object(
        'envelopeVersion',1,'operationId','${purchaseOperationId}'::uuid,'operationType','purchase.record',
        'payloadVersion',1,'shopId','${shopId}'::uuid,'actorId','${owner.id}'::uuid,
        'deviceId','${historicalDeviceId}'::uuid,'localSequence',1,
        'shopSessionId','${sessionId}'::uuid,'clientCreatedAt','${historicalCreatedAt}'::timestamptz,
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
          '${historicalDeviceId}',1,'${sessionId}','${historicalCreatedAt}'::timestamptz,'Africa/Johannesburg','claimed');
      insert into public.operation_payloads(shop_id,operation_id,payload)
        values('${shopId}','${purchaseOperationId}',order_envelope->'payload');
      perform set_config('avyl.operation_execute','${shopId}:${purchaseOperationId}',true);
      perform set_config('avyl.inventory_write','${shopId}:${purchaseOperationId}',true);
      insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_id,supplier_name,purchase_date)
        values('${purchaseId}','${shopId}','${purchaseOperationId}','${sessionId}','${owner.id}','owner_procurement',
          '${supplierId}','${supplierName}',(order_envelope->'payload'->>'purchaseDate')::date);
      insert into public.purchase_lines(id,shop_id,purchase_id,product_id,unit_code,product_name,quantity)
        select '${purchaseLineId}','${shopId}','${purchaseId}',p.id,p.unit_code,p.name,10
        from public.products p where p.id='${productId}' and p.shop_id='${shopId}';
      insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents)
        values('${shopId}','${purchaseLineId}',5000);
      perform private.finish_operation('${shopId}'::uuid,'${purchaseOperationId}'::uuid,'accepted','purchase_recorded',
        jsonb_build_object('entity_refs',jsonb_build_array(jsonb_build_object('type','purchase','id','${purchaseId}'))));
    end
    $fixture$;
  `,
  );
  expect(
    fixtureSql(
      target,
      `select (select state from public.operations where shop_id='${shopId}' and operation_id='${purchaseOperationId}')||'|'||(select new_orders_allowed::text from private.procurement_policy);`,
    ),
  ).toBe('accepted|false');
  const receipt = await rpc<RpcBody>(target, worker.token, 'purchase_receive', {
    p_envelope: {
      ...envelope({
        operationType: 'purchase.receive',
        shopId,
        actorId: worker.id,
        deviceId: workerDeviceId,
        sessionId,
        localSequence: 1,
        payload: {
          receiptId: uid(),
          purchaseId,
          lines: [{ receiptLineId: uid(), purchaseLineId, quantityThousandths: '4000' }],
        },
      }),
      actorMembershipId: workerMembershipId,
    },
  });
  expect(receipt.code).toBe('receipt_recorded');
  const saleId = uid();
  const saleLineId = uid();
  const sale = await rpc<RpcBody>(target, worker.token, 'create_sale', {
    p_envelope: {
      ...envelope({
        operationType: 'sale.create',
        shopId,
        actorId: worker.id,
        deviceId: workerDeviceId,
        sessionId,
        localSequence: 2,
        payload: {
          saleId,
          payments: [{ paymentId: uid(), method: 'cash', amountCents: '100' }],
          lines: [
            {
              lineId: saleLineId,
              productId,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId,
              expectedLineTotalCents: '100',
            },
          ],
        },
      }),
      payloadVersion: 2,
    },
  });
  expect(sale.code).toBe('sale_recorded');

  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(owner.email);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible({
    timeout: 60_000,
  });
  // Shop Reports opens on Sales and loads one section's reader at a time.
  const salesResponse = responseForRpc<SalesResponse>(page, 'owner_report_sales_v1');
  const reportsLink = page.getByRole('link', { name: 'Reports', exact: true }).first();
  await reportsLink.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Shop Reports', exact: true })).toBeVisible();
  const salesReport = await salesResponse;
  const section = page.locator('.luna-reports-section');
  const openSection = async <T extends object>(name: string, rpc: string) => {
    const response = responseForRpc<T>(page, rpc);
    await page
      .getByRole('navigation', { name: 'Report sections' })
      .getByRole('link', { name, exact: true })
      .click();
    return response;
  };
  expect(salesReport.metrics.netCompletedSalesCents).toBe('100');
  await expect(section).toContainText('R1.00');

  const cashReport = await openSection<CashResponse>('Cash & Expenses', 'owner_report_cash_v5');
  expect(cashReport.quality).toBe('UNKNOWN');
  await expect(section).toContainText('Unknown');

  const currentSalesResponse = await openSection<SalesResponse>('Sales', 'owner_report_sales_v1');
  await currentSalesResponse;
  const historicalSalesResponse = responseForRpc<SalesResponse>(page, 'owner_report_sales_v1');
  await page.getByLabel('Date in period').fill(historicalPurchaseBusinessDate);
  await historicalSalesResponse;
  const procurementReport = await openSection<ProcurementResponse>(
    'Purchases',
    'owner_report_procurement_v1',
  );
  expect(procurementReport.metrics.purchases[0].purchaseId).toBe(purchaseId);
  expect(procurementReport.metrics.purchases[0].lines[0].receivedQuantity).toBe('4.000');
  expect(procurementReport.metrics.purchases[0].lines[0].inTransitQuantity).toBe('6.000');
  await expect(section).toContainText(`Purchase ${purchaseId.slice(0, 8)}`);
  await expect(section).toContainText('6 each');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Purchases and receipts' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });

  const creditReport = await openSection<CreditResponse>('Credit', 'owner_report_credit_v1');
  expect(creditReport.report).toBe('credit');
  await expect(page.getByRole('heading', { name: 'Credit balance movement' })).toBeVisible();

  const stockReport = await openSection<StockResponse>('Stock', 'owner_report_stock_v1');
  expect(
    stockReport.metrics.products.find((product) => product.productId === productId).endingQuantity,
  ).toBe('8.000');
  await expect(section).toContainText(shopName);
  await expect(section).toContainText('8 each');

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations, JSON.stringify(axe.violations.map((item) => item.id))).toEqual([]);

  await openSection<SalesResponse>('Sales', 'owner_report_sales_v1');
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByRole('heading', { name: 'Sales adjustments' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });

  const emptySalesResponse = responseForRpc(page, 'owner_report_sales_v1');
  await page.getByLabel('Date in period').fill('2020-01-01');
  const emptySales = await emptySalesResponse;
  expect(emptySales.status).toBe('NO_SESSIONS_IN_PERIOD');
  await expect(
    page.getByRole('heading', { name: 'No trading sessions in this period' }),
  ).toBeVisible();
  const returnSalesResponse = responseForRpc(page, 'owner_report_sales_v1');
  await page.getByLabel('Date in period').fill(businessDate);
  await returnSalesResponse;

  const activityResponse = responseForRpc<ActivityResponse>(page, 'owner_activity_feed_v2');
  await page.getByRole('link', { name: 'Activity', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Shop Activity' })).toBeVisible();
  const activity = await activityResponse;
  const saleEvent = activity.items.find(
    (event) => event.eventType === 'sale.recorded' && event.canonicalRef.id === saleId,
  );
  expect(saleEvent.eventClass).toBe('BUSINESS_EVENT');
  expect(saleEvent.detailRoute).toBe(`/owner/reports/sale/${saleId}`);
  await page
    .getByRole('group', { name: 'Event type' })
    .getByRole('radio', { name: 'Shop activity' })
    .check();
  const saleActivityLink = page.getByRole('link', { name: /sale recorded/i });
  await expect(saleActivityLink).toBeVisible();
  await saleActivityLink.click();
  await expect(page.getByRole('heading', { name: 'Sale details' })).toBeVisible();
  await expect(page.getByText(`Sale ${saleId}`)).toBeVisible();
  await expect(page.getByText('Original sale gross')).toBeVisible();

  const attentionTotalsResponse = responseForRpc<AttentionResponse>(
    page,
    'owner_attention_quality_totals',
  );
  await page
    .getByRole('link', { name: /^Attention\b/ })
    .first()
    .click();
  const attentionTotals = await attentionTotalsResponse;
  expect(attentionTotals.status).toBe('AVAILABLE');
  expect(attentionTotals.assessedCount + attentionTotals.couldNotBeFullyAssessed).toBe(
    attentionTotals.openParents,
  );
  await expect(page.locator('.owner-attention-quality-totals')).toBeVisible();
});
