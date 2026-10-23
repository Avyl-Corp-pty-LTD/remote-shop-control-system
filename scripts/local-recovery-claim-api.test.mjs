import assertModule from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

let assertions = 0;
const assert = new Proxy(assertModule, {
  get(target, key) {
    const value = Reflect.get(target, key, target);
    return typeof value === 'function'
      ? (...args) => {
          assertions++;
          return Reflect.apply(value, target, args);
        }
      : value;
  },
});
const local = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(local.API_URL);
const { ANON_KEY: anonKey, SERVICE_ROLE_KEY: serviceKey } = local;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');
const sql = (statement) =>
  execFileSync(
    'psql',
    [local.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    { encoding: 'utf8' },
  ).trim();
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const uuid = () => randomUUID();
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
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
const ownerEmail = `claim-owner-${uuid()}@example.test`;
const workerEmail = `claim-worker-${uuid()}@example.test`;
const ownerPassword = `Claim-${uuid()}-Aa9!`;
const workerPassword = `Claim-${uuid()}-Bb8!`;
async function createUser(email, password) {
  const created = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.response.status, 200, JSON.stringify(created.body));
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.body));
  return { id: created.body.id, token: login.body.access_token };
}
const owner = await createUser(ownerEmail, ownerPassword);
const worker = await createUser(workerEmail, workerPassword);
const shopId = uuid();
const sessionId = uuid();
const ownerMembership = uuid();
const workerMembership = uuid();
const ownerDevice = uuid();
const workerDevice = uuid();
const madeShop = await admin('/rest/v1/shops', 'POST', {
  id: shopId,
  name: `Local recovery API ${uuid()}`,
});
assert.equal(madeShop.response.status, 201, JSON.stringify(madeShop.body));
for (const [id, user, role] of [
  [ownerMembership, owner, 'owner'],
  [workerMembership, worker, 'worker'],
]) {
  const inserted = await admin('/rest/v1/shop_memberships', 'POST', {
    id,
    shop_id: shopId,
    user_id: user.id,
    role,
  });
  assert.equal(inserted.response.status, 201, JSON.stringify(inserted.body));
}
for (const [user, device] of [
  [owner, ownerDevice],
  [worker, workerDevice],
]) {
  const registered = await rpc(user.token, 'register_device_actor', {
    p_shop_id: shopId,
    p_device_id: device,
  });
  assert.equal(registered.response.status, 200, JSON.stringify(registered.body));
}
for (const [name, args] of [
  ['open_shop_session', { p_session_id: sessionId, p_shop_id: shopId }],
  ['activate_shop_session', { p_session_id: sessionId }],
]) {
  const result = await rpc(owner.token, name, args);
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
}

let workerSeq = 0;
const envelope = (actor, membership, device, localSequence, operationType, payload) => ({
  envelopeVersion: 1,
  operationId: uuid(),
  operationType,
  payloadVersion: 1,
  shopId,
  actorId: actor.id,
  actorMembershipId: membership,
  deviceId: device,
  localSequence,
  shopSessionId: sessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload,
});
async function submitClaim(command) {
  const result = await rpc(worker.token, 'recovery_claim_submit', { p_envelope: command });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return Array.isArray(result.body) ? result.body[0] : result.body;
}
const claimEnvelope = {
  envelopeVersion: 1,
  operationId: uuid(),
  operationType: 'unknown.operation',
  payloadVersion: 1,
  shopId,
  actorId: worker.id,
  actorMembershipId: workerMembership,
  deviceId: workerDevice,
  localSequence: 80,
  shopSessionId: sessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: { opaque: 'held locally' },
};
const before =
  sql(`select jsonb_build_array((select count(*) from public.sales where shop_id=${q(shopId)}::uuid),
 (select count(*) from public.expenses where shop_id=${q(shopId)}::uuid),
 (select count(*) from public.cash_movements where shop_id=${q(shopId)}::uuid),
 (select count(*) from public.credit_repayments where shop_id=${q(shopId)}::uuid),
 (select count(*) from public.inventory_movements where shop_id=${q(shopId)}::uuid))::text`);
const claimPayload = { claimEnvelope, deviceRecoveryCode: 'ABCD-EFGH' };
const first = await submitClaim(
  envelope(
    worker,
    workerMembership,
    workerDevice,
    ++workerSeq,
    'recovery.claim_submit',
    claimPayload,
  ),
);
assert.equal(
  first.state,
  'accepted',
  'the enrolled Worker registers an unparseable claim as metadata',
);
assert.equal(
  sql(
    `select count(*) from rcss_resolution.local_recovery_claims where shop_id=${q(shopId)}::uuid and original_operation_id=${q(claimEnvelope.operationId)}::uuid`,
  ),
  '1',
  'the original device operation remains one claim and never enters canonical operations',
);
assert.equal(
  sql(
    `select count(*) from public.operations where shop_id=${q(shopId)}::uuid and operation_id=${q(claimEnvelope.operationId)}::uuid`,
  ),
  '0',
  'claim submission never manufactures the original canonical operation',
);
const duplicate = await submitClaim(
  envelope(
    worker,
    workerMembership,
    workerDevice,
    ++workerSeq,
    'recovery.claim_submit',
    claimPayload,
  ),
);
assert.equal(duplicate.state, 'rejected');
assert.equal(
  duplicate.code,
  'claim_already_registered',
  'same device key and same envelope hash deduplicate',
);
const conflict = await submitClaim(
  envelope(worker, workerMembership, workerDevice, ++workerSeq, 'recovery.claim_submit', {
    claimEnvelope: { ...claimEnvelope, payload: { opaque: 'different local bytes' } },
    deviceRecoveryCode: 'ABCD-EFGH',
  }),
);
assert.equal(conflict.state, 'rejected');
assert.equal(
  conflict.code,
  'claim_key_conflict',
  'same device identity key with a different envelope hash conflicts',
);
assert.equal(
  sql(
    `select count(*) from rcss_resolution.local_recovery_claims where shop_id=${q(shopId)}::uuid and device_id=${q(workerDevice)}::uuid`,
  ),
  '1',
  'duplicate and conflicting envelopes do not create additional claim rows',
);
const claims = await rpc(owner.token, 'owner_local_recovery_claims_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
assert.equal(claims.response.status, 200, JSON.stringify(claims.body));
assert.ok(
  claims.body.claims.some(
    (item) =>
      item.originalOperationId === claimEnvelope.operationId && item.parseStatus === 'unparseable',
  ),
  'Owner can see the complete shop claim record while it remains unverified',
);
const denied = await rpc(worker.token, 'owner_local_recovery_claims_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
assert.equal(
  denied.response.status,
  403,
  'Worker cannot enumerate the Owner whole-shop claim reader',
);
const after =
  sql(`select jsonb_build_array((select count(*) from public.sales where shop_id=${q(shopId)}::uuid),
 (select count(*) from public.expenses where shop_id=${q(shopId)}::uuid),
 (select count(*) from public.cash_movements where shop_id=${q(shopId)}::uuid),
 (select count(*) from public.credit_repayments where shop_id=${q(shopId)}::uuid),
 (select count(*) from public.inventory_movements where shop_id=${q(shopId)}::uuid))::text`);
assert.equal(
  after,
  before,
  'claim submission, duplicate, and conflict preserve canonical financial and inventory facts',
);
const wrongDevice = {
  ...claimEnvelope,
  operationId: uuid(),
  localSequence: 81,
  deviceId: ownerDevice,
};
const badDevice = await submitClaim(
  envelope(worker, workerMembership, workerDevice, ++workerSeq, 'recovery.claim_submit', {
    claimEnvelope: wrongDevice,
    deviceRecoveryCode: 'BCDE-FGHI',
  }),
);
assert.equal(
  badDevice.code,
  'claim_device_mismatch',
  'Worker cannot submit a claim attributed to a different device',
);
const crossShop = await submitClaim(
  envelope(worker, workerMembership, workerDevice, workerSeq + 1, 'recovery.claim_submit', {
    claimEnvelope: { ...claimEnvelope, operationId: uuid(), localSequence: 82, shopId: uuid() },
    deviceRecoveryCode: 'CDEF-GHIJ',
  }),
);
assert.equal(crossShop.code, 'claim_shop_mismatch', 'Worker claim cannot cross shop tenancy');
console.log(
  `LOCAL_RECOVERY claim API passed (${assertions} assertions; submission, dedupe, conflict, owner visibility, authority, tenancy, and zero-effect).`,
);
