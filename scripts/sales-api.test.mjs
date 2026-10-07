import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const url = requireLocalUrl(env.API_URL);
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');
const roundingVectors = JSON.parse(
  await readFile('tests/fixtures/sale-rounding-vectors.json', 'utf8'),
);
for (const name of await readdir('supabase/migrations')) {
  if (!name.endsWith('.sql')) continue;
  const migration = await readFile(`supabase/migrations/${name}`, 'utf8');
  assert.doesNotMatch(
    migration,
    /fault.inject|sales_api_fixture/i,
    'production migrations contain no sales fault fixture',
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
const admin = (path, method, body) =>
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
  const nonce = randomUUID();
  const email = `${prefix}-${nonce}@example.test`;
  const password = `Sales-${randomUUID()}-Aa9!`;
  const created = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.response.status, 200, JSON.stringify(created.body));
  return { id: created.body.id, email, token: await login(email, password) };
}
async function mustRpc(token, name, args) {
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return Array.isArray(result.body) ? result.body[0] : result.body;
}
const nonce = randomUUID();
const owner = await newUser('sales-owner');
const worker = await newUser('sales-worker');
const otherWorker = await newUser('sales-other-worker');
const shopId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: shopId, name: `Synthetic sales ${nonce}` })).response
    .status,
  201,
);
for (const [user, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
  [otherWorker, 'worker'],
]) {
  const membership = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: user.id,
    role,
  });
  assert.equal(membership.response.status, 201, JSON.stringify(membership.body));
}
const sessionId = randomUUID();
await mustRpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });

const paraffinId = randomUUID();
const paraffinPriceId = randomUUID();
await mustRpc(owner.token, 'create_product', {
  p_product_id: paraffinId,
  p_shop_id: shopId,
  p_name: 'Synthetic paraffin',
  p_kind: 'physical',
  p_unit_code: 'litre',
  p_pricing_mode: 'fixed',
  p_price_id: paraffinPriceId,
  p_price_cents: 2000,
});
const serviceId = randomUUID();
await mustRpc(owner.token, 'create_product', {
  p_product_id: serviceId,
  p_shop_id: shopId,
  p_name: 'Synthetic digital service',
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'entered_at_sale',
  p_price_id: null,
  p_price_cents: null,
});
const foreignShopId = randomUUID();
assert.equal(
  (
    await admin('/rest/v1/shops', 'POST', {
      id: foreignShopId,
      name: `Synthetic foreign shop ${nonce}`,
    })
  ).response.status,
  201,
);
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: foreignShopId,
      user_id: owner.id,
      role: 'owner',
    })
  ).response.status,
  201,
);
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: foreignShopId,
      user_id: worker.id,
      role: 'worker',
    })
  ).response.status,
  201,
);
const foreignSessionId = randomUUID();
await mustRpc(owner.token, 'open_shop_session', {
  p_session_id: foreignSessionId,
  p_shop_id: foreignShopId,
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: foreignSessionId });
const foreignProductId = randomUUID();
const foreignPriceId = randomUUID();
await mustRpc(owner.token, 'create_product', {
  p_product_id: foreignProductId,
  p_shop_id: foreignShopId,
  p_name: 'Foreign synthetic item',
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: foreignPriceId,
  p_price_cents: 500,
});
const fixedProductId = randomUUID();
const fixedPriceId = randomUUID();
await mustRpc(owner.token, 'create_product', {
  p_product_id: fixedProductId,
  p_shop_id: shopId,
  p_name: 'Synthetic fixed item',
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: fixedPriceId,
  p_price_cents: 2500,
});
const lowPriceProductId = randomUUID();
const lowPriceId = randomUUID();
await mustRpc(owner.token, 'create_product', {
  p_product_id: lowPriceProductId,
  p_shop_id: shopId,
  p_name: 'Synthetic one cent item',
  p_kind: 'physical',
  p_unit_code: 'litre',
  p_pricing_mode: 'fixed',
  p_price_id: lowPriceId,
  p_price_cents: 1,
});
const maximumCents = '9223372036854775807';
const highPriceProductId = randomUUID();
const highPriceId = randomUUID();
await mustRpc(owner.token, 'create_product', {
  p_product_id: highPriceProductId,
  p_shop_id: shopId,
  p_name: 'Synthetic range boundary',
  p_kind: 'physical',
  p_unit_code: 'litre',
  p_pricing_mode: 'fixed',
  p_price_id: highPriceId,
  p_price_cents: maximumCents,
});

const deviceId = randomUUID();
let sequence = 0;
function envelope(
  payload,
  {
    operationId = randomUUID(),
    actorId = worker.id,
    targetSession = sessionId,
    targetShop = shopId,
    device = deviceId,
    seq,
    clientCreatedAt = new Date().toISOString(),
    payloadVersion = 2,
  } = {},
) {
  sequence += 1;
  const rawTotal = (payload?.lines ?? []).reduce(
    (sum, line) => sum + BigInt(line.expectedLineTotalCents ?? line.unitPriceCents ?? '0'),
    0n,
  );
  const maxPayment = 9223372036854775807n;
  const defaultPayments =
    rawTotal <= maxPayment
      ? [{ paymentId: randomUUID(), method: 'cash', amountCents: String(rawTotal) }]
      : [
          { paymentId: randomUUID(), method: 'cash', amountCents: String(maxPayment) },
          {
            paymentId: randomUUID(),
            method: 'card',
            amountCents: String(rawTotal - maxPayment),
            terminalApproved: true,
          },
        ];
  return {
    envelopeVersion: 1,
    operationId,
    operationType: 'sale.create',
    payloadVersion,
    shopId: targetShop,
    actorId,
    deviceId: device,
    localSequence: seq ?? sequence,
    shopSessionId: targetSession,
    clientCreatedAt,
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload:
      payloadVersion === 2 && payload?.payments === undefined
        ? { ...payload, payments: defaultPayments }
        : payload,
  };
}
const fixedLine = (
  productId,
  priceId,
  quantityThousandths,
  expectedLineTotalCents,
  lineId = randomUUID(),
) => ({
  lineId,
  productId,
  pricingMode: 'fixed',
  quantityThousandths: String(quantityThousandths),
  priceId,
  expectedLineTotalCents: String(expectedLineTotalCents),
});
const enteredLine = (productId, unitPriceCents, lineId = randomUUID()) => ({
  lineId,
  productId,
  pricingMode: 'entered_at_sale',
  quantityThousandths: '1000',
  unitPriceCents: String(unitPriceCents),
});
async function createSale(token, requestEnvelope) {
  const result = await rpc(token, 'create_sale', { p_envelope: requestEnvelope });
  assert.equal(
    result.response.status,
    200,
    JSON.stringify({ body: result.body, payload: requestEnvelope.payload }),
  );
  return result.body;
}
async function rows(table, query) {
  const result = await admin(`/rest/v1/${table}?${query}`, 'GET');
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body;
}

// The same money-rounding vectors drive domain Vitest and create_sale. Litre supports
// every thousandth used here, so unit precision does not mask arithmetic behavior.
for (const vector of roundingVectors) {
  const productId = randomUUID();
  const priceId = randomUUID();
  await mustRpc(owner.token, 'create_product', {
    p_product_id: productId,
    p_shop_id: shopId,
    p_name: `Rounding ${vector.name}`,
    p_kind: 'physical',
    p_unit_code: 'litre',
    p_pricing_mode: 'fixed',
    p_price_id: priceId,
    p_price_cents: vector.unitPriceCents,
  });
  const vectorProduct = await request(
    `/rest/v1/inventory_item_view?shop_id=eq.${shopId}&id=eq.${productId}&select=unit_code`,
    { token: owner.token },
  );
  assert.equal(vectorProduct.response.status, 200, JSON.stringify(vectorProduct.body));
  assert.equal(
    vectorProduct.body[0].unit_code,
    'litre',
    `${vector.name} uses a decimal-capable unit`,
  );
  const expected = vector.resultCents ?? '1';
  const payload = {
    saleId: randomUUID(),
    lines: [fixedLine(productId, priceId, vector.quantityThousandths, expected)],
  };
  const result = await createSale(worker.token, envelope(payload));
  if (vector.code) {
    assert.equal(result.state, 'rejected', vector.name);
    assert.equal(result.code, vector.code, vector.name);
    assert.equal(
      (await rows('sales', `shop_id=eq.${shopId}&id=eq.${payload.saleId}&select=id`)).length,
      0,
    );
  } else {
    assert.equal(result.state, 'accepted', `${vector.name}: ${JSON.stringify(result)}`);
    const line = await rows(
      'sale_line_read_view',
      `shop_id=eq.${shopId}&sale_id=eq.${payload.saleId}&select=line_total_cents`,
    );
    assert.equal(line.length, 1);
    assert.equal(line[0].line_total_cents, vector.resultCents, vector.name);
  }
}

// Fixed paraffin, fractional quantity, a digital line, and two distinct lines for one product.
const basePayload = {
  saleId: randomUUID(),
  lines: [
    fixedLine(paraffinId, paraffinPriceId, 1500, 3000),
    enteredLine(serviceId, 125),
    fixedLine(fixedProductId, fixedPriceId, 1000, 2500),
    fixedLine(fixedProductId, fixedPriceId, 1000, 2500),
  ],
};
const baseEnvelope = envelope(basePayload);
const accepted = await createSale(worker.token, baseEnvelope);
assert.equal(accepted.state, 'accepted', JSON.stringify(accepted));
assert.equal(accepted.code, 'sale_recorded');
assert.deepEqual(accepted.metadata.entity_refs, [{ type: 'sale', id: basePayload.saleId }]);
assert.equal(
  (await createSale(worker.token, baseEnvelope)).replayed,
  true,
  'ordinary accepted replay is stable',
);
const storedSale = await rows(
  'sales',
  `shop_id=eq.${shopId}&id=eq.${basePayload.saleId}&select=id,total_cents,operation_id,actor_user_id`,
);
assert.equal(storedSale.length, 1);
assert.equal(storedSale[0].total_cents, 8125);
const storedLines = await rows(
  'sale_line_read_view',
  `shop_id=eq.${shopId}&sale_id=eq.${basePayload.saleId}&select=line_id,line_number,product_name,quantity_thousandths,unit_price_cents,line_total_cents,product_price_id&order=line_number.asc`,
);
assert.equal(storedLines.length, 4);
assert.deepEqual(
  storedLines.map((line) => line.line_number),
  [1, 2, 3, 4],
);
assert.equal(storedLines[0].quantity_thousandths, '1500');
assert.equal(storedLines[0].product_name, 'Synthetic paraffin');
assert.equal(storedLines[0].line_total_cents, '3000');
assert.equal(storedLines[0].product_price_id, paraffinPriceId);
assert.equal(storedLines[1].quantity_thousandths, '1000');
assert.equal(storedLines[1].product_price_id, null);

// Dedicated Sprint 8 tender vectors keep payment behavior explicit.
for (const tenderCase of [
  {
    label: 'card only',
    payments: () => [
      { paymentId: randomUUID(), method: 'card', amountCents: '2500', terminalApproved: true },
    ],
    expectedCash: 0n,
    expectedCard: 2500n,
  },
  {
    label: 'mixed tender',
    payments: () => [
      { paymentId: randomUUID(), method: 'cash', amountCents: '1000' },
      { paymentId: randomUUID(), method: 'card', amountCents: '1500', terminalApproved: true },
    ],
    expectedCash: 1000n,
    expectedCard: 1500n,
  },
]) {
  const payload = {
    saleId: randomUUID(),
    lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500)],
    payments: tenderCase.payments(),
  };
  const result = await createSale(worker.token, envelope(payload));
  assert.equal(result.state, 'accepted', `${tenderCase.label}: ${JSON.stringify(result)}`);
  const tender = await rows(
    'sale_tender_view',
    `shop_id=eq.${shopId}&sale_id=eq.${payload.saleId}&select=cash_amount_cents,card_amount_cents,tender_recorded`,
  );
  assert.equal(BigInt(tender[0].cash_amount_cents), tenderCase.expectedCash);
  assert.equal(BigInt(tender[0].card_amount_cents), tenderCase.expectedCard);
  assert.equal(tender[0].tender_recorded, true);
  const effects = await rows(
    'cash_movement_view',
    `shop_id=eq.${shopId}&operation_id=eq.${result.operationId}&select=signed_delta_cents`,
  );
  assert.equal(
    effects.reduce((sum, row) => sum + BigInt(row.signed_delta_cents), 0n),
    tenderCase.expectedCash,
  );
}
const legacyV1Payload = {
  saleId: randomUUID(),
  lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500)],
};
const legacyV1 = await createSale(worker.token, envelope(legacyV1Payload, { payloadVersion: 1 }));
assert.equal(legacyV1.state, 'needs_attention');
assert.equal(legacyV1.code, 'payment_allocation_required');
assert.equal(
  (await rows('sales', `shop_id=eq.${shopId}&id=eq.${legacyV1Payload.saleId}&select=id`)).length,
  0,
);
assert.equal(
  (
    await rows(
      'cash_movement_view',
      `shop_id=eq.${shopId}&operation_id=eq.${legacyV1.operationId}&select=id`,
    )
  ).length,
  0,
);

// Real PostgREST privileges: authenticated identities cannot mutate either authoritative table.
for (const table of ['sales', 'sale_lines']) {
  const identity =
    table === 'sales'
      ? {
          id: randomUUID(),
          shop_id: shopId,
          operation_id: randomUUID(),
          shop_session_id: sessionId,
          actor_user_id: worker.id,
          total_cents: 1,
        }
      : {
          id: randomUUID(),
          shop_id: shopId,
          sale_id: basePayload.saleId,
          line_number: 90,
          product_id: paraffinId,
          product_name: 'forged',
          product_kind: 'physical',
          unit_code: 'litre',
          pricing_mode: 'fixed',
          quantity: 1,
          unit_price_cents: 1,
          line_total_cents: 1,
          product_price_id: paraffinPriceId,
        };
  const inserted = await request(`/rest/v1/${table}`, {
    token: owner.token,
    method: 'POST',
    body: identity,
  });
  assert.equal(inserted.response.status, 403);
  const patched = await request(`/rest/v1/${table}?shop_id=eq.${shopId}`, {
    token: owner.token,
    method: 'PATCH',
    body: table === 'sales' ? { total_cents: 9 } : { product_name: 'forged' },
  });
  assert.equal(patched.response.status, 403);
  const deleted = await request(`/rest/v1/${table}?shop_id=eq.${shopId}&id=eq.${identity.id}`, {
    token: owner.token,
    method: 'DELETE',
  });
  assert.equal(deleted.response.status, 403);
  const serviceWrite = await request(`/rest/v1/${table}`, {
    token: serviceKey,
    service: true,
    method: 'POST',
    body: identity,
  });
  assert.equal(serviceWrite.response.status, 403);
}
const anonSaleRead = await request(`/rest/v1/sales?shop_id=eq.${shopId}&select=id`);
assert.equal(anonSaleRead.response.status, 401);
const anonSaleWrite = await request('/rest/v1/sales', {
  method: 'POST',
  body: { id: randomUUID(), shop_id: shopId },
});
assert.equal(anonSaleWrite.response.status, 401);
const anonCreateSale = await rpc(anonKey, 'create_sale', { p_envelope: baseEnvelope });
assert.equal(anonCreateSale.response.status, 401);
await mustRpc(owner.token, 'rename_product', {
  p_product_id: paraffinId,
  p_name: 'Renamed synthetic paraffin',
});
assert.equal(
  (
    await rows(
      'sale_line_read_view',
      `shop_id=eq.${shopId}&sale_id=eq.${basePayload.saleId}&select=product_name&order=line_number.asc`,
    )
  )[0].product_name,
  'Synthetic paraffin',
  'historical read uses stored product name snapshot',
);
const crossShopReuse = await createSale(
  worker.token,
  envelope(
    {
      saleId: basePayload.saleId,
      lines: [fixedLine(foreignProductId, foreignPriceId, 1000, 500, basePayload.lines[0].lineId)],
    },
    { targetShop: foreignShopId, targetSession: foreignSessionId },
  ),
);
assert.equal(crossShopReuse.state, 'accepted', 'sale and line UUIDs are scoped by shop');
assert.equal(
  (await rows('sales', `shop_id=eq.${foreignShopId}&id=eq.${basePayload.saleId}&select=id`)).length,
  1,
);

// Changed order changes semantic identity and leaves the original sale untouched.
const changedOrder = {
  ...baseEnvelope,
  payload: { ...basePayload, lines: [...basePayload.lines].reverse() },
};
assert.equal((await createSale(worker.token, changedOrder)).code, 'operation_id_conflict');
assert.equal(
  (await rows('sale_lines', `shop_id=eq.${shopId}&sale_id=eq.${basePayload.saleId}&select=id`))
    .length,
  4,
);
assert.equal(
  (await rows('sales', `shop_id=eq.${shopId}&id=eq.${basePayload.saleId}&select=total_cents`))[0]
    .total_cents,
  8125,
);
assert.equal(
  (
    await createSale(
      worker.token,
      envelope({
        saleId: basePayload.saleId,
        lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500)],
      }),
    )
  ).code,
  'sale_id_conflict',
);
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500, basePayload.lines[0].lineId)],
    })
  ).code,
  'line_id_conflict',
);

// Ten concurrent identical requests share one authoritative claim and one stored sale.
const parallelPayload = {
  saleId: randomUUID(),
  lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500)],
};
const parallelEnvelope = envelope(parallelPayload);
const parallel = await Promise.all(
  Array.from({ length: 10 }, () => createSale(worker.token, parallelEnvelope)),
);
assert.equal(parallel.filter((x) => x.replayed === false).length, 1);
assert.equal(parallel.filter((x) => x.replayed === true).length, 9);
assert.ok(parallel.every((x) => x.state === 'accepted' && x.code === 'sale_recorded'));
assert.ok(
  parallel.every(
    (x) =>
      x.metadata.entity_refs?.length === 1 &&
      x.metadata.entity_refs[0].type === 'sale' &&
      x.metadata.entity_refs[0].id.toLowerCase() === parallelPayload.saleId.toLowerCase(),
  ),
  JSON.stringify(parallel),
);
assert.equal(
  (await rows('sales', `shop_id=eq.${shopId}&id=eq.${parallelPayload.saleId}&select=id`)).length,
  1,
);
assert.equal(
  (await rows('sale_lines', `shop_id=eq.${shopId}&sale_id=eq.${parallelPayload.saleId}&select=id`))
    .length,
  1,
);
assert.equal(
  (
    await rows(
      'sale_payment_view',
      `shop_id=eq.${shopId}&operation_id=eq.${parallelEnvelope.operationId}&select=id,method,amount_cents`,
    )
  ).length,
  1,
  'ten-way cash sale replay creates one payment fact',
);
const replayCashMovements = await rows(
  'cash_movement_view',
  `shop_id=eq.${shopId}&operation_id=eq.${parallelEnvelope.operationId}&select=id,movement_type,signed_delta_cents`,
);
assert.equal(replayCashMovements.length, 1, 'ten-way cash sale replay creates one movement');
assert.equal(replayCashMovements[0].movement_type, 'cash_sale');
assert.equal(replayCashMovements[0].signed_delta_cents, '2500');
assert.equal(
  (
    await rows(
      'operation_payloads',
      `shop_id=eq.${shopId}&operation_id=eq.${parallelEnvelope.operationId}&select=operation_id`,
    )
  ).length,
  1,
);

// Distinct operation identities racing for the same shop-scoped sale ID.
const collisionPayload = {
  saleId: randomUUID(),
  lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500)],
};
const collisionEnvelopes = Array.from({ length: 12 }, () =>
  envelope({
    saleId: collisionPayload.saleId,
    lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500)],
  }),
);
const collisionResults = await Promise.all(
  collisionEnvelopes.map((x) => createSale(worker.token, x)),
);
assert.equal(collisionResults.filter((x) => x.state === 'accepted').length, 1);
assert.equal(
  collisionResults.filter((x) => x.state === 'rejected' && x.code === 'sale_id_conflict').length,
  11,
);
assert.equal(
  (await rows('sales', `shop_id=eq.${shopId}&id=eq.${collisionPayload.saleId}&select=id`)).length,
  1,
);
for (const losing of collisionEnvelopes.filter(
  (_, index) => collisionResults[index].state !== 'accepted',
)) {
  assert.equal(
    (await rows('sales', `shop_id=eq.${shopId}&operation_id=eq.${losing.operationId}&select=id`))
      .length,
    0,
  );
  assert.equal(
    (
      await rows(
        'operations',
        `shop_id=eq.${shopId}&operation_id=eq.${losing.operationId}&select=state,result_code`,
      )
    )[0].result_code,
    'sale_id_conflict',
  );
}

// Twelve operations contend for one shop-scoped line UUID. Losing transactions leave no headers.
const racedLineId = randomUUID();
const lineCollisionEnvelopes = Array.from({ length: 12 }, () =>
  envelope({
    saleId: randomUUID(),
    lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500, racedLineId)],
  }),
);
const lineCollisionResults = await Promise.all(
  lineCollisionEnvelopes.map((x) => createSale(worker.token, x)),
);
assert.equal(
  lineCollisionResults.filter((x) => x.state === 'accepted').length,
  1,
  JSON.stringify(lineCollisionResults),
);
assert.equal(
  lineCollisionResults.filter((x) => x.state === 'rejected' && x.code === 'line_id_conflict')
    .length,
  11,
);
const winningLine = await rows(
  'sale_lines',
  `shop_id=eq.${shopId}&id=eq.${racedLineId}&select=sale_id`,
);
assert.equal(winningLine.length, 1);
for (const [index, contender] of lineCollisionEnvelopes.entries()) {
  if (lineCollisionResults[index].state === 'accepted') continue;
  assert.equal(
    (await rows('sales', `shop_id=eq.${shopId}&id=eq.${contender.payload.saleId}&select=id`))
      .length,
    0,
  );
  assert.equal(
    (
      await rows(
        'operations',
        `shop_id=eq.${shopId}&operation_id=eq.${contender.operationId}&select=result_code`,
      )
    )[0].result_code,
    'line_id_conflict',
  );
}
assert.equal(
  (await rows('sale_lines', `shop_id=eq.${shopId}&sale_id=eq.${collisionPayload.saleId}&select=id`))
    .length,
  1,
);

// Durable business classifications.
async function outcome(payload, options) {
  return createSale(worker.token, envelope(payload, options));
}
assert.equal((await outcome({ saleId: randomUUID(), lines: [] })).code, 'invalid_payload');
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(randomUUID(), randomUUID(), 1000, 100)],
    })
  ).code,
  'product_not_found',
);
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(paraffinId, randomUUID(), 1000, 2000)],
    })
  ).code,
  'price_reference_invalid',
);
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(paraffinId, fixedPriceId, 1000, 2000)],
    })
  ).code,
  'price_reference_invalid',
);
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(fixedProductId, foreignPriceId, 1000, 500)],
    })
  ).code,
  'price_reference_invalid',
);
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(foreignProductId, foreignPriceId, 1000, 500)],
    })
  ).code,
  'product_not_found',
);
assert.equal(
  (await outcome({ saleId: randomUUID(), lines: [fixedLine(serviceId, randomUUID(), 1000, 100)] }))
    .code,
  'line_pricing_mode_mismatch',
);
assert.equal(
  (await outcome({ saleId: randomUUID(), lines: [enteredLine(fixedProductId, 100)] })).code,
  'line_pricing_mode_mismatch',
);
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(fixedProductId, fixedPriceId, 1500, 3750)],
    })
  ).code,
  'quantity_invalid_for_unit',
);
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 1999)],
    })
  ).code,
  'line_total_mismatch',
);
const mismatchOutcome = await outcome({
  saleId: randomUUID(),
  lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 1999)],
});
assert.deepEqual(mismatchOutcome.metadata, {});
assert.equal(
  (await outcome({ saleId: randomUUID(), lines: [fixedLine(lowPriceProductId, lowPriceId, 1, 1)] }))
    .code,
  'line_amount_invalid',
);
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(highPriceProductId, highPriceId, 2000, 1)],
    })
  ).code,
  'amount_out_of_range',
);
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [
        fixedLine(highPriceProductId, highPriceId, 1000, maximumCents),
        fixedLine(highPriceProductId, highPriceId, 1000, maximumCents),
      ],
    })
  ).code,
  'amount_out_of_range',
);
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: Array.from({ length: 101 }, () => fixedLine(fixedProductId, fixedPriceId, 1000, 2500)),
    })
  ).code,
  'invalid_payload',
);
const duplicateLineId = randomUUID();
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [
        fixedLine(fixedProductId, fixedPriceId, 1000, 2500, duplicateLineId),
        fixedLine(fixedProductId, fixedPriceId, 1000, 2500, duplicateLineId),
      ],
    })
  ).code,
  'invalid_payload',
);
await mustRpc(owner.token, 'set_product_active', {
  p_product_id: fixedProductId,
  p_is_active: false,
});
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500)],
    })
  ).code,
  'product_inactive',
);
await mustRpc(owner.token, 'set_product_active', {
  p_product_id: fixedProductId,
  p_is_active: true,
});

// A price transition race may accept the old current price or classify it as superseded.
const racePricePayload = {
  saleId: randomUUID(),
  lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500)],
};
const priceRaceEnvelope = envelope(racePricePayload);
const priceRace = await Promise.all([
  createSale(worker.token, priceRaceEnvelope),
  mustRpc(owner.token, 'set_product_price', {
    p_price_id: randomUUID(),
    p_product_id: fixedProductId,
    p_price_cents: 2600,
  }),
]);
assert.ok(['accepted', 'needs_attention'].includes(priceRace[0].state));
if (priceRace[0].state === 'needs_attention') assert.equal(priceRace[0].code, 'price_superseded');
assert.equal(
  (await rows('sales', `shop_id=eq.${shopId}&id=eq.${racePricePayload.saleId}&select=id`)).length,
  priceRace[0].state === 'accepted' ? 1 : 0,
);
for (let iteration = 0; iteration < 3; iteration += 1) {
  const productId = randomUUID();
  const oldPriceId = randomUUID();
  const oldPriceCents = 3100 + iteration;
  await mustRpc(owner.token, 'create_product', {
    p_product_id: productId,
    p_shop_id: shopId,
    p_name: `Price race ${iteration}`,
    p_kind: 'physical',
    p_unit_code: 'litre',
    p_pricing_mode: 'fixed',
    p_price_id: oldPriceId,
    p_price_cents: oldPriceCents,
  });
  const payload = {
    saleId: randomUUID(),
    lines: [fixedLine(productId, oldPriceId, 1000, oldPriceCents)],
  };
  const [saleResult] = await Promise.all([
    createSale(worker.token, envelope(payload)),
    mustRpc(owner.token, 'set_product_price', {
      p_price_id: randomUUID(),
      p_product_id: productId,
      p_price_cents: oldPriceCents + 100,
    }),
  ]);
  assert.ok(saleResult.state === 'accepted' || saleResult.state === 'needs_attention');
  const stored = await rows('sales', `shop_id=eq.${shopId}&id=eq.${payload.saleId}&select=id`);
  assert.equal(stored.length, saleResult.state === 'accepted' ? 1 : 0);
  if (saleResult.state === 'accepted') {
    const line = await rows(
      'sale_line_read_view',
      `shop_id=eq.${shopId}&sale_id=eq.${payload.saleId}&select=product_price_id,unit_price_cents,line_total_cents`,
    );
    assert.deepEqual(line, [
      {
        product_price_id: oldPriceId,
        unit_price_cents: String(oldPriceCents),
        line_total_cents: String(oldPriceCents),
      },
    ]);
  } else {
    assert.equal(saleResult.code, 'price_superseded');
  }
  const oldPriceRow = await rows(
    'product_prices',
    `shop_id=eq.${shopId}&id=eq.${oldPriceId}&select=price_cents,superseded_at`,
  );
  assert.equal(oldPriceRow.length, 1);
  assert.equal(oldPriceRow[0].price_cents, oldPriceCents);
  if (saleResult.state === 'needs_attention') assert.notEqual(oldPriceRow[0].superseded_at, null);
}
assert.equal(
  (
    await outcome({
      saleId: randomUUID(),
      lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500)],
    })
  ).code,
  'price_superseded',
);
for (const clientCreatedAt of [
  '2020-01-01T00:00:00Z',
  new Date().toISOString(),
  '2030-01-01T00:00:00Z',
]) {
  const stalePayload = {
    saleId: randomUUID(),
    lines: [fixedLine(fixedProductId, fixedPriceId, 1000, 2500)],
  };
  const staleResult = await createSale(worker.token, envelope(stalePayload, { clientCreatedAt }));
  assert.equal(staleResult.state, 'needs_attention');
  assert.equal(staleResult.code, 'price_superseded');
  assert.equal(
    (await rows('sales', `shop_id=eq.${shopId}&id=eq.${stalePayload.saleId}&select=id`)).length,
    0,
  );
}

// Local-only fault hooks prove the whole PostgREST transaction rolls back at each failure point.
async function assertFaultRollback(fault, requestEnvelope, faultLineId = null) {
  const failed = await rpc(worker.token, 'create_sale_with_local_fault', {
    p_envelope: requestEnvelope,
    p_fault: fault,
    p_fault_line_id: faultLineId,
  });
  assert.equal(failed.response.status, 400, `${fault}: ${JSON.stringify(failed.body)}`);
  assert.equal(failed.body.code, 'P0001');
  assert.equal(
    (
      await rows(
        'operations',
        `shop_id=eq.${shopId}&operation_id=eq.${requestEnvelope.operationId}&select=operation_id`,
      )
    ).length,
    0,
  );
  assert.equal(
    (
      await rows(
        'operation_payloads',
        `shop_id=eq.${shopId}&operation_id=eq.${requestEnvelope.operationId}&select=operation_id`,
      )
    ).length,
    0,
  );
  assert.equal(
    (await rows('sales', `shop_id=eq.${shopId}&id=eq.${requestEnvelope.payload.saleId}&select=id`))
      .length,
    0,
  );
  assert.equal(
    (
      await rows(
        'sale_lines',
        `shop_id=eq.${shopId}&sale_id=eq.${requestEnvelope.payload.saleId}&select=id`,
      )
    ).length,
    0,
  );
}
const lineFaultPayload = {
  saleId: randomUUID(),
  lines: [
    fixedLine(paraffinId, paraffinPriceId, 1000, 2000),
    fixedLine(paraffinId, paraffinPriceId, 1000, 2000),
  ],
};
const lineFaultEnvelope = envelope(lineFaultPayload);
await assertFaultRollback('line_insert', lineFaultEnvelope, lineFaultPayload.lines[1].lineId);
const finishFaultEnvelope = envelope({
  saleId: randomUUID(),
  lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
});
await assertFaultRollback('finish', finishFaultEnvelope);
const deferredFaultEnvelope = envelope({
  saleId: randomUUID(),
  lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
});
await assertFaultRollback('deferred', deferredFaultEnvelope);
const lineFaultRetry = await createSale(worker.token, lineFaultEnvelope);
assert.equal(
  lineFaultRetry.state,
  'accepted',
  'same operation ID safely retries after transient injected failure',
);

// Worker reads only own sales; owner reads the shop; another worker and revoked worker read none.
const ownRead = await request(`/rest/v1/sale_read_view?shop_id=eq.${shopId}&select=sale_id`, {
  token: worker.token,
});
assert.equal(ownRead.response.status, 200, JSON.stringify(ownRead.body));
assert.ok(ownRead.body.some((row) => row.sale_id === basePayload.saleId));
const ownLineRead = await request(
  `/rest/v1/sale_line_read_view?shop_id=eq.${shopId}&sale_id=eq.${basePayload.saleId}&select=line_id`,
  { token: worker.token },
);
assert.equal(ownLineRead.response.status, 200);
assert.equal(ownLineRead.body.length, 4);
const otherRead = await request(`/rest/v1/sale_read_view?shop_id=eq.${shopId}&select=sale_id`, {
  token: otherWorker.token,
});
assert.equal(otherRead.response.status, 200);
assert.equal(otherRead.body.length, 0);
const otherLineRead = await request(
  `/rest/v1/sale_line_read_view?shop_id=eq.${shopId}&sale_id=eq.${basePayload.saleId}&select=line_id`,
  { token: otherWorker.token },
);
assert.equal(otherLineRead.response.status, 200);
assert.equal(otherLineRead.body.length, 0);
const ownerRead = await request(`/rest/v1/sale_read_view?shop_id=eq.${shopId}&select=sale_id`, {
  token: owner.token,
});
assert.ok(ownerRead.body.length >= 1);
const ownerLineRead = await request(
  `/rest/v1/sale_line_read_view?shop_id=eq.${shopId}&sale_id=eq.${basePayload.saleId}&select=line_id`,
  { token: owner.token },
);
assert.equal(ownerLineRead.response.status, 200);
assert.equal(ownerLineRead.body.length, 4);
await admin(`/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${worker.id}`, 'PATCH', {
  revoked_at: new Date().toISOString(),
});
const revokedRead = await request(`/rest/v1/sale_read_view?shop_id=eq.${shopId}&select=sale_id`, {
  token: worker.token,
});
assert.equal(revokedRead.response.status, 200);
assert.equal(revokedRead.body.length, 0);
const revokedLineRead = await request(
  `/rest/v1/sale_line_read_view?shop_id=eq.${shopId}&sale_id=eq.${basePayload.saleId}&select=line_id`,
  { token: worker.token },
);
assert.equal(revokedLineRead.response.status, 200);
assert.equal(revokedLineRead.body.length, 0);
const revokedWrite = await rpc(worker.token, 'create_sale', {
  p_envelope: baseEnvelope,
});
assert.equal(revokedWrite.response.status, 403);
assert.equal(revokedWrite.body.message, 'not_authorized');
assert.equal(
  revokedWrite.body.state,
  undefined,
  'revoked actor receives no historical operation result',
);

// Closing race is intentionally last because a winning close leaves the session closing.
const closeRacePayload = {
  saleId: randomUUID(),
  lines: [fixedLine(fixedProductId, randomUUID(), 1000, 2600)],
};
const currentPriceRows = await rows(
  'product_prices',
  `shop_id=eq.${shopId}&product_id=eq.${fixedProductId}&superseded_at=is.null&select=id,price_cents`,
);
closeRacePayload.lines[0] = fixedLine(
  fixedProductId,
  currentPriceRows[0].id,
  1000,
  currentPriceRows[0].price_cents,
);
const closeRaceEnvelope = envelope(closeRacePayload, { actorId: owner.id });
const closeRace = await Promise.all([
  createSale(owner.token, closeRaceEnvelope),
  mustRpc(owner.token, 'begin_shop_closing', { p_session_id: sessionId }),
]);
assert.ok(['accepted', 'needs_attention'].includes(closeRace[0].state));
if (closeRace[0].state === 'needs_attention') assert.equal(closeRace[0].code, 'session_not_active');
if (closeRace[0].state === 'accepted') {
  const closeSale = await rows(
    'sales',
    `shop_id=eq.${shopId}&id=eq.${closeRacePayload.saleId}&select=recorded_at`,
  );
  const closingTransition = await rows(
    'shop_session_state_history',
    `shop_id=eq.${shopId}&session_id=eq.${sessionId}&to_state=eq.closing&select=changed_at`,
  );
  assert.equal(closeSale.length, 1);
  assert.equal(closingTransition.length, 1);
  assert.ok(
    new Date(closeSale[0].recorded_at) <= new Date(closingTransition[0].changed_at),
    'accepted sale is recorded before the session closing transition',
  );
}
for (let iteration = 0; iteration < 2; iteration += 1) {
  await mustRpc(owner.token, 'resume_shop_trading', { p_session_id: sessionId });
  const activePrices = await rows(
    'product_prices',
    `shop_id=eq.${shopId}&product_id=eq.${fixedProductId}&superseded_at=is.null&select=id,price_cents`,
  );
  const payload = {
    saleId: randomUUID(),
    lines: [fixedLine(fixedProductId, activePrices[0].id, 1000, activePrices[0].price_cents)],
  };
  const [saleResult] = await Promise.all([
    createSale(owner.token, envelope(payload, { actorId: owner.id })),
    mustRpc(owner.token, 'begin_shop_closing', { p_session_id: sessionId }),
  ]);
  assert.ok(saleResult.state === 'accepted' || saleResult.state === 'needs_attention');
  const saleRows = await rows(
    'sales',
    `shop_id=eq.${shopId}&id=eq.${payload.saleId}&select=recorded_at`,
  );
  assert.equal(saleRows.length, saleResult.state === 'accepted' ? 1 : 0);
  if (saleResult.state === 'accepted') {
    const closeRows = await rows(
      'shop_session_state_history',
      `shop_id=eq.${shopId}&session_id=eq.${sessionId}&to_state=eq.closing&select=changed_at&order=changed_at.desc&limit=1`,
    );
    assert.equal(closeRows.length, 1);
    assert.ok(new Date(saleRows[0].recorded_at) <= new Date(closeRows[0].changed_at));
  } else {
    assert.equal(saleResult.code, 'session_not_active');
  }
}
const inactiveSession = await createSale(
  owner.token,
  envelope(
    {
      saleId: randomUUID(),
      lines: [
        fixedLine(fixedProductId, currentPriceRows[0].id, 1000, currentPriceRows[0].price_cents),
      ],
    },
    { actorId: owner.id },
  ),
);
assert.equal(inactiveSession.state, 'needs_attention');
assert.equal(inactiveSession.code, 'session_not_active');
const unresolvedSession = await createSale(
  owner.token,
  envelope(
    {
      saleId: randomUUID(),
      lines: [
        fixedLine(fixedProductId, currentPriceRows[0].id, 1000, currentPriceRows[0].price_cents),
      ],
    },
    { actorId: owner.id, targetSession: randomUUID() },
  ),
);
assert.equal(unresolvedSession.state, 'awaiting_dependencies');
assert.equal(unresolvedSession.code, 'session_unresolved');

const acceptedOperations = await rows(
  'operations',
  `shop_id=eq.${shopId}&operation_type=eq.sale.create&state=eq.accepted&select=operation_id&limit=1000`,
);
assert.ok(
  acceptedOperations.length < 1000,
  'accepted-operation audit fits within its explicit full-page limit',
);
for (const operation of acceptedOperations) {
  const matchingSales = await rows(
    'sales',
    `shop_id=eq.${shopId}&operation_id=eq.${operation.operation_id}&select=id`,
  );
  assert.equal(matchingSales.length, 1);
  const payloadRows = await rows(
    'operation_payloads',
    `shop_id=eq.${shopId}&operation_id=eq.${operation.operation_id}&select=payload`,
  );
  assert.equal(payloadRows.length, 1);
  const linkedLines = await rows(
    'sale_lines',
    `shop_id=eq.${shopId}&sale_id=eq.${matchingSales[0].id}&select=id`,
  );
  assert.equal(linkedLines.length, payloadRows[0].payload.lines.length);
}
const allSales = await rows('sales', `shop_id=eq.${shopId}&select=id,total_cents&limit=1000`);
assert.ok(allSales.length < 1000, 'sale audit fits within its explicit full-page limit');
for (const sale of allSales) {
  const lines = await rows(
    'sale_lines',
    `shop_id=eq.${shopId}&sale_id=eq.${sale.id}&select=line_total_cents`,
  );
  assert.ok(lines.length >= 1 && lines.length <= 100);
  assert.equal(
    lines.reduce((sum, line) => sum + BigInt(line.line_total_cents), 0n),
    BigInt(sale.total_cents),
  );
}
console.log(
  `Sales API passed for synthetic shop ${shopId}; ${acceptedOperations.length} accepted sales audited.`,
);
