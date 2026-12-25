import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
assert.equal(dbUrl.port, env.E2E_TARGET_KIND === 'internal' ? env.E2E_DB_PORT : '54442');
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
const scalar = (sql) =>
  execFileSync('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
  }).trim();

async function waitFor(predicate, label, timeoutMs = 12000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function gateAdvisoryLock(lockId) {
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
    `select pg_advisory_lock(82910001,${lockId}); select pg_backend_pid(); select 'CUSTOMER_GATE_${lockId}_READY';\n`,
  );
  return {
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    send: (sql) => child.stdin.write(`${sql}\n`),
    async ready() {
      await waitFor(() => stdout.includes(`CUSTOMER_GATE_${lockId}_READY`), `gate ${lockId}`);
      const line = stdout.split(/\r?\n/).find((part) => /^\d+$/.test(part));
      assert.ok(line, `could not identify gate backend PID: ${stdout} ${stderr}`);
      return Number(line);
    },
    async release() {
      child.stdin.write(
        `select pg_advisory_unlock(82910001,${lockId}); select 'CUSTOMER_GATE_${lockId}_RELEASED';\n`,
      );
      await waitFor(
        () => stdout.includes(`CUSTOMER_GATE_${lockId}_RELEASED`),
        `gate ${lockId} release`,
      );
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}

function gateBlindReservation(shopId, customerId) {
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
    `select pg_advisory_lock((select hashtextextended(shop_id::text||':'||encode(blind_index,'hex'),1) from private.customer_identity_reservations where shop_id='${shopId}' and customer_id='${customerId}' order by first_reserved_at limit 1)); select pg_backend_pid(); select 'CUSTOMER_BLIND_GATE_READY';\n`,
  );
  return {
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    async ready() {
      await waitFor(
        () => stdout.includes('CUSTOMER_BLIND_GATE_READY'),
        'historical reservation lock acquisition',
      );
      const line = stdout.split(/\r?\n/).find((part) => /^\d+$/.test(part));
      assert.ok(line, `could not identify blind-lock backend PID: ${stdout} ${stderr}`);
      return Number(line);
    },
    async release() {
      child.stdin.write(
        "select pg_advisory_unlock((select hashtextextended(shop_id::text||':'||encode(blind_index,'hex'),1) from private.customer_identity_reservations where shop_id='" +
          shopId +
          "' and customer_id='" +
          customerId +
          "' order by first_reserved_at limit 1)); select 'CUSTOMER_BLIND_GATE_RELEASED';\n",
      );
      await waitFor(
        () => stdout.includes('CUSTOMER_BLIND_GATE_RELEASED'),
        'historical reservation gate release',
      );
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}

function lockWaiters(functionName) {
  const escaped = functionName.replaceAll("'", "''");
  const rows = scalar(
    `select coalesce(json_agg(json_build_object('pid',a.pid,'query',a.query,'wait',a.wait_event,'blockers',pg_blocking_pids(a.pid))),'[]'::json)::text from pg_stat_activity a where a.wait_event_type='Lock' and a.query ilike '%${escaped}%' and a.pid<>pg_backend_pid()`,
  );
  return JSON.parse(rows);
}

async function forceOverlap(
  functionName,
  expectedCount,
  gatePid,
  { minimum = expectedCount } = {},
) {
  let waiters = [];
  await waitFor(() => {
    waiters = lockWaiters(functionName);
    return waiters.length >= minimum;
  }, `${minimum} overlapping ${functionName} backends`);
  assert.ok(
    waiters.some((entry) => entry.blockers.includes(gatePid)),
    'one transaction is blocked by the explicit database gate',
  );
  assert.ok(
    waiters.every((entry) => entry.blockers.length > 0),
    'each waiting RPC has a PostgreSQL blocker',
  );
  return waiters;
}

async function newUser(label) {
  const email = `customer-race-${label}-${randomUUID()}@example.test`;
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

async function shop(label, members = [[owner, 'owner']]) {
  const shopId = randomUUID();
  const made = await admin('/rest/v1/shops', 'POST', {
    id: shopId,
    name: `Customer race ${label}`,
  });
  assert.equal(made.response.status, 201, JSON.stringify(made.body));
  for (const [user, role] of members) {
    const membership = await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: shopId,
      user_id: user.id,
      role,
    });
    assert.equal(membership.response.status, 201, JSON.stringify(membership.body));
  }
  return shopId;
}

function makeSaId(sequence) {
  const seq = String(sequence % 10000).padStart(4, '0');
  const firstTwelve = `900101${seq}08`;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    let digit = Number(firstTwelve[i]);
    if ((i + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${firstTwelve}${(10 - (sum % 10)) % 10}`;
}

function registration(
  shopId,
  customerId,
  id,
  { name = 'Race', phone = '0821234567', actor = owner } = {},
) {
  return rpc(actor.token, 'register_customer', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_name: name,
    p_surname: 'Fixture',
    p_phone: phone,
    p_id_number: id,
    p_identity_inspected: true,
  });
}

function revision(shopId, customerId, id, { name = 'Revision', phone = '0821234567' } = {}) {
  return rpc(owner.token, 'revise_customer', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_name: name,
    p_surname: 'Fixture',
    p_phone: phone,
    p_id_number: id,
    p_identity_inspected: true,
  });
}

function installRaceGates() {
  const ddl = `
    create schema if not exists customer_race_local;
    revoke all on schema customer_race_local from public,anon,authenticated;
    create or replace function customer_race_local.hold_profile() returns trigger language plpgsql set search_path=''
    as $gate$ begin perform pg_advisory_xact_lock(82910001,1); return new; end $gate$;
    create or replace function customer_race_local.hold_identity() returns trigger language plpgsql set search_path=''
    as $gate$ begin perform pg_advisory_xact_lock(82910001,2); return new; end $gate$;
    drop trigger if exists customer_race_profile_gate on public.customer_profile_versions;
    create trigger customer_race_profile_gate before insert on public.customer_profile_versions for each row execute function customer_race_local.hold_profile();
    drop trigger if exists customer_race_identity_gate on private.customer_identity_versions;
    create trigger customer_race_identity_gate before insert on private.customer_identity_versions for each row execute function customer_race_local.hold_identity();
  `;
  execFileSync('psql', [dbUrl.href, '-X', '-v', 'ON_ERROR_STOP=1', '-c', ddl], {
    stdio: 'inherit',
  });
}

function removeRaceGates() {
  const ddl = `drop trigger if exists customer_race_profile_gate on public.customer_profile_versions;
    drop trigger if exists customer_race_identity_gate on private.customer_identity_versions;
    drop schema if exists customer_race_local cascade;`;
  execFileSync('psql', [dbUrl.href, '-X', '-v', 'ON_ERROR_STOP=1', '-c', ddl], {
    stdio: 'inherit',
  });
}

const deadlocksBefore = Number(
  scalar('select deadlocks from pg_stat_database where datname=current_database()'),
);
const mutationProbe = process.argv.includes('--mutation-probe');
let originalRegisterDefinition = null;
if (mutationProbe) {
  originalRegisterDefinition = scalar(
    `select pg_get_functiondef('public.register_customer(uuid,uuid,text,text,text,text,boolean)'::regprocedure)`,
  );
  const guard =
    "perform pg_advisory_xact_lock(hashtextextended(p_shop_id::text||':'||p_customer_id::text,0));";
  assert.ok(
    originalRegisterDefinition.includes(guard),
    'customer serialization guard exists before mutation',
  );
  const mutatedDefinition = originalRegisterDefinition.replace(
    guard,
    '-- local mutation probe removed customer serialization guard',
  );
  execFileSync('psql', [dbUrl.href, '-X', '-v', 'ON_ERROR_STOP=1', '-c', mutatedDefinition], {
    stdio: 'inherit',
  });
}
installRaceGates();
let scenarioCount = 0;
let mutationDetected = false;
try {
  // Same normalized ID, same shop, different customer UUIDs. The explicit
  // profile gate holds the first transaction after it owns the production
  // customer and blind-index advisory locks; pg_stat_activity must observe the
  // contender waiting on the production lock before the gate is released.
  {
    const shopId = await shop('duplicate-id');
    const id = makeSaId(11);
    const gate = gateAdvisoryLock(1);
    const gatePid = await gate.ready();
    const a = registration(shopId, randomUUID(), id);
    const b = registration(shopId, randomUUID(), id);
    try {
      const waits = await forceOverlap('register_customer', 2, gatePid);
      assert.ok(
        waits.some((entry) => entry.blockers.some((pid) => pid !== gatePid)),
        'same-ID contender waits on the production blind-index advisory lock held by its winning transaction',
      );
      await gate.release();
      const results = await Promise.all([a, b]);
      assert.deepEqual(results.map((r) => r.response.status).sort(), [200, 200]);
      const codes = results.map((r) => r.body.code).sort();
      assert.deepEqual(codes, ['customer_already_registered', 'registered']);
      assert.equal(
        Number(scalar(`select count(*) from public.customers where shop_id='${shopId}'`)),
        1,
      );
      assert.equal(
        Number(
          scalar(`select count(*) from public.customer_profile_versions where shop_id='${shopId}'`),
        ),
        1,
      );
      assert.equal(
        Number(
          scalar(
            `select count(*) from private.customer_identity_versions where shop_id='${shopId}'`,
          ),
        ),
        1,
      );
      assert.equal(
        Number(
          scalar(
            `select count(*) from private.customer_identity_reservations where shop_id='${shopId}'`,
          ),
        ),
        1,
      );
      assert.ok(
        !JSON.stringify(results).includes(id),
        'duplicate response does not reveal the submitted ID',
      );
      scenarioCount += 1;
    } finally {
      await gate.release().catch(() => {});
      gate.close();
    }
  }

  // Identical retry on a single customer: the second backend waits on the
  // customer advisory lock, then sees the committed canonical version.
  {
    const shopId = await shop('same-customer-replay');
    const customerId = randomUUID();
    const id = makeSaId(12);
    const args = [shopId, customerId, id];
    const gate = gateAdvisoryLock(1);
    const gatePid = await gate.ready();
    const a = registration(...args);
    const b = registration(...args);
    try {
      await forceOverlap('register_customer', 2, gatePid);
      const waiting = lockWaiters('register_customer');
      const productionSerializationObserved = waiting.some((entry) =>
        entry.blockers.some((pid) => pid !== gatePid),
      );
      if (mutationProbe && !productionSerializationObserved) {
        throw new Error(
          'MUTATION_PROBE_DETECTED: expected production customer serialization lock proof was absent',
        );
      }
      assert.ok(
        productionSerializationObserved,
        'same-customer contender waits behind the customer advisory lock',
      );
      await gate.release();
      const results = await Promise.all([a, b]);
      if (mutationProbe && results.some((r) => r.response.status !== 200)) {
        throw new Error(
          'MUTATION_PROBE_DETECTED: missing customer serialization produced a non-idempotent concurrent replay',
        );
      }
      assert.deepEqual(
        results.map((r) => r.response.status),
        [200, 200],
      );
      assert.deepEqual(
        results.map((r) => r.body.code),
        ['registered', 'registered'],
      );
      assert.deepEqual(results.map((r) => r.body.replayed).sort(), [false, true]);
      for (const table of [
        'public.customers',
        'public.customer_profile_versions',
        'private.customer_identity_versions',
        'private.customer_identity_reservations',
      ])
        assert.equal(
          Number(scalar(`select count(*) from ${table} where shop_id='${shopId}'`)),
          1,
          `${table} has one canonical fact`,
        );
      scenarioCount += 1;
    } finally {
      await gate.release().catch(() => {});
      gate.close();
    }
  }

  // Same customer ID with different canonical payloads. Inspect the decrypted
  // identity paired with the surviving profile to rule out hybrid writes.
  {
    const shopId = await shop('same-customer-conflict');
    const customerId = randomUUID();
    const idA = makeSaId(13);
    const idB = makeSaId(14);
    const gate = gateAdvisoryLock(1);
    const gatePid = await gate.ready();
    const a = registration(shopId, customerId, idA, { name: 'Contender A', phone: '0821234567' });
    const b = registration(shopId, customerId, idB, { name: 'Contender B', phone: '0827654321' });
    try {
      await forceOverlap('register_customer', 2, gatePid);
      await gate.release();
      const results = await Promise.all([a, b]);
      assert.deepEqual(
        results.map((r) => r.response.status),
        [200, 200],
      );
      assert.deepEqual(results.map((r) => r.body.code).sort(), [
        'customer_id_conflict',
        'registered',
      ]);
      const profile = scalar(
        `select name from public.customer_profile_versions where shop_id='${shopId}' and customer_id='${customerId}'`,
      );
      const identity = scalar(
        `select private.identity_decrypt(i.shop_id,i.customer_id,i.id_ciphertext,i.encryption_key_version) from private.customer_identity_versions i where i.shop_id='${shopId}' and i.customer_id='${customerId}' order by version_no desc limit 1`,
      );
      assert.ok(
        (profile === 'Contender A' && identity === idA) ||
          (profile === 'Contender B' && identity === idB),
        'surviving profile and identity belong to the same contender',
      );
      assert.equal(
        Number(
          scalar(`select count(*) from public.customer_profile_versions where shop_id='${shopId}'`),
        ),
        1,
      );
      assert.equal(
        Number(
          scalar(
            `select count(*) from private.customer_identity_versions where shop_id='${shopId}'`,
          ),
        ),
        1,
      );
      scenarioCount += 1;
    } finally {
      await gate.release().catch(() => {});
      gate.close();
    }
  }

  // Same ID in separate shops reaches the same forced barrier simultaneously;
  // shop-scoped blind indexes allow both registrations.
  {
    const shopA = await shop('cross-shop-a');
    const shopB = await shop('cross-shop-b');
    const id = makeSaId(15);
    const gate = gateAdvisoryLock(1);
    const gatePid = await gate.ready();
    const a = registration(shopA, randomUUID(), id);
    const b = registration(shopB, randomUUID(), id);
    try {
      await forceOverlap('register_customer', 2, gatePid);
      await gate.release();
      const results = await Promise.all([a, b]);
      assert.deepEqual(
        results.map((r) => [r.response.status, r.body.code]),
        [
          [200, 'registered'],
          [200, 'registered'],
        ],
      );
      assert.equal(
        Number(
          scalar(
            `select count(distinct encode(blind_index,'hex')) from private.customer_identity_reservations where shop_id in ('${shopA}','${shopB}')`,
          ),
        ),
        2,
        'blind indexes are shop-scoped',
      );
      scenarioCount += 1;
    } finally {
      await gate.release().catch(() => {});
      gate.close();
    }
  }

  // Revision-versus-revision serializes on the customer lock. Different IDs
  // append both revisions. Identical new ID retries append profile history but
  // only one new identity version, matching the current revise RPC semantics.
  {
    const shopId = await shop('revision-race');
    const customerId = randomUUID();
    const initial = makeSaId(21);
    assert.equal((await registration(shopId, customerId, initial)).body.code, 'registered');
    const idA = makeSaId(22);
    const idB = makeSaId(23);
    const gate = gateAdvisoryLock(1);
    const gatePid = await gate.ready();
    const a = revision(shopId, customerId, idA, { name: 'Revision A' });
    const b = revision(shopId, customerId, idB, { name: 'Revision B' });
    try {
      await forceOverlap('revise_customer', 2, gatePid);
      await gate.release();
      const results = await Promise.all([a, b]);
      assert.deepEqual(
        results.map((r) => [r.response.status, r.body.code]),
        [
          [200, 'revised'],
          [200, 'revised'],
        ],
      );
      assert.equal(
        Number(
          scalar(
            `select count(*) from public.customer_profile_versions where shop_id='${shopId}' and customer_id='${customerId}'`,
          ),
        ),
        3,
      );
      assert.equal(
        Number(
          scalar(
            `select count(*) from private.customer_identity_versions where shop_id='${shopId}' and customer_id='${customerId}'`,
          ),
        ),
        3,
      );
      assert.equal(
        scalar(
          `select min(version_no)||'|'||max(version_no)||'|'||count(*) from public.customer_profile_versions where shop_id='${shopId}' and customer_id='${customerId}'`,
        ),
        '1|3|3',
        'profile versions are contiguous and monotonic',
      );
      assert.equal(
        scalar(
          `select min(version_no)||'|'||max(version_no)||'|'||count(*) from private.customer_identity_versions where shop_id='${shopId}' and customer_id='${customerId}'`,
        ),
        '1|3|3',
      );
      scenarioCount += 1;
    } finally {
      await gate.release().catch(() => {});
      gate.close();
    }

    const sharedNextId = makeSaId(24);
    const sameGate = gateAdvisoryLock(1);
    const sameGatePid = await sameGate.ready();
    const c = revision(shopId, customerId, sharedNextId, { name: 'Same identity replay' });
    const d = revision(shopId, customerId, sharedNextId, { name: 'Same identity replay' });
    try {
      await forceOverlap('revise_customer', 2, sameGatePid);
      await sameGate.release();
      const results = await Promise.all([c, d]);
      assert.ok(results.every((r) => r.response.status === 200 && r.body.code === 'revised'));
      assert.deepEqual(
        results.map((r) => r.body.replayed).sort(),
        [false, true],
        'concurrent identical revisions append one version set and return one replay',
      );
      assert.equal(
        Number(
          scalar(
            `select count(*) from public.customer_profile_versions where shop_id='${shopId}' and customer_id='${customerId}'`,
          ),
        ),
        4,
      );
      assert.equal(
        Number(
          scalar(
            `select count(*) from private.customer_identity_versions where shop_id='${shopId}' and customer_id='${customerId}'`,
          ),
        ),
        4,
      );
      scenarioCount += 1;
    } finally {
      await sameGate.release().catch(() => {});
      sameGate.close();
    }
  }

  // A reveal racing a blocked identity append may observe the prior committed
  // identity. After commit it must observe the complete new envelope.
  {
    const shopId = await shop('revision-reveal-race');
    const customerId = randomUUID();
    const oldId = makeSaId(31);
    const newId = makeSaId(32);
    assert.equal((await registration(shopId, customerId, oldId)).body.code, 'registered');
    const gate = gateAdvisoryLock(2);
    const gatePid = await gate.ready();
    const revisePromise = revision(shopId, customerId, newId);
    try {
      await forceOverlap('revise_customer', 1, gatePid);
      const oldReveal = await rpc(owner.token, 'reveal_customer_id_number', {
        p_shop_id: shopId,
        p_customer_id: customerId,
        p_context: 'owner_review',
      });
      assert.equal(oldReveal.response.status, 200, JSON.stringify(oldReveal.body));
      assert.equal(
        oldReveal.body.idNumber,
        oldId,
        'reveal sees the prior committed identity during the blocked revision',
      );
      await gate.release();
      const reviseResult = await revisePromise;
      assert.equal(reviseResult.response.status, 200, JSON.stringify(reviseResult.body));
      assert.equal(reviseResult.body.code, 'revised');
      const newReveal = await rpc(owner.token, 'reveal_customer_id_number', {
        p_shop_id: shopId,
        p_customer_id: customerId,
        p_context: 'owner_review',
      });
      assert.equal(newReveal.response.status, 200, JSON.stringify(newReveal.body));
      assert.equal(
        newReveal.body.idNumber,
        newId,
        'reveal sees the complete new committed envelope after revision',
      );
      scenarioCount += 1;
    } finally {
      await gate.release().catch(() => {});
      gate.close();
    }
  }

  // An old ID remains permanently reserved after revision. Concurrent attempts
  // by two other customers both map to the same duplicate result.
  {
    const shopId = await shop('historical-reservation');
    const customerA = randomUUID();
    const oldId = makeSaId(41);
    const newId = makeSaId(42);
    assert.equal((await registration(shopId, customerA, oldId)).body.code, 'registered');
    assert.equal((await revision(shopId, customerA, newId)).body.code, 'revised');
    const gate = gateBlindReservation(shopId, customerA);
    const gatePid = await gate.ready();
    const a = registration(shopId, randomUUID(), oldId);
    const b = registration(shopId, randomUUID(), oldId);
    try {
      await forceOverlap('register_customer', 2, gatePid);
      await gate.release();
      const results = await Promise.all([a, b]);
      assert.deepEqual(
        results.map((r) => [r.response.status, r.body.code]),
        [
          [200, 'customer_already_registered'],
          [200, 'customer_already_registered'],
        ],
      );
      assert.equal(
        Number(
          scalar(
            `select count(*) from private.customer_identity_reservations where shop_id='${shopId}'`,
          ),
        ),
        2,
        'A retains both historical reservations',
      );
      assert.equal(
        Number(scalar(`select count(*) from public.customers where shop_id='${shopId}'`)),
        1,
        'neither contender creates a customer',
      );
      const reverted = await revision(shopId, customerA, oldId, { name: 'Reverted to prior ID' });
      assert.equal(reverted.response.status, 200, JSON.stringify(reverted.body));
      assert.equal(
        reverted.body.code,
        'revised',
        'same customer may revert to its own historical ID',
      );
      assert.equal(
        Number(
          scalar(
            `select count(*) from private.customer_identity_reservations where shop_id='${shopId}'`,
          ),
        ),
        2,
        'reversion reuses rather than releases or duplicates its historical reservation',
      );
      scenarioCount += 1;
    } finally {
      await gate.release().catch(() => {});
      gate.close();
    }
  }
} catch (error) {
  if (mutationProbe && scenarioCount === 1 && /MUTATION_PROBE_DETECTED:/.test(String(error))) {
    mutationDetected = true;
  } else {
    throw error;
  }
} finally {
  removeRaceGates();
  if (originalRegisterDefinition) {
    execFileSync(
      'psql',
      [dbUrl.href, '-X', '-v', 'ON_ERROR_STOP=1', '-c', originalRegisterDefinition],
      {
        stdio: 'inherit',
      },
    );
  }
}

const deadlocksAfter = Number(
  scalar('select deadlocks from pg_stat_database where datname=current_database()'),
);
assert.equal(
  deadlocksAfter - deadlocksBefore,
  0,
  'no PostgreSQL deadlocks occurred during customer races',
);
if (mutationProbe) {
  assert.ok(
    mutationDetected,
    'same-customer replay race rejects the mutated missing-lock implementation',
  );
  console.log(
    'Mutation sensitivity passed: removing the production customer advisory lock made the permanent same-customer concurrency scenario fail; function definition restored.',
  );
} else {
  assert.equal(scenarioCount, 8);
  console.log(
    `Customer concurrency passed: ${scenarioCount} forced race scenarios; backend waits and blockers observed in pg_stat_activity/pg_blocking_pids; zero deadlocks.`,
  );
}
