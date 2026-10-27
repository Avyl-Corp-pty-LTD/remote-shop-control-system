import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey);
async function request(path, { token = anonKey, key = anonKey, method = 'GET', body } = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  return { response, body: await response.json().catch(() => null) };
}
const admin = (path, method, body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
const reservationRequestIds = new WeakMap();
async function rpc(token, name, args) {
  if (name === 'create_sale' && args?.p_envelope?.payloadVersion === 3) {
    const envelope = args.p_envelope;
    let reservationRequestId = reservationRequestIds.get(envelope);
    if (!reservationRequestId) {
      reservationRequestId = randomUUID();
      reservationRequestIds.set(envelope, reservationRequestId);
    }
    const reservation = await request('/rest/v1/rpc/reserve_credit_sale_operation', {
      token,
      method: 'POST',
      body: {
        p_shop_id: envelope.shopId,
        p_reservation_request_id: reservationRequestId,
        p_operation_type: envelope.operationType,
        p_payload_version: envelope.payloadVersion,
      },
    });
    assert.equal(
      reservation.response.status,
      200,
      `reservation: ${JSON.stringify(reservation.body)}`,
    );
    envelope.operationId = reservation.body.operationId;
  }
  const r = await request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
  assert.equal(r.response.status, 200, `${name}: ${JSON.stringify(r.body)}`);
  return Array.isArray(r.body) ? r.body[0] : r.body;
}
const scalar = (sql) =>
  execFileSync('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
  }).trim();
const qid = (id) => `'${id}'::uuid`;
const suiteJohannesburgDate = scalar('select private.johannesburg_date(clock_timestamp())::text');
const databaseToday = scalar('select current_date::text');
async function waitFor(predicate, label) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function user(label) {
  const email = `repayment-race-${label}-${randomUUID()}@example.test`;
  const password = `Repayment-${randomUUID()}-Aa9!`;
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
function saId() {
  const prefix = `800101${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}0${Math.floor(Math.random() * 10)}`;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    let d = Number(prefix[i]);
    if ((i + 1) % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return `${prefix}${(10 - (sum % 10)) % 10}`;
}
const owner = await user('owner');
const worker = await user('worker');
const shopId = randomUUID();
const sessionId = randomUUID();
const deviceId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: shopId, name: 'Repayment concurrency fixture' }))
    .response.status,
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
await rpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
const productId = randomUUID();
const priceId = randomUUID();
await rpc(owner.token, 'create_product', {
  p_product_id: productId,
  p_shop_id: shopId,
  p_name: 'Repayment race credit item',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: priceId,
  p_price_cents: '10000',
});
// Canonical stock opening (Sprint 11.4): the physical Sale must find an initialized product.
const openingOutcome = await rpc(owner.token, 'inventory_opening_balance', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'inventory.opening_balance',
    payloadVersion: 1,
    shopId,
    actorId: owner.id,
    deviceId: randomUUID(),
    localSequence: 1,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      openingId: randomUUID(),
      lines: [{ lineId: randomUUID(), productId: productId, quantityThousandths: '0' }],
    },
  },
});
assert.equal(
  openingOutcome.code ?? openingOutcome.body?.code,
  'opening_recorded',
  JSON.stringify(openingOutcome),
);
let sequence = 0;
const daysAgo = (days) => scalar(`select ('${suiteJohannesburgDate}'::date-${days})::text`);
async function customer(label, amount, issuedOn = databaseToday) {
  const customerId = randomUUID();
  assert.equal(
    (
      await rpc(owner.token, 'register_customer', {
        p_shop_id: shopId,
        p_customer_id: customerId,
        p_name: 'Race',
        p_surname: label,
        p_phone: '0821234567',
        p_id_number: saId(),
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
        p_customer_id: customerId,
        p_amount_cents: String(amount),
        p_known_issued_on: issuedOn,
        p_cutover_due_on: null,
      })
    ).code,
    'legacy_credit_recorded',
  );
  assert.equal(
    (
      await rpc(owner.token, 'set_customer_credit_access', {
        p_shop_id: shopId,
        p_customer_id: customerId,
        p_request_id: randomUUID(),
        p_credit_enabled: true,
        p_limit_cents: '20000',
        p_expected_version: 1,
      })
    ).code,
    'credit_access_recorded',
  );
  return customerId;
}
function envelope(
  customerId,
  amount,
  operationId = randomUUID(),
  repaymentId = randomUUID(),
  method = 'cash',
) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId,
    operationType: 'credit.repayment.record',
    payloadVersion: 1,
    shopId,
    actorId: worker.id,
    deviceId,
    localSequence: sequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      repaymentId,
      customerId,
      method,
      amountCents: String(amount),
      ...(method === 'card' ? { terminalApproved: true } : {}),
    },
  };
}
function gate(customerId) {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (x) => {
    stdout += x;
  });
  child.stderr.on('data', (x) => {
    stderr += x;
  });
  child.stdin.write(
    `begin; select private.customer_credit_lock(${qid(shopId)},${qid(customerId)}); select pg_backend_pid(); select 'REPAYMENT_GATE_READY';\n`,
  );
  return {
    async ready() {
      await waitFor(() => stdout.includes('REPAYMENT_GATE_READY'), `customer gate (${stderr})`);
      return Number(stdout.split(/\r?\n/).find((x) => /^\d+$/.test(x)));
    },
    async release() {
      child.stdin.write("commit; select 'REPAYMENT_GATE_RELEASED';\n");
      await waitFor(() => stdout.includes('REPAYMENT_GATE_RELEASED'), 'gate release');
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}
function blockerCount(pid) {
  return Number(
    scalar(
      `select count(*) from pg_stat_activity a where a.wait_event_type='Lock' and a.query ilike '%record_credit_repayment%' and ${pid}=any(pg_blocking_pids(a.pid));`,
    ),
  );
}
function blockerCountMatching(pid, pattern) {
  return Number(
    scalar(
      `select count(*) from pg_stat_activity a where a.wait_event_type='Lock' and a.query ilike '%${pattern}%' and ${pid}=any(pg_blocking_pids(a.pid))`,
    ),
  );
}
async function raceOnCustomerGate(customerId, tasks, patterns, minimum = patterns.length) {
  const lockGate = gate(customerId);
  try {
    const pid = await lockGate.ready();
    const pending = tasks.map((task) => task());
    const deadline = Date.now() + 12000;
    let observed = 0;
    while (Date.now() < deadline) {
      observed = patterns.reduce((n, pattern) => n + blockerCountMatching(pid, pattern), 0);
      if (observed >= minimum) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(
      observed >= minimum,
      `EXPECTED_CUSTOMER_LOCK_BLOCKER_MISSING: ${patterns.join(',')} had ${observed} customer-gate blockers`,
    );
    await lockGate.release();
    return { results: await Promise.all(pending), blockers: observed };
  } finally {
    lockGate.close();
  }
}
function saleEnvelope(customerId, amount) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'sale.create',
    payloadVersion: 3,
    shopId,
    actorId: worker.id,
    deviceId,
    localSequence: sequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      saleId: randomUUID(),
      customerId,
      lines: [
        {
          lineId: randomUUID(),
          productId,
          pricingMode: 'fixed',
          quantityThousandths: String(amount / 10),
          priceId,
          expectedLineTotalCents: String(amount),
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: String(amount) }],
    },
  };
}
async function forced(customerId, envelopes) {
  const lockGate = gate(customerId);
  try {
    const pid = await lockGate.ready();
    const pending = envelopes.map((item) => {
      const entry = { done: false, promise: null };
      entry.promise = rpc(worker.token, 'record_credit_repayment', { p_envelope: item }).finally(
        () => {
          entry.done = true;
        },
      );
      return entry;
    });
    // The session FOR UPDATE lock serializes same-session calls before the
    // customer advisory lock, so the first writer is the customer-gate waiter.
    const deadline = Date.now() + 12000;
    let blockers = 0;
    while (Date.now() < deadline) {
      blockers = blockerCount(pid);
      if (blockers >= 1) break;
      if (pending.every((entry) => entry.done))
        throw new Error(
          `EXPECTED_CUSTOMER_LOCK_BLOCKER_MISSING: repayment requests completed with 0 customer advisory-lock blockers (gate PID ${pid})`,
        );
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (blockers < 1)
      throw new Error(
        `EXPECTED_CUSTOMER_LOCK_BLOCKER_MISSING: saw ${blockers} repayment blocker(s)`,
      );
    await lockGate.release();
    return { results: await Promise.all(pending.map((entry) => entry.promise)), blockers };
  } finally {
    lockGate.close();
  }
}
const deadlocksBefore = Number(
  scalar('select deadlocks from pg_stat_database where datname=current_database()'),
);
const overCustomer = await customer('overpay-race', 10000);
const over = await forced(overCustomer, [
  envelope(overCustomer, 8000),
  envelope(overCustomer, 8000),
]);
assert.ok(over.blockers >= 1);
assert.equal(
  over.results.filter((r) => r.state === 'accepted' && r.code === 'repayment_recorded').length,
  1,
);
assert.equal(
  over.results.filter((r) => r.state === 'rejected' && r.code === 'repayment_exceeds_outstanding')
    .length,
  1,
);
assert.equal(
  scalar(
    `select outstanding::text from private.credit_position_current(${qid(shopId)},${qid(overCustomer)})`,
  ),
  '2000',
);
const exactCustomer = await customer('exact-race', 20000);
const exact = await forced(exactCustomer, [
  envelope(exactCustomer, 10000),
  envelope(exactCustomer, 10000),
]);
assert.ok(exact.blockers >= 1);
assert.equal(exact.results.filter((r) => r.state === 'accepted').length, 2);
assert.equal(
  scalar(
    `select outstanding::text from private.credit_position_current(${qid(shopId)},${qid(exactCustomer)})`,
  ),
  '0',
);

// Repayment vs credit sale: both serialize on customer state after session/shop locks.
const saleRaceCustomer = await customer('repayment-v-sale', 20000);
const saleRace = await raceOnCustomerGate(
  saleRaceCustomer,
  [
    () =>
      rpc(worker.token, 'record_credit_repayment', {
        p_envelope: envelope(saleRaceCustomer, 10000),
      }),
    () => rpc(worker.token, 'create_sale', { p_envelope: saleEnvelope(saleRaceCustomer, 10000) }),
  ],
  ['record_credit_repayment', 'create_sale'],
  1,
);
assert.equal(saleRace.results[0].state, 'accepted');
assert.ok(
  [
    'sale_recorded',
    'credit_limit_exceeded',
    'credit_ban_active',
    'credit_overdue_outstanding',
  ].includes(saleRace.results[1].code),
);
assert.equal(
  scalar(
    `select outstanding::text from private.credit_position_current(${qid(shopId)},${qid(saleRaceCustomer)})`,
  ),
  saleRace.results[1].code === 'sale_recorded' ? '20000' : '10000',
);

const activePartialCustomer = await customer('overdue-partial-cure', 10000, daysAgo(120));
const activePartialRace = await raceOnCustomerGate(
  activePartialCustomer,
  [
    () =>
      rpc(worker.token, 'record_credit_repayment', {
        p_envelope: envelope(activePartialCustomer, 4000, randomUUID(), randomUUID(), 'card'),
      }),
    () =>
      rpc(worker.token, 'create_sale', { p_envelope: saleEnvelope(activePartialCustomer, 10000) }),
  ],
  ['record_credit_repayment', 'create_sale'],
  1,
);
assert.ok(activePartialRace.blockers >= 1);
assert.equal(activePartialRace.results[0].code, 'repayment_recorded');
assert.equal(activePartialRace.results[1].code, 'credit_ban_active');
assert.equal(
  scalar(
    `select outstanding::text from private.credit_position_current(${qid(shopId)},${qid(activePartialCustomer)})`,
  ),
  '6000',
);
assert.equal(
  scalar(
    `select overdue_outstanding::text||','||ban_active from private.credit_delinquency_state_now(${qid(shopId)},${qid(activePartialCustomer)})`,
  ),
  '6000,true',
);

const activeFullCustomer = await customer('overdue-active-ban-cure-race', 10000, daysAgo(120));
const activeFullRace = await raceOnCustomerGate(
  activeFullCustomer,
  [
    () =>
      rpc(worker.token, 'record_credit_repayment', {
        p_envelope: envelope(activeFullCustomer, 10000, randomUUID(), randomUUID(), 'card'),
      }),
    () => rpc(worker.token, 'create_sale', { p_envelope: saleEnvelope(activeFullCustomer, 10000) }),
  ],
  ['record_credit_repayment', 'create_sale'],
  1,
);
assert.ok(activeFullRace.blockers >= 1);
assert.equal(activeFullRace.results[0].code, 'repayment_recorded');
assert.equal(activeFullRace.results[1].code, 'credit_ban_active');
assert.equal(
  scalar(
    `select overdue_outstanding::text||','||has_unpaid_overdue||','||ban_active from private.credit_delinquency_state_now(${qid(shopId)},${qid(activeFullCustomer)})`,
  ),
  '0,false,true',
);

const expiredCureCustomer = await customer('overdue-expired-cure-race', 10000, daysAgo(220));
const expiredCureRace = await raceOnCustomerGate(
  expiredCureCustomer,
  [
    () =>
      rpc(worker.token, 'record_credit_repayment', {
        p_envelope: envelope(expiredCureCustomer, 10000, randomUUID(), randomUUID(), 'card'),
      }),
    () =>
      rpc(worker.token, 'create_sale', { p_envelope: saleEnvelope(expiredCureCustomer, 10000) }),
  ],
  ['record_credit_repayment', 'create_sale'],
  1,
);
assert.ok(expiredCureRace.blockers >= 1);
assert.equal(expiredCureRace.results[0].code, 'repayment_recorded');
assert.ok(
  ['sale_recorded', 'credit_overdue_outstanding'].includes(expiredCureRace.results[1].code),
);
assert.equal(
  scalar(
    `select overdue_outstanding::text||','||has_unpaid_overdue||','||ban_active from private.credit_delinquency_state_now(${qid(shopId)},${qid(expiredCureCustomer)})`,
  ),
  '0,false,false',
);
assert.equal(
  scalar(
    `select count(*)::text from public.credit_obligations where shop_id=${qid(shopId)} and customer_id=${qid(expiredCureCustomer)} and source='sale'`,
  ),
  expiredCureRace.results[1].code === 'sale_recorded' ? '1' : '0',
);

const expiredPartialCustomer = await customer('overdue-expired-partial-race', 10000, daysAgo(220));
const expiredPartialSale = saleEnvelope(expiredPartialCustomer, 10000);
const expiredPartialRepayment = envelope(
  expiredPartialCustomer,
  4000,
  randomUUID(),
  randomUUID(),
  'card',
);
const expiredPartialRace = await raceOnCustomerGate(
  expiredPartialCustomer,
  [
    () => rpc(worker.token, 'record_credit_repayment', { p_envelope: expiredPartialRepayment }),
    () => rpc(worker.token, 'create_sale', { p_envelope: expiredPartialSale }),
  ],
  ['record_credit_repayment', 'create_sale'],
  1,
);
assert.ok(expiredPartialRace.blockers >= 1);
assert.equal(expiredPartialRace.results[0].code, 'repayment_recorded');
assert.equal(expiredPartialRace.results[1].code, 'credit_overdue_outstanding');
assert.equal(
  scalar(
    `select count(*)::text from public.credit_repayments where shop_id=${qid(shopId)} and operation_id=${qid(expiredPartialRepayment.operationId)}`,
  ),
  '1',
);
assert.equal(
  scalar(
    `select outstanding::text from private.credit_position_current(${qid(shopId)},${qid(expiredPartialCustomer)})`,
  ),
  '6000',
);
assert.equal(
  scalar(
    `select coalesce(sum(amount_cents),0)::text from public.credit_repayment_allocations where shop_id=${qid(shopId)} and customer_id=${qid(expiredPartialCustomer)}`,
  ),
  '4000',
);
assert.equal(
  scalar(
    `select overdue_outstanding::text||','||has_unpaid_overdue||','||ban_active from private.credit_delinquency_state_now(${qid(shopId)},${qid(expiredPartialCustomer)})`,
  ),
  '6000,true,false',
);
assert.equal(
  scalar(
    `select (select count(*) from public.sales where shop_id=${qid(shopId)} and operation_id=${qid(expiredPartialSale.operationId)})||','||(select count(*) from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id where s.shop_id=${qid(shopId)} and s.operation_id=${qid(expiredPartialSale.operationId)})||','||(select count(*) from public.sale_payments where shop_id=${qid(shopId)} and operation_id=${qid(expiredPartialSale.operationId)})||','||(select count(*) from public.inventory_movements where shop_id=${qid(shopId)} and operation_id=${qid(expiredPartialSale.operationId)})||','||(select count(*) from public.cash_movements where shop_id=${qid(shopId)} and operation_id=${qid(expiredPartialSale.operationId)})||','||(select count(*) from public.credit_obligations where shop_id=${qid(shopId)} and operation_id=${qid(expiredPartialSale.operationId)})`,
  ),
  '0,0,0,0,0,0',
);

const firstEvaluationCustomer = await customer(
  'concurrent-historical-evaluation',
  10000,
  daysAgo(220),
);
const firstEvaluationRace = await raceOnCustomerGate(
  firstEvaluationCustomer,
  [
    () =>
      rpc(worker.token, 'create_sale', {
        p_envelope: saleEnvelope(firstEvaluationCustomer, 10000),
      }),
    () =>
      rpc(worker.token, 'create_sale', {
        p_envelope: saleEnvelope(firstEvaluationCustomer, 10000),
      }),
  ],
  ['create_sale'],
  2,
);
assert.ok(firstEvaluationRace.blockers >= 2);
assert.deepEqual(
  firstEvaluationRace.results.map((result) => result.code),
  ['credit_overdue_outstanding', 'credit_overdue_outstanding'],
);
assert.equal(
  scalar(
    `select count(*)::text from public.credit_obligations where shop_id=${qid(shopId)} and customer_id=${qid(firstEvaluationCustomer)}`,
  ),
  '1',
);
assert.equal(
  scalar(
    `select ban_start_on::text||','||ban_until_exclusive::text||','||ban_active from private.credit_delinquency_state_now(${qid(shopId)},${qid(firstEvaluationCustomer)})`,
  ),
  `${daysAgo(129)},${scalar(`select ('${daysAgo(129)}'::date+90)::text`)},false`,
);

// Repayment vs limit reduction: debt service remains valid after the lower limit wins.
const limitRaceCustomer = await customer('repayment-v-limit', 10000);
const limitRace = await raceOnCustomerGate(
  limitRaceCustomer,
  [
    () =>
      rpc(worker.token, 'record_credit_repayment', {
        p_envelope: envelope(limitRaceCustomer, 10000),
      }),
    () =>
      rpc(owner.token, 'set_customer_credit_access', {
        p_shop_id: shopId,
        p_customer_id: limitRaceCustomer,
        p_request_id: randomUUID(),
        p_credit_enabled: true,
        p_limit_cents: '0',
        p_expected_version: 2,
      }),
  ],
  ['record_credit_repayment', 'set_customer_credit_access'],
);
assert.equal(limitRace.results[0].code, 'repayment_recorded');
assert.equal(limitRace.results[1].code, 'credit_access_recorded');
assert.equal(
  scalar(
    `select outstanding::text from private.credit_position_current(${qid(shopId)},${qid(limitRaceCustomer)})`,
  ),
  '0',
);

// Repayment vs legacy import: the import-first history can be consumed; repayment-first rejects the stale overpayment.
const legacyRaceCustomer = await customer('repayment-v-legacy', 10000);
const legacyRequest = () =>
  rpc(owner.token, 'record_legacy_credit_balance', {
    p_shop_id: shopId,
    p_legacy_balance_id: randomUUID(),
    p_customer_id: legacyRaceCustomer,
    p_amount_cents: '5000',
    p_known_issued_on: '2025-02-01',
    p_cutover_due_on: null,
  });
const legacyRace = await raceOnCustomerGate(
  legacyRaceCustomer,
  [
    () =>
      rpc(worker.token, 'record_credit_repayment', {
        p_envelope: envelope(legacyRaceCustomer, 12000),
      }),
    legacyRequest,
  ],
  ['record_credit_repayment', 'record_legacy_credit_balance'],
);
assert.ok(
  ['repayment_recorded', 'repayment_exceeds_outstanding'].includes(legacyRace.results[0].code),
);
assert.equal(legacyRace.results[1].code, 'legacy_credit_recorded');
assert.equal(
  scalar(
    `select outstanding::text from private.credit_position_current(${qid(shopId)},${qid(legacyRaceCustomer)})`,
  ),
  legacyRace.results[0].code === 'repayment_recorded' ? '3000' : '15000',
);

// Concurrent same-operation retry and same repaymentId under distinct operations.
const replayCustomer = await customer('same-operation-replay', 5000);
const replayEnvelope = envelope(replayCustomer, 3000);
const replayRace = await raceOnCustomerGate(
  replayCustomer,
  [
    () => rpc(worker.token, 'record_credit_repayment', { p_envelope: replayEnvelope }),
    () => rpc(worker.token, 'record_credit_repayment', { p_envelope: replayEnvelope }),
  ],
  ['record_credit_repayment'],
);
assert.ok(replayRace.results.every((r) => r.state === 'accepted'));
assert.equal(
  replayRace.results.filter((r) => r.replayed === true).length,
  1,
  'same-operation concurrent caller receives the stable replay result',
);
assert.equal(
  Number(
    scalar(
      `select count(*) from public.credit_repayments where shop_id=${qid(shopId)} and customer_id=${qid(replayCustomer)}`,
    ),
  ),
  1,
);
assert.equal(
  Number(
    scalar(
      `select count(*) from public.cash_movements m join public.credit_repayments r on (r.shop_id,r.id)=(m.shop_id,m.repayment_id) where r.shop_id=${qid(shopId)} and r.customer_id=${qid(replayCustomer)} and m.movement_type='cash_repayment'`,
    ),
  ),
  1,
);
assert.equal(
  Number(
    scalar(
      `select count(*) from public.credit_repayment_allocations where shop_id=${qid(shopId)} and customer_id=${qid(replayCustomer)}`,
    ),
  ),
  1,
);

const idReplayCustomer = await customer('same-repayment-id', 5000);
const sharedRepaymentId = randomUUID();
const idReplayRace = await raceOnCustomerGate(
  idReplayCustomer,
  [
    () =>
      rpc(worker.token, 'record_credit_repayment', {
        p_envelope: envelope(idReplayCustomer, 3000, randomUUID(), sharedRepaymentId),
      }),
    () =>
      rpc(worker.token, 'record_credit_repayment', {
        p_envelope: envelope(idReplayCustomer, 3000, randomUUID(), sharedRepaymentId),
      }),
  ],
  ['record_credit_repayment'],
);
assert.ok(idReplayRace.results.every((r) => r.state === 'accepted'));
assert.equal(
  idReplayRace.results.filter((r) => r.code === 'repayment_replayed').length,
  1,
  'same repaymentId under a second operation returns canonical replay',
);
assert.equal(
  Number(
    scalar(
      `select count(*) from public.credit_repayments where shop_id=${qid(shopId)} and id=${qid(sharedRepaymentId)}`,
    ),
  ),
  1,
);

// Different repayments serialize into one canonical FIFO, independent of arrival order.
const fifoCustomer = await customer('concurrent-fifo', 10000);
assert.equal(
  (
    await rpc(owner.token, 'record_legacy_credit_balance', {
      p_shop_id: shopId,
      p_legacy_balance_id: randomUUID(),
      p_customer_id: fifoCustomer,
      p_amount_cents: '10000',
      p_known_issued_on: '2025-03-01',
      p_cutover_due_on: null,
    })
  ).code,
  'legacy_credit_recorded',
);
const fifoRace = await raceOnCustomerGate(
  fifoCustomer,
  [
    () =>
      rpc(worker.token, 'record_credit_repayment', { p_envelope: envelope(fifoCustomer, 7000) }),
    () =>
      rpc(worker.token, 'record_credit_repayment', { p_envelope: envelope(fifoCustomer, 7000) }),
  ],
  ['record_credit_repayment'],
);
assert.ok(fifoRace.results.every((r) => r.code === 'repayment_recorded'));
assert.equal(
  scalar(
    `select outstanding::text from private.credit_position_current(${qid(shopId)},${qid(fifoCustomer)})`,
  ),
  '6000',
);
assert.equal(
  Number(
    scalar(
      `select count(*) from public.credit_repayment_allocations a join public.credit_obligations o on (o.shop_id,o.id)=(a.shop_id,a.obligation_id) where a.shop_id=${qid(shopId)} and a.customer_id=${qid(fifoCustomer)} and o.ledger_seq=1 and a.amount_cents=7000`,
    ),
  ),
  1,
);
assert.equal(
  Number(
    scalar(
      `select count(*) from public.credit_repayment_allocations a join public.credit_obligations o on (o.shop_id,o.id)=(a.shop_id,a.obligation_id) where a.shop_id=${qid(shopId)} and a.customer_id=${qid(fifoCustomer)} and o.ledger_seq=1 and a.amount_cents=3000`,
    ),
  ),
  1,
);
assert.equal(
  Number(
    scalar(
      `select count(*) from public.credit_repayment_allocations a join public.credit_obligations o on (o.shop_id,o.id)=(a.shop_id,a.obligation_id) where a.shop_id=${qid(shopId)} and a.customer_id=${qid(fifoCustomer)} and o.ledger_seq=2 and a.amount_cents=4000`,
    ),
  ),
  1,
);
assert.equal(
  Number(
    scalar(
      `select count(*) from (select shop_id,repayment_id from public.credit_repayment_allocations where shop_id=${qid(shopId)} and customer_id=${qid(fifoCustomer)} group by shop_id,repayment_id having sum(amount_cents::numeric)<>7000) bad`,
    ),
  ),
  0,
);
assert.equal(
  Number(
    scalar(
      `select count(*) from (select repayment_id, allocation_seq from public.credit_repayment_allocations where shop_id=${qid(shopId)} and customer_id=${qid(fifoCustomer)} group by repayment_id, allocation_seq having count(*)>1) d`,
    ),
  ),
  0,
  'concurrent FIFO allocation sequence is unique within each repayment',
);
assert.equal(
  Number(
    scalar(
      `select count(*) from (select shop_id,customer_id,obligation_id from public.credit_repayment_allocations where shop_id=${qid(shopId)} and customer_id=${qid(fifoCustomer)} group by shop_id,customer_id,obligation_id having sum(amount_cents::numeric)>(select original_cents from public.credit_obligations o where (o.shop_id,o.customer_id,o.id)=(shop_id,customer_id,obligation_id))) bad`,
    ),
  ),
  0,
);
const deadlocksAfter = Number(
  scalar('select deadlocks from pg_stat_database where datname=current_database()'),
);
assert.equal(
  deadlocksAfter - deadlocksBefore,
  0,
  'repayment races introduce no PostgreSQL deadlocks',
);
console.log(
  `Repayment concurrency passed: overpay, exact, sale, limit, legacy, replay, same-ID, and FIFO races; observed customer advisory-lock blockers; 0 deadlocks.`,
);
