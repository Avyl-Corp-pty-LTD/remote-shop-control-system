import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
assert.equal(dbUrl.port, '54442');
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
const deadlocksBefore = Number(
  scalar('select deadlocks from pg_stat_database where datname=current_database();'),
);
const dbToday = scalar('select current_date::text;');
const dateAt = (offset) => {
  const date = new Date(`${dbToday}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};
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

function gateCustomerLock(shopId, customerId) {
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
    `begin; select private.customer_credit_lock(${uuidSql(shopId)},${uuidSql(customerId)}); select pg_backend_pid(); select 'CREDIT_CUSTOMER_GATE_READY';\n`,
  );
  return {
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    async ready() {
      await waitFor(() => stdout.includes('CREDIT_CUSTOMER_GATE_READY'), 'customer advisory gate');
      const line = stdout.split(/\r?\n/).find((part) => /^\d+$/.test(part));
      assert.ok(line, `could not identify gate backend PID: ${stdout} ${stderr}`);
      return Number(line);
    },
    async release() {
      child.stdin.write("commit; select 'CREDIT_CUSTOMER_GATE_RELEASED';\n");
      await waitFor(
        () => stdout.includes('CREDIT_CUSTOMER_GATE_RELEASED'),
        'customer advisory gate release',
      );
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}

function gateSharedAdvisoryLock(keyA, keyB) {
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
    `select pg_advisory_lock(${keyA},${keyB}); select pg_backend_pid(); select 'OWNER_POLICY_GATE_READY';\n`,
  );
  return {
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    async ready() {
      await waitFor(() => stdout.includes('OWNER_POLICY_GATE_READY'), 'owner policy gate');
      const line = stdout.split(/\r?\n/).find((part) => /^\d+$/.test(part));
      assert.ok(line, `could not identify owner policy gate PID: ${stdout} ${stderr}`);
      return Number(line);
    },
    async release(keyAValue, keyBValue) {
      child.stdin.write(
        `select pg_advisory_unlock(${keyAValue},${keyBValue}); select 'OWNER_POLICY_GATE_RELEASED';\n`,
      );
      await waitFor(
        () => stdout.includes('OWNER_POLICY_GATE_RELEASED'),
        'owner policy gate release',
      );
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}

async function newUser(label) {
  const email = `credit-race-${label}-${randomUUID()}@example.test`;
  const password = `Credit-${randomUUID()}-Aa9!`;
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
async function shopFixture(label) {
  const shopId = randomUUID();
  const made = await admin('/rest/v1/shops', 'POST', {
    id: shopId,
    name: `Credit race ${label} ${randomUUID()}`,
  });
  assert.equal(made.response.status, 201, JSON.stringify(made.body));
  const members = await admin('/rest/v1/shop_memberships', 'POST', [
    { shop_id: shopId, user_id: owner.id, role: 'owner' },
    { shop_id: shopId, user_id: worker.id, role: 'worker' },
  ]);
  assert.equal(members.response.status, 201, JSON.stringify(members.body));
  return shopId;
}

function syntheticSaId() {
  // All values are generated test-only 13-digit IDs; no personal records are used.
  const digits = `800101${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}0${Math.floor(Math.random() * 10)}`;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    let digit = Number(digits[i]);
    if ((i + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

async function customer(shopId, label, idNumber = syntheticSaId()) {
  const customerId = randomUUID();
  const result = await rpc(owner.token, 'register_customer', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_name: `Race ${label}`,
    p_surname: 'Synthetic',
    p_phone: '0821234567',
    p_id_number: idNumber,
    p_identity_inspected: true,
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.code, 'registered', JSON.stringify(result.body));
  return customerId;
}
async function legacyCustomer(shopId) {
  const customerId = randomUUID();
  scalar(
    `select set_config('avyl.customer_write','trusted:${shopId}:${customerId}',false); insert into public.customers(shop_id,id,created_by) values(${uuidSql(shopId)},${uuidSql(customerId)},${uuidSql(owner.id)});`,
  );
  return customerId;
}
async function call(token, name, args) {
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 200, `${name}: ${JSON.stringify(result.body)}`);
  return result.body;
}
const countRows = (table, shopId, customerId) =>
  Number(
    scalar(
      `select count(*) from public.${table} where shop_id=${uuidSql(shopId)} and customer_id=${uuidSql(customerId)};`,
    ),
  );
const position = async (token, shopId, customerId) => {
  const result = await request(
    `/rest/v1/customer_credit_position_view?shop_id=eq.${shopId}&customer_id=eq.${customerId}`,
    { token },
  );
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body[0];
};

const shop = await shopFixture('main');
const serialCustomer = await customer(shop, 'serialized');

// Two Owners acting on the same observed decision version must not silently
// replace one another. The per-customer lock serializes the writes and the
// expected version allows exactly one distinct intent to commit.
const accessIntents = [
  {
    p_shop_id: shop,
    p_customer_id: serialCustomer,
    p_request_id: randomUUID(),
    p_credit_enabled: true,
    p_limit_cents: '60000',
    p_expected_version: 1,
  },
  {
    p_shop_id: shop,
    p_customer_id: serialCustomer,
    p_request_id: randomUUID(),
    p_credit_enabled: true,
    p_limit_cents: '70000',
    p_expected_version: 1,
  },
];
const accessRace = await Promise.all(
  accessIntents.map((intent) => call(owner.token, 'set_customer_credit_access', intent)),
);
assert.deepEqual(accessRace.map((result) => result.code).sort(), [
  'credit_access_conflict',
  'credit_access_recorded',
]);
assert.equal(
  Number(
    scalar(
      `select count(*) from private.customer_credit_access_decisions where shop_id=${uuidSql(shop)} and customer_id=${uuidSql(serialCustomer)};`,
    ),
  ),
  2,
  'concurrent credit decisions append one winner after the initial no-credit decision',
);
const winningIntent =
  accessIntents[accessRace.findIndex((result) => result.code === 'credit_access_recorded')];
assert.ok(winningIntent);
const accessReplay = await call(owner.token, 'set_customer_credit_access', winningIntent);
assert.equal(
  accessReplay.replayed,
  true,
  'the exact winning request replays without another decision',
);
assert.equal(
  Number(
    scalar(
      `select count(*) from private.customer_credit_access_decisions where shop_id=${uuidSql(shop)} and customer_id=${uuidSql(serialCustomer)};`,
    ),
  ),
  2,
  'request retry does not append a duplicate decision',
);

// A pre-existing customer with no explicit eligibility record keeps the
// legacy limit RPC path; concurrent requests still allocate distinct versions.
const legacyLimitCustomer = await legacyCustomer(shop);
const limitRace = await Promise.all([
  call(owner.token, 'set_customer_credit_limit', {
    p_shop_id: shop,
    p_customer_id: legacyLimitCustomer,
    p_request_id: randomUUID(),
    p_limit_cents: '30000',
  }),
  call(owner.token, 'set_customer_credit_limit', {
    p_shop_id: shop,
    p_customer_id: legacyLimitCustomer,
    p_request_id: randomUUID(),
    p_limit_cents: '40000',
  }),
]);
assert.ok(limitRace.every((r) => r.code === 'customer_credit_limit_set'));
assert.equal(
  countRows('customer_credit_limits', shop, legacyLimitCustomer),
  2,
  'concurrent limit changes each append one fact',
);
assert.equal(
  scalar(
    `select string_agg(version_no::text,',' order by version_no) from public.customer_credit_limits where shop_id=${uuidSql(shop)} and customer_id=${uuidSql(legacyLimitCustomer)};`,
  ),
  '1,2',
  'limit versions are contiguous and monotonic',
);

// Same legacy request replay and same-ID conflicting content race.
const replayId = randomUUID();
const replayArgs = {
  p_shop_id: shop,
  p_legacy_balance_id: replayId,
  p_customer_id: serialCustomer,
  p_amount_cents: '101',
  p_known_issued_on: dateAt(-1),
  p_cutover_due_on: null,
};
const replayRace = await Promise.all([
  call(owner.token, 'record_legacy_credit_balance', replayArgs),
  call(owner.token, 'record_legacy_credit_balance', replayArgs),
]);
assert.ok(replayRace.every((r) => r.code === 'legacy_credit_recorded'));
assert.equal(
  replayRace.filter((r) => r.replayed).length,
  1,
  'same legacy request has one replay and one first result',
);
assert.equal(
  countRows('credit_obligations', shop, serialCustomer),
  1,
  'same legacy replay stores one obligation',
);

const conflictId = randomUUID();
const conflictRace = await Promise.all([
  call(owner.token, 'record_legacy_credit_balance', {
    ...replayArgs,
    p_legacy_balance_id: conflictId,
    p_amount_cents: '111',
  }),
  call(owner.token, 'record_legacy_credit_balance', {
    ...replayArgs,
    p_legacy_balance_id: conflictId,
    p_amount_cents: '222',
  }),
]);
assert.deepEqual(conflictRace.map((r) => r.code).sort(), [
  'legacy_credit_conflict',
  'legacy_credit_recorded',
]);
assert.equal(
  countRows('credit_obligations', shop, serialCustomer),
  2,
  'conflicting legacy race commits exactly one obligation',
);

const crossCustomerA = await customer(shop, 'legacy-id-owner-a');
const crossCustomerB = await customer(shop, 'legacy-id-owner-b');
const shopWideLegacyId = randomUUID();
const crossCustomerRace = await Promise.all([
  call(owner.token, 'record_legacy_credit_balance', {
    ...replayArgs,
    p_legacy_balance_id: shopWideLegacyId,
    p_customer_id: crossCustomerA,
    p_amount_cents: '301',
  }),
  call(owner.token, 'record_legacy_credit_balance', {
    ...replayArgs,
    p_legacy_balance_id: shopWideLegacyId,
    p_customer_id: crossCustomerB,
    p_amount_cents: '302',
  }),
]);
assert.deepEqual(crossCustomerRace.map((r) => r.code).sort(), [
  'legacy_credit_conflict',
  'legacy_credit_recorded',
]);
assert.equal(
  Number(
    scalar(
      `select count(*) from public.credit_obligations where shop_id=${uuidSql(shop)} and legacy_balance_id=${uuidSql(shopWideLegacyId)};`,
    ),
  ),
  1,
  'shop-wide legacy UUID race commits exactly one obligation',
);

// Two distinct obligations race for ledger sequence and aggregate position.
const legacyRace = await Promise.all([
  call(owner.token, 'record_legacy_credit_balance', {
    ...replayArgs,
    p_legacy_balance_id: randomUUID(),
    p_amount_cents: '1000',
    p_known_issued_on: null,
    p_cutover_due_on: dateAt(1),
  }),
  call(owner.token, 'record_legacy_credit_balance', {
    ...replayArgs,
    p_legacy_balance_id: randomUUID(),
    p_amount_cents: '2000',
    p_known_issued_on: null,
    p_cutover_due_on: dateAt(2),
  }),
]);
assert.ok(legacyRace.every((r) => r.code === 'legacy_credit_recorded'));
assert.equal(
  new Set(legacyRace.map((r) => r.ledgerSeq)).size,
  2,
  'concurrent legacy writes receive unique sequence values',
);
assert.equal(
  countRows('credit_obligations', shop, serialCustomer),
  4,
  'two concurrent balances both survive',
);

// Limit update racing the state-dependent legacy sum cannot lose either fact.
const mixedCustomer = await legacyCustomer(shop);
const mixed = await Promise.all([
  call(owner.token, 'set_customer_credit_limit', {
    p_shop_id: shop,
    p_customer_id: mixedCustomer,
    p_request_id: randomUUID(),
    p_limit_cents: '5000',
  }),
  call(owner.token, 'record_legacy_credit_balance', {
    ...replayArgs,
    p_customer_id: mixedCustomer,
    p_legacy_balance_id: randomUUID(),
    p_amount_cents: '4500',
  }),
]);
assert.ok(
  mixed.every((r) => r.code === 'customer_credit_limit_set' || r.code === 'legacy_credit_recorded'),
);
const mixedPosition = await position(owner.token, shop, mixedCustomer);
assert.equal(mixedPosition.outstanding_cents, '4500');
assert.equal(mixedPosition.effective_limit_cents, '5000');
assert.equal(mixedPosition.available_headroom_cents, '500');

// Shop default and customer override updates can overlap without a lock cycle.
const policyOverrideCustomer = await legacyCustomer(shop);
const policyOverrideRace = await Promise.all([
  call(owner.token, 'set_credit_policy', {
    p_shop_id: shop,
    p_request_id: randomUUID(),
    p_default_limit_cents: '25000',
  }),
  call(owner.token, 'set_customer_credit_limit', {
    p_shop_id: shop,
    p_customer_id: policyOverrideCustomer,
    p_request_id: randomUUID(),
    p_limit_cents: '17500',
  }),
]);
assert.ok(
  policyOverrideRace.every(
    (r) => r.code === 'credit_policy_set' || r.code === 'customer_credit_limit_set',
  ),
);
assert.equal(
  (await position(owner.token, shop, policyOverrideCustomer)).effective_limit_cents,
  '17500',
  'customer override takes precedence after concurrent shop policy update',
);

// A read racing a limit update sees one committed configuration version.
const readRaceCustomer = await legacyCustomer(shop);
const readRace = await Promise.all([
  position(owner.token, shop, readRaceCustomer),
  call(owner.token, 'set_customer_credit_limit', {
    p_shop_id: shop,
    p_customer_id: readRaceCustomer,
    p_request_id: randomUUID(),
    p_limit_cents: '12345',
  }),
]);
assert.ok(
  ['25000', '12345'].includes(readRace[0].effective_limit_cents),
  'position read sees a whole old or new limit version',
);
assert.equal(readRace[1].code, 'customer_credit_limit_set');

// Observe PostgreSQL's actual blocker while an RPC waits on the customer advisory lock.
const gateCustomerId = await legacyCustomer(shop);
const gate = gateCustomerLock(shop, gateCustomerId);
try {
  await gate.ready();
  const pending = call(owner.token, 'set_customer_credit_limit', {
    p_shop_id: shop,
    p_customer_id: gateCustomerId,
    p_request_id: randomUUID(),
    p_limit_cents: '4444',
  });
  const waitingCount = () =>
    Number(
      scalar(
        "select count(*) from pg_stat_activity a where a.wait_event_type='Lock' and a.query ilike '%set_customer_credit_limit%' and cardinality(pg_blocking_pids(a.pid))>0;",
      ),
    );
  await waitFor(() => waitingCount() > 0, 'PostgreSQL blocker for customer lock RPC');
  assert.ok(
    waitingCount() > 0,
    'pg_stat_activity and pg_blocking_pids prove the customer serialization wait',
  );
  await gate.release();
  assert.equal((await pending).code, 'customer_credit_limit_set');
} finally {
  gate.close();
}

// Independently prove that the legacy writer itself is waiting on the same
// private customer serialization lock, not merely on a network/process delay.
const legacyGate = gateCustomerLock(shop, gateCustomerId);
let legacyLockBlockers;
try {
  await legacyGate.ready();
  const pending = call(owner.token, 'record_legacy_credit_balance', {
    ...replayArgs,
    p_legacy_balance_id: randomUUID(),
    p_customer_id: gateCustomerId,
    p_amount_cents: '71',
    p_known_issued_on: dateAt(-1),
    p_cutover_due_on: null,
  });
  const blockerCount = () =>
    Number(
      scalar(
        "select count(*) from pg_stat_activity a where a.wait_event_type='Lock' and a.query ilike '%record_legacy_credit_balance%' and cardinality(pg_blocking_pids(a.pid))>0;",
      ),
    );
  await waitFor(() => blockerCount() > 0, 'PostgreSQL blocker for legacy customer-lock RPC');
  legacyLockBlockers = blockerCount();
  assert.ok(
    legacyLockBlockers > 0,
    'pg_blocking_pids proves the legacy writer waited on customer serialization',
  );
  await legacyGate.release();
  assert.equal((await pending).code, 'legacy_credit_recorded');
} finally {
  legacyGate.close();
}

// Force two first-Owner membership transactions to reach a database barrier
// before the production policy-seed trigger runs. Shared advisory locks let
// both continue together after pg_blocking_pids confirms the overlap.
const ownerRaceShop = randomUUID();
const ownerTwo = await newUser('owner-race-second');
const ownerShop = await admin('/rest/v1/shops', 'POST', {
  id: ownerRaceShop,
  name: `Credit first-owner race ${randomUUID()}`,
});
assert.equal(ownerShop.response.status, 201, JSON.stringify(ownerShop.body));
const advisoryA = 82911009;
const advisoryB = Math.floor(Math.random() * 2_000_000_000) + 1;
const gateOwner = gateSharedAdvisoryLock(advisoryA, advisoryB);
const testTriggerName = `a_credit_owner_race_${randomUUID().replaceAll('-', '')}`;
const functionName = `private.credit_owner_race_${randomUUID().replaceAll('-', '')}`;
const createBarrier = `create function ${functionName}() returns trigger language plpgsql security definer set search_path='' as $barrier$ begin if new.shop_id=${uuidSql(ownerRaceShop)} and new.role='owner' then perform pg_advisory_xact_lock_shared(${advisoryA},${advisoryB}); end if; return new; end $barrier$; create trigger ${testTriggerName} after insert on public.shop_memberships for each row execute function ${functionName}();`;
scalar(createBarrier);
let ownerRaceBlockers;
try {
  const gatePid = await gateOwner.ready();
  const insertMember = (userId) =>
    admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: ownerRaceShop,
      user_id: userId,
      role: 'owner',
    });
  const firstOwner = insertMember(owner.id);
  const secondOwner = insertMember(ownerTwo.id);
  const blockerCount = () =>
    Number(
      scalar(
        `select count(*) from pg_stat_activity a where a.wait_event_type='Lock' and a.query ilike '%shop_memberships%' and ${gatePid}=any(pg_blocking_pids(a.pid));`,
      ),
    );
  await waitFor(
    () => blockerCount() === 2,
    'both first-Owner inserts blocked at the database barrier',
  );
  ownerRaceBlockers = blockerCount();
  assert.equal(
    ownerRaceBlockers,
    2,
    'both membership transactions were concurrently blocked by the test gate',
  );
  await gateOwner.release(advisoryA, advisoryB);
  const ownerResults = await Promise.all([firstOwner, secondOwner]);
  assert.ok(
    ownerResults.every((result) => result.response.status === 201),
    JSON.stringify(ownerResults.map((result) => result.body)),
  );
  assert.equal(
    Number(
      scalar(
        `select count(*) from public.shop_memberships where shop_id=${uuidSql(ownerRaceShop)} and role='owner' and revoked_at is null;`,
      ),
    ),
    2,
    'both concurrent first-Owner membership inserts succeed',
  );
  assert.equal(
    Number(
      scalar(
        `select count(*) from public.credit_policies where shop_id=${uuidSql(ownerRaceShop)};`,
      ),
    ),
    1,
    'exactly one initial credit policy exists after concurrent Owner inserts',
  );
  assert.equal(
    scalar(
      `select version_no::text||':'||default_limit_cents::text from public.credit_policies where shop_id=${uuidSql(ownerRaceShop)};`,
    ),
    '1:20000',
    'concurrent first-Owner provisioning preserves version 1 R200',
  );
} finally {
  await gateOwner.release(advisoryA, advisoryB).catch(() => {});
  gateOwner.close();
  scalar(
    `drop trigger if exists ${testTriggerName} on public.shop_memberships; drop function if exists ${functionName}();`,
  );
}

// Member reads and role boundaries use real PostgREST roles.
const workerPosition = await position(worker.token, shop, mixedCustomer);
assert.equal(workerPosition.outstanding_cents, '4500', 'Worker may read counter credit position');
assert.equal(
  (
    await call(worker.token, 'set_customer_credit_limit', {
      p_shop_id: shop,
      p_customer_id: mixedCustomer,
      p_request_id: randomUUID(),
      p_limit_cents: '1',
    })
  ).code,
  'not_authorized',
  'Worker cannot change limits',
);
const rawWorker = await request(`/rest/v1/credit_obligations?shop_id=eq.${shop}`, {
  token: worker.token,
});
assert.ok(
  [401, 403].includes(rawWorker.response.status),
  'Worker cannot select raw obligation table',
);
const rawService = await admin(`/rest/v1/credit_obligations?shop_id=eq.${shop}`);
assert.ok(
  [401, 403].includes(rawService.response.status),
  'service_role cannot select raw obligation table',
);
const rawAnon = await request(`/rest/v1/credit_obligations?shop_id=eq.${shop}`);
assert.ok([401, 403].includes(rawAnon.response.status), 'anon cannot select raw obligation table');

// A revoked member's reader returns no target-shop facts.
const memberships = await admin(
  `/rest/v1/shop_memberships?shop_id=eq.${shop}&user_id=eq.${worker.id}`,
  'GET',
);
assert.equal(memberships.response.status, 200);
const revoked = await admin(`/rest/v1/shop_memberships?id=eq.${memberships.body[0].id}`, 'PATCH', {
  revoked_at: new Date().toISOString(),
});
assert.ok([200, 204].includes(revoked.response.status), JSON.stringify(revoked.body));
const revokedRead = await position(worker.token, shop, mixedCustomer);
assert.equal(revokedRead, undefined, 'revoked Worker receives no credit position rows');

const deadlocksAfter = Number(
  scalar('select deadlocks from pg_stat_database where datname=current_database();'),
);
assert.equal(
  deadlocksAfter - deadlocksBefore,
  0,
  'Sprint 9.2 concurrency scenarios observe zero database deadlocks',
);

console.log(
  `Sprint 9.2 credit concurrency/API scenarios passed; customer lock wait observed; legacy blocker(s): ${legacyLockBlockers}; first-Owner barrier blockers: ${ownerRaceBlockers}; deadlocks: 0.`,
);
