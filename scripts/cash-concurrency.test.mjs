import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
assert.equal(dbUrl.protocol, 'postgresql:');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(dbUrl.hostname));
assert.equal(dbUrl.port, '54332');
assert.equal(dbUrl.pathname, '/postgres');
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
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
function value(body) {
  return Array.isArray(body) ? body[0] : body;
}
async function call(token, name, args) {
  const response = await rpc(token, name, args);
  assert.equal(response.response.status, 200, `${name}: ${JSON.stringify(response.body)}`);
  return value(response.body);
}
async function rows(view, query) {
  const response = await admin(`/rest/v1/${view}?${query}`);
  assert.equal(response.response.status, 200, JSON.stringify(response.body));
  return response.body;
}
async function newUser(prefix) {
  const email = `cash-race-${prefix}-${randomUUID()}@example.test`;
  const password = `Race-${randomUUID()}-Aa9!`;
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

const owner = await newUser('owner');
const worker = await newUser('worker');
const businessDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Johannesburg',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
const bankedOn = businessDate;

async function fixture(label, { openingCents = '100000', cashControl = true } = {}) {
  const shopId = randomUUID();
  const sessionId = randomUUID();
  const created = await admin('/rest/v1/shops', 'POST', {
    id: shopId,
    name: `Cash transition race ${label} ${randomUUID()}`,
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  for (const [member, role] of [
    [owner, 'owner'],
    [worker, 'worker'],
  ]) {
    const membership = await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: shopId,
      user_id: member.id,
      role,
    });
    assert.equal(membership.response.status, 201, JSON.stringify(membership.body));
  }
  await call(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
  if (cashControl) {
    await call(owner.token, 'set_cash_policy', {
      p_shop_id: shopId,
      p_policy_id: randomUUID(),
      p_petty_cash_target_cents: '0',
      p_banking_weekdays: [3, 6],
    });
    await call(owner.token, 'record_opening_cash_float', {
      p_shop_id: shopId,
      p_float_id: randomUUID(),
      p_shop_session_id: sessionId,
      p_amount_cents: openingCents,
    });
  }
  await call(owner.token, 'activate_shop_session', { p_session_id: sessionId });
  return { shopId, sessionId, productId: null };
}

function envelope(f, type, payload, { deviceId = randomUUID(), localSequence = 1 } = {}) {
  return {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: type,
    payloadVersion: 1,
    shopId: f.shopId,
    actorId: worker.id,
    deviceId,
    localSequence,
    shopSessionId: f.sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}
const expenseEnvelope = (f, amountCents = '1000', paymentSource = 'till_cash') =>
  envelope(f, 'expense.record', {
    expenseId: randomUUID(),
    categoryCode: 'utilities',
    description: 'Session transition race expense',
    amountCents,
    paymentSource,
  });
const depositEnvelope = (f) =>
  envelope(f, 'bank_deposit.record', {
    depositId: randomUUID(),
    amountCents: '1000',
    bankedOn,
  });
const countEnvelope = (f, supersedesCountId) =>
  envelope(f, 'cash.count', {
    countId: randomUUID(),
    countedCents: '100000',
    ...(supersedesCountId ? { supersedesCountId } : {}),
  });
async function saleEnvelope(f, amountCents) {
  if (!f.productId) {
    f.productId = randomUUID();
    await call(owner.token, 'create_product', {
      p_product_id: f.productId,
      p_shop_id: f.shopId,
      p_name: `Cash lock sale ${randomUUID()}`,
      p_kind: 'digital_service',
      p_unit_code: 'each',
      p_pricing_mode: 'entered_at_sale',
      p_price_id: null,
      p_price_cents: null,
    });
  }
  const operation = envelope(f, 'sale.create', {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: f.productId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: amountCents,
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents }],
  });
  operation.payloadVersion = 2;
  return operation;
}

function startAdvisoryController() {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (errors += chunk));
  child.stdin.write("select pg_advisory_lock(82183201,1); select 'CASH_HOLD_READY';\n");
  return {
    child,
    output: () => output,
    errors: () => errors,
    send: (sql) => child.stdin.write(`${sql}\n`),
    close: () => {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}
function dbScalar(sql) {
  return execFileSync(
    'psql',
    [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql],
    {
      encoding: 'utf8',
    },
  ).trim();
}
async function waitFor(predicate, label, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function waitForDbWait(fragment, event, label) {
  const escaped = fragment.replaceAll("'", "''");
  await waitFor(
    () =>
      dbScalar(
        `select count(*) from pg_stat_activity where wait_event_type='Lock' and query ilike '%${escaped}%' and (${
          event === 'advisory' ? "wait_event='advisory'" : 'true'
        })`,
      ) !== '0',
    label,
  );
}
async function waitingBackendPid(fragment, event, label) {
  const escaped = fragment.replaceAll("'", "''");
  let pid = '';
  await waitFor(() => {
    pid = dbScalar(
      `select pid::text from pg_stat_activity where wait_event_type='Lock' and query ilike '%${escaped}%' and ${
        event === 'advisory' ? "wait_event='advisory'" : "wait_event<>'advisory'"
      } order by query_start desc limit 1`,
    );
    return pid !== '';
  }, label);
  return Number(pid);
}
function probeSessionShareNowait(sessionId) {
  const probe = `DO $probe$ DECLARE caught_state text; BEGIN
    BEGIN
      PERFORM s.id FROM public.shop_sessions s WHERE s.id='${sessionId}'::uuid FOR SHARE NOWAIT;
      RAISE NOTICE 'SESSION_SHARE_NOWAIT=ACQUIRED';
    EXCEPTION WHEN lock_not_available THEN
      GET STACKED DIAGNOSTICS caught_state = RETURNED_SQLSTATE;
      RAISE NOTICE 'SESSION_SHARE_NOWAIT=BLOCKED:%', caught_state;
    END;
  END $probe$;`;
  const result = spawnSync(
    'psql',
    [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', probe],
    {
      encoding: 'utf8',
    },
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  assert.equal(result.status, 0, `session lock probe failed: ${output}`);
  if (output.includes('SESSION_SHARE_NOWAIT=BLOCKED:55P03')) {
    return { state: 'blocked', sqlstate: '55P03' };
  }
  assert.ok(output.includes('SESSION_SHARE_NOWAIT=ACQUIRED'), output);
  return { state: 'acquired', sqlstate: null };
}
function assertBlockedBySessionWriter(firstPid, secondPid, sessionId) {
  const blocking = JSON.parse(
    dbScalar(`select array_to_json(pg_blocking_pids(${secondPid}))::text`),
  );
  assert.ok(
    blocking.includes(firstPid),
    `contender PID ${secondPid} blockers ${JSON.stringify(blocking)} include held writer PID ${firstPid}`,
  );
  const ungrantedLocks = Number(
    dbScalar(`select count(*) from pg_locks where pid=${secondPid} and not granted`),
  );
  assert.ok(ungrantedLocks > 0, `contender PID ${secondPid} has an ungranted PostgreSQL lock`);
  const sessionRelationLocks = Number(
    dbScalar(
      `select count(*) from pg_locks where pid in (${firstPid},${secondPid}) and relation='public.shop_sessions'::regclass and mode='RowShareLock' and granted`,
    ),
  );
  assert.equal(
    sessionRelationLocks,
    2,
    'both transactions have the shop_sessions row-lock table mode while the waiter is blocked',
  );
  const waiter = dbScalar(
    `select wait_event_type||':'||wait_event from pg_stat_activity where pid=${secondPid}`,
  );
  assert.match(waiter, /^Lock:/, 'contender backend remains in a PostgreSQL lock wait');
  assert.ok(sessionId, 'the direct NOWAIT probe separately verified this exact session row');
  return { firstPid, secondPid, blockingPids: blocking, ungrantedLocks, waiter };
}
async function heldOperationFirst(f, kind, operation, transitionName, transitionArgs) {
  const controller = startAdvisoryController();
  try {
    await waitFor(
      () => controller.output().includes('CASH_HOLD_READY'),
      'advisory barrier acquisition',
    );
    const heldPromise = rpc(worker.token, 'cash_with_session_hold_local', {
      p_envelope: operation,
      p_hold_kind: kind,
    });
    await waitForDbWait(
      'cash_with_session_hold_local',
      'advisory',
      `${kind} RPC to reach fixture hold`,
    );
    const transitionPromise = rpc(owner.token, transitionName, transitionArgs);
    await waitForDbWait(
      transitionName,
      'lock',
      `${transitionName} to wait for the held session row`,
    );
    controller.send("select pg_advisory_unlock(82183201,1); select 'CASH_HOLD_RELEASED';");
    const [heldResponse, transitionResponse] = await Promise.all([heldPromise, transitionPromise]);
    assert.equal(
      heldResponse.response.status,
      200,
      `${kind}: ${JSON.stringify(heldResponse.body)}`,
    );
    assert.equal(
      transitionResponse.response.status,
      200,
      `${transitionName}: ${JSON.stringify(transitionResponse.body)}`,
    );
    return {
      operation: value(heldResponse.body),
      transition: value(transitionResponse.body),
      waited: true,
    };
  } finally {
    controller.send('select pg_advisory_unlock(82183201,1);');
    controller.close();
  }
}
async function heldCashWriterFirst(
  f,
  kind,
  firstOperation,
  secondOperation,
  { expectedSessionLock = 'exclusive', expectContenderWait = true } = {},
) {
  const rpcName = {
    'sale.create': 'create_sale',
    'expense.record': 'expense_record',
    'bank_deposit.record': 'bank_deposit_record',
  };
  const controller = startAdvisoryController();
  try {
    assert.notEqual(
      firstOperation.deviceId,
      secondOperation.deviceId,
      'concurrent contenders must use distinct devices so device creation cannot serialize them',
    );
    await waitFor(
      () => controller.output().includes('CASH_HOLD_READY'),
      'advisory barrier acquisition',
    );
    const firstPromise = rpc(worker.token, 'cash_with_session_hold_local', {
      p_envelope: firstOperation,
      p_hold_kind: kind,
    });
    await waitForDbWait(
      'cash_with_session_hold_local',
      'advisory',
      `${kind} writer reaches fixture hold`,
    );
    const firstPid = await waitingBackendPid(
      'cash_with_session_hold_local',
      'advisory',
      'held writer backend PID',
    );
    const lockProbe = probeSessionShareNowait(f.sessionId);
    assert.equal(
      lockProbe.state,
      expectedSessionLock === 'exclusive' ? 'blocked' : 'acquired',
      `held writer has ${expectedSessionLock} session-row lock; FOR SHARE NOWAIT observed ${JSON.stringify(lockProbe)}`,
    );
    const secondPromise = rpc(worker.token, rpcName[secondOperation.operationType], {
      p_envelope: secondOperation,
    });
    let lockEvidence = null;
    let secondResponse;
    if (expectContenderWait) {
      const secondPid = await waitingBackendPid(
        rpcName[secondOperation.operationType],
        'lock',
        `${secondOperation.operationType} waits on the production session row`,
      );
      lockEvidence = assertBlockedBySessionWriter(firstPid, secondPid, f.sessionId);
    } else {
      secondResponse = await Promise.race([
        secondPromise,
        new Promise((_, reject) =>
          setTimeout(
            () =>
              reject(new Error('share-only contender did not complete while first remained held')),
            5000,
          ),
        ),
      ]);
      assert.equal(secondResponse.response.status, 200, JSON.stringify(secondResponse.body));
      assert.equal(
        dbScalar(
          `select count(*) from pg_stat_activity where pid=${firstPid} and wait_event_type='Lock' and wait_event='advisory'`,
        ),
        '1',
        'first share-only transaction remains held while its compatible contender completes',
      );
    }
    controller.send("select pg_advisory_unlock(82183201,1); select 'CASH_HOLD_RELEASED';");
    const [firstResponse, finalSecondResponse] = await Promise.all([
      firstPromise,
      secondResponse ? Promise.resolve(secondResponse) : secondPromise,
    ]);
    assert.equal(firstResponse.response.status, 200, JSON.stringify(firstResponse.body));
    assert.equal(
      finalSecondResponse.response.status,
      200,
      JSON.stringify(finalSecondResponse.body),
    );
    return {
      first: value(firstResponse.body),
      second: value(finalSecondResponse.body),
      waited: expectContenderWait,
      firstPid,
      lockProbe,
      lockEvidence,
    };
  } finally {
    controller.send('select pg_advisory_unlock(82183201,1);');
    controller.close();
  }
}
async function movementCount(f) {
  return rows(
    'cash_movement_view',
    `shop_id=eq.${f.shopId}&shop_session_id=eq.${f.sessionId}&select=id,movement_type,signed_delta_cents`,
  );
}
async function expenseCount(f, expenseId) {
  return rows('expense_view', `shop_id=eq.${f.shopId}&id=eq.${expenseId}&select=id,amount_cents`);
}
async function depositCount(f, depositId) {
  return rows(
    'bank_deposit_view',
    `shop_id=eq.${f.shopId}&id=eq.${depositId}&select=id,amount_cents,expected_deposit_cents`,
  );
}
async function counts(f, countId) {
  return rows(
    'cash_count_view',
    `shop_id=eq.${f.shopId}&id=eq.${countId}&select=id,supersedes_count_id,closing_attempt_seq,is_effective_tip`,
  );
}
async function sessionState(f) {
  const result = await admin(
    `/rest/v1/shop_sessions?id=eq.${f.sessionId}&select=id,state,closed_at`,
  );
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body[0];
}
async function operationState(f, operationId) {
  const result = await admin(
    `/rest/v1/operations?shop_id=eq.${f.shopId}&operation_id=eq.${operationId}&select=state,result_code`,
  );
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.length, 1);
  return result.body[0];
}
async function recordRootCount(f) {
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const operation = countEnvelope(f);
  const result = await call(worker.token, 'cash_count', { p_envelope: operation });
  assert.deepEqual([result.state, result.code], ['accepted', 'cash_counted']);
  return { operation, countId: operation.payload.countId };
}

const coverage = [];
const repetitions = 5;

for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`expense-first-${i}`);
  const op = expenseEnvelope(f);
  const raced = await heldOperationFirst(f, 'expense', op, 'begin_shop_closing', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual([raced.operation.state, raced.operation.code], ['accepted', 'expense_recorded']);
  assert.equal(raced.transition.state, 'closing');
  assert.equal((await expenseCount(f, op.payload.expenseId)).length, 1);
  assert.equal((await movementCount(f)).length, 1);
  assert.equal((await sessionState(f)).state, 'closing');
  coverage.push([
    'expense → closing',
    'expense first',
    true,
    'accepted/expense_recorded',
    'closing',
    '1 expense + 1 movement',
  ]);
}
for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`closing-first-expense-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const op = expenseEnvelope(f);
  const result = await call(worker.token, 'expense_record', { p_envelope: op });
  assert.deepEqual([result.state, result.code], ['accepted', 'expense_recorded']);
  assert.equal((await expenseCount(f, op.payload.expenseId)).length, 1);
  assert.equal((await movementCount(f)).length, 1);
  assert.equal((await sessionState(f)).state, 'closing');
  coverage.push([
    'closing → expense',
    'closing first',
    false,
    'closing succeeded; accepted/expense_recorded',
    'closing',
    '1 expense + 1 movement',
  ]);
}

for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`deposit-first-${i}`);
  const op = depositEnvelope(f);
  const raced = await heldOperationFirst(f, 'deposit', op, 'begin_shop_closing', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual(
    [raced.operation.state, raced.operation.code],
    ['accepted', 'bank_deposit_recorded'],
  );
  assert.equal(raced.transition.state, 'closing');
  const deposit = await depositCount(f, op.payload.depositId);
  assert.equal(deposit.length, 1);
  assert.equal(deposit[0].amount_cents, '1000');
  assert.equal(deposit[0].expected_deposit_cents, '100000');
  assert.equal((await movementCount(f)).length, 1);
  assert.equal((await sessionState(f)).state, 'closing');
  coverage.push([
    'deposit → closing',
    'deposit first',
    true,
    'accepted/bank_deposit_recorded',
    'closing',
    '1 deposit + 1 movement',
  ]);
}
for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`closing-first-deposit-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const op = depositEnvelope(f);
  const result = await call(worker.token, 'bank_deposit_record', { p_envelope: op });
  assert.deepEqual([result.state, result.code], ['accepted', 'bank_deposit_recorded']);
  const deposit = await depositCount(f, op.payload.depositId);
  assert.equal(deposit.length, 1);
  assert.equal(deposit[0].expected_deposit_cents, '100000');
  assert.equal((await movementCount(f)).length, 1);
  assert.equal((await sessionState(f)).state, 'closing');
  coverage.push([
    'closing → deposit',
    'closing first',
    false,
    'closing succeeded; accepted/bank_deposit_recorded',
    'closing',
    '1 deposit + 1 movement',
  ]);
}

for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`count-first-resume-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const op = countEnvelope(f);
  const raced = await heldOperationFirst(f, 'count', op, 'resume_shop_trading', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual([raced.operation.state, raced.operation.code], ['accepted', 'cash_counted']);
  assert.equal(raced.transition.state, 'active');
  assert.equal((await counts(f, op.payload.countId)).length, 1);
  assert.equal((await movementCount(f)).length, 0);
  assert.equal((await operationState(f, op.operationId)).result_code, 'cash_counted');
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const blockedClose = await rpc(owner.token, 'close_shop_session', { p_session_id: f.sessionId });
  assert.notEqual(
    blockedClose.response.status,
    200,
    'old attempt count cannot close a new attempt',
  );
  assert.match(blockedClose.body.message, /close_blocked/);
  await call(owner.token, 'resume_shop_trading', { p_session_id: f.sessionId });
  coverage.push([
    'count → resume',
    'count first',
    true,
    'accepted/cash_counted; resume succeeded',
    'active',
    '1 old-attempt count; 0 movement; new close blocked',
  ]);
}
for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`resume-first-count-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  await call(owner.token, 'resume_shop_trading', { p_session_id: f.sessionId });
  const op = countEnvelope(f);
  const result = await call(worker.token, 'cash_count', { p_envelope: op });
  assert.deepEqual([result.state, result.code], ['needs_attention', 'session_not_closing']);
  assert.equal((await counts(f, op.payload.countId)).length, 0);
  assert.equal((await movementCount(f)).length, 0);
  assert.equal((await sessionState(f)).state, 'active');
  const replay = await call(worker.token, 'cash_count', { p_envelope: op });
  assert.deepEqual([replay.state, replay.code], ['needs_attention', 'session_not_closing']);
  coverage.push([
    'resume → count',
    'resume first',
    false,
    'resume succeeded; needs_attention/session_not_closing',
    'active',
    '0 count + 0 movement; deterministic replay',
  ]);
}

for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`recount-first-resume-${i}`);
  const root = await recordRootCount(f);
  const recount = countEnvelope(f, root.countId);
  const raced = await heldOperationFirst(f, 'count', recount, 'resume_shop_trading', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual([raced.operation.state, raced.operation.code], ['accepted', 'cash_counted']);
  assert.equal(raced.transition.state, 'active');
  const chain = await rows(
    'cash_count_view',
    `shop_id=eq.${f.shopId}&shop_session_id=eq.${f.sessionId}&select=id,supersedes_count_id,closing_attempt_seq,is_effective_tip&order=recorded_at.asc`,
  );
  assert.equal(chain.length, 2);
  assert.equal(chain.find((row) => row.id === root.countId).is_effective_tip, false);
  assert.equal(chain.find((row) => row.id === recount.payload.countId).is_effective_tip, true);
  assert.equal(chain[1].supersedes_count_id, root.countId);
  assert.equal((await movementCount(f)).length, 0);
  coverage.push([
    'recount → resume',
    'recount first',
    true,
    'accepted/cash_counted; resume succeeded',
    'active',
    'root unchanged + exactly 1 successor; 0 movement',
  ]);
}
for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`resume-first-recount-${i}`);
  const root = await recordRootCount(f);
  await call(owner.token, 'resume_shop_trading', { p_session_id: f.sessionId });
  const recount = countEnvelope(f, root.countId);
  const result = await call(worker.token, 'cash_count', { p_envelope: recount });
  assert.deepEqual([result.state, result.code], ['needs_attention', 'session_not_closing']);
  assert.equal((await counts(f, root.countId)).length, 1);
  assert.equal((await counts(f, recount.payload.countId)).length, 0);
  assert.equal((await movementCount(f)).length, 0);
  assert.equal((await sessionState(f)).state, 'active');
  coverage.push([
    'resume → recount',
    'resume first',
    false,
    'resume succeeded; needs_attention/session_not_closing',
    'active',
    'root unchanged; no successor or movement',
  ]);
}

for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`count-first-close-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const op = countEnvelope(f);
  const raced = await heldOperationFirst(f, 'count', op, 'close_shop_session', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual([raced.operation.state, raced.operation.code], ['accepted', 'cash_counted']);
  assert.equal(raced.transition.state, 'closed');
  assert.equal((await counts(f, op.payload.countId)).length, 1);
  assert.equal((await movementCount(f)).length, 0);
  assert.equal((await sessionState(f)).state, 'closed');
  coverage.push([
    'count → close',
    'count first',
    true,
    'accepted/cash_counted; close succeeded',
    'closed',
    '1 effective count; 0 movement',
  ]);
}
for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`close-eval-first-count-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const close = await rpc(owner.token, 'close_shop_session', { p_session_id: f.sessionId });
  assert.notEqual(
    close.response.status,
    200,
    'close evaluation must be blocked without a current-attempt count',
  );
  assert.match(close.body.message, /close_blocked/);
  assert.equal((await sessionState(f)).state, 'closing');
  const op = countEnvelope(f);
  const counted = await call(worker.token, 'cash_count', { p_envelope: op });
  assert.deepEqual([counted.state, counted.code], ['accepted', 'cash_counted']);
  await call(owner.token, 'close_shop_session', { p_session_id: f.sessionId });
  assert.equal((await sessionState(f)).state, 'closed');
  assert.equal((await counts(f, op.payload.countId)).length, 1);
  assert.equal((await movementCount(f)).length, 0);
  coverage.push([
    'close evaluation → count',
    'close evaluated first',
    false,
    'close_blocked; count accepted; later close succeeded',
    'closed',
    '1 effective count; 0 movement',
  ]);
}

const cashWriterCoverage = [];
const shareOnlyExpensePair = await fixture('share-only-non-till-pair');
const shareOnlyExpenseA = expenseEnvelope(shareOnlyExpensePair, '1000', 'non_till');
const shareOnlyExpenseB = expenseEnvelope(shareOnlyExpensePair, '2000', 'non_till');
const shareOnlyRace = await heldCashWriterFirst(
  shareOnlyExpensePair,
  'expense',
  shareOnlyExpenseA,
  shareOnlyExpenseB,
  { expectedSessionLock: 'share', expectContenderWait: false },
);
assert.deepEqual([shareOnlyRace.first.state, shareOnlyRace.second.state], ['accepted', 'accepted']);
assert.deepEqual(shareOnlyRace.lockProbe, { state: 'acquired', sqlstate: null });
assert.equal(shareOnlyRace.waited, false);
assert.equal(
  (await expenseCount(shareOnlyExpensePair, shareOnlyExpenseA.payload.expenseId)).length,
  1,
);
assert.equal(
  (await expenseCount(shareOnlyExpensePair, shareOnlyExpenseB.payload.expenseId)).length,
  1,
);
assert.equal((await movementCount(shareOnlyExpensePair)).length, 0);
cashWriterCoverage.push(
  'negative control non_till expense: FOR SHARE NOWAIT succeeds, contender completes while first remains held, 0 movements',
);

for (const winner of ['expense-a', 'expense-b']) {
  const f = await fixture(`expense-overflow-${winner}`, { openingCents: '0' });
  const expenseA = expenseEnvelope(f, '5000000000000000000');
  const expenseB = expenseEnvelope(f, '5000000000000000000');
  const first = winner === 'expense-a' ? expenseA : expenseB;
  const second = winner === 'expense-a' ? expenseB : expenseA;
  const result = await heldCashWriterFirst(f, 'expense', first, second);
  assert.deepEqual([result.first.state, result.first.code], ['accepted', 'expense_recorded']);
  assert.deepEqual([result.second.state, result.second.code], ['rejected', 'amount_out_of_range']);
  assert.equal((await expenseCount(f, first.payload.expenseId)).length, 1);
  assert.equal((await expenseCount(f, second.payload.expenseId)).length, 0);
  assert.equal((await movementCount(f)).length, 1);
  const position = (
    await rows(
      'cash_position_view',
      `shop_id=eq.${f.shopId}&shop_session_id=eq.${f.sessionId}&select=basis_cents,basis_source,movement_net_cents,expected_cash_cents`,
    )
  )[0];
  assert.deepEqual(position, {
    basis_cents: '0',
    basis_source: 'opening_float',
    movement_net_cents: '-5000000000000000000',
    expected_cash_cents: '-5000000000000000000',
  });
  cashWriterCoverage.push(
    `expense overflow ${winner}: one accepted, one rejected, lock wait observed`,
  );
}

for (const winner of ['sale', 'expense']) {
  // Each direction independently approaches a bigint boundary, while the
  // opposite signed movement returns the ledger to its safe starting point.
  // Opposite-signed cash movements cannot make their combined endpoint exceed
  // both individually safe endpoints.
  const f = await fixture(`sale-expense-near-boundary-${winner}`, {
    openingCents: '223372036854775807',
  });
  const sale = await saleEnvelope(f, '9000000000000000000');
  const expense = expenseEnvelope(f, '9000000000000000000');
  const first = winner === 'sale' ? sale : expense;
  const second = winner === 'sale' ? expense : sale;
  const result = await heldCashWriterFirst(f, winner, first, second);
  assert.deepEqual(
    [result.first.state, result.first.code],
    ['accepted', winner === 'sale' ? 'sale_recorded' : 'expense_recorded'],
  );
  assert.deepEqual(
    [result.second.state, result.second.code],
    ['accepted', winner === 'sale' ? 'expense_recorded' : 'sale_recorded'],
  );
  assert.equal((await movementCount(f)).length, 2);
  const expected = (
    await rows(
      'cash_position_view',
      `shop_id=eq.${f.shopId}&shop_session_id=eq.${f.sessionId}&select=expected_cash_cents`,
    )
  )[0].expected_cash_cents;
  assert.equal(expected, '223372036854775807');
  cashWriterCoverage.push(
    `sale/expense near-boundary ${winner} first: both accepted, final cash remains exact, lock wait observed`,
  );
}

const normalExpensePair = await fixture('normal-expense-pair');
const normalExpenseA = expenseEnvelope(normalExpensePair, '1000');
const normalExpenseB = expenseEnvelope(normalExpensePair, '2000');
const normalExpenseRace = await heldCashWriterFirst(
  normalExpensePair,
  'expense',
  normalExpenseA,
  normalExpenseB,
);
assert.deepEqual(
  [normalExpenseRace.first.state, normalExpenseRace.second.state],
  ['accepted', 'accepted'],
);
assert.equal((await movementCount(normalExpensePair)).length, 2);
cashWriterCoverage.push('ordinary expense/expense: both accepted, lock wait observed');

const normalDepositExpense = await fixture('normal-deposit-expense');
const normalDeposit = depositEnvelope(normalDepositExpense);
const normalExpense = expenseEnvelope(normalDepositExpense, '2000');
const depositExpenseRace = await heldCashWriterFirst(
  normalDepositExpense,
  'deposit',
  normalDeposit,
  normalExpense,
);
assert.deepEqual(
  [depositExpenseRace.first.state, depositExpenseRace.second.state],
  ['accepted', 'accepted'],
);
assert.equal((await movementCount(normalDepositExpense)).length, 2);
cashWriterCoverage.push('ordinary deposit/expense: both accepted, lock wait observed');

const noBasis = await fixture('no-basis-overflow', { cashControl: false });
const noBasisExpenseA = expenseEnvelope(noBasis, '5000000000000000000');
const noBasisExpenseB = expenseEnvelope(noBasis, '5000000000000000000');
const noBasisA = await call(worker.token, 'expense_record', { p_envelope: noBasisExpenseA });
const noBasisB = await call(worker.token, 'expense_record', { p_envelope: noBasisExpenseB });
assert.deepEqual([noBasisA.state, noBasisA.code], ['accepted', 'expense_recorded']);
assert.deepEqual([noBasisB.state, noBasisB.code], ['rejected', 'amount_out_of_range']);
const noBasisPosition = (
  await rows(
    'cash_position_view',
    `shop_id=eq.${noBasis.shopId}&shop_session_id=eq.${noBasis.sessionId}&select=basis_cents,basis_source,movement_net_cents`,
  )
)[0];
assert.deepEqual(noBasisPosition, {
  basis_cents: null,
  basis_source: 'no_basis',
  movement_net_cents: '-5000000000000000000',
});
assert.equal((await movementCount(noBasis)).length, 1);
cashWriterCoverage.push(
  'no-basis sequential overflow: first accepted, second rejected, basis remains absent',
);

assert.equal(coverage.length, 50);
assert.ok(coverage.every((row) => row[2] === true || row[2] === false));
console.log(
  `Cash writer serialization passed: ${cashWriterCoverage.length} deterministic scenarios.`,
);
for (const result of cashWriterCoverage) console.log(result);
console.log(
  `Cash transition concurrency passed: ${coverage.length} forced orderings, ${repetitions} repetitions each; every held contender was observed waiting in pg_stat_activity; no deadlocks.`,
);
for (const row of coverage) console.log(row.join(' | '));
