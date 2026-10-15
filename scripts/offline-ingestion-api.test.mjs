import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

// Sprint 10.1: late/revoked server semantics and offline eligibility, proven
// through the real local PostgREST API with real Auth tokens.
const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = env.DB_URL;
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');

const sql = (statement) =>
  execFileSync('psql', [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement], {
    encoding: 'utf8',
  }).trim();
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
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
  });
  const raw = await response.text();
  return {
    response,
    raw,
    body: (() => {
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    })(),
  };
}
const admin = (path, method, body) =>
  request(path, { token: serviceKey, key: serviceKey, method, body });
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
async function ok(token, name, args) {
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 200, `${name}: ${result.raw}`);
  return Array.isArray(result.body) ? result.body[0] : result.body;
}
async function denied(token, name, args, label) {
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 403, `${label}: ${result.raw}`);
  assert.equal(result.body.code, '42501', label);
  assert.equal(result.body.message, 'not_authorized', label);
  assert.equal(result.body.state, undefined, `${label} returns no operation result`);
  return result.body;
}
async function newUser(label) {
  const email = `offline-${label}-${randomUUID()}@example.test`;
  const password = `Offline-${randomUUID()}-Aa9!`;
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
  return { id: created.body.id, token: login.body.access_token };
}
// Sprint 11.3: expense.record v2 carries the actor's CURRENT membership id; a revoked
// actor carries none (the preservation path handles it as before).
const currentMembership = new Map();
async function member(shop, user, role) {
  const made = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shop,
    user_id: user.id,
    role,
  });
  assert.equal(made.response.status, 201, made.raw);
  currentMembership.set(`${shop}:${user.id}`, made.body[0].id);
  return made.body[0].id;
}
async function revoke(shop, user) {
  const result = await admin(
    `/rest/v1/shop_memberships?shop_id=eq.${shop}&user_id=eq.${user.id}&revoked_at=is.null`,
    'PATCH',
    { revoked_at: new Date().toISOString() },
  );
  assert.equal(result.response.status, 200, result.raw);
  assert.equal(result.body.length, 1);
  currentMembership.delete(`${shop}:${user.id}`);
}

// Every domain fact table a typed writer can touch, scoped to one shop.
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
const effects = (shop) =>
  JSON.parse(
    sql(
      `select json_build_object(${effectTables
        .map((t) => `${q(t)},(select count(*) from public.${t} where shop_id=${q(shop)})`)
        .join(',')})`,
    ),
  );
const kernel = (shop) =>
  JSON.parse(
    sql(`select json_build_object(
      'operations',(select count(*) from public.operations where shop_id=${q(shop)}),
      'payloads',(select count(*) from public.operation_payloads where shop_id=${q(shop)}),
      'dependencies',(select count(*) from public.operation_dependencies where shop_id=${q(shop)}),
      'conflicts',(select count(*) from public.operation_conflicts where shop_id=${q(shop)}),
      'conflictAttempts',(select coalesce(sum(attempt_count),0) from public.operation_conflicts where shop_id=${q(shop)}),
      'devices',(select count(*) from public.devices where shop_id=${q(shop)}),
      'enrollments',(select count(*) from public.device_actors where shop_id=${q(shop)}))`),
  );
const opRow = (shop, operationId) =>
  sql(
    `select coalesce((select json_build_object('state',state,'code',result_code,'actor',actor_user_id,'role',actor_role,'device',device_id,'seq',local_sequence,'session',shop_session_id,'hash',encode(semantic_hash,'hex'),'processedAt',processed_at)::text from public.operations where shop_id=${q(shop)} and operation_id=${q(operationId)}),'null')`,
  );
const delta = (before, after) =>
  Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]));
const zero = (shop, before, label) =>
  assert.deepEqual(
    delta(before, effects(shop)),
    Object.fromEntries(effectTables.map((t) => [t, 0])),
    `${label}: zero domain effects`,
  );

// ---------------------------------------------------------------------------
// Live ACL manifest
// ---------------------------------------------------------------------------
assert.equal(
  sql(
    `select has_function_privilege('authenticated','public.register_device_actor(uuid,uuid)','execute')::text||has_function_privilege('anon','public.register_device_actor(uuid,uuid)','execute')::text||has_function_privilege('service_role','public.register_device_actor(uuid,uuid)','execute')::text`,
  ),
  'truefalsefalse',
  'register_device_actor is authenticated only',
);
assert.equal(
  sql(
    `select count(*) from unnest(array['anon','authenticated','service_role']) r cross join unnest(array['select','insert','update','delete','truncate','references','trigger']) p where has_table_privilege(r,'public.device_actors',p)`,
  ),
  '0',
  'raw device_actors has no API role privileges',
);
for (const fn of [
  'private.begin_operation(jsonb,text)',
  'private.preserve_revoked_operation(jsonb,text)',
  'private.enroll_device_actor(uuid,uuid,uuid)',
  'private.offline_operation_eligible(text,integer,jsonb)',
])
  assert.equal(
    sql(
      `select (has_function_privilege('anon','${fn}','execute') or has_function_privilege('authenticated','${fn}','execute') or has_function_privilege('service_role','${fn}','execute'))::text`,
    ),
    'false',
    `${fn} is not executable by API roles`,
  );

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const owner = await newUser('owner');
const worker = await newUser('worker');
const activeWorker = await newUser('active-worker');
const neverMember = await newUser('never');
const unenrolled = await newUser('unenrolled');
const foreignOwner = await newUser('foreign-owner');
const shopA = randomUUID();
const shopB = randomUUID();
for (const [shop, name] of [
  [shopA, 'Offline A'],
  [shopB, 'Offline B'],
]) {
  const made = await admin('/rest/v1/shops', 'POST', { id: shop, name: `${name} ${shop}` });
  assert.equal(made.response.status, 201, made.raw);
}
await member(shopA, owner, 'owner');
const workerMembershipId = await member(shopA, worker, 'worker');
await member(shopA, activeWorker, 'worker');
await member(shopA, unenrolled, 'worker');
await member(shopB, foreignOwner, 'owner');
await member(shopB, worker, 'worker');
const sessionA = randomUUID();
const sessionB = randomUUID();
await ok(owner.token, 'open_shop_session', { p_session_id: sessionA, p_shop_id: shopA });
await ok(owner.token, 'activate_shop_session', { p_session_id: sessionA });
await ok(foreignOwner.token, 'open_shop_session', { p_session_id: sessionB, p_shop_id: shopB });
await ok(foreignOwner.token, 'activate_shop_session', { p_session_id: sessionB });
const productId = randomUUID();
const priceId = randomUUID();
await ok(owner.token, 'create_product', {
  p_product_id: productId,
  p_shop_id: shopA,
  p_name: 'Offline paraffin',
  p_kind: 'physical',
  p_unit_code: 'litre',
  p_pricing_mode: 'fixed',
  p_price_id: priceId,
  p_price_cents: 1200,
});
// Canonical stock opening (Sprint 11.4): physical Sales require it; zero keeps balances unchanged.
const openingBody = await ok(owner.token, 'inventory_opening_balance', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'inventory.opening_balance',
    payloadVersion: 1,
    shopId: shopA,
    actorId: owner.id,
    deviceId: randomUUID(),
    localSequence: 1,
    shopSessionId: sessionA,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      openingId: randomUUID(),
      lines: [{ lineId: randomUUID(), productId: productId, quantityThousandths: '0' }],
    },
  },
});
assert.equal(openingBody.code, 'opening_recorded', JSON.stringify(openingBody));

const sharedDevice = randomUUID();
const unenrolledDevice = randomUUID();
let sequence = 0;
function envelope(operationType, payload, options = {}) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId: options.operationId ?? randomUUID(),
    operationType,
    payloadVersion: options.payloadVersion ?? 2,
    shopId: options.shop ?? shopA,
    actorId: options.actor ?? worker.id,
    deviceId: options.device ?? sharedDevice,
    localSequence: options.seq ?? sequence,
    shopSessionId: options.session ?? sessionA,
    clientCreatedAt: '2026-10-09T10:00:00+02:00',
    timezone: 'Africa/Johannesburg',
    dependencyIds: options.dependencyIds ?? [],
    payload,
    ...(operationType === 'expense.record' &&
    currentMembership.has(`${options.shop ?? shopA}:${options.actor ?? worker.id}`)
      ? {
          actorMembershipId: currentMembership.get(
            `${options.shop ?? shopA}:${options.actor ?? worker.id}`,
          ),
        }
      : {}),
  };
}
const sale = (method = 'cash') => ({
  saleId: randomUUID(),
  lines: [
    {
      lineId: randomUUID(),
      productId,
      pricingMode: 'fixed',
      quantityThousandths: '1000',
      priceId,
      expectedLineTotalCents: '1200',
    },
  ],
  payments: [
    method === 'card'
      ? { paymentId: randomUUID(), method: 'card', amountCents: '1200', terminalApproved: true }
      : { paymentId: randomUUID(), method: 'cash', amountCents: '1200' },
  ],
});
// Canonical Worker v2 expense. A free-text description becomes an Other note.
const expense = ({ description, ...overrides } = {}) => ({
  expenseId: randomUUID(),
  categoryCode: description === undefined ? 'supplies' : 'other',
  description: description === undefined ? 'Supplies' : `Other: ${description}`,
  amountCents: '500',
  paymentSource: 'till_cash',
  ...overrides,
});

// ---------------------------------------------------------------------------
// Device-actor enrollment
// ---------------------------------------------------------------------------
const enrolled = await ok(worker.token, 'register_device_actor', {
  p_shop_id: shopA,
  p_device_id: sharedDevice,
});
assert.deepEqual(
  [
    enrolled.kind,
    enrolled.shopId,
    enrolled.deviceId,
    enrolled.actorId,
    enrolled.membershipId,
    enrolled.replayed,
  ],
  ['device_actor', shopA, sharedDevice, worker.id, workerMembershipId, false],
);
assert.ok(!Number.isNaN(Date.parse(enrolled.firstSeenAt)));
const reenrolled = await ok(worker.token, 'register_device_actor', {
  p_shop_id: shopA,
  p_device_id: sharedDevice,
});
assert.deepEqual(
  [reenrolled.replayed, reenrolled.firstSeenAt],
  [true, enrolled.firstSeenAt],
  'enrollment is idempotent and keeps its server time',
);
const shared = await ok(activeWorker.token, 'register_device_actor', {
  p_shop_id: shopA,
  p_device_id: sharedDevice,
});
assert.equal(shared.actorId, activeWorker.id, 'second actor enrolls on the shared device');
await denied(
  neverMember.token,
  'register_device_actor',
  { p_shop_id: shopA, p_device_id: sharedDevice },
  'never-member enrollment',
);
await denied(
  foreignOwner.token,
  'register_device_actor',
  { p_shop_id: shopA, p_device_id: randomUUID() },
  'cross-shop enrollment',
);
for (const [label, token, key] of [
  ['authenticated', activeWorker.token, anonKey],
  ['service_role', serviceKey, serviceKey],
]) {
  const read = await request(`/rest/v1/device_actors?shop_id=eq.${shopA}&select=*`, { token, key });
  assert.notEqual(read.response.status, 200, `${label} cannot read raw device_actors`);
  const write = await request('/rest/v1/device_actors', {
    token,
    key,
    method: 'POST',
    body: { shop_id: shopA, device_id: randomUUID(), actor_user_id: activeWorker.id },
  });
  assert.notEqual(write.response.status, 201, `${label} cannot insert raw device_actors`);
}
const serviceEnroll = await request('/rest/v1/rpc/register_device_actor', {
  token: serviceKey,
  key: serviceKey,
  method: 'POST',
  body: { p_shop_id: shopA, p_device_id: randomUUID() },
});
assert.notEqual(serviceEnroll.response.status, 200, 'service_role has no enrollment RPC path');
// Count the shared device only: the Sprint 11.4 opening fixture uses its own device.
assert.equal(
  Number(
    sql(
      `select count(*) from public.device_actors where shop_id=${q(shopA)} and device_id=${q(sharedDevice)}`,
    ).trim(),
  ),
  2,
  'two actors enrolled on the shared device',
);

// ---------------------------------------------------------------------------
// A. Active member + ACTIVE session + cash sale -> accepted
// ---------------------------------------------------------------------------
let before = effects(shopA);
const activeSaleEnvelope = envelope('sale.create', sale());
const activeSale = await ok(worker.token, 'create_sale', { p_envelope: activeSaleEnvelope });
assert.deepEqual([activeSale.state, activeSale.code], ['accepted', 'sale_recorded']);
assert.deepEqual(
  [
    delta(before, effects(shopA)).sales,
    delta(before, effects(shopA)).sale_payments,
    delta(before, effects(shopA)).inventory_movements,
    delta(before, effects(shopA)).cash_movements,
  ],
  [1, 1, 1, 1],
  'A: accepted cash sale owns its sale, payment, inventory and cash effects',
);

// ---------------------------------------------------------------------------
// I. Offline-eligible expense + ACTIVE session -> accepted by the normal writer
// ---------------------------------------------------------------------------
before = effects(shopA);
const activeExpense = await ok(worker.token, 'expense_record', {
  p_envelope: envelope('expense.record', expense()),
});
assert.deepEqual([activeExpense.state, activeExpense.code], ['accepted', 'expense_recorded']);
assert.deepEqual(
  [delta(before, effects(shopA)).expenses, delta(before, effects(shopA)).cash_movements],
  [1, 1],
  'I: till-cash v2 expense decreases expected cash once',
);
const nonTill = await ok(worker.token, 'expense_record', {
  p_envelope: envelope('expense.record', expense({ paymentSource: 'non_till' })),
});
assert.deepEqual(
  [nonTill.state, nonTill.code],
  ['rejected', 'not_authorized'],
  'Sprint 11.3: a Worker v2 non_till expense is denied by the server',
);

// Cross-actor operation-ID reuse returns only a stable conflict disposition.
// Neither actor can read the other actor's canonical result or payload.
const conflictOperationIdA = randomUUID();
const actorAConflictEnvelope = envelope(
  'expense.record',
  expense({ description: 'private actor A expense note' }),
  { operationId: conflictOperationIdA, actor: worker.id, device: sharedDevice, seq: 900001 },
);
const conflictEffectsBefore = effects(shopA);
const actorAResult = await ok(worker.token, 'expense_record', {
  p_envelope: actorAConflictEnvelope,
});
assert.deepEqual(
  [actorAResult.kind, actorAResult.state, actorAResult.code],
  ['result', 'accepted', 'expense_recorded'],
);
const actorAReplay = await ok(worker.token, 'expense_record', {
  p_envelope: actorAConflictEnvelope,
});
assert.deepEqual(
  [actorAReplay.kind, actorAReplay.replayed, actorAReplay.payloadHash],
  ['result', true, actorAResult.payloadHash],
  'same actor and canonical envelope still replays the canonical result',
);
const actorAChanged = await ok(worker.token, 'expense_record', {
  p_envelope: {
    ...actorAConflictEnvelope,
    payload: expense({ description: 'changed actor A description' }),
  },
});
assert.deepEqual(
  actorAChanged,
  { kind: 'conflict', operationId: conflictOperationIdA, code: 'operation_id_conflict' },
  'same actor changed-payload conflict remains intact',
);
const actorBConflictA = await ok(activeWorker.token, 'expense_record', {
  p_envelope: envelope('expense.record', expense(), {
    operationId: conflictOperationIdA,
    actor: activeWorker.id,
    device: sharedDevice,
    seq: 900002,
  }),
});
assert.deepEqual(
  actorBConflictA,
  { kind: 'conflict', operationId: conflictOperationIdA, code: 'operation_id_conflict' },
  'different active actor receives only the stable operation-ID conflict',
);
assert.equal(JSON.stringify(actorBConflictA).includes('private actor A expense note'), false);
assert.equal(JSON.stringify(actorBConflictA).includes('expense_recorded'), false);

const conflictOperationIdB = randomUUID();
const actorBConflictEnvelope = envelope(
  'expense.record',
  expense({ description: 'private actor B expense note' }),
  { operationId: conflictOperationIdB, actor: activeWorker.id, device: sharedDevice, seq: 900003 },
);
const actorBResult = await ok(activeWorker.token, 'expense_record', {
  p_envelope: actorBConflictEnvelope,
});
assert.equal(actorBResult.state, 'accepted');
const actorAConflictB = await ok(worker.token, 'expense_record', {
  p_envelope: envelope('expense.record', expense(), {
    operationId: conflictOperationIdB,
    actor: worker.id,
    device: sharedDevice,
    seq: 900004,
  }),
});
assert.deepEqual(
  actorAConflictB,
  { kind: 'conflict', operationId: conflictOperationIdB, code: 'operation_id_conflict' },
  'reverse actor direction receives the same privacy-safe conflict',
);
assert.equal(JSON.stringify(actorAConflictB).includes('private actor B expense note'), false);
const conflictEffectsAfter = effects(shopA);
assert.deepEqual(
  Object.fromEntries(
    Object.entries(delta(conflictEffectsBefore, conflictEffectsAfter)).filter(([, count]) => count),
  ),
  { expenses: 2, cash_movements: 2 },
  'collisions, replay, and changed payload create no duplicate business effects',
);

// M3: an occupied shared device sequence is a privacy-safe terminal server
// conflict. The winner remains canonical, the other actor may advance with
// the next sequence, and neither direction reveals the winner's operation.
const sequenceEffectsBefore = effects(shopA);
const sequenceWinnerA = envelope('expense.record', expense({ description: 'private sequence A' }), {
  actor: worker.id,
  device: sharedDevice,
  seq: 900010,
});
const sequenceWinnerAResult = await ok(worker.token, 'expense_record', {
  p_envelope: sequenceWinnerA,
});
assert.equal(sequenceWinnerAResult.state, 'accepted');
const sequenceLoserB = envelope('expense.record', expense({ description: 'private sequence B' }), {
  actor: activeWorker.id,
  device: sharedDevice,
  seq: 900010,
});
const sequenceLoserBResult = await rpc(activeWorker.token, 'expense_record', {
  p_envelope: sequenceLoserB,
});
assert.equal(sequenceLoserBResult.response.status, 409, sequenceLoserBResult.raw);
assert.equal(sequenceLoserBResult.body.code, '23505');
assert.equal(sequenceLoserBResult.body.message, 'local_sequence_conflict');
for (const privateValue of [
  worker.id,
  sequenceWinnerA.operationId,
  'private sequence A',
  'expense_recorded',
])
  assert.equal(JSON.stringify(sequenceLoserBResult.body).includes(privateValue), false);
const sequenceNextB = envelope('expense.record', expense(), {
  actor: activeWorker.id,
  device: sharedDevice,
  seq: 900011,
});
assert.equal(
  (await ok(activeWorker.token, 'expense_record', { p_envelope: sequenceNextB })).state,
  'accepted',
  'the loser actor can submit the next device sequence',
);

const sequenceWinnerB = envelope('expense.record', expense(), {
  actor: activeWorker.id,
  device: sharedDevice,
  seq: 900020,
});
assert.equal(
  (await ok(activeWorker.token, 'expense_record', { p_envelope: sequenceWinnerB })).state,
  'accepted',
);
const sequenceLoserA = envelope('expense.record', expense(), {
  actor: worker.id,
  device: sharedDevice,
  seq: 900020,
});
const sequenceLoserAResult = await rpc(worker.token, 'expense_record', {
  p_envelope: sequenceLoserA,
});
assert.equal(sequenceLoserAResult.response.status, 409, sequenceLoserAResult.raw);
assert.equal(sequenceLoserAResult.body.code, '23505');
assert.equal(sequenceLoserAResult.body.message, 'local_sequence_conflict');
for (const privateValue of [activeWorker.id, sequenceWinnerB.operationId])
  assert.equal(JSON.stringify(sequenceLoserAResult.body).includes(privateValue), false);
const sequenceNextA = envelope('expense.record', expense(), {
  actor: worker.id,
  device: sharedDevice,
  seq: 900021,
});
assert.equal(
  (await ok(worker.token, 'expense_record', { p_envelope: sequenceNextA })).state,
  'accepted',
  'the reverse-direction loser can submit the next device sequence',
);

const sequenceRaceA = envelope('expense.record', expense(), {
  actor: worker.id,
  device: sharedDevice,
  seq: 900030,
});
const sequenceRaceB = envelope('expense.record', expense(), {
  actor: activeWorker.id,
  device: sharedDevice,
  seq: 900030,
});
const sequenceRace = await Promise.all([
  rpc(worker.token, 'expense_record', { p_envelope: sequenceRaceA }),
  rpc(activeWorker.token, 'expense_record', { p_envelope: sequenceRaceB }),
]);
assert.equal(sequenceRace.filter((result) => result.response.status === 200).length, 1);
assert.equal(sequenceRace.filter((result) => result.response.status === 409).length, 1);
const sequenceRaceWinner = sequenceRace.find((result) => result.response.status === 200);
const sequenceRaceLoser = sequenceRace.find((result) => result.response.status === 409);
assert.equal(sequenceRaceLoser.body.code, '23505');
assert.equal(sequenceRaceLoser.body.message, 'local_sequence_conflict');
assert.equal(
  JSON.stringify(sequenceRaceLoser.body).includes(sequenceRaceWinner.body.operationId),
  false,
  'concurrent loser receives no canonical operation identity',
);
const sequenceNextAfterRace = envelope('expense.record', expense(), {
  actor: worker.id,
  device: sharedDevice,
  seq: 900031,
});
assert.equal(
  (await ok(worker.token, 'expense_record', { p_envelope: sequenceNextAfterRace })).state,
  'accepted',
  'the shared lane accepts a later sequence after the concurrent collision',
);
const sequenceEffectsAfter = effects(shopA);
assert.equal(
  delta(sequenceEffectsBefore, sequenceEffectsAfter).expenses,
  6,
  'sequence collisions create effects only for the six accepted operations',
);

// ---------------------------------------------------------------------------
// K. Purchase-payment expense is not part of the offline-eligible contract
// ---------------------------------------------------------------------------
const purchaseShaped = await ok(worker.token, 'expense_record', {
  p_envelope: envelope(
    'expense.record',
    expense({ categoryCode: 'purchase_payment', purchaseId: randomUUID() }),
  ),
});
assert.deepEqual(
  [purchaseShaped.state, purchaseShaped.code],
  ['rejected', 'invalid_payload'],
  'K: v2 expense contract excludes purchase payments even for active members',
);
const idLike = await ok(worker.token, 'expense_record', {
  p_envelope: envelope('expense.record', expense({ description: 'Paid 800101 5009 087' })),
});
assert.deepEqual([idLike.state, idLike.code], ['rejected', 'invalid_payload']);
assert.equal(
  sql(
    `select count(*) from public.expenses where shop_id=${q(shopA)} and description like '%5009%'`,
  ),
  '0',
  'spaced ID-like description is never persisted',
);

// ---------------------------------------------------------------------------
// B / J. Active member + non-ACTIVE original session -> durable Needs Attention
// ---------------------------------------------------------------------------
await ok(owner.token, 'begin_shop_closing', { p_session_id: sessionA });
before = effects(shopA);
const lateSaleEnvelope = envelope('sale.create', sale());
const lateSale = await ok(worker.token, 'create_sale', { p_envelope: lateSaleEnvelope });
assert.deepEqual(
  [lateSale.state, lateSale.code, lateSale.replayed],
  ['needs_attention', 'session_not_active', false],
);
const lateSaleRetry = await ok(worker.token, 'create_sale', { p_envelope: lateSaleEnvelope });
assert.deepEqual(
  [lateSaleRetry.code, lateSaleRetry.replayed, lateSaleRetry.processedAt],
  ['session_not_active', true, lateSale.processedAt],
  'B: late sale replays its durable result',
);
const lateExpenseEnvelope = envelope('expense.record', expense());
const lateExpense = await ok(worker.token, 'expense_record', { p_envelope: lateExpenseEnvelope });
assert.deepEqual(
  [lateExpense.state, lateExpense.code],
  ['needs_attention', 'session_not_active'],
  'J: offline-eligible expense requires the original session to still be ACTIVE',
);
zero(shopA, before, 'B/J late sale and expense');
const workerClosingExpense = await ok(worker.token, 'expense_record', {
  p_envelope: envelope('expense.record', expense({ paymentSource: 'non_till' }), {
    payloadVersion: 1,
  }),
});
assert.deepEqual(
  [workerClosingExpense.state, workerClosingExpense.code],
  ['rejected', 'not_authorized'],
  'Sprint 11.3: Worker expense v1 is denied even on a CLOSING session',
);
const onlineClosingExpense = await ok(owner.token, 'expense_record', {
  p_envelope: envelope('expense.record', expense({ paymentSource: 'non_till' }), {
    payloadVersion: 1,
    actor: owner.id,
  }),
});
assert.equal(
  onlineClosingExpense.code,
  'expense_recorded',
  'Owner online expense v1 keeps its existing CLOSING acceptance',
);
await ok(owner.token, 'resume_shop_trading', { p_session_id: sessionA });

// ---------------------------------------------------------------------------
// Revocation. The worker was a historical member of shop A (enrolled on the
// shared device) and of shop B (never enrolled there).
// ---------------------------------------------------------------------------
await revoke(shopA, worker);
await revoke(shopB, worker);
await revoke(shopA, unenrolled);

// ---------------------------------------------------------------------------
// C. Revoked historical member + pre-revocation enrollment -> zero-effect NA
// ---------------------------------------------------------------------------
before = effects(shopA);
let kernelBefore = kernel(shopA);
const revokedEnvelope = envelope('sale.create', sale());
const revokedSale = await ok(worker.token, 'create_sale', { p_envelope: revokedEnvelope });
assert.deepEqual(
  [revokedSale.kind, revokedSale.state, revokedSale.code, revokedSale.replayed],
  ['result', 'needs_attention', 'actor_membership_revoked', false],
  'C: revoked sale is preserved as Needs Attention',
);
zero(shopA, before, 'C revoked sale');
const preserved = JSON.parse(opRow(shopA, revokedEnvelope.operationId));
assert.deepEqual(
  [
    preserved.actor,
    preserved.role,
    preserved.device,
    preserved.seq,
    preserved.session,
    preserved.state,
  ],
  [worker.id, 'worker', sharedDevice, revokedEnvelope.localSequence, sessionA, 'needs_attention'],
  'C: original actor, device, sequence and session are preserved',
);
assert.deepEqual(
  delta(kernelBefore, kernel(shopA)),
  {
    operations: 1,
    payloads: 1,
    dependencies: 0,
    conflicts: 0,
    conflictAttempts: 0,
    devices: 0,
    enrollments: 0,
  },
  'C: only the canonical operation and payload rows were added',
);

// ---------------------------------------------------------------------------
// D. Exact retry -> same stored result, no duplicate facts
// ---------------------------------------------------------------------------
kernelBefore = kernel(shopA);
const revokedRetry = await ok(worker.token, 'create_sale', { p_envelope: revokedEnvelope });
assert.deepEqual(
  [
    revokedRetry.state,
    revokedRetry.code,
    revokedRetry.replayed,
    revokedRetry.receivedAt,
    revokedRetry.processedAt,
    revokedRetry.payloadHash,
  ],
  [
    'needs_attention',
    'actor_membership_revoked',
    true,
    revokedSale.receivedAt,
    revokedSale.processedAt,
    revokedSale.payloadHash,
  ],
  'D: exact retry returns the same stored result',
);
assert.deepEqual(kernel(shopA), kernelBefore, 'D: retry created no rows');
zero(shopA, before, 'D revoked retry');

// ---------------------------------------------------------------------------
// E. Same operation ID, changed payload -> conflict; original unchanged
// ---------------------------------------------------------------------------
const originalPayload = sql(
  `select payload::text from public.operation_payloads where shop_id=${q(shopA)} and operation_id=${q(revokedEnvelope.operationId)}`,
);
const changed = await ok(worker.token, 'create_sale', {
  p_envelope: { ...revokedEnvelope, payload: sale() },
});
assert.deepEqual(
  changed,
  { kind: 'conflict', operationId: revokedEnvelope.operationId, code: 'operation_id_conflict' },
  'E: changed semantic request conflicts',
);
assert.equal(
  sql(
    `select payload::text from public.operation_payloads where shop_id=${q(shopA)} and operation_id=${q(revokedEnvelope.operationId)}`,
  ),
  originalPayload,
  'E: original payload unchanged',
);
assert.deepEqual(
  JSON.parse(opRow(shopA, revokedEnvelope.operationId)),
  preserved,
  'E: original operation row unchanged',
);
zero(shopA, before, 'E conflicting retry');

// Revoked expense and dependency edges are preserved without execution.
const revokedExpense = await ok(worker.token, 'expense_record', {
  p_envelope: envelope('expense.record', expense()),
});
assert.deepEqual(
  [revokedExpense.state, revokedExpense.code],
  ['needs_attention', 'actor_membership_revoked'],
);
const unknownDependency = randomUUID();
const dependentEnvelope = envelope('sale.create', sale('card'), {
  dependencyIds: [activeSaleEnvelope.operationId, unknownDependency],
});
const dependent = await ok(worker.token, 'create_sale', { p_envelope: dependentEnvelope });
assert.equal(dependent.code, 'actor_membership_revoked');
assert.equal(
  sql(
    `select string_agg(depends_on_operation_id::text,',' order by depends_on_operation_id::text) from public.operation_dependencies where shop_id=${q(shopA)} and operation_id=${q(dependentEnvelope.operationId)}`,
  ),
  [activeSaleEnvelope.operationId, unknownDependency].sort().join(','),
  'dependency edges are preserved for audit',
);
zero(shopA, before, 'revoked expense and dependent card sale');
const dependsOnPreserved = await ok(activeWorker.token, 'create_sale', {
  p_envelope: envelope('sale.create', sale(), {
    actor: activeWorker.id,
    dependencyIds: [revokedEnvelope.operationId],
  }),
});
assert.deepEqual(
  [dependsOnPreserved.state, dependsOnPreserved.code],
  ['needs_attention', 'dependency_failed'],
  'an active operation depending on preserved work never executes',
);
zero(shopA, before, 'dependent active operation');

// ---------------------------------------------------------------------------
// F. Revoked member without enrollment -> denied, nothing preserved
// ---------------------------------------------------------------------------
kernelBefore = kernel(shopA);
const unenrolledEnvelope = envelope('sale.create', sale(), { actor: unenrolled.id });
await denied(
  unenrolled.token,
  'create_sale',
  { p_envelope: unenrolledEnvelope },
  'F: revoked member without any enrollment',
);
await denied(
  worker.token,
  'create_sale',
  { p_envelope: envelope('sale.create', sale(), { device: unenrolledDevice }) },
  'F: revoked member on a never-enrolled device',
);
await denied(
  worker.token,
  'register_device_actor',
  { p_shop_id: shopA, p_device_id: unenrolledDevice },
  'F: revoked member cannot enroll a device after revocation',
);
await denied(
  worker.token,
  'create_sale',
  { p_envelope: envelope('sale.create', sale(), { actor: activeWorker.id }) },
  'revoked member cannot claim another actor',
);
const effectsBeforeRevokedTerminalReplay = effects(shopA);
const revokedTerminalReplay = await ok(worker.token, 'create_sale', {
  p_envelope: activeSaleEnvelope,
});
assert.deepEqual(
  [revokedTerminalReplay.state, revokedTerminalReplay.code, revokedTerminalReplay.replayed],
  ['accepted', 'sale_recorded', true],
  'revoked member replays their own previously accepted operation',
);
assert.deepEqual(
  effects(shopA),
  effectsBeforeRevokedTerminalReplay,
  'revoked terminal replay creates no domain effects',
);
for (const [label, operationType, rpcName, payload, payloadVersion] of [
  [
    'K: revoked purchase-payment expense v2',
    'expense.record',
    'expense_record',
    expense({ categoryCode: 'purchase_payment', purchaseId: randomUUID() }),
    2,
  ],
  [
    'K: revoked purchase-payment expense v1',
    'expense.record',
    'expense_record',
    expense({ categoryCode: 'purchase_payment', purchaseId: randomUUID() }),
    1,
  ],
  ['revoked online expense v1', 'expense.record', 'expense_record', expense(), 1],
  ['revoked credit-capable sale v3', 'sale.create', 'create_sale', sale(), 3],
])
  await denied(
    worker.token,
    rpcName,
    { p_envelope: envelope(operationType, payload, { payloadVersion }) },
    label,
  );
assert.deepEqual(kernel(shopA), kernelBefore, 'F/K: denied attempts created no rows');
assert.equal(opRow(shopA, unenrolledEnvelope.operationId), 'null');

// ---------------------------------------------------------------------------
// G. Never-member -> generic denial, no rows, no existence oracle
// ---------------------------------------------------------------------------
kernelBefore = kernel(shopA);
const existingProbe = await denied(
  neverMember.token,
  'create_sale',
  { p_envelope: { ...revokedEnvelope, actorId: neverMember.id } },
  'G: never-member probing an existing operation ID',
);
const freshProbe = await denied(
  neverMember.token,
  'create_sale',
  { p_envelope: envelope('sale.create', sale(), { actor: neverMember.id }) },
  'G: never-member with a fresh operation ID',
);
assert.deepEqual(existingProbe, freshProbe, 'G: existing and fresh IDs are indistinguishable');
await denied(
  neverMember.token,
  'expense_record',
  { p_envelope: envelope('expense.record', expense(), { actor: neverMember.id }) },
  'G: never-member eligible expense',
);
await denied(
  neverMember.token,
  'create_sale',
  { p_envelope: revokedEnvelope },
  'G: never-member claiming the revoked actor',
);
assert.deepEqual(kernel(shopA), kernelBefore, 'G: no operation/payload/dependency/conflict rows');
assert.equal(
  sql(
    `select count(*) from public.operation_conflicts where last_attempt_actor=${q(neverMember.id)}`,
  ),
  '0',
);

// ---------------------------------------------------------------------------
// H. Cross-shop actor/device/session -> denied without an oracle
// ---------------------------------------------------------------------------
const kernelBeforeB = kernel(shopB);
const effectsBeforeB = effects(shopB);
await denied(
  worker.token,
  'create_sale',
  { p_envelope: envelope('sale.create', sale(), { shop: shopB, session: sessionB }) },
  'H: shop A enrollment cannot preserve into shop B',
);
await denied(
  worker.token,
  'create_sale',
  { p_envelope: envelope('sale.create', sale(), { session: sessionB }) },
  'H: shop B session in a shop A envelope',
);
await denied(
  foreignOwner.token,
  'create_sale',
  { p_envelope: envelope('sale.create', sale(), { actor: foreignOwner.id }) },
  'H: shop B member submitting to shop A',
);
await denied(
  foreignOwner.token,
  'create_sale',
  {
    p_envelope: {
      ...revokedEnvelope,
      actorId: foreignOwner.id,
    },
  },
  'H: shop B member probing a shop A operation',
);
assert.deepEqual(kernel(shopB), kernelBeforeB, 'H: no shop B rows');
assert.deepEqual(effects(shopB), effectsBeforeB, 'H: no shop B effects');
assert.deepEqual(kernel(shopA), kernelBefore, 'H: no shop A rows');
zero(shopA, before, 'all revoked and denied traffic');

// Revoked results stay private to the operation RPC: raw reads remain empty.
const revokedRead = await request(`/rest/v1/operations?shop_id=eq.${shopA}&select=operation_id`, {
  token: worker.token,
});
assert.equal(revokedRead.response.status, 200);
assert.equal(revokedRead.body.length, 0, 'revoked actor cannot list operations');
const ownerRead = await request(
  `/rest/v1/operations?shop_id=eq.${shopA}&operation_id=eq.${revokedEnvelope.operationId}&select=state,result_code,actor_user_id`,
  { token: owner.token },
);
assert.deepEqual(
  ownerRead.body,
  [{ state: 'needs_attention', result_code: 'actor_membership_revoked', actor_user_id: worker.id }],
  'owner sees the preserved operation for resolution',
);

const newWorkerMembershipId = await member(shopA, worker, 'worker');
assert.notEqual(newWorkerMembershipId, workerMembershipId, 're-add creates a new membership id');
const readdedEnrollment = await ok(worker.token, 'register_device_actor', {
  p_shop_id: shopA,
  p_device_id: sharedDevice,
});
assert.deepEqual(
  [readdedEnrollment.membershipId, readdedEnrollment.replayed],
  [newWorkerMembershipId, false],
  'old enrollment does not satisfy the re-added membership',
);
const repeatedReaddedEnrollment = await ok(worker.token, 'register_device_actor', {
  p_shop_id: shopA,
  p_device_id: sharedDevice,
});
assert.equal(repeatedReaddedEnrollment.replayed, true, 'new membership enrollment is idempotent');
assert.equal(
  sql(
    `select count(*) from public.device_actors where shop_id=${q(shopA)} and device_id=${q(sharedDevice)} and actor_user_id=${q(worker.id)}`,
  ),
  '2',
  'old and new membership enrollment provenance remain append-only',
);

console.log(
  'Offline ingestion API checks passed: enrollment, active/late/revoked semantics, replay, conflict, never-member and cross-shop denials with zero domain effects.',
);
