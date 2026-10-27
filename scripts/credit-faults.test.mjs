import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = env.DB_URL;
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
const sql = (statement) =>
  execFileSync('psql', [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement], {
    encoding: 'utf8',
  }).trim();
const request = async (path, { token = anonKey, key = anonKey, method = 'GET', body } = {}) => {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  const raw = await response.text();
  return {
    response,
    raw,
    body: (() => {
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    })(),
  };
};
const admin = (path, method, body) =>
  request(path, { token: serviceKey, key: serviceKey, method, body });
const reservationRequestIds = new WeakMap();
async function reserveCreditSale(token, envelope) {
  let reservationRequestId = reservationRequestIds.get(envelope);
  if (!reservationRequestId) {
    reservationRequestId = randomUUID();
    reservationRequestIds.set(envelope, reservationRequestId);
  }
  const result = await request('/rest/v1/rpc/reserve_credit_sale_operation', {
    token,
    method: 'POST',
    body: {
      p_shop_id: envelope.shopId,
      p_reservation_request_id: reservationRequestId,
      p_operation_type: 'sale.create',
      p_payload_version: 3,
    },
  });
  assert.equal(result.response.status, 200, `reserve_credit_sale_operation: ${result.raw}`);
  const outcome = Array.isArray(result.body) ? result.body[0] : result.body;
  assert.ok(outcome.kind === 'reserved' || outcome.kind === 'result', JSON.stringify(outcome));
  envelope.operationId = outcome.operationId;
}
const rpc = async (token, name, args) => {
  if (name === 'create_sale' && args?.p_envelope?.payloadVersion === 3)
    await reserveCreditSale(token, args.p_envelope);
  const result = await request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
  assert.equal(result.response.status, 200, `${name}: ${result.raw}`);
  return Array.isArray(result.body) ? result.body[0] : result.body;
};
const uuidSql = (value) => `'${value}'::uuid`;
assert.equal(
  sql(
    "select to_regprocedure('public.credit_local_fault_legacy(uuid,uuid,uuid,text,date,date)') is not null",
  ),
  't',
  'local-only fault fixture is installed',
);

async function newUser(label) {
  const email = `credit-fault-${label}-${randomUUID()}@example.test`;
  const password = `CreditFault-${randomUUID()}-Aa9!`;
  const created = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.response.status, 200, created.raw);
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, login.raw);
  return { id: created.body.id, token: login.body.access_token };
}
function saId(seed = 1234) {
  const digits = `800101${String(seed).padStart(4, '0').slice(-4)}01`;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let n = Number(digits[i]);
    if ((i + 1) % 2 === 0) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

const owner = await newUser('owner');
const worker = await newUser('worker');
const shopId = randomUUID();
const sessionId = randomUUID();
const deviceId = randomUUID();
const productId = randomUUID();
const priceId = randomUUID();
const customerId = randomUUID();
let sequence = 0;
function envelope(type, payload, { operationId = randomUUID(), actor = worker, version = 1 } = {}) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId,
    operationType: type,
    payloadVersion: version,
    shopId,
    actorId: actor.id,
    deviceId,
    localSequence: sequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}
const line = (saleId, amount = '1000') => ({
  lineId: randomUUID(),
  productId,
  pricingMode: 'fixed',
  quantityThousandths: '1000',
  priceId,
  expectedLineTotalCents: amount,
});
function saleEnvelope({
  operationId = randomUUID(),
  customer = customerId,
  cash = '500',
  credit = '500',
} = {}) {
  return envelope(
    'sale.create',
    {
      saleId: randomUUID(),
      customerId: customer,
      lines: [line(null, String(BigInt(cash) + BigInt(credit)))],
      payments: [
        { paymentId: randomUUID(), method: 'cash', amountCents: String(cash) },
        { paymentId: randomUUID(), method: 'credit', amountCents: String(credit) },
      ].filter((payment) => BigInt(payment.amountCents) > 0n),
    },
    { operationId, version: 3 },
  );
}
function repaymentEnvelope({
  operationId = randomUUID(),
  repaymentId = randomUUID(),
  customer = customerId,
  method = 'cash',
  amount = '1000',
} = {}) {
  return envelope(
    'credit.repayment.record',
    {
      repaymentId,
      customerId: customer,
      method,
      amountCents: String(amount),
      ...(method === 'card' ? { terminalApproved: true } : {}),
    },
    { operationId },
  );
}
function opFacts(operationId) {
  return sql(
    `select (select count(*) from public.operations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(operationId)})||','||(select count(*) from public.sales where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(operationId)})||','||(select count(*) from public.sale_lines l join public.sales s on (s.shop_id,s.id)=(l.shop_id,l.sale_id) where s.shop_id=${uuidSql(shopId)} and s.operation_id=${uuidSql(operationId)})||','||(select count(*) from public.sale_payments where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(operationId)})||','||(select count(*) from public.inventory_movements where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(operationId)})||','||(select count(*) from public.cash_movements where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(operationId)})||','||(select count(*) from public.credit_obligations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(operationId)})||','||(select count(*) from public.credit_repayments where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(operationId)})||','||(select count(*) from public.credit_repayment_allocations a join public.credit_repayments r on (r.shop_id,r.id)=(a.shop_id,a.repayment_id) where r.shop_id=${uuidSql(shopId)} and r.operation_id=${uuidSql(operationId)})||','||(select count(*) from public.operations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(operationId)} and state='accepted')`,
  );
}
function stock() {
  return sql(
    `select coalesce(sum(quantity_delta),0)::text from public.inventory_movements where shop_id=${uuidSql(shopId)} and product_id=${uuidSql(productId)}`,
  );
}
function outstanding(customer = customerId) {
  return sql(
    `select (coalesce((select sum(original_cents::numeric) from public.credit_obligations where shop_id=${uuidSql(shopId)} and customer_id=${uuidSql(customer)}),0)-coalesce((select sum(amount_cents::numeric) from public.credit_repayment_allocations where shop_id=${uuidSql(shopId)} and customer_id=${uuidSql(customer)}),0))::text`,
  );
}
function cashNet() {
  return sql(
    `select coalesce(sum(delta_cents::numeric),0)::text from public.cash_movements where shop_id=${uuidSql(shopId)} and shop_session_id=${uuidSql(sessionId)}`,
  );
}
function stateSnapshot(customer = customerId) {
  return `${opFactsSnapshot()}|${stock()}|${outstanding(customer)}|${cashNet()}`;
}
function opFactsSnapshot() {
  return sql(
    `select (select count(*) from public.sales where shop_id=${uuidSql(shopId)})||','||(select count(*) from public.sale_lines where shop_id=${uuidSql(shopId)})||','||(select count(*) from public.sale_payments where shop_id=${uuidSql(shopId)})||','||(select count(*) from public.inventory_movements where shop_id=${uuidSql(shopId)})||','||(select count(*) from public.cash_movements where shop_id=${uuidSql(shopId)})||','||(select count(*) from public.credit_obligations where shop_id=${uuidSql(shopId)})||','||(select count(*) from public.credit_repayments where shop_id=${uuidSql(shopId)})||','||(select count(*) from public.credit_repayment_allocations where shop_id=${uuidSql(shopId)})||','||(select count(*) from public.operations where shop_id=${uuidSql(shopId)})`,
  );
}
function safeFault(result) {
  const raw = JSON.stringify(result);
  assert.equal(result.code, 'internal_error', raw);
  assert.ok(
    !/P0001|SQLSTATE|constraint|trigger|credit_local_fault|credit_obligations|private\./i.test(raw),
    raw,
  );
}
async function injectSale(env, fault) {
  return rpc(worker.token, 'credit_local_fault_sale', { p_envelope: env, p_fault: fault });
}
async function injectRepayment(env, fault) {
  return rpc(worker.token, 'credit_local_fault_repayment', { p_envelope: env, p_fault: fault });
}
async function assertSaleFault(fault, label) {
  const envp = saleEnvelope();
  await reserveCreditSale(worker.token, envp);
  const before = { facts: opFacts(envp.operationId), state: stateSnapshot() };
  const result = await injectSale(envp, fault);
  safeFault(result);
  assert.equal(
    opFacts(envp.operationId),
    '1,0,0,0,0,0,0,0,0,0',
    `${label}: reservation remains but no sale or business facts`,
  );
  assert.deepEqual(
    { facts: opFacts(envp.operationId), state: stateSnapshot() },
    before,
    `${label}: whole authoritative state equals pre-fault state`,
  );
  return envp;
}
async function assertRepaymentFault(envp, fault, label) {
  const before = {
    facts: opFacts(envp.operationId),
    state: stateSnapshot(envp.payload.customerId),
  };
  const result = await injectRepayment(envp, fault);
  safeFault(result);
  assert.equal(
    opFacts(envp.operationId),
    '0,0,0,0,0,0,0,0,0,0',
    `${label}: no operation, repayment, allocation or cash movement`,
  );
  assert.deepEqual(
    { facts: opFacts(envp.operationId), state: stateSnapshot(envp.payload.customerId) },
    before,
    `${label}: all ledgers and balances unchanged`,
  );
}

let cleanupError;
try {
  assert.equal(
    (await admin('/rest/v1/shops', 'POST', { id: shopId, name: 'Credit fault matrix' })).response
      .status,
    201,
  );
  assert.equal(
    (
      await admin('/rest/v1/shop_memberships', 'POST', [
        { shop_id: shopId, user_id: owner.id, role: 'owner' },
        { shop_id: shopId, user_id: worker.id, role: 'worker' },
      ])
    ).response.status,
    201,
  );
  await rpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
  await rpc(owner.token, 'record_opening_cash_float', {
    p_shop_id: shopId,
    p_float_id: randomUUID(),
    p_shop_session_id: sessionId,
    p_amount_cents: '10000',
  });
  await rpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
  await rpc(owner.token, 'create_product', {
    p_product_id: productId,
    p_shop_id: shopId,
    p_name: 'Fault stock',
    p_kind: 'physical',
    p_unit_code: 'each',
    p_pricing_mode: 'fixed',
    p_price_id: priceId,
    p_price_cents: '1000',
  });
  const opening = envelope(
    'inventory.opening_balance',
    {
      openingId: randomUUID(),
      lines: [{ lineId: randomUUID(), productId, quantityThousandths: '10000' }],
    },
    { actor: owner },
  );
  const openingResult = await rpc(owner.token, 'inventory_opening_balance', {
    p_envelope: opening,
  });
  assert.equal(openingResult.code, 'opening_recorded', JSON.stringify(openingResult));
  const registered = await rpc(owner.token, 'register_customer', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_name: 'Fault',
    p_surname: 'Matrix',
    p_phone: '0821234567',
    p_id_number: saId(),
    p_identity_inspected: true,
  });
  assert.equal(registered.code, 'registered');
  await rpc(owner.token, 'set_customer_credit_limit', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_request_id: randomUUID(),
    p_limit_cents: '30000',
  });
  const creditAccess = await rpc(owner.token, 'set_customer_credit_access', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_request_id: randomUUID(),
    p_credit_enabled: true,
    p_limit_cents: '30000',
    p_expected_version: 1,
  });
  assert.equal(creditAccess.code, 'credit_access_recorded');
  const knownDate = sql('select current_date::text');
  assert.equal(
    (
      await rpc(owner.token, 'record_legacy_credit_balance', {
        p_shop_id: shopId,
        p_legacy_balance_id: randomUUID(),
        p_customer_id: customerId,
        p_amount_cents: '20000',
        p_known_issued_on: knownDate,
        p_cutover_due_on: null,
      })
    ).code,
    'legacy_credit_recorded',
  );

  const legacyId = randomUUID();
  const legacyBefore = outstanding();
  const legacyFault = await rpc(owner.token, 'credit_local_fault_legacy', {
    p_shop_id: shopId,
    p_legacy_id: legacyId,
    p_customer_id: customerId,
    p_amount: '100',
    p_known_date: knownDate,
    p_cutover_date: null,
  });
  assert.equal(legacyFault.code, 'internal_error');
  assert.equal(outstanding(), legacyBefore);
  assert.equal(
    sql(
      `select count(*) from public.credit_obligations where shop_id=${uuidSql(shopId)} and id=${uuidSql(legacyId)}`,
    ),
    '0',
  );
  assert.ok(
    !/P0001|SQLSTATE|constraint|trigger|credit_local_fault|credit_obligations|private\./i.test(
      JSON.stringify(legacyFault),
    ),
  );
  console.log('legacy obligation insert fault: PASS');

  const saleCashFault = await assertSaleFault(
    'sale_cash_movement',
    'mixed credit sale cash movement fault',
  );
  const saleCashRetry = await rpc(worker.token, 'create_sale', { p_envelope: saleCashFault });
  assert.equal(saleCashRetry.state, 'accepted', JSON.stringify(saleCashRetry));
  const acceptedFacts = opFacts(saleCashFault.operationId);
  assert.equal(acceptedFacts, '1,1,1,2,1,1,1,0,0,1');
  const saleReplay = await rpc(worker.token, 'create_sale', { p_envelope: saleCashFault });
  assert.equal(saleReplay.state, 'accepted');
  assert.equal(
    opFacts(saleCashFault.operationId),
    acceptedFacts,
    'sale replay creates no duplicate facts',
  );
  console.log('mixed sale cash fault / rollback retry / replay: PASS');

  await assertSaleFault('sale_finish', 'mixed credit sale finish fault');
  console.log('mixed sale finish fault: PASS');

  const repaymentCashFault = repaymentEnvelope({ amount: '1000' });
  await assertRepaymentFault(
    repaymentCashFault,
    'repayment_cash_movement',
    'cash repayment movement fault',
  );
  const repaymentCashRetry = await rpc(worker.token, 'record_credit_repayment', {
    p_envelope: repaymentCashFault,
  });
  assert.equal(repaymentCashRetry.state, 'accepted', JSON.stringify(repaymentCashRetry));
  const repaymentFacts = opFacts(repaymentCashFault.operationId);
  assert.equal(repaymentFacts, '1,0,0,0,0,1,0,1,1,1');
  const repaymentReplay = await rpc(worker.token, 'record_credit_repayment', {
    p_envelope: repaymentCashFault,
  });
  assert.equal(repaymentReplay.state, 'accepted');
  assert.equal(opFacts(repaymentCashFault.operationId), repaymentFacts);
  console.log('cash repayment movement fault / rollback retry / replay: PASS');

  const cashFinish = repaymentEnvelope({ amount: '1000' });
  await assertRepaymentFault(cashFinish, 'repayment_finish', 'cash repayment finish fault');
  const cardFinish = repaymentEnvelope({ method: 'card', amount: '1000' });
  await assertRepaymentFault(cardFinish, 'card_repayment_finish', 'card repayment finish fault');
  const cardSuccess = repaymentEnvelope({ method: 'card', amount: '1000' });
  const cardAccepted = await rpc(worker.token, 'record_credit_repayment', {
    p_envelope: cardSuccess,
  });
  assert.equal(cardAccepted.state, 'accepted');
  assert.equal(
    sql(
      `select count(*) from public.cash_movements where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(cardSuccess.operationId)}`,
    ),
    '0',
    'successful card repayment creates no physical cash movement',
  );
  console.log('cash repayment finish fault / card finish fault / no-card-cash: PASS');

  const saleUnknown = saleEnvelope();
  const ignoredSaleResponse = await rpc(worker.token, 'create_sale', { p_envelope: saleUnknown });
  assert.equal(ignoredSaleResponse.state, 'accepted', JSON.stringify(ignoredSaleResponse));
  const saleUnknownBefore = opFacts(saleUnknown.operationId);
  const saleStateBeforeUnknown = opFactsSnapshot();
  const saleUnknownReplay = await rpc(worker.token, 'create_sale', { p_envelope: saleUnknown });
  assert.equal(saleUnknownReplay.state, 'accepted');
  assert.equal(opFacts(saleUnknown.operationId), saleUnknownBefore);
  assert.equal(
    opFactsSnapshot(),
    saleStateBeforeUnknown,
    'unknown-outcome sale replay changes no ledger counts',
  );
  const repaymentUnknown = repaymentEnvelope({ method: 'card', amount: '1000' });
  const ignoredRepaymentResponse = await rpc(worker.token, 'record_credit_repayment', {
    p_envelope: repaymentUnknown,
  });
  assert.equal(ignoredRepaymentResponse.state, 'accepted');
  const repaymentUnknownBefore = opFacts(repaymentUnknown.operationId);
  const repaymentStateBeforeUnknown = opFactsSnapshot();
  const repaymentUnknownReplay = await rpc(worker.token, 'record_credit_repayment', {
    p_envelope: repaymentUnknown,
  });
  assert.equal(repaymentUnknownReplay.state, 'accepted');
  assert.equal(opFacts(repaymentUnknown.operationId), repaymentUnknownBefore);
  assert.equal(
    opFactsSnapshot(),
    repaymentStateBeforeUnknown,
    'unknown-outcome repayment replay changes no ledger counts',
  );
  console.log('sale and repayment unknown-outcome replay: PASS');

  const rejectionCustomer = randomUUID();
  assert.equal(
    (
      await rpc(owner.token, 'register_customer', {
        p_shop_id: shopId,
        p_customer_id: rejectionCustomer,
        p_name: 'Reject',
        p_surname: 'Sale',
        p_phone: '0821234568',
        p_id_number: saId(5678),
        p_identity_inspected: true,
      })
    ).code,
    'registered',
  );
  await rpc(owner.token, 'set_customer_credit_limit', {
    p_shop_id: shopId,
    p_customer_id: rejectionCustomer,
    p_request_id: randomUUID(),
    p_limit_cents: '1',
  });
  assert.equal(
    (
      await rpc(owner.token, 'set_customer_credit_access', {
        p_shop_id: shopId,
        p_customer_id: rejectionCustomer,
        p_request_id: randomUUID(),
        p_credit_enabled: true,
        p_limit_cents: '1',
        p_expected_version: 1,
      })
    ).code,
    'credit_access_recorded',
  );
  const rejectedSale = saleEnvelope({ customer: rejectionCustomer, cash: '0', credit: '1000' });
  const rejection = await rpc(worker.token, 'create_sale', { p_envelope: rejectedSale });
  assert.equal(rejection.code, 'credit_limit_exceeded');
  const rejectedFacts = opFacts(rejectedSale.operationId);
  await rpc(owner.token, 'set_customer_credit_limit', {
    p_shop_id: shopId,
    p_customer_id: rejectionCustomer,
    p_request_id: randomUUID(),
    p_limit_cents: '20000',
  });
  await rpc(owner.token, 'set_customer_credit_access', {
    p_shop_id: shopId,
    p_customer_id: rejectionCustomer,
    p_request_id: randomUUID(),
    p_credit_enabled: true,
    p_limit_cents: '20000',
    p_expected_version: 2,
  });
  const rejectionReplay = await rpc(worker.token, 'create_sale', { p_envelope: rejectedSale });
  assert.equal(rejectionReplay.code, 'credit_limit_exceeded');
  assert.equal(opFacts(rejectedSale.operationId), rejectedFacts);
  const durableRepCustomer = randomUUID();
  assert.equal(
    (
      await rpc(owner.token, 'register_customer', {
        p_shop_id: shopId,
        p_customer_id: durableRepCustomer,
        p_name: 'Reject',
        p_surname: 'Repay',
        p_phone: '0821234569',
        p_id_number: saId(9876),
        p_identity_inspected: true,
      })
    ).code,
    'registered',
  );
  const rejectedRepayment = repaymentEnvelope({ customer: durableRepCustomer, amount: '1000' });
  assert.equal(
    (await rpc(worker.token, 'record_credit_repayment', { p_envelope: rejectedRepayment })).code,
    'repayment_exceeds_outstanding',
  );
  await rpc(owner.token, 'record_legacy_credit_balance', {
    p_shop_id: shopId,
    p_legacy_balance_id: randomUUID(),
    p_customer_id: durableRepCustomer,
    p_amount_cents: '1000',
    p_known_issued_on: knownDate,
    p_cutover_due_on: null,
  });
  assert.equal(
    (await rpc(worker.token, 'record_credit_repayment', { p_envelope: rejectedRepayment })).code,
    'repayment_exceeds_outstanding',
  );
  console.log('durable sale and repayment rejection after state change: PASS');

  const collisionCustomer = randomUUID();
  const secondCustomer = randomUUID();
  for (const [customer, seed] of [
    [collisionCustomer, 2468],
    [secondCustomer, 1357],
  ]) {
    assert.equal(
      (
        await rpc(owner.token, 'register_customer', {
          p_shop_id: shopId,
          p_customer_id: customer,
          p_name: 'Collision',
          p_surname: 'Matrix',
          p_phone: '0821234000',
          p_id_number: saId(seed),
          p_identity_inspected: true,
        })
      ).code,
      'registered',
    );
    assert.equal(
      (
        await rpc(owner.token, 'record_legacy_credit_balance', {
          p_shop_id: shopId,
          p_legacy_balance_id: randomUUID(),
          p_customer_id: customer,
          p_amount_cents: '10000',
          p_known_issued_on: knownDate,
          p_cutover_due_on: null,
        })
      ).code,
      'legacy_credit_recorded',
    );
  }
  const repId = randomUUID();
  const original = repaymentEnvelope({
    customer: collisionCustomer,
    repaymentId: repId,
    amount: '500',
    method: 'cash',
  });
  const canonical = await rpc(worker.token, 'record_credit_repayment', { p_envelope: original });
  assert.equal(canonical.state, 'accepted');
  const sameOpDifferentRep = {
    ...original,
    payload: { ...original.payload, repaymentId: randomUUID() },
  };
  assert.equal(
    (await rpc(worker.token, 'record_credit_repayment', { p_envelope: sameOpDifferentRep })).code,
    'operation_id_conflict',
  );
  const sameFact = repaymentEnvelope({
    customer: collisionCustomer,
    repaymentId: repId,
    amount: '500',
    method: 'cash',
  });
  assert.equal(
    (await rpc(worker.token, 'record_credit_repayment', { p_envelope: sameFact })).code,
    'repayment_replayed',
  );
  for (const [method, amount, customer, label] of [
    ['cash', '500', secondCustomer, 'different customer'],
    ['card', '500', collisionCustomer, 'cash/card'],
    ['cash', '501', collisionCustomer, 'different amount'],
  ]) {
    const collision = repaymentEnvelope({ customer, repaymentId: repId, amount, method });
    assert.equal(
      (await rpc(worker.token, 'record_credit_repayment', { p_envelope: collision })).code,
      'repayment_id_conflict',
      label,
    );
  }
  assert.equal(
    sql(
      `select count(*) from public.credit_repayments where shop_id=${uuidSql(shopId)} and id=${uuidSql(repId)}`,
    ),
    '1',
  );
  assert.equal(
    sql(
      `select count(*) from public.credit_repayment_allocations where shop_id=${uuidSql(shopId)} and repayment_id=${uuidSql(repId)}`,
    ),
    '1',
  );
  assert.equal(
    sql(
      `select count(*) from public.cash_movements where shop_id=${uuidSql(shopId)} and repayment_id=${uuidSql(repId)}`,
    ),
    '1',
  );
  console.log('repayment ID collision matrix A-F: PASS');
} finally {
  try {
    execFileSync('node', ['scripts/teardown-credit-faults.mjs'], { stdio: 'inherit' });
  } catch (error) {
    cleanupError = error;
  }
  const residue = sql(
    "select (select count(*)::text from pg_trigger where tgname like 'credit_local_fault_%')||(select count(*)::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.proname like 'credit_local_fault%' and n.nspname in ('public','private'))",
  );
  assert.equal(residue, '00', 'no local credit fault triggers or functions remain');
  assert.equal(
    sql(
      "select count(*) from pg_proc where proname in ('credit_local_fault','credit_local_fault_sale','credit_local_fault_repayment','credit_local_fault_legacy') and pronamespace in ('public'::regnamespace,'private'::regnamespace)",
    ),
    '0',
    'no credit fault helpers remain',
  );
}
if (cleanupError) throw cleanupError;
console.log(
  'Credit fault/idempotency suite passed; every injected failure rolled back all operation facts and state.',
);
