import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';
import { isResumeRpc, withCurrentClosingAttempt } from './resume-shop-trading.mjs';
import {
  ownerAttentionPageSchema,
  ownerHomeSummarySchema,
  ownerSalesSummarySchema,
} from '../packages/sync-contracts/src/owner-dashboard.ts';

const env = localSupabaseEnvironment();
const url = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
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
const creditPolicy = await mustRpc(owner.token, 'set_credit_policy', {
  p_shop_id: shopId,
  p_request_id: randomUUID(),
  p_default_limit_cents: '20000',
});
assert.equal(creditPolicy.code, 'credit_policy_set');
const sessionId = randomUUID();
await mustRpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
const deviceId = randomUUID();
let sequence = 0;
// Canonical stock opening (Sprint 11.4): physical Sales require one. Zero keeps balances unchanged.
async function openStock(
  productId,
  { targetShop = shopId, targetSession = sessionId, quantityThousandths = '0' } = {},
) {
  sequence += 1;
  const opened = await mustRpc(owner.token, 'inventory_opening_balance', {
    p_envelope: {
      envelopeVersion: 1,
      operationId: randomUUID(),
      operationType: 'inventory.opening_balance',
      payloadVersion: 1,
      shopId: targetShop,
      actorId: owner.id,
      deviceId,
      localSequence: sequence,
      shopSessionId: targetSession,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: {
        openingId: randomUUID(),
        lines: [{ lineId: randomUUID(), productId, quantityThousandths }],
      },
    },
  });
  assert.equal(opened.code, 'opening_recorded', JSON.stringify(opened));
}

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
await openStock(paraffinId);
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
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: foreignPriceId,
  p_price_cents: 500,
});
await openStock(foreignProductId, {
  targetShop: foreignShopId,
  targetSession: foreignSessionId,
  quantityThousandths: '1000000000',
});
const fixedProductId = randomUUID();
const fixedPriceId = randomUUID();
await mustRpc(owner.token, 'create_product', {
  p_product_id: fixedProductId,
  p_shop_id: shopId,
  p_name: 'Synthetic fixed item',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: fixedPriceId,
  p_price_cents: 2500,
});
await openStock(fixedProductId, { quantityThousandths: '1000000000' });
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
await openStock(lowPriceProductId);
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
await openStock(highPriceProductId);

function envelope(
  payload,
  {
    operationId = randomUUID(),
    actorId = worker.id,
    targetSession = sessionId,
    targetShop = shopId,
    device = deviceId,
    seq,
    dependencyIds = [],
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
    dependencyIds,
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
const reservationRequestIds = new WeakMap();
const reservedCreditOperationIds = new Set();
async function createSale(token, requestEnvelope) {
  if (
    requestEnvelope.payloadVersion === 3 &&
    !reservedCreditOperationIds.has(requestEnvelope.operationId)
  ) {
    let reservationRequestId = reservationRequestIds.get(requestEnvelope);
    if (!reservationRequestId) {
      reservationRequestId = randomUUID();
      reservationRequestIds.set(requestEnvelope, reservationRequestId);
    }
    const reservation = await rpc(token, 'reserve_credit_sale_operation', {
      p_shop_id: requestEnvelope.shopId,
      p_reservation_request_id: reservationRequestId,
      p_operation_type: requestEnvelope.operationType,
      p_payload_version: requestEnvelope.payloadVersion,
    });
    assert.equal(reservation.response.status, 200, JSON.stringify(reservation.body));
    const reservationOutcome = reservation.body;
    assert.equal(reservationOutcome.kind, 'reserved', JSON.stringify(reservationOutcome));
    requestEnvelope.operationId = reservationOutcome.operationId;
    reservedCreditOperationIds.add(reservationOutcome.operationId);
  }
  const isDigital = requestEnvelope.payload?.lines?.some((line) => line.productId === serviceId);
  const result = await rpc(token, isDigital ? 'record_digital_sale' : 'create_sale', {
    p_envelope: requestEnvelope,
  });
  assert.equal(
    result.response.status,
    200,
    JSON.stringify({ body: result.body, envelope: requestEnvelope }),
  );
  return result.body;
}
async function createDigitalSale(token, requestEnvelope) {
  const result = await rpc(token, 'record_digital_sale', { p_envelope: requestEnvelope });
  assert.equal(
    result.response.status,
    200,
    JSON.stringify({ body: result.body, envelope: requestEnvelope }),
  );
  return result.body;
}
async function rows(table, query) {
  const result = await admin(`/rest/v1/${table}?${query}`, 'GET');
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body;
}
const uuidSql = (value) => {
  assert.match(value, /^[0-9a-f-]{36}$/i);
  return `'${value}'::uuid`;
};
const sql = (statement) =>
  execFileSync(
    'psql',
    [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    {
      encoding: 'utf8',
    },
  ).trim();
function factCounts(operationId, targetShopId = shopId) {
  const op = uuidSql(operationId);
  const target = uuidSql(targetShopId);
  return JSON.parse(
    sql(`select json_build_object(
      'sales',(select count(*) from public.sales where shop_id=${target} and operation_id=${op}),
      'lines',(select count(*) from public.sale_lines where shop_id=${target} and sale_id in(select id from public.sales where shop_id=${target} and operation_id=${op})),
      'payments',(select count(*) from public.sale_payments where shop_id=${target} and operation_id=${op}),
      'inventory',(select count(*) from public.inventory_movements where shop_id=${target} and operation_id=${op}),
      'cash',(select count(*) from public.cash_movements where shop_id=${target} and operation_id=${op}),
      'obligations',(select count(*) from public.credit_obligations where shop_id=${target} and operation_id=${op} and source='sale')
    )::text;`),
  );
}

// The same money-rounding vectors drive domain Vitest and create_sale. Litre supports
// every thousandth used here, so unit precision does not mask arithmetic behavior.
const rejectedPhysicalSales = [];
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
  await openStock(productId);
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
    rejectedPhysicalSales.push(result.operationId);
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
const digitalPolicy = await rpc(owner.token, 'set_digital_sale_policy', {
  p_shop_id: shopId,
  p_enabled: true,
  p_ceiling_cents: '9223372036854775807',
  p_expected_version: 0,
});
assert.equal(digitalPolicy.response.status, 200, JSON.stringify(digitalPolicy.body));
assert.equal(digitalPolicy.body.code, 'policy_recorded');
const accepted = await createDigitalSale(worker.token, baseEnvelope);
assert.equal(accepted.state, 'accepted', JSON.stringify(accepted));
assert.equal(accepted.code, 'sale_recorded');
assert.deepEqual(accepted.metadata.entity_refs, [{ type: 'sale', id: basePayload.saleId }]);
assert.equal(
  (await createDigitalSale(worker.token, baseEnvelope)).replayed,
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
const creditCustomerId = randomUUID();
const creditCustomerSaId = syntheticSaId();
const registered = await mustRpc(owner.token, 'register_customer', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
  p_name: 'Credit',
  p_surname: `Synthetic ${nonce}`,
  p_phone: '0821234567',
  p_id_number: creditCustomerSaId,
  p_identity_inspected: true,
});
assert.equal(registered.code, 'registered');
const creditAccess = await mustRpc(owner.token, 'set_customer_credit_access', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
  p_request_id: randomUUID(),
  p_credit_enabled: true,
  p_limit_cents: '20000',
  p_expected_version: 1,
});
assert.equal(creditAccess.code, 'credit_access_recorded');
const acceptedCreditSales = [];
for (const creditCase of [
  {
    label: 'credit only',
    payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: '2000' }],
    expectedCash: 0n,
    expectedCredit: 2000n,
  },
  {
    label: 'cash plus credit',
    payments: [
      { paymentId: randomUUID(), method: 'cash', amountCents: '700' },
      { paymentId: randomUUID(), method: 'credit', amountCents: '1300' },
    ],
    expectedCash: 700n,
    expectedCredit: 1300n,
  },
  {
    label: 'cash plus credit second',
    payments: [
      { paymentId: randomUUID(), method: 'cash', amountCents: '700' },
      { paymentId: randomUUID(), method: 'credit', amountCents: '1300' },
    ],
    expectedCash: 700n,
    expectedCredit: 1300n,
  },
  {
    label: 'cash plus credit third',
    payments: [
      { paymentId: randomUUID(), method: 'cash', amountCents: '1000' },
      { paymentId: randomUUID(), method: 'credit', amountCents: '1000' },
    ],
    expectedCash: 1000n,
    expectedCredit: 1000n,
  },
]) {
  const payload = {
    saleId: randomUUID(),
    customerId: creditCustomerId,
    lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
    payments: creditCase.payments,
  };
  const saleEnvelope = envelope(payload, { payloadVersion: 3 });
  const result = await createSale(worker.token, saleEnvelope);
  assert.equal(result.state, 'accepted', `${creditCase.label}: ${JSON.stringify(result)}`);
  if (creditCase.expectedCredit > 0n) {
    acceptedCreditSales.push({ saleId: payload.saleId, operationId: result.operationId });
  }
  const factsBeforeReplay = factCounts(result.operationId);
  const replayResult = await createSale(worker.token, saleEnvelope);
  assert.equal(replayResult.replayed, true, `${creditCase.label} replay`);
  assert.deepEqual(
    factCounts(result.operationId),
    factsBeforeReplay,
    `${creditCase.label} replay facts`,
  );
  if (creditCase.label === 'credit only') {
    const conflictPayloads = [
      ['customer', { ...saleEnvelope.payload, customerId: randomUUID() }],
      [
        'credit amount',
        { ...saleEnvelope.payload, payments: [{ ...creditCase.payments[0], amountCents: '1999' }] },
      ],
      [
        'cash/card/credit split',
        {
          ...saleEnvelope.payload,
          payments: [
            { paymentId: randomUUID(), method: 'cash', amountCents: '1000' },
            { paymentId: randomUUID(), method: 'credit', amountCents: '1000' },
          ],
        },
      ],
      [
        'payment composition',
        {
          ...saleEnvelope.payload,
          payments: [
            {
              paymentId: randomUUID(),
              method: 'card',
              amountCents: '1000',
              terminalApproved: true,
            },
            { paymentId: randomUUID(), method: 'credit', amountCents: '1000' },
          ],
        },
      ],
    ];
    for (const [label, changedPayload] of conflictPayloads) {
      const changed = await createSale(worker.token, { ...saleEnvelope, payload: changedPayload });
      assert.equal(
        changed.kind,
        'conflict',
        `changing ${label} conflicts under the same operation ID`,
      );
      assert.deepEqual(
        factCounts(result.operationId),
        factsBeforeReplay,
        `${label} conflict adds no facts`,
      );
    }
  }
  if (creditCase.label === 'card plus credit') {
    const changedPayments = creditCase.payments.map((payment) =>
      payment.method === 'card' ? { ...payment, terminalApproved: false } : payment,
    );
    const changedApproval = await createSale(worker.token, {
      ...saleEnvelope,
      payload: { ...saleEnvelope.payload, payments: changedPayments },
    });
    assert.equal(
      changedApproval.kind,
      'conflict',
      'terminal confirmation participates in operation identity',
    );
    assert.deepEqual(factCounts(result.operationId), factsBeforeReplay);
  }
  const persistedPayments = await rows(
    'sale_payment_view',
    `shop_id=eq.${shopId}&sale_id=eq.${payload.saleId}&select=method,amount_cents,terminal_approved`,
  );
  assert.equal(persistedPayments.length, creditCase.payments.length);
  const creditAmount = persistedPayments
    .filter((payment) => payment.method === 'credit')
    .reduce((sum, payment) => sum + BigInt(payment.amount_cents), 0n);
  assert.equal(creditAmount, creditCase.expectedCredit);
  assert.equal(
    persistedPayments.filter((payment) => payment.method === 'credit').length,
    creditCase.expectedCredit > 0n ? 1 : 0,
  );
  assert.equal(factCounts(result.operationId).obligations, creditCase.expectedCredit > 0n ? 1 : 0);
  const obligationResult = await request(
    `/rest/v1/credit_obligation_view?shop_id=eq.${shopId}&customer_id=eq.${creditCustomerId}&source=eq.sale&select=obligation_id,original_cents,ageing_basis,issued_on,due_on`,
    { token: worker.token },
  );
  assert.equal(obligationResult.response.status, 200, JSON.stringify(obligationResult.body));
  if (creditCase.expectedCredit > 0n) {
    const issued = obligationResult.body.find(
      (row) => row.original_cents === String(creditCase.expectedCredit),
    );
    assert.ok(issued, `${creditCase.label} obligation was readable`);
    assert.equal(issued.ageing_basis, 'sale_issue');
    const dueDate = new Date(`${issued.issued_on}T00:00:00.000Z`);
    dueDate.setUTCDate(dueDate.getUTCDate() + 90);
    assert.equal(issued.due_on, dueDate.toISOString().slice(0, 10));
    const provenance = JSON.parse(
      sql(`select json_build_object(
      'sale',(select sale_id::text from public.credit_obligations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(result.operationId)} and source='sale'),
      'customer',(select customer_id::text from public.credit_obligations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(result.operationId)} and source='sale'),
      'amount',(select original_cents::text from public.credit_obligations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(result.operationId)} and source='sale'),
      'source',(select source from public.credit_obligations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(result.operationId)} and source='sale'),
      'ageing',(select ageing_basis from public.credit_obligations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(result.operationId)} and source='sale'),
      'date_delta',(select due_on-issued_on from public.credit_obligations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(result.operationId)} and source='sale'),
      'limit',(select effective_limit_cents_applied::text from public.credit_obligations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(result.operationId)} and source='sale'),
      'outstanding_before',(select outstanding_before_cents::text from public.credit_obligations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(result.operationId)} and source='sale')
    )::text;`),
    );
    assert.deepEqual(
      provenance,
      {
        sale: payload.saleId,
        customer: creditCustomerId,
        amount: String(creditCase.expectedCredit),
        source: 'sale',
        ageing: 'sale_issue',
        date_delta: 90,
        limit: '20000',
        outstanding_before: String(
          [0n, 2000n, 3300n, 4600n][
            [
              'credit only',
              'cash plus credit',
              'cash plus credit second',
              'cash plus credit third',
            ].indexOf(creditCase.label)
          ],
        ),
      },
      `${creditCase.label} structural obligation facts`,
    );
  } else {
    assert.equal(factCounts(result.operationId).obligations, 0);
  }
  const effects = await rows(
    'cash_movement_view',
    `shop_id=eq.${shopId}&operation_id=eq.${result.operationId}&select=signed_delta_cents`,
  );
  assert.equal(
    effects.reduce((sum, row) => sum + BigInt(row.signed_delta_cents), 0n),
    creditCase.expectedCash,
    `${creditCase.label} physical cash effect`,
  );
}

for (const [label, payments] of [
  [
    'card only v3',
    [{ paymentId: randomUUID(), method: 'card', amountCents: '2000', terminalApproved: true }],
  ],
  [
    'card plus credit',
    [
      { paymentId: randomUUID(), method: 'card', amountCents: '700', terminalApproved: true },
      { paymentId: randomUUID(), method: 'credit', amountCents: '1300' },
    ],
  ],
  [
    'cash, card, and credit',
    [
      { paymentId: randomUUID(), method: 'cash', amountCents: '500' },
      { paymentId: randomUUID(), method: 'card', amountCents: '500', terminalApproved: true },
      { paymentId: randomUUID(), method: 'credit', amountCents: '1000' },
    ],
  ],
  [
    'duplicate payment method',
    [
      { paymentId: randomUUID(), method: 'credit', amountCents: '1000' },
      { paymentId: randomUUID(), method: 'credit', amountCents: '1000' },
    ],
  ],
]) {
  const rejected = await createSale(
    worker.token,
    envelope(
      {
        saleId: randomUUID(),
        customerId: creditCustomerId,
        lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
        payments,
      },
      { payloadVersion: 3 },
    ),
  );
  assert.deepEqual(
    { state: rejected.state, code: rejected.code },
    { state: 'rejected', code: 'invalid_payload' },
    `${label} is outside the supported v3 credit shapes`,
  );
  assert.deepEqual(factCounts(rejected.operationId), {
    sales: 0,
    lines: 0,
    payments: 0,
    inventory: 0,
    cash: 0,
    obligations: 0,
  });
}
const paymentMismatch = await createSale(
  worker.token,
  envelope(
    {
      saleId: randomUUID(),
      customerId: creditCustomerId,
      lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
      payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: '1999' }],
    },
    { payloadVersion: 3 },
  ),
);
assert.deepEqual(
  { state: paymentMismatch.state, code: paymentMismatch.code },
  { state: 'rejected', code: 'payment_total_mismatch' },
  'payment sum mismatch is rejected before business effects',
);
assert.deepEqual(factCounts(paymentMismatch.operationId), {
  sales: 0,
  lines: 0,
  payments: 0,
  inventory: 0,
  cash: 0,
  obligations: 0,
});
const noEffectRejectedSale = await createSale(
  worker.token,
  envelope(
    { saleId: randomUUID(), lines: [enteredLine(serviceId, 100)], payments: [] },
    { payloadVersion: 3 },
  ),
);
assert.equal(noEffectRejectedSale.state, 'rejected');
const cashEffectRejectedSale = await createSale(
  worker.token,
  envelope(
    {
      saleId: randomUUID(),
      lines: [enteredLine(serviceId, 100)],
      payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '99' }],
    },
    { payloadVersion: 2 },
  ),
);
assert.equal(cashEffectRejectedSale.state, 'rejected');
const externalPaymentRejectedSale = await createSale(
  worker.token,
  envelope(
    {
      saleId: randomUUID(),
      lines: [enteredLine(serviceId, 100)],
      payments: [
        { paymentId: randomUUID(), method: 'card', amountCents: '99', terminalApproved: true },
      ],
    },
    { payloadVersion: 3 },
  ),
);
assert.equal(externalPaymentRejectedSale.state, 'rejected');
const unknownEffectSale = await createSale(worker.token, envelope({}, { payloadVersion: 1 }));
assert.ok(['rejected', 'needs_attention'].includes(unknownEffectSale.state));
const malformedPaymentOperations = [];
for (const malformedPayments of [{ method: 'cash' }, 'cash', null]) {
  const malformed = await createSale(
    worker.token,
    envelope(
      {
        saleId: randomUUID(),
        lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
        payments: malformedPayments,
      },
      { payloadVersion: 3 },
    ),
  );
  assert.ok(['rejected', 'needs_attention'].includes(malformed.state));
  malformedPaymentOperations.push(malformed);
}
const positionResult = await request(
  `/rest/v1/customer_credit_position_view?shop_id=eq.${shopId}&customer_id=eq.${creditCustomerId}&select=outstanding_cents,available_headroom_cents,effective_limit_cents`,
  { token: worker.token },
);
assert.equal(positionResult.response.status, 200, JSON.stringify(positionResult.body));
assert.equal(positionResult.body[0].outstanding_cents, '5600');
assert.equal(positionResult.body[0].available_headroom_cents, '14400');
const exactLimit = await mustRpc(owner.token, 'set_customer_credit_access', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
  p_request_id: randomUUID(),
  p_credit_enabled: true,
  p_limit_cents: '5800',
  p_expected_version: 2,
});
assert.equal(exactLimit.code, 'credit_access_recorded');
let canonicalPosition = await mustRpc(worker.token, 'get_customer_credit_position', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
});
assert.equal(canonicalPosition.eligibilityReason, 'eligible');
assert.equal(canonicalPosition.availableHeadroomCents, '200');
const oneCentPayload = {
  saleId: randomUUID(),
  customerId: creditCustomerId,
  lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
  payments: [
    { paymentId: randomUUID(), method: 'cash', amountCents: '1999' },
    { paymentId: randomUUID(), method: 'credit', amountCents: '1' },
  ],
};
assert.equal(
  (await createSale(worker.token, envelope(oneCentPayload, { payloadVersion: 3 }))).state,
  'accepted',
);
canonicalPosition = await mustRpc(worker.token, 'get_customer_credit_position', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
});
assert.equal(canonicalPosition.availableHeadroomCents, '199');
const headroomPlusOnePayload = {
  saleId: randomUUID(),
  customerId: creditCustomerId,
  lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
  payments: [
    { paymentId: randomUUID(), method: 'cash', amountCents: '1800' },
    { paymentId: randomUUID(), method: 'credit', amountCents: '200' },
  ],
};
const headroomPlusOneResult = await createSale(
  worker.token,
  envelope(headroomPlusOnePayload, { payloadVersion: 3 }),
);
assert.equal(headroomPlusOneResult.state, 'rejected');
assert.equal(headroomPlusOneResult.code, 'credit_limit_exceeded');
const boundaryPayload = {
  saleId: randomUUID(),
  customerId: creditCustomerId,
  lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
  payments: [
    { paymentId: randomUUID(), method: 'cash', amountCents: '1801' },
    { paymentId: randomUUID(), method: 'credit', amountCents: '199' },
  ],
};
const boundaryResult = await createSale(
  worker.token,
  envelope(boundaryPayload, { payloadVersion: 3 }),
);
assert.equal(boundaryResult.state, 'accepted', 'credit exactly at canonical headroom is accepted');
canonicalPosition = await mustRpc(worker.token, 'get_customer_credit_position', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
});
assert.equal(canonicalPosition.eligible, false);
assert.equal(canonicalPosition.eligibilityReason, 'credit_limit_exceeded');
const overLimitPayload = {
  saleId: randomUUID(),
  customerId: creditCustomerId,
  lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
  payments: [
    { paymentId: randomUUID(), method: 'cash', amountCents: '1999' },
    { paymentId: randomUUID(), method: 'credit', amountCents: '1' },
  ],
};
const overLimitResult = await createSale(
  worker.token,
  envelope(overLimitPayload, { payloadVersion: 3 }),
);
assert.equal(overLimitResult.state, 'rejected');
assert.equal(overLimitResult.code, 'credit_limit_exceeded');
assert.equal(
  (await rows('sales', `shop_id=eq.${shopId}&id=eq.${overLimitPayload.saleId}&select=id`)).length,
  0,
  'limit rejection leaves no sale',
);
const loweredLimit = await mustRpc(owner.token, 'set_customer_credit_access', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
  p_request_id: randomUUID(),
  p_credit_enabled: true,
  p_limit_cents: '5700',
  p_expected_version: 3,
});
assert.equal(loweredLimit.code, 'credit_access_recorded');
canonicalPosition = await mustRpc(worker.token, 'get_customer_credit_position', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
});
assert.equal(canonicalPosition.outstandingCents, '5800');
assert.equal(canonicalPosition.availableHeadroomCents, '0');
assert.equal(canonicalPosition.eligibilityReason, 'credit_limit_exceeded');
const aboveLoweredLimit = await createSale(
  worker.token,
  envelope(
    {
      saleId: randomUUID(),
      customerId: creditCustomerId,
      lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
      payments: [
        { paymentId: randomUUID(), method: 'cash', amountCents: '1999' },
        { paymentId: randomUUID(), method: 'credit', amountCents: '1' },
      ],
    },
    { payloadVersion: 3 },
  ),
);
assert.equal(aboveLoweredLimit.code, canonicalPosition.eligibilityReason);
const zeroLimit = await mustRpc(owner.token, 'set_customer_credit_access', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
  p_request_id: randomUUID(),
  p_credit_enabled: true,
  p_limit_cents: '0',
  p_expected_version: 4,
});
assert.equal(zeroLimit.code, 'credit_access_recorded');
canonicalPosition = await mustRpc(worker.token, 'get_customer_credit_position', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
});
assert.equal(canonicalPosition.effectiveLimitCents, '0');
assert.equal(canonicalPosition.availableHeadroomCents, '0');
assert.equal(canonicalPosition.eligibilityReason, 'credit_limit_exceeded');
const zeroLimitCredit = await createSale(
  worker.token,
  envelope(
    {
      saleId: randomUUID(),
      customerId: creditCustomerId,
      lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
      payments: [
        { paymentId: randomUUID(), method: 'cash', amountCents: '1999' },
        { paymentId: randomUUID(), method: 'credit', amountCents: '1' },
      ],
    },
    { payloadVersion: 3 },
  ),
);
assert.equal(zeroLimitCredit.code, canonicalPosition.eligibilityReason);
const freshR0CustomerId = randomUUID();
assert.equal(
  (
    await mustRpc(owner.token, 'register_customer', {
      p_shop_id: shopId,
      p_customer_id: freshR0CustomerId,
      p_name: 'Fresh R0',
      p_surname: 'Eligibility',
      p_phone: '0821234567',
      p_id_number: syntheticSaId(),
      p_identity_inspected: true,
    })
  ).code,
  'registered',
);
assert.equal(
  (
    await mustRpc(owner.token, 'set_customer_credit_access', {
      p_shop_id: shopId,
      p_customer_id: freshR0CustomerId,
      p_request_id: randomUUID(),
      p_credit_enabled: true,
      p_limit_cents: '0',
      p_expected_version: 1,
    })
  ).code,
  'credit_access_recorded',
);
const freshR0Position = await mustRpc(worker.token, 'get_customer_credit_position', {
  p_shop_id: shopId,
  p_customer_id: freshR0CustomerId,
});
assert.equal(freshR0Position.outstandingCents, '0');
assert.equal(freshR0Position.effectiveLimitCents, '0');
assert.equal(freshR0Position.eligibilityReason, 'credit_limit_exceeded');
const freshR0Envelope = envelope(
  {
    saleId: randomUUID(),
    customerId: freshR0CustomerId,
    lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
    payments: [
      { paymentId: randomUUID(), method: 'cash', amountCents: '1999' },
      { paymentId: randomUUID(), method: 'credit', amountCents: '1' },
    ],
  },
  { payloadVersion: 3 },
);
const freshR0Result = await createSale(worker.token, freshR0Envelope);
assert.equal(freshR0Result.state, 'rejected');
assert.equal(freshR0Result.code, freshR0Position.eligibilityReason);
assert.deepEqual(factCounts(freshR0Result.operationId, shopId), {
  sales: 0,
  lines: 0,
  payments: 0,
  inventory: 0,
  cash: 0,
  obligations: 0,
});
const cashUnderZeroLimit = {
  saleId: randomUUID(),
  lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
  payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '2000' }],
};
const cashUnderZeroLimitResult = await createSale(
  worker.token,
  envelope(cashUnderZeroLimit, { payloadVersion: 2 }),
);
assert.equal(
  cashUnderZeroLimitResult.state,
  'accepted',
  'cash sale remains available when the customer limit is zero',
);
const cardUnderZeroLimit = envelope(
  {
    saleId: randomUUID(),
    lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
    payments: [
      { paymentId: randomUUID(), method: 'card', amountCents: '2000', terminalApproved: true },
    ],
  },
  { payloadVersion: 2 },
);
const cardUnderZeroLimitResult = await createSale(worker.token, cardUnderZeroLimit);
assert.equal(
  cardUnderZeroLimitResult.state,
  'accepted',
  'card sale remains available at R0 without a customer',
);
assert.equal(factCounts(cardUnderZeroLimitResult.operationId).obligations, 0);
assert.equal(factCounts(cardUnderZeroLimitResult.operationId).cash, 0);
const missingCustomerPayload = {
  saleId: randomUUID(),
  lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
  payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: '2000' }],
};
const missingCustomer = await createSale(
  worker.token,
  envelope(missingCustomerPayload, { payloadVersion: 3 }),
);
assert.equal(missingCustomer.state, 'rejected');
assert.equal(missingCustomer.code, 'invalid_payload');
assert.deepEqual(factCounts(missingCustomer.operationId), {
  sales: 0,
  lines: 0,
  payments: 0,
  inventory: 0,
  cash: 0,
  obligations: 0,
});

async function rejectedV3(label, payload, expectedCode = 'invalid_payload') {
  const candidate = { saleId: randomUUID(), ...payload };
  const result = await createSale(worker.token, envelope(candidate, { payloadVersion: 3 }));
  assert.equal(result.state, 'rejected', `${label}: ${JSON.stringify(result)}`);
  assert.equal(result.code, expectedCode, `${label}: ${JSON.stringify(result)}`);
  assert.deepEqual(
    factCounts(result.operationId),
    {
      sales: 0,
      lines: 0,
      payments: 0,
      inventory: 0,
      cash: 0,
      obligations: 0,
    },
    `${label} has no partial effects`,
  );
}
const validLine = fixedLine(paraffinId, paraffinPriceId, 1000, 2000);
const allocationCustomerId = randomUUID();
const allocationCustomerResult = await mustRpc(owner.token, 'register_customer', {
  p_shop_id: shopId,
  p_customer_id: allocationCustomerId,
  p_name: 'Allocation',
  p_surname: `Synthetic ${nonce}`,
  p_phone: '0821234568',
  p_id_number: syntheticSaId(),
  p_identity_inspected: true,
});
assert.equal(allocationCustomerResult.code, 'registered');
await mustRpc(owner.token, 'set_customer_credit_access', {
  p_shop_id: shopId,
  p_customer_id: allocationCustomerId,
  p_request_id: randomUUID(),
  p_credit_enabled: true,
  p_limit_cents: '1000000',
  p_expected_version: 1,
});
const antiOracleCustomerId = randomUUID();
await mustRpc(owner.token, 'register_customer', {
  p_shop_id: foreignShopId,
  p_customer_id: antiOracleCustomerId,
  p_name: 'Foreign',
  p_surname: 'Anti-oracle',
  p_phone: '0821234567',
  p_id_number: syntheticSaId(),
  p_identity_inspected: true,
});
for (const candidate of [antiOracleCustomerId, randomUUID()]) {
  const candidateEnvelope = envelope(
    {
      saleId: randomUUID(),
      customerId: candidate,
      lines: [validLine],
      payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: '2000' }],
    },
    { payloadVersion: 3 },
  );
  const candidateResult = await createSale(worker.token, candidateEnvelope);
  assert.equal(candidateResult.state, 'rejected');
  assert.equal(
    candidateResult.code,
    'customer_unavailable',
    'foreign and nonexistent customer share the anti-oracle result',
  );
  assert.deepEqual(factCounts(candidateResult.operationId), {
    sales: 0,
    lines: 0,
    payments: 0,
    inventory: 0,
    cash: 0,
    obligations: 0,
  });
}
for (const [label, payments] of [
  [
    'duplicate cash',
    [
      { method: 'cash', amountCents: '1000' },
      { method: 'cash', amountCents: '1000' },
    ],
  ],
  [
    'duplicate card',
    [
      { method: 'card', amountCents: '1000', terminalApproved: true },
      { method: 'card', amountCents: '1000', terminalApproved: true },
    ],
  ],
  [
    'duplicate credit',
    [
      { method: 'credit', amountCents: '1000' },
      { method: 'credit', amountCents: '1000' },
    ],
  ],
  [
    'duplicate cash with credit',
    [
      { method: 'cash', amountCents: '500' },
      { method: 'cash', amountCents: '500' },
      { method: 'credit', amountCents: '1000' },
    ],
  ],
  [
    'duplicate card with cash',
    [
      { method: 'card', amountCents: '500', terminalApproved: true },
      { method: 'card', amountCents: '500', terminalApproved: true },
      { method: 'cash', amountCents: '1000' },
    ],
  ],
  [
    'duplicate credit with card',
    [
      { method: 'credit', amountCents: '500' },
      { method: 'credit', amountCents: '500' },
      { method: 'card', amountCents: '1000', terminalApproved: true },
    ],
  ],
  ['unsupported method', [{ method: 'voucher', amountCents: '2000' }]],
  ['zero tender', [{ method: 'cash', amountCents: '0' }]],
  [
    'zero alongside positive',
    [
      { method: 'cash', amountCents: '0' },
      { method: 'card', amountCents: '2000', terminalApproved: true },
    ],
  ],
  [
    'negative cash',
    [
      { method: 'cash', amountCents: '-1' },
      { method: 'card', amountCents: '2001', terminalApproved: true },
    ],
  ],
  [
    'negative card',
    [
      { method: 'card', amountCents: '-1', terminalApproved: true },
      { method: 'cash', amountCents: '2001' },
    ],
  ],
  [
    'negative credit',
    [
      { method: 'credit', amountCents: '-1' },
      { method: 'cash', amountCents: '2001' },
    ],
  ],
  [
    'under allocation',
    [
      { method: 'cash', amountCents: '1998' },
      { method: 'credit', amountCents: '1' },
    ],
  ],
  [
    'over allocation',
    [
      { method: 'cash', amountCents: '1999' },
      { method: 'credit', amountCents: '2' },
    ],
  ],
]) {
  const credit = payments.some((payment) => payment.method === 'credit');
  await rejectedV3(
    label,
    {
      ...(credit
        ? { customerId: label.includes('allocation') ? allocationCustomerId : creditCustomerId }
        : {}),
      lines: [validLine],
      payments: payments.map((payment) => ({ paymentId: randomUUID(), ...payment })),
    },
    label.includes('allocation') ? 'payment_total_mismatch' : 'invalid_payload',
  );
}
for (const [label, payments] of [
  ['card-only missing approval', [{ method: 'card', amountCents: '2000' }]],
  ['card-only false approval', [{ method: 'card', amountCents: '2000', terminalApproved: false }]],
  [
    'card-credit missing approval',
    [
      { method: 'card', amountCents: '1000' },
      { method: 'credit', amountCents: '1000' },
    ],
  ],
  [
    'card-credit false approval',
    [
      { method: 'card', amountCents: '1000', terminalApproved: false },
      { method: 'credit', amountCents: '1000' },
    ],
  ],
  [
    'all-three missing approval',
    [
      { method: 'cash', amountCents: '500' },
      { method: 'card', amountCents: '500' },
      { method: 'credit', amountCents: '1000' },
    ],
  ],
  [
    'all-three false approval',
    [
      { method: 'cash', amountCents: '500' },
      { method: 'card', amountCents: '500', terminalApproved: false },
      { method: 'credit', amountCents: '1000' },
    ],
  ],
]) {
  await rejectedV3(label, {
    customerId: creditCustomerId,
    lines: [validLine],
    payments: payments.map((payment) => ({ paymentId: randomUUID(), ...payment })),
  });
}
async function registerCreditCustomer(label) {
  const id = randomUUID();
  const result = await mustRpc(owner.token, 'register_customer', {
    p_shop_id: shopId,
    p_customer_id: id,
    p_name: 'Boundary',
    p_surname: `Synthetic ${label}`,
    p_phone: '0821234567',
    p_id_number: syntheticSaId(),
    p_identity_inspected: true,
  });
  assert.equal(result.code, 'registered');
  const access = await mustRpc(owner.token, 'set_customer_credit_access', {
    p_shop_id: shopId,
    p_customer_id: id,
    p_request_id: randomUUID(),
    p_credit_enabled: true,
    p_limit_cents: '9223372036854775807',
    p_expected_version: 1,
  });
  assert.equal(access.code, 'credit_access_recorded');
  return id;
}
async function issueEnteredCredit(customerId, cents) {
  const operation = envelope(
    {
      saleId: randomUUID(),
      customerId,
      lines: [enteredLine(serviceId, cents)],
      payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: String(cents) }],
    },
    { payloadVersion: 3 },
  );
  return { operation, result: await createSale(worker.token, operation) };
}
const exactMoneyCustomer = await registerCreditCustomer('exact-money');
const beyondJsSafe = await issueEnteredCredit(exactMoneyCustomer, '9007199254740993');
assert.equal(
  beyondJsSafe.result.state,
  'accepted',
  'decimal text above JS safe integer persists exactly',
);
let exactPositionResponse = await request(
  `/rest/v1/customer_credit_position_view?shop_id=eq.${shopId}&customer_id=eq.${exactMoneyCustomer}&select=outstanding_cents,effective_limit_cents,available_headroom_cents`,
  { token: worker.token },
);
assert.equal(
  exactPositionResponse.response.status,
  200,
  JSON.stringify(exactPositionResponse.body),
);
let exactPosition = exactPositionResponse.body;
assert.deepEqual(exactPosition[0], {
  outstanding_cents: '9007199254740993',
  effective_limit_cents: '9223372036854775807',
  available_headroom_cents: '9214364837600034814',
});
const remainingToMax = (9223372036854775807n - 9007199254740993n).toString();
const exactAggregate = await issueEnteredCredit(exactMoneyCustomer, remainingToMax);
assert.equal(
  exactAggregate.result.state,
  'accepted',
  'aggregate exactly at bigint max is accepted',
);
exactPositionResponse = await request(
  `/rest/v1/customer_credit_position_view?shop_id=eq.${shopId}&customer_id=eq.${exactMoneyCustomer}&select=outstanding_cents,effective_limit_cents,available_headroom_cents`,
  { token: worker.token },
);
assert.equal(
  exactPositionResponse.response.status,
  200,
  JSON.stringify(exactPositionResponse.body),
);
exactPosition = exactPositionResponse.body;
assert.deepEqual(exactPosition[0], {
  outstanding_cents: '9223372036854775807',
  effective_limit_cents: '9223372036854775807',
  available_headroom_cents: '0',
});
const mixedBoundaryCustomer = await registerCreditCustomer('mixed-bigint-boundary');
const bigintMax = 9223372036854775807n;
const mixedBoundaryEnvelope = envelope(
  {
    saleId: randomUUID(),
    customerId: mixedBoundaryCustomer,
    lines: [enteredLine(serviceId, bigintMax.toString())],
    payments: [
      { paymentId: randomUUID(), method: 'cash', amountCents: '1' },
      { paymentId: randomUUID(), method: 'credit', amountCents: (bigintMax - 1n).toString() },
    ],
  },
  { payloadVersion: 3 },
);
const mixedBoundary = await createSale(worker.token, mixedBoundaryEnvelope);
assert.equal(mixedBoundary.state, 'accepted', 'mixed allocations sum safely at bigint max');
assert.equal(
  sql(
    `select sum(delta_cents)::text from public.cash_movements where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(mixedBoundary.operationId)};`,
  ),
  '1',
  'only one cash cent enters custody',
);
const overflowEnvelope = envelope(
  {
    saleId: randomUUID(),
    customerId: exactMoneyCustomer,
    lines: [enteredLine(serviceId, '1')],
    payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: '1' }],
  },
  { payloadVersion: 3 },
);
const overflow = await createSale(worker.token, overflowEnvelope);
assert.equal(overflow.code, 'credit_balance_out_of_range');
assert.deepEqual(factCounts(overflow.operationId), {
  sales: 0,
  lines: 0,
  payments: 0,
  inventory: 0,
  cash: 0,
  obligations: 0,
});
await rejectedV3(
  'above bigint tender',
  {
    lines: [enteredLine(serviceId, '9223372036854775808')],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '9223372036854775808' }],
  },
  'invalid_payload',
);

// Policy absence is represented in the reader and enforced by credit sale.create.
const noPolicyShopId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: noPolicyShopId, name: 'No-policy fixture' }))
    .response.status,
  201,
);
sql(
  `begin; alter table public.shop_memberships disable trigger seed_shop_credit_policy; insert into public.shop_memberships(id,shop_id,user_id,role) values(${uuidSql(randomUUID())},${uuidSql(noPolicyShopId)},${uuidSql(owner.id)},'owner'); alter table public.shop_memberships enable trigger seed_shop_credit_policy; commit;`,
);
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: noPolicyShopId,
      user_id: worker.id,
      role: 'worker',
    })
  ).response.status,
  201,
);
const noPolicySessionId = randomUUID();
await mustRpc(owner.token, 'open_shop_session', {
  p_session_id: noPolicySessionId,
  p_shop_id: noPolicyShopId,
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: noPolicySessionId });
const noPolicyProductId = randomUUID();
const noPolicyPriceId = randomUUID();
await mustRpc(owner.token, 'create_product', {
  p_product_id: noPolicyProductId,
  p_shop_id: noPolicyShopId,
  p_name: 'No-policy item',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: noPolicyPriceId,
  p_price_cents: '2000',
});
await openStock(noPolicyProductId, {
  targetShop: noPolicyShopId,
  targetSession: noPolicySessionId,
});
const noPolicyCustomerId = randomUUID();
await mustRpc(owner.token, 'register_customer', {
  p_shop_id: noPolicyShopId,
  p_customer_id: noPolicyCustomerId,
  p_name: 'No policy',
  p_surname: 'Synthetic',
  p_phone: '0821234567',
  p_id_number: syntheticSaId(),
  p_identity_inspected: true,
});
const noPolicyPosition = await request(
  `/rest/v1/customer_credit_position_view?shop_id=eq.${noPolicyShopId}&customer_id=eq.${noPolicyCustomerId}&select=limit_configured,effective_limit_cents`,
  { token: worker.token },
);
assert.equal(noPolicyPosition.response.status, 200, JSON.stringify(noPolicyPosition.body));
assert.deepEqual(noPolicyPosition.body[0], {
  limit_configured: false,
  effective_limit_cents: null,
});
const noPolicyCanonical = await mustRpc(worker.token, 'get_customer_credit_position', {
  p_shop_id: noPolicyShopId,
  p_customer_id: noPolicyCustomerId,
});
assert.equal(noPolicyCanonical.policyConfigured, false);
assert.equal(noPolicyCanonical.effectiveLimitCents, null);
assert.equal(noPolicyCanonical.availableHeadroomCents, null);
assert.equal(noPolicyCanonical.eligibilityReason, 'credit_policy_unconfigured');
const noPolicyPayload = (payments, customerId, payloadVersion = 3) =>
  envelope(
    {
      saleId: randomUUID(),
      ...(customerId ? { customerId } : {}),
      lines: [fixedLine(noPolicyProductId, noPolicyPriceId, 1000, 2000)],
      payments,
    },
    { payloadVersion, targetShop: noPolicyShopId, targetSession: noPolicySessionId },
  );
const noPolicyCreditEnvelope = noPolicyPayload(
  [{ paymentId: randomUUID(), method: 'credit', amountCents: '2000' }],
  noPolicyCustomerId,
);
const noPolicyCredit = await createSale(worker.token, noPolicyCreditEnvelope);
assert.equal(noPolicyCredit.state, 'rejected');
assert.equal(noPolicyCredit.code, noPolicyCanonical.eligibilityReason);
assert.deepEqual(factCounts(noPolicyCredit.operationId, noPolicyShopId), {
  sales: 0,
  lines: 0,
  payments: 0,
  inventory: 0,
  cash: 0,
  obligations: 0,
});
for (const method of ['cash', 'card']) {
  const envelopeWithoutPolicy = noPolicyPayload(
    [
      {
        paymentId: randomUUID(),
        method,
        amountCents: '2000',
        ...(method === 'card' ? { terminalApproved: true } : {}),
      },
    ],
    undefined,
    2,
  );
  const nonCredit = await createSale(worker.token, envelopeWithoutPolicy);
  assert.equal(
    nonCredit.state,
    'accepted',
    `${method} sale remains valid without a credit policy: ${JSON.stringify(nonCredit)}`,
  );
  assert.equal(factCounts(nonCredit.operationId, noPolicyShopId).obligations, 0);
}
for (const scenario of [
  { label: 'cash plus credit 40/60', cash: 4000n, card: 0n, credit: 6000n },
  { label: 'credit only', cash: 0n, card: 0n, credit: 10000n },
]) {
  const customerId = await registerCreditCustomer(scenario.label);
  const total = scenario.cash + scenario.card + scenario.credit;
  const payments = [];
  if (scenario.cash > 0n)
    payments.push({ paymentId: randomUUID(), method: 'cash', amountCents: String(scenario.cash) });
  if (scenario.card > 0n)
    payments.push({
      paymentId: randomUUID(),
      method: 'card',
      amountCents: String(scenario.card),
      terminalApproved: true,
    });
  if (scenario.credit > 0n)
    payments.push({
      paymentId: randomUUID(),
      method: 'credit',
      amountCents: String(scenario.credit),
    });
  const saleEnvelope = envelope(
    {
      saleId: randomUUID(),
      customerId,
      lines: [
        fixedLine(paraffinId, paraffinPriceId, Number(total / 2000n) * 1000, total.toString()),
      ],
      payments,
    },
    { payloadVersion: 3 },
  );
  const result = await createSale(worker.token, saleEnvelope);
  assert.equal(result.state, 'accepted', `${scenario.label}: ${JSON.stringify(result)}`);
  const stored = await rows(
    'sale_payment_view',
    `shop_id=eq.${shopId}&sale_id=eq.${saleEnvelope.payload.saleId}&select=method,amount_cents`,
  );
  assert.deepEqual(Object.fromEntries(stored.map((row) => [row.method, row.amount_cents])), {
    ...(scenario.cash > 0n ? { cash: String(scenario.cash) } : {}),
    ...(scenario.card > 0n ? { card: String(scenario.card) } : {}),
    ...(scenario.credit > 0n ? { credit: String(scenario.credit) } : {}),
  });
  const cashRows = await rows(
    'cash_movement_view',
    `shop_id=eq.${shopId}&operation_id=eq.${result.operationId}&select=signed_delta_cents`,
  );
  assert.equal(cashRows.length, scenario.cash > 0n ? 1 : 0, `${scenario.label} cash row count`);
  assert.equal(
    cashRows.reduce((sum, row) => sum + BigInt(row.signed_delta_cents), 0n),
    scenario.cash,
    `${scenario.label} cash custody`,
  );
  assert.equal(factCounts(result.operationId).obligations, 1, `${scenario.label} one obligation`);
  assert.equal(
    factCounts(result.operationId).inventory,
    1,
    `${scenario.label} one full-quantity inventory movement`,
  );
  assert.equal(
    sql(
      `select original_cents::text from public.credit_obligations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(result.operationId)} and source='sale';`,
    ),
    String(scenario.credit),
  );
}

const legacyV1Payload = {
  saleId: randomUUID(),
  lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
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

// Local trusted-context inserts exercise database constraints independently of the RPC writer.
function assertSqlReject(label, statement, expected) {
  let error;
  try {
    sql(statement);
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `${label}: malformed authoritative insert must fail`);
  assert.match(
    `${error.stderr ?? ''} ${error.message ?? error}`,
    expected,
    `${label}: ${error.message}`,
  );
}
const validCreditSale = acceptedCreditSales[0];
const foreignCustomerId = randomUUID();
await mustRpc(owner.token, 'register_customer', {
  p_shop_id: foreignShopId,
  p_customer_id: foreignCustomerId,
  p_name: 'Foreign',
  p_surname: 'Synthetic',
  p_phone: '0821234567',
  p_id_number: syntheticSaId(),
  p_identity_inspected: true,
});
function obligationInsert({
  targetShop = shopId,
  customer = creditCustomerId,
  sale = validCreditSale.saleId,
  operation = validCreditSale.operationId,
  source = 'sale',
  ageing = 'sale_issue',
  trustSale = true,
} = {}) {
  const saleSql = uuidSql(sale);
  const operationSql = uuidSql(operation);
  return `begin;
    ${trustSale ? `select set_config('avyl.sale_credit_write',${uuidSql(targetShop)}::text||':'||${uuidSql(customer)}::text||':'||${saleSql}::text,true);` : ''}
    insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,sale_id,operation_id,effective_limit_cents_applied,outstanding_before_cents,recorded_by,recorded_membership_id)
    values(gen_random_uuid(),${uuidSql(targetShop)},${uuidSql(customer)},999999,'${source}','${ageing}',1,current_date,current_date+90,${saleSql},${operationSql},9223372036854775807,0,${uuidSql(owner.id)},(select id from public.shop_memberships where shop_id=${uuidSql(targetShop)} and user_id=${uuidSql(owner.id)} and revoked_at is null limit 1));
    commit;`;
}
assertSqlReject(
  'nonexistent sale provenance',
  obligationInsert({ sale: randomUUID(), operation: randomUUID() }),
  /credit_obligations_sale_provenance_fkey/,
);
assertSqlReject(
  'cross-shop sale provenance',
  obligationInsert({ sale: basePayload.saleId, operation: crossShopReuse.operationId }),
  /credit_obligations_sale_provenance_fkey/,
);
assertSqlReject(
  'foreign customer',
  obligationInsert({
    customer: foreignCustomerId,
    sale: cashUnderZeroLimit.saleId,
    operation: cashUnderZeroLimitResult.operationId,
  }),
  /credit_obligations_(?:shop_id_customer_id|customer_sale)_fkey/,
);
assertSqlReject(
  'sale/customer mismatch',
  obligationInsert({
    customer: exactMoneyCustomer,
    sale: cashUnderZeroLimit.saleId,
    operation: cashUnderZeroLimitResult.operationId,
  }),
  /credit_obligations_customer_sale_fkey/,
);
assertSqlReject('duplicate sale obligation', obligationInsert(), /credit_obligations_sale_unique/);
assertSqlReject(
  'incompatible sale ageing',
  obligationInsert({
    ageing: 'legacy_known_date',
    sale: cashUnderZeroLimit.saleId,
    operation: cashUnderZeroLimitResult.operationId,
  }),
  /credit_obligations_check/,
);
assertSqlReject(
  'legacy writer cannot forge sale obligation',
  `begin;
  select set_config('avyl.legacy_credit_write',${uuidSql(shopId)}::text||':'||${uuidSql(creditCustomerId)}::text||':'||${uuidSql(randomUUID())}::text,true);
  ${obligationInsert({ trustSale: false }).replace(/^begin;|commit;$/g, '')}
  rollback;`,
  /sale obligation insert requires trusted sale.create/,
);

// The existing cash-only v2 sale path cannot be retrofitted with a credit payment.
const v3CashSaleOperation = cashUnderZeroLimitResult.operationId;
const cashSaleSession = sessionId;
assertSqlReject(
  'credit payment cannot be attached to a v2 sale',
  `begin;
  select set_config('avyl.operation_claim',${uuidSql(shopId)}::text||':'||${uuidSql(v3CashSaleOperation)}::text,true);
  select set_config('avyl.operation_execute',${uuidSql(shopId)}::text||':'||${uuidSql(v3CashSaleOperation)}::text,true);
  select set_config('avyl.cash_write',${uuidSql(shopId)}::text||':'||${uuidSql(v3CashSaleOperation)}::text,true);
  insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id)
  values(gen_random_uuid(),${uuidSql(shopId)},${uuidSql(cashUnderZeroLimit.saleId)},'credit',1,null,${uuidSql(v3CashSaleOperation)},${uuidSql(cashSaleSession)},${uuidSql(worker.id)});
  set constraints public.cash_operation_guard_from_payment immediate;
  commit;`,
  /v2 sale cannot have credit payment/,
);
assertSqlReject(
  'credit payment cannot link obligation from another sale',
  obligationInsert({ sale: cashUnderZeroLimit.saleId, operation: randomUUID() }),
  /credit_obligations_sale_provenance_fkey/,
);
let invariantSequence = 0;
function deferredInvariantSale({ payments, obligationAmount = null }) {
  const opId = randomUUID();
  const newSaleId = randomUUID();
  const device = randomUUID();
  invariantSequence += 1;
  const scope = `${uuidSql(shopId)}::text||':'||${uuidSql(opId)}::text`;
  const paymentSql = payments
    .map(
      (payment) =>
        `insert into public.sale_payments(id,shop_id,sale_id,method,amount_cents,terminal_approved,operation_id,shop_session_id,actor_user_id) values(gen_random_uuid(),${uuidSql(shopId)},${uuidSql(newSaleId)},'${payment.method}',${payment.amount},${payment.method === 'card' ? 'true' : 'null'},${uuidSql(opId)},${uuidSql(sessionId)},${uuidSql(worker.id)});`,
    )
    .join('\n');
  const obligationSql =
    obligationAmount === null
      ? ''
      : `select set_config('avyl.sale_credit_write',${uuidSql(shopId)}::text||':'||${uuidSql(creditCustomerId)}::text||':'||${uuidSql(newSaleId)}::text,true);
    insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,sale_id,operation_id,effective_limit_cents_applied,outstanding_before_cents,recorded_by,recorded_membership_id)
    values(gen_random_uuid(),${uuidSql(shopId)},${uuidSql(creditCustomerId)},${900000 + invariantSequence},'sale','sale_issue',${obligationAmount},current_date,current_date+90,${uuidSql(newSaleId)},${uuidSql(opId)},9223372036854775807,0,${uuidSql(worker.id)},(select id from public.shop_memberships where shop_id=${uuidSql(shopId)} and user_id=${uuidSql(worker.id)} and revoked_at is null limit 1));`;
  return `begin;
    select set_config('avyl.operation_claim',${scope},true);
    select set_config('avyl.operation_execute',${scope},true);
    insert into public.devices(shop_id,id,first_seen_by) values(${uuidSql(shopId)},${uuidSql(device)},${uuidSql(worker.id)});
    insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
    values(${uuidSql(shopId)},${uuidSql(opId)},'sale.create',3,1,sha256(convert_to(${uuidSql(opId)}::text,'UTF8')),1,${uuidSql(worker.id)},'worker',${uuidSql(device)},${9000000000000000 + invariantSequence},${uuidSql(sessionId)},clock_timestamp(),'Africa/Johannesburg','claimed');
    insert into public.operation_payloads(shop_id,operation_id,payload) values(${uuidSql(shopId)},${uuidSql(opId)},jsonb_build_object('saleId',${uuidSql(newSaleId)}::text,'customerId',${uuidSql(creditCustomerId)}::text,'lines','[]'::jsonb,'payments','[]'::jsonb));
    update public.operations set state='accepted',result_code='sale_recorded',processed_at=clock_timestamp() where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(opId)};
    select set_config('avyl.sale_write',${scope},true);
    insert into public.sales(id,shop_id,operation_id,shop_session_id,actor_user_id,total_cents,credit_customer_id) values(${uuidSql(newSaleId)},${uuidSql(shopId)},${uuidSql(opId)},${uuidSql(sessionId)},${uuidSql(worker.id)},2000,${uuidSql(creditCustomerId)});
    insert into public.sale_lines(id,shop_id,sale_id,line_number,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id)
    values(gen_random_uuid(),${uuidSql(shopId)},${uuidSql(newSaleId)},1,${uuidSql(serviceId)},'Synthetic digital service','digital_service','each','entered_at_sale',1,2000,2000,null);
    ${paymentSql}
    ${obligationSql}
    set constraints public.cash_operation_guard_from_payment immediate;
    commit;`;
}
assertSqlReject(
  'deferred credit payment without obligation',
  deferredInvariantSale({ payments: [{ method: 'credit', amount: 2000 }] }),
  /sale credit payment and obligation mismatch/,
);
assertSqlReject(
  'deferred obligation without credit payment',
  deferredInvariantSale({ payments: [{ method: 'card', amount: 2000 }], obligationAmount: 1 }),
  /sale credit payment and obligation mismatch/,
);
assertSqlReject(
  'deferred mismatched credit amount',
  deferredInvariantSale({
    payments: [
      { method: 'card', amount: 1000 },
      { method: 'credit', amount: 1000 },
    ],
    obligationAmount: 999,
  }),
  /sale credit payment and obligation mismatch/,
);
const persistedCreditFacts =
  sql(`select bool_and(fact !~* '(sa.?id|ciphertext|blind.?index|vault.*key)' and position('${creditCustomerSaId}' in fact)=0)::text
  from (
    select to_jsonb(s)::text as fact from public.sales s where s.shop_id=${uuidSql(shopId)} and s.operation_id=${uuidSql(validCreditSale.operationId)}
    union all select to_jsonb(p)::text from public.sale_payments p where p.shop_id=${uuidSql(shopId)} and p.operation_id=${uuidSql(validCreditSale.operationId)}
    union all select to_jsonb(o)::text from public.credit_obligations o where o.shop_id=${uuidSql(shopId)} and o.operation_id=${uuidSql(validCreditSale.operationId)}
    union all select to_jsonb(o)::text from public.operations o where o.shop_id=${uuidSql(shopId)} and o.operation_id=${uuidSql(validCreditSale.operationId)}
    union all select to_jsonb(p)::text from public.operation_payloads p where p.shop_id=${uuidSql(shopId)} and p.operation_id=${uuidSql(validCreditSale.operationId)}
    union all select to_jsonb(m)::text from public.cash_movements m where m.shop_id=${uuidSql(shopId)} and m.operation_id=${uuidSql(validCreditSale.operationId)}
    union all select to_jsonb(m)::text from public.inventory_movements m where m.shop_id=${uuidSql(shopId)} and m.operation_id=${uuidSql(validCreditSale.operationId)}
  ) facts;`);
assert.equal(
  persistedCreditFacts,
  'true',
  'persisted sale effects and operation facts contain no identity data or ID number',
);
for (const table of ['credit_obligations', 'sale_payments']) {
  const body =
    table === 'credit_obligations'
      ? {
          id: randomUUID(),
          shop_id: shopId,
          customer_id: creditCustomerId,
          ledger_seq: 999999,
          source: 'sale',
          ageing_basis: 'sale_issue',
          original_cents: 1,
          issued_on: '2026-10-08',
          due_on: '2027-01-06',
          sale_id: validCreditSale.saleId,
          operation_id: validCreditSale.operationId,
          effective_limit_cents_applied: '20000',
          outstanding_before_cents: '0',
          recorded_by: owner.id,
        }
      : {
          id: randomUUID(),
          shop_id: shopId,
          sale_id: validCreditSale.saleId,
          method: 'credit',
          amount_cents: '1',
          terminal_approved: null,
          operation_id: validCreditSale.operationId,
          shop_session_id: sessionId,
          actor_user_id: worker.id,
        };
  for (const [label, token, service] of [
    ['authenticated', owner.token, false],
    ['service_role', serviceKey, true],
  ]) {
    const inserted = await request(`/rest/v1/${table}`, { token, service, method: 'POST', body });
    assert.equal(inserted.response.status, 403, `${label} cannot insert ${table}`);
    const patched = await request(`/rest/v1/${table}?shop_id=eq.${shopId}`, {
      token,
      service,
      method: 'PATCH',
      body: table === 'credit_obligations' ? { original_cents: 2 } : { amount_cents: '2' },
    });
    assert.equal(patched.response.status, 403, `${label} cannot update ${table}`);
    const deleted = await request(`/rest/v1/${table}?shop_id=eq.${shopId}`, {
      token,
      service,
      method: 'DELETE',
    });
    assert.equal(deleted.response.status, 403, `${label} cannot delete ${table}`);
  }
}
assert.equal(
  (await request('/rest/v1/credit_obligations', { method: 'POST', body: {} })).response.status,
  401,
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
  await openStock(productId);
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
assert.equal(revokedWrite.response.status, 200, JSON.stringify(revokedWrite.body));
assert.equal(revokedWrite.body.state, 'accepted');
assert.equal(revokedWrite.body.code, 'sale_recorded');
assert.equal(revokedWrite.body.replayed, true);
assert.deepEqual(
  { ...revokedWrite.body, replayed: false },
  { ...accepted, replayed: false },
  'revoked original actor receives the unchanged canonical terminal result',
);
assert.deepEqual(
  factCounts(baseEnvelope.operationId),
  {
    sales: 1,
    lines: 4,
    payments: 1,
    inventory: 3,
    cash: 1,
    obligations: 0,
  },
  'revoked terminal replay creates no duplicate sale effects',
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
      lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
    },
    { actorId: owner.id, targetSession: randomUUID() },
  ),
);
assert.equal(unresolvedSession.state, 'awaiting_dependencies');
assert.equal(unresolvedSession.code, 'session_unresolved');
await mustRpc(owner.token, 'resume_shop_trading', { p_session_id: sessionId });
const paginatedAttentionDevice = randomUUID();
await mustRpc(otherWorker.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: paginatedAttentionDevice,
});
// Keep this fixture above PostgREST's default 100-row page so the full-record
// audit detects truncation, without generating hundreds of redundant writes.
const acceptedHistorySaleCount = 120;
for (let index = 0; index < acceptedHistorySaleCount; index += 1) {
  const historySale = await createSale(
    otherWorker.token,
    envelope(
      { saleId: randomUUID(), lines: [enteredLine(serviceId, 1)] },
      { actorId: otherWorker.id, device: paginatedAttentionDevice },
    ),
  );
  assert.equal(historySale.state, 'accepted');
}
await mustRpc(owner.token, 'begin_shop_closing', { p_session_id: sessionId });
const closingDependency = unresolvedSession;
const missingDependencyId = randomUUID();
sql(`begin;
  alter table public.operations disable trigger user;
  update public.operations set shop_session_id=${uuidSql(sessionId)}
    where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(closingDependency.operationId)};
  alter table public.operations enable trigger user;
  alter table public.operation_dependencies disable trigger user;
  insert into public.operation_dependencies(shop_id,operation_id,depends_on_operation_id)
    values(${uuidSql(shopId)},${uuidSql(closingDependency.operationId)},${uuidSql(missingDependencyId)});
  alter table public.operation_dependencies enable trigger user;
  commit;`);

const acceptedOperations = await rows(
  'operations',
  `shop_id=eq.${shopId}&operation_type=eq.sale.create&state=eq.accepted&select=operation_id&limit=1000`,
);
assert.ok(
  acceptedOperations.length > 100,
  'accepted-operation audit exceeds the default page and proves complete pagination',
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
const ownerSummary = await rpc(owner.token, 'owner_sales_summary', {
  p_shop_id: shopId,
  p_window: '30_TRADING_SESSIONS',
});
assert.equal(ownerSummary.response.status, 200, JSON.stringify(ownerSummary.body));
ownerSalesSummarySchema.parse(ownerSummary.body);
assert.equal(
  ownerSummary.body.quality,
  'NEEDS_ATTENTION',
  'a rejected possible-effect Sale changes Sales data quality without becoming recorded gross sales',
);
const [grossCents, cashCents, cardCents, creditCents, unallocatedCents] = sql(`
  select coalesce(sum(total),0)::text||'|'||coalesce(sum(cash),0)::text||'|'||coalesce(sum(card),0)::text||'|'||coalesce(sum(credit),0)::text||'|'||coalesce(sum(unallocated),0)::text
  from (
    select s.total_cents::numeric total,
      coalesce(t.cash,0) cash, coalesce(t.card,0) card,
      case when o.payload_version=3 then s.total_cents::numeric-coalesce(t.cash,0)-coalesce(t.card,0) else 0 end credit,
      case when o.payload_version=1 then s.total_cents::numeric-coalesce(t.cash,0)-coalesce(t.card,0) else 0 end unallocated
    from public.sales s
    join public.operations o on o.shop_id=s.shop_id and o.operation_id=s.operation_id
    left join lateral (
      select sum(p.amount_cents::numeric) filter(where p.method='cash') cash,
        sum(p.amount_cents::numeric) filter(where p.method='card') card
      from public.sale_payments p where p.shop_id=s.shop_id and p.sale_id=s.id
    ) t on true
    where s.shop_id=${uuidSql(shopId)}
  ) totals;
`).split('|');
assert.equal(ownerSummary.body.grossSalesCents, grossCents.toString());
assert.equal(ownerSummary.body.transactionCount, acceptedOperations.length);
assert.equal(ownerSummary.body.cashCents, cashCents.toString());
assert.equal(ownerSummary.body.cardCents, cardCents.toString());
assert.equal(ownerSummary.body.creditCents, creditCents.toString());
assert.equal(ownerSummary.body.unallocatedTenderCents, unallocatedCents.toString());
assert.equal(ownerSummary.body.averageBasketNumeratorCents, grossCents.toString());
assert.equal(ownerSummary.body.averageBasketDenominator, acceptedOperations.length);
assert.ok(ownerSummary.body.sessions.length <= 30);
assert.ok(ownerSummary.body.recentSales.length <= 20);
assert.ok(ownerSummary.body.topProductsByQuantity.length <= 20);
assert.ok(ownerSummary.body.topProductsByRevenue.length <= 20);
assert.ok(
  !('profitCents' in ownerSummary.body) &&
    !('marginCents' in ownerSummary.body) &&
    !('netSalesCents' in ownerSummary.body),
);
assert.equal(paymentMismatch.state, 'rejected');
const attention = await mustRpc(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
const initialAttentionItems = [...attention.items];
let initialAttentionCursor = attention.nextCursor;
while (initialAttentionCursor) {
  const page = await mustRpc(owner.token, 'owner_attention_page', {
    p_shop_id: shopId,
    p_limit: 100,
    p_cursor: initialAttentionCursor,
  });
  initialAttentionItems.push(...page.items);
  initialAttentionCursor = page.nextCursor;
}
const foldedClosingOperation = initialAttentionItems.find(
  (item) => item.attentionId === `operation:${closingDependency.operationId}`,
);
assert.ok(foldedClosingOperation, 'closing dependency remains one canonical operation parent');
assert.equal(foldedClosingOperation.severity, 'ACTION_REQUIRED');
assert.deepEqual(
  foldedClosingOperation.childReasons.map((reason) => reason.reasonCode).sort(),
  ['awaiting_dependencies', 'closing_blocked_by_operation'],
  'both the dependency and its closing blocker remain as child reasons',
);
assert.equal(
  initialAttentionItems.filter((item) => item.canonicalRef.id === closingDependency.operationId)
    .length,
  1,
  'the operation is counted once in the attention page',
);
for (const causedOperation of [paymentMismatch.operationId, inactiveSession.operationId]) {
  const folded = initialAttentionItems.find(
    (item) => item.attentionId === `operation:${causedOperation}`,
  );
  assert.ok(folded, 'rejected and needs-attention operations remain represented by their parent');
  assert.ok(
    folded.childReasons.some((reason) => reason.reasonCode === 'closing_blocked_by_operation'),
    'operation-caused closing blocker is retained as a child reason',
  );
  assert.equal(
    initialAttentionItems.filter((item) => item.canonicalRef.id === causedOperation).length,
    1,
    'closing blocker does not create a duplicate top-level item',
  );
}
const rejectedAttention = initialAttentionItems.find(
  (item) => item.attentionId === `operation:${paymentMismatch.operationId}`,
);
assert.ok(rejectedAttention, 'possible-effect online rejection stays visible to Owner');
assert.equal(rejectedAttention.severity, 'ACTION_REQUIRED');
assert.equal(rejectedAttention.effectRisk, 'POSSIBLE_PHYSICAL_GOODS');
const noEffectAttention = initialAttentionItems.find(
  (item) => item.attentionId === `operation:${noEffectRejectedSale.operationId}`,
);
assert.equal(noEffectAttention, undefined, 'proven no-effect rejection is Activity-only');
const cashRiskAttention = initialAttentionItems.find(
  (item) => item.attentionId === `operation:${cashEffectRejectedSale.operationId}`,
);
assert.equal(cashRiskAttention.effectRisk, 'POSSIBLE_CASH_CUSTODY');
assert.equal(cashRiskAttention.severity, 'CRITICAL');
const externalPaymentAttention = initialAttentionItems.find(
  (item) => item.attentionId === `operation:${externalPaymentRejectedSale.operationId}`,
);
assert.equal(externalPaymentAttention.effectRisk, 'POSSIBLE_EXTERNAL_PAYMENT');
assert.equal(externalPaymentAttention.severity, 'ACTION_REQUIRED');
const unknownEffectAttention = initialAttentionItems.find(
  (item) => item.attentionId === `operation:${unknownEffectSale.operationId}`,
);
assert.equal(unknownEffectAttention.effectRisk, 'UNKNOWN_EFFECT');
assert.equal(
  unknownEffectAttention.severity,
  unknownEffectSale.state === 'needs_attention' ? 'CRITICAL' : 'ACTION_REQUIRED',
);
for (const malformed of malformedPaymentOperations) {
  const item = initialAttentionItems.find(
    (candidate) => candidate.attentionId === `operation:${malformed.operationId}`,
  );
  assert.ok(item, 'malformed payment payload remains a canonical open operation subject');
  assert.equal(item.effectRisk, 'UNKNOWN_EFFECT');
}
const unresolvedSaleAttention = initialAttentionItems.find(
  (item) => item.attentionId === `operation:${legacyV1.operationId}`,
);
assert.ok(unresolvedSaleAttention, 'Needs Attention Sale remains a canonical parent');
assert.equal(
  unresolvedSaleAttention.severity,
  'CRITICAL',
  JSON.stringify({ attention: unresolvedSaleAttention, operationId: legacyV1.operationId }),
);
assert.equal(
  unresolvedSaleAttention.effectRisk,
  'UNKNOWN_EFFECT',
  'a legacy Sale without a parseable payment array cannot be assigned an assumed harmless or physical-only effect class',
);
const offlineRejectedAttention = initialAttentionItems.find(
  (item) => item.attentionId === `operation:${rejectedPhysicalSales[0]}`,
);
assert.ok(offlineRejectedAttention, 'offline-acknowledged rejection remains visible');
assert.equal(offlineRejectedAttention.severity, 'CRITICAL');
assert.equal(offlineRejectedAttention.effectRisk, 'POSSIBLE_COMBINED');
for (let index = 0; index < 105; index += 1) {
  const paginatedRejection = await createSale(
    otherWorker.token,
    envelope(
      {
        saleId: randomUUID(),
        lines: [fixedLine(paraffinId, paraffinPriceId, 1000, 2000)],
        payments: [],
      },
      { actorId: otherWorker.id, device: paginatedAttentionDevice },
    ),
  );
  assert.ok(['rejected', 'needs_attention'].includes(paginatedRejection.state));
}
sql('analyze public.operations');
const attentionOperationPlan = sql(`explain (analyze, buffers, format text)
  select o.operation_id from public.operations o
  where o.shop_id=${uuidSql(shopId)} and o.state in ('awaiting_dependencies','rejected','needs_attention')
  order by o.received_at desc,('operation:'||o.operation_id::text) desc limit 101`);
const operationRowsInShop = Number(
  sql(`select count(*) from public.operations where shop_id=${uuidSql(shopId)}`),
);
assert.ok(
  operationRowsInShop < 5_000,
  'the representative API fixture remains a small local relation',
);
assert.match(attentionOperationPlan, /operations_owner_attention_idx|Seq Scan/);
if (attentionOperationPlan.includes('Seq Scan')) {
  assert.ok(
    operationRowsInShop < 5_000,
    'a sequential scan is accepted only for the deliberately small representative fixture',
  );
}
console.log(
  `Owner attention current-operation source EXPLAIN on 105+ unresolved rows:\n${attentionOperationPlan}`,
);
const attentionPages = [];
let attentionCursor = null;
let attentionCount = null;
let attentionTotals = null;
do {
  const page = await mustRpc(owner.token, 'owner_attention_page', {
    p_shop_id: shopId,
    p_limit: 100,
    p_cursor: attentionCursor,
  });
  ownerAttentionPageSchema.parse(page);
  attentionCount ??= page.count;
  attentionTotals ??= page.totals;
  assert.equal(
    page.count,
    attentionCount,
    'badge count derives from one stable canonical attention set',
  );
  assert.ok(page.items.length <= 100);
  attentionPages.push(page.items);
  attentionCursor = page.nextCursor;
} while (attentionCursor);
const attentionIds = attentionPages.flat().map((item) => item.attentionId);
assert.ok(attentionCount > 100, 'populated rejected operation set exceeds the page cap');
assert.equal(
  new Set(attentionIds).size,
  attentionIds.length,
  'no top-level attention duplicates across pages',
);
assert.equal(
  attentionCount,
  attentionIds.length,
  'canonical totalCount equals the deduplicated paged item set',
);
const severityRank = { CRITICAL: 1, ACTION_REQUIRED: 2, WARNING: 3, INFORMATIONAL: 4 };
const categoryRank = (item) => {
  if (['A3', 'A4', 'W1', 'W6'].includes(item.type)) return 1;
  if (['A6', 'A7', 'A8'].includes(item.type)) return 2;
  if (['C1', 'A1', 'A2', 'W7'].includes(item.type)) {
    return ['POSSIBLE_CASH_CUSTODY', 'POSSIBLE_EXTERNAL_PAYMENT', 'POSSIBLE_COMBINED'].includes(
      item.effectRisk,
    )
      ? 1
      : 3;
  }
  if (['A9', 'W4'].includes(item.type)) return 4;
  if (['W2', 'W3', 'I1'].includes(item.type)) return 5;
  return 6;
};
const orderedItems = attentionPages.flat();
for (let index = 1; index < orderedItems.length; index += 1) {
  const a = orderedItems[index - 1];
  const b = orderedItems[index];
  const keyA = [severityRank[a.severity], categoryRank(a), a.openedAt, a.attentionId];
  const keyB = [severityRank[b.severity], categoryRank(b), b.openedAt, b.attentionId];
  assert.ok(
    keyA[0] < keyB[0] ||
      (keyA[0] === keyB[0] &&
        (keyA[1] < keyB[1] ||
          (keyA[1] === keyB[1] &&
            (keyA[2] < keyB[2] || (keyA[2] === keyB[2] && keyA[3] <= keyB[3]))))),
    'Attention pages use the complete frozen severity/category/time/identity ordering key',
  );
}
assert.equal(attention.totals.openParents, attention.count);
assert.equal(
  attention.totals.actionable,
  attention.totals.critical + attention.totals.actionRequired,
);
assert.ok(attention.totals.critical > 0 && attention.totals.actionRequired > 0);
assert.ok(attention.totals.warning > 0 && attention.totals.informational > 0);
const homeSummary = await mustRpc(owner.token, 'owner_home_summary', { p_shop_id: shopId });
ownerHomeSummarySchema.parse(homeSummary);
assert.equal(
  homeSummary.attention.actionableCount,
  attentionTotals.critical + attentionTotals.actionRequired,
);
assert.equal(homeSummary.attention.actionableCount, attentionTotals.actionable);
assert.ok(
  homeSummary.attention.actionableCount < attentionTotals.openParents,
  'Home badge excludes Warning and Informational items from actionable attention',
);
console.log(
  `Sales API passed for synthetic shop ${shopId}; ${acceptedOperations.length} accepted sales audited.`,
);
