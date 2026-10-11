import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const url = requireLocalUrl(env.API_URL);
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');
const migrationNames = await (await import('node:fs/promises')).readdir('supabase/migrations');
const migrations = await Promise.all(
  migrationNames
    .filter((name) => name.endsWith('.sql'))
    .map((name) => readFile(`supabase/migrations/${name}`, 'utf8')),
);
for (const migration of migrations) {
  assert.doesNotMatch(
    migration,
    /system\.probe|submit_system_probe/,
    'production migration contains no local probe endpoint or registration',
  );
}

async function request(path, { token = anonKey, method = 'GET', body, service = false } = {}) {
  const key = service ? serviceKey : anonKey;
  const response = await fetch(`${url}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method !== 'GET' ? { Prefer: 'return=representation' } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, body: await response.json().catch(() => null) };
}
async function admin(path, method, body) {
  return request(path, { method, body, service: true, token: serviceKey });
}
async function login(email, password) {
  const { response, body } = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(response.status, 200);
  return body.access_token;
}
async function createUser(email, password) {
  const { response, body } = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(response.status, 200);
  return body.id;
}
async function insertMembership(shopId, userId, role) {
  const { response, body } = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: userId,
    role,
  });
  assert.equal(response.status, 201, JSON.stringify(body));
}
async function rpc(token, name, args) {
  return request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
}

const nonce = randomUUID();
const ownerPassword = `Operation-${randomUUID()}-Aa9!`;
const workerPassword = `Operation-${randomUUID()}-Aa9!`;
const ownerEmail = `operation-owner-${nonce}@example.test`;
const workerEmail = `operation-worker-${nonce}@example.test`;
const ownerUserId = await createUser(ownerEmail, ownerPassword);
const workerUserId = await createUser(workerEmail, workerPassword);
const shopId = randomUUID();
await admin('/rest/v1/shops', 'POST', { id: shopId, name: `Synthetic operation ${nonce}` });
await insertMembership(shopId, ownerUserId, 'owner');
await insertMembership(shopId, workerUserId, 'worker');
const ownerToken = await login(ownerEmail, ownerPassword);
const workerToken = await login(workerEmail, workerPassword);
const opened = await rpc(ownerToken, 'open_shop_session', {
  p_session_id: randomUUID(),
  p_shop_id: shopId,
});
assert.equal(opened.response.status, 200, JSON.stringify(opened.body));
const sessionId = Array.isArray(opened.body) ? opened.body[0].id : opened.body.id;
const activated = await rpc(ownerToken, 'activate_shop_session', { p_session_id: sessionId });
assert.equal(activated.response.status, 200, JSON.stringify(activated.body));

assert.equal(
  JSON.parse(Buffer.from(ownerToken.split('.')[1], 'base64url').toString()).sub,
  ownerUserId,
);
assert.equal(
  JSON.parse(Buffer.from(workerToken.split('.')[1], 'base64url').toString()).sub,
  workerUserId,
);
const ownerDevice = randomUUID();
const workerDevice = randomUUID();
function envelope({
  operationId = randomUUID(),
  actorId = ownerUserId,
  deviceId = ownerDevice,
  localSequence = 1,
  dependencyIds = [],
  payload = {},
  targetShopId = shopId,
  targetSessionId = sessionId,
  operationType = 'system.probe',
  payloadVersion = 1,
} = {}) {
  return {
    envelopeVersion: 1,
    operationId,
    operationType,
    payloadVersion,
    shopId: targetShopId,
    actorId,
    deviceId,
    localSequence,
    shopSessionId: targetSessionId,
    clientCreatedAt: '2026-10-06T12:00:00+02:00',
    timezone: 'Africa/Johannesburg',
    dependencyIds,
    payload,
  };
}
async function submit(token, input) {
  const result = await rpc(token, 'submit_system_probe', { p_envelope: input });
  return result;
}
const one = envelope({ payload: { label: 'parallel-identical' } });
const parallel = await Promise.all(Array.from({ length: 10 }, () => submit(ownerToken, one)));
assert.ok(
  parallel.every(({ response }) => response.ok),
  JSON.stringify(parallel.map(({ body }) => body)),
);

const changedRace = envelope({ localSequence: 20, payload: { variant: 'seed' } });
const variants = ['a', 'b', 'c', 'd', 'e'];
const changedRaceRequests = variants.flatMap((variant) =>
  Array.from({ length: 2 }, () => submit(ownerToken, { ...changedRace, payload: { variant } })),
);
const changedRaceResults = await Promise.all(changedRaceRequests);
const changedWinner = changedRaceResults.filter((r) => r.response.ok && r.body?.kind === 'result');
const changedConflicts = changedRaceResults.filter(
  (r) => r.body?.kind === 'conflict' && r.body.code === 'operation_id_conflict',
);
assert.equal(
  changedWinner.length,
  2,
  'winner and its identical parallel retry both receive results',
);
assert.equal(changedConflicts.length, 8, 'all four losing semantic requests conflict');
assert.ok(
  changedWinner.every((result) => result.body.state === 'accepted'),
  'identical winner requests share one accepted outcome',
);
assert.equal(changedWinner.filter((r) => r.body.replayed === false).length, 1);
assert.equal(changedWinner.filter((r) => r.body.replayed === true).length, 1);
const changedRaceRows = await admin(
  `/rest/v1/operations?shop_id=eq.${shopId}&operation_id=eq.${changedRace.operationId}&select=operation_id,state`,
  'GET',
);
assert.equal(changedRaceRows.body.length, 1);
assert.equal(
  changedRaceRows.body[0].state,
  'accepted',
  'the one authoritative row stores the winner outcome',
);
const changedRaceConflictRows = await admin(
  `/rest/v1/operation_conflicts?shop_id=eq.${shopId}&operation_id=eq.${changedRace.operationId}&select=attempt_count,first_conflicting_hash`,
  'GET',
);
assert.equal(changedRaceConflictRows.body.length, 1, 'conflicts use one bounded diagnostic row');
assert.equal(changedRaceConflictRows.body[0].attempt_count, 8);
assert.match(changedRaceConflictRows.body[0].first_conflicting_hash, /^\\x[0-9a-f]{64}$/i);
const changedRacePayloadRows = await admin(
  `/rest/v1/operation_payloads?shop_id=eq.${shopId}&operation_id=eq.${changedRace.operationId}&select=payload`,
  'GET',
);
assert.equal(changedRacePayloadRows.body.length, 1);
const winningVariant = variants.find(
  (_, index) => changedRaceResults[index * 2].body?.kind === 'result',
);
assert.equal(
  changedRacePayloadRows.body[0].payload.variant,
  winningVariant,
  'stored payload matches the sole semantic winner',
);
assert.equal(parallel.filter(({ body }) => body.replayed === false).length, 1);
assert.equal(parallel.filter(({ body }) => body.replayed === true).length, 9);
const comparable = (result) => ({ ...result, replayed: false });
assert.ok(
  parallel.every(
    ({ body }) => JSON.stringify(comparable(body)) === JSON.stringify(comparable(parallel[0].body)),
  ),
);

const conflictPayload = await submit(ownerToken, { ...one, payload: { label: 'changed' } });
assert.deepEqual(conflictPayload.body, {
  kind: 'conflict',
  operationId: one.operationId,
  code: 'operation_id_conflict',
});
const changedUnknownType = await submit(ownerToken, { ...one, operationType: 'unknown.future' });
assert.equal(changedUnknownType.body.message, 'operation_type_mismatch');
const mismatchEnvelope = envelope({
  localSequence: 16,
  deviceId: randomUUID(),
  operationType: 'unknown.future',
  payload: {},
});
const typedMismatch = await submit(ownerToken, mismatchEnvelope);
assert.ok(typedMismatch.response.status >= 400);
assert.equal(typedMismatch.body.message, 'operation_type_mismatch');
for (const table of [
  'operations',
  'devices',
  'operation_payloads',
  'operation_dependencies',
  'operation_conflicts',
]) {
  const rows = await admin(
    `/rest/v1/${table}?shop_id=eq.${shopId}&${table === 'devices' ? `id=eq.${mismatchEnvelope.deviceId}` : `operation_id=eq.${mismatchEnvelope.operationId}`}&select=*`,
    'GET',
  );
  assert.equal(rows.body.length, 0, `${table} has no rows for typed mismatch`);
}
const conflictActor = await submit(workerToken, { ...one, actorId: workerUserId });
assert.equal(conflictActor.response.status, 200);
assert.deepEqual(conflictActor.body, {
  kind: 'conflict',
  operationId: one.operationId,
  code: 'operation_id_conflict',
});
assert.equal(conflictActor.body.state, undefined);
assert.equal(conflictActor.body.code, 'operation_id_conflict');
const nonexistentIdAttempt = await submit(
  workerToken,
  envelope({
    actorId: workerUserId,
    deviceId: randomUUID(),
    localSequence: 1,
    operationId: randomUUID(),
  }),
);
assert.equal(nonexistentIdAttempt.response.status, 200);
assert.equal(nonexistentIdAttempt.body.kind, 'result');
assert.equal(
  ['state', 'result', 'actorId', 'payload'].some((key) => key in conflictActor.body),
  false,
  'cross-actor collision classification does not disclose the stored operation or result',
);
assert.equal(
  (
    await request(
      `/rest/v1/operations?shop_id=eq.${shopId}&operation_id=eq.${one.operationId}&select=operation_id`,
      { token: ownerToken },
    )
  ).body.length,
  1,
);
const identicalPayloadRows = await admin(
  `/rest/v1/operation_payloads?shop_id=eq.${shopId}&operation_id=eq.${one.operationId}&select=operation_id`,
  'GET',
);
const identicalDependencyRows = await admin(
  `/rest/v1/operation_dependencies?shop_id=eq.${shopId}&operation_id=eq.${one.operationId}&select=depends_on_operation_id`,
  'GET',
);
assert.equal(identicalPayloadRows.body.length, 1, 'ten-way same-ID submit stores one payload');
assert.equal(
  identicalDependencyRows.body.length,
  0,
  'dependency-free replay adds no dependency rows',
);

for (const outcome of ['rejected', 'needs_attention']) {
  const saved = await submit(
    ownerToken,
    envelope({
      localSequence: outcome === 'rejected' ? 2 : 3,
      payload: { outcome, resultCode: `probe_${outcome}` },
    }),
  );
  assert.equal(saved.body.state, outcome);
  const replay = await submit(
    ownerToken,
    envelope({
      operationId: saved.body.operationId,
      localSequence: outcome === 'rejected' ? 2 : 3,
      payload: { outcome, resultCode: `probe_${outcome}` },
    }),
  );
  assert.equal(replay.body.state, outcome);
  assert.equal(replay.body.replayed, true);
}

const missingParentId = randomUUID();
const child = envelope({
  localSequence: 4,
  dependencyIds: [missingParentId],
  payload: { label: 'deferred-child' },
});
const awaiting = await submit(ownerToken, child);
assert.equal(awaiting.body.state, 'awaiting_dependencies');
const parent = envelope({
  operationId: missingParentId,
  localSequence: 5,
  payload: { label: 'prerequisite' },
});
assert.equal((await submit(ownerToken, parent)).body.state, 'accepted');
const settled = await submit(ownerToken, child);
assert.equal(settled.body.state, 'accepted');

const failedParent = envelope({
  localSequence: 6,
  payload: { outcome: 'rejected', resultCode: 'probe_invalid' },
});
assert.equal((await submit(ownerToken, failedParent)).body.state, 'rejected');
const failedChild = envelope({
  localSequence: 7,
  dependencyIds: [failedParent.operationId],
  payload: {},
});
assert.equal((await submit(ownerToken, failedChild)).body.state, 'needs_attention');

const pendingId = randomUUID();
assert.equal(
  (
    await submit(
      ownerToken,
      envelope({ localSequence: 31, dependencyIds: [pendingId], payload: {} }),
    )
  ).body.state,
  'awaiting_dependencies',
);
const failedAndPending = envelope({
  localSequence: 32,
  dependencyIds: [failedParent.operationId, pendingId],
  payload: {},
});
const failedAndPendingResult = await submit(ownerToken, failedAndPending);
assert.equal(failedAndPendingResult.body.state, 'needs_attention');
assert.equal(failedAndPendingResult.body.code, 'dependency_failed', 'failed beats pending');
const failedAndPendingReplay = await submit(ownerToken, failedAndPending);
assert.equal(failedAndPendingReplay.body.state, 'needs_attention');
assert.equal(failedAndPendingReplay.body.code, 'dependency_failed');
assert.equal(
  failedAndPendingReplay.body.replayed,
  true,
  'terminal failed-dependency result is replayed',
);
const withoutReplayFlag = (result) => {
  const copy = { ...result };
  delete copy.replayed;
  return copy;
};
assert.deepEqual(
  withoutReplayFlag(failedAndPendingReplay.body),
  withoutReplayFlag(failedAndPendingResult.body),
);

// A bounded, branching acyclic causal graph must not be mistaken for a cycle.
const lattice = Array.from({ length: 40 }, () => randomUUID());
const latticeEnvelopes = lattice.map((operationId, index) =>
  envelope({
    operationId,
    localSequence: 70 + index,
    dependencyIds:
      index === 0 ? [] : [lattice[index - 1], ...(index > 1 ? [lattice[index - 2]] : [])],
    payload: { index },
  }),
);
for (const item of [...latticeEnvelopes].reverse()) await submit(ownerToken, item);
assert.equal((await submit(ownerToken, latticeEnvelopes[0])).body.state, 'accepted');
for (const item of latticeEnvelopes.slice(1)) {
  const settledLatticeNode = await submit(ownerToken, item);
  assert.notEqual(settledLatticeNode.body.code, 'dependency_cycle');
}

const cycleAId = randomUUID();
const cycleBId = randomUUID();
const cycleA = envelope({
  operationId: cycleAId,
  localSequence: 8,
  dependencyIds: [cycleBId],
  payload: {},
});
assert.equal((await submit(ownerToken, cycleA)).body.state, 'awaiting_dependencies');
const cycleB = envelope({
  operationId: cycleBId,
  localSequence: 9,
  dependencyIds: [cycleAId],
  payload: {},
});
assert.equal((await submit(ownerToken, cycleB)).body.code, 'dependency_cycle');
assert.equal(
  (await submit(ownerToken, cycleA)).body.code,
  'dependency_cycle',
  'cycle is found again on awaiting-operation resubmission',
);

const triadAId = randomUUID();
const triadBId = randomUUID();
const triadCId = randomUUID();
const triadA = envelope({ operationId: triadAId, localSequence: 40, dependencyIds: [triadBId] });
const triadB = envelope({ operationId: triadBId, localSequence: 41, dependencyIds: [triadCId] });
const triadC = envelope({ operationId: triadCId, localSequence: 42, dependencyIds: [triadAId] });
assert.equal((await submit(ownerToken, triadA)).body.state, 'awaiting_dependencies');
assert.equal((await submit(ownerToken, triadB)).body.state, 'awaiting_dependencies');
assert.equal((await submit(ownerToken, triadC)).body.code, 'dependency_cycle');

const unrelatedBId = randomUUID();
const unrelatedCId = randomUUID();
const unrelatedB = envelope({
  operationId: unrelatedBId,
  localSequence: 43,
  dependencyIds: [unrelatedCId],
});
const unrelatedC = envelope({
  operationId: unrelatedCId,
  localSequence: 44,
  dependencyIds: [unrelatedBId],
});
assert.equal((await submit(ownerToken, unrelatedB)).body.state, 'awaiting_dependencies');
assert.equal((await submit(ownerToken, unrelatedC)).body.code, 'dependency_cycle');
const unrelatedBSettled = await submit(ownerToken, unrelatedB);
assert.equal(unrelatedBSettled.body.code, 'dependency_cycle');
const dependsOnOldCycle = envelope({ localSequence: 45, dependencyIds: [unrelatedBId] });
assert.equal((await submit(ownerToken, dependsOnOldCycle)).body.state, 'needs_attention');
assert.equal((await submit(ownerToken, dependsOnOldCycle)).body.code, 'dependency_failed');

const reusedSequence = 10;
const sequenceFirst = envelope({ localSequence: reusedSequence, payload: {} });
assert.equal((await submit(ownerToken, sequenceFirst)).response.status, 200);
const sequenceSecond = envelope({ localSequence: reusedSequence, payload: {} });
const sequenceConflict = await submit(ownerToken, sequenceSecond);
assert.ok(sequenceConflict.response.status >= 400);
assert.equal(sequenceConflict.body.message, 'local_sequence_conflict');

const unsupportedTypeEnvelope = envelope({
  localSequence: 16,
  operationType: 'unknown.future',
  payload: {},
});
const unsupportedType = await submit(ownerToken, unsupportedTypeEnvelope);
assert.ok(unsupportedType.response.status >= 400);
assert.equal(unsupportedType.body.message, 'operation_type_mismatch');
const newerPayloadEnvelope = envelope({ localSequence: 16, payloadVersion: 2, payload: {} });
const newerPayload = await submit(ownerToken, newerPayloadEnvelope);
assert.ok(newerPayload.response.status >= 400);
assert.equal(newerPayload.body.message, 'payload_version_unsupported');
for (const invalidId of [unsupportedTypeEnvelope.operationId, newerPayloadEnvelope.operationId]) {
  const versionTypeRows = await request(
    `/rest/v1/operations?shop_id=eq.${shopId}&operation_id=eq.${invalidId}&select=operation_id`,
    { token: ownerToken },
  );
  assert.equal(
    versionTypeRows.body.length,
    0,
    'unknown and future payload requests are not persisted',
  );
}
const rollbackOperation = envelope({ localSequence: 16, payload: { failAfterClaim: true } });
const failedAfterClaim = await submit(ownerToken, rollbackOperation);
assert.ok(failedAfterClaim.response.status >= 400);
const rolledBackClaim = await request(
  `/rest/v1/operations?shop_id=eq.${shopId}&operation_id=eq.${rollbackOperation.operationId}&select=operation_id`,
  { token: ownerToken },
);
assert.equal(rolledBackClaim.body.length, 0, 'failure after claim rolls the operation row back');
const retriedAfterRollback = await submit(ownerToken, {
  ...rollbackOperation,
  payload: { label: 'retried-after-abort' },
});
assert.equal(
  retriedAfterRollback.body.state,
  'accepted',
  'a rolled-back claim leaves the same identity claimable',
);

const actorMismatchEnvelope = envelope({
  actorId: workerUserId,
  deviceId: randomUUID(),
  localSequence: 11,
  payload: {},
});
const actorMismatch = await submit(ownerToken, actorMismatchEnvelope);
assert.equal(actorMismatch.response.status, 403);
assert.equal(actorMismatch.body.message, 'actor_mismatch');
for (const table of [
  'operations',
  'devices',
  'operation_payloads',
  'operation_dependencies',
  'operation_conflicts',
]) {
  const rows = await admin(
    `/rest/v1/${table}?shop_id=eq.${shopId}&${table === 'devices' ? `id=eq.${actorMismatchEnvelope.deviceId}` : `operation_id=eq.${actorMismatchEnvelope.operationId}`}&select=*`,
    'GET',
  );
  assert.equal(rows.body.length, 0, `${table} has no side effects for actor mismatch`);
}
const workerOwn = await submit(
  workerToken,
  envelope({
    actorId: workerUserId,
    deviceId: workerDevice,
    localSequence: 1,
    payload: { label: 'worker-owned' },
  }),
);
assert.equal(workerOwn.body.state, 'accepted');
const anonymous = await request('/rest/v1/rpc/submit_system_probe', {
  method: 'POST',
  body: { p_envelope: one },
});
assert.ok(anonymous.response.status >= 400);
const directWrite = await request('/rest/v1/operations', {
  token: ownerToken,
  method: 'POST',
  body: { shop_id: shopId },
});
assert.ok(directWrite.response.status >= 400);

const ownerRows = await request(
  `/rest/v1/operations?shop_id=eq.${shopId}&select=operation_id,actor_user_id`,
  { token: ownerToken },
);
const workerRows = await request(
  `/rest/v1/operations?shop_id=eq.${shopId}&select=operation_id,actor_user_id`,
  { token: workerToken },
);
assert.ok(ownerRows.body.length >= workerRows.body.length);
assert.ok(workerRows.body.length > 0);
assert.ok(workerRows.body.every((row) => row.actor_user_id === workerUserId));
assert.ok(
  ownerRows.body.some((row) => row.operation_id === workerOwn.body.operationId),
  'Owner reads the known Worker operation',
);
assert.ok(
  workerRows.body.some((row) => row.operation_id === workerOwn.body.operationId),
  'Worker reads own operation',
);
const otherWorkerEmail = `operation-other-worker-${nonce}@example.test`;
const otherWorkerPassword = `Other-${randomUUID()}-Aa9!`;
const otherWorkerId = await createUser(otherWorkerEmail, otherWorkerPassword);
await insertMembership(shopId, otherWorkerId, 'worker');
const otherWorkerToken = await login(otherWorkerEmail, otherWorkerPassword);
const otherWorkerRows = await request(
  `/rest/v1/operations?shop_id=eq.${shopId}&operation_id=eq.${workerOwn.body.operationId}&select=operation_id`,
  { token: otherWorkerToken },
);
assert.equal(
  otherWorkerRows.body.length,
  0,
  'a different Worker cannot read the known Worker operation',
);
const hiddenPayloads = await request(
  `/rest/v1/operation_payloads?shop_id=eq.${shopId}&select=operation_id`,
  { token: ownerToken },
);
assert.ok(
  hiddenPayloads.response.status >= 400,
  'authenticated users cannot read operation payloads',
);
const outsiderRows = await request(
  `/rest/v1/operations?shop_id=eq.${shopId}&operation_id=eq.${one.operationId}&select=operation_id`,
  { token: anonKey },
);
assert.ok(outsiderRows.response.status >= 400, 'anonymous callers cannot query operation rows');

const foreignShopId = randomUUID();
await admin('/rest/v1/shops', 'POST', { id: foreignShopId, name: 'Synthetic operation shop' });
await insertMembership(foreignShopId, ownerUserId, 'owner');
const foreignWorkerEmail = `operation-foreign-${randomUUID()}@example.test`;
const foreignWorkerPassword = `Foreign-${randomUUID()}-Aa9!`;
const foreignWorkerId = await createUser(foreignWorkerEmail, foreignWorkerPassword);
await insertMembership(foreignShopId, foreignWorkerId, 'worker');
const foreignWorkerToken = await login(foreignWorkerEmail, foreignWorkerPassword);
const unauthorizedWrongTypeEnvelope = envelope({
  actorId: foreignWorkerId,
  deviceId: randomUUID(),
  localSequence: 48,
  operationType: 'unregistered.future',
  payload: {},
});
const unauthorizedWrongType = await submit(foreignWorkerToken, unauthorizedWrongTypeEnvelope);
assert.equal(unauthorizedWrongType.response.status, 403);
assert.equal(
  unauthorizedWrongType.body.message,
  'not_authorized',
  'membership authorization precedes expected-type validation',
);
assert.equal(
  ['operationId', 'state', 'result', 'actorId', 'payload'].some(
    (key) => key in unauthorizedWrongType.body,
  ),
  false,
  'generic denials contain no operation/result details',
);
const unauthorizedTypeRows = await admin(
  `/rest/v1/operations?shop_id=eq.${shopId}&operation_id=eq.${unauthorizedWrongTypeEnvelope.operationId}&select=operation_id`,
  'GET',
);
assert.equal(unauthorizedTypeRows.body.length, 0);
const foreignOpened = await rpc(ownerToken, 'open_shop_session', {
  p_session_id: randomUUID(),
  p_shop_id: foreignShopId,
});
assert.equal(foreignOpened.response.status, 200);
const foreignSessionId = Array.isArray(foreignOpened.body)
  ? foreignOpened.body[0].id
  : foreignOpened.body.id;
const foreignGraphId = randomUUID();
const foreignGraph = envelope({
  targetShopId: foreignShopId,
  targetSessionId: foreignSessionId,
  operationId: foreignGraphId,
  localSequence: 46,
  dependencyIds: [randomUUID()],
});
assert.equal((await submit(ownerToken, foreignGraph)).body.state, 'awaiting_dependencies');
const cannotSeeForeignGraph = envelope({ localSequence: 47, dependencyIds: [foreignGraphId] });
assert.equal(
  (await submit(ownerToken, cannotSeeForeignGraph)).body.state,
  'awaiting_dependencies',
  'another shop graph is missing in this shop',
);
const foreignWorkerGuess = await request(
  `/rest/v1/operations?shop_id=eq.${shopId}&operation_id=eq.${one.operationId}&select=operation_id`,
  { token: foreignWorkerToken },
);
assert.equal(foreignWorkerGuess.response.status, 200);
assert.equal(
  foreignWorkerGuess.body.length,
  0,
  'another shop Worker cannot oracle an operation ID',
);
const crossShopRead = await request(
  `/rest/v1/operations?shop_id=eq.${foreignShopId}&operation_id=eq.${one.operationId}&select=operation_id`,
  { token: ownerToken },
);
assert.equal(
  crossShopRead.body.length,
  0,
  'cross-shop operation ID lookup reveals no original-shop row',
);
const sameIdOtherShop = await submit(
  ownerToken,
  envelope({
    operationId: one.operationId,
    localSequence: 1,
    payload: { label: 'shop-scoped-identity' },
    targetShopId: foreignShopId,
    targetSessionId: foreignSessionId,
  }),
);
assert.equal(sameIdOtherShop.body.state, 'accepted', 'operation IDs are scoped by shop');
const unknownSessionOperation = envelope({
  localSequence: 14,
  payload: {},
  targetSessionId: randomUUID(),
});
const foreignSessionOperation = envelope({
  localSequence: 15,
  payload: {},
  targetSessionId: foreignSessionId,
});
const unknownSessionResult = await submit(ownerToken, unknownSessionOperation);
const foreignSessionResult = await submit(ownerToken, foreignSessionOperation);
assert.equal(unknownSessionResult.body.state, 'awaiting_dependencies');
assert.equal(unknownSessionResult.body.code, 'session_unresolved');
assert.equal(foreignSessionResult.body.state, 'awaiting_dependencies');
assert.equal(foreignSessionResult.body.code, 'session_unresolved');

const revokedEmail = `operation-revoked-${randomUUID()}@example.test`;
const revokedPassword = `Revoked-${randomUUID()}-Aa9!`;
const revokedId = await createUser(revokedEmail, revokedPassword);
await insertMembership(shopId, revokedId, 'worker');
const revokedToken = await login(revokedEmail, revokedPassword);
const revokedHistorical = await submit(
  revokedToken,
  envelope({ actorId: revokedId, localSequence: 60, payload: { historical: true } }),
);
assert.equal(revokedHistorical.body.state, 'accepted');
await admin(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${revokedId}&revoked_at=is.null`,
  'PATCH',
  { revoked_at: new Date().toISOString() },
);
const revokedRead = await request(`/rest/v1/operations?shop_id=eq.${shopId}&select=operation_id`, {
  token: revokedToken,
});
assert.equal(revokedRead.response.status, 200);
assert.equal(revokedRead.body.length, 0);
const revokedSubmit = await submit(
  revokedToken,
  envelope({ actorId: revokedId, localSequence: 12, payload: {} }),
);
assert.equal(revokedSubmit.response.status, 403);
assert.equal(revokedSubmit.body.message, 'not_authorized');
const revokedHistoricalRetry = await submit(
  revokedToken,
  envelope({
    operationId: revokedHistorical.body.operationId,
    actorId: revokedId,
    localSequence: 60,
    payload: { historical: true },
  }),
);
assert.equal(revokedHistoricalRetry.response.status, 200);
assert.equal(revokedHistoricalRetry.body.state, 'accepted');
assert.equal(revokedHistoricalRetry.body.replayed, true);
assert.deepEqual(
  { ...revokedHistoricalRetry.body, replayed: false },
  { ...revokedHistorical.body, replayed: false },
  'revoked actor receives only their own unchanged canonical terminal result',
);

const runtimeProbe = await request('/rest/v1/operation_types?code=eq.system.probe&select=code', {
  service: true,
  token: serviceKey,
});
assert.equal(runtimeProbe.response.status, 200);
assert.equal(runtimeProbe.body.length, 1, 'local test seed registers system.probe');
const pgProc = await request('/rest/v1/rpc/submit_system_probe', {
  token: ownerToken,
  method: 'POST',
  body: { p_envelope: envelope({ localSequence: 13, payload: {} }) },
});
assert.equal(pgProc.response.status, 200, 'test probe executes the installed private kernel');
const noGenericExecute = await request('/rest/v1/rpc/execute_operation', {
  token: ownerToken,
  method: 'POST',
  body: { p_type: 'system.probe', p_payload: {} },
});
assert.ok(noGenericExecute.response.status >= 400, 'no generic execute RPC exists');
console.log(
  'Local Supabase operation API checks passed, including 10-way READ COMMITTED same-ID concurrency.',
);
