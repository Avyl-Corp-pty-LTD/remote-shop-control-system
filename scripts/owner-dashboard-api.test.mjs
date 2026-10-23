import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';
import {
  ownerAttentionPageSchema,
  ownerActivityPageSchema,
  ownerCashSummarySchema,
  ownerCreditSummarySchema,
  ownerFreshnessSummarySchema,
  ownerHomeSummarySchema,
  ownerSalesSummarySchema,
  ownerStockSummarySchema,
  ownerSessionWindowsSchema,
} from '../packages/sync-contracts/src/owner-dashboard.ts';

const local = localSupabaseEnvironment();
const url = requireLocalUrl(local.API_URL).replace(/\/$/, '');
const anonKey = local.ANON_KEY;
const serviceKey = local.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey);
const sql = (statement) =>
  execFileSync(
    'psql',
    [local.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    { encoding: 'utf8' },
  ).trim();
async function request(path, { token = anonKey, key = anonKey, method = 'GET', body } = {}) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, body: await response.json().catch(() => null) };
}
const admin = (path, method, body) =>
  request(path, { method, body, token: serviceKey, key: serviceKey });
async function user() {
  const email = `owner-reads-${randomUUID()}@example.test`;
  const password = `Read-${randomUUID()}-Aa9!`;
  const made = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(made.response.status, 200, JSON.stringify(made.body));
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.body));
  return { id: made.body.id, token: login.body.access_token };
}
const rpcNames = [
  ['owner_session_windows', { p_shop_id: null }],
  ['owner_sales_summary', { p_shop_id: null, p_window: 'TODAY' }],
  ['owner_cash_summary', { p_shop_id: null }],
  ['owner_stock_summary', { p_shop_id: null }],
  ['owner_credit_summary', { p_shop_id: null }],
  ['owner_freshness_summary', { p_shop_id: null }],
  ['owner_home_summary', { p_shop_id: null }],
  ['owner_attention_page', { p_shop_id: null, p_limit: 100, p_cursor: null }],
  ['owner_activity_page', { p_shop_id: null, p_limit: 100, p_cursor: null }],
];
const activityFunction = sql(
  "select pg_get_functiondef('public.owner_activity_page(uuid,integer,jsonb)'::regprocedure)",
);
const attentionFunction = sql(
  "select pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure)",
);
const homeFunction = sql(
  "select pg_get_functiondef('public.owner_home_summary(uuid)'::regprocedure)",
);
const homeQualityCase = homeFunction.match(
  /'quality',\s*case([\s\S]*?)end,\s*'currentSession'/iu,
)?.[1];
assert.ok(homeQualityCase, 'Home exposes its canonical module quality composition');
assert.match(
  homeQualityCase,
  /attention->'totals'->>'actionable'[\s\S]*?then 'NEEDS_ATTENTION'/iu,
  'actionable Attention contributes NEEDS_ATTENTION to Home quality',
);
const cashFunction = sql(
  "select pg_get_functiondef('public.owner_cash_summary(uuid)'::regprocedure)",
);
const priorCashFunction = sql(
  "select pg_get_functiondef('public.owner_cash_summary_sprint12(uuid)'::regprocedure)",
);
assert.match(
  priorCashFunction,
  /o\.state='awaiting_dependencies'[\s\S]*?private\.owner_possible_unsynced\(p_shop_id\)\) then 'INCOMPLETE'/iu,
  'the preserved cash summary keeps its frozen awaiting-operation quality rule',
);
assert.match(
  cashFunction,
  /result:=public\.owner_cash_summary_sprint12\(p_shop_id\)[\s\S]*?o\.operation_type='sale\.correct'[\s\S]*?o\.state in \('awaiting_dependencies','needs_attention'\)[\s\S]*?correction_unresolved>0[\s\S]*?INCOMPLETE/iu,
  'correction-aware cash summary composes the frozen rule with unresolved correction operations',
);
const stockFunction = sql(
  "select pg_get_functiondef('public.owner_stock_summary(uuid)'::regprocedure)",
);
assert.match(
  stockFunction,
  /jsonb_array_elements\(reconciliation_doc\)[\s\S]*?where l->>'state' in \('pending','pending_investigation'\)\) then 'NEEDS_ATTENTION'/iu,
  'open Stock reconciliation affects quality independently of current session state',
);
const attentionBoundedBlock = attentionFunction.match(
  /bounded as \(([\s\S]*?)\),\s*numbered as/i,
)?.[1];
assert.ok(attentionBoundedBlock, 'Attention exposes its bounded canonical cursor set');
assert.match(
  attentionBoundedBlock,
  /\(severity_rank,category_rank,opened_at,attention_id\)>\(cursor_severity,cursor_category,cursor_time,cursor_id\)/iu,
  'Attention continuation compares the complete frozen ordering key',
);
assert.match(
  attentionBoundedBlock,
  /order by severity_rank,category_rank,opened_at,attention_id limit lim\+1/iu,
  'Attention applies the complete ordering key before the page candidate limit',
);
const activitySourceBlock = activityFunction.match(
  /with events as \(([\s\S]*?)\), picked as/i,
)?.[1];
assert.ok(activitySourceBlock, 'Activity function exposes its branch-local source union');
const activitySourceBranches = activitySourceBlock
  .split(/\bunion all\b/iu)
  .map((branch) => branch.trim())
  .filter(Boolean);
assert.ok(activitySourceBranches.length >= 10, 'Activity covers multiple canonical sources');
for (const [index, branch] of activitySourceBranches.entries()) {
  assert.match(
    branch,
    /cursor_time is null/iu,
    `Activity source ${index + 1} applies cursor first`,
  );
  assert.match(
    branch,
    /limit\s+lim\s*\+\s*1/iu,
    `Activity source ${index + 1} bounds candidates before the merge`,
  );
}
const activityPickedBlock = activityFunction.match(
  /,\s*picked as \(([\s\S]*?)\)\s*,\s*numbered as/i,
)?.[1];
assert.ok(activityPickedBlock, 'Activity exposes its bounded global merge');
assert.match(
  activityPickedBlock,
  /order by at desc,id desc limit lim\s*\+\s*1/iu,
  'Activity applies the canonical time and ID order before the global candidate limit',
);
const freshnessFunction = sql(
  "select pg_get_functiondef('public.owner_freshness_summary(uuid)'::regprocedure)",
);
assert.match(
  freshnessFunction,
  /now_at-h\.observed_at<=interval '15 minutes' then 'CURRENT' when now_at-h\.observed_at<=interval '60 minutes' then 'RECENT'/iu,
  'freshness keeps the frozen inclusive 15-minute and 60-minute boundaries',
);
const [owner, worker, revoked, foreignOwner] = await Promise.all([user(), user(), user(), user()]);
const shop = randomUUID();
const otherShop = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: shop, name: 'Owner read API' })).response.status,
  201,
);
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: otherShop, name: 'Other owner read API' })).response
    .status,
  201,
);
const memberships = await admin('/rest/v1/shop_memberships', 'POST', [
  { shop_id: shop, user_id: owner.id, role: 'owner' },
  { shop_id: shop, user_id: worker.id, role: 'worker' },
  { shop_id: shop, user_id: revoked.id, role: 'owner' },
  { shop_id: otherShop, user_id: foreignOwner.id, role: 'owner' },
]);
assert.equal(memberships.response.status, 201, JSON.stringify(memberships.body));
sql(
  `update public.shop_memberships set revoked_at=clock_timestamp() where shop_id='${shop}' and user_id='${revoked.id}'`,
);
for (const [name, base] of rpcNames) {
  const args = { ...base, p_shop_id: shop };
  const allowed = await request(`/rest/v1/rpc/${name}`, {
    token: owner.token,
    method: 'POST',
    body: args,
  });
  assert.equal(
    allowed.response.status,
    200,
    `${name} valid Owner: ${JSON.stringify(allowed.body)}`,
  );
  for (const [label, token] of [
    ['Worker', worker.token],
    ['revoked Owner', revoked.token],
    ['wrong-shop Owner', foreignOwner.token],
    ['anon', anonKey],
  ]) {
    const denied = await request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
    assert.notEqual(denied.response.status, 200, `${name} must deny ${label}`);
  }
}
const noSession = await request('/rest/v1/rpc/owner_session_windows', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop },
});
assert.equal(noSession.response.status, 200);
assert.equal(noSession.body.status, 'NO_CURRENT_BUSINESS_SESSION');
assert.equal(noSession.body.currentSession, null);
assert.equal(noSession.body.windows.TODAY, null);
ownerSessionWindowsSchema.parse(noSession.body);
const noSessionSales = await request('/rest/v1/rpc/owner_sales_summary', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop, p_window: 'TODAY' },
});
assert.equal(noSessionSales.response.status, 200, JSON.stringify(noSessionSales.body));
ownerSalesSummarySchema.parse(noSessionSales.body);
assert.equal(noSessionSales.body.status, 'NO_CURRENT_BUSINESS_SESSION');
assert.equal(noSessionSales.body.quality, 'GOOD');
assert.equal(noSessionSales.body.grossSalesCents, null);
assert.equal(noSessionSales.body.transactionCount, null);
const noSessionWeek = await request('/rest/v1/rpc/owner_sales_summary', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop, p_window: '7_TRADING_SESSIONS' },
});
assert.equal(noSessionWeek.response.status, 200, JSON.stringify(noSessionWeek.body));
ownerSalesSummarySchema.parse(noSessionWeek.body);
assert.equal(noSessionWeek.body.status, 'NO_TRADING_SESSIONS');
assert.equal(noSessionWeek.body.grossSalesCents, null);
const noSessionHome = await request('/rest/v1/rpc/owner_home_summary', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop },
});
assert.equal(noSessionHome.response.status, 200, JSON.stringify(noSessionHome.body));
ownerHomeSummarySchema.parse(noSessionHome.body);
assert.equal(noSessionHome.body.currentSession.status, 'NO_CURRENT_BUSINESS_SESSION');
assert.equal(noSessionHome.body.currentSession.session, null);
assert.equal(noSessionHome.body.sales.grossSalesCents, null);
assert.equal(noSessionHome.body.sales.quality, 'GOOD');
assert.equal(
  noSessionHome.body.quality,
  'UNKNOWN',
  'unknown Cash basis keeps Home quality precedence',
);
const firstSession = randomUUID();
const secondSession = randomUUID();
const lifecycle = async (name, args) => {
  const result = await request(`/rest/v1/rpc/${name}`, {
    token: owner.token,
    method: 'POST',
    body: args,
  });
  assert.equal(result.response.status, 200, `${name}: ${JSON.stringify(result.body)}`);
  return result.body;
};
const workerLifecycle = async (name, args) => {
  const result = await request(`/rest/v1/rpc/${name}`, {
    token: worker.token,
    method: 'POST',
    body: args,
  });
  assert.equal(result.response.status, 200, `${name}: ${JSON.stringify(result.body)}`);
  return result.body;
};
await lifecycle('open_shop_session', { p_session_id: firstSession, p_shop_id: shop });
const openedView = await lifecycle('owner_session_windows', { p_shop_id: shop });
assert.equal(openedView.currentSession.state, 'OPEN');
assert.deepEqual(openedView.windows.TODAY.sessionIds, [firstSession]);
await lifecycle('activate_shop_session', { p_session_id: firstSession });
assert.equal(
  (await lifecycle('owner_session_windows', { p_shop_id: shop })).currentSession.state,
  'ACTIVE',
);
await lifecycle('begin_shop_closing', { p_session_id: firstSession });
assert.equal(
  (await lifecycle('owner_session_windows', { p_shop_id: shop })).currentSession.state,
  'CLOSING',
);
await lifecycle('close_shop_session', { p_session_id: firstSession });
assert.equal(
  (await lifecycle('owner_session_windows', { p_shop_id: shop })).currentSession.state,
  'CLOSED',
);
await lifecycle('open_shop_session', { p_session_id: secondSession, p_shop_id: shop });
const productIds = [];
for (let index = 0; index < 40; index += 1) {
  const productId = randomUUID();
  productIds.push(productId);
  const made = await request('/rest/v1/rpc/create_product', {
    token: owner.token,
    method: 'POST',
    body: {
      p_product_id: productId,
      p_shop_id: shop,
      p_name: `Bounded stock product ${String(index).padStart(2, '0')}`,
      p_kind: 'physical',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: randomUUID(),
      p_price_cents: 100,
    },
  });
  assert.equal(
    made.response.status,
    200,
    `stock fixture product ${index}: ${JSON.stringify(made.body)}`,
  );
}
const tiedThresholdPrefix = randomUUID().split('-').slice(0, 4).join('-');
const tiedThresholdProducts = [1, 2, 3].map(
  (sequence) => `${tiedThresholdPrefix}-${sequence.toString().padStart(12, '0')}`,
);
for (const [index, productId] of tiedThresholdProducts.entries()) {
  const made = await request('/rest/v1/rpc/create_product', {
    token: owner.token,
    method: 'POST',
    body: {
      p_product_id: productId,
      p_shop_id: shop,
      p_name: `Equal timestamp product ${index + 1}`,
      p_kind: 'physical',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: randomUUID(),
      p_price_cents: 100,
    },
  });
  assert.equal(made.response.status, 200, JSON.stringify(made.body));
}
const tiedAt = '2026-10-15T12:00:00Z';
const inactiveProductId = productIds[1];
const deactivatedProduct = await request('/rest/v1/rpc/set_product_active', {
  token: owner.token,
  method: 'POST',
  body: { p_product_id: inactiveProductId, p_is_active: false },
});
assert.equal(deactivatedProduct.response.status, 200, JSON.stringify(deactivatedProduct.body));
const stock = await request('/rest/v1/rpc/owner_stock_summary', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop },
});
assert.equal(stock.response.status, 200);
assert.deepEqual(
  {
    physical: stock.body.counts.physical,
    active: stock.body.counts.active,
    inactive: stock.body.counts.inactive,
    outOfStock: stock.body.counts.outOfStock,
    lowStock: stock.body.counts.lowStock,
    missingThreshold: stock.body.counts.missingThreshold,
    notInitialized: stock.body.counts.notInitialized,
  },
  {
    physical: 43,
    active: 42,
    inactive: 1,
    outOfStock: 0,
    lowStock: 0,
    missingThreshold: 0,
    notInitialized: 42,
  },
);
ownerStockSummarySchema.parse(stock.body);
assert.equal(
  stock.body.quality,
  'UNKNOWN',
  'uninitialized active inventory is unknown stock quality',
);
assert.deepEqual(
  Object.keys(stock.body).sort(),
  [
    'asOf',
    'closingAttemptSeq',
    'countSessionId',
    'countState',
    'counts',
    'inTransitThousandths',
    'possibleUnsynced',
    'quality',
    'receivingExceptionCount',
    'reconciliationRequiredCount',
    'sourceAsOf',
    'status',
    'unresolvedDiscrepancyCount',
  ].sort(),
);
assert.ok(
  !('products' in stock.body) && !('reconciliation' in stock.body) && !('receiving' in stock.body),
);
const uninitializedAttention = await request('/rest/v1/rpc/owner_attention_page', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop, p_limit: 100, p_cursor: null },
});
assert.equal(
  uninitializedAttention.response.status,
  200,
  JSON.stringify(uninitializedAttention.body),
);
assert.ok(
  !uninitializedAttention.body.items.some((item) => item.type === 'I1'),
  'an uninitialised thresholdless product does not create I1 selling-risk Attention',
);
assert.ok(!uninitializedAttention.body.items.some((item) => ['W2', 'W3'].includes(item.type)));
const initializedThresholdlessId = randomUUID();
const initializedThresholdlessProduct = await request('/rest/v1/rpc/create_product', {
  token: owner.token,
  method: 'POST',
  body: {
    p_product_id: initializedThresholdlessId,
    p_shop_id: shop,
    p_name: 'Initialized thresholdless product',
    p_kind: 'physical',
    p_unit_code: 'each',
    p_pricing_mode: 'fixed',
    p_price_id: randomUUID(),
    p_price_cents: 100,
  },
});
assert.equal(
  initializedThresholdlessProduct.response.status,
  200,
  JSON.stringify(initializedThresholdlessProduct.body),
);
const initializeThresholdless = await request('/rest/v1/rpc/inventory_opening_balance', {
  token: owner.token,
  method: 'POST',
  body: {
    p_envelope: {
      envelopeVersion: 1,
      operationId: randomUUID(),
      operationType: 'inventory.opening_balance',
      payloadVersion: 1,
      shopId: shop,
      actorId: owner.id,
      deviceId: randomUUID(),
      localSequence: 1,
      shopSessionId: secondSession,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: {
        openingId: randomUUID(),
        lines: [
          {
            lineId: randomUUID(),
            productId: initializedThresholdlessId,
            quantityThousandths: '1000',
          },
        ],
      },
    },
  },
});
assert.equal(
  initializeThresholdless.response.status,
  200,
  JSON.stringify(initializeThresholdless.body),
);
assert.equal(initializeThresholdless.body.code, 'opening_recorded');
const initializedStockResponse = await request('/rest/v1/rpc/owner_stock_summary', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop },
});
assert.equal(initializedStockResponse.response.status, 200);
const initializedStock = initializedStockResponse.body;
ownerStockSummarySchema.parse(initializedStock);
assert.equal(initializedStock.counts.notInitialized, 42);
assert.equal(initializedStock.counts.missingThreshold, 1);
let currentAttention = await request('/rest/v1/rpc/owner_attention_page', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop, p_limit: 100, p_cursor: null },
});
assert.equal(currentAttention.response.status, 200, JSON.stringify(currentAttention.body));
assert.equal(currentAttention.body.count, currentAttention.body.items.length);
assert.ok(currentAttention.body.items.some((item) => item.type === 'I1'));
assert.ok(
  currentAttention.body.items
    .find((item) => item.type === 'I1')
    .childReasons.some((reason) => reason.canonicalRef.id === initializedThresholdlessId),
);
assert.equal(
  currentAttention.body.items.find((item) => item.type === 'I1').severity,
  'INFORMATIONAL',
);
const unthresholdedOpenedAt = currentAttention.body.items.find(
  (item) => item.type === 'I1',
).openedAt;
const repeatedAttention = await request('/rest/v1/rpc/owner_attention_page', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop, p_limit: 100, p_cursor: null },
});
assert.equal(repeatedAttention.response.status, 200, JSON.stringify(repeatedAttention.body));
assert.equal(
  repeatedAttention.body.items.find((item) => item.type === 'I1').openedAt,
  unthresholdedOpenedAt,
  'synthetic current-state subject retains canonical openedAt across reads',
);
assert.ok(!currentAttention.body.items.some((item) => ['W2', 'W3'].includes(item.type)));
assert.ok(
  productIds.every(
    (productId) =>
      !currentAttention.body.items.some(
        (item) => item.canonicalRef.id === productId && ['W2', 'W3'].includes(item.type),
      ),
  ),
  'active products without initialized stock do not create low or out-of-stock alerts',
);
assert.ok(
  !currentAttention.body.items.some(
    (item) => item.canonicalRef.id === inactiveProductId && ['W2', 'W3'].includes(item.type),
  ),
  'inactive zero stock does not produce selling-risk attention',
);
assert.ok(currentAttention.body.items.every((item) => item.canonicalRef.kind !== 'customer'));
ownerAttentionPageSchema.parse(currentAttention.body);
const freshnessDeviceId = '00000000-0000-4000-8000-000000000000';
await workerLifecycle('register_device_actor', { p_shop_id: shop, p_device_id: freshnessDeviceId });
const unknownFreshness = await lifecycle('owner_freshness_summary', { p_shop_id: shop });
ownerFreshnessSummarySchema.parse(unknownFreshness);
assert.equal(
  unknownFreshness.devices.find((device) => device.deviceId === freshnessDeviceId).freshness,
  'UNKNOWN',
);
const checkInId = randomUUID();
await workerLifecycle('worker_sync_check_in', {
  p_shop_id: shop,
  p_device_id: freshnessDeviceId,
  p_pass_seq: 1,
  p_check_in_id: checkInId,
  p_app_version: 'owner-read-test',
  p_pending_count: 0,
  p_device_label: 'Owner read tablet',
});
await lifecycle('record_opening_cash_float', {
  p_shop_id: shop,
  p_float_id: randomUUID(),
  p_shop_session_id: secondSession,
  p_amount_cents: '0',
});
await lifecycle('activate_shop_session', { p_session_id: secondSession });
const serviceProductId = randomUUID();
const servicePriceId = randomUUID();
const serviceProduct = await request('/rest/v1/rpc/create_product', {
  token: owner.token,
  method: 'POST',
  body: {
    p_product_id: serviceProductId,
    p_shop_id: shop,
    p_name: 'Credit service fixture',
    p_kind: 'digital_service',
    p_unit_code: 'each',
    p_pricing_mode: 'fixed',
    p_price_id: servicePriceId,
    p_price_cents: 100,
  },
});
assert.equal(serviceProduct.response.status, 200, JSON.stringify(serviceProduct.body));
const serviceCustomerId = randomUUID();
const serviceCustomerIdDigits = '800101500908';
let serviceCustomerIdChecksum = 0;
for (let index = 0; index < serviceCustomerIdDigits.length; index += 1) {
  let digit = Number(serviceCustomerIdDigits[index]);
  if ((index + 1) % 2 === 0) {
    digit *= 2;
    if (digit > 9) digit -= 9;
  }
  serviceCustomerIdChecksum += digit;
}
const serviceCustomerIdNumber = `${serviceCustomerIdDigits}${(10 - (serviceCustomerIdChecksum % 10)) % 10}`;
const serviceCustomer = await lifecycle('register_customer', {
  p_shop_id: shop,
  p_customer_id: serviceCustomerId,
  p_name: 'Service',
  p_surname: 'Credit Fixture',
  p_phone: '0821234567',
  p_id_number: serviceCustomerIdNumber,
  p_identity_inspected: true,
});
assert.equal(serviceCustomer.code, 'registered');
const serviceCreditReservation = await request('/rest/v1/rpc/reserve_credit_sale_operation', {
  token: worker.token,
  method: 'POST',
  body: {
    p_shop_id: shop,
    p_reservation_request_id: randomUUID(),
    p_operation_type: 'sale.create',
    p_payload_version: 3,
  },
});
assert.equal(
  serviceCreditReservation.response.status,
  200,
  JSON.stringify(serviceCreditReservation.body),
);
const reservedOperation = Array.isArray(serviceCreditReservation.body)
  ? serviceCreditReservation.body[0]
  : serviceCreditReservation.body;
const actualServiceCreditOperationId = reservedOperation.operationId;
assert.ok(actualServiceCreditOperationId);
const rejectedServiceCredit = await request('/rest/v1/rpc/create_sale', {
  token: worker.token,
  method: 'POST',
  body: {
    p_envelope: {
      envelopeVersion: 1,
      operationId: actualServiceCreditOperationId,
      operationType: 'sale.create',
      payloadVersion: 3,
      shopId: shop,
      actorId: worker.id,
      deviceId: freshnessDeviceId,
      localSequence: 1,
      shopSessionId: secondSession,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: {
        saleId: randomUUID(),
        customerId: serviceCustomerId,
        lines: [
          {
            lineId: randomUUID(),
            productId: serviceProductId,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId: servicePriceId,
            expectedLineTotalCents: '100',
          },
        ],
        payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: '99' }],
      },
    },
  },
});
assert.equal(
  rejectedServiceCredit.response.status,
  200,
  JSON.stringify(rejectedServiceCredit.body),
);
assert.equal(
  rejectedServiceCredit.body.state,
  'rejected',
  JSON.stringify(rejectedServiceCredit.body),
);
const rejectedCash = await lifecycle('owner_cash_summary', { p_shop_id: shop });
ownerCashSummarySchema.parse(rejectedCash);
assert.equal(rejectedCash.expectedCents, '0');
assert.notEqual(
  rejectedCash.quality,
  'NEEDS_ATTENTION',
  'a proven-no-effect rejected service Credit Sale does not make Cash quality NEEDS_ATTENTION',
);
const rejectedSales = await lifecycle('owner_sales_summary', {
  p_shop_id: shop,
  p_window: 'TODAY',
});
ownerSalesSummarySchema.parse(rejectedSales);
assert.equal(
  rejectedSales.quality,
  'GOOD',
  'Sales quality shares the canonical effect-risk classifier for a no-effect rejection',
);
const rejectedAttention = await lifecycle('owner_attention_page', {
  p_shop_id: shop,
  p_limit: 100,
  p_cursor: null,
});
assert.ok(
  !rejectedAttention.items.some(
    (item) => item.attentionId === `operation:${actualServiceCreditOperationId}`,
  ),
  'proven-no-effect rejected service Credit Sale has no actionable Attention parent',
);
const rejectedActivity = await lifecycle('owner_activity_page', {
  p_shop_id: shop,
  p_limit: 100,
  p_cursor: null,
});
ownerActivityPageSchema.parse(rejectedActivity);
assert.ok(
  rejectedActivity.items.some(
    (item) =>
      item.eventType === 'operation.rejected' &&
      item.canonicalRef.id === actualServiceCreditOperationId,
  ),
  'no-effect rejected Sale remains visible in canonical Activity',
);
const rejectedHome = await lifecycle('owner_home_summary', { p_shop_id: shop });
ownerHomeSummarySchema.parse(rejectedHome);
assert.equal(rejectedHome.cash.quality, rejectedCash.quality);
assert.equal(rejectedHome.attention.actionableCount, rejectedAttention.totals.actionable);

async function reserveSaleOperation() {
  const reservation = await request('/rest/v1/rpc/reserve_credit_sale_operation', {
    token: worker.token,
    method: 'POST',
    body: {
      p_shop_id: shop,
      p_reservation_request_id: randomUUID(),
      p_operation_type: 'sale.create',
      p_payload_version: 3,
    },
  });
  assert.equal(reservation.response.status, 200, JSON.stringify(reservation.body));
  return (Array.isArray(reservation.body) ? reservation.body[0] : reservation.body).operationId;
}
const awaitingSaleOperationId = await reserveSaleOperation();
const awaitingSale = await request('/rest/v1/rpc/create_sale', {
  token: worker.token,
  method: 'POST',
  body: {
    p_envelope: {
      envelopeVersion: 1,
      operationId: awaitingSaleOperationId,
      operationType: 'sale.create',
      payloadVersion: 3,
      shopId: shop,
      actorId: worker.id,
      deviceId: freshnessDeviceId,
      localSequence: 3,
      shopSessionId: secondSession,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [randomUUID()],
      payload: {
        saleId: randomUUID(),
        customerId: serviceCustomerId,
        lines: [
          {
            lineId: randomUUID(),
            productId: serviceProductId,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId: servicePriceId,
            expectedLineTotalCents: '100',
          },
        ],
        payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
      },
    },
  },
});
assert.equal(awaitingSale.response.status, 200, JSON.stringify(awaitingSale.body));
assert.equal(awaitingSale.body.state, 'awaiting_dependencies');
const awaitingCash = await lifecycle('owner_cash_summary', { p_shop_id: shop });
ownerCashSummarySchema.parse(awaitingCash);
assert.equal(awaitingCash.quality, 'INCOMPLETE');
assert.equal(awaitingCash.awaitingCashOperations, 1);
const awaitingAttention = await lifecycle('owner_attention_page', {
  p_shop_id: shop,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(awaitingAttention);
const awaitingOperationItem = awaitingAttention.items.find(
  (item) => item.attentionId === `operation:${awaitingSaleOperationId}`,
);
assert.ok(awaitingOperationItem);
assert.ok(
  awaitingOperationItem.childReasons.some(
    (reason) => reason.reasonCode === 'awaiting_dependencies',
  ),
  'awaiting Cash quality is tied to the canonical unresolved dependency reason',
);
const awaitingHome = await lifecycle('owner_home_summary', { p_shop_id: shop });
ownerHomeSummarySchema.parse(awaitingHome);
assert.equal(awaitingHome.cash.quality, awaitingCash.quality);
const precedenceShop = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: precedenceShop, name: 'Home quality precedence' }))
    .response.status,
  201,
);
const precedenceMemberships = await admin('/rest/v1/shop_memberships', 'POST', [
  { shop_id: precedenceShop, user_id: owner.id, role: 'owner' },
  { shop_id: precedenceShop, user_id: worker.id, role: 'worker' },
]);
assert.equal(precedenceMemberships.response.status, 201);
const precedenceRpc = async (token, name, args) => {
  const response = await request(`/rest/v1/rpc/${name}`, {
    token,
    method: 'POST',
    body: args,
  });
  assert.equal(response.response.status, 200, `${name}: ${JSON.stringify(response.body)}`);
  return response.body;
};
const precedenceSession = randomUUID();
await precedenceRpc(owner.token, 'open_shop_session', {
  p_session_id: precedenceSession,
  p_shop_id: precedenceShop,
});
await precedenceRpc(owner.token, 'record_opening_cash_float', {
  p_shop_id: precedenceShop,
  p_float_id: randomUUID(),
  p_shop_session_id: precedenceSession,
  p_amount_cents: '0',
});
await precedenceRpc(owner.token, 'activate_shop_session', { p_session_id: precedenceSession });
const precedenceDevice = randomUUID();
await precedenceRpc(worker.token, 'register_device_actor', {
  p_shop_id: precedenceShop,
  p_device_id: precedenceDevice,
});
await precedenceRpc(worker.token, 'worker_sync_check_in', {
  p_shop_id: precedenceShop,
  p_device_id: precedenceDevice,
  p_pass_seq: 1,
  p_check_in_id: randomUUID(),
  p_app_version: 'owner-read-test',
  p_pending_count: 1,
  p_device_label: 'Quality precedence device',
});
const precedenceProduct = randomUUID();
const precedencePrice = randomUUID();
await precedenceRpc(owner.token, 'create_product', {
  p_product_id: precedenceProduct,
  p_shop_id: precedenceShop,
  p_name: 'Quality precedence service',
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: precedencePrice,
  p_price_cents: 100,
});
const precedenceCustomer = randomUUID();
const precedenceCustomerResult = await precedenceRpc(owner.token, 'register_customer', {
  p_shop_id: precedenceShop,
  p_customer_id: precedenceCustomer,
  p_name: 'Quality',
  p_surname: 'Precedence',
  p_phone: '0821234567',
  p_id_number: serviceCustomerIdNumber,
  p_identity_inspected: true,
});
assert.equal(precedenceCustomerResult.code, 'registered');
const precedenceReservation = await precedenceRpc(worker.token, 'reserve_credit_sale_operation', {
  p_shop_id: precedenceShop,
  p_reservation_request_id: randomUUID(),
  p_operation_type: 'sale.create',
  p_payload_version: 3,
});
const precedenceOperationId = Array.isArray(precedenceReservation)
  ? precedenceReservation[0].operationId
  : precedenceReservation.operationId;
const precedenceRejectedSale = await precedenceRpc(worker.token, 'create_sale', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: precedenceOperationId,
    operationType: 'sale.create',
    payloadVersion: 3,
    shopId: precedenceShop,
    actorId: worker.id,
    deviceId: precedenceDevice,
    localSequence: 1,
    shopSessionId: precedenceSession,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      saleId: randomUUID(),
      customerId: precedenceCustomer,
      lines: [
        {
          lineId: randomUUID(),
          productId: precedenceProduct,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId: precedencePrice,
          expectedLineTotalCents: '100',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'card', amountCents: '99' }],
    },
  },
});
assert.equal(precedenceRejectedSale.state, 'rejected');
const precedenceStock = await precedenceRpc(owner.token, 'owner_stock_summary', {
  p_shop_id: precedenceShop,
});
ownerStockSummarySchema.parse(precedenceStock);
assert.equal(precedenceStock.quality, 'INCOMPLETE');
const precedenceSales = await precedenceRpc(owner.token, 'owner_sales_summary', {
  p_shop_id: precedenceShop,
  p_window: 'TODAY',
});
ownerSalesSummarySchema.parse(precedenceSales);
assert.equal(precedenceSales.quality, 'NEEDS_ATTENTION');
const precedenceHome = await precedenceRpc(owner.token, 'owner_home_summary', {
  p_shop_id: precedenceShop,
});
ownerHomeSummarySchema.parse(precedenceHome);
assert.equal(precedenceHome.stock.quality, 'INCOMPLETE');
assert.equal(precedenceHome.sales.quality, 'NEEDS_ATTENTION');
assert.equal(
  precedenceHome.quality,
  'NEEDS_ATTENTION',
  'Home NEEDS_ATTENTION precedence beats simultaneous INCOMPLETE Stock quality from real module conditions',
);
assert.ok(
  homeQualityCase.indexOf("then 'UNKNOWN'") < homeQualityCase.indexOf("then 'NEEDS_ATTENTION'") &&
    homeQualityCase.indexOf("then 'NEEDS_ATTENTION'") <
      homeQualityCase.indexOf("then 'INCOMPLETE'"),
  'Home quality precedence remains UNKNOWN, NEEDS_ATTENTION, INCOMPLETE, GOOD',
);
const currentFreshness = await lifecycle('owner_freshness_summary', { p_shop_id: shop });
assert.equal(
  currentFreshness.devices.find((device) => device.deviceId === freshnessDeviceId).freshness,
  'CURRENT',
);
sql(
  `update public.worker_sync_checkin_heads set pending_count=1 where shop_id='${shop}' and device_id='${freshnessDeviceId}'`,
);
const pendingFreshness = await lifecycle('owner_freshness_summary', { p_shop_id: shop });
assert.equal(
  pendingFreshness.devices.find((device) => device.deviceId === freshnessDeviceId).freshness,
  'CURRENT',
  'pending_count does not alter source freshness classification',
);
const pendingHome = await lifecycle('owner_home_summary', { p_shop_id: shop });
assert.equal(pendingHome.cash.possibleUnsynced, true);
assert.equal(pendingHome.stock.possibleUnsynced, true);
assert.equal(
  pendingHome.cash.quality,
  'INCOMPLETE',
  'reported pending work makes active-session Cash completeness uncertain',
);
// A rejected Sale with possible external-payment effect remains actionable,
// while the still-uninitialised physical catalogue keeps Home quality UNKNOWN.
const possibleExternalOperationId = await reserveSaleOperation();
const possibleExternalRejected = await request('/rest/v1/rpc/create_sale', {
  token: worker.token,
  method: 'POST',
  body: {
    p_envelope: {
      envelopeVersion: 1,
      operationId: possibleExternalOperationId,
      operationType: 'sale.create',
      payloadVersion: 3,
      shopId: shop,
      actorId: worker.id,
      deviceId: freshnessDeviceId,
      localSequence: 4,
      shopSessionId: secondSession,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: {
        saleId: randomUUID(),
        customerId: serviceCustomerId,
        lines: [
          {
            lineId: randomUUID(),
            productId: serviceProductId,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId: servicePriceId,
            expectedLineTotalCents: '100',
          },
        ],
        payments: [{ paymentId: randomUUID(), method: 'card', amountCents: '99' }],
      },
    },
  },
});
assert.equal(
  possibleExternalRejected.response.status,
  200,
  JSON.stringify(possibleExternalRejected.body),
);
assert.equal(possibleExternalRejected.body.state, 'rejected');
const unknownBeatsAttention = await lifecycle('owner_home_summary', { p_shop_id: shop });
ownerHomeSummarySchema.parse(unknownBeatsAttention);
assert.equal(unknownBeatsAttention.stock.quality, 'UNKNOWN');
assert.ok(unknownBeatsAttention.attention.actionableCount > 0);
assert.equal(unknownBeatsAttention.quality, 'UNKNOWN');
const possibleExternalAttention = await lifecycle('owner_attention_page', {
  p_shop_id: shop,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(possibleExternalAttention);
assert.ok(
  possibleExternalAttention.items.some(
    (item) => item.attentionId === `operation:${possibleExternalOperationId}`,
  ),
  'Home UNKNOWN precedence is tested while a possible-effect rejected Sale is actionable',
);
sql(
  `update public.worker_sync_checkin_heads set pending_count=0,observed_at=clock_timestamp()-interval '61 minutes' where shop_id='${shop}' and device_id='${freshnessDeviceId}'`,
);
const staleHome = await lifecycle('owner_home_summary', { p_shop_id: shop });
assert.equal(staleHome.cash.possibleUnsynced, true);
assert.equal(staleHome.stock.possibleUnsynced, true);
const staleFreshness = await lifecycle('owner_freshness_summary', { p_shop_id: shop });
ownerFreshnessSummarySchema.parse(staleFreshness);
assert.equal(
  staleFreshness.devices.find((device) => device.deviceId === freshnessDeviceId).freshness,
  'STALE',
);
const staleAttention = await lifecycle('owner_attention_page', {
  p_shop_id: shop,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(staleAttention);
const staleDeviceItem = staleAttention.items.find(
  (item) => item.attentionId === `device_freshness:${freshnessDeviceId}`,
);
assert.equal(staleDeviceItem?.params.reasonCode, 'worker_checkin_stale');
const syntheticDeviceIds = [];
for (let index = 0; index < 101; index += 1) {
  const deviceId = randomUUID();
  syntheticDeviceIds.push(deviceId);
  await workerLifecycle('register_device_actor', { p_shop_id: shop, p_device_id: deviceId });
}
sql(
  `begin; set session_replication_role=replica; update public.devices set first_seen_at='2026-10-15T10:00:00Z' where shop_id='${shop}' and id in (${syntheticDeviceIds.map((id) => `'${id}'`).join(',')}); set session_replication_role=origin; commit;`,
);
const syntheticFirstPage = await lifecycle('owner_attention_page', {
  p_shop_id: shop,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(syntheticFirstPage);
assert.ok(
  syntheticFirstPage.count > 100,
  'synthetic current device subjects exceed one attention page',
);
assert.equal(syntheticFirstPage.items.length, 100);
const syntheticAttentionIds = syntheticFirstPage.items.map((item) => item.attentionId);
const syntheticAttentionItems = [...syntheticFirstPage.items];
let syntheticAttentionCursor = syntheticFirstPage.nextCursor;
while (syntheticAttentionCursor) {
  const nextPage = await lifecycle('owner_attention_page', {
    p_shop_id: shop,
    p_limit: 100,
    p_cursor: syntheticAttentionCursor,
  });
  ownerAttentionPageSchema.parse(nextPage);
  syntheticAttentionIds.push(...nextPage.items.map((item) => item.attentionId));
  syntheticAttentionItems.push(...nextPage.items);
  syntheticAttentionCursor = nextPage.nextCursor;
}
assert.equal(new Set(syntheticAttentionIds).size, syntheticAttentionIds.length);
assert.equal(syntheticAttentionIds.length, syntheticFirstPage.count);
const syntheticDeviceIdSet = new Set(syntheticDeviceIds);
const syntheticDeviceItems = syntheticAttentionItems.filter((item) =>
  syntheticDeviceIdSet.has(item.canonicalRef.id),
);
assert.ok(syntheticDeviceItems.every((item) => item.openedAt === syntheticDeviceItems[0].openedAt));
assert.deepEqual(
  syntheticDeviceItems.map((item) => item.attentionId),
  sql(`select string_agg('device_freshness:'||id::text,'|' order by ('device_freshness:'||id::text))
    from public.devices where shop_id='${shop}' and id in (${syntheticDeviceIds.map((id) => `'${id}'`).join(',')})`).split(
    '|',
  ),
  'equal severity, category and openedAt keys resolve by canonical attention ID',
);
assert.ok(
  syntheticDeviceIds.every((deviceId) =>
    syntheticAttentionIds.includes(`device_freshness:${deviceId}`),
  ),
  'more than 100 synthetic current-state subjects paginate without omissions',
);
// Keep enough parallel check-ins to exercise independent-device writes while
// avoiding a 100-request burst that saturates the disposable PostgreSQL WAL
// path and makes unrelated requests hit the reviewed 8s statement timeout.
for (let offset = 0; offset < syntheticDeviceIds.length; offset += 8) {
  await Promise.all(
    syntheticDeviceIds.slice(offset, offset + 8).map((deviceId) =>
      workerLifecycle('worker_sync_check_in', {
        p_shop_id: shop,
        p_device_id: deviceId,
        p_pass_seq: 1,
        p_check_in_id: randomUUID(),
        p_app_version: 'owner-read-test',
        p_pending_count: 0,
        p_device_label: 'Synthetic checked-in device',
      }),
    ),
  );
}
const windows = await lifecycle('owner_session_windows', { p_shop_id: shop });
assert.equal(windows.currentSession.state, 'ACTIVE');
ownerSessionWindowsSchema.parse(windows);
assert.deepEqual(windows.windows.TODAY.sessionIds, [secondSession]);
assert.equal(windows.windows['7_TRADING_SESSIONS'].count, 2);
assert.equal(windows.windows['30_TRADING_SESSIONS'].count, 2);
assert.ok(windows.windows['7_TRADING_SESSIONS'].sessionIds.includes(secondSession));
assert.ok(windows.windows['30_TRADING_SESSIONS'].sessionIds.includes(secondSession));
assert.equal(
  windows.currentSession.businessDate,
  openedView.currentSession.businessDate,
  'different trading sessions may share the Johannesburg business date',
);
const johannesburgDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Johannesburg',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
assert.equal(
  windows.currentSession.businessDate,
  johannesburgDate,
  'server Today follows the Johannesburg business date, independent of browser timezone',
);
const legacyPrefix = randomUUID().split('-').slice(0, 4).join('-');
const legacySessions = [1, 2, 3].map(
  (sequence) => `${legacyPrefix}-${sequence.toString().padStart(12, '0')}`,
);
sql(`begin;
  alter table public.shop_sessions disable trigger user;
  insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date,closed_at,closed_by,session_ordinal,session_order_basis) values
    ('${legacySessions[2]}','${shop}','closed','2020-01-02T08:00:00Z','${owner.id}','${johannesburgDate}','2020-01-02T16:00:00Z','${owner.id}',null,'unknown'),
    ('${legacySessions[1]}','${shop}','closed','2020-01-01T08:00:00Z','${owner.id}','${johannesburgDate}','2020-01-01T16:00:00Z','${owner.id}',null,'unknown'),
    ('${legacySessions[0]}','${shop}','closed','2020-01-02T08:00:00Z','${owner.id}','${johannesburgDate}','2020-01-02T16:00:00Z','${owner.id}',null,'unknown');
  alter table public.shop_sessions enable trigger user;
  commit;`);
const mixedOrder = await lifecycle('owner_session_windows', { p_shop_id: shop });
ownerSessionWindowsSchema.parse(mixedOrder);
assert.deepEqual(mixedOrder.windows['7_TRADING_SESSIONS'].sessionIds, [
  legacySessions[1],
  legacySessions[0],
  legacySessions[2],
  firstSession,
  secondSession,
]);
assert.equal(mixedOrder.windows['7_TRADING_SESSIONS'].orderUncertain, true);
assert.deepEqual(mixedOrder.windows.TODAY.sessionIds, [secondSession]);
const cashHeadline = await lifecycle('owner_cash_summary', { p_shop_id: shop });
ownerCashSummarySchema.parse(cashHeadline);
assert.equal(cashHeadline.status, 'AVAILABLE');
assert.equal(cashHeadline.sessionId, secondSession);
assert.equal(cashHeadline.countState, 'NOT_SUBMITTED');
assert.equal(cashHeadline.latestCount, null);
if (cashHeadline.expectedCents === null) assert.equal(cashHeadline.basisState, 'EXPECTED_UNKNOWN');
assert.ok(cashHeadline.asOf && cashHeadline.movementTotals);
const home = await lifecycle('owner_home_summary', { p_shop_id: shop });
ownerHomeSummarySchema.parse(home);
assert.equal(home.currentSession.session.sessionId, secondSession);
assert.equal(home.currentSession.session.state, 'ACTIVE');
assert.equal(home.sales.status, 'AVAILABLE');
assert.equal(home.cash.countState, 'NOT_SUBMITTED');
assert.equal(home.stock.quality, 'UNKNOWN');
assert.equal(home.stock.quality, initializedStock.quality);
assert.deepEqual(home.stock.counts, initializedStock.counts);
assert.ok(!('count' in home.attention), 'Home uses explicit actionableCount semantics');
assert.ok(home.stock.counts.notInitialized > 0);
const homeAttentionNow = await lifecycle('owner_attention_page', {
  p_shop_id: shop,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(homeAttentionNow);
assert.equal(home.attention.actionableCount, homeAttentionNow.totals.actionable);
assert.ok(!('salesRows' in home) && !('stockRows' in home) && !('creditRows' in home));
assert.equal(
  home.credit.customerRows,
  undefined,
  'Home credit headline exposes no customer identity',
);
const credit = await lifecycle('owner_credit_summary', { p_shop_id: shop });
ownerCreditSummarySchema.parse(credit);
assert.ok(credit.customers.length <= 50);
const freshness = await lifecycle('owner_freshness_summary', { p_shop_id: shop });
ownerFreshnessSummarySchema.parse(freshness);
const sales = await lifecycle('owner_sales_summary', { p_shop_id: shop, p_window: 'TODAY' });
ownerSalesSummarySchema.parse(sales);
assert.equal(home.sales.grossSalesCents, sales.grossSalesCents);
assert.equal(home.sales.transactionCount, sales.transactionCount);
assert.deepEqual(home.stock.counts, initializedStock.counts);
assert.equal(home.cash.expectedCents, cashHeadline.expectedCents ?? null);
assert.equal(home.attention.actionableCount, homeAttentionNow.totals.actionable);
assert.deepEqual(
  home.freshness.devices.map((device) => device.freshness).sort(),
  freshness.devices.map((device) => device.freshness).sort(),
);

// Activity pagination needs a corpus larger than six pages. Seed that read
// fixture immediately before pagination, in one guarded local transaction.
// This keeps the 653-row threshold history out of earlier Owner Attention
// queries, which deliberately run under the finite authenticated timeout.
sql(`begin;
  select set_config('avyl.threshold_write','${shop}:${productIds[0]}',true);
  insert into public.product_stock_threshold_history
    (shop_id,product_id,version,low_stock_threshold,effective_at,changed_by)
  select '${shop}'::uuid,'${productIds[0]}'::uuid,version,version::numeric,
    '2026-10-16T12:00:00Z'::timestamptz + make_interval(secs => version),
    '${owner.id}'::uuid
  from generate_series(1,650) version;
  commit;`);
sql(`begin;
  ${tiedThresholdProducts
    .map(
      (productId) => `select set_config('avyl.threshold_write','${shop}:${productId}',true);
        insert into public.product_stock_threshold_history(shop_id,product_id,version,low_stock_threshold,effective_at,changed_by)
        values('${shop}','${productId}',1,1,'${tiedAt}','${owner.id}');`,
    )
    .join('\n')}
  commit;`);
const cappedPage = await request('/rest/v1/rpc/owner_activity_page', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop, p_limit: 1000, p_cursor: null },
});
assert.equal(cappedPage.response.status, 200, JSON.stringify(cappedPage.body));
assert.equal(cappedPage.body.limit, 100);
assert.equal(cappedPage.body.items.length, 100);
const firstPage = await request('/rest/v1/rpc/owner_activity_page', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop, p_limit: 100, p_cursor: null },
});
assert.equal(firstPage.response.status, 200, JSON.stringify(firstPage.body));
ownerActivityPageSchema.parse(firstPage.body);
assert.equal(firstPage.body.items.length, 100);
assert.equal(firstPage.body.hasMore, true);
assert.ok(firstPage.body.nextCursor);
const secondPage = await request('/rest/v1/rpc/owner_activity_page', {
  token: owner.token,
  method: 'POST',
  body: { p_shop_id: shop, p_limit: 100, p_cursor: firstPage.body.nextCursor },
});
assert.equal(secondPage.response.status, 200, JSON.stringify(secondPage.body));
assert.equal(secondPage.body.items.length, 100);
assert.equal(secondPage.body.hasMore, true);
const pages = [firstPage.body.items, secondPage.body.items];
let cursor = secondPage.body.nextCursor;
while (cursor) {
  const page = await request('/rest/v1/rpc/owner_activity_page', {
    token: owner.token,
    method: 'POST',
    body: { p_shop_id: shop, p_limit: 100, p_cursor: cursor },
  });
  assert.equal(page.response.status, 200, JSON.stringify(page.body));
  assert.ok(page.body.items.length <= 100);
  pages.push(page.body.items);
  cursor = page.body.nextCursor;
}
const allActivityItems = pages.flat();
const signatures = allActivityItems.map(
  (item) => `${item.serverTime}|${item.eventType}|${item.canonicalRef.id}`,
);
assert.equal(
  new Set(signatures).size,
  allActivityItems.length,
  'Activity pages do not duplicate canonical event signatures',
);
assert.equal(
  allActivityItems.filter((item) => item.eventType === 'stock.threshold_changed').length,
  653,
);
const tiedEvents = allActivityItems.filter(
  (item) =>
    item.eventType === 'stock.threshold_changed' &&
    new Date(item.serverTime).toISOString() === tiedAt.replace('Z', '.000Z'),
);
assert.deepEqual(
  tiedEvents.map((item) => item.canonicalRef.id),
  [...tiedThresholdProducts].sort().reverse(),
  'same-timestamp Activity uses descending canonical event ID tie-breaks',
);
assert.equal(
  allActivityItems.length,
  661,
  'all 653 threshold events, session events, and both canonical rejected-Sale events are reachable through bounded pages',
);
const activityEventCounts = Object.groupBy(allActivityItems, (item) => item.eventType);
console.log(
  `Activity event type counts: ${JSON.stringify(
    Object.fromEntries(
      Object.entries(activityEventCounts).map(([type, events]) => [type, events.length]),
    ),
  )}`,
);
const activityPlanCursor = JSON.parse(JSON.stringify(firstPage.body.nextCursor));
const activityPlanTimestamp = activityPlanCursor.serverTime.replace(/'/g, "''");
const activityPlanId = activityPlanCursor.eventId.replace(/'/g, "''");
sql('analyze public.product_stock_threshold_history');
const activityFirstPlan = sql(`explain (analyze, buffers, format text)
  select t.effective_at, 'threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0') as event_id
  from public.product_stock_threshold_history t
  where t.shop_id='${shop}'
  order by t.effective_at desc,('threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0')) desc
  limit 101`);
assert.match(activityFirstPlan, /Index Scan using thresholds_owner_activity_idx/);
assert.doesNotMatch(activityFirstPlan, /Sort\s+\(cost=/);
const activityPlan = sql(`explain (analyze, buffers, format text)
  select t.effective_at, 'threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0') as event_id
  from public.product_stock_threshold_history t
  where t.shop_id='${shop}'
    and (t.effective_at,'threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0'))
      < ('${activityPlanTimestamp}'::timestamptz,'${activityPlanId}')
  order by t.effective_at desc,('threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0')) desc
  limit 101`);
assert.match(activityPlan, /thresholds_owner_activity_idx/);
assert.match(activityPlan, /Limit/);
assert.match(activityPlan, /Index Scan using thresholds_owner_activity_idx/);
assert.doesNotMatch(activityPlan, /Sort\s+\(cost=/);
const tiedEventId = `threshold:${tiedThresholdProducts[1]}:0000000001`.replace(/'/g, "''");
const tiedActivityPlan = sql(`explain (analyze, buffers, format text)
  select t.effective_at, 'threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0') as event_id
  from public.product_stock_threshold_history t
  where t.shop_id='${shop}'
    and (t.effective_at,'threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0'))
      < ('${tiedAt}'::timestamptz,'${tiedEventId}')
  order by t.effective_at desc,('threshold:'||t.product_id::text||':'||lpad(t.version::text,10,'0')) desc
  limit 101`);
assert.match(tiedActivityPlan, /Index Scan using thresholds_owner_activity_idx/);
assert.doesNotMatch(tiedActivityPlan, /Sort\s+\(cost=/);
console.log(
  `Activity first-page EXPLAIN on 653 threshold events:\n${activityFirstPlan}\nDeep-cursor EXPLAIN:\n${activityPlan}\nEqual-timestamp cursor EXPLAIN:\n${tiedActivityPlan}`,
);
sql(
  `update public.shop_memberships set revoked_at=clock_timestamp() where shop_id='${shop}' and user_id='${worker.id}'`,
);
const notEnrolledFreshness = await lifecycle('owner_freshness_summary', { p_shop_id: shop });
ownerFreshnessSummarySchema.parse(notEnrolledFreshness);
const noLongerEnrolledDevice = notEnrolledFreshness.devices.find(
  (device) => device.deviceId === freshnessDeviceId,
);
assert.ok(noLongerEnrolledDevice, 'recently observed device remains in bounded freshness headline');
assert.equal(noLongerEnrolledDevice.enrolled, false);
assert.equal(noLongerEnrolledDevice.freshness, 'UNKNOWN');
const finalAttentionIds = [];
const finalAttentionItems = [];
let finalAttentionCursor = null;
do {
  const page = await lifecycle('owner_attention_page', {
    p_shop_id: shop,
    p_limit: 100,
    p_cursor: finalAttentionCursor,
  });
  ownerAttentionPageSchema.parse(page);
  finalAttentionIds.push(...page.items.map((item) => item.attentionId));
  finalAttentionItems.push(...page.items);
  finalAttentionCursor = page.nextCursor;
} while (finalAttentionCursor);
assert.ok(finalAttentionIds.includes(`device_freshness:${freshnessDeviceId}`));
const notEnrolledItem = finalAttentionItems.find(
  (item) => item.attentionId === `device_freshness:${freshnessDeviceId}`,
);
assert.ok(notEnrolledItem, 'device enrollment exception appears as an Attention subject');
assert.equal(notEnrolledItem.params.reasonCode, 'device_not_enrolled');
assert.notEqual(
  notEnrolledItem.params.reasonCode,
  staleDeviceItem.params.reasonCode,
  'revoked enrollment and stale observation remain distinct canonical reasons',
);
console.log(
  'Owner dashboard API authority: 9 RPCs passed Owner/Worker/revoked/wrong-shop/anon matrix.',
);
