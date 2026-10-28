import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'guarded disposable Supabase credentials are available');

// The isolated archive profile omits deployment secrets. Provision only random
// disposable identity keys so the canonical RPC can be exercised end to end.
execFileSync(
  'psql',
  [
    env.DB_URL,
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    `do $test_keys$
    begin
      if not exists(select 1 from vault.secrets where name='identity_enc_v1') then
        perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'identity_enc_v1','Disposable Worker registration API test key');
      end if;
      if not exists(select 1 from vault.secrets where name='identity_blind_v1') then
        perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'identity_blind_v1','Disposable Worker registration API test key');
      end if;
    end
    $test_keys$;`,
  ],
  { stdio: 'ignore' },
);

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
const json = ({ raw }) => JSON.parse(raw);

async function createUser(label) {
  const email = `worker-registration-${label}-${randomUUID()}@example.test`;
  const password = `Register-${randomUUID()}-Aa9!`;
  const created = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.response.status, 200, 'disposable auth user is created');
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, 'disposable user can authenticate');
  return { id: json(created).id, token: json(login).access_token };
}

const owner = await createUser('owner');
const worker = await createUser('worker');
const outsider = await createUser('outsider');
const shopId = randomUUID();
const customerId = randomUUID();
const validSyntheticId = '8001015009087'; // Approved synthetic checksum fixture from SQL suite 80.

const shop = await admin('/rest/v1/shops', 'POST', {
  id: shopId,
  name: 'Worker registration API test',
});
assert.equal(shop.response.status, 201, 'disposable shop fixture is created');
for (const [user, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
]) {
  const membership = await admin('/rest/v1/shop_memberships', 'POST', {
    id: randomUUID(),
    shop_id: shopId,
    user_id: user.id,
    role,
  });
  assert.equal(membership.response.status, 201, 'shop membership fixture is created');
}

const registrationArgs = {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_name: 'Synthetic Worker',
  p_surname: 'Registration',
  p_phone: '0820000000',
  p_id_number: validSyntheticId,
  p_identity_inspected: true,
};
const registration = await rpc(worker.token, 'worker_register_customer', registrationArgs);
assert.equal(
  registration.response.status,
  200,
  `authenticated Worker RPC request succeeds (${registration.response.status}): ${registration.raw.replaceAll(validSyntheticId, '[synthetic ID redacted]')}`,
);
assert.equal(
  json(registration).code,
  'registered',
  'canonical writer accepts valid synthetic identity',
);
assert.equal(
  json(registration).customerId,
  customerId,
  'RPC confirms the submitted customer identity',
);
assert.ok(
  !registration.raw.includes(validSyntheticId),
  'RPC response does not disclose the full ID',
);

const replay = await rpc(worker.token, 'worker_register_customer', registrationArgs);
assert.equal(json(replay).replayed, true, 'same-identity retry is idempotent');
assert.ok(!replay.raw.includes(validSyntheticId), 'replay response does not disclose the full ID');

const duplicate = await rpc(worker.token, 'worker_register_customer', {
  ...registrationArgs,
  p_customer_id: randomUUID(),
  p_name: 'Duplicate Synthetic',
});
assert.equal(json(duplicate).code, 'customer_already_registered', 'duplicate identity is denied');
assert.ok(!duplicate.raw.includes(validSyntheticId), 'duplicate response does not disclose the ID');

const invalidIdentity = await rpc(worker.token, 'worker_register_customer', {
  ...registrationArgs,
  p_customer_id: randomUUID(),
  p_phone: '0820000001',
  p_id_number: '8001015009088',
});
assert.equal(
  json(invalidIdentity).code,
  'invalid_identity',
  'canonical RPC rejects an invalid check digit',
);
assert.ok(
  !invalidIdentity.raw.includes('8001015009088'),
  'invalid identity response does not echo input',
);

const workerDirectory = await rpc(worker.token, 'search_worker_credit_customers', {
  p_shop_id: shopId,
  p_search: 'Synthetic Worker Registration',
});
assert.equal(workerDirectory.response.status, 200, 'Worker customer search remains available');
assert.ok(
  json(workerDirectory).some((customer) => customer.customer_id === customerId),
  'registered customer is discoverable through permitted Worker search',
);
assert.ok(
  !workerDirectory.raw.includes(validSyntheticId),
  'Worker search does not expose the full ID',
);

const ownerDirectory = await rpc(owner.token, 'owner_customer_management', { p_shop_id: shopId });
assert.equal(ownerDirectory.response.status, 200, 'Owner customer-management reader succeeds');
const ownerCustomer = json(ownerDirectory).customers.find(
  (customer) => customer.customerId === customerId,
);
assert.ok(ownerCustomer, 'Owner reader includes the Worker-registered customer');
assert.equal(ownerCustomer.creditEnabled, false, 'new Worker customer starts with credit disabled');
assert.equal(
  ownerCustomer.availableCreditCents,
  '0',
  'new Worker customer has R0 available credit',
);
assert.equal(ownerCustomer.legacyDefault, false, 'shop default does not grant customer credit');
assert.ok(
  !ownerDirectory.raw.includes(validSyntheticId),
  'Owner reader does not expose the full ID',
);

const activity = await rpc(owner.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 50,
});
assert.equal(activity.response.status, 200, 'Owner activity reader succeeds');
assert.ok(
  json(activity).items.some(
    (item) => item.eventType === 'customer.registered' && item.actorRole === 'worker',
  ),
  'Owner Activity attributes registration to the Worker role',
);

const workerCreditAttempt = await rpc(worker.token, 'set_customer_credit_access', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_request_id: randomUUID(),
  p_credit_enabled: true,
  p_limit_cents: '10000',
  p_expected_version: 1,
});
assert.equal(
  json(workerCreditAttempt).code,
  'not_authorized',
  'Worker cannot enable credit or set a limit',
);

const ownerActorDenied = await rpc(owner.token, 'worker_register_customer', {
  ...registrationArgs,
  p_customer_id: randomUUID(),
  p_id_number: '8001015009095',
  p_phone: '0820000002',
});
assert.equal(
  json(ownerActorDenied).code,
  'not_authorized',
  'Owner cannot use the Worker-only entry point',
);

const outsiderDenied = await rpc(outsider.token, 'worker_register_customer', {
  ...registrationArgs,
  p_customer_id: randomUUID(),
  p_id_number: '8001015009103',
  p_phone: '0820000003',
});
assert.equal(
  json(outsiderDenied).code,
  'not_authorized',
  'unmatched actor cannot register a customer',
);

console.log('Worker registration disposable API verification passed.');
