import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';
import { isResumeRpc, withCurrentClosingAttempt } from './resume-shop-trading.mjs';

const local = localSupabaseEnvironment();
const url = requireLocalUrl(local.API_URL);
const anonKey = local.ANON_KEY;
const serviceKey = local.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');
const sql = (statement) =>
  execFileSync(
    'psql',
    [local.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    {
      encoding: 'utf8',
    },
  ).trim();

async function request(path, { token = anonKey, method = 'GET', body, service = false } = {}) {
  const key = service ? serviceKey : anonKey;
  const response = await fetch(`${url.replace(/\/$/, '')}${path}`, {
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
async function signIn(email, password) {
  const { response, body } = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(response.status, 200, `fixture sign-in failed for ${email}`);
  return body.access_token;
}
async function createUser(email, password) {
  const { response, body } = await request('/auth/v1/admin/users', {
    method: 'POST',
    service: true,
    token: serviceKey,
    body: { email, password, email_confirm: true },
  });
  assert.equal(
    response.status,
    200,
    `could not create local synthetic test user (${response.status})`,
  );
  return body.id;
}
async function rpc(token, name, args) {
  if (isResumeRpc(name)) args = withCurrentClosingAttempt(args, sql);
  return request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
}

const nonce = randomUUID();
const workerEmail = `session-worker-${nonce}@example.test`;
const ownerEmail = `session-owner-${nonce}@example.test`;
const outsiderEmail = `session-outsider-${nonce}@example.test`;
const password = `Local-${randomUUID()}-Aa9!`;
const workerId = await createUser(workerEmail, password);
const ownerId = await createUser(ownerEmail, password);
const outsiderId = await createUser(outsiderEmail, password);
const shopId = randomUUID();
const otherShopId = randomUUID();
const ownerShopId = randomUUID();
const { response: shopResponse } = await request('/rest/v1/shops', {
  service: true,
  token: serviceKey,
  method: 'POST',
  body: { id: shopId, name: `Synthetic Session API ${nonce}` },
});
assert.equal(shopResponse.status, 201, 'could not create isolated synthetic shop');
const { response: otherShopResponse } = await request('/rest/v1/shops', {
  service: true,
  token: serviceKey,
  method: 'POST',
  body: { id: otherShopId, name: `Synthetic Other Shop ${nonce}` },
});
assert.equal(otherShopResponse.status, 201, 'could not create isolated second synthetic shop');
const { response: ownerShopResponse } = await request('/rest/v1/shops', {
  service: true,
  token: serviceKey,
  method: 'POST',
  body: { id: ownerShopId, name: `Synthetic Owner Shop ${nonce}` },
});
assert.equal(ownerShopResponse.status, 201, 'could not create isolated Owner test shop');
for (const membership of [
  { shop_id: shopId, user_id: workerId, role: 'worker' },
  { shop_id: shopId, user_id: ownerId, role: 'owner' },
  { shop_id: otherShopId, user_id: outsiderId, role: 'worker' },
  { shop_id: ownerShopId, user_id: ownerId, role: 'owner' },
]) {
  const { response } = await request('/rest/v1/shop_memberships', {
    service: true,
    token: serviceKey,
    method: 'POST',
    body: membership,
  });
  assert.equal(response.status, 201, 'could not create synthetic membership');
}
const workerToken = await signIn(workerEmail, password);
const ownerToken = await signIn(ownerEmail, password);
const outsiderToken = await signIn(outsiderEmail, password);
const outsiderSessionId = randomUUID();
const outsiderOpen = await rpc(outsiderToken, 'open_shop_session', {
  p_session_id: outsiderSessionId,
  p_shop_id: otherShopId,
});
assert.equal(
  outsiderOpen.response.status,
  200,
  'separate active member can open a session in their own shop',
);
const foreignTransition = await rpc(workerToken, 'activate_shop_session', {
  p_session_id: outsiderSessionId,
});
const unknownTransition = await rpc(workerToken, 'activate_shop_session', {
  p_session_id: randomUUID(),
});
const publicError = ({ response, body }) => ({
  status: response.status,
  code: body.code,
  message: body.message,
});
assert.deepEqual(
  publicError(foreignTransition),
  publicError(unknownTransition),
  'foreign and unknown session transitions are externally identical',
);
assert.equal(foreignTransition.response.status, unknownTransition.response.status);
assert.equal(foreignTransition.body.code, 'P0002');
assert.equal(foreignTransition.body.message, 'session_not_found');
// Caller-generated session IDs intentionally remain globally unique. An existing foreign UUID
// cannot behave like a fresh insertable UUID without redesigning session identity; UUID
// unpredictability mitigates guessing. Lifecycle RPCs still conceal foreign sessions as
// session_not_found once addressed. The open RPC returns the same generic session_not_found
// for a foreign existing UUID rather than returning owner/session data; a fresh UUID can open.
const foreignIdOpen = await rpc(workerToken, 'open_shop_session', {
  p_session_id: outsiderSessionId,
  p_shop_id: shopId,
});
assert.equal(foreignIdOpen.response.status, 500);
assert.equal(foreignIdOpen.body.code, 'P0002');
assert.equal(foreignIdOpen.body.message, 'session_not_found');
assert.doesNotMatch(JSON.stringify(foreignIdOpen.body), new RegExp(otherShopId, 'i'));

const sessionIds = Array.from({ length: 10 }, () => randomUUID());
const openings = await Promise.all(
  sessionIds.map((p_session_id) =>
    rpc(workerToken, 'open_shop_session', { p_session_id, p_shop_id: shopId }),
  ),
);
const successes = openings.filter(({ response }) => response.ok);
assert.equal(successes.length, 1, 'exactly one parallel open should win');
for (const item of openings.filter(({ response }) => !response.ok)) {
  assert.match(
    JSON.stringify(item.body),
    /session_already_open/,
    'losing open reports stable session_already_open',
  );
}
const opened = Array.isArray(successes[0].body) ? successes[0].body[0] : successes[0].body;
assert.equal(opened.state, 'open');
assert.equal(
  typeof opened.session_ordinal,
  'number',
  'new session receives its server-owned ordinal',
);
assert.equal(
  opened.session_order_basis,
  'allocated',
  'new session records allocated order provenance',
);
const sessionId = opened.id;
const actorConflict = await rpc(ownerToken, 'open_shop_session', {
  p_session_id: sessionId,
  p_shop_id: shopId,
});
assert.ok(
  actorConflict.response.status >= 400,
  'same ID from a different actor does not replay the Worker session',
);
assert.match(
  JSON.stringify(actorConflict.body),
  /session_not_found|session_already_open/,
  'conflicting open does not leak session details',
);

const workerRead = await request(
  `/rest/v1/shop_sessions?id=eq.${sessionId}&select=id,state,business_date`,
  { token: workerToken },
);
assert.equal(workerRead.response.status, 200);
assert.equal(workerRead.body.length, 1);
const ownerHistory = await request(
  `/rest/v1/shop_session_state_history?session_id=eq.${sessionId}&select=seq,to_state,actor_role&order=seq`,
  { token: ownerToken },
);
assert.equal(ownerHistory.response.status, 200);
assert.equal(ownerHistory.body[0].actor_role, 'worker');
const outsiderRead = await request(`/rest/v1/shop_sessions?id=eq.${sessionId}&select=id`, {
  token: outsiderToken,
});
assert.equal(outsiderRead.response.status, 200);
assert.equal(
  outsiderRead.body.length,
  0,
  'member of a different shop cannot read this shop session',
);
const ownOtherShopRead = await request(
  `/rest/v1/shop_sessions?id=eq.${outsiderSessionId}&select=id`,
  { token: outsiderToken },
);
assert.equal(ownOtherShopRead.body.length, 1, 'other shop member can read their own shop session');
const directHistoryInsert = await request('/rest/v1/shop_session_state_history', {
  token: workerToken,
  method: 'POST',
  body: {
    session_id: sessionId,
    shop_id: shopId,
    seq: 2,
    from_state: 'open',
    to_state: 'active',
    changed_by: workerId,
    actor_role: 'worker',
  },
});
assert.ok(directHistoryInsert.response.status >= 400, 'direct history insertion is denied');
const directMutation = await request(`/rest/v1/shop_sessions?id=eq.${sessionId}`, {
  token: workerToken,
  method: 'PATCH',
  body: { state: 'active' },
});
assert.ok(directMutation.response.status >= 400, 'direct session mutation is denied');

for (const [name, args] of [
  ['activate_shop_session', { p_session_id: sessionId }],
  ['begin_shop_closing', { p_session_id: sessionId }],
]) {
  const { response, body } = await rpc(workerToken, name, args);
  assert.equal(response.status, 200, `${name} failed: ${JSON.stringify(body)}`);
}
const workerResume = await rpc(workerToken, 'resume_shop_trading', { p_session_id: sessionId });
assert.equal(workerResume.response.status, 403, 'same-shop Worker cannot resume a legacy session');
assert.equal(workerResume.body.message, 'not_authorized');
assert.deepEqual(
  (await request(`/rest/v1/shop_sessions?id=eq.${sessionId}&select=state`, { token: ownerToken }))
    .body,
  [{ state: 'closing' }],
  'denied Worker resume leaves the session CLOSING',
);
assert.equal(
  sql(`select count(*) from public.shop_session_state_history where session_id='${sessionId}'`),
  '3',
  'denied Worker resume writes no state history',
);
const ownerResume = await rpc(ownerToken, 'resume_shop_trading', { p_session_id: sessionId });
assert.equal(ownerResume.response.status, 200, 'same-shop Owner resumes the legacy session');
for (const [name, args] of [
  ['begin_shop_closing', { p_session_id: sessionId }],
  ['close_shop_session', { p_session_id: sessionId }],
]) {
  const { response, body } = await rpc(workerToken, name, args);
  assert.equal(response.status, 200, `${name} failed: ${JSON.stringify(body)}`);
}
const restoredToken = await signIn(workerEmail, password);
const restoredRead = await request(
  `/rest/v1/shop_session_state_history?session_id=eq.${sessionId}&select=seq&order=seq`,
  { token: restoredToken },
);
assert.equal(restoredRead.response.status, 200);
assert.equal(
  restoredRead.body.length,
  6,
  'session history remains readable after auth restoration',
);
const nextSessionId = randomUUID();
const nextOpen = await rpc(workerToken, 'open_shop_session', {
  p_session_id: nextSessionId,
  p_shop_id: shopId,
});
assert.equal(nextOpen.response.status, 200, JSON.stringify(nextOpen.body));
const nextSession = Array.isArray(nextOpen.body) ? nextOpen.body[0] : nextOpen.body;
assert.ok(
  nextSession.session_ordinal > opened.session_ordinal,
  'next committed session receives a strictly greater canonical ordinal',
);
for (const [name, args] of [
  ['activate_shop_session', { p_session_id: nextSessionId }],
  ['begin_shop_closing', { p_session_id: nextSessionId }],
  ['close_shop_session', { p_session_id: nextSessionId }],
]) {
  const transition = await rpc(workerToken, name, args);
  assert.equal(
    transition.response.status,
    200,
    `${name} failed: ${JSON.stringify(transition.body)}`,
  );
}

const workerLiveSessionId = randomUUID();
for (const [name, args] of [
  ['open_shop_session', { p_session_id: workerLiveSessionId, p_shop_id: shopId }],
  ['activate_shop_session', { p_session_id: workerLiveSessionId }],
]) {
  const result = await rpc(workerToken, name, args);
  assert.equal(result.response.status, 200, `could not prepare legal revoked transition (${name})`);
}
const liveBeforeRevoke = await request(
  `/rest/v1/shop_sessions?id=eq.${workerLiveSessionId}&select=state`,
  { token: workerToken },
);
assert.equal(
  liveBeforeRevoke.body[0].state,
  'active',
  'revoked transition would otherwise be legal',
);
const revoke = await request(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${workerId}&revoked_at=is.null`,
  {
    service: true,
    token: serviceKey,
    method: 'PATCH',
    body: { revoked_at: new Date().toISOString() },
  },
);
assert.equal(revoke.response.status, 200);
const revokedRead = await request(`/rest/v1/shop_sessions?id=eq.${workerLiveSessionId}&select=id`, {
  token: restoredToken,
});
assert.equal(revokedRead.response.status, 200);
assert.equal(revokedRead.body.length, 0, 'revoked member immediately loses session read access');
const revokedTransition = await rpc(restoredToken, 'begin_shop_closing', {
  p_session_id: workerLiveSessionId,
});
assert.equal(
  revokedTransition.response.status,
  403,
  'revoked Worker lifecycle request is HTTP 403',
);
assert.equal(revokedTransition.body.code, '42501');
assert.equal(revokedTransition.body.message, 'not_authorized');

const ownerLiveSessionId = randomUUID();
for (const [name, args] of [
  ['open_shop_session', { p_session_id: ownerLiveSessionId, p_shop_id: ownerShopId }],
  ['activate_shop_session', { p_session_id: ownerLiveSessionId }],
]) {
  const result = await rpc(ownerToken, name, args);
  assert.equal(
    result.response.status,
    200,
    `could not prepare legal revoked Owner transition (${name})`,
  );
}
const revokeOwner = await request(
  `/rest/v1/shop_memberships?shop_id=eq.${ownerShopId}&user_id=eq.${ownerId}&revoked_at=is.null`,
  {
    service: true,
    token: serviceKey,
    method: 'PATCH',
    body: { revoked_at: new Date().toISOString() },
  },
);
assert.equal(revokeOwner.response.status, 200);
const revokedOwnerTransition = await rpc(ownerToken, 'begin_shop_closing', {
  p_session_id: ownerLiveSessionId,
});
assert.equal(revokedOwnerTransition.response.status, 403);
assert.equal(revokedOwnerTransition.body.code, '42501');
assert.equal(revokedOwnerTransition.body.message, 'not_authorized');

for (const name of ['activate_shop_session', 'begin_shop_closing']) {
  const prepared = await rpc(outsiderToken, name, { p_session_id: outsiderSessionId });
  assert.equal(
    prepared.response.status,
    200,
    `could not prepare wrong-shop resume fixture (${name})`,
  );
}
const foreignHistoryBeforeDenial = sql(
  `select count(*) from public.shop_session_state_history where session_id='${outsiderSessionId}'`,
);
const deniedForeignOwnerResume = await rpc(ownerToken, 'resume_shop_trading', {
  p_session_id: outsiderSessionId,
});
assert.ok(deniedForeignOwnerResume.response.status >= 400, 'Owner from another shop cannot resume');
// Either frozen denial is acceptable here: the wrapper preserves the existing
// anti-enumeration boundary between foreign-shop and unknown session IDs.
assert.match(deniedForeignOwnerResume.body.message, /not_authorized|session_not_found/);
assert.equal(
  sql(`select state from public.shop_sessions where id='${outsiderSessionId}'`),
  'closing',
  'wrong-shop Owner denial leaves the session unchanged',
);
assert.equal(
  sql(
    `select count(*) from public.shop_session_state_history where session_id='${outsiderSessionId}'`,
  ),
  foreignHistoryBeforeDenial,
  'wrong-shop Owner denial writes no state history',
);
assert.equal(
  sql(
    `select count(*) from public.shop_session_state_history where session_id='${outsiderSessionId}'`,
  ),
  '3',
  'wrong-shop Owner denial writes no history',
);

// The session ordinal counter is transactional. A rolled-back open leaves no
// committed session, and the tentative ordinal may be assigned to the next one.
await rpc(outsiderToken, 'close_shop_session', { p_session_id: outsiderSessionId });
const rolledBackSessionId = randomUUID();
const tentativeOrdinal = Number(
  execFileSync(
    'psql',
    [
      local.DB_URL,
      '-X',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `begin; set local role authenticated; select set_config('request.jwt.claim.sub','${outsiderId}',true); select set_config('request.jwt.claims','{"sub":"${outsiderId}","role":"authenticated","aud":"authenticated"}',true); select (public.open_shop_session('${rolledBackSessionId}','${otherShopId}')).session_ordinal; rollback;`,
    ],
    { encoding: 'utf8' },
  )
    .trim()
    .split(/\r?\n/)
    .at(-2),
);
const noRolledBackSession = await request(
  `/rest/v1/shop_sessions?id=eq.${rolledBackSessionId}&select=id`,
  { service: true, token: serviceKey },
);
assert.equal(noRolledBackSession.body.length, 0, 'rollback leaves no committed session fact');
const committedAfterRollbackId = randomUUID();
const committedAfterRollbackResponse = await rpc(outsiderToken, 'open_shop_session', {
  p_session_id: committedAfterRollbackId,
  p_shop_id: otherShopId,
});
assert.equal(
  committedAfterRollbackResponse.response.status,
  200,
  JSON.stringify(committedAfterRollbackResponse.body),
);
const committedAfterRollback = Array.isArray(committedAfterRollbackResponse.body)
  ? committedAfterRollbackResponse.body[0]
  : committedAfterRollbackResponse.body;
assert.equal(
  committedAfterRollback.session_ordinal,
  tentativeOrdinal,
  'next committed session may take the rolled-back tentative ordinal',
);
await rpc(outsiderToken, 'activate_shop_session', { p_session_id: committedAfterRollbackId });
await rpc(outsiderToken, 'begin_shop_closing', { p_session_id: committedAfterRollbackId });
await rpc(outsiderToken, 'close_shop_session', { p_session_id: committedAfterRollbackId });
const anonCall = await rpc(anonKey, 'open_shop_session', {
  p_session_id: randomUUID(),
  p_shop_id: shopId,
});
assert.ok(anonCall.response.status >= 400, 'anonymous lifecycle call is denied');

console.log(
  'Local Supabase session API checks passed, including ten-way parallel open and revoked access.',
);
