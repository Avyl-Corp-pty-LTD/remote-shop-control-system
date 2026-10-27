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
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method !== 'GET' ? { Prefer: 'return=representation' } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  return { response, body: await response.json().catch(() => null) };
}
const admin = (path, method = 'GET', body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
const rpc = async (token, name, args) => {
  const result = await request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
  assert.equal(result.response.status, 200, `${name}: ${JSON.stringify(result.body)}`);
  return Array.isArray(result.body) ? result.body[0] : result.body;
};
const scalar = (sql) =>
  execFileSync('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
  }).trim();
const uuidSql = (value) => {
  assert.match(value, /^[0-9a-f-]{36}$/i);
  return `'${value}'::uuid`;
};
async function waitFor(predicate, label, timeoutMs = 12000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function newUser(label) {
  const email = `sale-credit-race-${label}-${randomUUID()}@example.test`;
  const password = `SaleCredit-${randomUUID()}-Aa9!`;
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

const owner = await newUser('owner');
const worker = await newUser('worker');
const shopId = randomUUID();
const shop = await admin('/rest/v1/shops', 'POST', {
  id: shopId,
  name: 'Sale credit concurrency fixture',
});
assert.equal(shop.response.status, 201, JSON.stringify(shop.body));
const members = await admin('/rest/v1/shop_memberships', 'POST', [
  { shop_id: shopId, user_id: owner.id, role: 'owner' },
  { shop_id: shopId, user_id: worker.id, role: 'worker' },
]);
assert.equal(members.response.status, 201, JSON.stringify(members.body));
const sessionId = randomUUID();
await rpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await rpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
const productId = randomUUID();
const priceId = randomUUID();
await rpc(owner.token, 'create_product', {
  p_product_id: productId,
  p_shop_id: shopId,
  p_name: 'Sale credit race item',
  p_kind: 'physical',
  p_unit_code: 'litre',
  p_pricing_mode: 'fixed',
  p_price_id: priceId,
  p_price_cents: '10000',
});
// Canonical stock opening (Sprint 11.4): the race must reach the customer lock, not the initialization guard.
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
      lines: [{ lineId: randomUUID(), productId, quantityThousandths: '0' }],
    },
  },
});
assert.equal(openingOutcome.code, 'opening_recorded', JSON.stringify(openingOutcome));
async function customer(label, limitCents) {
  const customerId = randomUUID();
  const registered = await rpc(owner.token, 'register_customer', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_name: 'Synthetic',
    p_surname: label,
    p_phone: '0821234567',
    p_id_number: syntheticSaId(),
    p_identity_inspected: true,
  });
  assert.equal(registered.code, 'registered');
  const access = await rpc(owner.token, 'set_customer_credit_access', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_request_id: randomUUID(),
    p_credit_enabled: true,
    p_limit_cents: String(limitCents),
    p_expected_version: 1,
  });
  assert.equal(access.code, 'credit_access_recorded', JSON.stringify(access));
  return customerId;
}
function saleEnvelope(customerId, amountCents, { operationId = randomUUID(), cashCents = 0 } = {}) {
  const payments = [];
  if (cashCents > 0)
    payments.push({ paymentId: randomUUID(), method: 'cash', amountCents: String(cashCents) });
  payments.push({
    paymentId: randomUUID(),
    method: 'credit',
    amountCents: String(amountCents - cashCents),
  });
  return {
    envelopeVersion: 1,
    operationId,
    operationType: 'sale.create',
    payloadVersion: 3,
    shopId,
    actorId: worker.id,
    deviceId: randomUUID(),
    localSequence: 1,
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
          quantityThousandths: String(amountCents / 10),
          priceId,
          expectedLineTotalCents: String(amountCents),
        },
      ],
      payments,
    },
  };
}
const reservationRequestIds = new WeakMap();
const createSale = async (envelope) => {
  let reservationRequestId = reservationRequestIds.get(envelope);
  if (!reservationRequestId) {
    reservationRequestId = randomUUID();
    reservationRequestIds.set(envelope, reservationRequestId);
  }
  const reservation = await rpc(worker.token, 'reserve_credit_sale_operation', {
    p_shop_id: envelope.shopId,
    p_reservation_request_id: reservationRequestId,
    p_operation_type: envelope.operationType,
    p_payload_version: envelope.payloadVersion,
  });
  envelope.operationId = reservation.operationId;
  return rpc(worker.token, 'create_sale', { p_envelope: envelope });
};
const rawRpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
function gateCustomerLock(customerId) {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdin.write(
    `begin; select private.customer_credit_lock(${uuidSql(shopId)},${uuidSql(customerId)}); select pg_backend_pid(); select 'SALE_CREDIT_GATE_READY';\n`,
  );
  return {
    stdout: () => stdout,
    stderr: () => stderr,
    async ready() {
      await waitFor(() => stdout.includes('SALE_CREDIT_GATE_READY'), 'customer lock gate');
      const line = stdout.split(/\r?\n/).find((part) => /^\d+$/.test(part));
      assert.ok(line, `missing gate PID: ${stdout} ${stderr}`);
      return Number(line);
    },
    async release() {
      child.stdin.write("commit; select 'SALE_CREDIT_GATE_RELEASED';\n");
      await waitFor(() => stdout.includes('SALE_CREDIT_GATE_RELEASED'), 'gate release');
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}
const waitCount = (gatePid, includeLegacy = false, includeLimit = false) =>
  Number(
    scalar(
      `select count(*) from pg_stat_activity a where a.wait_event_type='Lock' and (a.query ilike '%create_sale%' ${includeLegacy ? "or a.query ilike '%record_legacy_credit_balance%'" : ''} ${includeLimit ? "or a.query ilike '%set_customer_credit_limit%' or a.query ilike '%set_customer_credit_access%'" : ''}) and ${gatePid}=any(pg_blocking_pids(a.pid));`,
    ),
  );
async function blockedSales(customerId, envelopes, minimumWaiters = envelopes.length) {
  const gate = gateCustomerLock(customerId);
  try {
    const gatePid = await gate.ready();
    const pending = envelopes.map((item) => {
      const entry = { done: false, settled: null };
      entry.promise = createSale(item).then(
        (value) => {
          entry.done = true;
          entry.settled = { ok: true, value };
        },
        (error) => {
          entry.done = true;
          entry.settled = { ok: false, error };
        },
      );
      return entry;
    });
    const deadline = Date.now() + 12000;
    let blockers = 0;
    while (Date.now() < deadline) {
      blockers = waitCount(gatePid);
      if (blockers >= minimumWaiters) break;
      if (pending.every((entry) => entry.done)) {
        const settled = pending.map((entry) => entry.settled);
        const details = settled
          .map((entry) => (entry.ok ? entry.value.code : String(entry.error)))
          .join(' | ');
        const duplicateSequence = /credit_obligations_shop_id_customer_id_ledger_seq_key/.test(
          details,
        );
        const reason = duplicateSequence
          ? 'EXPECTED_CUSTOMER_SERIALIZATION_INVARIANT_FAILED'
          : 'EXPECTED_CUSTOMER_LOCK_BLOCKER_MISSING';
        throw new Error(
          `${reason}: both sale requests completed while the customer gate PID ${gatePid} had ${blockers} blocker(s); outcomes: ${details}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(
      blockers >= minimumWaiters,
      `HARNESS_SETUP_INCOMPLETE: expected ${minimumWaiters} customer-lock waiters, observed ${blockers}`,
    );
    assert.ok(
      waitCount(gatePid) >= minimumWaiters,
      'pg_blocking_pids confirms sale.create is blocked on the customer gate',
    );
    await gate.release();
    await Promise.all(pending.map((entry) => entry.promise));
    const settled = pending.map((entry) => entry.settled);
    const failed = settled.find((result) => !result.ok);
    if (failed) {
      const errorText = `${String(failed.error)} ${failed.error?.message ?? ''}`;
      if (/credit_obligations_shop_id_customer_id_ledger_seq_key/.test(errorText)) {
        throw new Error(
          `EXPECTED_CUSTOMER_SERIALIZATION_INVARIANT_FAILED: bypassing customer lock raced ledger_seq assignment and PostgreSQL rejected a duplicate customer ledger sequence (${errorText.slice(0, 300)})`,
        );
      }
      throw failed.error;
    }
    return settled.map((result) => result.value);
  } finally {
    gate.close();
  }
}
const saleCount = (customerId) =>
  Number(
    scalar(
      `select count(*) from public.credit_obligations where shop_id=${uuidSql(shopId)} and customer_id=${uuidSql(customerId)} and source='sale';`,
    ),
  );
const deadlocksBefore = Number(
  scalar('select deadlocks from pg_stat_database where datname=current_database();'),
);

const overLimitCustomer = await customer('over-limit', 20000);
const overLimit = await blockedSales(overLimitCustomer, [
  saleEnvelope(overLimitCustomer, 15000),
  saleEnvelope(overLimitCustomer, 15000),
]);
assert.equal(overLimit.filter((result) => result.state === 'accepted').length, 1);
assert.equal(overLimit.filter((result) => result.code === 'credit_limit_exceeded').length, 1);
assert.equal(saleCount(overLimitCustomer), 1);

const boundaryCustomer = await customer('exact-boundary', 20000);
const exactBoundary = await blockedSales(boundaryCustomer, [
  saleEnvelope(boundaryCustomer, 10000),
  saleEnvelope(boundaryCustomer, 10000),
]);
assert.equal(exactBoundary.filter((result) => result.state === 'accepted').length, 2);
assert.equal(saleCount(boundaryCustomer), 2);

const limitCustomer = await customer('limit-v-sale', 30000);
const sale = saleEnvelope(limitCustomer, 20000);
const limitGate = gateCustomerLock(limitCustomer);
let limitRace;
let limitUpdate;
try {
  const gatePid = await limitGate.ready();
  limitUpdate = rpc(owner.token, 'set_customer_credit_access', {
    p_shop_id: shopId,
    p_customer_id: limitCustomer,
    p_request_id: randomUUID(),
    p_credit_enabled: true,
    p_limit_cents: '10000',
    p_expected_version: 2,
  });
  const saleAttempt = createSale(sale);
  await waitFor(
    () => waitCount(gatePid, false, true) >= 2,
    'limit change and sale wait on one customer lock',
  );
  assert.ok(
    waitCount(gatePid, false, true) >= 2,
    'pg_blocking_pids observes both the owner limit change and worker sale',
  );
  await limitGate.release();
  limitRace = await saleAttempt;
} finally {
  limitGate.close();
}
const changedLimit = await limitUpdate;
assert.equal(changedLimit.code, 'credit_access_recorded');
assert.ok(['sale_recorded', 'credit_limit_exceeded'].includes(limitRace.code));
assert.ok(saleCount(limitCustomer) <= 1);
if (limitRace.code === 'sale_recorded') {
  assert.equal(
    scalar(
      `select effective_limit_cents_applied::text from public.credit_obligations where shop_id=${uuidSql(shopId)} and customer_id=${uuidSql(limitCustomer)} and source='sale';`,
    ),
    '30000',
    'sale accepted before the limit change preserves the old effective limit snapshot',
  );
}

const legacyCustomer = await customer('legacy-v-sale', 20000);
const legacyEnvelope = saleEnvelope(legacyCustomer, 15000);
const gate = gateCustomerLock(legacyCustomer);
let legacyResult;
let legacySaleResult;
try {
  const gatePid = await gate.ready();
  legacyResult = rpc(owner.token, 'record_legacy_credit_balance', {
    p_shop_id: shopId,
    p_legacy_balance_id: randomUUID(),
    p_customer_id: legacyCustomer,
    p_amount_cents: '10000',
    p_known_issued_on: '2025-01-01',
    p_cutover_due_on: null,
  });
  legacySaleResult = createSale(legacyEnvelope);
  await waitFor(() => waitCount(gatePid, true) >= 2, 'legacy and sale wait on one customer lock');
  assert.ok(
    waitCount(gatePid, true) >= 2,
    'legacy insert and sale both visibly block on customer serialization',
  );
  await gate.release();
} finally {
  gate.close();
}
const [legacyOutcome, saleOutcome] = await Promise.all([legacyResult, legacySaleResult]);
assert.ok(
  (legacyOutcome.code === 'legacy_credit_recorded' &&
    ['credit_limit_exceeded', 'credit_ban_active', 'credit_overdue_outstanding'].includes(
      saleOutcome.code,
    )) ||
    (legacyOutcome.code === 'legacy_bootstrap_closed' && saleOutcome.state === 'accepted'),
  `legacy/sale race must produce one valid chronology: ${JSON.stringify([legacyOutcome, saleOutcome])}`,
);

const replayCustomer = await customer('same-operation-replay', 20000);
const replayEnvelope = saleEnvelope(replayCustomer, 1000, { cashCents: 200 });
const replay = await blockedSales(replayCustomer, [replayEnvelope, replayEnvelope], 1);
assert.equal(replay.filter((result) => result.state === 'accepted').length, 2);
assert.equal(replay.filter((result) => result.replayed === false).length, 1);
assert.equal(replay.filter((result) => result.replayed === true).length, 1);
assert.equal(saleCount(replayCustomer), 1);
const operationId = replayEnvelope.operationId;
assert.equal(
  Number(
    scalar(
      `select count(*) from public.cash_movements where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(operationId)};`,
    ),
  ),
  1,
  'same-operation replay creates one cash movement',
);
assert.equal(
  Number(
    scalar(
      `select count(*) from public.inventory_movements where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(operationId)} and movement_type='sale';`,
    ),
  ),
  1,
  'same-operation replay creates one stock movement',
);

// Force the reviewed shop/session interaction: sale owns shop+session and waits
// on the customer gate; opening-float setup must then wait on that sale at shop.
const floatRaceCustomer = await customer('opening-float-v-sale', 20000);
const floatRaceSale = saleEnvelope(floatRaceCustomer, 1000);
const floatGate = gateCustomerLock(floatRaceCustomer);
let floatSalePromise;
let floatAttempt;
try {
  const gatePid = await floatGate.ready();
  floatSalePromise = createSale(floatRaceSale);
  await waitFor(
    () => waitCount(gatePid) >= 1,
    'credit sale holds shop/session while waiting on customer',
  );
  const salePid = Number(
    scalar(
      `select a.pid from pg_stat_activity a where a.query ilike '%create_sale%' and ${gatePid}=any(pg_blocking_pids(a.pid)) limit 1;`,
    ),
  );
  assert.ok(
    Number.isInteger(salePid) && salePid > 0,
    'pg_blocking_pids identifies the gated sale backend',
  );
  floatAttempt = rawRpc(owner.token, 'record_opening_cash_float', {
    p_shop_id: shopId,
    p_float_id: randomUUID(),
    p_shop_session_id: sessionId,
    p_amount_cents: '0',
  });
  await waitFor(
    () =>
      Number(
        scalar(
          `select count(*) from pg_stat_activity a where a.query ilike '%record_opening_cash_float%' and a.wait_event_type='Lock' and ${salePid}=any(pg_blocking_pids(a.pid));`,
        ),
      ) > 0,
    'opening-float RPC waits on the sale transaction at the shop lock',
  );
  assert.ok(
    Number(
      scalar(
        `select count(*) from pg_stat_activity a where a.query ilike '%record_opening_cash_float%' and a.wait_event_type='Lock' and ${salePid}=any(pg_blocking_pids(a.pid));`,
      ),
    ) > 0,
    'pg_blocking_pids proves opening-float reached the conflicting shop lock',
  );
  await floatGate.release();
} finally {
  floatGate.close();
}
const [floatSaleOutcome, floatOutcome] = await Promise.all([floatSalePromise, floatAttempt]);
assert.equal(
  floatSaleOutcome.state,
  'accepted',
  'credit sale resolves after the customer gate releases',
);
assert.equal(
  floatOutcome.response.status,
  400,
  `active session makes opening-float setup fail by its business rule: ${JSON.stringify(floatOutcome.body)}`,
);
assert.match(String(floatOutcome.body?.message ?? ''), /session_not_current/);

const deadlocksAfter = Number(
  scalar('select deadlocks from pg_stat_database where datname=current_database();'),
);
assert.equal(deadlocksAfter - deadlocksBefore, 0, 'credit sale races create no deadlocks');
console.log(
  'Sprint 9.3 sale-credit concurrency passed: over-limit, exact boundary, limit change, legacy bootstrap, replay, opening-float lock order; customer and shop blockers observed; zero deadlocks.',
);
