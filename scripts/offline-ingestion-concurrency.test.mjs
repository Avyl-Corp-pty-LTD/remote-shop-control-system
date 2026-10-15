import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const local = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(local.API_URL);
const dbUrl = new URL(local.DB_URL);
const { ANON_KEY: anonKey, SERVICE_ROLE_KEY: serviceKey } = local;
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
  request(path, { token: serviceKey, key: serviceKey, method, body });
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
const sql = (statement) =>
  execFileSync(
    'psql',
    [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    {
      encoding: 'utf8',
    },
  ).trim();
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;

async function waitFor(predicate, label, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function advisoryGate(namespace, lockId) {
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
    `select pg_advisory_lock(${namespace},${lockId}); select pg_backend_pid(); select 'OFFLINE_GATE_${namespace}_${lockId}_READY';\n`,
  );
  return {
    child,
    async ready() {
      await waitFor(
        () => stdout.includes(`OFFLINE_GATE_${namespace}_${lockId}_READY`),
        'gate ready',
      );
      const pidLine = stdout.split(/\r?\n/).find((line) => /^\d+$/.test(line));
      assert.ok(pidLine, `missing gate PID: ${stdout} ${stderr}`);
      return Number(pidLine);
    },
    async release() {
      child.stdin.write(
        `select pg_advisory_unlock(${namespace},${lockId}); select 'OFFLINE_GATE_${namespace}_${lockId}_RELEASED';\n`,
      );
      await waitFor(
        () => stdout.includes(`OFFLINE_GATE_${namespace}_${lockId}_RELEASED`),
        'gate release',
      );
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}

function hashedAdvisoryGate(lockExpression, label) {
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
    `select pg_advisory_lock(${lockExpression}); select pg_backend_pid(); select 'HASH_GATE_${label}_READY';\n`,
  );
  return {
    async ready() {
      await waitFor(() => stdout.includes(`HASH_GATE_${label}_READY`), 'hash gate ready');
      const pidLine = stdout.split(/\r?\n/).find((line) => /^\d+$/.test(line));
      assert.ok(pidLine, `missing hash gate PID: ${stdout} ${stderr}`);
      return Number(pidLine);
    },
    async release() {
      child.stdin.write(
        `select pg_advisory_unlock(${lockExpression}); select 'HASH_GATE_${label}_RELEASED';\n`,
      );
      await waitFor(() => stdout.includes(`HASH_GATE_${label}_RELEASED`), 'hash gate release');
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}

function asyncSql(statement, marker) {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdin.write(`${statement}; select '${marker}';\n`);
  return {
    stdout: () => stdout,
    stderr: () => stderr,
    async result() {
      await waitFor(() => stdout.includes(marker), `SQL completion ${marker}`);
      const number = stdout.split(/\r?\n/).find((line) => /^\d+(\.\d+)?$/.test(line));
      assert.ok(number, `missing SQL result: ${stdout} ${stderr}`);
      return Number(number);
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}

function waiters(fragment) {
  return JSON.parse(
    sql(
      `select coalesce(json_agg(json_build_object('pid',a.pid,'blockers',pg_blocking_pids(a.pid),'wait',a.wait_event)),'[]'::json)::text from pg_stat_activity a where a.wait_event_type='Lock' and a.query ilike '%${fragment}%' and a.pid<>pg_backend_pid()`,
    ),
  );
}
async function observeBlocked(fragment, expected, blockerPids = []) {
  let found = [];
  await waitFor(() => {
    found = waiters(fragment);
    return found.length >= expected;
  }, `${expected} ${fragment} lock waiters`);
  assert.ok(
    found.every((waiter) => waiter.blockers.length > 0),
    'every request has a database blocker',
  );
  if (blockerPids.length)
    assert.ok(found.some((waiter) => blockerPids.some((pid) => waiter.blockers.includes(pid))));
  return found;
}

async function newUser(label) {
  const email = `offline-race-${label}-${randomUUID()}@example.test`;
  const password = `OfflineRace-${randomUUID()}-Aa9!`;
  const created = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.response.status, 200, JSON.stringify(created.body));
  const logged = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(logged.response.status, 200, JSON.stringify(logged.body));
  return { id: created.body.id, token: logged.body.access_token };
}
async function addMember(shop, user, role = 'worker') {
  const result = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shop,
    user_id: user.id,
    role,
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
}
async function revoke(shop, user) {
  const result = await admin(
    `/rest/v1/shop_memberships?shop_id=eq.${shop}&user_id=eq.${user.id}&revoked_at=is.null`,
    'PATCH',
    { revoked_at: new Date().toISOString() },
  );
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.length, 1);
  return result.body[0].revoked_at;
}
async function enroll(user, shop, device) {
  const result = await rpc(user.token, 'register_device_actor', {
    p_shop_id: shop,
    p_device_id: device,
  });
  return result;
}

const deadlocksBefore = Number(
  sql('select deadlocks from pg_stat_database where datname=current_database()'),
);
const owner = await newUser('owner');
const enrollFirst = await newUser('enroll-first');
const revokeFirst = await newUser('revoke-first');
const actorA = await newUser('actor-a');
const actorB = await newUser('actor-b');
const neverMember = await newUser('never-member');
const shop = randomUUID();
const shopResponse = await admin('/rest/v1/shops', 'POST', {
  id: shop,
  name: `Offline races ${shop}`,
});
assert.equal(shopResponse.response.status, 201, JSON.stringify(shopResponse.body));
await addMember(shop, owner, 'owner');
for (const user of [enrollFirst, revokeFirst, actorA, actorB]) await addMember(shop, user);
const session = randomUUID();
let result = await rpc(owner.token, 'open_shop_session', {
  p_session_id: session,
  p_shop_id: shop,
});
assert.equal(result.response.status, 200, JSON.stringify(result.body));
result = await rpc(owner.token, 'activate_shop_session', { p_session_id: session });
assert.equal(result.response.status, 200, JSON.stringify(result.body));
const device = randomUUID();
const price = randomUUID();
const product = randomUUID();
result = await rpc(owner.token, 'create_product', {
  p_product_id: product,
  p_shop_id: shop,
  p_name: 'Offline race product',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: price,
  p_price_cents: 1200,
});
// Canonical stock opening (Sprint 11.4): physical Sales require it; zero keeps balances unchanged.
const openingBody = await rpc(owner.token, 'inventory_opening_balance', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'inventory.opening_balance',
    payloadVersion: 1,
    shopId: shop,
    actorId: owner.id,
    deviceId: randomUUID(),
    localSequence: 1,
    shopSessionId: session,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      openingId: randomUUID(),
      lines: [{ lineId: randomUUID(), productId: product, quantityThousandths: '0' }],
    },
  },
});
assert.equal(openingBody.response.status, 200, JSON.stringify(openingBody.body));
assert.equal(
  (Array.isArray(openingBody.body) ? openingBody.body[0] : openingBody.body).code,
  'opening_recorded',
);
assert.equal(result.response.status, 200, JSON.stringify(result.body));

const base = `offline_race_local_${randomUUID().replaceAll('-', '')}`;
const gateNamespace = 94017;
let triggerInstalled = false;
try {
  sql(`create schema ${base};
    create table ${base}.enrollment_gate(actor_user_id uuid primary key, gate_id integer not null);
    create function ${base}.hold_enrollment() returns trigger language plpgsql security definer set search_path='' as $body$
    declare gate integer;
    begin
      select g.gate_id into gate from ${base}.enrollment_gate g where g.actor_user_id=new.actor_user_id;
      if found then perform pg_advisory_xact_lock(${gateNamespace},gate); end if;
      return new;
    end $body$;
    create trigger offline_race_enrollment_gate before insert on public.device_actors for each row execute function ${base}.hold_enrollment();`);
  triggerInstalled = true;

  // A: the enrollment function holds FOR SHARE on membership while the test
  // gate pauses its insert. Revocation must block behind that transaction.
  const enrollmentGateId = 1;
  sql(`insert into ${base}.enrollment_gate values(${q(enrollFirst.id)},${enrollmentGateId})`);
  const enrollmentGate = advisoryGate(gateNamespace, enrollmentGateId);
  let enrollFirstCall;
  let revokeFirstCall;
  try {
    const gatePid = await enrollmentGate.ready();
    enrollFirstCall = enroll(enrollFirst, shop, device);
    const blockedEnrollment = await observeBlocked('register_device_actor', 1, [gatePid]);
    assert.ok(blockedEnrollment.length >= 1, 'enrollment insert is held by explicit gate');
    const enrollmentPid = blockedEnrollment[0].pid;
    revokeFirstCall = asyncSql(
      `update public.shop_memberships set revoked_at=clock_timestamp() where id=(select id from public.shop_memberships where shop_id=${q(shop)} and user_id=${q(enrollFirst.id)} and revoked_at is null) returning extract(epoch from revoked_at)`,
      `ENROLL_FIRST_REVOKED_${enrollFirst.id}`,
    );
    const revokeWait = await observeBlocked('shop_memberships', 1);
    assert.ok(
      revokeWait.some((item) => item.blockers.includes(enrollmentPid)),
      'membership revocation is blocked by the enrollment transaction',
    );
    await enrollmentGate.release();
    const enrolled = await enrollFirstCall;
    assert.equal(enrolled.response.status, 200, JSON.stringify(enrolled.body));
    const revokedAt = await revokeFirstCall.result();
    revokeFirstCall.close();
    const firstSeenEpoch = Number(
      sql(
        `select extract(epoch from first_seen_at) from public.device_actors where shop_id=${q(shop)} and device_id=${q(device)} and actor_user_id=${q(enrollFirst.id)}`,
      ),
    );
    assert.ok(
      firstSeenEpoch <= revokedAt,
      'server enrollment timestamp precedes server revocation timestamp',
    );
    const lateEnroll = await enroll(enrollFirst, shop, randomUUID());
    assert.equal(lateEnroll.response.status, 403, 'same actor cannot enroll after revocation');
  } finally {
    enrollmentGate.close();
    sql(`delete from ${base}.enrollment_gate where actor_user_id=${q(enrollFirst.id)}`);
  }

  // B: committed revocation wins before enrollment starts.
  const deniedDevice = randomUUID();
  await revoke(shop, revokeFirst);
  const deniedEnrollment = await enroll(revokeFirst, shop, deniedDevice);
  assert.equal(deniedEnrollment.response.status, 403, JSON.stringify(deniedEnrollment.body));
  assert.equal(
    sql(
      `select count(*) from public.device_actors where shop_id=${q(shop)} and device_id=${q(deniedDevice)} and actor_user_id=${q(revokeFirst.id)}`,
    ),
    '0',
  );
  assert.equal(
    sql(`select count(*) from public.devices where shop_id=${q(shop)} and id=${q(deniedDevice)}`),
    '0',
  );
  assert.equal(
    sql(
      `select count(*) from public.operations where shop_id=${q(shop)} and actor_user_id=${q(revokeFirst.id)}`,
    ),
    '0',
    'revocation-first denial creates no operation rows',
  );

  // Enroll both actors on one shared device while their memberships are active.
  for (const user of [actorA, actorB]) {
    const enrollment = await enroll(user, shop, device);
    assert.equal(enrollment.response.status, 200, JSON.stringify(enrollment.body));
  }

  const payload = () => ({
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: product,
        pricingMode: 'fixed',
        quantityThousandths: '1000',
        priceId: price,
        expectedLineTotalCents: '1200',
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '1200' }],
  });
  const envelope = (user, opId, seq, data = payload(), deps = []) => ({
    envelopeVersion: 1,
    operationId: opId,
    operationType: 'sale.create',
    payloadVersion: 2,
    shopId: shop,
    actorId: user.id,
    deviceId: device,
    localSequence: seq,
    shopSessionId: session,
    clientCreatedAt: '2026-10-09T10:00:00+02:00',
    timezone: 'Africa/Johannesburg',
    dependencyIds: deps,
    payload: data,
  });
  const submit = (user, input) => rpc(user.token, 'create_sale', { p_envelope: input });
  // Seed an operation ID owned by another active actor for the oracle checks.
  const otherActorId = randomUUID();
  const otherActorEnvelope = envelope(owner, otherActorId, 799);
  const otherActorResult = await submit(owner, otherActorEnvelope);
  assert.equal(otherActorResult.response.status, 200, JSON.stringify(otherActorResult.body));

  await revoke(shop, actorA);
  await revoke(shop, actorB);
  const effects = () =>
    sql(`select concat_ws(',',
    (select count(*) from public.sales where shop_id=${q(shop)}),
    (select count(*) from public.sale_lines where shop_id=${q(shop)}),
    (select count(*) from public.sale_payments where shop_id=${q(shop)}),
    (select count(*) from public.inventory_movements where shop_id=${q(shop)}),
    (select count(*) from public.inventory_conversions where shop_id=${q(shop)}),
    (select count(*) from public.conversion_lines where shop_id=${q(shop)}),
    (select count(*) from public.stock_write_offs where shop_id=${q(shop)}),
    (select count(*) from public.stock_write_off_lines where shop_id=${q(shop)}),
    (select count(*) from public.inventory_openings where shop_id=${q(shop)}),
    (select count(*) from public.inventory_opening_lines where shop_id=${q(shop)}),
    (select count(*) from public.expenses where shop_id=${q(shop)}),
    (select count(*) from public.cash_movements where shop_id=${q(shop)}),
    (select count(*) from public.bank_deposits where shop_id=${q(shop)}),
    (select count(*) from public.cash_counts where shop_id=${q(shop)}),
    (select count(*) from public.purchases where shop_id=${q(shop)}),
    (select count(*) from public.receipts where shop_id=${q(shop)}),
    (select count(*) from public.purchase_lines where shop_id=${q(shop)}),
    (select count(*) from public.purchase_line_costs where shop_id=${q(shop)}),
    (select count(*) from public.receipt_lines where shop_id=${q(shop)}),
    (select count(*) from public.credit_obligations where shop_id=${q(shop)}),
    (select count(*) from public.credit_repayments where shop_id=${q(shop)}),
    (select count(*) from public.credit_repayment_allocations where shop_id=${q(shop)}))`);
  const initialEffects = effects();

  // Revoked actor operation-ID behavior: fresh is preserved, another actor's
  // identity is generically denied, and an owned preserved identity replays.
  const freshOracleEnvelope = envelope(actorA, randomUUID(), 700);
  const freshOracle = await submit(actorA, freshOracleEnvelope);
  assert.equal(freshOracle.response.status, 200);
  assert.equal(freshOracle.body.code, 'actor_membership_revoked');
  assert.equal(freshOracle.body.replayed, false);
  const otherOracle = await submit(actorA, envelope(actorA, otherActorId, 799));
  assert.equal(otherOracle.response.status, 403);
  assert.equal(otherOracle.body.message, 'not_authorized');
  assert.equal(
    sql(
      `select actor_user_id from public.operations where shop_id=${q(shop)} and operation_id=${q(otherActorId)}`,
    ),
    owner.id,
    'revoked actor cannot replace another actor’s operation owner',
  );

  // C: two identical requests queue behind the revoked actor quota lock.
  const sameId = randomUUID();
  const sameEnvelope = envelope(actorA, sameId, 701, payload(), [randomUUID()]);
  const quotaLockExpressionA = `hashtextextended(${q(`revoked_preservation:${shop}:${actorA.id}`)},0)`;
  const quotaGate = hashedAdvisoryGate(quotaLockExpressionA, 'SAME_ID');
  let sameResults;
  try {
    const gatePid = await quotaGate.ready();
    const calls = [submit(actorA, sameEnvelope), submit(actorA, sameEnvelope)];
    const queued = await observeBlocked('create_sale', 2, [gatePid]);
    assert.ok(
      queued.length >= 2,
      'both same-operation submissions wait behind explicit quota gate',
    );
    await quotaGate.release();
    sameResults = await Promise.all(calls);
  } finally {
    quotaGate.close();
  }
  assert.ok(
    sameResults.every((item) => item.response.ok),
    JSON.stringify(sameResults.map((x) => x.body)),
  );
  assert.deepEqual(sameResults.map((item) => item.body.code).sort(), [
    'actor_membership_revoked',
    'actor_membership_revoked',
  ]);
  assert.equal(sameResults.filter((item) => item.body.replayed === false).length, 1);
  assert.equal(sameResults.filter((item) => item.body.replayed === true).length, 1);
  assert.equal(
    sql(
      `select count(*) from public.operations where shop_id=${q(shop)} and operation_id=${q(sameId)}`,
    ),
    '1',
  );
  assert.equal(
    sql(
      `select count(*) from public.operation_payloads where shop_id=${q(shop)} and operation_id=${q(sameId)}`,
    ),
    '1',
  );
  assert.equal(
    sql(
      `select count(*) from public.operation_dependencies where shop_id=${q(shop)} and operation_id=${q(sameId)}`,
    ),
    '1',
  );
  assert.equal(effects(), initialEffects, 'same-ID preserve race creates no business facts');

  const ownOracle = await submit(actorA, sameEnvelope);
  assert.equal(ownOracle.response.status, 200);
  assert.equal(ownOracle.body.code, 'actor_membership_revoked');
  assert.equal(ownOracle.body.replayed, true);

  const neverOutcomes = await Promise.all([
    submit(neverMember, envelope(neverMember, randomUUID(), 800)),
    submit(neverMember, envelope(neverMember, otherActorId, 799)),
    submit(
      neverMember,
      envelope(neverMember, sameId, 701, sameEnvelope.payload, sameEnvelope.dependencyIds),
    ),
  ]);
  assert.ok(
    neverOutcomes.every(
      (item) => item.response.status === 403 && item.body.message === 'not_authorized',
    ),
  );
  assert.deepEqual(neverOutcomes[1].body, neverOutcomes[0].body);
  assert.deepEqual(neverOutcomes[2].body, neverOutcomes[0].body);

  // D: two operation identities from one revoked actor share one sequence.
  const sameSeq = 702;
  const opD1 = randomUUID();
  const opD2 = randomUUID();
  const dGate = hashedAdvisoryGate(quotaLockExpressionA, 'SAME_ACTOR_SEQUENCE');
  let dResults;
  try {
    const pid = await dGate.ready();
    const calls = [
      submit(actorA, envelope(actorA, opD1, sameSeq)),
      submit(actorA, envelope(actorA, opD2, sameSeq)),
    ];
    await observeBlocked('create_sale', 2, [pid]);
    await dGate.release();
    dResults = await Promise.all(calls);
  } finally {
    dGate.close();
  }
  assert.ok(
    dResults.every((item) => item.response.ok && item.body.code === 'actor_membership_revoked'),
    JSON.stringify(dResults.map((x) => x.body)),
  );
  assert.equal(
    sql(
      `select count(*) from public.operations where shop_id=${q(shop)} and operation_id in (${q(opD1)},${q(opD2)}) and state='needs_attention' and result_code='actor_membership_revoked'`,
    ),
    '2',
  );
  assert.equal(
    effects(),
    initialEffects,
    'same-actor same-sequence claims create no business facts',
  );

  // E: different revoked actors concurrently claim the shared device sequence.
  const opE1 = randomUUID();
  const opE2 = randomUUID();
  const eGateA = hashedAdvisoryGate(quotaLockExpressionA, 'ACTOR_A_SEQUENCE');
  const eGateB = hashedAdvisoryGate(
    `hashtextextended(${q(`revoked_preservation:${shop}:${actorB.id}`)},0)`,
    'ACTOR_B_SEQUENCE',
  );
  let eResults;
  try {
    const [pidA, pidB] = await Promise.all([eGateA.ready(), eGateB.ready()]);
    const calls = [
      submit(actorA, envelope(actorA, opE1, 703)),
      submit(actorB, envelope(actorB, opE2, 703)),
    ];
    const aWaiting = await observeBlocked('create_sale', 1, [pidA]);
    const bWaiting = await observeBlocked('create_sale', 2, [pidA, pidB]);
    assert.ok(
      aWaiting.length && bWaiting.length >= 2,
      'both actors are held at independent database gates',
    );
    await Promise.all([eGateA.release(), eGateB.release()]);
    eResults = await Promise.all(calls);
  } finally {
    eGateA.close();
    eGateB.close();
  }
  assert.ok(
    eResults.every((item) => item.response.ok && item.body.code === 'actor_membership_revoked'),
    JSON.stringify(eResults.map((x) => x.body)),
  );
  assert.equal(
    sql(
      `select count(*) from public.operations where shop_id=${q(shop)} and operation_id in (${q(opE1)},${q(opE2)}) and result_code='actor_membership_revoked'`,
    ),
    '2',
  );
  assert.equal(
    sql(
      `select count(distinct actor_user_id) from public.operations where shop_id=${q(shop)} and operation_id in (${q(opE1)},${q(opE2)})`,
    ),
    '2',
  );
  assert.equal(
    effects(),
    initialEffects,
    'different-actor same-sequence claims create no business facts',
  );

  // F: an operation owned by a revoked actor cannot be raced by a different
  // active actor: auth.uid() must equal envelope.actorId, and operation claims
  // are actor-bound. Exercise the closest legal path: re-add the same actor and
  // retry the preserved ID while now active. It must replay its terminal row.
  const gapEnvelope = envelope(actorA, randomUUID(), 704);
  const gapClaim = await submit(actorA, gapEnvelope);
  assert.equal(gapClaim.response.status, 200);
  assert.equal(gapClaim.body.code, 'actor_membership_revoked');
  const membershipAId = sql(
    `select membership_id from public.device_actors where shop_id=${q(shop)} and device_id=${q(device)} and actor_user_id=${q(actorA.id)}`,
  );
  const selectedForGap = sql(
    `select id from public.shop_memberships where shop_id=${q(shop)} and user_id=${q(actorA.id)} and revoked_at is not null order by revoked_at desc,created_at desc limit 1`,
  );
  assert.equal(
    selectedForGap,
    membershipAId,
    'gap claim is eligible under the revoked membership bound to the enrollment',
  );
  const membershipB = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shop,
    user_id: actorA.id,
    role: 'worker',
  });
  assert.equal(membershipB.response.status, 201, JSON.stringify(membershipB.body));
  const membershipBId = membershipB.body[0].id;
  const original = envelope(actorA, sameId, 701, sameEnvelope.payload, [
    sameEnvelope.dependencyIds[0],
  ]);
  const fResults = await Promise.all([submit(actorA, original), submit(actorA, original)]);
  assert.ok(
    fResults.every(
      (item) =>
        item.response.ok &&
        item.body.code === 'actor_membership_revoked' &&
        item.body.replayed === true,
    ),
  );
  assert.equal(
    sql(
      `select count(*) from public.operations where shop_id=${q(shop)} and operation_id=${q(sameId)} and actor_user_id=${q(actorA.id)}`,
    ),
    '1',
  );
  const secondRevocationAt = await revoke(shop, actorA);
  assert.ok(secondRevocationAt);
  assert.equal(
    sql(
      `select count(*) from public.device_actors where shop_id=${q(shop)} and device_id=${q(device)} and actor_user_id=${q(actorA.id)}`,
    ),
    '2',
    'device actor enrollment history remains append-only across membership re-add',
  );
  assert.equal(
    sql(
      `select count(*) from public.device_actors where shop_id=${q(shop)} and device_id=${q(device)} and actor_user_id=${q(actorA.id)} and membership_id in (${q(membershipAId)},${q(membershipBId)})`,
    ),
    '2',
    'both old and re-added memberships retain separate enrollment evidence',
  );
  assert.equal(
    sql(
      `select id from public.shop_memberships where shop_id=${q(shop)} and user_id=${q(actorA.id)} and revoked_at is not null order by revoked_at desc,created_at desc limit 1`,
    ),
    membershipBId,
    'after re-revocation the latest preservation membership is B',
  );
  assert.equal(
    sql(
      `select count(*) from public.operations where shop_id=${q(shop)} and operation_id=${q(gapEnvelope.operationId)} and result_code='actor_membership_revoked'`,
    ),
    '1',
    'gap-era claim remains preserved with no authority',
  );
  assert.equal(
    effects(),
    initialEffects,
    're-added actor cannot execute or duplicate a terminal preserved identity',
  );

  const deadlocksAfter = Number(
    sql('select deadlocks from pg_stat_database where datname=current_database()'),
  );
  assert.equal(
    deadlocksAfter - deadlocksBefore,
    0,
    'Sprint 10.1 concurrency scenarios produce zero PostgreSQL deadlocks',
  );
  console.log(
    `Offline ingestion concurrency passed: enrollment/revocation orderings, same-ID replay, same-actor and cross-actor shared-sequence preservation, and re-added actor retry; deadlocks before=${deadlocksBefore} after=${deadlocksAfter} delta=${deadlocksAfter - deadlocksBefore}.`,
  );
} finally {
  if (triggerInstalled) {
    sql(
      `drop trigger if exists offline_race_enrollment_gate on public.device_actors; drop schema if exists ${base} cascade`,
    );
  }
}
