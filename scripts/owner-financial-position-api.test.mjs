import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { ownerFinancialPositionV1Schema } from '../packages/sync-contracts/src/owner-financial-position.ts';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';
import { requireDisposableE2ETarget } from '../tests/e2e/support/disposable-target.ts';

const env = localSupabaseEnvironment();
const target = requireDisposableE2ETarget();
// Every request goes to the live-verified disposable target, never to a separately read URL.
const base = target.apiUrl.replace(/\/$/u, '');
const id = randomUUID;
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(
  new Date(),
);

async function request(
  path,
  { token = target.anonKey, service = false, method = 'GET', body } = {},
) {
  const key = service ? target.serviceRoleKey : target.anonKey;
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method === 'GET' ? {} : { Prefer: 'return=representation' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, value: await response.json().catch(() => null) };
}

const admin = (path, method, body) =>
  request(path, { method, body, service: true, token: target.serviceRoleKey });
const rpc = async (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
async function createUser(prefix) {
  const email = `${prefix}-${id()}@example.test`;
  const password = `Sprint4E-${id()}-Aa9!`;
  const made = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(made.response.status, 200, 'test user created on the verified 4E Auth service');
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(
    login.response.status,
    200,
    'test user authenticated on the verified 4E Auth service',
  );
  return { id: made.value.id, email, password, token: login.value.access_token };
}

function syntheticSaId() {
  const digits = `800101${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}0${Math.floor(Math.random() * 10)}`;
  let sum = 0;
  for (let index = 0; index < 12; index += 1) {
    let digit = Number(digits[index]);
    if ((index + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

const [owner, worker, otherOwner, revokedOwner] = await Promise.all([
  createUser('s4e-owner'),
  createUser('s4e-worker'),
  createUser('s4e-other-owner'),
  createUser('s4e-revoked-owner'),
]);
const shopId = id();
const otherShopId = id();
const sessionId = id();
const ownerDevice = id();
const workerDevice = id();
const productId = id();
const priceId = id();
const customerId = id();
const memberships = new Map();

for (const shop of [
  { id: shopId, name: `Sprint 4E ${id().slice(0, 8)}` },
  { id: otherShopId, name: `Sprint 4E other ${id().slice(0, 8)}` },
]) {
  const result = await admin('/rest/v1/shops', 'POST', shop);
  assert.equal(result.response.status, 201, 'test shop inserted in the verified 4E database');
}
for (const [user, shop, role] of [
  [owner, shopId, 'owner'],
  [worker, shopId, 'worker'],
  [revokedOwner, shopId, 'owner'],
  [otherOwner, otherShopId, 'owner'],
]) {
  const result = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shop,
    user_id: user.id,
    role,
  });
  assert.equal(result.response.status, 201, 'test membership inserted in the verified 4E database');
  if (user === owner || user === worker || user === revokedOwner)
    memberships.set(user.id, result.value[0].id);
}

for (const [name, args] of [
  ['set_credit_policy', { p_shop_id: shopId, p_request_id: id(), p_default_limit_cents: '20000' }],
  ['open_shop_session', { p_shop_id: shopId, p_session_id: sessionId }],
  ['activate_shop_session', { p_session_id: sessionId }],
  [
    'create_product',
    {
      p_product_id: productId,
      p_shop_id: shopId,
      p_name: '4E integration soap',
      p_kind: 'physical',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: priceId,
      p_price_cents: '3000',
    },
  ],
]) {
  const result = await rpc(owner.token, name, args);
  assert.equal(result.response.status, 200, `${name} via the verified 4E API`);
}

const opening = await rpc(owner.token, 'inventory_opening_balance', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: id(),
    operationType: 'inventory.opening_balance',
    payloadVersion: 1,
    shopId,
    actorId: owner.id,
    deviceId: ownerDevice,
    localSequence: 1,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      openingId: id(),
      lines: [{ lineId: id(), productId, quantityThousandths: '10000' }],
    },
  },
});
assert.equal(
  opening.response.status,
  200,
  'canonical inventory opening writer accepted the fixture',
);

const registered = await rpc(owner.token, 'register_customer', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_name: 'Integration',
  p_surname: 'Customer',
  p_phone: '0821234567',
  p_id_number: syntheticSaId(),
  p_identity_inspected: true,
});
assert.equal(
  registered.response.status,
  200,
  'canonical customer registration accepted the fixture',
);
const creditAccess = await rpc(owner.token, 'set_customer_credit_access', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_request_id: id(),
  p_credit_enabled: true,
  p_limit_cents: '10000',
  p_expected_version: 1,
});
assert.equal(
  creditAccess.response.status,
  200,
  'canonical credit-access writer accepted the fixture',
);

const reservation = await rpc(worker.token, 'reserve_credit_sale_operation', {
  p_shop_id: shopId,
  p_reservation_request_id: id(),
  p_operation_type: 'sale.create',
  p_payload_version: 3,
});
assert.equal(reservation.response.status, 200, 'credit sale operation reserved by the Worker');
assert.equal(reservation.value.kind, 'reserved');
const sale = await rpc(worker.token, 'create_sale', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: reservation.value.operationId,
    operationType: 'sale.create',
    payloadVersion: 3,
    shopId,
    actorId: worker.id,
    actorMembershipId: memberships.get(worker.id),
    deviceId: workerDevice,
    localSequence: 1,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      saleId: id(),
      customerId,
      lines: [
        {
          lineId: id(),
          productId,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId,
          expectedLineTotalCents: '3000',
        },
      ],
      payments: [
        { paymentId: id(), method: 'cash', amountCents: '1800' },
        { paymentId: id(), method: 'credit', amountCents: '1200' },
      ],
    },
  },
});
assert.equal(sale.response.status, 200, 'canonical mixed-tender sale writer accepted the fixture');
assert.equal(sale.value.state, 'accepted');

async function readPosition(token, targetShop = shopId, asOf = date) {
  return request('/rest/v1/rpc/owner_financial_position_v1', {
    token,
    method: 'POST',
    body: { p_shop_id: targetShop, p_as_of_business_date: asOf },
  });
}
const allowed = await readPosition(owner.token);
assert.equal(allowed.response.status, 200, 'Owner can read the live 4C reader through the 4E API');
const report = ownerFinancialPositionV1Schema.parse(allowed.value);
assert.equal(report.shopId, shopId);
assert.equal(report.cash.recordedReceiptsCents, '1800');
assert.equal(report.cash.physicalCashOnHandCents, null);
assert.equal(report.customerReceivables.outstandingCents, '1200');
assert.equal(report.inventory.classification, 'UNAVAILABLE');
assert.equal(report.inventory.carryingValueCents, null);
assert.equal(report.recordedObligations.classification, 'UNAVAILABLE');
assert.equal(report.recordedObligations.totalCents, null);

for (const [label, token, wrongShop] of [
  ['Worker', worker.token, shopId],
  ['cross-shop Owner', otherOwner.token, shopId],
]) {
  const denied = await readPosition(token, wrongShop);
  assert.equal(denied.response.status, 403, `${label} denied by the live reader`);
  assert.equal(denied.value.code, '42501');
}
const revokedAt = new Date().toISOString();
const revoke = await admin(
  `/rest/v1/shop_memberships?id=eq.${memberships.get(revokedOwner.id)}`,
  'PATCH',
  { revoked_at: revokedAt },
);
assert.equal(revoke.response.status, 200);
const revoked = await readPosition(revokedOwner.token);
assert.equal(revoked.response.status, 403, 'revoked Owner denied by the live reader');
assert.equal(revoked.value.code, '42501');

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: owner.id, role: 'authenticated', aud: 'authenticated', iat: now - 3600, exp: now - 60 })}`;
const expired = `${unsigned}.${createHmac('sha256', env.JWT_SECRET).update(unsigned).digest('base64url')}`;
const expiredResult = await readPosition(expired);
assert.equal(
  expiredResult.response.status,
  401,
  'expired Owner session rejected by live Auth/PostgREST',
);

process.stdout.write(
  JSON.stringify({
    targetProject: env.E2E_PROJECT_ID,
    targetApiOrigin: new URL(base).origin,
    reader: 'owner_financial_position_v1',
    owner: 'allowed',
    worker: 'denied',
    crossShopOwner: 'denied',
    revokedOwner: 'denied',
    expiredSession: '401',
    cashReceiptsCents: report.cash.recordedReceiptsCents,
    customerReceivablesCents: report.customerReceivables.outstandingCents,
    unknownInventory: report.inventory.classification,
    obligations: report.recordedObligations.classification,
    sharedDatabaseFallback: false,
  }),
);
