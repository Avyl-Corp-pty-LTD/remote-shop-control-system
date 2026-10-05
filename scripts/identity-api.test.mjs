import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const local = localSupabaseEnvironment();
const url = requireLocalUrl(local.API_URL);
const anonKey = local.ANON_KEY;
assert.throws(
  () => requireLocalUrl('https://production.example.supabase.co'),
  /Refusing provisioning/,
);
assert.ok(anonKey, 'local anon key is required');

async function request(path, { token = anonKey, method = 'GET', body } = {}) {
  return fetch(`${url.replace(/\/$/, '')}${path}`, {
    method,
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method === 'POST' || method === 'PATCH' || method === 'DELETE'
        ? { Prefer: 'return=representation' }
        : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function signIn(email, password) {
  const response = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  const payload = await response.json();
  assert.equal(
    response.status,
    200,
    `fixture sign-in failed for ${email}: ${payload.msg || payload.message || payload.error_description || response.status}`,
  );
  return payload.access_token;
}

const authSettingsResponse = await request('/auth/v1/settings');
assert.equal(authSettingsResponse.status, 200);
const authSettings = await authSettingsResponse.json();
assert.equal(authSettings.disable_signup, true, 'local Auth configuration disables public signup');

const ownerToken = await signIn('owner@example.test', process.env.DEV_OWNER_PASSWORD);
const workerToken = await signIn('worker@example.test', process.env.DEV_WORKER_PASSWORD);

const disabledSignup = await request('/auth/v1/signup', {
  method: 'POST',
  body: { email: `public-${randomUUID()}@example.test`, password: 'not-a-real-password' },
});
const signupBody = await disabledSignup.json().catch(() => ({}));
assert.ok(
  disabledSignup.status >= 400 ||
    (!signupBody.access_token && !signupBody.id && !signupBody.user?.id),
  `public signup must be disabled (response status ${disabledSignup.status}, user id ${Boolean(signupBody.id || signupBody.user?.id)}, session ${Boolean(signupBody.access_token)})`,
);

const ownerShops = await request('/rest/v1/shops?select=id,name', { token: ownerToken });
assert.equal(ownerShops.status, 200);
assert.equal((await ownerShops.json()).length, 1, 'owner reads their active shop');

const workerShops = await request('/rest/v1/shops?select=id,name', { token: workerToken });
assert.equal(workerShops.status, 200);
assert.equal((await workerShops.json()).length, 1, 'worker reads their active shop');

const ownerMemberships = await request('/rest/v1/shop_memberships?select=id,role,user_id,shop_id', {
  token: ownerToken,
});
assert.equal(ownerMemberships.status, 200);
const ownerRows = await ownerMemberships.json();
assert.equal(ownerRows.length, 2, 'owner sees team membership rows');
const ownerMembership = ownerRows.find((row) => row.role === 'owner');

const workerMemberships = await request('/rest/v1/shop_memberships?select=id,role,user_id', {
  token: workerToken,
});
assert.equal(workerMemberships.status, 200);
const workerRows = await workerMemberships.json();
assert.equal(workerRows.length, 1, 'worker sees only own membership');
assert.equal(workerRows[0].role, 'worker');

const attemptedUpdate = await request(`/rest/v1/shop_memberships?id=eq.${workerRows[0].id}`, {
  token: workerToken,
  method: 'PATCH',
  body: { role: 'owner' },
});
assert.ok(attemptedUpdate.status >= 400, 'authenticated clients cannot update memberships');

const attemptedInsert = await request('/rest/v1/shop_memberships', {
  token: workerToken,
  method: 'POST',
  body: { shop_id: ownerRows[0].shop_id, user_id: workerRows[0].user_id, role: 'owner' },
});
assert.ok(attemptedInsert.status >= 400, 'worker cannot insert an Owner membership');

const attemptedDelete = await request(`/rest/v1/shop_memberships?id=eq.${workerRows[0].id}`, {
  token: workerToken,
  method: 'DELETE',
});
assert.ok(attemptedDelete.status >= 400, 'worker cannot delete membership history');

const attemptedOwnerUpdate = await request(
  `/rest/v1/shop_memberships?id=eq.${ownerMembership.id}`,
  {
    token: workerToken,
    method: 'PATCH',
    body: { role: 'worker' },
  },
);
assert.ok(attemptedOwnerUpdate.status >= 400, 'worker cannot update another membership');

const attemptedOwnerDelete = await request(
  `/rest/v1/shop_memberships?id=eq.${ownerMembership.id}`,
  {
    token: workerToken,
    method: 'DELETE',
  },
);
assert.ok(attemptedOwnerDelete.status >= 400, 'worker cannot revoke another membership');

const ownerAttemptedUpdate = await request(`/rest/v1/shop_memberships?id=eq.${ownerRows[0].id}`, {
  token: ownerToken,
  method: 'PATCH',
  body: { role: 'worker' },
});
assert.ok(ownerAttemptedUpdate.status >= 400, 'Owner has no direct browser membership write path');

const anonymousRead = await request('/rest/v1/shops?select=id');
assert.ok(anonymousRead.status >= 400, 'anonymous clients cannot read shops');

console.log(
  'Local Supabase identity API checks passed (signup, role-scoped reads, provisioning guard, and denied writes).',
);
