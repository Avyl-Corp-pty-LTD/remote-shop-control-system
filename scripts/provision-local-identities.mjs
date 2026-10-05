import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const local = localSupabaseEnvironment();
const url = requireLocalUrl(local.API_URL);
const serviceKey = local.SERVICE_ROLE_KEY;
const ownerPassword = process.env.DEV_OWNER_PASSWORD;
const workerPassword = process.env.DEV_WORKER_PASSWORD;
if (!serviceKey)
  throw new Error('Local Supabase service credential was not found. Start the local stack first.');
if (!ownerPassword || ownerPassword.length < 10 || !workerPassword || workerPassword.length < 10) {
  throw new Error(
    'Set DEV_OWNER_PASSWORD and DEV_WORKER_PASSWORD to local-only passwords of at least 10 characters.',
  );
}

const shopId = '00000000-0000-4000-8000-000000000001';
const accounts = [
  {
    email: 'owner@example.test',
    password: ownerPassword,
    role: 'owner',
    displayName: 'Fictional Local Owner',
  },
  {
    email: 'worker@example.test',
    password: workerPassword,
    role: 'worker',
    displayName: 'Fictional Local Worker',
  },
];

async function admin(path, options = {}) {
  const response = await fetch(`${url.replace(/\/$/, '')}/auth/v1${path}`, {
    ...options,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(
      `Local Auth administration failed (${response.status}): ${body?.msg || body?.message || 'request failed'}`,
    );
  return body;
}

async function ensureUser(account) {
  const users = await admin('/admin/users?page=1&per_page=1000');
  const existing = users.users.find((user) => user.email === account.email);
  if (existing) {
    return admin(`/admin/users/${existing.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        password: account.password,
        email_confirm: true,
        user_metadata: { display_name: account.displayName },
      }),
    });
  }
  return admin('/admin/users', {
    method: 'POST',
    body: JSON.stringify({
      email: account.email,
      password: account.password,
      email_confirm: true,
      user_metadata: { display_name: account.displayName },
    }),
  });
}

async function ensureMembership(userId, role) {
  const endpoint = `${url.replace(/\/$/, '')}/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${userId}&revoked_at=is.null&select=id,role`;
  const response = await fetch(endpoint, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
  });
  if (!response.ok) throw new Error(`Could not inspect local membership (${response.status}).`);
  const active = await response.json();
  if (active.length) {
    if (active[0].role !== role)
      throw new Error(
        `Existing active membership for ${role} fixture has an unexpected role; revoke it explicitly before reprovisioning.`,
      );
    return;
  }
  const inserted = await fetch(`${url.replace(/\/$/, '')}/rest/v1/shop_memberships`, {
    method: 'POST',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({ shop_id: shopId, user_id: userId, role }),
  });
  if (!inserted.ok)
    throw new Error(`Could not provision local ${role} membership (${inserted.status}).`);
}

for (const account of accounts) {
  const user = await ensureUser(account);
  await ensureMembership(user.id, account.role);
  console.log(`Provisioned fictional local ${account.role} account ${account.email}.`);
}
