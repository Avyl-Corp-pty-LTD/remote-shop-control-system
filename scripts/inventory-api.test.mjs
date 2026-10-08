import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const url = requireLocalUrl(env.API_URL);
const databaseUrl = new URL(env.DB_URL);
assert.equal(databaseUrl.protocol, 'postgresql:');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(databaseUrl.hostname));
assert.equal(databaseUrl.port, '54332');
assert.equal(databaseUrl.pathname, '/postgres');
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey);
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
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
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
])
  assert.equal(
    (await admin('/rest/v1/shop_memberships', 'POST', { shop_id: shopId, user_id: user.id, role }))
      .response.status,
    201,
  );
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
await call(owner.token, 'create_supplier', {
  p_supplier_id: supplierId,
  p_shop_id: shopId,
  p_name: 'Synthetic Supplier',
});
await call(owner.token, 'rename_supplier', {
  p_supplier_id: supplierId,
  p_name: 'Synthetic Supplier Renamed',
});
await call(owner.token, 'set_supplier_active', { p_supplier_id: supplierId, p_is_active: false });
await call(owner.token, 'set_supplier_active', { p_supplier_id: supplierId, p_is_active: true });
await call(owner.token, 'rename_supplier', {
  p_supplier_id: supplierId,
  p_name: 'Synthetic Supplier',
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
const inventoryOnly = await product('Inventory only', 'each', 'not_for_sale');
const tray = await product('Conversion input', 'litre');
const output = await product('Conversion output', 'litre');
const writeOffProduct = await product('Write-off stock');
const openingProduct = await product('Opening stock');
const secondOpeningProduct = await product('Second opening stock');

let seq = 0;
const deviceId = randomUUID();
function envelope(
  operationType,
  payload,
  { operationId = randomUUID(), actor = worker, dependencies = [], session = sessionId } = {},
) {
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
  const salePayload =
    operationType === 'sale.create' && payload?.payments === undefined
      ? { ...payload, payments: autoPayments }
      : payload;
  return {
    envelopeVersion: 1,
    operationId,
    operationType,
    payloadVersion: operationType === 'sale.create' ? 2 : 1,
    shopId,
    actorId: actor.id,
    deviceId,
    localSequence: seq,
    shopSessionId: session,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: dependencies,
    payload: salePayload,
  };
}
const movementRows = async (productId) =>
  rows(
    'inventory_movement_view',
    `shop_id=eq.${shopId}&product_id=eq.${productId}&select=id,quantity_delta_thousandths,movement_type,recorded_at,sale_line_id,receipt_line_id,conversion_line_id,write_off_line_id,opening_line_id,operation_id,shop_session_id,actor_user_id,product_id`,
  );
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
  const result = await call(owner.token, 'purchase_record', { p_envelope: op });
  assert.equal(result.code, 'purchase_recorded');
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
const duplicatePurchaseResult = await call(owner.token, 'purchase_record', {
  p_envelope: envelope('purchase.record', duplicatePurchasePayload, { actor: owner }),
});
assert.equal(
  duplicatePurchaseResult.code,
  'invalid_payload',
  'duplicate client line IDs are rejected before writes',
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
assert.equal(purchaseEntityConflict.code, 'entity_id_conflict');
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
let saleMoves = await movementRows(saleProduct.id);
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
assert.equal((await movementRows(saleProduct.id)).length, 1, 'changed payload adds no movement');
assert.equal((await rows('sales', `shop_id=eq.${shopId}&id=eq.${saleId}&select=id`)).length, 1);
assert.equal(
  (await rows('sale_lines', `shop_id=eq.${shopId}&sale_id=eq.${saleId}&select=id`)).length,
  1,
);
const digitalSaleId = randomUUID();
const digitalSale = await call(worker.token, 'create_sale', {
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
  worker.token,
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
const receipt2 = {
  receiptId: randomUUID(),
  purchaseId,
  lines: [{ receiptLineId: randomUUID(), purchaseLineId, quantityThousandths: '5000' }],
};
assert.equal(
  (
    await call(worker.token, 'purchase_receive', {
      p_envelope: envelope('purchase.receive', receipt2),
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
  received_thousandths: '11000',
  outstanding_thousandths: '0',
  over_received_thousandths: '1000',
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
  1,
  'Worker retains required receiving quantity visibility',
);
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
assert.equal(emergencyResult.code, 'emergency_stock_recorded');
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
    await call(worker.token, 'inventory_convert', {
      p_envelope: envelope('inventory.convert', conversionPayload),
    })
  ).code,
  'conversion_recorded',
);
assert.equal((await movementRows(tray.id)).length, 1);
assert.equal((await movementRows(output.id)).length, 1);
assert.equal(
  (
    await rows(
      'conversion_line_view',
      `shop_id=eq.${shopId}&conversion_id=eq.${conversionId}&select=declared_loss_thousandths`,
    )
  ).filter((x) => x.declared_loss_thousandths !== '0').length,
  1,
);

assert.equal((await movementRows(tray.id))[0].quantity_delta_thousandths, '-1000');
for (const [lossValue, expectedCode] of [
  ['1001', 'conversion_invalid'],
  ['-1', 'invalid_payload'],
]) {
  const invalidLoss = await call(worker.token, 'inventory_convert', {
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
const equalLossInput = await product('Declared loss equals input', 'litre');
const equalLossOutput = await product('Declared loss equal output', 'litre');
assert.equal(
  (
    await call(worker.token, 'inventory_convert', {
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
const invalidLossPrecisionInput = await product('Declared loss precision', 'each');
const invalidLossPrecisionOutput = await product('Declared loss precision output', 'each');
const invalidLossPrecision = await call(worker.token, 'inventory_convert', {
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

// Worker write-off posts immediately and may produce negative stock.
const writeOff = await call(worker.token, 'inventory_write_off', {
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
assert.equal(writeOff.code, 'write_off_recorded');
assert.equal((await movementRows(writeOffProduct.id))[0].quantity_delta_thousandths, '-2000');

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
const workerBalance = await request(
  `/rest/v1/inventory_balance_view?shop_id=eq.${shopId}&product_id=eq.${saleProduct.id}&select=expected_quantity_thousandths`,
  { token: worker.token },
);
assert.equal(workerBalance.response.status, 200);
assert.equal(workerBalance.body[0].expected_quantity_thousandths, '9000');
const noAdjust = await admin('/rest/v1/rpc/adjust_inventory', 'POST', {});
assert.equal(noAdjust.response.status, 404);

// Receipt replay and receipt-ID uniqueness under real concurrent PostgREST calls.
const replayProduct = await product('Receipt replay race');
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

const conflictProduct = await product('Receipt ID conflict race');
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

// Concurrent over-receipts both post physical reality without clipping.
const overReceiptProduct = await product('Concurrent over receipt');
const overReceiptPurchase = await recordPurchase(overReceiptProduct.id, '100000');
const overReceipts = await Promise.all([
  receiptResult(envelope('purchase.receive', makeReceipt(overReceiptPurchase, '60000'))),
  receiptResult(envelope('purchase.receive', makeReceipt(overReceiptPurchase, '60000'))),
]);
assert.deepEqual(
  overReceipts.map((x) => x.code),
  ['receipt_recorded', 'receipt_recorded'],
);
const overFulfilment = await rows(
  'purchase_line_fulfilment_view',
  `shop_id=eq.${shopId}&purchase_line_id=eq.${overReceiptPurchase.lineId}&select=purchased_thousandths,received_thousandths,outstanding_thousandths,over_received_thousandths`,
);
assert.deepEqual(overFulfilment[0], {
  purchased_thousandths: '100000',
  received_thousandths: '120000',
  outstanding_thousandths: '0',
  over_received_thousandths: '20000',
});
assert.equal(
  (await movementRows(overReceiptProduct.id)).reduce(
    (n, x) => n + BigInt(x.quantity_delta_thousandths),
    0n,
  ),
  120000n,
);

// Twenty repeated sale/receipt races prove both writers can commit without a balance lock.
const saleReceiptProduct = await product('Sale receipt race');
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
  saleReceiptMovements.reduce((n, x) => n + BigInt(x.quantity_delta_thousandths), 0n),
  0n,
);

async function heldOperation(env, productIds, lock = 'share', seconds = 1) {
  return rpc(owner.token, 'submit_inventory_while_holding_products_local', {
    p_envelope: env,
    p_product_ids: productIds,
    p_lock: lock,
    p_seconds: seconds,
  });
}
async function controlledRace(heldEnv, productIds, lock, contender) {
  const held = heldOperation(heldEnv, productIds, lock, 1.2);
  await delay(120);
  const competing = contender();
  const [heldResult, competingResult] = await Promise.all([held, competing]);
  assert.equal(heldResult.response.status, 200, JSON.stringify(heldResult.body));
  assert.equal(competingResult.response.status, 200, JSON.stringify(competingResult.body));
  return {
    held: Array.isArray(heldResult.body) ? heldResult.body[0] : heldResult.body,
    competing: Array.isArray(competingResult.body) ? competingResult.body[0] : competingResult.body,
  };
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
assert.equal(saleFirst.held.code, 'sale_recorded');
assert.equal(saleFirst.competing.code, 'opening_already_initialized');
assert.equal(
  (
    await rows(
      'inventory_openings',
      `shop_id=eq.${shopId}&id=eq.${saleFirstOpeningEnv.payload.openingId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (await movementRows(saleFirstProduct.id)).filter((x) => x.movement_type === 'sale').length,
  1,
);
assert.equal(
  (await movementRows(saleFirstProduct.id)).filter((x) => x.movement_type === 'opening_balance')
    .length,
  0,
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
assert.equal(receiptFirst.held.code, 'receipt_recorded');
assert.equal(receiptFirst.competing.code, 'opening_already_initialized');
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

// Conversion input and output each initialize products; an opening queued behind
// either conversion must reject after the conversion commits.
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
  assert.equal(race.held.code, 'conversion_recorded');
  assert.equal(race.competing.code, 'opening_already_initialized');
}

// Opening-first conversion races cover both roles: the conversion waits for the
// opening FOR UPDATE lock, then records its physical input/output movement.
for (const role of ['input', 'output']) {
  const target = await product(`Opening first conversion ${role}`);
  const peer = await product(`Opening first conversion ${role} peer`);
  const openingEnv = openingEnvelope(target.id);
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
assert.equal(writeOffFirst.held.code, 'write_off_recorded');
assert.equal(writeOffFirst.competing.code, 'opening_already_initialized');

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

const reverseA = await product('Reverse lock A');
const reverseB = await product('Reverse lock B');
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
  const writeOffEnv = envelope('inventory.write_off', {
    writeOffId: randomUUID(),
    lines: [
      { lineId: randomUUID(), productId: p.id, quantityThousandths: '1000', reasonCode: 'lost' },
    ],
  });
  const results = await Promise.all([
    rpc(owner.token, 'inventory_opening_balance', { p_envelope: opening }),
    rpc(worker.token, 'inventory_write_off', { p_envelope: writeOffEnv }),
  ]);
  assert.ok(
    results.every((x) => x.response.status === 200),
    JSON.stringify(results.map((x) => x.body)),
  );
  const resultBodies = results.map((x) => (Array.isArray(x.body) ? x.body[0] : x.body));
  assert.equal(resultBodies.filter((x) => x.code === 'write_off_recorded').length, 1);
  assert.ok(
    resultBodies.some(
      (x) => x.code === 'opening_recorded' || x.code === 'opening_already_initialized',
    ),
  );
  const history = await movementRows(p.id);
  const openMove = history.find((x) => x.movement_type === 'opening_balance');
  const offMove = history.find((x) => x.movement_type === 'write_off');
  if (openMove) {
    assert.ok(offMove);
    assert.ok(new Date(openMove.recorded_at).getTime() <= new Date(offMove.recorded_at).getTime());
  } else {
    assert.ok(resultBodies.some((x) => x.code === 'opening_already_initialized'));
  }
}

// Competing operation IDs for one conversion ID produce one complete winner.
const conversionRaceInput = await product('Conversion ID race input');
const conversionRaceOutput = await product('Conversion ID race output');
const racedConversionId = randomUUID();
const racedInputLine = randomUUID();
const racedOutputLine = randomUUID();
const conversionRace = await Promise.all(
  Array.from({ length: 10 }, () =>
    call(worker.token, 'inventory_convert', {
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
const unexpectedUniqueEnv = envelope(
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
const faultSaleProduct = await product('Sale movement fault');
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

const faultReceiptProduct = await product('Receipt movement fault');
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

const faultEmergencyProduct = await product('Emergency movement fault', 'each', 'not_for_sale');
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
  'emergency_stock_recorded',
);

const faultConversionInput = await product('Conversion movement fault input');
const faultConversionOutput = await product('Conversion movement fault output');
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

const faultWriteOffProduct = await product('Writeoff finish fault');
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
  worker.token,
  false,
);
assert.equal(uninitialized[0].is_initialized, false);
assert.equal(uninitialized[0].movement_count, 0);
assert.equal(
  (await call(owner.token, 'inventory_opening_balance', { p_envelope: faultOpeningEnv })).code,
  'opening_recorded',
);

// Finish and deferred faults on receipt/conversion also roll back every effect.
const finishReceiptProduct = await product('Receipt finish fault');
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

const finishConversionInput = await product('Conversion finish fault input');
const finishConversionOutput = await product('Conversion finish fault output');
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

const deferredInput = await product('Deferred fault input');
const deferredOutput = await product('Deferred fault output');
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
const activationSaleProduct = await product('Activation sale race');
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

const activationReceiptProduct = await product('Activation receipt race', 'each', 'not_for_sale');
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
const nfsConversionOutput = await product(
  'Inventory only conversion output',
  'each',
  'not_for_sale',
);
assert.equal(
  (
    await call(worker.token, 'inventory_convert', {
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
const nfsConversionInput = await product('Inventory only conversion input', 'each', 'not_for_sale');
assert.equal(
  (
    await call(worker.token, 'inventory_convert', {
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
const nfsWriteoff = await product('Inventory only writeoff', 'each', 'not_for_sale');
assert.equal(
  (
    await call(worker.token, 'inventory_write_off', {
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
  assert.ok((await movementRows(initialized.id)).length > 0);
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
  ['333', await product('Fractional out 333', 'litre')],
  ['167', await product('Fractional out 167', 'litre')],
]) {
  assert.equal(
    (
      await call(worker.token, 'inventory_convert', {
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
  worker.token,
  false,
);
assert.deepEqual(fractionalBalance[0], {
  expected_quantity_thousandths: '1250',
  movement_count: 4,
  is_negative: false,
  is_initialized: true,
});
const fulfilment100 = await recordPurchase(saleProduct.id, '100000');
for (const qty of ['80000', '20000', '5000']) {
  assert.equal(
    (await receiptResult(envelope('purchase.receive', makeReceipt(fulfilment100, qty)))).code,
    'receipt_recorded',
  );
}
const exactFulfilment = await rows(
  'purchase_line_fulfilment_view',
  `shop_id=eq.${shopId}&purchase_line_id=eq.${fulfilment100.lineId}&select=purchased_thousandths,received_thousandths,outstanding_thousandths,over_received_thousandths`,
);
assert.deepEqual(exactFulfilment[0], {
  purchased_thousandths: '100000',
  received_thousandths: '105000',
  outstanding_thousandths: '0',
  over_received_thousandths: '5000',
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
await call(foreignOwner.token, 'create_supplier', {
  p_supplier_id: foreignSupplierId,
  p_shop_id: foreignShopId,
  p_name: 'Foreign Synthetic Supplier',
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
assert.equal(
  (
    await call(foreignOwner.token, 'purchase_record', {
      p_envelope: foreignEnvelope('purchase.record', {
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
      }),
    })
  ).code,
  'purchase_recorded',
);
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
async function expectInactiveSessionMatrix(targetSession, expectedCode, blockOpening = false) {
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
  const inProduct = await product(`Session conversion input ${randomUUID()}`);
  const outProduct = await product(`Session conversion output ${randomUUID()}`);
  await expectSessionCode(
    'inventory.convert',
    'inventory_convert',
    freshConversionPayload(inProduct.id, outProduct.id),
    worker,
    targetSession,
    expectedCode,
  );
  const woProduct = await product(`Session writeoff ${randomUUID()}`);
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
    worker,
    targetSession,
    expectedCode,
  );
  if (blockOpening) {
    const openProduct = await product(`Session opening ${randomUUID()}`);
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

await transition('begin_shop_closing', sessionId);
await expectInactiveSessionMatrix(sessionId, 'session_not_active', true);
await transition('resume_shop_trading', sessionId);
await transition('begin_shop_closing', sessionId);
await transition('close_shop_session', sessionId);

// A CLOSED latest session is permitted for owner procurement and bootstrap opening,
// but cannot receive, convert, write off, or record emergency stock.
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
assert.equal(
  (await call(owner.token, 'purchase_record', { p_envelope: closedPurchaseEnv })).code,
  'purchase_recorded',
);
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
assert.equal(
  (await call(owner.token, 'purchase_record', { p_envelope: openStatePurchase })).code,
  'purchase_recorded',
);
const stalePurchase = structuredClone(openStatePurchase);
stalePurchase.operationId = randomUUID();
stalePurchase.localSequence = ++seq;
stalePurchase.payload.purchaseId = randomUUID();
stalePurchase.payload.lines[0].lineId = randomUUID();
stalePurchase.shopSessionId = sessionId;
const stalePurchaseResult = await call(owner.token, 'purchase_record', {
  p_envelope: stalePurchase,
});
assert.equal(stalePurchaseResult.state, 'needs_attention');
assert.equal(stalePurchaseResult.code, 'session_not_current');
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

console.log(
  'Inventory API tests passed: 10-way receipt races, over-receipt, 20 sale/receipt races, opening races/stress, faults, inventory-only operations, and exact fractional aggregates.',
);
