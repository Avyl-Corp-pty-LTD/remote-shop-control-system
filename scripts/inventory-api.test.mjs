import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';
import {
  ownerAttentionPageSchema,
  ownerHomeSummarySchema,
  ownerStockSummarySchema,
  ownerSessionWindowsSchema,
} from '../packages/sync-contracts/src/owner-dashboard.ts';
import { isResumeRpc, withCurrentClosingAttempt } from './resume-shop-trading.mjs';
import { seedHistoricalPurchase, seedHistoricalSupplier } from './historical-purchase-fixtures.mjs';

const env = localSupabaseEnvironment();
const url = requireLocalUrl(env.API_URL);
const databaseUrl = new URL(env.DB_URL);
assert.equal(databaseUrl.protocol, 'postgresql:');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(databaseUrl.hostname));
assert.equal(databaseUrl.port, '54442');
assert.equal(databaseUrl.pathname, '/postgres');
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey);
const sql = (statement) =>
  execFileSync(
    'psql',
    [env.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    { encoding: 'utf8' },
  ).trim();
// Owner stock reads run a per-line projection whose cost depends on planner row estimates. Bulk
// fixture writes leave those estimates behind until autovacuum analyzes, so each Owner stock read
// refreshes the statistics the projection reads. The production read path is unchanged.
const analyzeStockPlannerInputs = () => {
  for (const table of [
    'products',
    'shop_sessions',
    'operations',
    'stock_counts',
    'stock_count_lines',
    'stock_count_line_unresolved_ops',
  ])
    sql(`analyze public.${table}`);
};
for (const name of await readdir('supabase/migrations')) {
  if (!name.endsWith('.sql')) continue;
  const sql = await readFile(`supabase/migrations/${name}`, 'utf8');
  assert.doesNotMatch(
    sql,
    /inventory_local_fault|submit_inventory_with_local_fault|hold_inventory_products_local/i,
    'local inventory fault fixture is absent from production migrations',
  );
}

async function request(path, { token = anonKey, method = 'GET', body, service = false } = {}) {
  const key = service ? serviceKey : anonKey;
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
  return { response, body: await response.json().catch(() => null) };
}
const admin = (path, method = 'GET', body) =>
  request(path, { method, body, service: true, token: serviceKey });
const rpc = async (token, name, args) => {
  if (isResumeRpc(name)) args = withCurrentClosingAttempt(args, sql);
  return request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
};
async function login(email, password) {
  const result = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body.access_token;
}
async function newUser(prefix) {
  const email = `${prefix}-${randomUUID()}@example.test`;
  const password = `Inventory-${randomUUID()}-Aa9!`;
  const result = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return { id: result.body.id, email, token: await login(email, password) };
}
async function call(token, name, args) {
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 200, JSON.stringify({ name, args, body: result.body }));
  return Array.isArray(result.body) ? result.body[0] : result.body;
}
async function rows(table, query, token = serviceKey, service = true) {
  const result = await request(`/rest/v1/${table}?${query}`, { token, service });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body;
}

const owner = await newUser('inventory-owner');
const worker = await newUser('inventory-worker');
const nonce = randomUUID();
const shopId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: shopId, name: `Synthetic inventory ${nonce}` }))
    .response.status,
  201,
);
for (const [user, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
]) {
  const membership = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: user.id,
    role,
  });
  assert.equal(membership.response.status, 201);
  // Ordinary receipt requires the current membership identity as provenance (Sprint 11.4 I14).
  user.membershipId = membership.body[0].id;
}
const sessionId = randomUUID();
await call(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await call(owner.token, 'activate_shop_session', { p_session_id: sessionId });
// Deliberately backdate only this synthetic local session so the delayed-sync
// purchase-date assertion distinguishes session business date from server time.
execFileSync(
  'psql',
  [
    env.DB_URL,
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `begin; alter table public.shop_sessions disable trigger shop_sessions_guard; update public.shop_sessions set business_date = date '2000-01-01' where id = '${sessionId}' and shop_id = '${shopId}'; set constraints all immediate; alter table public.shop_sessions enable trigger shop_sessions_guard; commit;`,
  ],
  { stdio: 'pipe' },
);
const supplierId = randomUUID();
const retiredSupplier = await rpc(owner.token, 'create_supplier', {
  p_supplier_id: supplierId,
  p_shop_id: shopId,
  p_name: 'Synthetic Supplier',
});
assert.equal(retiredSupplier.response.status, 500, JSON.stringify(retiredSupplier.body));
assert.equal(retiredSupplier.body.message, 'procurement_retired');
for (const [rpcName, args] of [
  ['rename_supplier', { p_supplier_id: supplierId, p_name: 'Synthetic Supplier Renamed' }],
  ['set_supplier_active', { p_supplier_id: supplierId, p_is_active: false }],
]) {
  const result = await rpc(owner.token, rpcName, args);
  assert.equal(result.response.status, 500, JSON.stringify(result.body));
  assert.equal(result.body.message, 'procurement_retired');
}
seedHistoricalSupplier(sql, {
  shopId,
  supplierId,
  name: 'Synthetic Supplier',
  actorId: owner.id,
});
async function product(name, unit = 'each', mode = 'fixed') {
  const id = randomUUID();
  const priceId = mode === 'fixed' ? randomUUID() : null;
  await call(owner.token, 'create_product', {
    p_product_id: id,
    p_shop_id: shopId,
    p_name: `${name} ${nonce.slice(0, 8)}`,
    p_kind: 'physical',
    p_unit_code: unit,
    p_pricing_mode: mode,
    p_price_id: priceId,
    p_price_cents: mode === 'fixed' ? 125 : null,
  });
  return { id, priceId };
}
const saleProduct = await product('Sale stock');
const digitalProductId = randomUUID();
await call(owner.token, 'create_product', {
  p_product_id: digitalProductId,
  p_shop_id: shopId,
  p_name: `Digital service ${nonce.slice(0, 8)}`,
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'entered_at_sale',
  p_price_id: null,
  p_price_cents: null,
});
const digitalPolicy = await call(owner.token, 'set_digital_sale_policy', {
  p_shop_id: shopId,
  p_enabled: true,
  p_ceiling_cents: '9223372036854775807',
  p_expected_version: 0,
});
assert.equal(digitalPolicy.code, 'policy_recorded');
const inventoryOnly = await product('Inventory only', 'each', 'not_for_sale');
const tray = await product('Conversion input', 'litre');
const output = await product('Conversion output', 'litre');
const writeOffProduct = await product('Write-off stock');
const openingProduct = await product('Opening stock');
const secondOpeningProduct = await product('Second opening stock');

let seq = 0;
const submittedCountOperations = new Map();
const deviceId = randomUUID();
// Shared physical fixtures are initialized before any movement (Sprint 11.4 initialization).
// Sale, conversion output and write-off products open at exact zero, so later oversell or write-off is negative expected stock.
for (const [target, quantityThousandths] of [
  [saleProduct, '0'],
  [tray, '50000'],
  [output, '0'],
  [writeOffProduct, '0'],
  [inventoryOnly, '0'],
]) {
  assert.equal(
    (
      await call(owner.token, 'inventory_opening_balance', {
        p_envelope: envelope(
          'inventory.opening_balance',
          {
            openingId: randomUUID(),
            lines: [{ lineId: randomUUID(), productId: target.id, quantityThousandths }],
          },
          { actor: owner },
        ),
      })
    ).code,
    'opening_recorded',
  );
}
await call(owner.token, 'set_product_low_stock_threshold', {
  p_shop_id: shopId,
  p_product_id: tray.id,
  p_threshold: '49.5',
});
function envelope(operationType, payload, options = {}) {
  const { operationId = randomUUID(), actor, dependencies = [], session = sessionId } = options;
  const operationActor =
    actor ??
    (operationType === 'inventory.convert' || operationType === 'inventory.write_off'
      ? owner
      : worker);
  seq += 1;
  const saleTotal = (payload?.lines ?? []).reduce(
    (sum, line) => sum + BigInt(line.expectedLineTotalCents ?? line.unitPriceCents ?? '0'),
    0n,
  );
  const maxSalePayment = 9223372036854775807n;
  const autoPayments =
    saleTotal <= maxSalePayment
      ? [{ paymentId: randomUUID(), method: 'cash', amountCents: String(saleTotal) }]
      : [
          { paymentId: randomUUID(), method: 'cash', amountCents: String(maxSalePayment) },
          {
            paymentId: randomUUID(),
            method: 'card',
            amountCents: String(saleTotal - maxSalePayment),
            terminalApproved: true,
          },
        ];
  // Emergency purchase v2 (Sprint 11.4): controlled reason, payment source and exact paid amount are required.
  const emergencyDefaults =
    operationType === 'purchase.record_emergency'
      ? { reason: 'urgent_restock', paymentSource: 'non_till', paymentAmountCents: '100' }
      : {};
  const salePayload =
    operationType === 'sale.create' && payload?.payments === undefined
      ? { ...payload, payments: autoPayments }
      : operationType === 'purchase.record_emergency'
        ? { ...emergencyDefaults, ...payload }
        : payload;
  return {
    envelopeVersion: 1,
    operationId,
    operationType,
    payloadVersion:
      operationType === 'sale.create' || operationType === 'purchase.record_emergency' ? 2 : 1,
    shopId,
    actorId: operationActor.id,
    deviceId,
    localSequence: seq,
    shopSessionId: session,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: dependencies,
    payload: salePayload,
    ...(operationType === 'purchase.receive' ||
    operationType === 'purchase.record_emergency' ||
    operationType === 'stock.count_submit' ||
    operationType === 'stock.reconciliation_decide'
      ? { actorMembershipId: operationActor.membershipId }
      : {}),
  };
}
// A product whose first canonical event is an explicit owner opening (zero by default).
async function initializedProduct(name, unit = 'each', mode = 'fixed', quantityThousandths = '0') {
  const created = await product(name, unit, mode);
  assert.equal(
    (
      await call(owner.token, 'inventory_opening_balance', {
        p_envelope: envelope(
          'inventory.opening_balance',
          {
            openingId: randomUUID(),
            lines: [{ lineId: randomUUID(), productId: created.id, quantityThousandths }],
          },
          { actor: owner },
        ),
      })
    ).code,
    'opening_recorded',
  );
  return created;
}
const movementsOfType = async (productId, type) =>
  (await movementRows(productId)).filter((move) => move.movement_type === type);
const movementRows = async (productId) =>
  rows(
    'inventory_movement_view',
    `shop_id=eq.${shopId}&product_id=eq.${productId}&select=id,quantity_delta_thousandths,movement_type,recorded_at,sale_line_id,receipt_line_id,conversion_line_id,write_off_line_id,opening_line_id,operation_id,shop_session_id,actor_user_id,product_id`,
  );
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function exactThousandths(value) {
  const text = String(value);
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const result = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0').slice(0, 3));
  return negative ? -result : result;
}
async function recordPurchase(
  productId,
  quantityThousandths,
  purchaseId = randomUUID(),
  session = sessionId,
) {
  const lineId = randomUUID();
  const op = envelope(
    'purchase.record',
    {
      purchaseId,
      supplierId,
      purchaseDate: '2026-10-06',
      lines: [{ lineId, productId, quantityThousandths, lineCostCents: '1000' }],
    },
    { actor: owner, session },
  );
  seedHistoricalPurchase(sql, {
    shopId,
    supplierId,
    supplierName: 'Synthetic Supplier',
    actor: owner,
    sessionId: session,
    operation: op,
    purchaseId,
    purchaseDate: '2026-10-06',
    lines: [
      {
        lineId,
        productId,
        quantityThousandths,
        lineCostCents: '1000',
      },
    ],
  });
  return { purchaseId, lineId, operation: op };
}
const duplicatePurchaseLineId = randomUUID();
const duplicatePurchasePayload = {
  purchaseId: randomUUID(),
  supplierId,
  purchaseDate: '2026-10-06',
  lines: [
    {
      lineId: duplicatePurchaseLineId,
      productId: saleProduct.id,
      quantityThousandths: '1000',
      lineCostCents: '100',
    },
    {
      lineId: duplicatePurchaseLineId,
      productId: saleProduct.id,
      quantityThousandths: '2000',
      lineCostCents: '200',
    },
  ],
};
const duplicatePurchaseEnv = envelope('purchase.record', duplicatePurchasePayload, {
  actor: owner,
});
const duplicatePurchaseResult = await call(owner.token, 'purchase_record', {
  p_envelope: duplicatePurchaseEnv,
});
assert.equal(duplicatePurchaseResult.code, 'procurement_retired');
assert.deepEqual(
  await rows(
    'operations',
    `shop_id=eq.${shopId}&operation_id=eq.${duplicatePurchaseEnv.operationId}&select=state,result_code`,
  ),
  [{ state: 'rejected', result_code: 'procurement_retired' }],
  'retired authoring records an idempotent refusal',
);
assert.equal(
  (
    await rows(
      'purchases',
      `shop_id=eq.${shopId}&id=eq.${duplicatePurchasePayload.purchaseId}&select=id`,
    )
  ).length,
  0,
  'retired purchase authoring creates no purchase record',
);
const purchaseEntityConflictBase = await recordPurchase(saleProduct.id, '1000');
const purchaseEntityConflict = await call(owner.token, 'purchase_record', {
  p_envelope: envelope(
    'purchase.record',
    {
      purchaseId: purchaseEntityConflictBase.purchaseId,
      supplierId,
      purchaseDate: '2026-10-06',
      lines: [
        {
          lineId: randomUUID(),
          productId: saleProduct.id,
          quantityThousandths: '2000',
          lineCostCents: '2000',
        },
      ],
    },
    { actor: owner },
  ),
});
assert.equal(purchaseEntityConflict.state, 'rejected');
assert.equal(purchaseEntityConflict.code, 'procurement_retired');
assert.equal(
  (
    await rows(
      'purchase_lines',
      `shop_id=eq.${shopId}&purchase_id=eq.${purchaseEntityConflictBase.purchaseId}&select=id`,
    )
  ).length,
  1,
  'same purchase ID under a different operation leaves the original line unchanged',
);
function makeReceipt(
  purchase,
  quantityThousandths,
  { receiptId = randomUUID(), lineId = purchase.lineId } = {},
) {
  return {
    receiptId,
    purchaseId: purchase.purchaseId,
    lines: [{ receiptLineId: randomUUID(), purchaseLineId: lineId, quantityThousandths }],
  };
}
async function receiptResult(env, token = worker.token) {
  return call(token, 'purchase_receive', { p_envelope: env });
}

// Physical and digital sale effects, replay idempotency, and negative expected stock.
const saleId = randomUUID();
const saleEnv = envelope('sale.create', {
  saleId,
  lines: [
    {
      lineId: randomUUID(),
      productId: saleProduct.id,
      pricingMode: 'fixed',
      quantityThousandths: '2000',
      priceId: saleProduct.priceId,
      expectedLineTotalCents: '250',
    },
  ],
});
assert.equal(
  (await call(worker.token, 'create_sale', { p_envelope: saleEnv })).code,
  'sale_recorded',
);
assert.equal((await call(worker.token, 'create_sale', { p_envelope: saleEnv })).replayed, true);
// The canonical opening is also a movement for this product; the Sale effect is the one checked here.
let saleMoves = (await movementRows(saleProduct.id)).filter(
  (move) => move.movement_type === 'sale',
);
assert.equal(saleMoves.length, 1);
assert.equal(saleMoves[0].quantity_delta_thousandths, '-2000');
const saleRows = await rows(
  'sales',
  `shop_id=eq.${shopId}&id=eq.${saleId}&select=id,operation_id,shop_session_id,actor_user_id`,
);
const saleLines = await rows(
  'sale_lines',
  `shop_id=eq.${shopId}&sale_id=eq.${saleId}&select=id,product_id,product_kind,quantity`,
);
assert.equal(saleRows.length, 1);
assert.equal(saleLines.length, 1);
assert.equal(saleLines[0].product_kind, 'physical');
assert.equal(saleMoves[0].movement_type, 'sale');
assert.equal(saleMoves[0].sale_line_id, saleLines[0].id);
assert.equal(saleMoves[0].product_id, saleLines[0].product_id);
assert.equal(saleMoves[0].operation_id, saleRows[0].operation_id);
assert.equal(saleMoves[0].shop_session_id, saleRows[0].shop_session_id);
assert.equal(saleMoves[0].actor_user_id, saleRows[0].actor_user_id);
const changedSale = structuredClone(saleEnv);
changedSale.payload.lines[0].quantityThousandths = '3000';
changedSale.payload.lines[0].expectedLineTotalCents = '375';
assert.equal(
  (await call(worker.token, 'create_sale', { p_envelope: changedSale })).code,
  'operation_id_conflict',
);
assert.equal(
  (await movementsOfType(saleProduct.id, 'sale')).length,
  1,
  'changed payload adds no movement',
);
assert.equal((await rows('sales', `shop_id=eq.${shopId}&id=eq.${saleId}&select=id`)).length, 1);
assert.equal(
  (await rows('sale_lines', `shop_id=eq.${shopId}&sale_id=eq.${saleId}&select=id`)).length,
  1,
);
const digitalSaleId = randomUUID();
const digitalSale = await call(worker.token, 'record_digital_sale', {
  p_envelope: envelope('sale.create', {
    saleId: digitalSaleId,
    lines: [
      {
        lineId: randomUUID(),
        productId: digitalProductId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '500',
      },
    ],
  }),
});
assert.equal(digitalSale.code, 'sale_recorded');
const digitalLine = await rows(
  'sale_lines',
  `shop_id=eq.${shopId}&sale_id=eq.${digitalSaleId}&select=id,product_kind`,
);
assert.equal(digitalLine.length, 1);
assert.equal(digitalLine[0].product_kind, 'digital_service');
assert.equal((await movementRows(digitalProductId)).length, 0, 'digital sale has no movement');
const balance = await rows(
  'inventory_balance_view',
  `shop_id=eq.${shopId}&product_id=eq.${saleProduct.id}&select=expected_quantity_thousandths,is_negative`,
  owner.token,
  false,
);
assert.equal(balance[0].expected_quantity_thousandths, '-2000');
assert.equal(balance[0].is_negative, true);
const notSellable = await call(worker.token, 'create_sale', {
  p_envelope: envelope('sale.create', {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: inventoryOnly.id,
        pricingMode: 'fixed',
        quantityThousandths: '1000',
        priceId: randomUUID(),
        expectedLineTotalCents: '125',
      },
    ],
  }),
});
assert.equal(notSellable.state, 'rejected');
assert.equal(notSellable.code, 'product_not_sellable');
assert.equal((await movementRows(inventoryOnly.id)).length, 0);

// Owner procurement is costed, has no stock effect, and partial receipts may over-receive.
const purchaseId = randomUUID();
const purchaseLineId = randomUUID();
const purchaseEnv = envelope(
  'purchase.record',
  {
    purchaseId,
    supplierId,
    purchaseDate: '2026-10-06',
    lines: [
      {
        lineId: purchaseLineId,
        productId: saleProduct.id,
        quantityThousandths: '10000',
        lineCostCents: '8000',
      },
    ],
  },
  { actor: owner },
);
seedHistoricalPurchase(sql, {
  shopId,
  supplierId,
  supplierName: 'Synthetic Supplier',
  actor: owner,
  sessionId,
  operation: purchaseEnv,
  purchaseId,
  purchaseDate: '2026-10-06',
  lines: [
    {
      lineId: purchaseLineId,
      productId: saleProduct.id,
      quantityThousandths: '10000',
      lineCostCents: '8000',
    },
  ],
});
assert.equal(
  (await call(owner.token, 'purchase_record', { p_envelope: purchaseEnv })).code,
  'purchase_recorded',
);
const recordedPurchase = await rows(
  'purchases',
  `shop_id=eq.${shopId}&id=eq.${purchaseId}&select=id,shop_id,operation_id,shop_session_id,actor_user_id,supplier_name,purchase_date`,
);
assert.equal(recordedPurchase.length, 1);
assert.deepEqual(recordedPurchase[0], {
  id: purchaseId,
  shop_id: shopId,
  operation_id: purchaseEnv.operationId,
  shop_session_id: sessionId,
  actor_user_id: owner.id,
  supplier_name: 'Synthetic Supplier',
  purchase_date: '2026-10-06',
});
assert.equal(
  (await rows('purchase_lines', `shop_id=eq.${shopId}&purchase_id=eq.${purchaseId}&select=id`))
    .length,
  1,
);
assert.equal(
  (
    await rows(
      'purchase_line_costs',
      `shop_id=eq.${shopId}&purchase_line_id=eq.${purchaseLineId}&select=purchase_line_id,line_cost_cents`,
    )
  ).length,
  1,
);
assert.equal(
  (await rows('receipts', `shop_id=eq.${shopId}&purchase_id=eq.${purchaseId}&select=id`)).length,
  0,
);
assert.equal(
  (
    await rows(
      'inventory_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${purchaseEnv.operationId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (await call(owner.token, 'purchase_record', { p_envelope: purchaseEnv })).replayed,
  true,
);
const changedPurchase = structuredClone(purchaseEnv);
changedPurchase.payload.lines[0].lineCostCents = '9000';
assert.equal(
  (await call(owner.token, 'purchase_record', { p_envelope: changedPurchase })).code,
  'operation_id_conflict',
);
assert.equal(
  (await rows('purchase_lines', `shop_id=eq.${shopId}&purchase_id=eq.${purchaseId}&select=id`))
    .length,
  1,
);
assert.equal(
  (await movementRows(saleProduct.id)).length,
  1,
  'purchase record itself has no movement',
);
const receipt1 = {
  receiptId: randomUUID(),
  purchaseId,
  lines: [{ receiptLineId: randomUUID(), purchaseLineId, quantityThousandths: '6000' }],
};
const receiptEnv1 = envelope('purchase.receive', receipt1);
assert.equal(
  (await call(worker.token, 'purchase_receive', { p_envelope: receiptEnv1 })).code,
  'receipt_recorded',
);
// Sprint 11.4: remaining is 4000, so 5000 is rejected whole (no clipping, no stock effect).
const receipt2 = {
  receiptId: randomUUID(),
  purchaseId,
  lines: [{ receiptLineId: randomUUID(), purchaseLineId, quantityThousandths: '5000' }],
};
const overReceipt = await call(worker.token, 'purchase_receive', {
  p_envelope: envelope('purchase.receive', receipt2),
});
assert.equal(overReceipt.code, 'quantity_exceeds_remaining');
assert.equal(
  (await movementsOfType(saleProduct.id, 'receipt')).length,
  1,
  'rejected over-receipt adds no movement',
);
const receipt3 = {
  receiptId: randomUUID(),
  purchaseId,
  lines: [{ receiptLineId: randomUUID(), purchaseLineId, quantityThousandths: '4000' }],
};
assert.equal(
  (
    await call(worker.token, 'purchase_receive', {
      p_envelope: envelope('purchase.receive', receipt3),
    })
  ).code,
  'receipt_recorded',
);
const fulfil = await rows(
  'purchase_line_fulfilment_view',
  `shop_id=eq.${shopId}&purchase_line_id=eq.${purchaseLineId}&select=purchased_thousandths,received_thousandths,outstanding_thousandths,over_received_thousandths`,
);
assert.deepEqual(fulfil[0], {
  purchased_thousandths: '10000',
  received_thousandths: '10000',
  outstanding_thousandths: '0',
  over_received_thousandths: '0',
});
assert.equal((await movementRows(saleProduct.id)).length, 3);
const ownerLineCosts = await request(
  `/rest/v1/purchase_line_cost_view?shop_id=eq.${shopId}&purchase_line_id=eq.${purchaseLineId}&select=purchase_line_id,line_cost_cents`,
  { token: owner.token },
);
assert.equal(ownerLineCosts.response.status, 200, JSON.stringify(ownerLineCosts.body));
assert.equal(ownerLineCosts.body.length, 1, 'owner can read exactly one cost row');
assert.equal(ownerLineCosts.body[0].purchase_line_id, purchaseLineId);
assert.equal(ownerLineCosts.body[0].line_cost_cents, '8000');
const workerCosts = await request(
  `/rest/v1/purchase_line_cost_view?shop_id=eq.${shopId}&purchase_line_id=eq.${purchaseLineId}&select=purchase_line_id,line_cost_cents`,
  { token: worker.token },
);
assert.equal(workerCosts.response.status, 200);
assert.deepEqual(
  workerCosts.body,
  [],
  `worker ${worker.id} sees zero rows for cost line ${purchaseLineId}`,
);
const secondWorker = await newUser('inventory-cost-worker');
const secondWorkerMembership = await admin('/rest/v1/shop_memberships', 'POST', {
  shop_id: shopId,
  user_id: secondWorker.id,
  role: 'worker',
});
assert.equal(secondWorkerMembership.response.status, 201);
const secondWorkerCosts = await request(
  `/rest/v1/purchase_line_cost_view?shop_id=eq.${shopId}&purchase_line_id=eq.${purchaseLineId}&select=purchase_line_id,line_cost_cents`,
  { token: secondWorker.token },
);
assert.equal(secondWorkerCosts.response.status, 200);
assert.deepEqual(secondWorkerCosts.body, [], 'a different same-shop Worker sees zero cost rows');
const anonCosts = await request(
  `/rest/v1/purchase_line_cost_view?shop_id=eq.${shopId}&purchase_line_id=eq.${purchaseLineId}&select=purchase_line_id,line_cost_cents`,
  { token: anonKey },
);
assert.ok(anonCosts.response.status >= 400 || anonCosts.body.length === 0);
const workerPurchaseLines = await request(
  `/rest/v1/purchase_lines?shop_id=eq.${shopId}&purchase_id=eq.${purchaseId}&select=id,quantity`,
  { token: worker.token },
);
assert.equal(workerPurchaseLines.response.status, 200);
assert.equal(
  workerPurchaseLines.body.length,
  0,
  'Sprint 11.4: Worker raw purchase lines are denied by RLS; the receiving reader serves the quantity',
);
const workerReceiving = await rpc(worker.token, 'list_receiving_lines', { p_shop_id: shopId });
assert.equal(workerReceiving.response.status, 200, JSON.stringify(workerReceiving.body));
// This line is already fully received earlier in the suite, so the outstanding-only reader must exclude it.
assert.equal(
  workerReceiving.body.some((row) => row.purchaseLineId === purchaseLineId),
  false,
  'a fully received line is not outstanding',
);
for (const row of workerReceiving.body) {
  assert.equal(
    Object.keys(row).includes('line_cost_cents'),
    false,
    'receiving reader carries no cost',
  );
  assert.ok(
    BigInt(row.remainingThousandths) > 0n,
    'receiving reader lists only outstanding quantity',
  );
}
const ownerSuppliers = await request(
  `/rest/v1/suppliers?shop_id=eq.${shopId}&id=eq.${supplierId}&select=id,name`,
  { token: owner.token },
);
assert.equal(ownerSuppliers.response.status, 200);
assert.equal(ownerSuppliers.body.length, 1);
const workerSuppliers = await request(
  `/rest/v1/suppliers?shop_id=eq.${shopId}&id=eq.${supplierId}&select=id,name`,
  { token: worker.token },
);
assert.equal(workerSuppliers.response.status, 200);
assert.deepEqual(workerSuppliers.body, []);

const workerPurchaseAttempt = await call(worker.token, 'purchase_record', {
  p_envelope: envelope('purchase.record', {
    purchaseId: randomUUID(),
    supplierId,
    purchaseDate: '2026-10-06',
    lines: [
      {
        lineId: randomUUID(),
        productId: saleProduct.id,
        quantityThousandths: '1000',
        lineCostCents: '100',
      },
    ],
  }),
});
assert.equal(workerPurchaseAttempt.state, 'rejected');
assert.equal(workerPurchaseAttempt.code, 'not_authorized');
const workerOpeningAttempt = await call(worker.token, 'inventory_opening_balance', {
  p_envelope: envelope('inventory.opening_balance', {
    openingId: randomUUID(),
    lines: [
      { lineId: randomUUID(), productId: secondOpeningProduct.id, quantityThousandths: '1000' },
    ],
  }),
});
assert.equal(workerOpeningAttempt.state, 'rejected');
assert.equal(workerOpeningAttempt.code, 'not_authorized');
assert.ok(
  (
    await rpc(worker.token, 'create_supplier', {
      p_supplier_id: randomUUID(),
      p_shop_id: shopId,
      p_name: 'Worker forbidden supplier',
    })
  ).response.status >= 400,
);

// Emergency purchase atomically records receipt and unknown cost; supplier snapshot normalization is stable.
const emergencyId = randomUUID();
const emergencyLine = randomUUID();
const emergencyReceiptLine = randomUUID();
const emergencyPayload = {
  purchaseId: randomUUID(),
  receiptId: randomUUID(),
  supplierName: '  Local   Shop  ',
  lines: [
    {
      purchaseLineId: emergencyLine,
      receiptLineId: emergencyReceiptLine,
      productId: inventoryOnly.id,
      quantityThousandths: '3000',
      lineCostCents: null,
    },
  ],
};
const emergencyEnv = envelope('purchase.record_emergency', emergencyPayload, {
  operationId: emergencyId,
});
const emergencyResult = await call(worker.token, 'purchase_record_emergency', {
  p_envelope: emergencyEnv,
});
assert.equal(emergencyResult.code, 'emergency_purchase_recorded');
assert.equal(
  (await call(worker.token, 'purchase_record_emergency', { p_envelope: emergencyEnv })).replayed,
  true,
);
assert.equal((await movementRows(inventoryOnly.id)).length, 1);
const emergencyPurchase = await rows(
  'purchases',
  `shop_id=eq.${shopId}&id=eq.${emergencyPayload.purchaseId}&select=supplier_name,purchase_date,shop_session_id,operation_id`,
);
assert.equal(emergencyPurchase[0].supplier_name, 'Local Shop');
const emergencySession = await rows(
  'shop_sessions',
  `shop_id=eq.${shopId}&id=eq.${sessionId}&select=business_date`,
);
const emergencyOperation = await rows(
  'operations',
  `shop_id=eq.${shopId}&operation_id=eq.${emergencyId}&select=received_at`,
);
assert.equal(emergencyPurchase[0].purchase_date, emergencySession[0].business_date);
assert.equal(emergencySession[0].business_date, '2000-01-01');
assert.equal(emergencyPurchase[0].shop_session_id, sessionId);
assert.equal(emergencyPurchase[0].operation_id, emergencyId);
assert.ok(
  emergencyOperation[0].received_at,
  'server receipt timestamp remains recorded independently',
);
assert.notEqual(
  emergencyOperation[0].received_at.slice(0, 10),
  emergencySession[0].business_date,
  'server receipt date differs from the deliberately historical session business date',
);
const changedEmergency = structuredClone(emergencyEnv);
changedEmergency.payload.supplierName = 'Local Shop';
assert.equal(
  (await call(worker.token, 'purchase_record_emergency', { p_envelope: changedEmergency })).code,
  'operation_id_conflict',
);
assert.equal(
  (await movementRows(inventoryOnly.id)).length,
  1,
  'changed raw supplier snapshot cannot duplicate movement',
);
for (const supplierName of ['', 'x'.repeat(121), 'x\u0001y', '1234567890123']) {
  const result = await call(worker.token, 'purchase_record_emergency', {
    p_envelope: envelope('purchase.record_emergency', {
      ...emergencyPayload,
      purchaseId: randomUUID(),
      receiptId: randomUUID(),
      supplierName,
      lines: [
        { ...emergencyPayload.lines[0], purchaseLineId: randomUUID(), receiptLineId: randomUUID() },
      ],
    }),
  });
  assert.equal(result.state, 'rejected');
  assert.equal(result.code, 'invalid_payload');
}

// Conversion loss remains input metadata and does not add a loss movement.
const conversionId = randomUUID();
const conversionPayload = {
  conversionId,
  inputs: [
    {
      lineId: randomUUID(),
      productId: tray.id,
      quantityThousandths: '1000',
      declaredLossThousandths: '100',
    },
  ],
  outputs: [{ lineId: randomUUID(), productId: output.id, quantityThousandths: '900' }],
};
assert.equal(
  (
    await call(owner.token, 'inventory_convert', {
      p_envelope: envelope('inventory.convert', conversionPayload),
    })
  ).code,
  'conversion_recorded',
);
assert.equal((await movementsOfType(tray.id, 'conversion_input')).length, 1);
assert.equal((await movementsOfType(output.id, 'conversion_output')).length, 1);
assert.equal(
  (
    await rows(
      'conversion_line_view',
      `shop_id=eq.${shopId}&conversion_id=eq.${conversionId}&select=declared_loss_thousandths`,
    )
  ).filter((x) => x.declared_loss_thousandths !== '0').length,
  1,
);

assert.equal(
  (await movementsOfType(tray.id, 'conversion_input'))[0].quantity_delta_thousandths,
  '-1000',
);
for (const [lossValue, expectedCode] of [
  ['1001', 'conversion_invalid'],
  ['-1', 'invalid_payload'],
]) {
  const invalidLoss = await call(owner.token, 'inventory_convert', {
    p_envelope: envelope('inventory.convert', {
      conversionId: randomUUID(),
      inputs: [
        {
          lineId: randomUUID(),
          productId: tray.id,
          quantityThousandths: '1000',
          declaredLossThousandths: lossValue,
        },
      ],
      outputs: [{ lineId: randomUUID(), productId: output.id, quantityThousandths: '1000' }],
    }),
  });
  assert.equal(invalidLoss.state, 'rejected');
  assert.equal(invalidLoss.code, expectedCode);
}
const equalLossInput = await initializedProduct('Declared loss equals input', 'litre');
const equalLossOutput = await initializedProduct('Declared loss equal output', 'litre');
assert.equal(
  (
    await call(owner.token, 'inventory_convert', {
      p_envelope: envelope('inventory.convert', {
        conversionId: randomUUID(),
        inputs: [
          {
            lineId: randomUUID(),
            productId: equalLossInput.id,
            quantityThousandths: '1000',
            declaredLossThousandths: '1000',
          },
        ],
        outputs: [
          { lineId: randomUUID(), productId: equalLossOutput.id, quantityThousandths: '500' },
        ],
      }),
    })
  ).code,
  'conversion_recorded',
);
assert.equal((await movementRows(equalLossInput.id))[0].quantity_delta_thousandths, '-1000');
const invalidLossPrecisionInput = await initializedProduct('Declared loss precision', 'each');
const invalidLossPrecisionOutput = await initializedProduct(
  'Declared loss precision output',
  'each',
);
const invalidLossPrecision = await call(owner.token, 'inventory_convert', {
  p_envelope: envelope('inventory.convert', {
    conversionId: randomUUID(),
    inputs: [
      {
        lineId: randomUUID(),
        productId: invalidLossPrecisionInput.id,
        quantityThousandths: '1000',
        declaredLossThousandths: '1',
      },
    ],
    outputs: [
      {
        lineId: randomUUID(),
        productId: invalidLossPrecisionOutput.id,
        quantityThousandths: '1000',
      },
    ],
  }),
});
assert.equal(invalidLossPrecision.state, 'rejected');
assert.equal(invalidLossPrecision.code, 'quantity_invalid_for_unit');

// Active Owner write-off posts immediately and may produce negative stock.
const writeOffId = randomUUID();
const writeOff = await call(owner.token, 'inventory_write_off', {
  p_envelope: envelope('inventory.write_off', {
    writeOffId,
    lines: [
      {
        lineId: randomUUID(),
        productId: writeOffProduct.id,
        quantityThousandths: '2000',
        reasonCode: 'damaged',
      },
    ],
  }),
});
assert.equal(writeOff.code, 'write_off_recorded');
assert.equal((await movementRows(writeOffProduct.id))[0].quantity_delta_thousandths, '-2000');
const movementProvenance = sql(
  `select ledger_seq_basis||':'||ledger_seq::text from public.inventory_movements where shop_id='${shopId}' and write_off_line_id in (select id from public.stock_write_off_lines where shop_id='${shopId}' and write_off_id='${writeOffId}')`,
);
assert.match(
  movementProvenance,
  /^recorded:[1-9][0-9]*$/u,
  'new canonical movement receives database sequence provenance',
);
const activityV2 = await call(owner.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
  p_event_class: 'BUSINESS_EVENT',
  p_session_id: sessionId,
  p_from: null,
  p_to: null,
});
const conversionEvent = activityV2.items.find(
  (event) => event.eventId === `conversion:${conversionId}`,
);
assert.equal(conversionEvent?.source.table, 'inventory_conversions');
assert.equal(conversionEvent?.canonicalRef.kind, 'inventory_conversion');
assert.equal(conversionEvent?.detailRoute, '/owner/stock');
const writeOffEvent = activityV2.items.find((event) => event.eventId === `write_off:${writeOffId}`);
assert.equal(writeOffEvent?.source.table, 'stock_write_offs');
assert.equal(writeOffEvent?.canonicalRef.kind, 'stock_write_off');
assert.equal(writeOffEvent?.eventClass, 'BUSINESS_EVENT');
assert.throws(
  () =>
    sql(
      `update public.inventory_movements set ledger_seq=ledger_seq+1 where shop_id='${shopId}' and write_off_line_id in (select id from public.stock_write_off_lines where shop_id='${shopId}' and write_off_id='${writeOffId}')`,
    ),
  /inventory movements are immutable/u,
  'direct sequence mutation is rejected by the immutable movement guard',
);

const negativeEpisodeAt = async () => {
  const row = sql(`with balances as (
    select m.id,m.recorded_at,sum(m.quantity_delta) over(order by m.recorded_at,m.id) balance
    from public.inventory_movements m where m.shop_id='${shopId}' and m.product_id='${writeOffProduct.id}'
  ), transitions as (
    select *,lag(balance,1,0) over(order by recorded_at,id) prior_balance from balances
  )
  select id::text||'|'||recorded_at::text from transitions
  where balance<0 and prior_balance>=0 order by recorded_at desc,id desc limit 1`);
  return row.split('|');
};
const attentionForProduct = async () => {
  const page = await call(owner.token, 'owner_attention_page', {
    p_shop_id: shopId,
    p_limit: 100,
    p_cursor: null,
  });
  ownerAttentionPageSchema.parse(page);
  return page.items.find((item) =>
    item.attentionId.startsWith(`stock_negative:${writeOffProduct.id}:`),
  );
};
const [firstNegativeMovementId, firstNegativeAt] = await negativeEpisodeAt();
const firstNegativeAttention = await attentionForProduct();
assert.equal(
  firstNegativeAttention?.attentionId,
  `stock_negative:${writeOffProduct.id}:${firstNegativeMovementId}`,
  'crossing from zero opens an episode at the crossing movement',
);
assert.equal(
  new Date(firstNegativeAttention.openedAt).toISOString(),
  new Date(firstNegativeAt).toISOString(),
);

const additionalNegativeWriteOff = await call(owner.token, 'inventory_write_off', {
  p_envelope: envelope('inventory.write_off', {
    writeOffId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: writeOffProduct.id,
        quantityThousandths: '1000',
        reasonCode: 'damaged',
      },
    ],
  }),
});
assert.equal(additionalNegativeWriteOff.code, 'write_off_recorded');
const [sameEpisodeMovementId, sameEpisodeAt] = await negativeEpisodeAt();
const sameEpisodeAttention = await attentionForProduct();
assert.equal(sameEpisodeMovementId, firstNegativeMovementId);
assert.equal(new Date(sameEpisodeAt).toISOString(), new Date(firstNegativeAt).toISOString());
assert.equal(sameEpisodeAttention?.attentionId, firstNegativeAttention.attentionId);
assert.equal(
  new Date(sameEpisodeAttention.openedAt).toISOString(),
  new Date(firstNegativeAttention.openedAt).toISOString(),
);

const recoveryPurchase = await recordPurchase(writeOffProduct.id, '4000');
const recoveryPurchaseLines = await rows(
  'purchase_lines',
  `shop_id=eq.${shopId}&purchase_id=eq.${recoveryPurchase.purchaseId}&select=id`,
);
const recovery = await call(worker.token, 'purchase_receive', {
  p_envelope: envelope('purchase.receive', {
    receiptId: randomUUID(),
    purchaseId: recoveryPurchase.purchaseId,
    lines: [
      {
        receiptLineId: randomUUID(),
        purchaseLineId: recoveryPurchaseLines[0].id,
        quantityThousandths: '4000',
      },
    ],
  }),
});
assert.equal(recovery.code, 'receipt_recorded');
assert.equal(
  await attentionForProduct(),
  undefined,
  'recovery to non-negative closes the current episode',
);

const reopenedNegativeWriteOff = await call(owner.token, 'inventory_write_off', {
  p_envelope: envelope('inventory.write_off', {
    writeOffId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: writeOffProduct.id,
        quantityThousandths: '2000',
        reasonCode: 'damaged',
      },
    ],
  }),
});
assert.equal(reopenedNegativeWriteOff.code, 'write_off_recorded');
const [secondNegativeMovementId, secondNegativeAt] = await negativeEpisodeAt();
const secondNegativeAttention = await attentionForProduct();
assert.notEqual(secondNegativeMovementId, firstNegativeMovementId);
assert.ok(Date.parse(secondNegativeAt) > Date.parse(firstNegativeAt));
assert.equal(
  secondNegativeAttention?.attentionId,
  `stock_negative:${writeOffProduct.id}:${secondNegativeMovementId}`,
);
assert.equal(
  new Date(secondNegativeAttention.openedAt).toISOString(),
  new Date(secondNegativeAt).toISOString(),
);

const workerWriteOffProduct = await initializedProduct('Worker write-off denied');
const workerWriteOffId = randomUUID();
const workerWriteOff = await call(worker.token, 'inventory_write_off', {
  p_envelope: envelope(
    'inventory.write_off',
    {
      writeOffId: workerWriteOffId,
      lines: [
        {
          lineId: randomUUID(),
          productId: workerWriteOffProduct.id,
          quantityThousandths: '1000',
          reasonCode: 'damaged',
        },
      ],
    },
    { actor: worker },
  ),
});
assert.equal(workerWriteOff.state, 'rejected');
assert.equal(workerWriteOff.code, 'not_authorized');
assert.deepEqual(workerWriteOff.metadata, {});
assert.equal((await movementRows(workerWriteOffProduct.id)).length, 0);
assert.equal(
  (await rows('stock_write_offs', `shop_id=eq.${shopId}&id=eq.${workerWriteOffId}&select=id`))
    .length,
  0,
);

const workerConversionInput = await initializedProduct('Worker conversion input denied');
const workerConversionOutput = await initializedProduct('Worker conversion output denied');
const workerConversionId = randomUUID();
const workerConversion = await call(worker.token, 'inventory_convert', {
  p_envelope: envelope(
    'inventory.convert',
    {
      conversionId: workerConversionId,
      inputs: [
        {
          lineId: randomUUID(),
          productId: workerConversionInput.id,
          quantityThousandths: '1000',
          declaredLossThousandths: '0',
        },
      ],
      outputs: [
        {
          lineId: randomUUID(),
          productId: workerConversionOutput.id,
          quantityThousandths: '1000',
        },
      ],
    },
    { actor: worker },
  ),
});
assert.equal(workerConversion.state, 'rejected');
assert.equal(workerConversion.code, 'not_authorized');
assert.deepEqual(workerConversion.metadata, {});
assert.equal((await movementRows(workerConversionInput.id)).length, 0);
assert.equal((await movementRows(workerConversionOutput.id)).length, 0);
assert.equal(
  (
    await rows(
      'inventory_conversions',
      `shop_id=eq.${shopId}&id=eq.${workerConversionId}&select=id`,
    )
  ).length,
  0,
);

// Bootstrap opening succeeds exactly once; history blocks a second opening atomically.
const openingId = randomUUID();
const openingEnv = envelope(
  'inventory.opening_balance',
  {
    openingId,
    lines: [{ lineId: randomUUID(), productId: openingProduct.id, quantityThousandths: '5000' }],
  },
  { actor: owner },
);
assert.equal(
  (await call(owner.token, 'inventory_opening_balance', { p_envelope: openingEnv })).code,
  'opening_recorded',
);
const second = await call(owner.token, 'inventory_opening_balance', {
  p_envelope: envelope(
    'inventory.opening_balance',
    {
      openingId: randomUUID(),
      lines: [{ lineId: randomUUID(), productId: openingProduct.id, quantityThousandths: '1000' }],
    },
    { actor: owner },
  ),
});
assert.equal(second.code, 'opening_already_initialized');
const mixed = await call(owner.token, 'inventory_opening_balance', {
  p_envelope: envelope(
    'inventory.opening_balance',
    {
      openingId: randomUUID(),
      lines: [
        { lineId: randomUUID(), productId: secondOpeningProduct.id, quantityThousandths: '1000' },
        { lineId: randomUUID(), productId: openingProduct.id, quantityThousandths: '1000' },
      ],
    },
    { actor: owner },
  ),
});
assert.equal(mixed.code, 'opening_already_initialized');
assert.equal((await movementRows(secondOpeningProduct.id)).length, 0);

// Owner-only cost access and member quantity access use RLS at PostgREST.
const ownerCosts = await request(
  `/rest/v1/purchase_line_cost_view?shop_id=eq.${shopId}&purchase_line_id=eq.${purchaseLineId}&select=line_cost_cents`,
  { token: owner.token },
);
assert.equal(ownerCosts.response.status, 200);
assert.equal(ownerCosts.body[0].line_cost_cents, '8000');
const ownerBalance = await request(
  `/rest/v1/inventory_balance_view?shop_id=eq.${shopId}&product_id=eq.${saleProduct.id}&select=expected_quantity_thousandths`,
  { token: owner.token },
);
assert.equal(ownerBalance.response.status, 200);
// Receipts total exactly the ordered 10000 (no over-receipt); the Sale removed 2000.
assert.equal(ownerBalance.body[0].expected_quantity_thousandths, '8000');
// Sprint 11.4 Migration D: the Worker raw balance view is denied by RLS and the narrow reader serves the same value.
const workerRawBalance = await request(
  `/rest/v1/inventory_balance_view?shop_id=eq.${shopId}&product_id=eq.${saleProduct.id}&select=expected_quantity_thousandths`,
  { token: worker.token },
);
assert.equal(workerRawBalance.response.status, 200);
assert.deepEqual(workerRawBalance.body, [], 'worker raw inventory balance is denied by RLS');
const workerStockResult = await rpc(worker.token, 'list_stock_products', { p_shop_id: shopId });
assert.equal(workerStockResult.response.status, 200, JSON.stringify(workerStockResult.body));
const workerStock = workerStockResult.body;
const workerStockRow = workerStock.find((row) => row.productId === saleProduct.id);
assert.equal(workerStockRow.expectedQuantityThousandths, '8000');
const noAdjust = await admin('/rest/v1/rpc/adjust_inventory', 'POST', {});
assert.equal(noAdjust.response.status, 404);

// Receipt replay and receipt-ID uniqueness under real concurrent PostgREST calls.
const replayProduct = await initializedProduct('Receipt replay race');
const replayPurchase = await recordPurchase(replayProduct.id, '10000');
const replayReceipt = makeReceipt(replayPurchase, '2000');
const replayEnvelope = envelope('purchase.receive', replayReceipt);
const replayRace = await Promise.all(
  Array.from({ length: 10 }, () => receiptResult(replayEnvelope)),
);
assert.equal(replayRace.filter((x) => x.code === 'receipt_recorded' && !x.replayed).length, 1);
assert.equal(replayRace.filter((x) => x.code === 'receipt_recorded' && x.replayed).length, 9);
const replayReceiptRows = await rows(
  'receipts',
  `shop_id=eq.${shopId}&id=eq.${replayReceipt.receiptId}&select=id`,
);
const replayReceiptLines = await rows(
  'receipt_lines',
  `shop_id=eq.${shopId}&receipt_id=eq.${replayReceipt.receiptId}&select=id`,
);
assert.equal(replayReceiptRows.length, 1);
assert.equal(replayReceiptLines.length, 1);
assert.equal((await movementRows(replayProduct.id)).length, 1);
assert.equal((await movementRows(replayProduct.id))[0].receipt_line_id, replayReceiptLines[0].id);

const conflictProduct = await initializedProduct('Receipt ID conflict race');
const conflictPurchase = await recordPurchase(conflictProduct.id, '10000');
const sharedReceiptId = randomUUID();
const conflictRace = await Promise.all(
  Array.from({ length: 10 }, () =>
    receiptResult(
      envelope(
        'purchase.receive',
        makeReceipt(conflictPurchase, '1000', { receiptId: sharedReceiptId }),
      ),
    ),
  ),
);
assert.equal(conflictRace.filter((x) => x.code === 'receipt_recorded').length, 1);
assert.equal(
  conflictRace.filter((x) => x.state === 'rejected' && x.code === 'entity_id_conflict').length,
  9,
);
const conflictReceiptLines = await rows(
  'receipt_lines',
  `shop_id=eq.${shopId}&receipt_id=eq.${sharedReceiptId}&select=id`,
);
assert.equal(
  (await rows('receipts', `shop_id=eq.${shopId}&id=eq.${sharedReceiptId}&select=id`)).length,
  1,
);
assert.equal(conflictReceiptLines.length, 1);
assert.equal((await movementRows(conflictProduct.id)).length, 1);

// Concurrent receipts against one remaining quantity: exactly one wins, the other is rejected
// whole with no clipping (Sprint 11.4 I19, I24). Either order is acceptable; both are checked.
const overReceiptProduct = await initializedProduct('Concurrent over receipt');
const overReceiptPurchase = await recordPurchase(overReceiptProduct.id, '100000');
const overReceipts = await Promise.all([
  receiptResult(envelope('purchase.receive', makeReceipt(overReceiptPurchase, '60000'))),
  receiptResult(envelope('purchase.receive', makeReceipt(overReceiptPurchase, '60000'))),
]);
assert.deepEqual(overReceipts.map((x) => x.code).sort(), [
  'quantity_exceeds_remaining',
  'receipt_recorded',
]);
const overFulfilment = await rows(
  'purchase_line_fulfilment_view',
  `shop_id=eq.${shopId}&purchase_line_id=eq.${overReceiptPurchase.lineId}&select=purchased_thousandths,received_thousandths,outstanding_thousandths,over_received_thousandths`,
);
assert.deepEqual(overFulfilment[0], {
  purchased_thousandths: '100000',
  received_thousandths: '60000',
  outstanding_thousandths: '40000',
  over_received_thousandths: '0',
});
assert.equal((await movementsOfType(overReceiptProduct.id, 'receipt')).length, 1);
assert.equal(
  (await movementsOfType(overReceiptProduct.id, 'receipt')).reduce(
    (n, x) => n + BigInt(x.quantity_delta_thousandths),
    0n,
  ),
  60000n,
);

// Opposite multi-line receipt order: both receipts reach the same two purchase lines in opposite payload order.
// Lines and products are locked in sorted order, so neither can deadlock; each receipt is all-or-nothing.
const crossA = await initializedProduct('Cross order A');
const crossB = await initializedProduct('Cross order B');
const crossPurchaseId = randomUUID();
const crossLineA = randomUUID();
const crossLineB = randomUUID();
const crossPurchaseEnv = envelope(
  'purchase.record',
  {
    purchaseId: crossPurchaseId,
    supplierId,
    purchaseDate: '2026-10-06',
    lines: [
      {
        lineId: crossLineA,
        productId: crossA.id,
        quantityThousandths: '10000',
        lineCostCents: '1000',
      },
      {
        lineId: crossLineB,
        productId: crossB.id,
        quantityThousandths: '10000',
        lineCostCents: '1000',
      },
    ],
  },
  { actor: owner },
);
seedHistoricalPurchase(sql, {
  shopId,
  supplierId,
  supplierName: 'Synthetic Supplier',
  actor: owner,
  sessionId,
  operation: crossPurchaseEnv,
  purchaseId: crossPurchaseId,
  purchaseDate: '2026-10-06',
  lines: [
    {
      lineId: crossLineA,
      productId: crossA.id,
      quantityThousandths: '10000',
      lineCostCents: '1000',
    },
    {
      lineId: crossLineB,
      productId: crossB.id,
      quantityThousandths: '10000',
      lineCostCents: '1000',
    },
  ],
});
const crossReceipt = (order, receiptId) => ({
  receiptId,
  purchaseId: crossPurchaseId,
  lines: order.map((purchaseLineId) => ({
    receiptLineId: randomUUID(),
    purchaseLineId,
    quantityThousandths: '6000',
  })),
});
const crossRace = await Promise.all([
  receiptResult(envelope('purchase.receive', crossReceipt([crossLineA, crossLineB], randomUUID()))),
  receiptResult(envelope('purchase.receive', crossReceipt([crossLineB, crossLineA], randomUUID()))),
]);
assert.deepEqual(
  crossRace.map((x) => x.code).sort(),
  ['quantity_exceeds_remaining', 'receipt_recorded'],
  'opposite-order receipts neither deadlock nor both succeed',
);
const crossLines = await rows(
  'receipt_lines',
  `shop_id=eq.${shopId}&purchase_line_id=in.(${crossLineA},${crossLineB})&select=purchase_line_id,quantity`,
);
assert.equal(
  crossLines.length,
  2,
  'the winning receipt commits both lines and the loser commits none',
);
for (const line of crossLines)
  assert.equal(Number(line.quantity), 6, 'no partial line from the rejected receipt');

// Twenty repeated sale/receipt races prove both writers can commit without a balance lock.
const saleReceiptProduct = await initializedProduct('Sale receipt race');
const saleReceiptPurchase = await recordPurchase(saleReceiptProduct.id, '20000');
for (let i = 0; i < 20; i += 1) {
  const sale = envelope('sale.create', {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: saleReceiptProduct.id,
        pricingMode: 'fixed',
        quantityThousandths: '1000',
        priceId: saleReceiptProduct.priceId,
        expectedLineTotalCents: '125',
      },
    ],
  });
  const receipt = envelope('purchase.receive', makeReceipt(saleReceiptPurchase, '1000'));
  const results = await Promise.all([
    call(worker.token, 'create_sale', { p_envelope: sale }),
    receiptResult(receipt),
  ]);
  assert.deepEqual(
    results.map((x) => x.code),
    ['sale_recorded', 'receipt_recorded'],
  );
}
const saleReceiptMovements = await movementRows(saleReceiptProduct.id);
assert.equal(saleReceiptMovements.length, 40);
assert.equal(saleReceiptMovements.filter((x) => x.movement_type === 'sale').length, 20);
assert.equal(saleReceiptMovements.filter((x) => x.movement_type === 'receipt').length, 20);
assert.equal(
  sql(
    `select count(*)=count(distinct ledger_seq) and bool_and(ledger_seq_basis='recorded') from public.inventory_movements where shop_id='${shopId}' and product_id='${saleReceiptProduct.id}'`,
  ),
  't',
  '40 concurrent sale/receipt writes receive distinct database-generated sequences',
);
assert.equal(
  saleReceiptMovements.reduce((n, x) => n + BigInt(x.quantity_delta_thousandths), 0n),
  0n,
);

async function heldOperation(env, productIds, lock = 'share', seconds = 1) {
  const token = env.actorId === worker.id ? worker.token : owner.token;
  return rpc(token, 'submit_inventory_while_holding_products_local', {
    p_envelope: env,
    p_product_ids: productIds,
    p_lock: lock,
    p_seconds: seconds,
  });
}
async function controlledRace(heldEnv, productIds, lock, contender) {
  const held = heldOperation(heldEnv, productIds, lock, 1.2);
  await waitForLocalFunctionSleep(
    'submit_inventory_while_holding_products_local',
    heldEnv.operationId,
  );
  const competing = contender();
  const [heldResult, competingResult] = await Promise.all([held, competing]);
  assert.equal(heldResult.response.status, 200, JSON.stringify(heldResult.body));
  assert.equal(competingResult.response.status, 200, JSON.stringify(competingResult.body));
  return {
    held: Array.isArray(heldResult.body) ? heldResult.body[0] : heldResult.body,
    competing: Array.isArray(competingResult.body) ? competingResult.body[0] : competingResult.body,
  };
}
async function waitForLocalFunctionSleep(functionName, operationId) {
  const escaped = functionName.replaceAll("'", "''");
  const appName = operationId ? `rcss-inventory-hold:${operationId}` : null;
  const appNameFilter = appName ? `and application_name='${appName.replaceAll("'", "''")}'` : '';
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const found = execFileSync(
      'psql',
      [
        env.DB_URL,
        '-X',
        '-A',
        '-t',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `select count(*) from pg_stat_activity where wait_event='PgSleep' and query ilike '%${escaped}%' ${appNameFilter} and pid<>pg_backend_pid()`,
      ],
      { encoding: 'utf8' },
    ).trim();
    if (Number(found) > 0) return;
    await delay(25);
  }
  throw new Error(
    `Timed out waiting for ${functionName} to acquire its locks and reach the barrier`,
  );
}
async function waitForLocalFunctionLock(functionName) {
  const escaped = functionName.replaceAll("'", "''");
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const found = execFileSync(
      'psql',
      [
        env.DB_URL,
        '-X',
        '-A',
        '-t',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `select count(*) from pg_stat_activity where wait_event_type='Lock' and query ilike '%${escaped}%' and pid<>pg_backend_pid()`,
      ],
      { encoding: 'utf8' },
    ).trim();
    if (Number(found) > 0) return;
    await delay(25);
  }
  throw new Error(
    `Timed out waiting for ${functionName} to block behind the held reconciliation locks`,
  );
}
async function waitForInventoryBarrier(functionName) {
  const escaped = functionName.replaceAll("'", "''");
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const found = execFileSync(
      'psql',
      [
        env.DB_URL,
        '-X',
        '-A',
        '-t',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `select count(*) from pg_stat_activity where wait_event='PgSleep' and query ilike '%${escaped}%' and pid<>pg_backend_pid()`,
      ],
      { encoding: 'utf8' },
    ).trim();
    if (Number(found) > 0) return;
    await delay(25);
  }
  throw new Error(`Timed out waiting for ${functionName} to reach its database barrier`);
}
function openingEnvelope(productId, session = sessionId) {
  return envelope(
    'inventory.opening_balance',
    {
      openingId: randomUUID(),
      lines: [{ lineId: randomUUID(), productId, quantityThousandths: '5000' }],
    },
    { actor: owner, session },
  );
}
function saleEnvelope(product, quantityThousandths = '1000', actor = owner) {
  return envelope(
    'sale.create',
    {
      saleId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId: product.id,
          pricingMode: 'fixed',
          quantityThousandths,
          priceId: product.priceId,
          expectedLineTotalCents: '125',
        },
      ],
    },
    { actor },
  );
}

// Controlled sale-first: the sale holds FOR SHARE through commit; opening must
// observe its movement in the separate post-lock history statement.
const saleFirstProduct = await product('Opening sale first');
const saleFirstOpeningEnv = openingEnvelope(saleFirstProduct.id);
const saleFirst = await controlledRace(
  saleEnvelope(saleFirstProduct),
  [saleFirstProduct.id],
  'share',
  () => rpc(owner.token, 'inventory_opening_balance', { p_envelope: saleFirstOpeningEnv }),
);
// Sprint 11.4: a Sale that reads an uninitialized product is rejected; it never initializes it.
// The opening then records after the Sale releases its lock.
assert.equal(saleFirst.held.code, 'inventory_not_initialized');
assert.equal(saleFirst.competing.code, 'opening_recorded');
assert.equal(
  (await movementsOfType(saleFirstProduct.id, 'sale')).length,
  0,
  'rejected first Sale leaves no sale movement',
);
assert.equal(
  (await movementsOfType(saleFirstProduct.id, 'opening_balance')).length,
  1,
  'the opening alone initializes the product',
);

// Controlled opening-first: sale waits for FOR UPDATE, then sees the opening.
const openingFirstProduct = await product('Opening sale opening first');
const openingFirstEnv = openingEnvelope(openingFirstProduct.id);
const openingFirst = await controlledRace(openingFirstEnv, [openingFirstProduct.id], 'update', () =>
  rpc(owner.token, 'create_sale', { p_envelope: saleEnvelope(openingFirstProduct) }),
);
assert.equal(openingFirst.held.code, 'opening_recorded');
assert.equal(openingFirst.competing.code, 'sale_recorded');
const openingFirstMoves = await movementRows(openingFirstProduct.id);
assert.deepEqual(openingFirstMoves.map((x) => x.movement_type).sort(), ['opening_balance', 'sale']);
assert.equal(
  openingFirstMoves.reduce((n, x) => n + BigInt(x.quantity_delta_thousandths), 0n),
  4000n,
);

// Receipt-first and opening-first controlled races.
const receiptFirstProduct = await product('Opening receipt first');
const receiptFirstPurchase = await recordPurchase(receiptFirstProduct.id, '10000');
const receiptFirst = await controlledRace(
  envelope('purchase.receive', makeReceipt(receiptFirstPurchase, '1000'), { actor: owner }),
  [receiptFirstProduct.id],
  'share',
  () =>
    rpc(owner.token, 'inventory_opening_balance', {
      p_envelope: openingEnvelope(receiptFirstProduct.id),
    }),
);
// Sprint 11.4: a receipt on an uninitialized product is rejected; the opening is the only initializer.
assert.equal(receiptFirst.held.code, 'inventory_not_initialized');
assert.equal(receiptFirst.competing.code, 'opening_recorded');
const openingReceiptProduct = await product('Opening receipt opening first');
const openingReceiptPurchase = await recordPurchase(openingReceiptProduct.id, '10000');
const openingReceiptFirst = await controlledRace(
  openingEnvelope(openingReceiptProduct.id),
  [openingReceiptProduct.id],
  'update',
  () =>
    rpc(owner.token, 'purchase_receive', {
      p_envelope: envelope('purchase.receive', makeReceipt(openingReceiptPurchase, '1000'), {
        actor: owner,
      }),
    }),
);
assert.equal(openingReceiptFirst.held.code, 'opening_recorded');
assert.equal(openingReceiptFirst.competing.code, 'receipt_recorded');

// Sprint 11.4: conversion input AND output must already be initialized. A conversion that finds
// either side uninitialized is rejected and never initializes it; the opening then records.
for (const role of ['input', 'output']) {
  const target = await product(`Opening conversion ${role}`);
  const peer = await product(`Opening conversion ${role} peer`);
  const conversionEnv = envelope(
    'inventory.convert',
    {
      conversionId: randomUUID(),
      inputs: [
        {
          lineId: randomUUID(),
          productId: role === 'input' ? target.id : peer.id,
          quantityThousandths: '1000',
          declaredLossThousandths: '0',
        },
      ],
      outputs: [
        {
          lineId: randomUUID(),
          productId: role === 'output' ? target.id : peer.id,
          quantityThousandths: '1000',
        },
      ],
    },
    { actor: owner },
  );
  const race = await controlledRace(conversionEnv, [target.id, peer.id], 'share', () =>
    rpc(owner.token, 'inventory_opening_balance', { p_envelope: openingEnvelope(target.id) }),
  );
  assert.equal(race.held.code, 'inventory_not_initialized');
  assert.equal(race.competing.code, 'opening_recorded');
  assert.equal(
    (await movementsOfType(target.id, role === 'input' ? 'conversion_input' : 'conversion_output'))
      .length,
    0,
  );
}

// Opening-first conversion races cover both roles: the conversion waits for the
// opening FOR UPDATE lock, then records its physical input/output movement.
for (const role of ['input', 'output']) {
  const target = await product(`Opening first conversion ${role}`);
  const peer = await product(`Opening first conversion ${role} peer`);
  const openingEnv = openingEnvelope(target.id);
  // Both conversion sides need a canonical opening; the peer is opened before the race.
  assert.equal(
    (await call(owner.token, 'inventory_opening_balance', { p_envelope: openingEnvelope(peer.id) }))
      .code,
    'opening_recorded',
  );
  const conversionEnv = envelope(
    'inventory.convert',
    {
      conversionId: randomUUID(),
      inputs: [
        {
          lineId: randomUUID(),
          productId: role === 'input' ? target.id : peer.id,
          quantityThousandths: '1000',
          declaredLossThousandths: '0',
        },
      ],
      outputs: [
        {
          lineId: randomUUID(),
          productId: role === 'output' ? target.id : peer.id,
          quantityThousandths: '1000',
        },
      ],
    },
    { actor: owner },
  );
  const race = await controlledRace(openingEnv, [target.id], 'update', () =>
    rpc(owner.token, 'inventory_convert', { p_envelope: conversionEnv }),
  );
  assert.equal(race.held.code, 'opening_recorded');
  assert.equal(race.competing.code, 'conversion_recorded');
  const history = await movementRows(target.id);
  assert.deepEqual(
    history.map((movement) => movement.movement_type).sort(),
    role === 'input'
      ? ['conversion_input', 'opening_balance']
      : ['conversion_output', 'opening_balance'],
  );
  const openingMovement = history.find((movement) => movement.movement_type === 'opening_balance');
  const conversionMovement = history.find((movement) =>
    movement.movement_type.startsWith('conversion_'),
  );
  assert.ok(new Date(openingMovement.recorded_at) <= new Date(conversionMovement.recorded_at));
  assert.equal(
    history.reduce((sum, movement) => sum + BigInt(movement.quantity_delta_thousandths), 0n),
    role === 'input' ? 4000n : 6000n,
  );
}

// A first write-off is also a permanent bootstrap event.
const writeOffRaceProduct = await product('Opening writeoff first');
const writeOffFirst = await controlledRace(
  envelope(
    'inventory.write_off',
    {
      writeOffId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId: writeOffRaceProduct.id,
          quantityThousandths: '1000',
          reasonCode: 'lost',
        },
      ],
    },
    { actor: owner },
  ),
  [writeOffRaceProduct.id],
  'share',
  () =>
    rpc(owner.token, 'inventory_opening_balance', {
      p_envelope: openingEnvelope(writeOffRaceProduct.id),
    }),
);
// Sprint 11.4: a write-off on an uninitialized product is rejected; the opening is the only initializer.
assert.equal(writeOffFirst.held.code, 'inventory_not_initialized');
assert.equal(writeOffFirst.competing.code, 'opening_recorded');

// Two openings and reversed multi-product payload order must serialize safely.
const twoOpeningProduct = await product('Two opening race');
const twoOpenings = await Promise.all([
  rpc(owner.token, 'inventory_opening_balance', {
    p_envelope: openingEnvelope(twoOpeningProduct.id),
  }),
  rpc(owner.token, 'inventory_opening_balance', {
    p_envelope: openingEnvelope(twoOpeningProduct.id),
  }),
]);
assert.ok(
  twoOpenings.every((x) => x.response.status === 200),
  JSON.stringify(twoOpenings.map((x) => x.body)),
);
const twoOpeningResults = twoOpenings.map((x) => (Array.isArray(x.body) ? x.body[0] : x.body));
assert.equal(twoOpeningResults.filter((x) => x.code === 'opening_recorded').length, 1);
assert.equal(twoOpeningResults.filter((x) => x.code === 'opening_already_initialized').length, 1);
assert.equal(
  (await movementRows(twoOpeningProduct.id)).filter((x) => x.movement_type === 'opening_balance')
    .length,
  1,
);

const reverseA = await initializedProduct('Reverse lock A');
const reverseB = await initializedProduct('Reverse lock B');
const reversedOpening = envelope(
  'inventory.opening_balance',
  {
    openingId: randomUUID(),
    lines: [reverseB, reverseA].map((x) => ({
      lineId: randomUUID(),
      productId: x.id,
      quantityThousandths: '5000',
    })),
  },
  { actor: owner },
);
const reversedSale = envelope(
  'sale.create',
  {
    saleId: randomUUID(),
    lines: [reverseA, reverseB].map((x) => ({
      lineId: randomUUID(),
      productId: x.id,
      pricingMode: 'fixed',
      quantityThousandths: '1000',
      priceId: x.priceId,
      expectedLineTotalCents: '125',
    })),
  },
  { actor: owner },
);
const reverseRace = await Promise.all([
  rpc(owner.token, 'inventory_opening_balance', { p_envelope: reversedOpening }),
  rpc(owner.token, 'create_sale', { p_envelope: reversedSale }),
]);
assert.ok(
  reverseRace.every((x) => x.response.status === 200),
  JSON.stringify(reverseRace.map((x) => x.body)),
);
const reverseResults = reverseRace.map((x) => (Array.isArray(x.body) ? x.body[0] : x.body));
assert.equal(reverseResults.filter((x) => x.code === 'sale_recorded').length, 1);
assert.equal(
  reverseResults.filter((x) => ['opening_recorded', 'opening_already_initialized'].includes(x.code))
    .length,
  1,
);

// Twenty unforced first-writer races accept only a serial order with no late opening.
for (let i = 0; i < 20; i += 1) {
  const p = await product(`Unforced opening stress ${i}`);
  const opening = openingEnvelope(p.id);
  const writeOffEnv = envelope(
    'inventory.write_off',
    {
      writeOffId: randomUUID(),
      lines: [
        { lineId: randomUUID(), productId: p.id, quantityThousandths: '1000', reasonCode: 'lost' },
      ],
    },
    { actor: owner },
  );
  const results = await Promise.all([
    rpc(owner.token, 'inventory_opening_balance', { p_envelope: opening }),
    rpc(owner.token, 'inventory_write_off', { p_envelope: writeOffEnv }),
  ]);
  assert.ok(
    results.every((x) => x.response.status === 200),
    JSON.stringify(results.map((x) => x.body)),
  );
  const [openBody, offBody] = results.map((x) => (Array.isArray(x.body) ? x.body[0] : x.body));
  // The opening always records (nothing initialized the product earlier). The write-off either
  // follows the committed opening, or was rejected because it read the product uninitialized.
  assert.equal(openBody.code, 'opening_recorded');
  assert.ok(['write_off_recorded', 'inventory_not_initialized'].includes(offBody.code));
  const history = await movementRows(p.id);
  const openMove = history.find((x) => x.movement_type === 'opening_balance');
  const offMove = history.find((x) => x.movement_type === 'write_off');
  if (offBody.code === 'write_off_recorded') {
    assert.ok(offMove);
    assert.ok(new Date(openMove.recorded_at).getTime() <= new Date(offMove.recorded_at).getTime());
  } else {
    assert.equal(offMove, undefined, 'rejected first write-off leaves no movement');
  }
}

// Competing operation IDs for one conversion ID produce one complete winner.
const conversionRaceInput = await initializedProduct('Conversion ID race input');
const conversionRaceOutput = await initializedProduct('Conversion ID race output');
const racedConversionId = randomUUID();
const racedInputLine = randomUUID();
const racedOutputLine = randomUUID();
const conversionRace = await Promise.all(
  Array.from({ length: 10 }, () =>
    call(owner.token, 'inventory_convert', {
      p_envelope: envelope('inventory.convert', {
        conversionId: racedConversionId,
        inputs: [
          {
            lineId: racedInputLine,
            productId: conversionRaceInput.id,
            quantityThousandths: '1000',
            declaredLossThousandths: '0',
          },
        ],
        outputs: [
          {
            lineId: racedOutputLine,
            productId: conversionRaceOutput.id,
            quantityThousandths: '1000',
          },
        ],
      }),
    }),
  ),
);
assert.equal(conversionRace.filter((x) => x.code === 'conversion_recorded').length, 1);
assert.equal(
  conversionRace.filter((x) => x.state === 'rejected' && x.code === 'entity_id_conflict').length,
  9,
);
assert.equal(
  (await rows('inventory_conversions', `shop_id=eq.${shopId}&id=eq.${racedConversionId}&select=id`))
    .length,
  1,
);
assert.equal(
  (
    await rows(
      'conversion_lines',
      `shop_id=eq.${shopId}&conversion_id=eq.${racedConversionId}&select=id`,
    )
  ).length,
  2,
);
assert.equal((await movementRows(conversionRaceInput.id)).length, 1);
assert.equal((await movementRows(conversionRaceOutput.id)).length, 1);

async function assertOperationRolledBack(operationId) {
  assert.equal(
    (
      await rows(
        'operations',
        `shop_id=eq.${shopId}&operation_id=eq.${operationId}&select=operation_id`,
      )
    ).length,
    0,
  );
  assert.equal(
    (
      await rows(
        'operation_payloads',
        `shop_id=eq.${shopId}&operation_id=eq.${operationId}&select=operation_id`,
      )
    ).length,
    0,
  );
}
async function faulted(env, fault, token) {
  const result = await rpc(token, 'submit_inventory_with_local_fault', {
    p_envelope: env,
    p_fault: fault,
  });
  assert.notEqual(
    result.response.status,
    200,
    `fault ${fault} unexpectedly committed: ${JSON.stringify(result.body)}`,
  );
  await assertOperationRolledBack(env.operationId);
  return result;
}
const unexpectedUniqueInput = await initializedProduct('Unique fault conversion input');
const unexpectedUniqueOutput = await initializedProduct('Unique fault conversion output');
const unexpectedUniqueEnv = envelope(
  'inventory.convert',
  {
    conversionId: randomUUID(),
    inputs: [
      {
        lineId: randomUUID(),
        productId: unexpectedUniqueInput.id,
        quantityThousandths: '1000',
        declaredLossThousandths: '0',
      },
    ],
    outputs: [
      {
        lineId: randomUUID(),
        productId: unexpectedUniqueOutput.id,
        quantityThousandths: '1000',
      },
    ],
  },
  { actor: owner },
);
const unexpectedUnique = await faulted(unexpectedUniqueEnv, 'unique_violation', owner.token);
assert.equal(
  unexpectedUnique.body.code,
  '23505',
  'unmapped internal unique violation remains a database error, not entity_id_conflict',
);

// Movement, finish, and deferred faults roll back the operation payload and all
// source/movement rows; each original operation ID remains retryable.
const faultSaleProduct = await initializedProduct('Sale movement fault');
const faultSaleEnv = saleEnvelope(faultSaleProduct);
await faulted(faultSaleEnv, 'movement_insert', owner.token);
assert.equal(
  (await rows('sales', `shop_id=eq.${shopId}&id=eq.${faultSaleEnv.payload.saleId}&select=id`))
    .length,
  0,
);
assert.equal(
  (
    await rows(
      'sale_lines',
      `shop_id=eq.${shopId}&sale_id=eq.${faultSaleEnv.payload.saleId}&select=id`,
    )
  ).length,
  0,
);
assert.equal((await movementRows(faultSaleProduct.id)).length, 0);
assert.equal(
  (await call(owner.token, 'create_sale', { p_envelope: faultSaleEnv })).code,
  'sale_recorded',
);

const faultReceiptProduct = await initializedProduct('Receipt movement fault');
const faultReceiptPurchase = await recordPurchase(faultReceiptProduct.id, '10000');
const faultReceiptPayload = makeReceipt(faultReceiptPurchase, '2000');
const faultReceiptEnv = envelope('purchase.receive', faultReceiptPayload, { actor: owner });
await faulted(faultReceiptEnv, 'movement_insert', owner.token);
assert.equal(
  (await rows('receipts', `shop_id=eq.${shopId}&id=eq.${faultReceiptPayload.receiptId}&select=id`))
    .length,
  0,
);
assert.equal(
  (
    await rows(
      'receipt_lines',
      `shop_id=eq.${shopId}&receipt_id=eq.${faultReceiptPayload.receiptId}&select=id`,
    )
  ).length,
  0,
);
assert.equal((await movementRows(faultReceiptProduct.id)).length, 0);
assert.equal(
  (await call(owner.token, 'purchase_receive', { p_envelope: faultReceiptEnv })).code,
  'receipt_recorded',
);

const faultEmergencyProduct = await initializedProduct(
  'Emergency movement fault',
  'each',
  'not_for_sale',
);
const faultEmergencyPayload = {
  purchaseId: randomUUID(),
  receiptId: randomUUID(),
  supplierName: 'Fault Test Supply',
  lines: [
    {
      purchaseLineId: randomUUID(),
      receiptLineId: randomUUID(),
      productId: faultEmergencyProduct.id,
      quantityThousandths: '1000',
      lineCostCents: null,
    },
  ],
};
const faultEmergencyEnv = envelope('purchase.record_emergency', faultEmergencyPayload, {
  actor: owner,
});
await faulted(faultEmergencyEnv, 'movement_insert', owner.token);
assert.equal(
  (
    await rows(
      'purchases',
      `shop_id=eq.${shopId}&id=eq.${faultEmergencyPayload.purchaseId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (
    await rows(
      'receipts',
      `shop_id=eq.${shopId}&id=eq.${faultEmergencyPayload.receiptId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (
    await rows(
      'purchase_lines',
      `shop_id=eq.${shopId}&purchase_id=eq.${faultEmergencyPayload.purchaseId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (
    await rows(
      'purchase_line_costs',
      `shop_id=eq.${shopId}&purchase_line_id=eq.${faultEmergencyPayload.lines[0].purchaseLineId}&select=purchase_line_id`,
    )
  ).length,
  0,
);
assert.equal((await movementRows(faultEmergencyProduct.id)).length, 0);
assert.equal(
  (await call(owner.token, 'purchase_record_emergency', { p_envelope: faultEmergencyEnv })).code,
  'emergency_purchase_recorded',
);

const faultConversionInput = await initializedProduct('Conversion movement fault input');
const faultConversionOutput = await initializedProduct('Conversion movement fault output');
const faultConversionPayload = {
  conversionId: randomUUID(),
  inputs: [
    {
      lineId: randomUUID(),
      productId: faultConversionInput.id,
      quantityThousandths: '1000',
      declaredLossThousandths: '0',
    },
  ],
  outputs: [
    { lineId: randomUUID(), productId: faultConversionOutput.id, quantityThousandths: '1000' },
  ],
};
const faultConversionEnv = envelope('inventory.convert', faultConversionPayload, { actor: owner });
await faulted(faultConversionEnv, 'movement_insert', owner.token);
assert.equal(
  (
    await rows(
      'inventory_conversions',
      `shop_id=eq.${shopId}&id=eq.${faultConversionPayload.conversionId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (
    await rows(
      'conversion_lines',
      `shop_id=eq.${shopId}&conversion_id=eq.${faultConversionPayload.conversionId}&select=id`,
    )
  ).length,
  0,
);
assert.equal((await movementRows(faultConversionInput.id)).length, 0);
assert.equal((await movementRows(faultConversionOutput.id)).length, 0);
assert.equal(
  (await call(owner.token, 'inventory_convert', { p_envelope: faultConversionEnv })).code,
  'conversion_recorded',
);

const faultWriteOffProduct = await initializedProduct('Writeoff finish fault');
const faultWriteOffPayload = {
  writeOffId: randomUUID(),
  lines: [
    {
      lineId: randomUUID(),
      productId: faultWriteOffProduct.id,
      quantityThousandths: '1000',
      reasonCode: 'damaged',
    },
  ],
};
const faultWriteOffEnv = envelope('inventory.write_off', faultWriteOffPayload, { actor: owner });
await faulted(faultWriteOffEnv, 'finish', owner.token);
assert.equal(
  (
    await rows(
      'stock_write_offs',
      `shop_id=eq.${shopId}&id=eq.${faultWriteOffPayload.writeOffId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (
    await rows(
      'stock_write_off_lines',
      `shop_id=eq.${shopId}&write_off_id=eq.${faultWriteOffPayload.writeOffId}&select=id`,
    )
  ).length,
  0,
);
assert.equal((await movementRows(faultWriteOffProduct.id)).length, 0);
assert.equal(
  (await call(owner.token, 'inventory_write_off', { p_envelope: faultWriteOffEnv })).code,
  'write_off_recorded',
);

const faultOpeningProduct = await product('Opening movement fault');
const faultOpeningEnv = openingEnvelope(faultOpeningProduct.id);
await faulted(faultOpeningEnv, 'movement_insert', owner.token);
assert.equal(
  (
    await rows(
      'inventory_openings',
      `shop_id=eq.${shopId}&id=eq.${faultOpeningEnv.payload.openingId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (
    await rows(
      'inventory_opening_lines',
      `shop_id=eq.${shopId}&opening_id=eq.${faultOpeningEnv.payload.openingId}&select=id`,
    )
  ).length,
  0,
);
assert.equal((await movementRows(faultOpeningProduct.id)).length, 0);
const uninitialized = await rows(
  'inventory_balance_view',
  `shop_id=eq.${shopId}&product_id=eq.${faultOpeningProduct.id}&select=is_initialized,movement_count`,
  owner.token,
  false,
);
assert.equal(uninitialized[0].is_initialized, false);
assert.equal(uninitialized[0].movement_count, 0);
assert.equal(
  (await call(owner.token, 'inventory_opening_balance', { p_envelope: faultOpeningEnv })).code,
  'opening_recorded',
);

// Finish and deferred faults on receipt/conversion also roll back every effect.
const finishReceiptProduct = await initializedProduct('Receipt finish fault');
const finishReceiptPurchase = await recordPurchase(finishReceiptProduct.id, '10000');
const finishReceiptEnv = envelope('purchase.receive', makeReceipt(finishReceiptPurchase, '1000'), {
  actor: owner,
});
await faulted(finishReceiptEnv, 'finish', owner.token);
assert.equal(
  (
    await rows(
      'receipts',
      `shop_id=eq.${shopId}&id=eq.${finishReceiptEnv.payload.receiptId}&select=id`,
    )
  ).length,
  0,
);
assert.equal((await movementRows(finishReceiptProduct.id)).length, 0);
assert.equal(
  (await call(owner.token, 'purchase_receive', { p_envelope: finishReceiptEnv })).code,
  'receipt_recorded',
);

const finishConversionInput = await initializedProduct('Conversion finish fault input');
const finishConversionOutput = await initializedProduct('Conversion finish fault output');
const finishConversionPayload = {
  conversionId: randomUUID(),
  inputs: [
    {
      lineId: randomUUID(),
      productId: finishConversionInput.id,
      quantityThousandths: '1000',
      declaredLossThousandths: '0',
    },
  ],
  outputs: [
    { lineId: randomUUID(), productId: finishConversionOutput.id, quantityThousandths: '1000' },
  ],
};
const finishConversionEnv = envelope('inventory.convert', finishConversionPayload, {
  actor: owner,
});
await faulted(finishConversionEnv, 'finish', owner.token);
assert.equal(
  (
    await rows(
      'inventory_conversions',
      `shop_id=eq.${shopId}&id=eq.${finishConversionPayload.conversionId}&select=id`,
    )
  ).length,
  0,
);
assert.equal((await movementRows(finishConversionInput.id)).length, 0);
assert.equal((await movementRows(finishConversionOutput.id)).length, 0);
assert.equal(
  (await call(owner.token, 'inventory_convert', { p_envelope: finishConversionEnv })).code,
  'conversion_recorded',
);

const finishOpeningProduct = await product('Opening finish fault');
const finishOpeningEnv = openingEnvelope(finishOpeningProduct.id);
await faulted(finishOpeningEnv, 'finish', owner.token);
assert.equal(
  (
    await rows(
      'inventory_openings',
      `shop_id=eq.${shopId}&id=eq.${finishOpeningEnv.payload.openingId}&select=id`,
    )
  ).length,
  0,
);
assert.equal((await movementRows(finishOpeningProduct.id)).length, 0);
assert.equal(
  (await call(owner.token, 'inventory_opening_balance', { p_envelope: finishOpeningEnv })).code,
  'opening_recorded',
);

const deferredInput = await initializedProduct('Deferred fault input');
const deferredOutput = await initializedProduct('Deferred fault output');
const deferredPayload = {
  conversionId: randomUUID(),
  inputs: [
    {
      lineId: randomUUID(),
      productId: deferredInput.id,
      quantityThousandths: '1000',
      declaredLossThousandths: '0',
    },
  ],
  outputs: [{ lineId: randomUUID(), productId: deferredOutput.id, quantityThousandths: '1000' }],
};
const deferredEnv = envelope('inventory.convert', deferredPayload, { actor: owner });
await faulted(deferredEnv, 'deferred', owner.token);
assert.equal(
  (
    await rows(
      'inventory_conversions',
      `shop_id=eq.${shopId}&id=eq.${deferredPayload.conversionId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (
    await rows(
      'conversion_lines',
      `shop_id=eq.${shopId}&conversion_id=eq.${deferredPayload.conversionId}&select=id`,
    )
  ).length,
  0,
);
assert.equal((await movementRows(deferredInput.id)).length, 0);
assert.equal((await movementRows(deferredOutput.id)).length, 0);
assert.equal(
  (await call(owner.token, 'inventory_convert', { p_envelope: deferredEnv })).code,
  'conversion_recorded',
);

// Product activation races preserve Sprint 6 sale policy and physical receipt truth.
const activationSaleProduct = await initializedProduct('Activation sale race');
const activationSaleEnv = saleEnvelope(activationSaleProduct, '1000', worker);
const activationSaleRace = await Promise.all([
  rpc(owner.token, 'set_product_active', {
    p_product_id: activationSaleProduct.id,
    p_is_active: false,
  }),
  rpc(worker.token, 'create_sale', { p_envelope: activationSaleEnv }),
]);
assert.equal(
  activationSaleRace[0].response.status,
  200,
  JSON.stringify(activationSaleRace[0].body),
);
assert.equal(
  activationSaleRace[1].response.status,
  200,
  JSON.stringify(activationSaleRace[1].body),
);
const activationSaleResult = Array.isArray(activationSaleRace[1].body)
  ? activationSaleRace[1].body[0]
  : activationSaleRace[1].body;
assert.ok(['sale_recorded', 'product_inactive'].includes(activationSaleResult.code));
const activationSaleLines = await rows(
  'sale_lines',
  `shop_id=eq.${shopId}&sale_id=eq.${activationSaleEnv.payload.saleId}&select=id`,
);
if (activationSaleResult.code === 'sale_recorded') {
  assert.equal(activationSaleLines.length, 1);
  assert.equal((await movementRows(activationSaleProduct.id)).length, 1);
} else {
  assert.equal(activationSaleLines.length, 0);
  assert.equal((await movementRows(activationSaleProduct.id)).length, 0);
}

const activationReceiptProduct = await initializedProduct(
  'Activation receipt race',
  'each',
  'not_for_sale',
);
const activationReceiptPurchase = await recordPurchase(activationReceiptProduct.id, '10000');
const activationReceiptEnv = envelope(
  'purchase.receive',
  makeReceipt(activationReceiptPurchase, '1000'),
);
const activationReceiptRace = await Promise.all([
  rpc(owner.token, 'set_product_active', {
    p_product_id: activationReceiptProduct.id,
    p_is_active: false,
  }),
  rpc(worker.token, 'purchase_receive', { p_envelope: activationReceiptEnv }),
]);
assert.equal(activationReceiptRace[0].response.status, 200);
assert.equal(
  activationReceiptRace[1].response.status,
  200,
  JSON.stringify(activationReceiptRace[1].body),
);
assert.equal(activationReceiptRace[1].body.code, 'receipt_recorded');
assert.equal((await movementRows(activationReceiptProduct.id)).length, 1);

// Inventory-only products stay out of sale catalogue reads but work in inventory operations.
const workerCatalogueOnly = await request(
  `/rest/v1/shop_catalogue_current?shop_id=eq.${shopId}&product_id=eq.${inventoryOnly.id}&select=product_id`,
  { token: worker.token },
);
assert.equal(workerCatalogueOnly.response.status, 200);
assert.deepEqual(workerCatalogueOnly.body, []);
const workerInventoryItem = await request(
  `/rest/v1/inventory_item_view?shop_id=eq.${shopId}&id=eq.${inventoryOnly.id}&select=id,is_active,is_sellable`,
  { token: worker.token },
);
assert.equal(workerInventoryItem.response.status, 200);
assert.deepEqual(workerInventoryItem.body, [
  { id: inventoryOnly.id, is_active: true, is_sellable: false },
]);
assert.equal(
  (await rows('product_prices', `shop_id=eq.${shopId}&product_id=eq.${inventoryOnly.id}&select=id`))
    .length,
  0,
);
const invalidPrice = await rpc(owner.token, 'set_product_price', {
  p_price_id: randomUUID(),
  p_product_id: inventoryOnly.id,
  p_price_cents: 100,
});
assert.ok(invalidPrice.response.status >= 400);
const invalidDigitalInventoryOnly = await rpc(owner.token, 'create_product', {
  p_product_id: randomUUID(),
  p_shop_id: shopId,
  p_name: `Digital no-sale ${nonce}`,
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'not_for_sale',
  p_price_id: null,
  p_price_cents: null,
});
assert.ok(invalidDigitalInventoryOnly.response.status >= 400);
const nfsPurchase = await recordPurchase(inventoryOnly.id, '10000');
const nfsReceipt = envelope('purchase.receive', makeReceipt(nfsPurchase, '1000'));
assert.equal((await receiptResult(nfsReceipt)).code, 'receipt_recorded');
const nfsConversionOutput = await initializedProduct(
  'Inventory only conversion output',
  'each',
  'not_for_sale',
);
assert.equal(
  (
    await call(owner.token, 'inventory_convert', {
      p_envelope: envelope('inventory.convert', {
        conversionId: randomUUID(),
        inputs: [
          {
            lineId: randomUUID(),
            productId: saleProduct.id,
            quantityThousandths: '1000',
            declaredLossThousandths: '0',
          },
        ],
        outputs: [
          { lineId: randomUUID(), productId: nfsConversionOutput.id, quantityThousandths: '1000' },
        ],
      }),
    })
  ).code,
  'conversion_recorded',
);
const nfsConversionInput = await initializedProduct(
  'Inventory only conversion input',
  'each',
  'not_for_sale',
);
assert.equal(
  (
    await call(owner.token, 'inventory_convert', {
      p_envelope: envelope('inventory.convert', {
        conversionId: randomUUID(),
        inputs: [
          {
            lineId: randomUUID(),
            productId: nfsConversionInput.id,
            quantityThousandths: '1000',
            declaredLossThousandths: '0',
          },
        ],
        outputs: [{ lineId: randomUUID(), productId: saleProduct.id, quantityThousandths: '1000' }],
      }),
    })
  ).code,
  'conversion_recorded',
);
const nfsWriteoff = await initializedProduct('Inventory only writeoff', 'each', 'not_for_sale');
assert.equal(
  (
    await call(owner.token, 'inventory_write_off', {
      p_envelope: envelope('inventory.write_off', {
        writeOffId: randomUUID(),
        lines: [
          {
            lineId: randomUUID(),
            productId: nfsWriteoff.id,
            quantityThousandths: '1000',
            reasonCode: 'expired',
          },
        ],
      }),
    })
  ).code,
  'write_off_recorded',
);
const nfsOpening = await product('Inventory only opening', 'each', 'not_for_sale');
assert.equal(
  (
    await call(owner.token, 'inventory_opening_balance', {
      p_envelope: openingEnvelope(nfsOpening.id),
    })
  ).code,
  'opening_recorded',
);

// Any earlier movement type permanently blocks bootstrap opening.
for (const initialized of [
  saleProduct,
  replayProduct,
  conversionRaceInput,
  conversionRaceOutput,
  writeOffProduct,
  openingProduct,
  inventoryOnly,
]) {
  // Every listed product is initialized (opening or zero opening); a second opening is refused.
  assert.equal(
    (
      await call(owner.token, 'inventory_opening_balance', {
        p_envelope: openingEnvelope(initialized.id),
      })
    ).code,
    'opening_already_initialized',
  );
}

// Exact fractional balance aggregation and fulfilment are transported as integer-thousandths text.
const fractional = await product('Fractional ledger', 'litre', 'not_for_sale');
const fractionalOpening = envelope(
  'inventory.opening_balance',
  {
    openingId: randomUUID(),
    lines: [{ lineId: randomUUID(), productId: fractional.id, quantityThousandths: '1500' }],
  },
  { actor: owner },
);
assert.equal(
  (await call(owner.token, 'inventory_opening_balance', { p_envelope: fractionalOpening })).code,
  'opening_recorded',
);
for (const [loss, outputProduct] of [
  ['333', await initializedProduct('Fractional out 333', 'litre')],
  ['167', await initializedProduct('Fractional out 167', 'litre')],
]) {
  assert.equal(
    (
      await call(owner.token, 'inventory_convert', {
        p_envelope: envelope('inventory.convert', {
          conversionId: randomUUID(),
          inputs: [
            {
              lineId: randomUUID(),
              productId: fractional.id,
              quantityThousandths: loss,
              declaredLossThousandths: '0',
            },
          ],
          outputs: [
            { lineId: randomUUID(), productId: outputProduct.id, quantityThousandths: loss },
          ],
        }),
      })
    ).code,
    'conversion_recorded',
  );
}
const fractionalPurchase = await recordPurchase(fractional.id, '250');
assert.equal(
  (await receiptResult(envelope('purchase.receive', makeReceipt(fractionalPurchase, '250')))).code,
  'receipt_recorded',
);
const fractionalBalance = await rows(
  'inventory_balance_view',
  `shop_id=eq.${shopId}&product_id=eq.${fractional.id}&select=expected_quantity_thousandths,movement_count,is_negative,is_initialized`,
  owner.token,
  false,
);
assert.deepEqual(fractionalBalance[0], {
  expected_quantity_thousandths: '1250',
  movement_count: 4,
  is_negative: false,
  is_initialized: true,
});
const fulfilment100 = await recordPurchase(saleProduct.id, '100000');
for (const qty of ['80000', '20000']) {
  assert.equal(
    (await receiptResult(envelope('purchase.receive', makeReceipt(fulfilment100, qty)))).code,
    'receipt_recorded',
  );
}
// Fully received: any further quantity is rejected whole, never recorded as over-receipt.
assert.equal(
  (await receiptResult(envelope('purchase.receive', makeReceipt(fulfilment100, '5000')))).code,
  'quantity_exceeds_remaining',
);
const exactFulfilment = await rows(
  'purchase_line_fulfilment_view',
  `shop_id=eq.${shopId}&purchase_line_id=eq.${fulfilment100.lineId}&select=purchased_thousandths,received_thousandths,outstanding_thousandths,over_received_thousandths`,
);
assert.deepEqual(exactFulfilment[0], {
  purchased_thousandths: '100000',
  received_thousandths: '100000',
  outstanding_thousandths: '0',
  over_received_thousandths: '0',
});

// Foreign-shop and nonexistent identifiers are indistinguishable to typed RPC callers.
const foreignOwner = await newUser('inventory-foreign-owner');
const foreignShopId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: foreignShopId, name: `Foreign synthetic ${nonce}` }))
    .response.status,
  201,
);
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: foreignShopId,
      user_id: foreignOwner.id,
      role: 'owner',
    })
  ).response.status,
  201,
);
const foreignSessionId = randomUUID();
await call(foreignOwner.token, 'open_shop_session', {
  p_session_id: foreignSessionId,
  p_shop_id: foreignShopId,
});
await call(foreignOwner.token, 'activate_shop_session', { p_session_id: foreignSessionId });
const foreignSupplierId = randomUUID();
seedHistoricalSupplier(sql, {
  shopId: foreignShopId,
  supplierId: foreignSupplierId,
  name: 'Foreign Synthetic Supplier',
  actorId: foreignOwner.id,
});
async function supplierMutationProbe(rpcName, supplierRef) {
  const result = await rpc(owner.token, rpcName, {
    p_supplier_id: supplierRef,
    ...(rpcName === 'rename_supplier' ? { p_name: 'Oracle Probe Name' } : { p_is_active: false }),
  });
  return { status: result.response.status, body: result.body };
}
for (const rpcName of ['rename_supplier', 'set_supplier_active']) {
  assert.deepEqual(
    await supplierMutationProbe(rpcName, foreignSupplierId),
    await supplierMutationProbe(rpcName, randomUUID()),
    `${rpcName} does not distinguish a foreign supplier from an unknown UUID`,
  );
}
const foreignProductId = randomUUID();
const foreignPriceId = randomUUID();
await call(foreignOwner.token, 'create_product', {
  p_product_id: foreignProductId,
  p_shop_id: foreignShopId,
  p_name: 'Foreign synthetic product',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: foreignPriceId,
  p_price_cents: 100,
});
const foreignEnvelope = (operationType, payload) => ({
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType,
  payloadVersion: 1,
  shopId: foreignShopId,
  actorId: foreignOwner.id,
  deviceId,
  localSequence: ++seq,
  shopSessionId: foreignSessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload,
});
const foreignPurchaseId = randomUUID();
const foreignPurchaseLineId = randomUUID();
const foreignPurchaseEnv = foreignEnvelope('purchase.record', {
  purchaseId: foreignPurchaseId,
  supplierId: foreignSupplierId,
  purchaseDate: '2026-10-06',
  lines: [
    {
      lineId: foreignPurchaseLineId,
      productId: foreignProductId,
      quantityThousandths: '1000',
      lineCostCents: '100',
    },
  ],
});
seedHistoricalPurchase(sql, {
  shopId: foreignShopId,
  supplierId: foreignSupplierId,
  supplierName: 'Foreign Synthetic Supplier',
  actor: foreignOwner,
  sessionId: foreignSessionId,
  operation: foreignPurchaseEnv,
  purchaseId: foreignPurchaseId,
  purchaseDate: '2026-10-06',
  lines: [
    {
      lineId: foreignPurchaseLineId,
      productId: foreignProductId,
      quantityThousandths: '1000',
      lineCostCents: '100',
    },
  ],
});
const foreignOwnCosts = await request(
  `/rest/v1/purchase_line_cost_view?shop_id=eq.${foreignShopId}&purchase_line_id=eq.${foreignPurchaseLineId}&select=purchase_line_id,line_cost_cents`,
  { token: foreignOwner.token },
);
assert.equal(foreignOwnCosts.response.status, 200);
assert.equal(foreignOwnCosts.body.length, 1, 'foreign Owner can read their own cost row');
const foreignOwnerLocalCosts = await request(
  `/rest/v1/purchase_line_cost_view?shop_id=eq.${shopId}&purchase_line_id=eq.${purchaseLineId}&select=purchase_line_id,line_cost_cents`,
  { token: foreignOwner.token },
);
assert.equal(foreignOwnerLocalCosts.response.status, 200);
assert.deepEqual(foreignOwnerLocalCosts.body, [], 'foreign Owner sees zero cost rows across shops');
async function rejectedPurchaseRecord(supplierRef, productRef) {
  const result = await call(owner.token, 'purchase_record', {
    p_envelope: envelope(
      'purchase.record',
      {
        purchaseId: randomUUID(),
        supplierId: supplierRef,
        purchaseDate: '2026-10-06',
        lines: [
          {
            lineId: randomUUID(),
            productId: productRef,
            quantityThousandths: '1000',
            lineCostCents: '100',
          },
        ],
      },
      { actor: owner },
    ),
  });
  return { state: result.state, code: result.code, entity_refs: result.entity_refs };
}
assert.deepEqual(
  await rejectedPurchaseRecord(foreignSupplierId, saleProduct.id),
  await rejectedPurchaseRecord(randomUUID(), saleProduct.id),
);
assert.deepEqual(
  await rejectedPurchaseRecord(supplierId, foreignProductId),
  await rejectedPurchaseRecord(supplierId, randomUUID()),
);
const localAntiOraclePurchase = await recordPurchase(saleProduct.id, '1000');
async function rejectedReceiptSource(purchaseRef, lineRef) {
  const result = await call(worker.token, 'purchase_receive', {
    p_envelope: envelope('purchase.receive', {
      receiptId: randomUUID(),
      purchaseId: purchaseRef,
      lines: [
        { receiptLineId: randomUUID(), purchaseLineId: lineRef, quantityThousandths: '1000' },
      ],
    }),
  });
  return { state: result.state, code: result.code, entity_refs: result.entity_refs };
}
assert.deepEqual(
  await rejectedReceiptSource(foreignPurchaseId, foreignPurchaseLineId),
  await rejectedReceiptSource(randomUUID(), randomUUID()),
);
assert.deepEqual(
  await rejectedReceiptSource(localAntiOraclePurchase.purchaseId, foreignPurchaseLineId),
  await rejectedReceiptSource(localAntiOraclePurchase.purchaseId, randomUUID()),
);

// Real PostgREST mutation attempts against every new fact table are denied for
// Owner, Worker, anon, and service_role. Trusted typed RPCs remain the write path.
const guardedTables = [
  ['suppliers', 'id'],
  ['purchases', 'id'],
  ['purchase_lines', 'id'],
  ['purchase_line_costs', 'purchase_line_id'],
  ['receipts', 'id'],
  ['receipt_lines', 'id'],
  ['inventory_movements', 'id'],
  ['inventory_conversions', 'id'],
  ['conversion_lines', 'id'],
  ['stock_write_offs', 'id'],
  ['stock_write_off_lines', 'id'],
  ['inventory_openings', 'id'],
  ['inventory_opening_lines', 'id'],
];
for (const [table, key] of guardedTables) {
  const existing = await rows(table, `shop_id=eq.${shopId}&select=${key}&limit=1`);
  assert.ok(existing.length, `${table} has a synthetic row for mutation denial proof`);
  const keyValue = existing[0][key];
  const path = `/rest/v1/${table}`;
  const identityFilter = `?shop_id=eq.${shopId}&${key}=eq.${keyValue}`;
  for (const [label, token, service] of [
    ['owner', owner.token, false],
    ['worker', worker.token, false],
    ['anon', anonKey, false],
    ['service_role', serviceKey, true],
  ]) {
    const insert = await request(path, {
      token,
      service,
      method: 'POST',
      body: { shop_id: shopId },
    });
    const update = await request(`${path}${identityFilter}`, {
      token,
      service,
      method: 'PATCH',
      body: { [key]: keyValue },
    });
    const remove = await request(`${path}${identityFilter}`, { token, service, method: 'DELETE' });
    assert.ok(insert.response.status >= 400, `${label} INSERT denied on ${table}`);
    assert.ok(update.response.status >= 400, `${label} UPDATE denied on ${table}`);
    assert.ok(remove.response.status >= 400, `${label} DELETE denied on ${table}`);
  }
}

// Exercise active-session requirements through real typed RPCs as the session moves
// through CLOSING, CLOSED, OPEN, and ACTIVE. The existing Sprint 5 kernel is untouched.
async function transition(name, id) {
  const result = await rpc(owner.token, name, { p_session_id: id });
  assert.equal(result.response.status, 200, `${name}: ${JSON.stringify(result.body)}`);
}
async function expectSessionCode(operationType, rpcName, payload, actor, session, code) {
  const result = await call(actor.token, rpcName, {
    p_envelope: envelope(operationType, payload, { actor, session }),
  });
  assert.equal(
    result.state,
    'needs_attention',
    `${operationType}/${session}: ${JSON.stringify(result)}`,
  );
  assert.equal(result.code, code);
}
function freshEmergencyPayload(productId) {
  return {
    purchaseId: randomUUID(),
    receiptId: randomUUID(),
    supplierName: 'Session Test Supplier',
    lines: [
      {
        purchaseLineId: randomUUID(),
        receiptLineId: randomUUID(),
        productId,
        quantityThousandths: '1000',
        lineCostCents: null,
      },
    ],
  };
}
function freshConversionPayload(inputId, outputId) {
  return {
    conversionId: randomUUID(),
    inputs: [
      {
        lineId: randomUUID(),
        productId: inputId,
        quantityThousandths: '1000',
        declaredLossThousandths: '0',
      },
    ],
    outputs: [{ lineId: randomUUID(), productId: outputId, quantityThousandths: '1000' }],
  };
}
async function expectInactiveSessionMatrix(
  targetSession,
  expectedCode,
  blockOpening = false,
  closingProducts = null,
) {
  const receivePurchase = await recordPurchase(saleProduct.id, '1000', randomUUID(), targetSession);
  await expectSessionCode(
    'purchase.receive',
    'purchase_receive',
    makeReceipt(receivePurchase, '1000'),
    worker,
    targetSession,
    expectedCode,
  );
  await expectSessionCode(
    'purchase.record_emergency',
    'purchase_record_emergency',
    freshEmergencyPayload(inventoryOnly.id),
    worker,
    targetSession,
    expectedCode,
  );
  const inProduct =
    closingProducts?.inProduct ?? (await product(`Session conversion input ${randomUUID()}`));
  const outProduct =
    closingProducts?.outProduct ?? (await product(`Session conversion output ${randomUUID()}`));
  await expectSessionCode(
    'inventory.convert',
    'inventory_convert',
    freshConversionPayload(inProduct.id, outProduct.id),
    owner,
    targetSession,
    expectedCode,
  );
  const woProduct =
    closingProducts?.woProduct ?? (await product(`Session writeoff ${randomUUID()}`));
  await expectSessionCode(
    'inventory.write_off',
    'inventory_write_off',
    {
      writeOffId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId: woProduct.id,
          quantityThousandths: '1000',
          reasonCode: 'lost',
        },
      ],
    },
    owner,
    targetSession,
    expectedCode,
  );
  if (blockOpening) {
    const openProduct =
      closingProducts?.openProduct ?? (await product(`Session opening ${randomUUID()}`));
    await expectSessionCode(
      'inventory.opening_balance',
      'inventory_opening_balance',
      {
        openingId: randomUUID(),
        lines: [{ lineId: randomUUID(), productId: openProduct.id, quantityThousandths: '1000' }],
      },
      owner,
      targetSession,
      expectedCode,
    );
  }
}

const closingMatrixProducts = {
  inProduct: await product(`Session conversion input ${randomUUID()}`),
  outProduct: await product(`Session conversion output ${randomUUID()}`),
  woProduct: await product(`Session writeoff ${randomUUID()}`),
  openProduct: await product(`Session opening ${randomUUID()}`),
};
await transition('begin_shop_closing', sessionId);
await expectInactiveSessionMatrix(sessionId, 'session_not_active', true, closingMatrixProducts);
await transition('resume_shop_trading', sessionId);
await transition('begin_shop_closing', sessionId);
await transition('close_shop_session', sessionId);

// Historical purchase records remain visible after close, and bootstrap opening
// may reference a CLOSED latest session. New Procurement authoring stays retired.
const closedPurchaseEnv = envelope(
  'purchase.record',
  {
    purchaseId: randomUUID(),
    supplierId,
    purchaseDate: '2026-10-06',
    lines: [
      {
        lineId: randomUUID(),
        productId: saleProduct.id,
        quantityThousandths: '1000',
        lineCostCents: '100',
      },
    ],
  },
  { actor: owner, session: sessionId },
);
seedHistoricalPurchase(sql, {
  shopId,
  supplierId,
  supplierName: 'Synthetic Supplier',
  actor: owner,
  sessionId,
  operation: closedPurchaseEnv,
  purchaseId: closedPurchaseEnv.payload.purchaseId,
  purchaseDate: closedPurchaseEnv.payload.purchaseDate,
  lines: closedPurchaseEnv.payload.lines.map((line) => ({
    lineId: line.lineId,
    productId: line.productId,
    quantityThousandths: line.quantityThousandths,
    lineCostCents: line.lineCostCents,
  })),
});
const closedOpeningProduct = await product('Closed session opening');
assert.equal(
  (
    await call(owner.token, 'inventory_opening_balance', {
      p_envelope: openingEnvelope(closedOpeningProduct.id, sessionId),
    })
  ).code,
  'opening_recorded',
);
await expectInactiveSessionMatrix(sessionId, 'session_not_active');

const openSessionId = randomUUID();
await call(owner.token, 'open_shop_session', { p_session_id: openSessionId, p_shop_id: shopId });
await expectInactiveSessionMatrix(openSessionId, 'session_not_active');
const openStateProduct = await product('Open session opening');
const openStateOpening = envelope(
  'inventory.opening_balance',
  {
    openingId: randomUUID(),
    lines: [{ lineId: randomUUID(), productId: openStateProduct.id, quantityThousandths: '1000' }],
  },
  { actor: owner, session: openSessionId },
);
assert.equal(
  (await call(owner.token, 'inventory_opening_balance', { p_envelope: openStateOpening })).code,
  'opening_recorded',
);
const openStatePurchase = envelope(
  'purchase.record',
  {
    purchaseId: randomUUID(),
    supplierId,
    purchaseDate: '2026-10-06',
    lines: [
      {
        lineId: randomUUID(),
        productId: saleProduct.id,
        quantityThousandths: '1000',
        lineCostCents: '100',
      },
    ],
  },
  { actor: owner, session: openSessionId },
);
seedHistoricalPurchase(sql, {
  shopId,
  supplierId,
  supplierName: 'Synthetic Supplier',
  actor: owner,
  sessionId: openSessionId,
  operation: openStatePurchase,
  purchaseId: openStatePurchase.payload.purchaseId,
  purchaseDate: openStatePurchase.payload.purchaseDate,
  lines: openStatePurchase.payload.lines.map((line) => ({
    lineId: line.lineId,
    productId: line.productId,
    quantityThousandths: line.quantityThousandths,
    lineCostCents: line.lineCostCents,
  })),
});
const stalePurchase = structuredClone(openStatePurchase);
stalePurchase.operationId = randomUUID();
stalePurchase.localSequence = ++seq;
stalePurchase.payload.purchaseId = randomUUID();
stalePurchase.payload.lines[0].lineId = randomUUID();
stalePurchase.shopSessionId = sessionId;
const stalePurchaseResult = await call(owner.token, 'purchase_record', {
  p_envelope: stalePurchase,
});
assert.equal(stalePurchaseResult.state, 'rejected');
assert.equal(stalePurchaseResult.code, 'procurement_retired');
const staleOpening = envelope(
  'inventory.opening_balance',
  {
    openingId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: (await product('Stale session opening')).id,
        quantityThousandths: '1000',
      },
    ],
  },
  { actor: owner, session: sessionId },
);
const staleOpeningResult = await call(owner.token, 'inventory_opening_balance', {
  p_envelope: staleOpening,
});
assert.equal(staleOpeningResult.state, 'needs_attention');
assert.equal(staleOpeningResult.code, 'session_not_current');
await call(owner.token, 'activate_shop_session', { p_session_id: openSessionId });
const activeSessionPurchase = await recordPurchase(
  saleProduct.id,
  '1000',
  randomUUID(),
  openSessionId,
);
assert.equal(
  (
    await receiptResult(
      envelope('purchase.receive', makeReceipt(activeSessionPurchase, '1000'), {
        session: openSessionId,
      }),
    )
  ).code,
  'receipt_recorded',
);

// A revoked member and anonymous caller cannot invoke inventory business writers.
const revokedUser = await newUser('inventory-revoked');
const membershipInsert = await admin('/rest/v1/shop_memberships', 'POST', {
  shop_id: shopId,
  user_id: revokedUser.id,
  role: 'worker',
});
assert.equal(membershipInsert.response.status, 201);
const revokedMembershipId = Array.isArray(membershipInsert.body)
  ? membershipInsert.body[0].id
  : membershipInsert.body.id;
const revokedUpdate = await admin(
  `/rest/v1/shop_memberships?id=eq.${revokedMembershipId}`,
  'PATCH',
  {
    revoked_at: new Date(Date.now() + 1_000).toISOString(),
  },
);
assert.equal(revokedUpdate.response.status, 200);
const revokedCostRows = await request(
  `/rest/v1/purchase_line_cost_view?shop_id=eq.${shopId}&purchase_line_id=eq.${purchaseLineId}&select=purchase_line_id,line_cost_cents`,
  { token: revokedUser.token },
);
assert.ok(revokedCostRows.response.status >= 400 || revokedCostRows.body.length === 0);
const revokedOpeningProduct = await product('Revoked opening target');
const revokedOps = [
  [
    'purchase.record',
    'purchase_record',
    {
      purchaseId: randomUUID(),
      supplierId,
      purchaseDate: '2026-10-06',
      lines: [
        {
          lineId: randomUUID(),
          productId: saleProduct.id,
          quantityThousandths: '1000',
          lineCostCents: '100',
        },
      ],
    },
  ],
  ['purchase.receive', 'purchase_receive', makeReceipt(activeSessionPurchase, '1000')],
  [
    'purchase.record_emergency',
    'purchase_record_emergency',
    freshEmergencyPayload(inventoryOnly.id),
  ],
  ['inventory.convert', 'inventory_convert', freshConversionPayload(saleProduct.id, output.id)],
  [
    'inventory.write_off',
    'inventory_write_off',
    {
      writeOffId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId: saleProduct.id,
          quantityThousandths: '1000',
          reasonCode: 'lost',
        },
      ],
    },
  ],
  [
    'inventory.opening_balance',
    'inventory_opening_balance',
    {
      openingId: randomUUID(),
      lines: [
        { lineId: randomUUID(), productId: revokedOpeningProduct.id, quantityThousandths: '1000' },
      ],
    },
  ],
];
for (const [type, rpcName, payload] of revokedOps) {
  const operation = envelope(type, payload, { actor: revokedUser, session: openSessionId });
  const result = await rpc(revokedUser.token, rpcName, { p_envelope: operation });
  assert.ok(
    result.response.status >= 400 || (result.body?.state && result.body.state !== 'accepted'),
    `${type} accepted for revoked member`,
  );
}
assert.ok(
  (
    await rpc(revokedUser.token, 'create_supplier', {
      p_supplier_id: randomUUID(),
      p_shop_id: shopId,
      p_name: 'Revoked supplier',
    })
  ).response.status >= 400,
);
const anonAttempt = await rpc(anonKey, 'inventory_write_off', {
  p_envelope: envelope(
    'inventory.write_off',
    {
      writeOffId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId: saleProduct.id,
          quantityThousandths: '1000',
          reasonCode: 'lost',
        },
      ],
    },
    { session: openSessionId },
  ),
});
assert.ok(anonAttempt.response.status >= 400);

// Sprint 11.4b: this path crosses real PostgREST transactions, including the deferred
// approved-decision-to-adjustment assertion at commit.
const countSessionId = openSessionId;
const countProduct = await product(`Count variance ${nonce.slice(0, 8)}`);
const zeroProduct = await product(`Count explicit zero ${nonce.slice(0, 8)}`);
const supersededByLineProduct = await product(`Superseded by newer line ${nonce.slice(0, 8)}`);
const supersededByLineAfterRaceProduct = await product(
  `Superseded by newer line after race ${nonce.slice(0, 8)}`,
);
const supersededByExclusionProduct = await product(
  `Superseded by inactive zero ${nonce.slice(0, 8)}`,
);
const multiDecisionProducts = [];
for (let index = 0; index < 6; index += 1) {
  multiDecisionProducts.push(await product(`Multi decision ${index + 1} ${nonce.slice(0, 8)}`));
}
const opening = envelope(
  'inventory.opening_balance',
  {
    openingId: randomUUID(),
    lines: [
      { lineId: randomUUID(), productId: countProduct.id, quantityThousandths: '3000' },
      { lineId: randomUUID(), productId: zeroProduct.id, quantityThousandths: '0' },
      { lineId: randomUUID(), productId: supersededByLineProduct.id, quantityThousandths: '3000' },
      {
        lineId: randomUUID(),
        productId: supersededByLineAfterRaceProduct.id,
        quantityThousandths: '3000',
      },
      {
        lineId: randomUUID(),
        productId: supersededByExclusionProduct.id,
        quantityThousandths: '3000',
      },
      ...multiDecisionProducts.map((target) => ({
        lineId: randomUUID(),
        productId: target.id,
        quantityThousandths: '0',
      })),
    ],
  },
  { actor: owner, session: countSessionId },
);
assert.equal(
  (await call(owner.token, 'inventory_opening_balance', { p_envelope: opening })).code,
  'opening_recorded',
);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: countSessionId,
  p_blind_contract: 3,
});
const countScope = await call(worker.token, 'list_count_scope', {
  p_shop_id: shopId,
  p_session_id: countSessionId,
});
const countOperation = envelope(
  'stock.count_submit',
  {
    countId: randomUUID(),
    closingAttemptSeq: countScope.blindContext.closingAttemptSeq,
    blindContext: countScope.blindContext,
    localUnsyncedPhysicalCount: 0,
    lines: countScope.products.map((item) =>
      item.productId === zeroProduct.id
        ? {
            productId: item.productId,
            unitCode: item.unitCode,
            entryMarker: 'zero_confirmed',
            countedQuantityThousandths: '0',
          }
        : {
            productId: item.productId,
            unitCode: item.unitCode,
            entryMarker: 'entered',
            countedQuantityThousandths: item.productId === countProduct.id ? '5000' : '1000',
          },
    ),
  },
  { actor: worker, session: countSessionId },
);
const countResult = await call(worker.token, 'stock_count_submit', { p_envelope: countOperation });
assert.equal(countResult.code, 'stock_count_recorded');
const countWatermark = sql(
  `select c.inventory_watermark_basis||':'||c.inventory_ledger_watermark::text||':'||(select max(m.ledger_seq)::text from public.inventory_movements m where m.shop_id=c.shop_id) from public.stock_counts c where c.shop_id='${shopId}' and c.id='${countOperation.payload.countId}'`,
);
const [watermarkBasis, watermarkValue, includedMovementMaximum] = countWatermark.split(':');
assert.equal(watermarkBasis, 'recorded', 'canonical count records proven watermark provenance');
assert.equal(
  watermarkValue,
  includedMovementMaximum,
  'count watermark equals the maximum sequenced movement in its expected-stock snapshot',
);
assert.equal(
  sql(
    `select count(*) from public.stock_count_lines l where l.shop_id='${shopId}' and l.count_id='${countOperation.payload.countId}' and l.expected_quantity is distinct from coalesce((select sum(m.quantity_delta) from public.inventory_movements m where m.shop_id=l.shop_id and m.product_id=l.product_id),0)`,
  ),
  '0',
  'count expected quantities retain the canonical full movement sum',
);
assert.throws(
  () =>
    sql(
      `update public.stock_counts set inventory_ledger_watermark=inventory_ledger_watermark+1 where shop_id='${shopId}' and id='${countOperation.payload.countId}'`,
    ),
  /stock count evidence is immutable/u,
  'direct count watermark mutation is rejected by the immutable count guard',
);
const sameCountReplay = await call(worker.token, 'stock_count_submit', {
  p_envelope: countOperation,
});
assert.equal(sameCountReplay.replayed, true, 'same count operation and payload replay durably');
const changedCountReplay = structuredClone(countOperation);
changedCountReplay.payload.lines[0].countedQuantityThousandths = '2000';
assert.equal(
  (await call(worker.token, 'stock_count_submit', { p_envelope: changedCountReplay })).code,
  'operation_id_conflict',
  'same count operation ID with a changed payload is a canonical conflict',
);
const competingCount = structuredClone(countOperation);
competingCount.operationId = randomUUID();
competingCount.deviceId = randomUUID();
competingCount.localSequence = 1;
competingCount.payload.countId = randomUUID();
assert.equal(
  (await call(worker.token, 'stock_count_submit', { p_envelope: competingCount })).code,
  'count_already_submitted',
  'a different operation cannot submit a second count for one closing attempt',
);
assert.equal(
  (
    await call(worker.token, 'get_stock_count_submit_status', {
      p_shop_id: shopId,
      p_operation_id: countOperation.operationId,
    })
  ).state,
  'accepted',
);
const postCount = await call(worker.token, 'get_stock_count_result', {
  p_shop_id: shopId,
  p_count_id: countOperation.payload.countId,
});
assert.equal(postCount.visibility, 'revealed_post_window');
assert.equal(
  postCount.lines.find((line) => line.productId === countProduct.id).differenceThousandths,
  '2000',
);
assert.equal(
  postCount.lines
    .find((line) => line.productId === countProduct.id)
    .productName.startsWith('Count variance'),
  true,
);
const ownerReadResponse = await rpc(owner.token, 'list_stock_reconciliation', {
  p_shop_id: shopId,
});
assert.equal(ownerReadResponse.response.status, 200, JSON.stringify(ownerReadResponse.body));
const ownerRead = ownerReadResponse.body;
const ownerCount = ownerRead.find((count) => count.countId === countOperation.payload.countId);
assert.equal(ownerCount.lines.find((line) => line.productId === countProduct.id).state, 'pending');
assert.equal(JSON.stringify(ownerCount).includes('actor_user_id'), false);
assert.equal(JSON.stringify(ownerCount).includes('payload'), false);
const decisionOperation = envelope(
  'stock.reconciliation_decide',
  {
    decisionId: randomUUID(),
    countId: countOperation.payload.countId,
    lines: [
      {
        decisionLineId: randomUUID(),
        countLineProductId: countProduct.id,
        decision: 'approve',
        seenDifferenceThousandths: '2000',
        reasonCode: 'count_confirmed',
      },
    ],
  },
  { actor: owner, session: countSessionId },
);
const decisionResult = await call(owner.token, 'stock_reconciliation_decide', {
  p_envelope: decisionOperation,
});
assert.equal(decisionResult.code, 'reconciliation_decided');
const decisionReplay = await call(owner.token, 'stock_reconciliation_decide', {
  p_envelope: decisionOperation,
});
assert.equal(
  decisionReplay.replayed,
  true,
  'same Owner decision operation and payload replay durably',
);
const changedDecisionReplay = structuredClone(decisionOperation);
changedDecisionReplay.payload.lines[0].reasonCode = 'other_recorded_stock';
assert.equal(
  (
    await call(owner.token, 'stock_reconciliation_decide', {
      p_envelope: changedDecisionReplay,
    })
  ).code,
  'operation_id_conflict',
  'same decision operation ID with changed metadata is a canonical conflict',
);
assert.equal(
  (
    await call(owner.token, 'get_stock_reconciliation_status', {
      p_shop_id: shopId,
      p_operation_id: decisionOperation.operationId,
    })
  ).state,
  'accepted',
);
const adjustment = await rows(
  'inventory_movements',
  `shop_id=eq.${shopId}&operation_id=eq.${decisionOperation.operationId}&movement_type=eq.count_adjustment&select=product_id,quantity_delta,reconciliation_line_id`,
);
assert.equal(adjustment.length, 1);
assert.equal(adjustment[0].product_id, countProduct.id);
assert.equal(adjustment[0].quantity_delta, 2);
await call(owner.token, 'close_shop_session', { p_session_id: countSessionId });
async function insertLateSaleProvenance(operationId, originalSession, localSequence) {
  const payload = JSON.stringify({
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: countProduct.id,
        productKind: 'physical',
        quantityThousandths: '1000',
      },
    ],
  });
  const sql = `begin; select set_config('avyl.operation_claim','${shopId}:${operationId}',true); insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state) values('${shopId}','${operationId}','sale.create',2,1,sha256(convert_to('${operationId}','UTF8')),1,'${worker.id}','worker','${deviceId}',${localSequence},'${originalSession}','2026-10-13T10:00:00+02:00','Africa/Johannesburg','claimed'); insert into public.operation_payloads(shop_id,operation_id,payload) values('${shopId}','${operationId}','${payload}'::jsonb); update public.operations set state='needs_attention',result_code='session_not_active',processed_at=clock_timestamp() where shop_id='${shopId}' and operation_id='${operationId}'; select set_config('avyl.operation_claim','',true); commit;`;
  execFileSync('psql', [env.DB_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-c', sql], { stdio: 'pipe' });
}
const representedLateOperation = randomUUID();
await insertLateSaleProvenance(representedLateOperation, countSessionId, 50000);
const representedRows = JSON.parse(
  execFileSync(
    'psql',
    [
      env.DB_URL,
      '-X',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `select coalesce(json_agg(to_jsonb(v)),'[]'::json)::text from public.stock_unresolved_physical_op_association_view v where v.shop_id='${shopId}' and v.operation_id='${representedLateOperation}' and v.count_id='${countOperation.payload.countId}'`,
    ],
    { encoding: 'utf8' },
  ).trim(),
);
assert.equal(
  representedRows.length,
  1,
  'late unresolved Sale is durably associated with the earlier count line',
);
assert.equal(
  representedRows[0].represented_by_count_adjustment,
  true,
  'approved adjustment makes the Sprint 13 overlap classification provable',
);
assert.equal(representedRows[0].derived_physical_quantity, 1);
assert.equal(representedRows[0].original_session_id, countSessionId);
assert.equal(
  Object.hasOwn(representedRows[0], 'payload'),
  false,
  'safe association view contains no raw operation payload',
);
const multiDecisionEnvelope = (products, opId = randomUUID()) =>
  envelope(
    'stock.reconciliation_decide',
    {
      decisionId: randomUUID(),
      countId: countOperation.payload.countId,
      lines: products.map((productId) => ({
        decisionLineId: randomUUID(),
        countLineProductId: productId,
        decision: 'approve',
        seenDifferenceThousandths: '1000',
        reasonCode: 'count_confirmed',
      })),
    },
    { actor: owner, session: countSessionId, operationId: opId },
  );
for (let round = 0; round < 3; round += 1) {
  const [firstProduct, secondProduct] = multiDecisionProducts.slice(round * 2, round * 2 + 2);
  const firstEnv = multiDecisionEnvelope([firstProduct.id, secondProduct.id]);
  const secondEnv = multiDecisionEnvelope([secondProduct.id, firstProduct.id]);
  const firstDecision = rpc(owner.token, 'decide_stock_reconciliation_while_holding_shop_local', {
    p_envelope: firstEnv,
    p_seconds: 1.2,
  });
  await waitForLocalFunctionSleep('decide_stock_reconciliation_while_holding_shop_local');
  const secondDecision = call(owner.token, 'stock_reconciliation_decide', {
    p_envelope: secondEnv,
  });
  await waitForLocalFunctionLock('stock_reconciliation_decide');
  const [firstResponse, secondResult] = await Promise.race([
    Promise.all([firstDecision, secondDecision]),
    delay(10000).then(() => {
      throw new Error('opposite-order reconciliation decisions deadlocked or exceeded 10 seconds');
    }),
  ]);
  assert.equal(firstResponse.response.status, 200, JSON.stringify(firstResponse.body));
  assert.equal(firstResponse.body.code, 'reconciliation_decided');
  assert.equal(secondResult.code, 'line_already_decided');
  for (const target of [firstProduct, secondProduct]) {
    const moves = await rows(
      'inventory_movements',
      `shop_id=eq.${shopId}&product_id=eq.${target.id}&movement_type=eq.count_adjustment&select=id,quantity_delta`,
    );
    assert.equal(moves.length, 1, 'opposite-order operation creates one adjustment per line');
    assert.equal(moves[0].quantity_delta, 1);
  }
}
const zeroDecision = envelope(
  'stock.reconciliation_decide',
  {
    decisionId: randomUUID(),
    countId: countOperation.payload.countId,
    lines: [
      {
        decisionLineId: randomUUID(),
        countLineProductId: zeroProduct.id,
        decision: 'approve',
        seenDifferenceThousandths: '0',
        reasonCode: 'count_confirmed',
      },
    ],
  },
  { actor: owner, session: countSessionId },
);
const zeroOutcome = await call(owner.token, 'stock_reconciliation_decide', {
  p_envelope: zeroDecision,
});
assert.equal(zeroOutcome.code, 'line_not_decidable');

// The rejected API attempt is not the DB proof: this privileged harness directly tries malformed
// source facts, forces deferred constraints, catches the integrity failure, then commits no rows.
const malformedLineId = randomUUID();
const malformedDecisionId = randomUUID();
const psqlSql = `
begin;
set constraints all immediate;
select set_config('avyl.stock_count_write','trusted',true);
do $test$
declare failed boolean := false;
begin
  begin
    insert into public.stock_reconciliation_decisions(shop_id,id,count_id,operation_id,actor_user_id,actor_membership_id)
    values('${shopId}','${malformedDecisionId}','${countOperation.payload.countId}','${zeroDecision.operationId}','${owner.id}','${owner.membershipId}');
    insert into public.stock_reconciliation_decision_lines(shop_id,id,decision_id,count_id,product_id,unit_code,difference,is_decidable,decision,approved_delta,reason_code)
    values('${shopId}','${malformedLineId}','${malformedDecisionId}','${countOperation.payload.countId}','${zeroProduct.id}','each',0,true,'approve',1,'count_confirmed');
    set constraints all immediate;
  exception when check_violation or foreign_key_violation then failed := true;
  end;
  if not failed then raise exception 'zero-difference decision line unexpectedly committed'; end if;
end $test$;
select set_config('avyl.operation_claim','${shopId}:${zeroDecision.operationId}',true);
select set_config('avyl.operation_execute','${shopId}:${zeroDecision.operationId}',true);
select set_config('avyl.inventory_write','${shopId}:${zeroDecision.operationId}',true);
do $test$
declare failed boolean := false;
begin
  begin
    insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,reconciliation_line_id,operation_id,shop_session_id,actor_user_id)
    values('${shopId}','${zeroProduct.id}','physical','each',1,'count_adjustment','${malformedLineId}','${zeroDecision.operationId}','${countSessionId}','${owner.id}');
    set constraints all immediate;
  exception when foreign_key_violation or check_violation then failed := true;
  end;
  if not failed then raise exception 'orphan zero-difference adjustment unexpectedly committed'; end if;
  if exists(select 1 from public.inventory_movements where shop_id='${shopId}' and reconciliation_line_id='${malformedLineId}') then
    raise exception 'malformed zero-difference adjustment persisted';
  end if;
end $test$;
commit;`;
execFileSync('psql', [env.DB_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-c', psqlSql], { stdio: 'pipe' });

// A newer valid count line supersedes older evidence for the same product.
// A newer inactive_zero_expected evaluation also supersedes without a line;
// arbitrary omission is not used because the totality assertion requires the
// explicit immutable evaluation. This is a later session, so the old attempt
// remains valid evidence rather than being invalidated by Owner resume.
const makeOldLineDecision = (productId) =>
  envelope(
    'stock.reconciliation_decide',
    {
      decisionId: randomUUID(),
      countId: countOperation.payload.countId,
      lines: [
        {
          decisionLineId: randomUUID(),
          countLineProductId: productId,
          decision: 'approve',
          seenDifferenceThousandths: '-2000',
          reasonCode: 'count_confirmed',
        },
      ],
    },
    { actor: owner, session: countSessionId },
  );

// Owner wins the shop lock. CLOSING waits, then the new count sees the committed adjustment.
const decisionWinnerSessionId = await startActiveRaceSession();
const decisionWinnerOperation = makeOldLineDecision(supersededByLineProduct.id);
const heldDecision = rpc(owner.token, 'decide_stock_reconciliation_while_holding_shop_local', {
  p_envelope: decisionWinnerOperation,
  p_seconds: 1.2,
});
await waitForLocalFunctionSleep('decide_stock_reconciliation_while_holding_shop_local');
const waitingClose = rpc(owner.token, 'begin_shop_closing_v2', {
  p_session_id: decisionWinnerSessionId,
  p_blind_contract: 3,
});
const [decisionWinnerResponse, decisionWinnerClose] = await Promise.all([
  heldDecision,
  waitingClose,
]);
assert.equal(
  decisionWinnerResponse.response.status,
  200,
  JSON.stringify(decisionWinnerResponse.body),
);
assert.equal(decisionWinnerResponse.body.code, 'reconciliation_decided');
assert.equal(decisionWinnerClose.response.status, 200);
const decisionWinnerExpected = await submitAllZeroCountFor(
  decisionWinnerSessionId,
  'reconciliation wins before blind-window start',
  supersededByLineProduct.id,
);
const decisionWinnerLedger = (await movementRows(supersededByLineProduct.id)).reduce(
  (sum, row) => sum + BigInt(row.quantity_delta_thousandths),
  0n,
);
assert.equal(
  exactThousandths(decisionWinnerExpected),
  decisionWinnerLedger,
  'new count Expected includes the adjustment committed before CLOSING',
);
await call(owner.token, 'close_shop_session', { p_session_id: decisionWinnerSessionId });

const supersedingSessionId = await startActiveRaceSession();
assert.equal(
  (
    await call(owner.token, 'inventory_write_off', {
      p_envelope: envelope(
        'inventory.write_off',
        {
          writeOffId: randomUUID(),
          lines: [
            {
              lineId: randomUUID(),
              productId: supersededByExclusionProduct.id,
              quantityThousandths: '3000',
              reasonCode: 'damaged',
            },
          ],
        },
        { actor: owner, session: supersedingSessionId },
      ),
    })
  ).code,
  'write_off_recorded',
);
await call(owner.token, 'set_product_active', {
  p_product_id: supersededByExclusionProduct.id,
  p_is_active: false,
});
const blindClose = rpc(owner.token, 'begin_shop_closing_while_holding_session_local', {
  p_session_id: supersedingSessionId,
  p_blind_contract: 3,
  p_seconds: 1.2,
});
await waitForLocalFunctionSleep('begin_shop_closing_while_holding_session_local');
const blockedOldDecision = await call(owner.token, 'stock_reconciliation_decide', {
  p_envelope: makeOldLineDecision(supersededByExclusionProduct.id),
});
const blindCloseResult = await blindClose;
assert.equal(blindCloseResult.response.status, 200);
assert.equal(blockedOldDecision.state, 'needs_attention');
assert.equal(
  blockedOldDecision.code,
  'reconciliation_unavailable_during_count',
  'shop-wide blind window blocks adjustment of an older closed count',
);
assert.equal(
  (await movementRows(supersededByExclusionProduct.id)).filter(
    (row) => row.movement_type === 'count_adjustment',
  ).length,
  0,
  'blind-window refusal creates no adjustment',
);
const supersedingExpected = await submitAllZeroCountFor(
  supersedingSessionId,
  'blind-window close-first count',
  supersededByExclusionProduct.id,
);
assert.equal(supersedingExpected, null, 'inactive zero product is excluded from newer line scope');
const supersedingCount = submittedCountOperations.get(supersedingSessionId);
const supersedingCountId = supersedingCount.payload.countId;
const inactiveZeroEvaluation = execFileSync(
  'psql',
  [
    env.DB_URL,
    '-X',
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `select exclusion_reason from public.stock_count_scope_exclusions where shop_id='${shopId}' and count_id='${supersedingCountId}' and product_id='${supersededByExclusionProduct.id}'`,
  ],
  { encoding: 'utf8' },
).trim();
assert.equal(
  inactiveZeroEvaluation,
  'inactive_zero_expected',
  'newer count persists the qualifying inactive-zero scope evaluation',
);
for (const productId of [supersededByLineAfterRaceProduct.id, supersededByExclusionProduct.id]) {
  const staleDecision = envelope(
    'stock.reconciliation_decide',
    {
      decisionId: randomUUID(),
      countId: countOperation.payload.countId,
      lines: [
        {
          decisionLineId: randomUUID(),
          countLineProductId: productId,
          decision: 'approve',
          seenDifferenceThousandths: '-2000',
          reasonCode: 'count_confirmed',
        },
      ],
    },
    { actor: owner, session: countSessionId },
  );
  assert.equal(
    (await call(owner.token, 'stock_reconciliation_decide', { p_envelope: staleDecision })).code,
    'line_superseded',
    'older line is superseded by a newer line or qualifying inactive-zero evaluation',
  );
  const staleAdjustments = await rows(
    'inventory_movements',
    `shop_id=eq.${shopId}&product_id=eq.${productId}&movement_type=eq.count_adjustment&select=id`,
  );
  assert.equal(staleAdjustments.length, 0, 'superseded physical evidence creates no adjustment');
}

// Two independent Worker devices race to submit the same newly closed attempt.
// The session lock gives one canonical winner; the other receives the terminal
// already-submitted result without a second header or scope evaluation.
await call(owner.token, 'resume_shop_trading', { p_session_id: supersedingSessionId });
assert.equal(
  (
    await call(worker.token, 'get_stock_count_result', {
      p_shop_id: shopId,
      p_count_id: supersedingCount.payload.countId,
    })
  ).visibility,
  'blind',
  'Owner resume invalidates the prior attempt reveal before re-close',
);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: supersedingSessionId,
  p_blind_contract: 3,
});
const staleGenerationCount = envelope(
  'stock.count_submit',
  structuredClone(supersedingCount.payload),
  { actor: worker, session: supersedingSessionId },
);
assert.equal(
  (await call(worker.token, 'stock_count_submit', { p_envelope: staleGenerationCount })).code,
  'blind_context_invalid',
  'a device holding the previous attempt context cannot submit after Owner resume and re-close',
);
const racedScope = await call(worker.token, 'list_count_scope', {
  p_shop_id: shopId,
  p_session_id: supersedingSessionId,
});
const racedCountEnvelopes = [1, 2].map((index) => {
  const candidate = envelope(
    'stock.count_submit',
    {
      countId: randomUUID(),
      closingAttemptSeq: racedScope.blindContext.closingAttemptSeq,
      blindContext: racedScope.blindContext,
      localUnsyncedPhysicalCount: 0,
      lines: racedScope.products.map((item) => ({
        productId: item.productId,
        unitCode: item.unitCode,
        entryMarker: 'zero_confirmed',
        countedQuantityThousandths: '0',
      })),
    },
    { actor: worker, session: supersedingSessionId },
  );
  candidate.deviceId = randomUUID();
  candidate.localSequence = index;
  return candidate;
});
const racedCountResults = await Promise.all(
  racedCountEnvelopes.map((p_envelope) => call(worker.token, 'stock_count_submit', { p_envelope })),
);
assert.equal(
  racedCountResults.filter((result) => result.code === 'stock_count_recorded').length,
  1,
  'one concurrent count submission wins canonically',
);
assert.equal(
  racedCountResults.filter((result) => result.code === 'count_already_submitted').length,
  1,
  'the concurrent losing count receives count_already_submitted',
);
const racedAttemptCount = execFileSync(
  'psql',
  [
    env.DB_URL,
    '-X',
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `select count(*) from public.stock_counts where shop_id='${shopId}' and shop_session_id='${supersedingSessionId}' and closing_attempt_seq=${racedScope.blindContext.closingAttemptSeq}`,
  ],
  { encoding: 'utf8' },
).trim();
assert.equal(racedAttemptCount, '1', 'the concurrent attempt persists one count only');
const racedCountId =
  racedCountEnvelopes[
    racedCountResults.findIndex((result) => result.code === 'stock_count_recorded')
  ].payload.countId;
await call(owner.token, 'close_shop_session', { p_session_id: supersedingSessionId });
const closedSnapshot = await call(worker.token, 'worker_sync_snapshot_v3', {
  p_shop_id: shopId,
});
assert.equal(closedSnapshot.inventory.visibility.state, 'closed');
assert.equal(
  closedSnapshot.inventory.visibility.postCount.countId,
  racedCountId,
  'CLOSED v3 context carries the canonical latest attempt count',
);
assert.equal(
  (
    await call(worker.token, 'get_stock_count_result', {
      p_shop_id: shopId,
      p_count_id: racedCountId,
    })
  ).visibility,
  'revealed_post_window',
  'confirmed CLOSED preserves the current attempt count result without an ACTIVE grant',
);
const countlessClosedSession = await startActiveRaceSession();
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: countlessClosedSession,
  p_blind_contract: 3,
});
await call(owner.token, 'close_shop_session', { p_session_id: countlessClosedSession });
const confirmedClosedWithoutCount = await call(worker.token, 'worker_sync_snapshot_v3', {
  p_shop_id: shopId,
});
assert.equal(confirmedClosedWithoutCount.inventory.visibility.state, 'closed');
assert.equal(confirmedClosedWithoutCount.inventory.visibility.postCount, null);
assert.ok(
  Array.isArray(confirmedClosedWithoutCount.inventory.balances),
  'confirmed CLOSED without a latest count returns the canonical Expected projection per R-8',
);
const unknownOrderSession = randomUUID();
execFileSync(
  'psql',
  [
    env.DB_URL,
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `begin; alter table public.shop_sessions disable trigger user; insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date,closed_at,closed_by,session_ordinal,session_order_basis) values('${unknownOrderSession}','${shopId}','closed','2026-10-13T10:00:00+02:00','${owner.id}','2026-10-13','2026-10-13T18:00:00+02:00','${owner.id}',null,'unknown'); alter table public.shop_sessions enable trigger user; commit;`,
  ],
  { stdio: 'pipe' },
);
const unknownLateOperation = randomUUID();
await insertLateSaleProvenance(unknownLateOperation, unknownOrderSession, 50001);
const unknownRows = JSON.parse(
  execFileSync(
    'psql',
    [
      env.DB_URL,
      '-X',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `select coalesce(json_agg(to_jsonb(v)),'[]'::json)::text from public.stock_unresolved_physical_op_association_view v where v.shop_id='${shopId}' and v.operation_id='${unknownLateOperation}' and v.count_id='${countOperation.payload.countId}'`,
    ],
    { encoding: 'utf8' },
  ).trim(),
);
assert.equal(unknownRows.length, 1, 'unknown-order late Sale remains linked to its count line');
assert.equal(
  unknownRows[0].session_order_unknown,
  true,
  'overlap chronology with unknown order fails closed for Sprint 13',
);
assert.equal(unknownRows[0].operation_session_ordinal, null);
assert.equal(unknownRows[0].represented_by_count_adjustment, true);
const representedSaleEffects = execFileSync(
  'psql',
  [
    env.DB_URL,
    '-X',
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `select concat_ws(':',(select count(*) from public.sales where shop_id='${shopId}' and operation_id in ('${representedLateOperation}','${unknownLateOperation}')),(select count(*) from public.sale_payments where shop_id='${shopId}' and sale_id in (select id from public.sales where operation_id in ('${representedLateOperation}','${unknownLateOperation}'))),(select count(*) from public.inventory_movements where shop_id='${shopId}' and operation_id in ('${representedLateOperation}','${unknownLateOperation}')))`,
  ],
  { encoding: 'utf8' },
).trim();
assert.equal(
  representedSaleEffects,
  '0:0:0',
  '11.4b provenance creates no future Sale business effect or duplicate movement',
);
const countOrdinals = execFileSync(
  'psql',
  [
    env.DB_URL,
    '-X',
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `select count(*)||':'||count(distinct shop_count_ordinal)||':'||(max(shop_count_ordinal)>min(shop_count_ordinal))::text from public.stock_counts where shop_id='${shopId}'`,
  ],
  { encoding: 'utf8' },
).trim();
const [committedCountTotal, distinctCountOrdinals, countOrdinalRangeOrdered] =
  countOrdinals.split(':');
assert.ok(Number(committedCountTotal) > 1, 'the fixture commits multiple stock counts');
assert.equal(distinctCountOrdinals, committedCountTotal, 'committed count ordinals are unique');
assert.equal(
  countOrdinalRangeOrdered,
  'true',
  'committed count ordinals have a canonical increasing range',
);

// CLOSING serializes against a canonical inventory writer in both lock orders.
const boundarySessionId = randomUUID();
await call(owner.token, 'open_shop_session', {
  p_session_id: boundarySessionId,
  p_shop_id: shopId,
});
await call(owner.token, 'activate_shop_session', { p_session_id: boundarySessionId });
const writerWinsProduct = await product('Closing boundary writer wins');
const writerWinsOpening = openingEnvelope(writerWinsProduct.id, boundarySessionId);
const writerFirst = await controlledRace(writerWinsOpening, [writerWinsProduct.id], 'share', () =>
  rpc(owner.token, 'begin_shop_closing_v2', {
    p_session_id: boundarySessionId,
    p_blind_contract: 3,
  }),
);
assert.equal(writerFirst.held.code, 'opening_recorded');
assert.equal(writerFirst.competing.state, 'closing');
assert.equal(
  (
    await rows(
      'inventory_movements',
      `shop_id=eq.${shopId}&product_id=eq.${writerWinsProduct.id}&select=movement_type,quantity_delta`,
    )
  ).length,
  1,
  'writer that acquired canonical locks first contributes to the closing-boundary Expected',
);

await call(owner.token, 'resume_shop_trading', { p_session_id: boundarySessionId });
const closingWinsProduct = await product('Closing boundary transition wins');
const closingWinsOpening = openingEnvelope(closingWinsProduct.id, boundarySessionId);
const closingWinner = rpc(owner.token, 'begin_shop_closing_while_holding_session_local', {
  p_session_id: boundarySessionId,
  p_blind_contract: 3,
  p_seconds: 1.2,
});
await waitForLocalFunctionSleep('begin_shop_closing_while_holding_session_local');
const blockedWriter = await call(owner.token, 'inventory_opening_balance', {
  p_envelope: closingWinsOpening,
});
const closeWinnerResult = await closingWinner;
assert.equal(closeWinnerResult.response.status, 200, JSON.stringify(closeWinnerResult.body));
assert.equal(closeWinnerResult.body.state, 'closing');
assert.equal(blockedWriter.code, 'session_not_active');
assert.equal(
  (
    await rows(
      'inventory_movements',
      `shop_id=eq.${shopId}&product_id=eq.${closingWinsProduct.id}&select=id`,
    )
  ).length,
  0,
  'writer that observes CLOSING creates zero inventory effect',
);

async function startActiveRaceSession() {
  const id = randomUUID();
  await call(owner.token, 'open_shop_session', { p_session_id: id, p_shop_id: shopId });
  await call(owner.token, 'activate_shop_session', { p_session_id: id });
  return id;
}
async function submitAllZeroCountFor(session, label, expectedProduct) {
  const scope = await call(worker.token, 'list_count_scope', {
    p_shop_id: shopId,
    p_session_id: session,
  });
  const operation = envelope(
    'stock.count_submit',
    {
      countId: randomUUID(),
      closingAttemptSeq: scope.blindContext.closingAttemptSeq,
      blindContext: scope.blindContext,
      localUnsyncedPhysicalCount: 0,
      lines: scope.products.map((item) => ({
        productId: item.productId,
        unitCode: item.unitCode,
        entryMarker: 'zero_confirmed',
        countedQuantityThousandths: '0',
      })),
    },
    { actor: worker, session },
  );
  assert.equal(
    (await call(worker.token, 'stock_count_submit', { p_envelope: operation })).code,
    'stock_count_recorded',
    label,
  );
  submittedCountOperations.set(session, operation);
  const countId = operation.payload.countId;
  if (expectedProduct === null) expectedProduct = scope.products[0]?.productId;
  assert.ok(expectedProduct, `${label}: fixture has a count line for its count assertion`);
  if (!scope.products.some((item) => item.productId === expectedProduct)) {
    const exclusionCount = execFileSync(
      'psql',
      [
        env.DB_URL,
        '-X',
        '-A',
        '-t',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `select count(*) from public.stock_count_scope_exclusions where shop_id='${shopId}' and count_id='${countId}' and product_id='${expectedProduct}'`,
      ],
      { encoding: 'utf8' },
    ).trim();
    assert.equal(
      exclusionCount,
      '1',
      `${label}: out-of-scope product has an explicit immutable exclusion`,
    );
    return null;
  }
  const line = execFileSync(
    'psql',
    [
      env.DB_URL,
      '-X',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `select count(*)||':'||coalesce(max(expected_quantity)::text,'') from public.stock_count_lines where shop_id='${shopId}' and count_id='${countId}' and product_id='${expectedProduct}'`,
    ],
    { encoding: 'utf8' },
  )
    .trim()
    .split(':');
  assert.equal(line[0], '1', `${label}: expected product has one canonical count line`);
  return line[1];
}

await submitAllZeroCountFor(boundarySessionId, 'opening close-first', closingWinsProduct.id);
await call(owner.token, 'close_shop_session', { p_session_id: boundarySessionId });

function makeCountOperationFor(session, scope) {
  return envelope(
    'stock.count_submit',
    {
      countId: randomUUID(),
      closingAttemptSeq: scope.blindContext.closingAttemptSeq,
      blindContext: scope.blindContext,
      localUnsyncedPhysicalCount: 0,
      lines: scope.products.map((item) => ({
        productId: item.productId,
        unitCode: item.unitCode,
        entryMarker: 'zero_confirmed',
        countedQuantityThousandths: '0',
      })),
    },
    { actor: worker, session },
  );
}

// Count/writer interleavings use a database gate. Each transaction retains its
// canonical session locks until the contender is observed waiting on that lock.
async function releaseBarrier(id) {
  sql(`update public.inventory_test_barriers_local set released=true where barrier_id='${id}'`);
}
async function physicalWriterCase(kind, closingWins) {
  const session = await startActiveRaceSession();
  const name = `CLOSING ${kind} ${closingWins ? 'close-first' : 'writer-first'}`;
  const target = await product(name);
  const peer = kind === 'conversion' ? await product(`${name} peer`) : null;
  const opened =
    kind === 'opening'
      ? null
      : await call(owner.token, 'inventory_opening_balance', {
          p_envelope: openingEnvelope(target.id, session),
        });
  if (kind !== 'opening') assert.equal(opened.code, 'opening_recorded');
  if (kind === 'conversion') {
    assert.equal(
      (
        await call(owner.token, 'inventory_opening_balance', {
          p_envelope: openingEnvelope(peer.id, session),
        })
      ).code,
      'opening_recorded',
    );
  }

  let operation;
  let rpcName;
  let token;
  let productIds = [target.id];
  let lock = 'share';
  if (kind === 'sale' || kind === 'offline_sale_ingestion') {
    operation = saleEnvelope(target, '1000', kind === 'sale' ? owner : worker);
    operation.shopSessionId = session;
    if (kind === 'offline_sale_ingestion') operation.clientCreatedAt = '2026-10-01T08:00:00+02:00';
    rpcName = 'create_sale';
    token = kind === 'sale' ? owner.token : worker.token;
  } else if (kind === 'receipt') {
    const purchase = await recordPurchase(target.id, '2000', randomUUID(), session);
    operation = envelope('purchase.receive', makeReceipt(purchase, '1000'), {
      actor: worker,
      session,
    });
    rpcName = 'purchase_receive';
    token = worker.token;
  } else if (kind === 'emergency') {
    operation = envelope(
      'purchase.record_emergency',
      {
        purchaseId: randomUUID(),
        receiptId: randomUUID(),
        supplierName: 'Local supplier',
        lines: [
          {
            purchaseLineId: randomUUID(),
            receiptLineId: randomUUID(),
            productId: target.id,
            quantityThousandths: '1000',
            lineCostCents: null,
          },
        ],
      },
      { actor: worker, session },
    );
    rpcName = 'purchase_record_emergency';
    token = worker.token;
  } else if (kind === 'conversion') {
    productIds = [target.id, peer.id];
    operation = envelope(
      'inventory.convert',
      {
        conversionId: randomUUID(),
        inputs: [
          {
            lineId: randomUUID(),
            productId: target.id,
            quantityThousandths: '1000',
            declaredLossThousandths: '0',
          },
        ],
        outputs: [{ lineId: randomUUID(), productId: peer.id, quantityThousandths: '1000' }],
      },
      { actor: owner, session },
    );
    rpcName = 'inventory_convert';
    token = owner.token;
  } else if (kind === 'write_off') {
    operation = envelope(
      'inventory.write_off',
      {
        writeOffId: randomUUID(),
        lines: [
          {
            lineId: randomUUID(),
            productId: target.id,
            quantityThousandths: '1000',
            reasonCode: 'damaged',
          },
        ],
      },
      { actor: owner, session },
    );
    rpcName = 'inventory_write_off';
    token = owner.token;
  } else {
    operation = openingEnvelope(target.id, session);
    rpcName = 'inventory_opening_balance';
    token = owner.token;
    lock = 'update';
  }
  const before = (await movementRows(target.id)).length;
  if (!closingWins) {
    const race = await controlledRace(operation, productIds, lock, () =>
      rpc(owner.token, 'begin_shop_closing_v2', { p_session_id: session, p_blind_contract: 3 }),
    );
    const accepted = [
      'sale_recorded',
      'receipt_recorded',
      'emergency_purchase_recorded',
      'conversion_recorded',
      'write_off_recorded',
      'opening_recorded',
    ];
    assert.ok(
      accepted.includes(race.held.code),
      `${kind} writer completes before CLOSING: ${JSON.stringify(race.held)}`,
    );
    assert.equal(race.competing.state, 'closing', `${kind}: CLOSING proceeds after writer commit`);
    assert.ok(
      (await movementRows(target.id)).length > before,
      `${kind}: writer movement exists once`,
    );
    const expected = await submitAllZeroCountFor(session, kind, target.id);
    const movementBalance = (await movementRows(target.id)).reduce(
      (sum, row) => sum + BigInt(row.quantity_delta_thousandths),
      0n,
    );
    assert.equal(
      exactThousandths(expected),
      movementBalance,
      `${kind}: count Expected includes writer-winner ledger effect`,
    );
    await call(owner.token, 'close_shop_session', { p_session_id: session });
  } else {
    const closing = rpc(owner.token, 'begin_shop_closing_while_holding_session_local', {
      p_session_id: session,
      p_blind_contract: 3,
      p_seconds: 1.2,
    });
    await waitForLocalFunctionSleep('begin_shop_closing_while_holding_session_local');
    const denied = await call(token, rpcName, { p_envelope: operation });
    const result = await closing;
    assert.equal(result.response.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.state, 'closing');
    assert.equal(denied.code, 'session_not_active', `${kind}: CLOSING winner denies later writer`);
    assert.equal(
      (await movementRows(target.id)).length,
      before,
      `${kind}: CLOSING winner leaves no movement`,
    );
    await submitAllZeroCountFor(session, `${kind} close-first`, target.id);
    await call(owner.token, 'close_shop_session', { p_session_id: session });
  }
}
for (const writer of [
  'sale',
  'offline_sale_ingestion',
  'receipt',
  'emergency',
  'conversion',
  'write_off',
  'opening',
]) {
  await physicalWriterCase(writer, false);
  await physicalWriterCase(writer, true);
}

async function catalogueRace(action, closingWins) {
  const session = await startActiveRaceSession();
  const productId = randomUUID();
  const name = `Catalogue ${action} ${closingWins ? 'close-first' : 'catalogue-first'} ${nonce.slice(0, 8)}`;
  if (action !== 'create_physical') {
    await call(owner.token, 'create_product', {
      p_product_id: productId,
      p_shop_id: shopId,
      p_name: name,
      p_kind: 'physical',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: randomUUID(),
      p_price_cents: 100,
    });
    assert.equal(
      (
        await call(owner.token, 'inventory_opening_balance', {
          p_envelope: openingEnvelope(productId, session),
        })
      ).code,
      'opening_recorded',
    );
    assert.equal(
      (
        await call(owner.token, 'inventory_write_off', {
          p_envelope: envelope(
            'inventory.write_off',
            {
              writeOffId: randomUUID(),
              lines: [
                {
                  lineId: randomUUID(),
                  productId,
                  quantityThousandths: '5000',
                  reasonCode: 'damaged',
                },
              ],
            },
            { actor: owner, session },
          ),
        })
      ).code,
      'write_off_recorded',
      'catalogue race fixture returns initialized Expected to zero',
    );
    if (action === 'activate')
      await call(owner.token, 'set_product_active', {
        p_product_id: productId,
        p_is_active: false,
      });
  }
  const desired = action !== 'deactivate';
  if (closingWins) {
    const closing = rpc(owner.token, 'begin_shop_closing_while_holding_session_local', {
      p_session_id: session,
      p_blind_contract: 3,
      p_seconds: 1.2,
    });
    await waitForLocalFunctionSleep('begin_shop_closing_while_holding_session_local');
    const mutation =
      action === 'create_physical'
        ? await rpc(owner.token, 'create_product', {
            p_product_id: productId,
            p_shop_id: shopId,
            p_name: name,
            p_kind: 'physical',
            p_unit_code: 'each',
            p_pricing_mode: 'fixed',
            p_price_id: randomUUID(),
            p_price_cents: 100,
          })
        : await rpc(owner.token, 'set_product_active', {
            p_product_id: productId,
            p_is_active: desired,
          });
    const close = await closing;
    assert.equal(close.response.status, 200);
    assert.equal(mutation.response.status, 400, `${action}: closing winner rejects scope mutation`);
    assert.match(mutation.body.message, /catalogue_scope_frozen/);
  } else {
    const mutation = rpc(owner.token, 'mutate_catalogue_while_holding_shop_local', {
      p_action: action,
      p_shop_id: shopId,
      p_product_id: productId,
      p_name: name,
      p_active: desired,
      p_seconds: 1.2,
    });
    await waitForLocalFunctionSleep('mutate_catalogue_while_holding_shop_local');
    const closingAttempt = rpc(owner.token, 'begin_shop_closing_v2', {
      p_session_id: session,
      p_blind_contract: 3,
    });
    await waitForLocalFunctionLock('begin_shop_closing_v2');
    const result = await mutation;
    const closing = await closingAttempt;
    assert.equal(result.response.status, 200, JSON.stringify(result.body));
    assert.equal(closing.response.status, 200, JSON.stringify(closing.body));
    assert.equal(closing.body.state, 'closing');
  }
  if (action === 'create_physical' && closingWins) {
    assert.equal(
      (await rows('products', `shop_id=eq.${shopId}&id=eq.${productId}&select=id`)).length,
      0,
    );
    await submitAllZeroCountFor(session, `${action} close-first`, null);
  } else {
    const expected = await submitAllZeroCountFor(
      session,
      `${action} ${closingWins ? 'close-first' : 'catalogue-first'}`,
      productId,
    );
    if (action === 'create_physical') {
      assert.equal(expected, null);
      const countId = execFileSync(
        'psql',
        [
          env.DB_URL,
          '-X',
          '-A',
          '-t',
          '-v',
          'ON_ERROR_STOP=1',
          '-c',
          `select count_id from public.stock_count_scope_exclusions where shop_id='${shopId}' and product_id='${productId}' order by count_id desc limit 1`,
        ],
        { encoding: 'utf8' },
      ).trim();
      const reason = execFileSync(
        'psql',
        [
          env.DB_URL,
          '-X',
          '-A',
          '-t',
          '-v',
          'ON_ERROR_STOP=1',
          '-c',
          `select exclusion_reason from public.stock_count_scope_exclusions where shop_id='${shopId}' and product_id='${productId}' and count_id='${countId}'`,
        ],
        { encoding: 'utf8' },
      ).trim();
      assert.equal(reason, 'not_initialized');
    } else if (action === 'activate') {
      assert.equal(
        expected === null,
        closingWins,
        `${action}: only the winning mutation changes count inclusion`,
      );
    } else if (action === 'deactivate') {
      assert.equal(
        expected === null,
        !closingWins,
        `${action}: only the winning mutation changes count inclusion`,
      );
    }
    if (action !== 'create_physical') {
      const countId = execFileSync(
        'psql',
        [
          env.DB_URL,
          '-X',
          '-A',
          '-t',
          '-v',
          'ON_ERROR_STOP=1',
          '-c',
          `select id from public.stock_counts where shop_id='${shopId}' and shop_session_id='${session}' order by shop_count_ordinal desc limit 1`,
        ],
        { encoding: 'utf8' },
      ).trim();
      const exclusionReason = execFileSync(
        'psql',
        [
          env.DB_URL,
          '-X',
          '-A',
          '-t',
          '-v',
          'ON_ERROR_STOP=1',
          '-c',
          `select exclusion_reason from public.stock_count_scope_exclusions where shop_id='${shopId}' and count_id='${countId}' and product_id='${productId}'`,
        ],
        { encoding: 'utf8' },
      ).trim();
      if ((action === 'activate' && closingWins) || (action === 'deactivate' && !closingWins))
        assert.equal(exclusionReason, 'inactive_zero_expected');
      else assert.equal(exclusionReason, '', `${action}: included product has no exclusion`);
    }
  }
  await call(owner.token, 'close_shop_session', { p_session_id: session });
}
for (const action of ['create_physical', 'activate', 'deactivate']) {
  await catalogueRace(action, false);
  await catalogueRace(action, true);
}

async function createResumeRaceEvidence(label) {
  const session = await startActiveRaceSession();
  const target = await product(`Resume race ${label} ${nonce.slice(0, 8)}`);
  assert.equal(
    (
      await call(owner.token, 'inventory_opening_balance', {
        p_envelope: envelope(
          'inventory.opening_balance',
          {
            openingId: randomUUID(),
            lines: [{ lineId: randomUUID(), productId: target.id, quantityThousandths: '2000' }],
          },
          { actor: owner, session },
        ),
      })
    ).code,
    'opening_recorded',
  );
  await call(owner.token, 'begin_shop_closing_v2', { p_session_id: session, p_blind_contract: 3 });
  await submitAllZeroCountFor(session, `resume race count ${label}`, target.id);
  const countId = execFileSync(
    'psql',
    [
      env.DB_URL,
      '-X',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `select id from public.stock_counts where shop_id='${shopId}' and shop_session_id='${session}' order by shop_count_ordinal desc limit 1`,
    ],
    { encoding: 'utf8' },
  ).trim();
  return { session, target, countId };
}
function approveResumeRaceEvidence({ session, target, countId }) {
  return envelope(
    'stock.reconciliation_decide',
    {
      decisionId: randomUUID(),
      countId,
      lines: [
        {
          decisionLineId: randomUUID(),
          countLineProductId: target.id,
          decision: 'approve',
          seenDifferenceThousandths: '-2000',
          reasonCode: 'count_confirmed',
        },
      ],
    },
    { actor: owner, session },
  );
}

// Decision owns the transition locks first: its adjustment remains permanent, then Owner resume invalidates the count attempt.
const decisionResumeEvidence = await createResumeRaceEvidence('decision-wins');
const decisionBeforeResume = approveResumeRaceEvidence(decisionResumeEvidence);
const heldBeforeResume = rpc(owner.token, 'decide_stock_reconciliation_while_holding_shop_local', {
  p_envelope: decisionBeforeResume,
  p_seconds: 1.2,
});
await waitForLocalFunctionSleep('decide_stock_reconciliation_while_holding_shop_local');
const resumeWaiter = rpc(owner.token, 'resume_shop_trading', {
  p_session_id: decisionResumeEvidence.session,
});
await waitForLocalFunctionLock('resume_shop_trading');
const [decisionBeforeResumeResult, resumeAfterDecision] = await Promise.all([
  heldBeforeResume,
  resumeWaiter,
]);
assert.equal(decisionBeforeResumeResult.response.status, 200);
assert.equal(decisionBeforeResumeResult.body.code, 'reconciliation_decided');
assert.equal(resumeAfterDecision.response.status, 200);
assert.equal(
  (await movementRows(decisionResumeEvidence.target.id)).filter(
    (row) => row.movement_type === 'count_adjustment',
  ).length,
  1,
  'committed decision movement survives Owner resume',
);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: decisionResumeEvidence.session,
  p_blind_contract: 3,
});
await submitAllZeroCountFor(
  decisionResumeEvidence.session,
  'decision-wins resumed attempt',
  decisionResumeEvidence.target.id,
);
await call(owner.token, 'close_shop_session', { p_session_id: decisionResumeEvidence.session });

// Resume owns the shop lock first: stale attempt decision fails closed and writes no adjustment.
const resumeDecisionEvidence = await createResumeRaceEvidence('resume-wins');
const staleAfterResumeEnvelope = approveResumeRaceEvidence(resumeDecisionEvidence);
const heldResume = rpc(owner.token, 'resume_shop_trading_while_holding_session_local', {
  p_session_id: resumeDecisionEvidence.session,
  p_seconds: 1.2,
});
await waitForLocalFunctionSleep('resume_shop_trading_while_holding_session_local');
const staleAfterResume = call(owner.token, 'stock_reconciliation_decide', {
  p_envelope: staleAfterResumeEnvelope,
});
await waitForLocalFunctionLock('stock_reconciliation_decide');
const [resumeFirstResult, staleAfterResumeResult] = await Promise.all([
  heldResume,
  staleAfterResume,
]);
assert.equal(resumeFirstResult.response.status, 200);
assert.equal(
  staleAfterResumeResult.code,
  'count_invalidated',
  'resume-winning reconciliation observes the invalidated attempt',
);
assert.equal(
  (await movementRows(resumeDecisionEvidence.target.id)).filter(
    (row) => row.movement_type === 'count_adjustment',
  ).length,
  0,
  'stale decision after resume has zero inventory effect',
);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: resumeDecisionEvidence.session,
  p_blind_contract: 3,
});
await submitAllZeroCountFor(
  resumeDecisionEvidence.session,
  'resume-wins fresh attempt',
  resumeDecisionEvidence.target.id,
);
await call(owner.token, 'close_shop_session', { p_session_id: resumeDecisionEvidence.session });

// Deterministic N → N+1 race: Owner reads attempt N, resumes it, then the
// Worker holds the session lock while starting N+1. The stale Resume waits on
// that boundary and must reject N+1 without any second session/accounting write.
const resumeAttemptEvidence = await createResumeRaceEvidence('attempt-guard-race');
const reviewedClosingContext = await call(owner.token, 'owner_closing_context', {
  p_shop_id: shopId,
  p_session_id: resumeAttemptEvidence.session,
});
const attemptN = reviewedClosingContext.closingAttemptSeq;
assert.equal(reviewedClosingContext.state, 'closing');
const accountingBeforeAttemptRace = sql(`select jsonb_build_object(
  'counts',(select count(*) from public.cash_counts where shop_id='${shopId}' and shop_session_id='${resumeAttemptEvidence.session}'),
  'movements',(select count(*) from public.cash_movements where shop_id='${shopId}' and shop_session_id='${resumeAttemptEvidence.session}'),
  'deposits',(select count(*) from public.bank_deposits where shop_id='${shopId}' and shop_session_id='${resumeAttemptEvidence.session}'),
  'closes',(select count(*) from public.shop_session_closes where shop_id='${shopId}' and session_id='${resumeAttemptEvidence.session}')
)::text`);
await call(owner.token, 'resume_shop_trading', {
  p_session_id: resumeAttemptEvidence.session,
  p_expected_closing_attempt_seq: attemptN,
});
const historyAfterResumeN = Number(
  sql(
    `select count(*) from public.shop_session_state_history where shop_id='${shopId}' and session_id='${resumeAttemptEvidence.session}'`,
  ),
);
const heldAttemptNPlusOne = rpc(worker.token, 'begin_shop_closing_v2_while_holding_session_local', {
  p_session_id: resumeAttemptEvidence.session,
  p_blind_contract: 3,
  p_seconds: 1.2,
});
await waitForLocalFunctionSleep('begin_shop_closing_v2_while_holding_session_local');
const staleResumeN = rpc(owner.token, 'resume_shop_trading', {
  p_session_id: resumeAttemptEvidence.session,
  p_expected_closing_attempt_seq: attemptN,
});
await waitForLocalFunctionLock('resume_shop_trading');
const [beginAttemptNPlusOne, staleResumeResult] = await Promise.all([
  heldAttemptNPlusOne,
  staleResumeN,
]);
assert.equal(beginAttemptNPlusOne.response.status, 200, JSON.stringify(beginAttemptNPlusOne.body));
assert.equal(staleResumeResult.response.status, 400, JSON.stringify(staleResumeResult.body));
assert.equal(staleResumeResult.body.message, 'attempt_stale');
const liveAttemptAfterStaleResume = await call(owner.token, 'owner_closing_context', {
  p_shop_id: shopId,
  p_session_id: resumeAttemptEvidence.session,
});
assert.equal(liveAttemptAfterStaleResume.state, 'closing');
assert.ok(liveAttemptAfterStaleResume.closingAttemptSeq > attemptN);
assert.equal(
  Number(
    sql(
      `select count(*) from public.shop_session_state_history where shop_id='${shopId}' and session_id='${resumeAttemptEvidence.session}'`,
    ),
  ),
  historyAfterResumeN + 1,
  'stale Resume adds no history beyond the N+1 closing transition',
);
assert.equal(
  sql(`select jsonb_build_object(
    'counts',(select count(*) from public.cash_counts where shop_id='${shopId}' and shop_session_id='${resumeAttemptEvidence.session}'),
    'movements',(select count(*) from public.cash_movements where shop_id='${shopId}' and shop_session_id='${resumeAttemptEvidence.session}'),
    'deposits',(select count(*) from public.bank_deposits where shop_id='${shopId}' and shop_session_id='${resumeAttemptEvidence.session}'),
    'closes',(select count(*) from public.shop_session_closes where shop_id='${shopId}' and session_id='${resumeAttemptEvidence.session}')
  )::text`),
  accountingBeforeAttemptRace,
  'stale Resume changes no count, movement, deposit or close accounting',
);
await submitAllZeroCountFor(
  resumeAttemptEvidence.session,
  'fresh N+1 count after stale Resume rejection',
  resumeAttemptEvidence.target.id,
);
await call(owner.token, 'close_shop_session', { p_session_id: resumeAttemptEvidence.session });

// An invalidated newer count must not supersede a valid older count. The target
// product is created after prior count fixtures so this is its only newer evidence.
const resumeSupersessionProduct = await product('Resume invalidated supersession target');
const validOlderCountSession = await startActiveRaceSession();
await call(owner.token, 'inventory_opening_balance', {
  p_envelope: openingEnvelope(resumeSupersessionProduct.id, validOlderCountSession),
});
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: validOlderCountSession,
  p_blind_contract: 3,
});
await submitAllZeroCountFor(
  validOlderCountSession,
  'valid older supersession count',
  resumeSupersessionProduct.id,
);
const validOlderCount = submittedCountOperations.get(validOlderCountSession);
await call(owner.token, 'close_shop_session', { p_session_id: validOlderCountSession });
const resumeInvalidatedNewerSession = await startActiveRaceSession();
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: resumeInvalidatedNewerSession,
  p_blind_contract: 3,
});
await submitAllZeroCountFor(
  resumeInvalidatedNewerSession,
  'newer supersession candidate',
  resumeSupersessionProduct.id,
);
await call(owner.token, 'resume_shop_trading', { p_session_id: resumeInvalidatedNewerSession });
const decideValidOlderCount = envelope(
  'stock.reconciliation_decide',
  {
    decisionId: randomUUID(),
    countId: validOlderCount.payload.countId,
    lines: [
      {
        decisionLineId: randomUUID(),
        countLineProductId: resumeSupersessionProduct.id,
        decision: 'approve',
        seenDifferenceThousandths: '-5000',
        reasonCode: 'count_confirmed',
      },
    ],
  },
  { actor: owner, session: validOlderCountSession },
);
assert.equal(
  (await call(owner.token, 'stock_reconciliation_decide', { p_envelope: decideValidOlderCount }))
    .code,
  'reconciliation_decided',
  'a newer count invalidated by Owner resume no longer supersedes older valid evidence',
);

async function ownerAttentionWalk(targetShop) {
  const first = await call(owner.token, 'owner_attention_page', {
    p_shop_id: targetShop,
    p_limit: 100,
    p_cursor: null,
  });
  ownerAttentionPageSchema.parse(first);
  const items = [...first.items];
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await call(owner.token, 'owner_attention_page', {
      p_shop_id: targetShop,
      p_limit: 100,
      p_cursor: cursor,
    });
    ownerAttentionPageSchema.parse(page);
    items.push(...page.items);
    cursor = page.nextCursor;
  }
  return { items, totals: first.totals };
}
// Owner/canonical equivalence for one scenario: the bounded Owner set equals the
// public canonical reader restricted to unresolved lines, and Stock, A6
// Attention and Home all report exactly that set.
async function ownerReconciliationReads(targetShop, label) {
  const canonicalResponse = await rpc(owner.token, 'list_stock_reconciliation', {
    p_shop_id: targetShop,
  });
  assert.equal(canonicalResponse.response.status, 200);
  const canonical = canonicalResponse.body;
  const unresolved = canonical
    .map((countDoc) => ({
      ...countDoc,
      lines: countDoc.lines.filter((line) =>
        ['pending', 'pending_investigation'].includes(line.state),
      ),
    }))
    .filter((countDoc) => countDoc.lines.length > 0);
  const bounded = JSON.parse(
    sql(`select private.owner_current_stock_reconciliation('${targetShop}'::uuid)::text`),
  );
  assert.deepEqual(bounded, unresolved, `${label}: bounded Owner set equals canonical unresolved`);
  const unresolvedLines = unresolved.flatMap((countDoc) => countDoc.lines);
  analyzeStockPlannerInputs();
  const stock = await call(owner.token, 'owner_stock_summary', { p_shop_id: targetShop });
  ownerStockSummarySchema.parse(stock);
  assert.equal(stock.unresolvedDiscrepancyCount, unresolvedLines.length, `${label}: unresolved`);
  assert.equal(
    stock.reconciliationRequiredCount,
    unresolvedLines.filter((line) => line.state === 'pending').length,
    `${label}: reconciliation required`,
  );
  const attention = await ownerAttentionWalk(targetShop);
  const a6Ids = attention.items
    .filter((item) => item.type === 'A6')
    .map((item) => item.attentionId)
    .sort();
  assert.deepEqual(
    a6Ids,
    unresolved
      .flatMap((countDoc) =>
        countDoc.lines.map((line) => `stock_discrepancy:${countDoc.countId}:${line.productId}`),
      )
      .sort(),
    `${label}: A6 Attention is exactly the canonical unresolved set`,
  );
  const home = await call(owner.token, 'owner_home_summary', { p_shop_id: targetShop });
  ownerHomeSummarySchema.parse(home);
  assert.equal(home.stock.countState, stock.countState, `${label}: Home countState`);
  assert.equal(home.stock.quality, stock.quality, `${label}: Home Stock quality`);
  assert.deepEqual(home.stock.counts, stock.counts);
  assert.equal(home.attention.actionableCount, attention.totals.actionable, `${label}: badge`);
  return { canonical, bounded, unresolvedLines, stock, attention, a6Ids, home };
}
// Full canonical projection of exactly one count, as owner_stock_summary uses
// for countState, compared against the public reader's document for that count.
function currentCountProjection(targetShop, countId, canonical) {
  const projected = JSON.parse(
    sql(
      `select (private.stock_reconciliation_counts('${targetShop}'::uuid,array['${countId}'::uuid])->0)::text`,
    ),
  );
  assert.deepEqual(
    projected,
    canonical.find((countDoc) => countDoc.countId === countId),
    'one-count projection equals the canonical document for that count',
  );
  return {
    document: projected,
    state: sql(
      `select private.stock_count_state('${JSON.stringify(projected).replaceAll("'", "''")}'::jsonb)`,
    ),
  };
}

// Dashboard reconciliation must retain an older unresolved line when a newer
// valid count belongs to a closing attempt that was subsequently resumed.
const abortedAttemptProduct = await product('Owner reconciliation aborted-attempt target');
await call(owner.token, 'inventory_opening_balance', {
  p_envelope: openingEnvelope(abortedAttemptProduct.id, resumeInvalidatedNewerSession),
});
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: resumeInvalidatedNewerSession,
  p_blind_contract: 3,
});
await submitAllZeroCountFor(
  resumeInvalidatedNewerSession,
  'older discrepancy remains unresolved for N9 proof',
  abortedAttemptProduct.id,
);
const olderUnresolvedCount = submittedCountOperations.get(resumeInvalidatedNewerSession);
await call(owner.token, 'resume_shop_trading', { p_session_id: resumeInvalidatedNewerSession });

await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: resumeInvalidatedNewerSession,
  p_blind_contract: 3,
});
await submitAllZeroCountFor(
  resumeInvalidatedNewerSession,
  'newer valid evidence belongs to the attempt later resumed',
  abortedAttemptProduct.id,
);
const abortedNewestCount = submittedCountOperations.get(resumeInvalidatedNewerSession);
await call(owner.token, 'resume_shop_trading', { p_session_id: resumeInvalidatedNewerSession });

const n9Canonical = await rpc(owner.token, 'list_stock_reconciliation', { p_shop_id: shopId });
assert.equal(n9Canonical.response.status, 200);
const olderN9Count = n9Canonical.body.find(
  (countDoc) => countDoc.countId === olderUnresolvedCount.payload.countId,
);
assert.equal(
  olderN9Count.lines.find((line) => line.productId === abortedAttemptProduct.id).state,
  'pending',
  'canonical reconciliation retains the older unresolved line after a newer attempt is aborted',
);
assert.ok(
  n9Canonical.body.some((countDoc) => countDoc.countId === abortedNewestCount.payload.countId),
  'the immutable valid count from the resumed attempt remains visible in canonical history',
);
analyzeStockPlannerInputs();
const n9OwnerStock = await call(owner.token, 'owner_stock_summary', { p_shop_id: shopId });
ownerStockSummarySchema.parse(n9OwnerStock);
assert.ok(
  n9OwnerStock.unresolvedDiscrepancyCount > 0 && n9OwnerStock.reconciliationRequiredCount > 0,
  'Owner Stock summary retains unresolved canonical reconciliation after attempt resume',
);
const n9Attention = await call(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(n9Attention);
const n9AttentionItems = [...n9Attention.items];
let n9Cursor = n9Attention.nextCursor;
while (n9Cursor) {
  const page = await call(owner.token, 'owner_attention_page', {
    p_shop_id: shopId,
    p_limit: 100,
    p_cursor: n9Cursor,
  });
  ownerAttentionPageSchema.parse(page);
  n9AttentionItems.push(...page.items);
  n9Cursor = page.nextCursor;
}
const olderDiscrepancyId = `stock_discrepancy:${olderUnresolvedCount.payload.countId}:${abortedAttemptProduct.id}`;
assert.equal(
  n9AttentionItems.filter((item) => item.attentionId === olderDiscrepancyId).length,
  1,
  'A6 Attention retains the older pending discrepancy exactly once after attempt resume',
);
const n9Home = await call(owner.token, 'owner_home_summary', { p_shop_id: shopId });
ownerHomeSummarySchema.parse(n9Home);
assert.equal(
  n9Home.stock.quality,
  n9OwnerStock.quality,
  'Home Stock quality agrees with the Owner Stock summary for the aborted-attempt fixture',
);
assert.deepEqual(n9Home.stock.counts, n9OwnerStock.counts);
assert.equal(
  n9Home.attention.actionableCount,
  n9Attention.totals.actionable,
  'Home actionable badge agrees with the canonical Attention set for the aborted-attempt fixture',
);
const n9AbortedReads = await ownerReconciliationReads(shopId, 'aborted newer attempt');
assert.ok(
  n9AbortedReads.a6Ids.includes(olderDiscrepancyId),
  'aborted newer attempt keeps the older pending line in the bounded Owner set',
);

await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: resumeInvalidatedNewerSession,
  p_blind_contract: 3,
});
await submitAllZeroCountFor(
  resumeInvalidatedNewerSession,
  'fresh count remains open while an earlier physical Sale is unresolved',
  countProduct.id,
);
const blockedCountOperation = submittedCountOperations.get(resumeInvalidatedNewerSession);
const afterSupersessionCanonical = await rpc(owner.token, 'list_stock_reconciliation', {
  p_shop_id: shopId,
});
assert.equal(afterSupersessionCanonical.response.status, 200);
const supersededOlder = afterSupersessionCanonical.body
  .find((countDoc) => countDoc.countId === olderUnresolvedCount.payload.countId)
  .lines.find((line) => line.productId === abortedAttemptProduct.id);
assert.equal(
  supersededOlder.state,
  'superseded',
  'an applicable successful count supersedes the previously unresolved older discrepancy',
);
const blockedCanonicalResponse = await rpc(owner.token, 'list_stock_reconciliation', {
  p_shop_id: shopId,
});
assert.equal(blockedCanonicalResponse.response.status, 200);
const blockedCanonicalCount = blockedCanonicalResponse.body.find(
  (countDoc) => countDoc.countId === blockedCountOperation.payload.countId,
);
const blockedCanonicalLine = blockedCanonicalCount.lines.find(
  (line) => line.productId === countProduct.id,
);
assert.equal(blockedCanonicalLine.state, 'pending_investigation');
analyzeStockPlannerInputs();
const blockedStockSummary = await call(owner.token, 'owner_stock_summary', { p_shop_id: shopId });
ownerStockSummarySchema.parse(blockedStockSummary);
assert.ok(blockedStockSummary.unresolvedDiscrepancyCount > 0);
const blockedAttention = await call(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(blockedAttention);
const blockedAttentionId = `stock_discrepancy:${blockedCountOperation.payload.countId}:${countProduct.id}`;
const blockedAttentionPages = [...blockedAttention.items];
let blockedAttentionCursor = blockedAttention.nextCursor;
while (blockedAttentionCursor) {
  const page = await call(owner.token, 'owner_attention_page', {
    p_shop_id: shopId,
    p_limit: 100,
    p_cursor: blockedAttentionCursor,
  });
  ownerAttentionPageSchema.parse(page);
  blockedAttentionPages.push(...page.items);
  blockedAttentionCursor = page.nextCursor;
}
const blockedAttentionItems = blockedAttentionPages.filter(
  (item) => item.attentionId === blockedAttentionId,
);
assert.equal(
  blockedAttentionItems.length,
  1,
  `blocked discrepancy keeps one canonical parent: ${JSON.stringify({
    count: blockedAttention.count,
    items: blockedAttentionPages.filter((item) => item.type === 'A6'),
    expectedId: blockedAttentionId,
  })}`,
);
assert.ok(
  blockedAttentionItems[0].childReasons.some(
    (reason) => reason.reasonCode === 'stock_discrepancy_blocked',
  ),
  'pending_investigation is distinguished from an ordinary pending discrepancy',
);
// N9 successful supersession, asserted while the newer applicable count is
// still current (before any later resume could change its applicability).
const supersessionReads = await ownerReconciliationReads(shopId, 'successful supersession');
assert.ok(
  !supersessionReads.bounded.some(
    (countDoc) =>
      countDoc.countId === olderUnresolvedCount.payload.countId &&
      countDoc.lines.some((line) => line.productId === abortedAttemptProduct.id),
  ),
  'bounded Owner reconciliation omits the older discrepancy superseded by the applicable count',
);
assert.equal(
  supersessionReads.canonical
    .find((countDoc) => countDoc.countId === olderUnresolvedCount.payload.countId)
    .lines.find((line) => line.productId === abortedAttemptProduct.id).state,
  'superseded',
  'canonical reader agrees: Stock unresolved count (equal to canonical unresolved) excludes it',
);
assert.ok(
  !supersessionReads.attention.items.some((item) => item.attentionId === olderDiscrepancyId),
  'A6 Attention omits the superseded older discrepancy',
);
assert.ok(
  supersessionReads.unresolvedLines.some((line) => line.state === 'pending_investigation') &&
    supersessionReads.a6Ids.includes(blockedAttentionId),
  'pending_investigation remains visible in the bounded Owner set and A6 Attention',
);
assert.equal(
  supersessionReads.stock.countState,
  'BLOCKED',
  'current count with an investigation-blocked discrepancy is BLOCKED',
);
assert.equal(supersessionReads.home.stock.countState, 'BLOCKED');
assert.equal(
  currentCountProjection(shopId, blockedCountOperation.payload.countId, supersessionReads.canonical)
    .state,
  'BLOCKED',
);
// Isolated initialized catalogue proves A6 quality is independent of CLOSING.
const a6QualityShopId = randomUUID();
assert.equal(
  (
    await admin('/rest/v1/shops', 'POST', {
      id: a6QualityShopId,
      name: `A6 active quality ${nonce.slice(0, 8)}`,
    })
  ).response.status,
  201,
);
const a6QualityMemberships = await admin('/rest/v1/shop_memberships', 'POST', [
  { shop_id: a6QualityShopId, user_id: owner.id, role: 'owner' },
  { shop_id: a6QualityShopId, user_id: worker.id, role: 'worker' },
]);
assert.equal(a6QualityMemberships.response.status, 201);
const a6QualityWorkerMembershipId = a6QualityMemberships.body.find(
  (membership) => membership.user_id === worker.id,
).id;
const a6QualitySessionId = randomUUID();
await call(owner.token, 'open_shop_session', {
  p_session_id: a6QualitySessionId,
  p_shop_id: a6QualityShopId,
});
await call(owner.token, 'activate_shop_session', { p_session_id: a6QualitySessionId });
const a6QualityProductId = randomUUID();
await call(owner.token, 'create_product', {
  p_product_id: a6QualityProductId,
  p_shop_id: a6QualityShopId,
  p_name: `A6 quality product ${nonce.slice(0, 8)}`,
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: randomUUID(),
  p_price_cents: 100,
});
assert.equal(
  (
    await call(owner.token, 'inventory_opening_balance', {
      p_envelope: {
        envelopeVersion: 1,
        operationId: randomUUID(),
        operationType: 'inventory.opening_balance',
        payloadVersion: 1,
        shopId: a6QualityShopId,
        actorId: owner.id,
        deviceId: randomUUID(),
        localSequence: 1,
        shopSessionId: a6QualitySessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          openingId: randomUUID(),
          lines: [
            {
              lineId: randomUUID(),
              productId: a6QualityProductId,
              quantityThousandths: '5000',
            },
          ],
        },
      },
    })
  ).code,
  'opening_recorded',
);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: a6QualitySessionId,
  p_blind_contract: 3,
});
const a6QualityScope = await call(worker.token, 'list_count_scope', {
  p_shop_id: a6QualityShopId,
  p_session_id: a6QualitySessionId,
});
const a6QualityCountId = randomUUID();
assert.equal(
  (
    await call(worker.token, 'stock_count_submit', {
      p_envelope: {
        envelopeVersion: 1,
        operationId: randomUUID(),
        operationType: 'stock.count_submit',
        payloadVersion: 1,
        shopId: a6QualityShopId,
        actorId: worker.id,
        actorMembershipId: a6QualityWorkerMembershipId,
        deviceId: randomUUID(),
        localSequence: 1,
        shopSessionId: a6QualitySessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          countId: a6QualityCountId,
          closingAttemptSeq: a6QualityScope.blindContext.closingAttemptSeq,
          blindContext: a6QualityScope.blindContext,
          localUnsyncedPhysicalCount: 0,
          lines: a6QualityScope.products.map((item) => ({
            productId: item.productId,
            unitCode: item.unitCode,
            entryMarker: 'zero_confirmed',
            countedQuantityThousandths: '0',
          })),
        },
      },
    })
  ).code,
  'stock_count_recorded',
);
await call(owner.token, 'resume_shop_trading', { p_session_id: a6QualitySessionId });
analyzeStockPlannerInputs();
const a6ActiveStock = await call(owner.token, 'owner_stock_summary', {
  p_shop_id: a6QualityShopId,
});
ownerStockSummarySchema.parse(a6ActiveStock);
assert.equal(a6ActiveStock.quality, 'NEEDS_ATTENTION');
const a6ActiveWindows = await call(owner.token, 'owner_session_windows', {
  p_shop_id: a6QualityShopId,
});
ownerSessionWindowsSchema.parse(a6ActiveWindows);
assert.equal(a6ActiveWindows.currentSession.state, 'ACTIVE');
const a6ActiveHome = await call(owner.token, 'owner_home_summary', {
  p_shop_id: a6QualityShopId,
});
ownerHomeSummarySchema.parse(a6ActiveHome);
assert.equal(a6ActiveHome.stock.quality, 'NEEDS_ATTENTION');
const a6ActiveAttention = await call(owner.token, 'owner_attention_page', {
  p_shop_id: a6QualityShopId,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(a6ActiveAttention);
assert.ok(
  a6ActiveAttention.items.some(
    (item) => item.attentionId === `stock_discrepancy:${a6QualityCountId}:${a6QualityProductId}`,
  ),
);
await call(owner.token, 'resume_shop_trading', { p_session_id: resumeInvalidatedNewerSession });
analyzeStockPlannerInputs();
const ownerStockSummary = await call(owner.token, 'owner_stock_summary', { p_shop_id: shopId });
ownerStockSummarySchema.parse(ownerStockSummary);
assert.equal(ownerStockSummary.status, 'AVAILABLE');
assert.ok(ownerStockSummary.counts.physical > 0);
assert.ok(ownerStockSummary.counts.negative > 0);
assert.ok(ownerStockSummary.counts.lowStock > 0);
assert.match(ownerStockSummary.inTransitThousandths, /^-?(0|[1-9]\d*)$/);
const canonicalReconciliationResponse = await rpc(owner.token, 'list_stock_reconciliation', {
  p_shop_id: shopId,
});
assert.equal(canonicalReconciliationResponse.response.status, 200);
const canonicalReconciliation = canonicalReconciliationResponse.body;
const boundedReconciliation = JSON.parse(
  sql(`select private.owner_current_stock_reconciliation('${shopId}'::uuid)::text`),
);
const unresolvedCanonicalReconciliation = canonicalReconciliation
  .map((countDoc) => ({
    ...countDoc,
    lines: countDoc.lines.filter((line) =>
      ['pending', 'pending_investigation'].includes(line.state),
    ),
  }))
  .filter((countDoc) => countDoc.lines.length > 0);
assert.deepEqual(
  boundedReconciliation,
  unresolvedCanonicalReconciliation,
  'bounded Owner reconciliation deep-equals canonical unresolved documents across applicable and resumed attempts',
);
// The candidate selection is read from the deployed Owner function definition, so this probe
// measures the production SQL and cannot drift to an older copy. Its contract is shop-scoped
// access: every read of stock_count_lines must be served by an index condition on shop_id, and
// no Sort may consume an unscoped or sequential read of the table. The forced-index probe runs
// inside an explicit transaction with SET LOCAL, so the setting ends with the transaction; the
// natural plan is checked separately and is not forced.
const candidateSql = (() => {
  const definition = sql(
    `select pg_get_functiondef('private.owner_current_stock_reconciliation(uuid)'::regprocedure)`,
  );
  const begin = definition.indexOf('  with evidence as materialized (');
  const finish = definition.indexOf('  select coalesce(jsonb_agg(', begin);
  assert.ok(begin > 0 && finish > begin, 'deployed Owner candidate SQL is present');
  return `${definition.slice(begin, finish).trim().replaceAll('p_shop_id', `'${shopId}'`)} select count(*) from candidate_lines`;
})();
function assertShopScopedCountLineReads(plan, label) {
  const planLines = plan.split('\n');
  for (let sort = 0; sort < planLines.length; sort += 1) {
    if (!/^\s*(?:->\s+)?Sort\s+\(cost=/.test(planLines[sort])) continue;
    const sortIndent = planLines[sort].search(/\S/);
    for (let node = sort + 1; node < planLines.length; node += 1) {
      const line = planLines[node];
      if (line.trim() !== '' && line.search(/\S/) <= sortIndent) break;
      if (
        !/(Seq|Index Only|Index|Bitmap Heap|Bitmap Index) Scan .*\bstock_count_lines\b/.test(line)
      )
        continue;
      const scanIndent = line.search(/\S/);
      let scoped = false;
      for (let detail = node + 1; detail < planLines.length; detail += 1) {
        const next = planLines[detail];
        if (next.trim() !== '' && next.search(/\S/) <= scanIndent) break;
        if (/Index Cond: \(\(?shop_id = /.test(next)) scoped = true;
      }
      assert.ok(
        scoped,
        `${label}: count-line read under a Sort is not shop-scoped by an index condition`,
      );
    }
  }
}
const naturalCandidatePlan = sql(`explain (analyze, buffers, format text) ${candidateSql}`);
const forcedIndexCandidatePlan = sql(
  `begin; set local enable_seqscan=off; explain (analyze, buffers, format text) ${candidateSql}; commit;`,
);
assert.match(
  naturalCandidatePlan,
  /Append/,
  'natural candidate plan keeps the three bounded candidate sources',
);
assert.match(naturalCandidatePlan, /stock_count_line_unresolved_ops/);
assertShopScopedCountLineReads(naturalCandidatePlan, 'natural candidate plan');
assert.match(
  forcedIndexCandidatePlan,
  /Index (?:Only )?Scan using stock_count_lines_\w+ on stock_count_lines/,
  'index-capability probe reaches stock_count_lines through a shop-scoped index',
);
assert.doesNotMatch(
  forcedIndexCandidatePlan,
  /Seq Scan on stock_count_lines\b/,
  'index-capability probe never falls back to a sequential scan of stock_count_lines',
);
assertShopScopedCountLineReads(forcedIndexCandidatePlan, 'index-capability candidate plan');
const unscopedSortPlan = `Sort  (cost=100.00..200.00 rows=20000 width=40)
  Sort Key: candidate.count_id
  ->  Seq Scan on stock_count_lines candidate  (cost=0.00..90.00 rows=20000 width=40)
        Filter: (difference <> '0'::numeric)`;
assert.throws(
  () => assertShopScopedCountLineReads(unscopedSortPlan, 'unscoped full Sort'),
  /not shop-scoped/,
);
const indexedButUnscopedSortPlan = `Sort  (cost=100.00..200.00 rows=20000 width=40)
  Sort Key: candidate.count_id
  ->  Index Only Scan using stock_count_lines_pkey on stock_count_lines candidate  (cost=0.41..90.00 rows=20000 width=40)
        Index Cond: (count_id = candidate.count_id)`;
assert.throws(
  () =>
    assertShopScopedCountLineReads(indexedButUnscopedSortPlan, 'index present but unscoped Sort'),
  /not shop-scoped/,
);
const shopScopedSortPlan = `Sort  (cost=100.00..200.00 rows=200 width=40)
  Sort Key: candidate.count_id
  ->  Index Only Scan using stock_count_lines_shop_id_count_id_product_id_unit_code_dif_key on stock_count_lines candidate  (cost=0.41..90.00 rows=200 width=40)
        Index Cond: ((shop_id = '${shopId}'::uuid) AND (count_id = candidate.count_id))`;
assertShopScopedCountLineReads(shopScopedSortPlan, 'shop-scoped candidate Sort');
const unresolvedCanonicalLines = unresolvedCanonicalReconciliation.flatMap(
  (countDoc) => countDoc.lines,
);
assert.equal(
  ownerStockSummary.reconciliationRequiredCount,
  unresolvedCanonicalLines.filter((line) => line.state === 'pending').length,
  'summary reconciliation-required count matches all canonical pending lines',
);
assert.equal(
  ownerStockSummary.unresolvedDiscrepancyCount,
  unresolvedCanonicalLines.length,
  'summary unresolved count matches all canonical pending and investigation lines',
);
const supersededInactiveZero = canonicalReconciliation
  .flatMap((countDoc) => countDoc.lines.map((line) => ({ ...line, countId: countDoc.countId })))
  .find(
    (line) => line.productId === supersededByExclusionProduct.id && line.state === 'superseded',
  );
const exactInactiveZeroPriorLine = canonicalReconciliation
  .find((countDoc) => countDoc.countId === countOperation.payload.countId)
  ?.lines.find((line) => line.productId === supersededByExclusionProduct.id);
assert.equal(
  exactInactiveZeroPriorLine?.state,
  'superseded',
  'the exact earlier count line is superseded by its newer inactive_zero_expected evaluation',
);
assert.ok(
  supersededInactiveZero,
  'the newer inactive_zero_expected evaluation supersedes the prior line',
);
assert.ok(
  !['pending', 'pending_investigation'].includes(supersededInactiveZero.state),
  'inactive_zero_expected is canonically superseded and excluded from required reconciliation',
);
const canonicalReceivingSummary = execFileSync(
  'psql',
  [
    env.DB_URL,
    '-X',
    '-A',
    '-t',
    '-q',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `with positions as (
      select (l.quantity-coalesce(sum(rl.quantity),0))*1000 remaining_thousandths
      from public.purchase_lines l
      join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id
      left join public.receipt_lines rl on rl.shop_id=l.shop_id and rl.purchase_line_id=l.id
      where l.shop_id='${shopId}' and p.origin='owner_procurement'
      group by l.shop_id,l.id,l.quantity
    )
    select coalesce(sum(remaining_thousandths) filter(where remaining_thousandths>0),0)::bigint::text||':'||
      count(*) filter(where remaining_thousandths>0)::text from positions`,
  ],
  { encoding: 'utf8' },
).trim();
const [canonicalInTransitThousandths] = canonicalReceivingSummary.split(':');
assert.equal(
  ownerStockSummary.inTransitThousandths,
  canonicalInTransitThousandths,
  'Owner receiving headline preserves exact outstanding canonical purchase quantities',
);
assert.equal(
  ownerStockSummary.receivingExceptionCount,
  Number(
    execFileSync(
      'psql',
      [
        env.DB_URL,
        '-X',
        '-A',
        '-t',
        '-q',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `select count(*) from public.receipt_excess_attention where shop_id='${shopId}'`,
      ],
      { encoding: 'utf8' },
    ).trim(),
  ),
  'receivingExceptionCount counts canonical excess reports, not normal in-transit lines',
);
assert.ok(!('products' in ownerStockSummary));
assert.ok(!('reconciliation' in ownerStockSummary));
assert.ok(!('receiving' in ownerStockSummary));
// Isolate inactive_zero_expected as the only later evidence for this product:
// create and count it after all earlier count fixtures, then write it off,
// deactivate it, and take a newer valid count that excludes it.
const isolatedInactiveZeroProduct = await product('Isolated inactive-zero reconciliation proof');
await call(owner.token, 'inventory_opening_balance', {
  p_envelope: openingEnvelope(isolatedInactiveZeroProduct.id, resumeInvalidatedNewerSession),
});
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: resumeInvalidatedNewerSession,
  p_blind_contract: 3,
});
await submitAllZeroCountFor(
  resumeInvalidatedNewerSession,
  'isolated older discrepancy count',
  isolatedInactiveZeroProduct.id,
);
const isolatedOlderCount = submittedCountOperations.get(resumeInvalidatedNewerSession);
await call(owner.token, 'close_shop_session', { p_session_id: resumeInvalidatedNewerSession });
const isolatedExclusionSession = await startActiveRaceSession();
await call(owner.token, 'inventory_write_off', {
  p_envelope: envelope(
    'inventory.write_off',
    {
      writeOffId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId: isolatedInactiveZeroProduct.id,
          quantityThousandths: '5000',
          reasonCode: 'damaged',
        },
      ],
    },
    { actor: owner, session: isolatedExclusionSession },
  ),
});
await call(owner.token, 'set_product_active', {
  p_product_id: isolatedInactiveZeroProduct.id,
  p_is_active: false,
});
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: isolatedExclusionSession,
  p_blind_contract: 3,
});
await submitAllZeroCountFor(
  isolatedExclusionSession,
  'isolated inactive-zero superseding count',
  isolatedInactiveZeroProduct.id,
);
await call(owner.token, 'close_shop_session', { p_session_id: isolatedExclusionSession });
const isolatedCanonicalResponse = await rpc(owner.token, 'list_stock_reconciliation', {
  p_shop_id: shopId,
});
assert.equal(isolatedCanonicalResponse.response.status, 200);
const isolatedCanonicalReconciliation = isolatedCanonicalResponse.body;
const isolatedOlderLine = isolatedCanonicalReconciliation
  .find((countDoc) => countDoc.countId === isolatedOlderCount.payload.countId)
  ?.lines.find((line) => line.productId === isolatedInactiveZeroProduct.id);
assert.equal(
  isolatedOlderLine?.state,
  'superseded',
  'an isolated inactive_zero_expected exclusion supersedes the exact earlier count line',
);
const negativeBalances = await rows(
  'inventory_balance_view',
  `shop_id=eq.${shopId}&expected_quantity_thousandths=lt.0&select=product_id,expected_quantity_thousandths`,
  owner.token,
  false,
);
assert.ok(negativeBalances.length > 0, 'fixture has negative canonical stock');
const inactiveNegativeProduct = negativeBalances[0].product_id;
await call(owner.token, 'set_product_active', {
  p_product_id: inactiveNegativeProduct,
  p_is_active: false,
});
const negativeEpisode = sql(`with balances as (
  select m.id,m.recorded_at,sum(m.quantity_delta) over(order by m.recorded_at,m.id) balance
  from public.inventory_movements m where m.shop_id='${shopId}' and m.product_id='${inactiveNegativeProduct}'
), transitions as (
  select *,lag(balance,1,0) over(order by recorded_at,id) prior_balance from balances
)
select id::text||'|'||recorded_at::text from transitions where balance<0 and prior_balance>=0 order by recorded_at desc,id desc limit 1`);
const [negativeEpisodeMovementId, negativeEpisodeOpenedAt] = negativeEpisode.split('|');
const stockAttention = await call(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(stockAttention);
const stockAttentionItems = [...stockAttention.items];
let stockAttentionCursor = stockAttention.nextCursor;
while (stockAttentionCursor) {
  const next = await call(owner.token, 'owner_attention_page', {
    p_shop_id: shopId,
    p_limit: 100,
    p_cursor: stockAttentionCursor,
  });
  ownerAttentionPageSchema.parse(next);
  stockAttentionItems.push(...next.items);
  stockAttentionCursor = next.nextCursor;
}
assert.ok(
  stockAttentionItems.some(
    (item) =>
      item.attentionId.startsWith(`stock_negative:${inactiveNegativeProduct}:`) &&
      item.attentionId ===
        `stock_negative:${inactiveNegativeProduct}:${negativeEpisodeMovementId}` &&
      item.attentionId.split(':').length === 3 &&
      item.canonicalRef.id === inactiveNegativeProduct &&
      new Date(item.openedAt).toISOString() === new Date(negativeEpisodeOpenedAt).toISOString() &&
      item.severity === 'ACTION_REQUIRED',
  ),
  'inactive negative stock remains an integrity attention with a canonical movement episode identity',
);
assert.ok(
  !stockAttentionItems.some(
    (item) => item.canonicalRef.id === inactiveNegativeProduct && ['W2', 'W3'].includes(item.type),
  ),
  'inactive product has no low/out-of-stock selling-risk attention',
);
assert.ok(
  stockAttentionItems.some(
    (item) => item.attentionId === `stock_level:${tray.id}:low` && item.type === 'W2',
  ),
  'active product at/below its canonical threshold creates low-stock attention',
);
const trayLowStockItem = stockAttentionItems.find(
  (item) => item.attentionId === `stock_level:${tray.id}:low`,
);
const trayCrossingMovement = sql(`with movement_balances as (
    select m.id,m.recorded_at,
      sum(m.quantity_delta*1000) over(order by m.recorded_at,m.id) after_thousandths
    from public.inventory_movements m
    where m.shop_id='${shopId}' and m.product_id='${tray.id}'
  ), transitions as (
    select id,recorded_at,after_thousandths,
      lag(after_thousandths,1,0) over(order by recorded_at,id) before_thousandths
    from movement_balances
  )
  select id::text||'|'||recorded_at::text from transitions
  where before_thousandths>49500 and after_thousandths<=49500
  order by recorded_at desc,id desc limit 1`).split('|');
assert.equal(trayCrossingMovement.length, 2);
assert.equal(
  new Date(trayLowStockItem.openedAt).toISOString(),
  new Date(trayCrossingMovement[1]).toISOString(),
  'low-stock Attention opens at the canonical movement that crossed the active threshold',
);
const excessReports = sql(
  `select id::text||':'||operation_id::text||':'||purchase_line_id::text from public.receipt_excess_attention where shop_id='${shopId}' order by id`,
)
  .split('\n')
  .filter(Boolean);
assert.ok(excessReports.length > 0, 'fixture records canonical excess-delivery reports');
for (const report of excessReports) {
  const [reportId, operationId] = report.split(':');
  const item = stockAttentionItems.find(
    (candidate) => candidate.attentionId === `excess_report:${reportId}`,
  );
  assert.ok(item, 'canonical excess report ID is the stable Attention identity');
  assert.equal(item.canonicalRef.id, reportId);
  assert.equal(item.canonicalRef.kind, 'receipt_report');
  assert.notEqual(
    item.canonicalRef.id,
    operationId,
    'report identity is not synthesized from its operation',
  );
}
// Each reconciliation scenario below runs in its own shop so its canonical
// documents contain only that scenario's evidence.
async function isolatedCountShop(label) {
  const id = randomUUID();
  assert.equal(
    (await admin('/rest/v1/shops', 'POST', { id, name: `${label} ${nonce.slice(0, 8)}` })).response
      .status,
    201,
  );
  const memberships = await admin('/rest/v1/shop_memberships', 'POST', [
    { shop_id: id, user_id: owner.id, role: 'owner' },
    { shop_id: id, user_id: worker.id, role: 'worker' },
  ]);
  assert.equal(memberships.response.status, 201);
  const membershipOf = (actor) =>
    memberships.body.find((membership) => membership.user_id === actor.id).id;
  const shopEnvelope = (operationType, payload, actor, session) => ({
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType,
    payloadVersion: 1,
    shopId: id,
    actorId: actor.id,
    ...(['stock.count_submit', 'stock.reconciliation_decide'].includes(operationType)
      ? { actorMembershipId: membershipOf(actor) }
      : {}),
    deviceId: randomUUID(),
    localSequence: 1,
    shopSessionId: session,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  });
  return {
    id,
    async activeSession() {
      const session = randomUUID();
      await call(owner.token, 'open_shop_session', { p_session_id: session, p_shop_id: id });
      await call(owner.token, 'activate_shop_session', { p_session_id: session });
      return session;
    },
    async product(name, session, openingThousandths) {
      const productId = randomUUID();
      await call(owner.token, 'create_product', {
        p_product_id: productId,
        p_shop_id: id,
        p_name: `${name} ${nonce.slice(0, 8)}`,
        p_kind: 'physical',
        p_unit_code: 'each',
        p_pricing_mode: 'fixed',
        p_price_id: randomUUID(),
        p_price_cents: 100,
      });
      const opening = shopEnvelope(
        'inventory.opening_balance',
        {
          openingId: randomUUID(),
          lines: [{ lineId: randomUUID(), productId, quantityThousandths: openingThousandths }],
        },
        owner,
        session,
      );
      assert.equal(
        (await call(owner.token, 'inventory_opening_balance', { p_envelope: opening })).code,
        'opening_recorded',
      );
      return productId;
    },
    async count(session, countedThousandths = {}) {
      await call(owner.token, 'begin_shop_closing_v2', {
        p_session_id: session,
        p_blind_contract: 3,
      });
      const scope = await call(worker.token, 'list_count_scope', {
        p_shop_id: id,
        p_session_id: session,
      });
      const countId = randomUUID();
      const submitted = shopEnvelope(
        'stock.count_submit',
        {
          countId,
          closingAttemptSeq: scope.blindContext.closingAttemptSeq,
          blindContext: scope.blindContext,
          localUnsyncedPhysicalCount: 0,
          lines: scope.products.map((item) => {
            const counted = countedThousandths[item.productId] ?? '0';
            return {
              productId: item.productId,
              unitCode: item.unitCode,
              entryMarker: counted === '0' ? 'zero_confirmed' : 'entered',
              countedQuantityThousandths: counted,
            };
          }),
        },
        worker,
        session,
      );
      assert.equal(
        (await call(worker.token, 'stock_count_submit', { p_envelope: submitted })).code,
        'stock_count_recorded',
      );
      return countId;
    },
    async decide(session, countId, productId, decision, seenDifferenceThousandths) {
      const decided = shopEnvelope(
        'stock.reconciliation_decide',
        {
          decisionId: randomUUID(),
          countId,
          lines: [
            {
              decisionLineId: randomUUID(),
              countLineProductId: productId,
              decision,
              seenDifferenceThousandths,
              reasonCode: decision === 'approve' ? 'count_confirmed' : 'not_adjusted',
            },
          ],
        },
        owner,
        session,
      );
      assert.equal(
        (await call(owner.token, 'stock_reconciliation_decide', { p_envelope: decided })).code,
        'reconciliation_decided',
      );
    },
    async writeOff(session, productId, quantityThousandths) {
      const writeOff = shopEnvelope(
        'inventory.write_off',
        {
          writeOffId: randomUUID(),
          lines: [{ lineId: randomUUID(), productId, quantityThousandths, reasonCode: 'damaged' }],
        },
        owner,
        session,
      );
      assert.equal(
        (await call(owner.token, 'inventory_write_off', { p_envelope: writeOff })).code,
        'write_off_recorded',
      );
    },
    exclusionReason(countId, productId) {
      return sql(
        `select exclusion_reason from public.stock_count_scope_exclusions where shop_id='${id}' and count_id='${countId}' and product_id='${productId}'`,
      );
    },
  };
}
const lineState = (reads, countId, productId) =>
  reads.canonical
    .find((countDoc) => countDoc.countId === countId)
    ?.lines.find((line) => line.productId === productId)?.state;

// N10 negative: a later not_initialized exclusion is not supersession evidence,
// so the older pending discrepancy stays visible in every Owner read.
const notInitializedShop = await isolatedCountShop('N10 not_initialized');
const notInitializedOlderSession = await notInitializedShop.activeSession();
const notInitializedTarget = await notInitializedShop.product(
  'N10 not-initialized target',
  notInitializedOlderSession,
  '5000',
);
const notInitializedPeer = await notInitializedShop.product(
  'N10 not-initialized peer',
  notInitializedOlderSession,
  '5000',
);
const notInitializedOlderCount = await notInitializedShop.count(notInitializedOlderSession, {
  [notInitializedPeer]: '5000',
});
await call(owner.token, 'close_shop_session', { p_session_id: notInitializedOlderSession });
// Reviewed fixture shape: the target has no canonical opening stock (zero
// expected) when the later count evaluates it. Canonical writers never remove an
// opening, so the fixture removes it directly.
sql(`begin;
  set local session_replication_role = replica;
  delete from public.inventory_movements where shop_id='${notInitializedShop.id}' and product_id='${notInitializedTarget}' and movement_type='opening_balance';
  delete from public.inventory_opening_lines where shop_id='${notInitializedShop.id}' and product_id='${notInitializedTarget}';
  delete from public.inventory_openings o where o.shop_id='${notInitializedShop.id}'
    and not exists(select 1 from public.inventory_opening_lines l where l.shop_id=o.shop_id and l.opening_id=o.id);
  commit;`);
await call(owner.token, 'set_product_active', {
  p_product_id: notInitializedTarget,
  p_is_active: false,
});
const notInitializedLaterSession = await notInitializedShop.activeSession();
const notInitializedLaterCount = await notInitializedShop.count(notInitializedLaterSession, {
  [notInitializedPeer]: '5000',
});
assert.equal(
  notInitializedShop.exclusionReason(notInitializedLaterCount, notInitializedTarget),
  'not_initialized',
);
const notInitializedReads = await ownerReconciliationReads(
  notInitializedShop.id,
  'not_initialized exclusion',
);
assert.equal(
  lineState(notInitializedReads, notInitializedOlderCount, notInitializedTarget),
  'pending',
  'canonical reconciliation keeps the older discrepancy pending after a not_initialized exclusion',
);
assert.deepEqual(
  notInitializedReads.bounded.map((countDoc) => [
    countDoc.countId,
    countDoc.lines.map((line) => [line.productId, line.state]),
  ]),
  [[notInitializedOlderCount, [[notInitializedTarget, 'pending']]]],
  'bounded Owner reconciliation keeps the older pending line',
);
assert.equal(notInitializedReads.stock.unresolvedDiscrepancyCount, 1);
assert.equal(notInitializedReads.stock.reconciliationRequiredCount, 1);
assert.equal(
  notInitializedReads.attention.items.filter(
    (item) =>
      item.attentionId === `stock_discrepancy:${notInitializedOlderCount}:${notInitializedTarget}`,
  ).length,
  1,
  'A6 Attention includes the older discrepancy exactly once',
);
assert.equal(notInitializedReads.stock.quality, 'NEEDS_ATTENTION');
assert.equal(
  notInitializedReads.stock.countState,
  'SUBMITTED',
  'an older pending line does not change the current count state',
);

// N10 positive: a later inactive_zero_expected exclusion does supersede.
const inactiveZeroShop = await isolatedCountShop('N10 inactive_zero_expected');
const inactiveZeroOlderSession = await inactiveZeroShop.activeSession();
const inactiveZeroTarget = await inactiveZeroShop.product(
  'N10 inactive-zero target',
  inactiveZeroOlderSession,
  '5000',
);
const inactiveZeroPeer = await inactiveZeroShop.product(
  'N10 inactive-zero peer',
  inactiveZeroOlderSession,
  '5000',
);
const inactiveZeroOlderCount = await inactiveZeroShop.count(inactiveZeroOlderSession, {
  [inactiveZeroPeer]: '5000',
});
await call(owner.token, 'close_shop_session', { p_session_id: inactiveZeroOlderSession });
const inactiveZeroLaterSession = await inactiveZeroShop.activeSession();
const inactiveZeroBeforeReads = await ownerReconciliationReads(
  inactiveZeroShop.id,
  'before inactive_zero_expected evaluation',
);
assert.deepEqual(inactiveZeroBeforeReads.a6Ids, [
  `stock_discrepancy:${inactiveZeroOlderCount}:${inactiveZeroTarget}`,
]);
assert.equal(inactiveZeroBeforeReads.stock.countState, 'NO_CLOSING_IN_PROGRESS');
await inactiveZeroShop.writeOff(inactiveZeroLaterSession, inactiveZeroTarget, '5000');
await call(owner.token, 'set_product_active', {
  p_product_id: inactiveZeroTarget,
  p_is_active: false,
});
const inactiveZeroLaterCount = await inactiveZeroShop.count(inactiveZeroLaterSession, {
  [inactiveZeroPeer]: '5000',
});
assert.equal(
  inactiveZeroShop.exclusionReason(inactiveZeroLaterCount, inactiveZeroTarget),
  'inactive_zero_expected',
);
const inactiveZeroReads = await ownerReconciliationReads(
  inactiveZeroShop.id,
  'inactive_zero_expected exclusion',
);
assert.equal(
  lineState(inactiveZeroReads, inactiveZeroOlderCount, inactiveZeroTarget),
  'superseded',
  'canonical reconciliation supersedes the older discrepancy after inactive_zero_expected',
);
assert.deepEqual(inactiveZeroReads.bounded, [], 'bounded Owner reconciliation also supersedes it');
assert.equal(inactiveZeroReads.stock.unresolvedDiscrepancyCount, 0);
assert.equal(inactiveZeroReads.stock.reconciliationRequiredCount, 0);
assert.deepEqual(inactiveZeroReads.a6Ids, [], 'superseded line leaves A6 Attention');
assert.equal(inactiveZeroReads.stock.countState, 'SUBMITTED');
// Decision 13.4 DISCREPANCY: a non-zero line with no decision that is not A6
// open (superseded). Derived here from the real canonical document of that count.
assert.equal(
  currentCountProjection(inactiveZeroShop.id, inactiveZeroOlderCount, inactiveZeroReads.canonical)
    .state,
  'DISCREPANCY',
  'a count whose undecided discrepancy is superseded derives DISCREPANCY',
);

// N11: countState follows the full canonical state of the current attempt's
// count through its lifecycle, including terminal (decided) lines.
const countStateShop = await isolatedCountShop('N11 count state');
const countStateSession = await countStateShop.activeSession();
const approvedProduct = await countStateShop.product('N11 approved', countStateSession, '5000');
const rejectedProduct = await countStateShop.product('N11 rejected', countStateSession, '5000');
assert.equal(
  (await ownerReconciliationReads(countStateShop.id, 'active session')).stock.countState,
  'NO_CLOSING_IN_PROGRESS',
);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: countStateSession,
  p_blind_contract: 3,
});
assert.equal(
  (await ownerReconciliationReads(countStateShop.id, 'closing without count')).stock.countState,
  'NOT_SUBMITTED',
);
await call(owner.token, 'resume_shop_trading', { p_session_id: countStateSession });
const matchingCount = await countStateShop.count(countStateSession, {
  [approvedProduct]: '5000',
  [rejectedProduct]: '5000',
});
const submittedReads = await ownerReconciliationReads(countStateShop.id, 'matching count');
assert.equal(submittedReads.stock.countState, 'SUBMITTED');
assert.equal(
  currentCountProjection(countStateShop.id, matchingCount, submittedReads.canonical).state,
  'SUBMITTED',
);
await call(owner.token, 'resume_shop_trading', { p_session_id: countStateSession });
const discrepancyCount = await countStateShop.count(countStateSession);
const requiredReads = await ownerReconciliationReads(countStateShop.id, 'pending decisions');
assert.equal(requiredReads.stock.countState, 'RECONCILIATION_REQUIRED');
assert.equal(requiredReads.stock.reconciliationRequiredCount, 2);
await countStateShop.decide(
  countStateSession,
  discrepancyCount,
  approvedProduct,
  'approve',
  '-5000',
);
const partialReads = await ownerReconciliationReads(countStateShop.id, 'one decision pending');
assert.equal(partialReads.stock.countState, 'RECONCILIATION_REQUIRED');
assert.deepEqual(
  partialReads.a6Ids,
  [`stock_discrepancy:${discrepancyCount}:${rejectedProduct}`],
  'the decided line leaves A6 Attention while the pending line remains',
);
await countStateShop.decide(
  countStateSession,
  discrepancyCount,
  rejectedProduct,
  'reject',
  '-5000',
);
const reconciledReads = await ownerReconciliationReads(countStateShop.id, 'all lines decided');
assert.equal(
  reconciledReads.stock.countState,
  'RECONCILED',
  'countState reads terminal canonical lines, which the unresolved Owner set omits',
);
assert.equal(reconciledReads.home.stock.countState, 'RECONCILED');
assert.deepEqual(reconciledReads.bounded, [], 'no unresolved lines remain');
assert.deepEqual(reconciledReads.a6Ids, [], 'decided lines are absent from A6 Attention');
const reconciledProjection = currentCountProjection(
  countStateShop.id,
  discrepancyCount,
  reconciledReads.canonical,
);
assert.deepEqual(
  reconciledProjection.document.lines.map((line) => line.state).sort(),
  ['adjusted', 'not_adjusted'],
  'the one-count projection retains terminal states for countState',
);
assert.equal(reconciledProjection.state, 'RECONCILED');
await call(owner.token, 'close_shop_session', { p_session_id: countStateSession });
assert.equal(
  (await ownerReconciliationReads(countStateShop.id, 'closed session')).stock.countState,
  'NO_CLOSING_IN_PROGRESS',
);

const writerFirstSession = await startActiveRaceSession();
const writerFirstProduct = await product('Watermark writer wins');
assert.equal(
  (
    await call(owner.token, 'inventory_opening_balance', {
      p_envelope: openingEnvelope(writerFirstProduct.id, writerFirstSession),
    })
  ).code,
  'opening_recorded',
);
const writerFirstBarrier = randomUUID();
sql(
  `insert into public.inventory_test_barriers_local(barrier_id) values ('${writerFirstBarrier}')`,
);
const writerFirstOperation = envelope(
  'inventory.write_off',
  {
    writeOffId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: writerFirstProduct.id,
        quantityThousandths: '1000',
        reasonCode: 'damaged',
      },
    ],
  },
  { actor: owner, session: writerFirstSession },
);
const heldWriter = rpc(owner.token, 'submit_inventory_and_wait_barrier_local', {
  p_envelope: writerFirstOperation,
  p_product_ids: [writerFirstProduct.id],
  p_barrier_id: writerFirstBarrier,
});
await waitForInventoryBarrier('submit_inventory_and_wait_barrier_local');
const writerFirstClosing = rpc(owner.token, 'begin_shop_closing_v2', {
  p_session_id: writerFirstSession,
  p_blind_contract: 3,
});
await waitForLocalFunctionLock('begin_shop_closing_v2');
await releaseBarrier(writerFirstBarrier);
const [writerFirstResult, writerFirstClosingResult] = await Promise.all([
  heldWriter,
  writerFirstClosing,
]);
assert.equal(writerFirstResult.response.status, 200, JSON.stringify(writerFirstResult.body));
assert.equal(writerFirstResult.body.code, 'write_off_recorded');
assert.equal(
  writerFirstClosingResult.response.status,
  200,
  JSON.stringify(writerFirstClosingResult.body),
);
assert.equal(writerFirstClosingResult.body.state, 'closing');
const writerFirstScope = await call(worker.token, 'list_count_scope', {
  p_shop_id: shopId,
  p_session_id: writerFirstSession,
});
const writerFirstCount = makeCountOperationFor(writerFirstSession, writerFirstScope);
const writerFirstCountResult = await call(worker.token, 'stock_count_submit', {
  p_envelope: writerFirstCount,
});
assert.equal(writerFirstCountResult.code, 'stock_count_recorded');
const writerFirstFacts = sql(
  `select c.inventory_ledger_watermark::text||':'||m.ledger_seq::text||':'||l.expected_quantity::text||':'||(select coalesce(sum(x.quantity_delta),0)::text from public.inventory_movements x where x.shop_id=c.shop_id and x.product_id=l.product_id) from public.stock_counts c join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id join public.inventory_movements m on m.shop_id=c.shop_id and m.product_id=l.product_id and m.movement_type='write_off' where c.shop_id='${shopId}' and c.id='${writerFirstCount.payload.countId}' and l.product_id='${writerFirstProduct.id}'`,
);
const [writerWatermark, writerSequence, writerExpected, writerBalance] =
  writerFirstFacts.split(':');
assert.ok(
  BigInt(writerSequence) <= BigInt(writerWatermark),
  'writer-wins movement sequence is within captured watermark',
);
assert.equal(
  writerExpected,
  writerBalance,
  'writer-wins count expected stock includes the committed writer movement',
);
sql(`delete from public.inventory_test_barriers_local where barrier_id='${writerFirstBarrier}'`);
await call(owner.token, 'close_shop_session', { p_session_id: writerFirstSession });

const countFirstSession = await startActiveRaceSession();
const countFirstProduct = await product('Watermark count wins');
assert.equal(
  (
    await call(owner.token, 'inventory_opening_balance', {
      p_envelope: openingEnvelope(countFirstProduct.id, countFirstSession),
    })
  ).code,
  'opening_recorded',
);
const countFirstBarrier = randomUUID();
sql(`insert into public.inventory_test_barriers_local(barrier_id) values ('${countFirstBarrier}')`);
const heldClosing = rpc(owner.token, 'begin_closing_and_wait_barrier_local', {
  p_session_id: countFirstSession,
  p_blind_contract: 3,
  p_barrier_id: countFirstBarrier,
});
await waitForInventoryBarrier('begin_closing_and_wait_barrier_local');
const countFirstWriteOff = envelope(
  'inventory.write_off',
  {
    writeOffId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: countFirstProduct.id,
        quantityThousandths: '1000',
        reasonCode: 'damaged',
      },
    ],
  },
  { actor: owner, session: countFirstSession },
);
const waitingWriter = call(owner.token, 'inventory_write_off', { p_envelope: countFirstWriteOff });
await waitForLocalFunctionLock('inventory_write_off');
await releaseBarrier(countFirstBarrier);
const [countFirstClosingResult, countFirstWriterResult] = await Promise.all([
  heldClosing,
  waitingWriter,
]);
assert.equal(
  countFirstClosingResult.response.status,
  200,
  JSON.stringify(countFirstClosingResult.body),
);
assert.equal(countFirstClosingResult.body.state, 'closing');
assert.equal(
  countFirstWriterResult.code,
  'session_not_active',
  'count-boundary winner prevents the later writer from entering the snapshot',
);
const countFirstScope = await call(worker.token, 'list_count_scope', {
  p_shop_id: shopId,
  p_session_id: countFirstSession,
});
const countFirstOperation = makeCountOperationFor(countFirstSession, countFirstScope);
const countFirstResult = await call(worker.token, 'stock_count_submit', {
  p_envelope: countFirstOperation,
});
assert.equal(countFirstResult.code, 'stock_count_recorded');
const countFirstFacts = sql(
  `select c.inventory_ledger_watermark::text||':'||l.expected_quantity::text||':'||(select coalesce(sum(x.quantity_delta),0)::text from public.inventory_movements x where x.shop_id=c.shop_id and x.product_id=l.product_id)||':'||(select count(*)::text from public.inventory_movements x where x.shop_id=c.shop_id and x.product_id=l.product_id and x.movement_type='write_off') from public.stock_counts c join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id where c.shop_id='${shopId}' and c.id='${countFirstOperation.payload.countId}' and l.product_id='${countFirstProduct.id}'`,
);
const [countWatermarkAfter, countExpectedBefore, countBalanceAtSubmit, writeOffCount] =
  countFirstFacts.split(':');
assert.equal(
  writeOffCount,
  '0',
  'count-boundary winner leaves the delayed writer out of the captured snapshot',
);
assert.equal(
  countExpectedBefore,
  countBalanceAtSubmit,
  'count baseline matches movements present when count won',
);
sql(`delete from public.inventory_test_barriers_local where barrier_id='${countFirstBarrier}'`);
await call(owner.token, 'close_shop_session', { p_session_id: countFirstSession });

const laterSession = await startActiveRaceSession();
const laterWriteOff = structuredClone(countFirstWriteOff);
laterWriteOff.operationId = randomUUID();
laterWriteOff.localSequence = ++seq;
laterWriteOff.shopSessionId = laterSession;
laterWriteOff.payload.writeOffId = randomUUID();
laterWriteOff.payload.lines[0].lineId = randomUUID();
assert.equal(
  (await call(owner.token, 'inventory_write_off', { p_envelope: laterWriteOff })).code,
  'write_off_recorded',
);
const laterSequence = sql(
  `select ledger_seq::text from public.inventory_movements where shop_id='${shopId}' and product_id='${countFirstProduct.id}' and movement_type='write_off'`,
);
assert.ok(
  BigInt(laterSequence) > BigInt(countWatermarkAfter),
  'a subsequent canonical movement is beyond the count watermark',
);
const laterBaselineFacts = sql(
  `select l.expected_quantity::text||':'||(select coalesce(sum(x.quantity_delta),0)::text from public.inventory_movements x where x.shop_id=l.shop_id and x.product_id=l.product_id) from public.stock_count_lines l where l.shop_id='${shopId}' and l.count_id='${countFirstOperation.payload.countId}' and l.product_id='${countFirstProduct.id}'`,
).split(':');
assert.equal(
  laterBaselineFacts[0],
  countExpectedBefore,
  'subsequent movement does not rewrite the historical count expected quantity',
);
assert.notEqual(
  laterBaselineFacts[1],
  countExpectedBefore,
  'subsequent movement is not falsely represented in the historical count baseline',
);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: laterSession,
  p_blind_contract: 3,
});
await submitAllZeroCountFor(
  laterSession,
  'subsequent movement session closes',
  countFirstProduct.id,
);
await call(owner.token, 'close_shop_session', { p_session_id: laterSession });

// Direct count_submit versus a canonical writer on the same CLOSING session.
// The count holds the session/product boundary after its canonical insert; the
// writer starts concurrently, waits on that boundary, then fails the ACTIVE gate.
const directCountWinsSession = await startActiveRaceSession();
const directCountWinsProduct = await product('Direct count wins writer');
assert.equal(
  (
    await call(owner.token, 'inventory_opening_balance', {
      p_envelope: openingEnvelope(directCountWinsProduct.id, directCountWinsSession),
    })
  ).code,
  'opening_recorded',
);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: directCountWinsSession,
  p_blind_contract: 3,
});
const directCountWinsScope = await call(worker.token, 'list_count_scope', {
  p_shop_id: shopId,
  p_session_id: directCountWinsSession,
});
const directCountWinsOperation = makeCountOperationFor(
  directCountWinsSession,
  directCountWinsScope,
);
const directCountWinsBarrier = randomUUID();
sql(
  `insert into public.inventory_test_barriers_local(barrier_id) values ('${directCountWinsBarrier}')`,
);
const directHeldCount = rpc(worker.token, 'submit_count_and_wait_barrier_local', {
  p_envelope: directCountWinsOperation,
  p_barrier_id: directCountWinsBarrier,
});
await waitForInventoryBarrier('submit_count_and_wait_barrier_local');
const directLosingWriteOff = envelope(
  'inventory.write_off',
  {
    writeOffId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: directCountWinsProduct.id,
        quantityThousandths: '1000',
        reasonCode: 'damaged',
      },
    ],
  },
  { actor: owner, session: directCountWinsSession },
);
const directWaitingWriter = call(owner.token, 'inventory_write_off', {
  p_envelope: directLosingWriteOff,
});
await waitForLocalFunctionLock('inventory_write_off');
await releaseBarrier(directCountWinsBarrier);
const [directCountResult, directWriterResult] = await Promise.all([
  directHeldCount,
  directWaitingWriter,
]);
assert.equal(directCountResult.response.status, 200, JSON.stringify(directCountResult.body));
assert.equal(directCountResult.body.code, 'stock_count_recorded');
assert.equal(directWriterResult.code, 'session_not_active');
const directCountSnapshotQuery = `select c.inventory_watermark_basis||':'||c.inventory_ledger_watermark::text||':'||l.expected_quantity::text||':'||(select coalesce(sum(m.quantity_delta),0)::text from public.inventory_movements m where m.shop_id=c.shop_id and m.product_id=l.product_id)||':'||(select coalesce(max(m.ledger_seq),0)::text from public.inventory_movements m where m.shop_id=c.shop_id and m.ledger_seq is not null)||':'||(select count(*)::text from public.inventory_movements m where m.shop_id=c.shop_id and m.product_id=l.product_id and m.movement_type='write_off')||':'||l.counted_quantity::text||':'||c.validity::text from public.stock_counts c join public.stock_count_lines l on l.shop_id=c.shop_id and l.count_id=c.id where c.shop_id='${shopId}' and c.id='${directCountWinsOperation.payload.countId}' and l.product_id='${directCountWinsProduct.id}'`;
const directCountBaseline = sql(directCountSnapshotQuery);
const [
  directBasis,
  directWatermark,
  directExpected,
  directBalance,
  directMaxSequence,
  directWriteOffs,
  directCountedQuantity,
  directValidity,
] = directCountBaseline.split(':');
assert.equal(directBasis, 'recorded');
assert.equal(
  directWatermark,
  directMaxSequence,
  'the captured watermark equals the maximum sequenced movement in the count snapshot',
);
assert.equal(
  directExpected,
  directBalance,
  'count baseline excludes the writer rejected after count won',
);
assert.equal(directWriteOffs, '0', 'count winner has no movement from the blocked writer');
assert.equal(directCountedQuantity, '0.000', 'counted quantity remains the submitted zero');
assert.equal(directValidity, 'valid', 'count validity remains unchanged after the writer rejects');
const directCountAfterRejectedWriter = sql(directCountSnapshotQuery);
const [, , , , , , directCountedQuantityAfter, directValidityAfter] =
  directCountAfterRejectedWriter.split(':');
assert.equal(directCountedQuantityAfter, directCountedQuantity);
assert.equal(directValidityAfter, directValidity);
assert.equal(
  directCountAfterRejectedWriter,
  directCountBaseline,
  'the losing writer leaves watermark, basis, expected quantity, counted quantity, and count status unchanged',
);
sql(
  `delete from public.inventory_test_barriers_local where barrier_id='${directCountWinsBarrier}'`,
);
await call(owner.token, 'close_shop_session', { p_session_id: directCountWinsSession });

console.log(
  'Sprint 11.4b API flow passed: Worker count, replay/conflict, concurrent submission, canonical status/reveal, sanitized Owner read, committed Owner adjustment, deferred integrity, and seven physical-writer/CLOSING matrices with both lock winners.',
);

console.log(
  'Inventory API tests passed: 10-way receipt races, over-receipt, 20 sale/receipt races, opening races/stress, faults, inventory-only operations, and exact fractional aggregates.',
);
