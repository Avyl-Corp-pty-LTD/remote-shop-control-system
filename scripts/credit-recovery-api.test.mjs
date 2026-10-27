import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');

async function request(path, { token = anonKey, method = 'GET', body, service = false } = {}) {
  const key = service ? serviceKey : anonKey;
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
const admin = (path, method, body) =>
  request(path, { method, body, service: true, token: serviceKey });
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
async function mustRpc(token, name, args) {
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 200, `${name}: ${JSON.stringify(result.body)}`);
  return Array.isArray(result.body) ? result.body[0] : result.body;
}
const sql = (statement) =>
  execFileSync(
    'psql',
    [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    {
      encoding: 'utf8',
    },
  ).trim();
const uuidSql = (value) => {
  assert.match(value, /^[0-9a-f-]{36}$/iu);
  return `'${value}'::uuid`;
};
async function waitFor(predicate, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function newUser(label) {
  const email = `credit-recovery-${label}-${randomUUID()}@example.test`;
  const password = `Recovery-${randomUUID()}-Aa9!`;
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
  const prefix = `800101${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}08`;
  let sum = 0;
  for (let index = 0; index < prefix.length; index += 1) {
    let digit = Number(prefix[index]);
    if ((index + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${prefix}${(10 - (sum % 10)) % 10}`;
}

const owner = await newUser('owner');
const worker = await newUser('worker');
const otherWorker = await newUser('other-worker');
const shopId = randomUUID();
const createdShop = await admin('/rest/v1/shops', 'POST', {
  id: shopId,
  name: 'Credit recovery fixture',
});
assert.equal(createdShop.response.status, 201, JSON.stringify(createdShop.body));
for (const user of [owner, worker, otherWorker]) {
  const member = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: user.id,
    role: user === owner ? 'owner' : 'worker',
  });
  assert.equal(member.response.status, 201, JSON.stringify(member.body));
}
const sessionId = randomUUID();
await mustRpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
const productId = randomUUID();
const priceId = randomUUID();
await mustRpc(owner.token, 'create_product', {
  p_product_id: productId,
  p_shop_id: shopId,
  p_name: 'Credit recovery item',
  p_kind: 'physical',
  p_unit_code: 'litre',
  p_pricing_mode: 'fixed',
  p_price_id: priceId,
  p_price_cents: '10000',
});
// Canonical stock opening (Sprint 11.4): physical Sales require it; zero keeps balances unchanged.
const openingBody = await mustRpc(owner.token, 'inventory_opening_balance', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'inventory.opening_balance',
    payloadVersion: 1,
    shopId: shopId,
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
assert.equal(openingBody.code, 'opening_recorded', JSON.stringify(openingBody));
const customerId = randomUUID();
const registered = await mustRpc(owner.token, 'register_customer', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_name: 'Recovery',
  p_surname: 'Fixture',
  p_phone: '0821234567',
  p_id_number: syntheticSaId(),
  p_identity_inspected: true,
});
assert.equal(registered.code, 'registered');
await mustRpc(owner.token, 'set_customer_credit_limit', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_request_id: randomUUID(),
  p_limit_cents: '1000000',
});
await mustRpc(owner.token, 'set_customer_credit_access', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_request_id: randomUUID(),
  p_credit_enabled: true,
  p_limit_cents: '1000000',
  p_expected_version: 1,
});

const deviceId = randomUUID();
let sequence = 0;
function creditEnvelope({ operationId = randomUUID(), dependencyIds = [] } = {}) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId,
    operationType: 'sale.create',
    payloadVersion: 3,
    shopId,
    actorId: worker.id,
    deviceId,
    localSequence: sequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds,
    payload: {
      saleId: randomUUID(),
      customerId,
      lines: [
        {
          lineId: randomUUID(),
          productId,
          pricingMode: 'fixed',
          quantityThousandths: '100',
          priceId,
          expectedLineTotalCents: '1000',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: '1000' }],
    },
  };
}
const createSale = async (envelope, token = worker.token) => {
  const result = await rpc(token, 'create_sale', { p_envelope: envelope });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body;
};
const reserve = (token, reservationRequestId, operationType = 'sale.create', payloadVersion = 3) =>
  mustRpc(token, 'reserve_credit_sale_operation', {
    p_shop_id: shopId,
    p_reservation_request_id: reservationRequestId,
    p_operation_type: operationType,
    p_payload_version: payloadVersion,
  });
async function reserveEnvelope(token, options = {}) {
  const reservationRequestId = options.reservationRequestId ?? randomUUID();
  const reservation = await reserve(token, reservationRequestId);
  assert.equal(reservation.kind, 'reserved', JSON.stringify(reservation));
  return {
    reservationRequestId,
    reservation,
    envelope: creditEnvelope({ operationId: reservation.operationId, ...options.envelope }),
  };
}
const resolve = (token, operationId) =>
  mustRpc(token, 'resolve_credit_sale', { p_shop_id: shopId, p_operation_id: operationId });
function factCounts(operationId) {
  const shop = uuidSql(shopId);
  const op = uuidSql(operationId);
  return JSON.parse(
    sql(`select json_build_object(
      'sales',(select count(*) from public.sales where shop_id=${shop} and operation_id=${op}),
      'lines',(select count(*) from public.sale_lines where shop_id=${shop} and sale_id in(select id from public.sales where shop_id=${shop} and operation_id=${op})),
      'payments',(select count(*) from public.sale_payments where shop_id=${shop} and operation_id=${op}),
      'inventory',(select count(*) from public.inventory_movements where shop_id=${shop} and operation_id=${op}),
      'cash',(select count(*) from public.cash_movements where shop_id=${shop} and operation_id=${op}),
      'obligations',(select count(*) from public.credit_obligations where shop_id=${shop} and operation_id=${op} and source='sale')
    )::text;`),
  );
}
const noEffects = { sales: 0, lines: 0, payments: 0, inventory: 0, cash: 0, obligations: 0 };

const unreservedEnvelope = creditEnvelope();
const unreservedCreate = await rpc(worker.token, 'create_sale', { p_envelope: unreservedEnvelope });
assert.equal(unreservedCreate.response.status, 403, JSON.stringify(unreservedCreate.body));
assert.equal(unreservedCreate.body.message, 'operation_not_reserved');
const unreservedResolution = await resolve(worker.token, unreservedEnvelope.operationId);
assert.deepEqual(
  { kind: unreservedResolution.kind, code: unreservedResolution.code },
  { kind: 'conflict', code: 'operation_id_conflict' },
  'a fresh UUID cannot be fenced before an authenticated reservation exists',
);
assert.equal(
  sql(
    `select count(*) from public.operations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(unreservedEnvelope.operationId)};`,
  ),
  '0',
  'an unreserved UUID creates no operation row',
);
assert.equal(
  sql(
    `select count(*) from public.operation_payloads where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(unreservedEnvelope.operationId)};`,
  ),
  '0',
  'an unreserved UUID creates no result payload row',
);
assert.equal(
  sql(
    `select count(*) from public.devices where shop_id=${uuidSql(shopId)} and id=${uuidSql(unreservedEnvelope.deviceId)};`,
  ),
  '0',
  'an unreserved UUID creates no synthetic device row',
);
assert.deepEqual(factCounts(unreservedEnvelope.operationId), noEffects);

const sharedRequestId = randomUUID();
const crossActorReservedSetup = await reserveEnvelope(worker.token, {
  reservationRequestId: sharedRequestId,
});
const crossActorReserved = crossActorReservedSetup.envelope;
const reservation = crossActorReservedSetup.reservation;
assert.deepEqual(
  { kind: reservation.kind, replayed: reservation.replayed },
  { kind: 'reserved', replayed: false },
);
assert.deepEqual(await reserve(worker.token, sharedRequestId), {
  kind: 'reserved',
  operationId: crossActorReserved.operationId,
  replayed: true,
});
const crossActorReserve = await reserve(otherWorker.token, sharedRequestId);
assert.equal(crossActorReserve.kind, 'reserved');
assert.notEqual(crossActorReserve.operationId, crossActorReserved.operationId);
assert.equal(
  sql(
    `select actor_user_id::text from public.operations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(crossActorReserve.operationId)};`,
  ),
  otherWorker.id,
  'the same request token under another actor creates a separate actor-owned operation',
);
for (const [operationType, payloadVersion] of [
  ['expense.record', 1],
  ['sale.create', 2],
]) {
  const changedReservation = await reserve(
    worker.token,
    sharedRequestId,
    operationType,
    payloadVersion,
  );
  assert.deepEqual(
    { kind: changedReservation.kind, code: changedReservation.code },
    { kind: 'conflict', code: 'operation_id_conflict' },
    'a reservation cannot be replayed under another type or version',
  );
}
assert.equal(
  sql(
    `select actor_user_id::text from public.operations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(crossActorReserved.operationId)};`,
  ),
  worker.id,
  'the first authenticated Worker remains the canonical reservation owner',
);
const preFenceFromOtherActor = await resolve(otherWorker.token, crossActorReserved.operationId);
assert.deepEqual(
  { kind: preFenceFromOtherActor.kind, code: preFenceFromOtherActor.code },
  { kind: 'conflict', code: 'operation_id_conflict' },
  'another Worker cannot pre-fence an unsent operation reserved by Worker A',
);
assert.equal(
  sql(
    `select state from public.operations where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(crossActorReserved.operationId)};`,
  ),
  'reserved',
  'cross-actor resolve leaves the reservation unchanged',
);
const submittedByOwner = await createSale(crossActorReserved);
assert.deepEqual(
  { state: submittedByOwner.state, code: submittedByOwner.code },
  { state: 'accepted', code: 'sale_recorded' },
  'Worker A can submit normally after Worker B was denied',
);
assert.deepEqual(factCounts(crossActorReserved.operationId), {
  sales: 1,
  lines: 1,
  payments: 1,
  inventory: 1,
  cash: 0,
  obligations: 1,
});

const fencedEnvelope = (await reserveEnvelope(worker.token)).envelope;
const fenced = await resolve(worker.token, fencedEnvelope.operationId);
assert.deepEqual(
  { state: fenced.state, code: fenced.code },
  { state: 'rejected', code: 'client_abandoned' },
  'fence stores a durable terminal result for an operation that has not arrived',
);
const lateReplay = await createSale(fencedEnvelope);
assert.deepEqual(
  { state: lateReplay.state, code: lateReplay.code, replayed: lateReplay.replayed },
  { state: 'rejected', code: 'client_abandoned', replayed: true },
  'late original envelope replays the terminal fence result',
);
assert.deepEqual(
  factCounts(fencedEnvelope.operationId),
  noEffects,
  'late replay has no business effects',
);
const changedReplay = await createSale({
  ...fencedEnvelope,
  payload: { ...fencedEnvelope.payload, saleId: randomUUID() },
});
assert.deepEqual(
  { state: changedReplay.state, code: changedReplay.code, replayed: changedReplay.replayed },
  { state: 'rejected', code: 'client_abandoned', replayed: true },
  'a changed payload cannot reuse a fenced operation ID to execute',
);
assert.deepEqual(
  factCounts(fencedEnvelope.operationId),
  noEffects,
  'changed replay has no business effects',
);

const acceptedEnvelope = (await reserveEnvelope(worker.token)).envelope;
const accepted = await createSale(acceptedEnvelope);
assert.equal(accepted.state, 'accepted');
const acceptedFence = await resolve(worker.token, acceptedEnvelope.operationId);
assert.deepEqual(
  { state: acceptedFence.state, code: acceptedFence.code },
  { state: 'accepted', code: 'sale_recorded' },
  'fence preserves an already accepted sale',
);
assert.deepEqual(factCounts(acceptedEnvelope.operationId), {
  sales: 1,
  lines: 1,
  payments: 1,
  inventory: 1,
  cash: 0,
  obligations: 1,
});
const crossActorFence = await resolve(otherWorker.token, acceptedEnvelope.operationId);
assert.deepEqual(
  { kind: crossActorFence.kind, code: crossActorFence.code },
  { kind: 'conflict', code: 'operation_id_conflict' },
  'another Worker receives only a generic operation collision and cannot change Actor A result',
);
assert.deepEqual(
  {
    state: (await resolve(worker.token, acceptedEnvelope.operationId)).state,
    code: acceptedFence.code,
  },
  { state: 'accepted', code: 'sale_recorded' },
);

const failedDependencyId = (await reserve(worker.token, randomUUID())).operationId;
const failedDependency = await resolve(worker.token, failedDependencyId);
assert.equal(failedDependency.code, 'client_abandoned');
const reviewEnvelope = (
  await reserveEnvelope(worker.token, {
    envelope: { dependencyIds: [failedDependency.operationId] },
  })
).envelope;
const ownerReview = await createSale(reviewEnvelope);
assert.deepEqual(
  { state: ownerReview.state, code: ownerReview.code },
  { state: 'needs_attention', code: 'dependency_failed' },
);
const preservedReview = await resolve(worker.token, reviewEnvelope.operationId);
assert.deepEqual(
  { state: preservedReview.state, code: preservedReview.code },
  { state: 'needs_attention', code: 'dependency_failed' },
  'fence preserves an existing terminal Owner-review result',
);
assert.deepEqual(factCounts(reviewEnvelope.operationId), noEffects);
const reviewReplay = await createSale(reviewEnvelope);
assert.deepEqual(
  { state: reviewReplay.state, code: reviewReplay.code, replayed: reviewReplay.replayed },
  { state: 'needs_attention', code: 'dependency_failed', replayed: true },
);

function gateOperationLock(operationId) {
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
    `begin; select pg_advisory_xact_lock(hashtextextended('${shopId}:${operationId}',0)); select pg_backend_pid(); select 'CREDIT_RECOVERY_GATE_READY';\n`,
  );
  return {
    stdout: () => stdout,
    stderr: () => stderr,
    async ready() {
      await waitFor(() => stdout.includes('CREDIT_RECOVERY_GATE_READY'), 'operation advisory gate');
      const pid = stdout.split(/\r?\n/u).find((part) => /^\d+$/u.test(part));
      assert.ok(pid, `missing advisory gate PID: ${stdout} ${stderr}`);
      return Number(pid);
    },
    async release() {
      child.stdin.write("commit; select 'CREDIT_RECOVERY_GATE_RELEASED';\n");
      await waitFor(() => stdout.includes('CREDIT_RECOVERY_GATE_RELEASED'), 'gate release');
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}
function blockedBy(gatePid, rpcName) {
  return Number(
    sql(`select count(*) from pg_stat_activity a
      where a.wait_event_type='Lock' and ${gatePid}=any(pg_blocking_pids(a.pid))
        and a.query ilike '%${rpcName}%';`),
  );
}
async function assertRaceOrder(first, second) {
  const saleEnvelope = (await reserveEnvelope(worker.token)).envelope;
  const gate = gateOperationLock(saleEnvelope.operationId);
  try {
    const gatePid = await gate.ready();
    const firstPromise =
      first === 'create_sale'
        ? createSale(saleEnvelope)
        : resolve(worker.token, saleEnvelope.operationId);
    await waitFor(() => blockedBy(gatePid, first), `${first} queued on operation lock`);
    const secondPromise =
      second === 'create_sale'
        ? createSale(saleEnvelope)
        : resolve(worker.token, saleEnvelope.operationId);
    await waitFor(() => blockedBy(gatePid, second) === 1, `${second} queued behind ${first}`);
    await gate.release();
    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);
    const outcomes = [firstResult, secondResult];
    const distinct = new Set(outcomes.map((outcome) => `${outcome.state}:${outcome.code}`));
    assert.equal(distinct.size, 1, `${first}/${second} has one canonical terminal truth`);
    const [state, code] = [...distinct][0].split(':');
    assert.ok(
      (state === 'accepted' && code === 'sale_recorded') ||
        (state === 'rejected' && code === 'client_abandoned'),
      `${first}/${second}: ${JSON.stringify(outcomes)}`,
    );
    if (state === 'accepted') {
      assert.deepEqual(factCounts(saleEnvelope.operationId), {
        sales: 1,
        lines: 1,
        payments: 1,
        inventory: 1,
        cash: 0,
        obligations: 1,
      });
    } else {
      assert.deepEqual(factCounts(saleEnvelope.operationId), noEffects);
    }
  } finally {
    await gate.release().catch(() => {});
    gate.close();
  }
}

await assertRaceOrder('create_sale', 'resolve_credit_sale');
await assertRaceOrder('resolve_credit_sale', 'create_sale');

async function assertReservationReplayRace(otherOperation, first) {
  const prepared = await reserveEnvelope(worker.token);
  const gate = gateOperationLock(prepared.envelope.operationId);
  const replayOperation = 'reserve_credit_sale_operation';
  const start = (operation) =>
    operation === replayOperation
      ? reserve(worker.token, prepared.reservationRequestId)
      : operation === 'create_sale'
        ? createSale(prepared.envelope)
        : resolve(worker.token, prepared.envelope.operationId);
  try {
    const gatePid = await gate.ready();
    const firstOperation = first === 'replay' ? replayOperation : otherOperation;
    const secondOperation = first === 'replay' ? otherOperation : replayOperation;
    // Observe each RPC waiting on the held canonical lock before launching the
    // next, so queue order is deterministic. Replay-first covers the reverse
    // order; create/resolve-first is the historical row→advisory inversion
    // trigger because replay can hold the row while waiting behind that RPC.
    const firstPromise = start(firstOperation).then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );
    await waitFor(
      () => blockedBy(gatePid, firstOperation) === 1,
      `${firstOperation} queued first on canonical operation lock`,
    );
    const secondPromise = start(secondOperation).then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );
    await waitFor(
      () => blockedBy(gatePid, secondOperation) === 1,
      `${secondOperation} queued second on canonical operation lock`,
    );
    await gate.release();
    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);
    for (const [operation, result] of [
      [firstOperation, firstResult],
      [secondOperation, secondResult],
    ]) {
      assert.equal(
        result.ok,
        true,
        `${first}-first ${otherOperation} race failed immediately (including 40P01): ${operation} ${JSON.stringify(result)}`,
      );
    }
    const replay = firstOperation === replayOperation ? firstResult.value : secondResult.value;
    const other = firstOperation === replayOperation ? secondResult.value : firstResult.value;
    if (otherOperation === 'create_sale') {
      const acceptedTruth =
        replay.kind === 'reserved' ||
        (replay.kind === 'result' &&
          replay.state === 'accepted' &&
          replay.code === 'sale_recorded');
      assert.ok(acceptedTruth, `${first}-first replay/create returned ${JSON.stringify(replay)}`);
      assert.equal(other.state, 'accepted', `${first}-first ${JSON.stringify(other)}`);
      assert.deepEqual(factCounts(prepared.envelope.operationId), {
        sales: 1,
        lines: 1,
        payments: 1,
        inventory: 1,
        cash: 0,
        obligations: 1,
      });
    } else {
      assert.deepEqual(
        { state: other.state, code: other.code },
        { state: 'rejected', code: 'client_abandoned' },
      );
      assert.ok(
        replay.kind === 'reserved' ||
          (replay.kind === 'result' &&
            replay.state === 'rejected' &&
            replay.code === 'client_abandoned'),
        `${first}-first replay/resolve returned ${JSON.stringify(replay)}`,
      );
      assert.deepEqual(factCounts(prepared.envelope.operationId), noEffects);
    }
  } finally {
    await gate.release().catch(() => {});
    gate.close();
  }
}

await assertReservationReplayRace('create_sale', 'replay');
await assertReservationReplayRace('create_sale', 'other');
await assertReservationReplayRace('resolve_credit_sale', 'replay');
await assertReservationReplayRace('resolve_credit_sale', 'other');

const reservationRaceRequestId = randomUUID();
const reservationRace = await Promise.all([
  reserve(worker.token, reservationRaceRequestId),
  reserve(worker.token, reservationRaceRequestId),
]);
assert.equal(reservationRace.filter((result) => result.kind === 'reserved').length, 2);
assert.equal(
  reservationRace[0].operationId,
  reservationRace[1].operationId,
  'same actor concurrent reservation replay receives the same canonical operation ID',
);
const reservationRaceWinner = worker;
const reservationRaceEnvelope = creditEnvelope({ operationId: reservationRace[0].operationId });
const reservationRaceSale = await createSale(
  { ...reservationRaceEnvelope, actorId: reservationRaceWinner.id },
  reservationRaceWinner.token,
);
assert.equal(reservationRaceSale.state, 'accepted');

const crossActorRequestId = randomUUID();
const [workerReservation, otherWorkerReservation] = await Promise.all([
  reserve(worker.token, crossActorRequestId),
  reserve(otherWorker.token, crossActorRequestId),
]);
assert.equal(workerReservation.kind, 'reserved');
assert.equal(otherWorkerReservation.kind, 'reserved');
assert.notEqual(
  workerReservation.operationId,
  otherWorkerReservation.operationId,
  'one actor cannot seize another actor reservation by reusing its request token',
);

const crossActorRaceEnvelope = (await reserveEnvelope(worker.token)).envelope;
const crossActorRace = await Promise.all([
  createSale(crossActorRaceEnvelope),
  resolve(otherWorker.token, crossActorRaceEnvelope.operationId),
]);
assert.deepEqual(
  { state: crossActorRace[0].state, code: crossActorRace[0].code },
  { state: 'accepted', code: 'sale_recorded' },
);
assert.deepEqual(
  { kind: crossActorRace[1].kind, code: crossActorRace[1].code },
  { kind: 'conflict', code: 'operation_id_conflict' },
);
assert.deepEqual(factCounts(crossActorRaceEnvelope.operationId), {
  sales: 1,
  lines: 1,
  payments: 1,
  inventory: 1,
  cash: 0,
  obligations: 1,
});

const activeReservationCount = (actorId) =>
  Number(
    sql(`select count(*) from public.operations where shop_id=${uuidSql(shopId)}
    and actor_user_id=${uuidSql(actorId)} and operation_type='sale.create' and payload_version=3
    and state='reserved' and reservation_expires_at>clock_timestamp();`),
  );
await resolve(otherWorker.token, otherWorkerReservation.operationId);
await resolve(otherWorker.token, crossActorReserve.operationId);
for (let attempt = 1; attempt <= 5; attempt += 1) {
  const blockedSend = await reserve(otherWorker.token, randomUUID());
  assert.equal(blockedSend.kind, 'reserved');
  assert.equal(
    activeReservationCount(otherWorker.id),
    1,
    `blocked-send attempt ${attempt} has one recoverable reservation before resolution`,
  );
  const noSendResolution = await resolve(otherWorker.token, blockedSend.operationId);
  assert.equal(noSendResolution.code, 'client_abandoned');
  assert.equal(
    activeReservationCount(otherWorker.id),
    0,
    `blocked-send attempt ${attempt} is terminalized and releases quota`,
  );
}
const legitimateAfterBlockedSends = await reserve(otherWorker.token, randomUUID());
assert.equal(legitimateAfterBlockedSends.kind, 'reserved');
const legitimateEnvelope = {
  ...creditEnvelope({ operationId: legitimateAfterBlockedSends.operationId }),
  actorId: otherWorker.id,
  deviceId: randomUUID(),
  localSequence: 1,
};
const legitimateAfterBlockedSendSale = await createSale(legitimateEnvelope, otherWorker.token);
assert.equal(legitimateAfterBlockedSendSale.state, 'accepted');
assert.deepEqual(factCounts(legitimateAfterBlockedSends.operationId), {
  sales: 1,
  lines: 1,
  payments: 1,
  inventory: 1,
  cash: 0,
  obligations: 1,
});
assert.equal(activeReservationCount(otherWorker.id), 0);
const workerReservationIds = [];
while (activeReservationCount(worker.id) < 5) {
  const row = await reserve(worker.token, randomUUID());
  assert.equal(row.kind, 'reserved');
  workerReservationIds.push(row.operationId);
}
assert.equal(activeReservationCount(worker.id), 5, 'five open reservations fit the named quota');
const overQuota = await reserve(worker.token, randomUUID());
assert.deepEqual(
  { kind: overQuota.kind, code: overQuota.code },
  { kind: 'quota_exceeded', code: 'credit_recovery_limit' },
);

const terminalized = await resolve(worker.token, workerReservationIds[0]);
assert.equal(terminalized.code, 'client_abandoned');
assert.equal(activeReservationCount(worker.id), 4, 'terminal reservations do not consume quota');
const replacementReservation = await reserve(worker.token, randomUUID());
assert.equal(replacementReservation.kind, 'reserved');
assert.equal(activeReservationCount(worker.id), 5);
assert.equal(
  (await resolve(worker.token, replacementReservation.operationId)).code,
  'client_abandoned',
);
assert.equal(activeReservationCount(worker.id), 4);

const quotaRace = await Promise.all([
  reserve(worker.token, randomUUID()),
  reserve(worker.token, randomUUID()),
]);
assert.equal(quotaRace.filter((result) => result.kind === 'reserved').length, 1);
assert.equal(
  quotaRace.filter((result) => result.kind === 'quota_exceeded').length,
  1,
  'concurrent request IDs cannot pass the same actor quota boundary',
);
assert.equal(activeReservationCount(worker.id), 5);

const expireOperationId = workerReservationIds[1];
const expireRequestId = sql(`select reservation_request_id::text from public.operations
  where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(expireOperationId)};`);
sql(`set session_replication_role=replica;
  update public.operations set reservation_expires_at=clock_timestamp()-interval '25 hours'
   where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(expireOperationId)};
  reset session_replication_role;`);
assert.equal(
  activeReservationCount(worker.id),
  4,
  'expired unused reservations leave the active quota',
);
const expiredReplay = await reserve(worker.token, expireRequestId);
assert.deepEqual(
  { kind: expiredReplay.kind, state: expiredReplay.state, code: expiredReplay.code },
  { kind: 'result', state: 'rejected', code: 'reservation_expired' },
  'replaying an expired request token returns its terminal result',
);
assert.equal(expiredReplay.operationId, expireOperationId);
const expiredCreate = await createSale(creditEnvelope({ operationId: expireOperationId }));
assert.deepEqual(
  { state: expiredCreate.state, code: expiredCreate.code },
  { state: 'rejected', code: 'reservation_expired' },
);
assert.deepEqual(
  factCounts(expireOperationId),
  noEffects,
  'expired operation cannot create sale effects',
);
const afterExpiry = await reserve(worker.token, randomUUID());
assert.equal(afterExpiry.kind, 'reserved', 'expired reservation releases quota capacity');
sql(`set session_replication_role=replica;
  update public.operations set reservation_expires_at=clock_timestamp()-interval '25 hours'
   where shop_id=${uuidSql(shopId)} and operation_id=${uuidSql(afterExpiry.operationId)};
  reset session_replication_role;`);
const expiredResolve = await resolve(worker.token, afterExpiry.operationId);
assert.deepEqual(
  { kind: expiredResolve.kind, state: expiredResolve.state, code: expiredResolve.code },
  { kind: 'result', state: 'rejected', code: 'reservation_expired' },
  'resolving an expired unused reservation records safe no-effect expiry',
);
assert.deepEqual(factCounts(afterExpiry.operationId), noEffects);
assert.equal(activeReservationCount(worker.id), 4, 'resolved expiry also releases quota capacity');

console.log(
  `Credit recovery API passed for synthetic shop ${shopId}; server-issued ID, quota, expiry, replay, and both lock orders verified.`,
);
