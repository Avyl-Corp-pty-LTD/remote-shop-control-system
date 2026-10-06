import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const local = localSupabaseEnvironment();
const url = requireLocalUrl(local.API_URL);
const anonKey = local.ANON_KEY;
const serviceKey = local.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');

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
async function createUser(email, password) {
  const { response, body } = await request('/auth/v1/admin/users', {
    service: true,
    token: serviceKey,
    method: 'POST',
    body: { email, password, email_confirm: true },
  });
  assert.equal(response.status, 200, `failed to create synthetic test user (${response.status})`);
  return body.id;
}
async function signIn(email, password) {
  const { response, body } = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(response.status, 200);
  return body.access_token;
}
async function adminInsert(path, body) {
  const { response, body: result } = await request(path, {
    service: true,
    token: serviceKey,
    method: 'POST',
    body,
  });
  assert.equal(
    response.status,
    201,
    `local fixture insert failed (${response.status}): ${JSON.stringify(result)}`,
  );
  return result;
}
async function rpc(token, name, args) {
  return request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
}
async function product(
  ownerToken,
  shopId,
  name,
  kind = 'physical',
  unit = 'each',
  mode = 'fixed',
  price = 1200,
) {
  return rpc(ownerToken, 'create_product', {
    p_product_id: randomUUID(),
    p_shop_id: shopId,
    p_name: name,
    p_kind: kind,
    p_unit_code: unit,
    p_pricing_mode: mode,
    p_price_id: mode === 'fixed' ? randomUUID() : null,
    p_price_cents: mode === 'fixed' ? price : null,
  });
}

const nonce = randomUUID();
const ownerPassword = `Owner-${randomUUID()}-Aa9!`;
const workerPassword = `Worker-${randomUUID()}-Aa9!`;
const ownerEmail = `cat-owner-${nonce}@example.test`;
const workerEmail = `cat-worker-${nonce}@example.test`;
const outsiderEmail = `cat-outsider-${nonce}@example.test`;
const ownerId = await createUser(ownerEmail, ownerPassword);
const workerId = await createUser(workerEmail, workerPassword);
const outsiderPassword = `Out-${randomUUID()}-Aa9!`;
const outsiderId = await createUser(outsiderEmail, outsiderPassword);
const shopId = randomUUID();
const otherShopId = randomUUID();
await adminInsert('/rest/v1/shops', { id: shopId, name: `Synthetic Catalogue ${nonce}` });
await adminInsert('/rest/v1/shops', {
  id: otherShopId,
  name: `Synthetic Other Catalogue ${nonce}`,
});
for (const membership of [
  { shop_id: shopId, user_id: ownerId, role: 'owner' },
  { shop_id: shopId, user_id: workerId, role: 'worker' },
  { shop_id: otherShopId, user_id: outsiderId, role: 'worker' },
])
  await adminInsert('/rest/v1/shop_memberships', membership);
const ownerToken = await signIn(ownerEmail, ownerPassword);
const workerToken = await signIn(workerEmail, workerPassword);
const outsiderToken = await signIn(outsiderEmail, outsiderPassword);
const revokedOwnerEmail = `cat-revoked-owner-${nonce}@example.test`;
const revokedOwnerPassword = `Revoked-${randomUUID()}-Aa9!`;
const revokedOwnerId = await createUser(revokedOwnerEmail, revokedOwnerPassword);
const revokedOwnerToken = await signIn(revokedOwnerEmail, revokedOwnerPassword);
await adminInsert('/rest/v1/shop_memberships', {
  shop_id: shopId,
  user_id: revokedOwnerId,
  role: 'owner',
});
const revokedMembership = await request(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${revokedOwnerId}&revoked_at=is.null`,
  {
    service: true,
    token: serviceKey,
    method: 'PATCH',
    body: { revoked_at: new Date().toISOString() },
  },
);
assert.equal(revokedMembership.response.status, 200);

const physicalId = randomUUID();
const initialPriceId = randomUUID();
const created = await rpc(ownerToken, 'create_product', {
  p_product_id: physicalId,
  p_shop_id: shopId,
  p_name: 'Paraffin',
  p_kind: 'physical',
  p_unit_code: 'litre',
  p_pricing_mode: 'fixed',
  p_price_id: initialPriceId,
  p_price_cents: 1450,
});
assert.equal(created.response.status, 200, `Owner create failed: ${JSON.stringify(created.body)}`);
const workerRead = await request(
  `/rest/v1/shop_catalogue_current?shop_id=eq.${shopId}&product_id=eq.${physicalId}&select=*`,
  { token: workerToken },
);
assert.equal(workerRead.response.status, 200);
assert.equal(workerRead.body.length, 1);
assert.equal(workerRead.body[0].price_cents, '1450');
assert.equal(workerRead.body[0].unit_code, 'litre');
const revokedRead = await request(
  `/rest/v1/shop_catalogue_current?shop_id=eq.${shopId}&select=product_id`,
  { token: revokedOwnerToken },
);
assert.equal(revokedRead.response.status, 200);
assert.equal(revokedRead.body.length, 0, 'revoked Owner cannot read catalogue');
const revokedWrite = await rpc(revokedOwnerToken, 'set_product_active', {
  p_product_id: physicalId,
  p_is_active: false,
});
assert.equal(revokedWrite.response.status, 403, 'revoked Owner cannot mutate catalogue');

const workerWrite = await rpc(workerToken, 'set_product_price', {
  p_price_id: randomUUID(),
  p_product_id: physicalId,
  p_price_cents: 1500,
});
assert.ok(workerWrite.response.status >= 400, 'Worker price RPC denied');
for (const [name, args] of [
  ['rename_product', { p_product_id: physicalId, p_name: 'Worker edit' }],
  ['set_product_active', { p_product_id: physicalId, p_is_active: false }],
  [
    'set_product_price',
    { p_price_id: randomUUID(), p_product_id: physicalId, p_price_cents: 1500 },
  ],
]) {
  const denied = await rpc(workerToken, name, args);
  assert.equal(denied.response.status, 403, `Worker ${name} is owner-only`);
  assert.equal(denied.body.message, 'not_authorized');
}
for (const [name, argsFor] of [
  ['rename_product', (id) => ({ p_product_id: id, p_name: 'Outsider edit' })],
  ['set_product_active', (id) => ({ p_product_id: id, p_is_active: false })],
  [
    'set_product_price',
    (id) => ({ p_price_id: randomUUID(), p_product_id: id, p_price_cents: 1800 }),
  ],
]) {
  const [foreignResult, unknownResult] = await Promise.all([
    rpc(outsiderToken, name, argsFor(physicalId)),
    rpc(outsiderToken, name, argsFor('ffffffff-ffff-4fff-8fff-ffffffffffff')),
  ]);
  const outcome = ({ response, body }) => ({
    status: response.status,
    code: body.code,
    message: body.message,
  });
  assert.deepEqual(
    outcome(foreignResult),
    outcome(unknownResult),
    `outsider ${name} foreign and unknown product results are indistinguishable`,
  );
  assert.equal(foreignResult.body.code, 'P0002');
  assert.equal(foreignResult.body.message, 'product_not_found');
}
const directInsert = await request('/rest/v1/products', {
  token: workerToken,
  method: 'POST',
  body: {
    id: randomUUID(),
    shop_id: shopId,
    name: 'Worker Hack',
    kind: 'physical',
    unit_code: 'each',
    pricing_mode: 'fixed',
  },
});
assert.ok(directInsert.response.status >= 400, 'direct Worker product write denied');
const directPrice = await request('/rest/v1/product_prices', {
  token: workerToken,
  method: 'POST',
  body: { id: randomUUID(), product_id: physicalId, shop_id: shopId, price_cents: 1 },
});
assert.ok(directPrice.response.status >= 400, 'direct Worker price write denied');

const changedPriceId = randomUUID();
const change = await rpc(ownerToken, 'set_product_price', {
  p_price_id: changedPriceId,
  p_product_id: physicalId,
  p_price_cents: 1600,
});
assert.equal(
  change.response.status,
  200,
  `Owner price change failed: ${JSON.stringify(change.body)}`,
);
const pricesAfterChange = await request(
  `/rest/v1/product_prices?product_id=eq.${physicalId}&select=id,price_cents,effective_from,superseded_at&order=effective_from.asc`,
  { token: ownerToken },
);
assert.equal(pricesAfterChange.body.length, 2);
assert.equal(pricesAfterChange.body.filter((item) => item.superseded_at === null).length, 1);
assert.equal(pricesAfterChange.body[0].superseded_at, pricesAfterChange.body[1].effective_from);
assert.equal(pricesAfterChange.body[0].price_cents, 1450);
const workerPriceHistory = await request(
  `/rest/v1/product_prices?product_id=eq.${physicalId}&select=id,superseded_at`,
  { token: workerToken },
);
assert.equal(workerPriceHistory.response.status, 200);
assert.deepEqual(
  workerPriceHistory.body,
  [{ id: changedPriceId, superseded_at: null }],
  'Worker can read only the current price row',
);

const variable = await product(
  ownerToken,
  shopId,
  'Electricity voucher',
  'digital_service',
  'each',
  'entered_at_sale',
  null,
);
assert.equal(
  variable.response.status,
  200,
  `entered-at-sale create failed: ${JSON.stringify(variable.body)}`,
);
const variableId = Array.isArray(variable.body) ? variable.body[0].id : variable.body.id;
const variableRead = await request(
  `/rest/v1/shop_catalogue_current?product_id=eq.${variableId}&select=price_id,price_cents,price_effective_from`,
  { token: workerToken },
);
assert.deepEqual(variableRead.body[0], {
  price_id: null,
  price_cents: null,
  price_effective_from: null,
});

const inactive = await rpc(ownerToken, 'set_product_active', {
  p_product_id: physicalId,
  p_is_active: false,
});
assert.equal(inactive.response.status, 200);
assert.equal(
  (
    await request(`/rest/v1/shop_catalogue_current?product_id=eq.${physicalId}&select=product_id`, {
      token: workerToken,
    })
  ).body.length,
  0,
);
assert.equal(
  (
    await request(`/rest/v1/shop_catalogue_current?product_id=eq.${physicalId}&select=product_id`, {
      token: ownerToken,
    })
  ).body.length,
  1,
);
assert.equal(
  (await rpc(ownerToken, 'set_product_active', { p_product_id: physicalId, p_is_active: true }))
    .response.status,
  200,
);
assert.equal(
  (
    await request(`/rest/v1/shop_catalogue_current?product_id=eq.${physicalId}&select=product_id`, {
      token: workerToken,
    })
  ).body.length,
  1,
);

const crossShop = await rpc(ownerToken, 'rename_product', {
  p_product_id: physicalId,
  p_name: 'Cross shop edit',
});
assert.equal(crossShop.response.status, 200, 'Owner can rename a product in the Owner’s shop');
const foreignOwnerEmail = `cat-foreign-owner-${nonce}@example.test`;
const foreignOwnerPassword = `Foreign-${randomUUID()}-Aa9!`;
const foreignOwnerId = await createUser(foreignOwnerEmail, foreignOwnerPassword);
await adminInsert('/rest/v1/shop_memberships', {
  shop_id: otherShopId,
  user_id: foreignOwnerId,
  role: 'owner',
});
const foreignOwnerToken = await signIn(foreignOwnerEmail, foreignOwnerPassword);
const foreignProduct = await product(foreignOwnerToken, otherShopId, 'Other product');
assert.equal(foreignProduct.response.status, 200);
const foreignProductId = Array.isArray(foreignProduct.body)
  ? foreignProduct.body[0].id
  : foreignProduct.body.id;
const crossMutation = await rpc(ownerToken, 'rename_product', {
  p_product_id: foreignProductId,
  p_name: 'Cross shop edit',
});
assert.ok(
  crossMutation.response.status >= 400,
  'Owner cannot mutate a product belonging only to another shop',
);
assert.equal(crossMutation.body.code, 'P0002');
assert.equal(crossMutation.body.message, 'product_not_found');

const concurrentAmounts = [1701, 1723, 1749, 1800, 1901, 2000];
const concurrentIds = concurrentAmounts.map(() => randomUUID());
const parallel = await Promise.all(
  concurrentAmounts.map((amount, index) =>
    rpc(ownerToken, 'set_product_price', {
      p_price_id: concurrentIds[index],
      p_product_id: physicalId,
      p_price_cents: amount,
    }),
  ),
);
assert.ok(
  parallel.every((item) => item.response.ok),
  `parallel price change failed: ${JSON.stringify(parallel.map((item) => item.body))}`,
);
const allHistory = await request(
  `/rest/v1/product_prices?product_id=eq.${physicalId}&select=id,price_cents,effective_from,superseded_at&order=effective_from.asc,id.asc`,
  { token: ownerToken },
);
assert.equal(allHistory.response.status, 200);
assert.equal(allHistory.body.filter((item) => item.superseded_at === null).length, 1);
for (let index = 0; index < allHistory.body.length - 1; index++) {
  const current = allHistory.body[index];
  const next = allHistory.body[index + 1];
  assert.equal(
    current.superseded_at,
    next.effective_from,
    'parallel history is a timestamp-coherent chain',
  );
}
assert.equal(allHistory.body.length, 2 + concurrentAmounts.length);

const replayId = randomUUID();
const replayArgs = { p_price_id: replayId, p_product_id: physicalId, p_price_cents: 2100 };
const retries = await Promise.all([
  rpc(ownerToken, 'set_product_price', replayArgs),
  rpc(ownerToken, 'set_product_price', replayArgs),
]);
assert.ok(
  retries.every((item) => item.response.ok),
  'same-price-ID concurrent retries safely replay',
);
const currentPrices = await request(
  `/rest/v1/product_prices?product_id=eq.${physicalId}&superseded_at=is.null&select=id,price_cents`,
  { token: ownerToken },
);
assert.equal(
  currentPrices.body.length,
  1,
  'partial unique current-price index holds after concurrency',
);
assert.equal(currentPrices.body[0].id, replayId);

const outsiderRead = await request(
  `/rest/v1/shop_catalogue_current?shop_id=eq.${shopId}&select=product_id`,
  { token: outsiderToken },
);
assert.equal(outsiderRead.response.status, 200);
assert.equal(outsiderRead.body.length, 0, 'outsider sees no catalogue');
const otherShopRead = await request(
  `/rest/v1/shop_catalogue_current?shop_id=eq.${shopId}&select=product_id`,
  { token: ownerToken },
);
assert.ok(
  otherShopRead.body.every(
    (item) =>
      item.product_id !==
      (Array.isArray(foreignProduct.body) ? foreignProduct.body[0].id : foreignProduct.body.id),
  ),
  'cross-shop rows remain isolated',
);

console.log(
  'Local Supabase catalogue API checks passed, including concurrent price history serialization.',
);
