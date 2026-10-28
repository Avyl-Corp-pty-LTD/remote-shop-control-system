import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
// The live-verified disposable identity supplies the container project label.
// Repository config.toml names the developer stack and is not a safe source
// for choosing a database container during isolated integration tests.
const projectId = env.PROJECT_ID;
assert.ok(projectId, 'verified disposable Supabase project ID is available for the log container');
const databaseContainer = `supabase_db_${projectId}`;
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.equal(dbUrl.port, '54442');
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
  return { response, raw: await response.text() };
}
const admin = (path, method = 'GET', body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
const scalar = (sql) =>
  execFileSync('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
  }).trim();
const json = (result) => {
  try {
    return JSON.parse(result.raw);
  } catch {
    return result.raw;
  }
};

async function newUser(label) {
  const email = `customer-log-${label}-${randomUUID()}@example.test`;
  const password = `Log-${randomUUID()}-Aa9!`;
  const made = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(made.response.status, 200, made.raw);
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, login.raw);
  return { id: json(made).id, token: json(login).access_token };
}

function makeSaId(sequence, { date = '900101', citizenship = '0' } = {}) {
  const digits = `${date}${String(sequence % 10000).padStart(4, '0')}${citizenship}8`;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let digit = Number(digits[i]);
    if ((i + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

function customerArgs(shopId, customerId, id, { name = 'Log safety', phone = '0821234567' } = {}) {
  return {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_name: name,
    p_surname: 'Synthetic fixture',
    p_phone: phone,
    p_id_number: id,
    p_identity_inspected: true,
  };
}

function installFault() {
  const ddl = `create or replace function private.customer_log_local_fault() returns trigger language plpgsql set search_path=''
    as $fault$ begin raise exception 'synthetic_internal_failure' using errcode='P0001'; end $fault$;
    create trigger customer_log_local_fault before insert on private.customer_identity_versions for each row execute function private.customer_log_local_fault();`;
  execFileSync('psql', [dbUrl.href, '-X', '-v', 'ON_ERROR_STOP=1', '-c', ddl], {
    stdio: 'inherit',
  });
}
function installReservationInvariantFault(existingCustomerId) {
  const ddl = `create or replace function private.customer_reservation_local_fault() returns trigger language plpgsql set search_path=''
    as $fault$ begin if pg_trigger_depth()=1 then insert into private.customer_identity_reservations(shop_id,blind_index,blind_key_version,customer_id) values(new.shop_id,new.blind_index,new.blind_key_version,'${existingCustomerId}') on conflict do nothing; end if; return new; end $fault$;
    create trigger customer_reservation_local_fault before insert on private.customer_identity_reservations for each row execute function private.customer_reservation_local_fault();`;
  execFileSync('psql', [dbUrl.href, '-X', '-v', 'ON_ERROR_STOP=1', '-c', ddl], {
    stdio: 'inherit',
  });
}
function removeReservationInvariantFault() {
  execFileSync(
    'psql',
    [
      dbUrl.href,
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `drop trigger if exists customer_reservation_local_fault on private.customer_identity_reservations; drop function if exists private.customer_reservation_local_fault();`,
    ],
    { stdio: 'inherit' },
  );
}
function removeFault() {
  const ddl = `drop trigger if exists customer_log_local_fault on private.customer_identity_versions; drop function if exists private.customer_log_local_fault();`;
  execFileSync('psql', [dbUrl.href, '-X', '-v', 'ON_ERROR_STOP=1', '-c', ddl], {
    stdio: 'inherit',
  });
}

const owner = await newUser('owner');
const worker = await newUser('worker');
const shopId = randomUUID();
const foreignShopId = randomUUID();
for (const [id, label] of [
  [shopId, 'log safety shop'],
  [foreignShopId, 'foreign test shop'],
]) {
  const created = await admin('/rest/v1/shops', 'POST', { id, name: label });
  assert.equal(created.response.status, 201, created.raw);
}
for (const [shop, user, role] of [
  [shopId, owner, 'owner'],
  [shopId, worker, 'worker'],
  [foreignShopId, owner, 'owner'],
]) {
  const member = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shop,
    user_id: user.id,
    role,
  });
  assert.equal(member.response.status, 201, member.raw);
}

const sentinel = makeSaId(5432);
const otherValid = makeSaId(5433);
const invalidLength = sentinel.slice(0, 12);
const invalidLuhn = `${sentinel.slice(0, 12)}${(Number(sentinel.at(-1)) + 1) % 10}`;
const invalidDate = makeSaId(5434, { date: '901332' });
const invalidCitizenship = makeSaId(5435, { citizenship: '2' });
const customerA = randomUUID();
const customerB = randomUUID();
// Synthetic identity fixture shared with supabase/tests/80_customers.test.sql.
const workerRegistrationId = '8001015009087';
const workerRegistrationCustomer = randomUUID();
const actorThrottleIds = [];
const actorThrottleCustomers = [];
const invalidLegacyDate = '2026-02-30';
const invalidLegacyId = randomUUID();
const start = new Date();
console.log(`CUSTOMER_LOG_WINDOW_START=${start.toISOString()}`);
console.log(`CUSTOMER_LOG_SENTINEL=${sentinel}`);

function assertNoEcho(result, submittedId, label) {
  assert.ok(!result.raw.includes(submittedId), `${label} response does not echo submitted ID`);
}
async function register(id, customerId, options = {}, actor = owner) {
  return rpc(actor.token, 'register_customer', customerArgs(shopId, customerId, id, options));
}
async function revise(id, customerId, options = {}, actor = owner, targetShop = shopId) {
  return rpc(actor.token, 'revise_customer', {
    ...customerArgs(targetShop, customerId, id, options),
  });
}

try {
  for (const [id, label] of [
    [invalidLength, 'invalid length'],
    [invalidLuhn, 'invalid Luhn'],
    [invalidDate, 'invalid date'],
    [invalidCitizenship, 'invalid citizenship'],
  ]) {
    const result = await register(id, randomUUID());
    assert.equal(result.response.status, 200, `${label}: ${result.raw}`);
    assert.equal(json(result).code, 'invalid_identity', label);
    assertNoEcho(result, id, label);
  }

  const created = await register(sentinel, customerA);
  assert.equal(created.response.status, 200, created.raw);
  assert.equal(json(created).code, 'registered');
  const duplicate = await register(sentinel, customerB);
  assert.equal(duplicate.response.status, 200, duplicate.raw);
  assert.equal(json(duplicate).code, 'customer_already_registered');
  assertNoEcho(duplicate, sentinel, 'duplicate registration');
  const conflict = await register(sentinel, customerA, { name: 'Different content' });
  assert.equal(json(conflict).code, 'customer_id_conflict');
  assertNoEcho(conflict, sentinel, 'customer ID conflict');

  const foreign = await rpc(
    worker.token,
    'register_customer',
    customerArgs(foreignShopId, randomUUID(), sentinel),
  );
  assert.equal(json(foreign).code, 'not_authorized');
  assertNoEcho(foreign, sentinel, 'foreign-shop registration');
  const foreignReveal = await rpc(worker.token, 'reveal_customer_id_number', {
    p_shop_id: foreignShopId,
    p_customer_id: customerA,
    p_context: 'repayment',
  });
  const nonexistentReveal = await rpc(worker.token, 'reveal_customer_id_number', {
    p_shop_id: randomUUID(),
    p_customer_id: customerA,
    p_context: 'repayment',
  });
  assert.deepEqual(
    json(foreignReveal),
    json(nonexistentReveal),
    'foreign and nonexistent shops are indistinguishable',
  );
  assert.equal(
    Number(
      scalar(
        `select count(*) from private.customer_identity_reveal_audit where shop_id='${foreignShopId}'`,
      ),
    ),
    0,
    'outsider does not write to target-shop audit',
  );

  for (const args of [
    { p_shop_id: null, p_customer_id: customerA, p_context: 'repayment' },
    { p_shop_id: shopId, p_customer_id: null, p_context: 'repayment' },
    { p_shop_id: shopId, p_customer_id: customerA, p_context: null },
    { p_shop_id: shopId, p_customer_id: customerA, p_context: 'browse' },
  ]) {
    const malformed = await rpc(owner.token, 'reveal_customer_id_number', args);
    assert.equal(malformed.response.status, 200, malformed.raw);
    assert.equal(json(malformed).code, 'not_authorized');
  }

  const secondCustomer = await register(otherValid, customerB);
  assert.equal(json(secondCustomer).code, 'registered');

  const workerRegistration = await rpc(worker.token, 'worker_register_customer', {
    ...customerArgs(shopId, workerRegistrationCustomer, workerRegistrationId, {
      name: 'Worker Registered',
      phone: '0820000000',
    }),
  });
  assert.equal(workerRegistration.response.status, 200, 'Worker registration RPC is reachable');
  assert.equal(json(workerRegistration).code, 'registered', 'valid Worker registration succeeds');
  assert.equal(
    json(workerRegistration).customerId,
    workerRegistrationCustomer,
    'RPC returns the authoritative customer identity',
  );
  assertNoEcho(workerRegistration, workerRegistrationId, 'Worker registration response');

  const workerReplay = await rpc(worker.token, 'worker_register_customer', {
    ...customerArgs(shopId, workerRegistrationCustomer, workerRegistrationId, {
      name: 'Worker Registered',
      phone: '0820000000',
    }),
  });
  assert.equal(json(workerReplay).replayed, true, 'same Worker identity safely replays');
  assertNoEcho(workerReplay, workerRegistrationId, 'Worker registration replay');

  const workerDuplicate = await rpc(worker.token, 'worker_register_customer', {
    ...customerArgs(shopId, randomUUID(), workerRegistrationId, {
      name: 'Duplicate',
      phone: '0820000001',
    }),
  });
  assert.equal(
    json(workerDuplicate).code,
    'customer_already_registered',
    'duplicate Worker registration remains rejected',
  );
  assertNoEcho(workerDuplicate, workerRegistrationId, 'Worker duplicate response');

  const workerInvalidIdentity = await rpc(worker.token, 'worker_register_customer', {
    ...customerArgs(shopId, randomUUID(), '8001015009088', {
      name: 'Invalid Identity',
      phone: '0820000002',
    }),
  });
  assert.equal(
    json(workerInvalidIdentity).code,
    'invalid_identity',
    'canonical Worker RPC rejects a bad synthetic check digit',
  );
  assertNoEcho(workerInvalidIdentity, '8001015009088', 'invalid Worker identity response');

  const workerRegistrationDirectory = await rpc(worker.token, 'search_worker_credit_customers', {
    p_shop_id: shopId,
    p_search: 'Worker Registered',
  });
  assert.equal(
    workerRegistrationDirectory.response.status,
    200,
    'Worker can search the created customer',
  );
  assert.ok(
    json(workerRegistrationDirectory).some((row) => row.customer_id === workerRegistrationCustomer),
    'Worker registration is discoverable in the permitted shop-scoped search',
  );
  assert.ok(
    !workerRegistrationDirectory.raw.includes(workerRegistrationId),
    'Worker search never returns the full synthetic ID',
  );

  const ownerCustomers = await rpc(owner.token, 'owner_customer_management', {
    p_shop_id: shopId,
  });
  assert.equal(ownerCustomers.response.status, 200, 'Owner customer-management reader succeeds');
  const visibleWorkerCustomer = json(ownerCustomers).customers.find(
    (customer) => customer.customerId === workerRegistrationCustomer,
  );
  assert.ok(visibleWorkerCustomer, 'Owner customer-management reader includes Worker registration');
  assert.equal(visibleWorkerCustomer.creditEnabled, false, 'Owner reader shows credit disabled');
  assert.equal(visibleWorkerCustomer.availableCreditCents, '0', 'Owner reader shows R0 available');
  assert.equal(
    visibleWorkerCustomer.identityVerified,
    true,
    'Owner reader confirms ID verification',
  );
  assert.ok(
    !ownerCustomers.raw.includes(workerRegistrationId),
    'Owner customer-management reader does not expose the full synthetic ID',
  );

  const unauthorizedWorkerRegistration = await rpc(owner.token, 'worker_register_customer', {
    ...customerArgs(foreignShopId, randomUUID(), makeSaId(5540), {
      name: 'Wrong Shop',
      phone: '0820000003',
    }),
  });
  assert.equal(
    json(unauthorizedWorkerRegistration).code,
    'not_authorized',
    'Worker registration entry point rejects a non-Worker actor',
  );

  const invalidLegacy = await rpc(owner.token, 'record_legacy_credit_balance', {
    p_shop_id: shopId,
    p_legacy_balance_id: invalidLegacyId,
    p_customer_id: customerA,
    p_amount_cents: '10',
    p_known_issued_on: invalidLegacyDate,
    p_cutover_due_on: null,
  });
  assert.equal(invalidLegacy.response.status, 200, invalidLegacy.raw);
  assert.equal(json(invalidLegacy).code, 'invalid_legacy_balance');
  assertNoEcho(invalidLegacy, invalidLegacyDate, 'invalid legacy date');
  assert.equal(
    Number(
      scalar(
        `select count(*) from public.credit_obligations where shop_id='${shopId}' and legacy_balance_id='${invalidLegacyId}'`,
      ),
    ),
    0,
    'impossible legacy date creates no obligation or idempotency fact',
  );

  const invalidRevision = await revise(invalidDate, customerA);
  assert.equal(json(invalidRevision).code, 'invalid_identity');
  assertNoEcho(invalidRevision, invalidDate, 'invalid revision');
  const reservedRevision = await revise(sentinel, customerB, { name: 'Reserved revision' });
  assert.equal(json(reservedRevision).code, 'customer_already_registered');
  assertNoEcho(reservedRevision, sentinel, 'reserved identity revision');
  const unauthorizedRevision = await revise(sentinel, customerA, {}, worker);
  assert.equal(json(unauthorizedRevision).code, 'not_authorized');
  assertNoEcho(unauthorizedRevision, sentinel, 'Worker revision denial');
  const wrongShopRevision = await revise(sentinel, randomUUID(), {}, owner, foreignShopId);
  assert.equal(json(wrongShopRevision).code, 'customer_not_found');
  assertNoEcho(wrongShopRevision, sentinel, 'wrong-shop revision');

  const allowed = await rpc(owner.token, 'reveal_customer_id_number', {
    p_shop_id: shopId,
    p_customer_id: customerA,
    p_context: 'owner_review',
  });
  assert.equal(json(allowed).idNumber, sentinel, 'authorized reveal intentionally returns the ID');
  for (let attempt = 0; attempt < 9; attempt += 1) {
    const throttleCustomer = randomUUID();
    const throttleId = makeSaId(5500 + attempt);
    actorThrottleCustomers.push(throttleCustomer);
    actorThrottleIds.push(throttleId);
    const registered = await register(throttleId, throttleCustomer, { name: 'Throttle fixture' });
    assert.equal(json(registered).code, 'registered', registered.raw);
    const revealed = await rpc(owner.token, 'reveal_customer_id_number', {
      p_shop_id: shopId,
      p_customer_id: throttleCustomer,
      p_context: 'owner_review',
    });
    assert.equal(
      json(revealed).idNumber,
      throttleId,
      'different-customer allowed reveal reaches actor limit',
    );
  }
  const actorThrottled = await rpc(owner.token, 'reveal_customer_id_number', {
    p_shop_id: shopId,
    p_customer_id: actorThrottleCustomers.at(-1),
    p_context: 'owner_review',
  });
  assert.equal(
    json(actorThrottled).code,
    'not_authorized',
    'actor allowed-reveal limit is enforced',
  );
  assertNoEcho(actorThrottled, actorThrottleIds.at(-1), 'actor-throttled reveal');
  const denied = await rpc(worker.token, 'reveal_customer_id_number', {
    p_shop_id: shopId,
    p_customer_id: customerA,
    p_context: 'owner_review',
  });
  assert.equal(json(denied).code, 'not_authorized');
  assertNoEcho(denied, sentinel, 'denied reveal');
  for (let attempt = 0; attempt < 19; attempt += 1) {
    const deniedAttempt = await rpc(worker.token, 'reveal_customer_id_number', {
      p_shop_id: shopId,
      p_customer_id: customerA,
      p_context: 'owner_review',
    });
    assert.equal(json(deniedAttempt).code, 'not_authorized');
  }
  const deniedBeforeCap = Number(
    scalar(
      `select count(*) from private.customer_identity_reveal_audit where shop_id='${shopId}' and actor_user_id='${worker.id}' and outcome='denied'`,
    ),
  );
  assert.equal(deniedBeforeCap, 20, 'denied attempts are audited up to the configured bound');
  const deniedAfterCap = await rpc(worker.token, 'reveal_customer_id_number', {
    p_shop_id: shopId,
    p_customer_id: customerA,
    p_context: 'owner_review',
  });
  assert.equal(json(deniedAfterCap).code, 'not_authorized');
  assert.equal(
    Number(
      scalar(
        `select count(*) from private.customer_identity_reveal_audit where shop_id='${shopId}' and actor_user_id='${worker.id}' and outcome='denied'`,
      ),
    ),
    deniedBeforeCap,
    'denied-attempt throttling bounds additional audit rows',
  );

  installFault();
  const internal = makeSaId(5436);
  const failedRegistration = await register(internal, randomUUID());
  assert.notEqual(
    failedRegistration.response.status,
    200,
    'fault trigger creates an unexpected DB failure',
  );
  assertNoEcho(failedRegistration, internal, 'unexpected registration error');
  const failedRevision = await revise(internal, customerA);
  assert.notEqual(
    failedRevision.response.status,
    200,
    'fault trigger creates an unexpected revision failure',
  );
  assertNoEcho(failedRevision, internal, 'unexpected revision error');
  removeFault();

  // Force the late defensive ownership invariant after the skeleton and
  // profile writes. The exception must roll back every fact in the function.
  const rollbackCustomer = randomUUID();
  const rollbackId = makeSaId(5437);
  installReservationInvariantFault(customerA);
  const before = scalar(
    `select (select count(*) from public.customer_profile_versions where shop_id='${shopId}' and customer_id='${customerA}')||'|'||(select count(*) from private.customer_identity_reservations where shop_id='${shopId}')`,
  );
  const rollbackRegistration = await register(rollbackId, rollbackCustomer);
  assert.notEqual(
    rollbackRegistration.response.status,
    200,
    'forced post-write invariant raises and aborts',
  );
  assertNoEcho(rollbackRegistration, rollbackId, 'post-write registration invariant failure');
  const afterRegistration = scalar(
    `select (select count(*) from public.customers where shop_id='${shopId}' and id='${rollbackCustomer}')||'|'||(select count(*) from public.customer_profile_versions where shop_id='${shopId}' and customer_id='${rollbackCustomer}')||'|'||(select count(*) from private.customer_identity_versions where shop_id='${shopId}' and customer_id='${rollbackCustomer}')||'|'||(select count(*) from private.customer_identity_reservations where shop_id='${shopId}')`,
  );
  assert.equal(
    afterRegistration,
    `0|0|0|${before.split('|')[1]}`,
    'forced registration leaves no partial or orphan state',
  );
  removeReservationInvariantFault();
  installReservationInvariantFault(customerB);
  const rollbackRevisionId = makeSaId(5438);
  const revisionFactsBefore = scalar(
    `select (select count(*) from public.customer_profile_versions where shop_id='${shopId}' and customer_id='${customerA}')||'|'||(select count(*) from private.customer_identity_versions where shop_id='${shopId}' and customer_id='${customerA}')||'|'||(select count(*) from private.customer_identity_reservations where shop_id='${shopId}')`,
  );
  const rollbackRevision = await revise(rollbackRevisionId, customerA, { name: 'Must roll back' });
  assert.notEqual(
    rollbackRevision.response.status,
    200,
    'forced post-write revision invariant raises and aborts',
  );
  assertNoEcho(rollbackRevision, rollbackRevisionId, 'post-write revision invariant failure');
  const revisionFactsAfter = scalar(
    `select (select count(*) from public.customer_profile_versions where shop_id='${shopId}' and customer_id='${customerA}')||'|'||(select count(*) from private.customer_identity_versions where shop_id='${shopId}' and customer_id='${customerA}')||'|'||(select count(*) from private.customer_identity_reservations where shop_id='${shopId}')`,
  );
  assert.equal(
    revisionFactsAfter,
    revisionFactsBefore,
    'failed revision leaves no profile, identity, or reservation partial state',
  );
  removeReservationInvariantFault();

  const trackedCustomers = [
    customerA,
    customerB,
    workerRegistrationCustomer,
    ...actorThrottleCustomers,
  ]
    .map((id) => `'${id}'`)
    .join(',');
  const dbRows = scalar(`select concat_ws('|',
    (select coalesce(json_agg(to_jsonb(x))::text,'') from public.customers x where shop_id='${shopId}' and id in (${trackedCustomers})),
    (select coalesce(json_agg(to_jsonb(x))::text,'') from public.customer_profile_versions x where shop_id='${shopId}' and customer_id in (${trackedCustomers})),
    (select coalesce(json_agg(to_jsonb(x))::text,'') from private.customer_identity_versions x where shop_id='${shopId}' and customer_id in (${trackedCustomers})),
    (select coalesce(json_agg(to_jsonb(x))::text,'') from private.customer_identity_reservations x where shop_id='${shopId}' and customer_id in (${trackedCustomers})),
    (select coalesce(json_agg(to_jsonb(x))::text,'') from private.customer_identity_reveal_audit x where shop_id='${shopId}'),
    (select coalesce(json_agg(to_jsonb(x))::text,'') from public.operation_payloads x where shop_id='${shopId}'),
    (select coalesce(json_agg(to_jsonb(x))::text,'') from public.operations x where shop_id='${shopId}')
  )`);
  for (const id of [sentinel, otherValid, workerRegistrationId, ...actorThrottleIds])
    assert.ok(
      !dbRows.includes(id),
      'synthetic ID is absent from persisted customer, identity, reservation, audit, and operation facts',
    );
  const audit = await request(
    `/rest/v1/customer_identity_reveal_audit_view?shop_id=eq.${shopId}&select=*`,
    { token: owner.token },
  );
  assert.equal(audit.response.status, 200, audit.raw);
  for (const id of [sentinel, otherValid, workerRegistrationId, ...actorThrottleIds])
    assert.ok(!audit.raw.includes(id), 'Owner audit projection excludes all full ID values');
  const workerDirectory = await rpc(worker.token, 'search_worker_credit_customers', {
    p_shop_id: shopId,
    p_search: 'Log safety',
  });
  assert.equal(workerDirectory.response.status, 200, workerDirectory.raw);
  const safeRows = json(workerDirectory);
  assert.ok(
    safeRows.some((row) => row.customer_id === customerA),
    'Worker can search customers',
  );
  assert.deepEqual(
    Object.keys(safeRows.find((row) => row.customer_id === customerA) ?? {}).sort(),
    ['customer_id', 'name', 'phone_e164', 'surname'],
    'Worker search returns only the minimum customer display fields',
  );
  for (const id of [sentinel, otherValid, workerRegistrationId, ...actorThrottleIds])
    assert.ok(!workerDirectory.raw.includes(id), 'Worker search excludes all full ID values');
  const directDirectory = await request('/rest/v1/customer_directory?select=*', {
    token: worker.token,
  });
  assert.ok(
    directDirectory.response.status === 401 || directDirectory.response.status === 403,
    'Worker cannot bypass shop-scoped search through the legacy directory view',
  );
  const foreignDirectory = await rpc(worker.token, 'search_worker_credit_customers', {
    p_shop_id: foreignShopId,
    p_search: 'Log safety',
  });
  assert.equal(foreignDirectory.response.status, 403, foreignDirectory.raw);
  const workerAudit = await request('/rest/v1/customer_identity_reveal_audit_view?select=*', {
    token: worker.token,
  });
  assert.equal(workerAudit.response.status, 200, workerAudit.raw);
  assert.deepEqual(json(workerAudit), [], 'Worker cannot read Owner reveal audit history');
  const revoked = await admin(
    `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${worker.id}&revoked_at=is.null`,
    'PATCH',
    { revoked_at: new Date().toISOString() },
  );
  assert.equal(revoked.response.status, 200, revoked.raw);
  const revokedDirectory = await rpc(worker.token, 'search_worker_credit_customers', {
    p_shop_id: shopId,
    p_search: 'Log safety',
  });
  assert.equal(revokedDirectory.response.status, 403, revokedDirectory.raw);

  const settings = JSON.parse(
    scalar(`select json_build_object(
    'log_statement',current_setting('log_statement',true),
    'log_min_duration_statement',current_setting('log_min_duration_statement',true),
    'log_parameter_max_length_on_error',current_setting('log_parameter_max_length_on_error',true),
    'pgaudit.log',current_setting('pgaudit.log',true),
    'pgaudit.log_parameter',current_setting('pgaudit.log_parameter',true),
    'log_destination',current_setting('log_destination',true),
    'logging_collector',current_setting('logging_collector',true),
    'current_logfile',pg_current_logfile()
  )::text`),
  );
  console.log(`CUSTOMER_LOCAL_LOG_SETTINGS=${JSON.stringify(settings)}`);
  const capturedLogs = spawnSync(
    'docker',
    ['logs', '--since', start.toISOString(), '--timestamps', databaseContainer],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  );
  assert.equal(
    capturedLogs.status,
    0,
    `could not read local PostgreSQL logs: ${capturedLogs.stderr}`,
  );
  const dbLogs = `${capturedLogs.stdout ?? ''}${capturedLogs.stderr ?? ''}`;
  for (const value of [
    sentinel,
    otherValid,
    invalidLength,
    invalidLuhn,
    invalidDate,
    invalidLegacyDate,
    invalidCitizenship,
    workerRegistrationId,
    internal,
    ...actorThrottleIds,
  ])
    assert.ok(!dbLogs.includes(value), `PostgreSQL logs do not contain synthetic value ${value}`);
  assert.ok(
    dbLogs.includes('synthetic_internal_failure'),
    'captured log window includes the injected internal failure',
  );
  console.log(
    `Customer API and PostgreSQL log-safety passed; inspected logs from ${start.toISOString()} (${dbLogs.split(/\r?\n/).filter(Boolean).length} lines), no synthetic ID found.`,
  );
} finally {
  removeFault();
  removeReservationInvariantFault();
}
