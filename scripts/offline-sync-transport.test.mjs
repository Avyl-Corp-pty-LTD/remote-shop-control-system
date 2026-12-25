import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

// Real local PostgREST transport contract test. The client-side unit suite
// separately proves dispatch, response parsing, refresh, and lease behavior.
const env = localSupabaseEnvironment();
const url = requireLocalUrl(env.API_URL);
const anon = env.ANON_KEY;
const service = env.SERVICE_ROLE_KEY;
assert.ok(anon && service);
const sql = (statement) =>
  execFileSync(
    'psql',
    [env.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    {
      encoding: 'utf8',
    },
  ).trim();
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const effectTables = [
  'sales',
  'sale_lines',
  'sale_payments',
  'inventory_movements',
  'inventory_conversions',
  'conversion_lines',
  'stock_write_offs',
  'stock_write_off_lines',
  'inventory_openings',
  'inventory_opening_lines',
  'expenses',
  'cash_movements',
  'bank_deposits',
  'cash_counts',
  'purchases',
  'receipts',
  'purchase_lines',
  'purchase_line_costs',
  'receipt_lines',
  'credit_obligations',
  'credit_repayments',
  'credit_repayment_allocations',
];
const effects = () =>
  JSON.parse(
    sql(
      `select json_build_object(${effectTables
        .map(
          (table) => `${q(table)},(select count(*) from public.${table} where shop_id=${q(shop)})`,
        )
        .join(',')})`,
    ),
  );
const deadlocks = () =>
  Number(sql('select deadlocks from pg_stat_database where datname=current_database()'));

async function request(path, { token = anon, key = anon, method = 'GET', body } = {}) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method === 'GET' ? {} : { Prefer: 'return=representation' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = null;
  }
  return { response, data, raw };
}
const admin = (path, method, body) => request(path, { token: service, key: service, method, body });
const rpc = (token, name, envelope) =>
  request(`/rest/v1/rpc/${name}`, {
    token,
    method: 'POST',
    body: { p_envelope: envelope },
  });
async function user(label) {
  const email = `sync-${label}-${randomUUID()}@example.test`;
  const password = `Sync-${randomUUID()}-Aa9!`;
  const created = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.response.status, 200, created.raw);
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, login.raw);
  return { id: created.data.id, token: login.data.access_token };
}
async function call(token, name, args) {
  const result = await request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
  assert.equal(result.response.status, 200, `${name}: ${result.raw}`);
  return Array.isArray(result.data) ? result.data[0] : result.data;
}
async function member(shop, actor, role = 'worker') {
  const result = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shop,
    user_id: actor.id,
    role,
  });
  assert.equal(result.response.status, 201, result.raw);
  return result.data[0].id;
}
const owner = await user('owner');
const actor = await user('actor');
const other = await user('other');
const stranger = await user('never-member');
const shop = randomUUID();
const shopMade = await admin('/rest/v1/shops', 'POST', { id: shop, name: `Sync ${shop}` });
assert.equal(shopMade.response.status, 201, shopMade.raw);
await member(shop, owner, 'owner');
const actorMembershipId = await member(shop, actor);
await member(shop, other);
const session = randomUUID();
await call(owner.token, 'open_shop_session', { p_session_id: session, p_shop_id: shop });
await call(owner.token, 'activate_shop_session', { p_session_id: session });
const product = randomUUID();
const price = randomUUID();
await call(owner.token, 'create_product', {
  p_product_id: product,
  p_shop_id: shop,
  p_name: 'Sync test product',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: price,
  p_price_cents: 1200,
});
// Canonical stock opening (Sprint 11.4): physical Sales require it; zero keeps balances unchanged.
const openingBody = await call(owner.token, 'inventory_opening_balance', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'inventory.opening_balance',
    payloadVersion: 1,
    shopId: shop,
    actorId: owner.id,
    deviceId: randomUUID(),
    localSequence: 1,
    shopSessionId: session,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      openingId: randomUUID(),
      lines: [{ lineId: randomUUID(), productId: product, quantityThousandths: '0' }],
    },
  },
});
assert.equal(openingBody.code, 'opening_recorded', JSON.stringify(openingBody));
const device = randomUUID();
let sequence = 0;
const envelope = (type, payload, options = {}) => ({
  envelopeVersion: 1,
  operationId: options.operationId ?? randomUUID(),
  operationType: type,
  payloadVersion: options.payloadVersion ?? 2,
  shopId: shop,
  actorId: options.actorId ?? actor.id,
  deviceId: device,
  localSequence: ++sequence,
  shopSessionId: session,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: options.dependencyIds ?? [],
  payload,
  // Sprint 11.3: expense.record v2 carries the actor's current membership provenance.
  ...(type === 'expense.record' && (options.actorId ?? actor.id) === actor.id
    ? { actorMembershipId }
    : {}),
});
const sale = (method = 'cash') => ({
  saleId: randomUUID(),
  lines: [
    {
      lineId: randomUUID(),
      productId: product,
      pricingMode: 'fixed',
      quantityThousandths: '1000',
      priceId: price,
      expectedLineTotalCents: '1200',
    },
  ],
  payments: [
    {
      paymentId: randomUUID(),
      method,
      amountCents: '1200',
      ...(method === 'card' ? { terminalApproved: true } : {}),
    },
  ],
});
const expense = () => ({
  expenseId: randomUUID(),
  categoryCode: 'supplies',
  description: 'Supplies',
  amountCents: '500',
  paymentSource: 'till_cash',
});
const count = async (table, query) => {
  const view = table === 'cash_movements' ? 'cash_movement_view' : table;
  const r =
    view === 'cash_movement_view'
      ? await request(`/rest/v1/${view}?${query}`, { token: actor.token })
      : await admin(`/rest/v1/${view}?${query}`, 'GET');
  assert.equal(r.response.status, 200, r.raw);
  return r.data.length;
};
const resultOf = (response) => (Array.isArray(response.data) ? response.data[0] : response.data);

// A/F/lost response: server commits, client deliberately ignores first response,
// then retries the exact envelope and receives the stored replay.
const lost = envelope('sale.create', sale());
const firstResponse = await rpc(actor.token, 'create_sale', lost);
assert.equal(firstResponse.response.status, 200, firstResponse.raw);
const replay = await rpc(actor.token, 'create_sale', lost);
assert.equal(replay.response.status, 200, replay.raw);
assert.deepEqual([resultOf(replay).state, resultOf(replay).replayed], ['accepted', true]);
assert.equal(
  await count('sales', `shop_id=eq.${shop}&operation_id=eq.${lost.operationId}&select=id`),
  1,
);
for (const [table, query] of [
  [
    'sale_lines',
    `select count(*) from public.sale_lines where shop_id=${q(shop)} and sale_id=${q(lost.payload.saleId)}`,
  ],
  [
    'sale_payments',
    `select count(*) from public.sale_payments where shop_id=${q(shop)} and operation_id=${q(lost.operationId)}`,
  ],
  [
    'inventory_movements',
    `select count(*) from public.inventory_movements where shop_id=${q(shop)} and operation_id=${q(lost.operationId)}`,
  ],
  [
    'cash_movements',
    `select count(*) from public.cash_movements where shop_id=${q(shop)} and operation_id=${q(lost.operationId)}`,
  ],
]) {
  assert.equal(Number(sql(query)), 1, `lost-response replay creates exactly one ${table} row`);
}

// B: card payment is accepted without adding a cash movement for this operation.
const card = envelope('sale.create', sale('card'));
const cashBeforeCard = await count(
  'cash_movements',
  `shop_id=eq.${shop}&operation_id=eq.${card.operationId}&select=id`,
);
const cardResult = await rpc(actor.token, 'create_sale', card);
assert.equal(cardResult.response.status, 200, cardResult.raw);
assert.equal(resultOf(cardResult).state, 'accepted');
assert.equal(
  await count('cash_movements', `shop_id=eq.${shop}&operation_id=eq.${card.operationId}&select=id`),
  cashBeforeCard,
);

// C: the only expense version dispatched by Sprint 10.3 is v2.
const expenseOp = envelope('expense.record', expense());
const expenseResult = await rpc(actor.token, 'expense_record', expenseOp);
assert.equal(expenseResult.response.status, 200, expenseResult.raw);
assert.deepEqual(
  [resultOf(expenseResult).state, resultOf(expenseResult).code],
  ['accepted', 'expense_recorded'],
);

// HIGH-2 fixture: a valid eligible operation waits on a missing prerequisite
// while the actor is active, then the actor is revoked before it is resubmitted.
const waiting = envelope('sale.create', sale(), { dependencyIds: [randomUUID()] });
const waitingResult = await rpc(actor.token, 'create_sale', waiting);
assert.equal(waitingResult.response.status, 200, waitingResult.raw);
assert.deepEqual(
  [resultOf(waitingResult).state, resultOf(waitingResult).code],
  ['awaiting_dependencies', 'dependencies_pending'],
);

// G: same operation identity with changed semantic payload remains a conflict.
const changed = { ...lost, payload: sale() };
const conflict = await rpc(actor.token, 'create_sale', changed);
assert.equal(conflict.response.status, 200, conflict.raw);
assert.equal(resultOf(conflict).kind, 'conflict');
assert.equal(
  await count('sales', `shop_id=eq.${shop}&operation_id=eq.${lost.operationId}&select=id`),
  1,
);

// H: a request under another actor cannot reassign the immutable envelope.
const wrongActor = envelope('sale.create', sale(), { actorId: other.id });
const wrongAuth = await rpc(actor.token, 'create_sale', wrongActor);
assert.equal(wrongAuth.response.status, 403, wrongAuth.raw);
assert.equal(
  await count('sales', `shop_id=eq.${shop}&operation_id=eq.${wrongActor.operationId}&select=id`),
  0,
);

// I: the browser adapter's offline allowlist fails closed on unsupported types
// and versions; covered by operation-transport.test.ts so no RPC is invoked.

// D: session closure turns a delayed offline operation into terminal attention.
if (sql('select exists(select 1 from public.closing_regime_activation_gate where id)') !== 't') {
  const enabled = await admin('/rest/v1/rpc/enable_closing_regime_activation', 'POST', {
    p_capability_version: 'offline-sync-transport-closing-v1',
    p_enabled_by: owner.id,
  });
  assert.equal(enabled.response.status, 200, enabled.raw);
}
const closingRegime = await admin('/rest/v1/rpc/activate_stock_count_regime', 'POST', {
  p_shop_id: shop,
  p_activated_by: owner.id,
});
assert.equal(closingRegime.response.status, 200, closingRegime.raw);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: session,
  p_blind_contract: 3,
});
const late = envelope('sale.create', sale());
const lateResult = await rpc(actor.token, 'create_sale', late);
assert.equal(lateResult.response.status, 200, lateResult.raw);
assert.deepEqual(
  [resultOf(lateResult).state, resultOf(lateResult).code],
  ['needs_attention', 'session_not_active'],
);
assert.equal(
  await count('sales', `shop_id=eq.${shop}&operation_id=eq.${late.operationId}&select=id`),
  0,
);

// E: revoked actor is preserved as Needs Attention with no business effect.
const revoked = envelope('sale.create', sale());
const revoke = await admin(
  `/rest/v1/shop_memberships?shop_id=eq.${shop}&user_id=eq.${actor.id}&revoked_at=is.null`,
  'PATCH',
  { revoked_at: new Date().toISOString() },
);
assert.equal(revoke.response.status, 200, revoke.raw);
const beforeTerminalReplay = effects();
const deadlocksBeforeTerminalReplay = deadlocks();
const [lostReplayAfterRevocation, concurrentLostReplay] = await Promise.all([
  rpc(actor.token, 'create_sale', lost),
  rpc(actor.token, 'create_sale', lost),
]);
for (const response of [lostReplayAfterRevocation, concurrentLostReplay]) {
  assert.equal(response.response.status, 200, response.raw);
  assert.deepEqual(
    [resultOf(response).state, resultOf(response).code, resultOf(response).replayed],
    ['accepted', 'sale_recorded', true],
  );
}
assert.deepEqual(
  effects(),
  beforeTerminalReplay,
  'revoked terminal replay creates no domain facts',
);
assert.equal(
  deadlocks() - deadlocksBeforeTerminalReplay,
  0,
  'concurrent terminal replay has no deadlock',
);
const revokedPayloadConflict = await rpc(actor.token, 'create_sale', { ...lost, payload: sale() });
assert.equal(revokedPayloadConflict.response.status, 200, revokedPayloadConflict.raw);
assert.equal(resultOf(revokedPayloadConflict).kind, 'conflict');
const wrongActorTerminal = await rpc(other.token, 'create_sale', { ...lost, actorId: other.id });
const neverMemberTerminal = await rpc(stranger.token, 'create_sale', {
  ...lost,
  actorId: stranger.id,
});
const neverMemberRandomId = await rpc(stranger.token, 'create_sale', {
  ...lost,
  operationId: randomUUID(),
  actorId: stranger.id,
});
assert.equal(wrongActorTerminal.response.status, 200, wrongActorTerminal.raw);
assert.deepEqual(
  wrongActorTerminal.data,
  { kind: 'conflict', operationId: lost.operationId, code: 'operation_id_conflict' },
  'a different active same-shop actor receives only a stable operation-ID conflict',
);
for (const denied of [neverMemberTerminal, neverMemberRandomId])
  assert.equal(denied.response.status, 403, denied.raw);
assert.deepEqual(
  [neverMemberTerminal.data.message, neverMemberRandomId.data.message],
  ['not_authorized', 'not_authorized'],
  'never-member terminal/random-ID probes retain the same generic denial',
);
const beforeWaitingConversion = effects();
const deadlocksBeforeConversion = deadlocks();
const [converted, concurrentReplay] = await Promise.all([
  rpc(actor.token, 'create_sale', waiting),
  rpc(actor.token, 'create_sale', waiting),
]);
assert.equal(converted.response.status, 200, converted.raw);
assert.equal(concurrentReplay.response.status, 200, concurrentReplay.raw);
for (const item of [resultOf(converted), resultOf(concurrentReplay)])
  assert.deepEqual([item.state, item.code], ['needs_attention', 'actor_membership_revoked']);
assert.deepEqual([resultOf(converted).replayed, resultOf(concurrentReplay).replayed].sort(), [
  false,
  true,
]);
const waitingReplay = await rpc(actor.token, 'create_sale', waiting);
assert.deepEqual(
  [resultOf(waitingReplay).code, resultOf(waitingReplay).replayed],
  ['actor_membership_revoked', true],
);
const waitingConflict = await rpc(actor.token, 'create_sale', { ...waiting, payload: sale() });
assert.equal(resultOf(waitingConflict).kind, 'conflict');
assert.deepEqual(
  effects(),
  beforeWaitingConversion,
  'waiting conversion and replays create zero business effects',
);
assert.equal(
  deadlocks() - deadlocksBeforeConversion,
  0,
  'concurrent waiting conversion has no deadlock',
);
const preservedWaiting = JSON.parse(
  sql(`select json_build_object(
  'state',state,'code',result_code,'actor',actor_user_id,'device',device_id,
  'sequence',local_sequence,'session',shop_session_id,'hash',encode(semantic_hash,'hex'))::text
  from public.operations where shop_id=${q(shop)} and operation_id=${q(waiting.operationId)}`),
);
assert.deepEqual(preservedWaiting, {
  state: 'needs_attention',
  code: 'actor_membership_revoked',
  actor: actor.id,
  device,
  sequence: waiting.localSequence,
  session,
  hash: sql(
    `select encode(semantic_hash,'hex') from public.operations where shop_id=${q(shop)} and operation_id=${q(waiting.operationId)}`,
  ),
});
assert.equal(
  await count('sales', `shop_id=eq.${shop}&operation_id=eq.${waiting.operationId}&select=id`),
  0,
);
assert.equal(
  await count('sales', `shop_id=eq.${shop}&operation_id=eq.${revoked.operationId}&select=id`),
  0,
);

console.log(
  'offline sync transport integration passed: revoked accepted replay/lost response, terminal replay concurrency, cash/card sales, expense, late/revoked attention, conflict, actor binding',
);
