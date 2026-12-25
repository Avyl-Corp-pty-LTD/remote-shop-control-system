import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';
import { isResumeRpc, withCurrentClosingAttempt } from './resume-shop-trading.mjs';

// Sprint 11.3 live API suite: Worker Expense authority, read privacy, Owner
// attention (including pagination beyond 200 rows), membership rotation and the
// shared device lane, all through PostgREST as real authenticated users.
const env = localSupabaseEnvironment();
const url = requireLocalUrl(env.API_URL);
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'local API keys are available');
const sql = (statement) =>
  execFileSync(
    'psql',
    [env.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    { encoding: 'utf8' },
  ).trim();

async function request(path, { token = anonKey, key = anonKey, method = 'GET', body } = {}) {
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
  const raw = await response.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = null;
  }
  return { response, data, raw };
}
const admin = (path, method, body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
async function user(label) {
  const email = `wexp-${label}-${randomUUID()}@example.test`;
  const password = `Wexp-${randomUUID()}-Aa9!`;
  const made = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(made.response.status, 200, made.raw);
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, login.raw);
  return { id: made.data.id, token: login.data.access_token };
}
async function call(token, name, args) {
  if (isResumeRpc(name)) args = withCurrentClosingAttempt(args, sql);
  const result = await request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
  assert.equal(result.response.status, 200, `${name}: ${result.raw}`);
  return Array.isArray(result.data) ? result.data[0] : result.data;
}
async function rows(token, view, query) {
  const result = await request(`/rest/v1/${view}?${query}`, { token });
  assert.equal(result.response.status, 200, `${view}: ${result.raw}`);
  return result.data;
}
const serviceRows = (view, query) => rows(serviceKey, view, query);
async function membership(shop, who, role) {
  const made = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shop,
    user_id: who.id,
    role,
  });
  assert.equal(made.response.status, 201, made.raw);
  return made.data[0].id;
}

const owner = await user('owner');
const worker1 = await user('worker1');
const worker2 = await user('worker2');
const outsider = await user('outsider-owner');
const revokedOwner = await user('revoked-owner');
const shopId = randomUUID();
const otherShopId = randomUUID();
for (const [id, name] of [
  [shopId, 'Worker expense API shop'],
  [otherShopId, 'Other expense API shop'],
])
  assert.equal((await admin('/rest/v1/shops', 'POST', { id, name })).response.status, 201);
const ownerMembership = await membership(shopId, owner, 'owner');
const worker1Membership = await membership(shopId, worker1, 'worker');
const worker2Membership = await membership(shopId, worker2, 'worker');
await membership(otherShopId, outsider, 'owner');
await membership(shopId, revokedOwner, 'owner');
assert.equal(
  (
    await admin(
      `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${revokedOwner.id}`,
      'PATCH',
      { revoked_at: new Date().toISOString() },
    )
  ).response.status,
  200,
);
const memberships = new Map([
  [owner.id, ownerMembership],
  [worker1.id, worker1Membership],
  [worker2.id, worker2Membership],
]);

const sessionId = randomUUID();
await call(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await call(owner.token, 'set_cash_policy', {
  p_shop_id: shopId,
  p_policy_id: randomUUID(),
  p_petty_cash_target_cents: '15000',
  p_banking_weekdays: [3, 6],
});
await call(owner.token, 'record_opening_cash_float', {
  p_shop_id: shopId,
  p_float_id: randomUUID(),
  p_shop_session_id: sessionId,
  p_amount_cents: '115000',
});
await call(owner.token, 'activate_shop_session', { p_session_id: sessionId });
const otherSessionId = randomUUID();
await call(outsider.token, 'open_shop_session', {
  p_session_id: otherSessionId,
  p_shop_id: otherShopId,
});
const productId = randomUUID();
await call(owner.token, 'create_product', {
  p_product_id: productId,
  p_shop_id: shopId,
  p_name: 'Worker expense service',
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'entered_at_sale',
  p_price_id: null,
  p_price_cents: null,
});
const digitalPolicy = await call(owner.token, 'set_digital_sale_policy', {
  p_shop_id: shopId,
  p_enabled: true,
  p_ceiling_cents: '9223372036854775807',
  p_expected_version: 0,
});
assert.equal(digitalPolicy.code, 'policy_recorded');

const deviceId = randomUUID();
let sequence = 0;
function envelope(actor, type, version, payload, options = {}) {
  return {
    envelopeVersion: 1,
    operationId: options.operationId ?? randomUUID(),
    operationType: type,
    payloadVersion: version,
    shopId,
    actorId: actor.id,
    deviceId,
    localSequence: options.sequence ?? ++sequence,
    shopSessionId: options.session ?? sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: options.dependencyIds ?? [],
    payload,
    ...(options.membership === null
      ? {}
      : { actorMembershipId: options.membership ?? memberships.get(actor.id) }),
  };
}
const fixedDescription = {
  purchase_transport: 'Transport',
  supplies: 'Supplies',
  repairs_maintenance: 'Repairs and maintenance',
  utilities: 'Utilities',
};
const expensePayload = (category = 'supplies', overrides = {}) => ({
  expenseId: randomUUID(),
  categoryCode: category,
  description: fixedDescription[category] ?? 'Other: Bread',
  amountCents: '500',
  paymentSource: 'till_cash',
  ...overrides,
});
const expense = (actor, payload, options = {}) =>
  call(actor.token, 'expense_record', {
    p_envelope: envelope(actor, 'expense.record', options.version ?? 2, payload, options),
  });
const outcome = (result) => `${result.state}/${result.code}`;

// ---------------------------------------------------------------------------
// Authority through PostgREST
// ---------------------------------------------------------------------------
const w1a = await expense(worker1, expensePayload('purchase_transport'));
const w1b = await expense(worker1, expensePayload('other'));
const w2a = await expense(worker2, expensePayload('utilities'));
const ownerExpense = await expense(
  owner,
  expensePayload('bank_charges', { description: 'Bank fee' }),
);
for (const result of [w1a, w1b, w2a, ownerExpense])
  assert.equal(outcome(result), 'accepted/expense_recorded', JSON.stringify(result));
assert.equal(
  outcome(await expense(worker1, expensePayload('supplies'), { version: 1 })),
  'rejected/not_authorized',
  'Worker v1 is denied through the API',
);
assert.equal(
  outcome(await expense(worker1, expensePayload('bank_charges', { description: 'x' }))),
  'needs_attention/not_authorized',
);
assert.equal(
  outcome(await expense(worker1, expensePayload('supplies', { paymentSource: 'non_till' }))),
  'rejected/not_authorized',
);
const depsOperationId = randomUUID();
assert.equal(
  outcome(
    await expense(worker1, expensePayload('supplies'), {
      operationId: depsOperationId,
      dependencyIds: [randomUUID()],
    }),
  ),
  'rejected/invalid_payload',
);
assert.equal(
  (
    await serviceRows(
      'operation_dependencies',
      `operation_id=eq.${depsOperationId}&select=operation_id`,
    )
  ).length,
  0,
  'rejected dependencies were never stored',
);
const missingSession = await expense(worker1, expensePayload('supplies'), {
  session: randomUUID(),
});
const foreignSession = await expense(worker1, expensePayload('supplies'), {
  session: otherSessionId,
});
assert.equal(outcome(missingSession), 'needs_attention/session_unresolved');
const visible = (r) => ({ state: r.state, code: r.code, metadata: r.metadata });
assert.deepEqual(visible(missingSession), visible(foreignSession), 'no session existence oracle');

// Concurrency: ten parallel deliveries of one Worker v2 envelope create one expense and one
// movement; two distinct Worker expenses race on the same session and both land.
const racing = envelope(worker2, 'expense.record', 2, expensePayload('supplies'));
const raced = await Promise.all(
  Array.from({ length: 10 }, () =>
    request('/rest/v1/rpc/expense_record', {
      token: worker2.token,
      method: 'POST',
      body: { p_envelope: racing },
    }),
  ),
);
for (const r of raced) assert.equal(r.response.status, 200, r.raw);
const racedOutcomes = raced.map((r) => (Array.isArray(r.data) ? r.data[0] : r.data));
assert.equal(
  racedOutcomes.filter((r) => r.replayed === false).length,
  1,
  'exactly one delivery executes',
);
assert.ok(racedOutcomes.every((r) => outcome(r) === 'accepted/expense_recorded'));
assert.equal(
  (
    await serviceRows(
      'expense_view',
      `shop_id=eq.${shopId}&id=eq.${racing.payload.expenseId}&select=id`,
    )
  ).length,
  1,
);
assert.equal(
  (
    await serviceRows(
      'cash_movement_view',
      `shop_id=eq.${shopId}&operation_id=eq.${racing.operationId}&select=id`,
    )
  ).length,
  1,
);
const pair = await Promise.all([
  expense(worker1, expensePayload('utilities')),
  expense(worker2, expensePayload('utilities')),
]);
assert.deepEqual(pair.map(outcome), ['accepted/expense_recorded', 'accepted/expense_recorded']);

// ---------------------------------------------------------------------------
// Lane safety: a terminal expense never blocks the next sale in the lane
// ---------------------------------------------------------------------------
const laneExpense = await expense(worker1, expensePayload('supplies'), { session: randomUUID() });
const laneSale = await call(worker1.token, 'record_digital_sale', {
  p_envelope: envelope(
    worker1,
    'sale.create',
    2,
    {
      saleId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: '300',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '300' }],
    },
    { membership: null },
  ),
});
assert.equal(outcome(laneExpense), 'needs_attention/session_unresolved');
assert.equal(
  outcome(laneSale),
  'accepted/sale_recorded',
  'the lane advances past the terminal expense',
);
// ---------------------------------------------------------------------------
// Read privacy
// ---------------------------------------------------------------------------
const shopQuery = `shop_id=eq.${shopId}&select=*`;
const ownerExpenses = await rows(owner.token, 'expense_view', shopQuery);
assert.ok(ownerExpenses.length >= 4, 'the Owner reads same-shop expense detail');
assert.ok(ownerExpenses.every((row) => typeof row.amount_cents === 'string'));
assert.ok(ownerExpenses.some((row) => row.description === 'Other: Bread'));
for (const [label, who] of [
  ['Worker 1', worker1],
  ['Worker 2', worker2],
  ['other-shop Owner', outsider],
  ['revoked Owner', revokedOwner],
])
  assert.equal(
    (await rows(who.token, 'expense_view', shopQuery)).length,
    0,
    `${label} reads zero expense detail`,
  );
assert.ok(
  (await serviceRows('expense_view', shopQuery)).length >= 4,
  'service_role keeps internal expense reads',
);
assert.equal(
  (await request(`/rest/v1/expenses?${shopQuery}`, { token: worker1.token })).response.status,
  403,
  'direct expenses table access stays denied',
);

const ownerMovements = await rows(owner.token, 'cash_movement_view', shopQuery);
assert.ok(ownerMovements.length >= 5);
for (const [who, label] of [
  [worker1, 'Worker 1'],
  [worker2, 'Worker 2'],
]) {
  const own = await rows(who.token, 'cash_movement_view', shopQuery);
  assert.ok(own.length >= 1, `${label} keeps their own movements`);
  assert.ok(
    own.every((row) => row.actor_user_id === who.id),
    `${label} sees only their own cash actor rows`,
  );
}
for (const who of [outsider, revokedOwner])
  assert.equal((await rows(who.token, 'cash_movement_view', shopQuery)).length, 0);

// Deposits use the approved custody request/Owner approval/Worker handoff path.
// Each Worker remains the custodian; the Owner can read both completed deposits.
const custodyDevices = new Map([
  [owner.id, randomUUID()],
  [worker1.id, randomUUID()],
  [worker2.id, randomUUID()],
]);
for (const actor of [owner, worker1, worker2])
  await call(actor.token, 'register_device_actor', {
    p_shop_id: shopId,
    p_device_id: custodyDevices.get(actor.id),
  });
const custodySequence = new Map();
function custodyEnvelope(actor, operationType, payload, payloadVersion = 1) {
  const localSequence = (custodySequence.get(actor.id) ?? 0) + 1;
  custodySequence.set(actor.id, localSequence);
  return {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType,
    payloadVersion,
    shopId,
    actorId: actor.id,
    actorMembershipId: memberships.get(actor.id),
    deviceId: custodyDevices.get(actor.id),
    localSequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}
for (const actor of [worker1, worker2]) {
  const requestId = randomUUID();
  const request = await call(actor.token, 'cash_deposit_command', {
    p_envelope: custodyEnvelope(actor, 'cash_deposit.request', {
      requestId,
      amountCents: '100',
    }),
  });
  assert.equal(request.state, 'accepted', JSON.stringify(request));
  const approval = await call(owner.token, 'cash_deposit_command', {
    p_envelope: custodyEnvelope(owner, 'cash_deposit.decision', {
      requestId,
      decision: 'approve',
      amountCents: '100',
      custodianUserId: actor.id,
    }),
  });
  assert.equal(approval.state, 'accepted', JSON.stringify(approval));
  const handoff = await call(actor.token, 'bank_deposit_record', {
    p_envelope: custodyEnvelope(
      actor,
      'bank_deposit.record',
      { depositId: requestId, requestId, custodianUserId: actor.id, amountCents: '100' },
      2,
    ),
  });
  assert.equal(handoff.code, 'cash_handed_over', JSON.stringify(handoff));
}
const ownerDeposits = await call(owner.token, 'cash_deposit_custody_v1', { p_shop_id: shopId });
assert.equal(ownerDeposits.items.length, 2, 'the Owner reads every same-shop custody request');
for (const who of [worker1, worker2]) {
  const own = await call(who.token, 'cash_deposit_custody_v1', { p_shop_id: shopId });
  assert.equal(own.items.length, 1, 'a Worker reads only their own custody request');
  assert.equal(own.items[0].requesterUserId, who.id);
}
const outsiderCustody = await request('/rest/v1/rpc/cash_deposit_custody_v1', {
  token: outsider.token,
  method: 'POST',
  body: { p_shop_id: shopId },
});
assert.notEqual(outsiderCustody.response.status, 200, 'a non-member cannot read custody history');
const enableClosingGate = () =>
  admin('/rest/v1/rpc/enable_closing_regime_activation', 'POST', {
    p_capability_version: 'worker-expense-api-closing-v1',
    p_enabled_by: owner.id,
  });
let closingGate = await enableClosingGate();
if (closingGate.data?.code === '57014') closingGate = await enableClosingGate();
assert.equal(closingGate.response.status, 200, closingGate.raw);
const activateClosing = async () =>
  admin('/rest/v1/rpc/activate_stock_count_regime', 'POST', {
    p_shop_id: shopId,
    p_activated_by: owner.id,
  });
let closingRegime = await activateClosing();
if (closingRegime.data?.code === '57014') closingRegime = await activateClosing();
assert.equal(closingRegime.response.status, 200, closingRegime.raw);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: sessionId,
  p_blind_contract: 3,
});
const countDeviceId = randomUUID();
await call(worker1.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: countDeviceId,
});
const blindContext = await call(worker1.token, 'get_cash_count_context', {
  p_shop_id: shopId,
  p_session_id: sessionId,
});
const submittedCashCount = await call(worker1.token, 'cash_count', {
  p_envelope: {
    ...custodyEnvelope(
      worker1,
      'cash.count',
      {
        countId: randomUUID(),
        countedCents: '1000',
        blindContext,
        localPhysicalOperationAttestation: {
          queued: 0,
          leased: 0,
          awaitingDependencies: 0,
          needsAttention: 0,
          rejected: 0,
          localRecovery: 0,
        },
      },
      2,
    ),
    deviceId: countDeviceId,
    localSequence: 1,
  },
});
assert.equal(submittedCashCount.code, 'cash_counted');
const ownerCountResult = await call(owner.token, 'get_cash_count_result', {
  p_shop_id: shopId,
  p_session_id: sessionId,
});
assert.equal(ownerCountResult.visibility, 'revealed_post_count');
assert.equal(ownerCountResult.countedCents, '1000');
const workerCountResult = await call(worker1.token, 'get_cash_count_result', {
  p_shop_id: shopId,
  p_session_id: sessionId,
});
assert.equal(workerCountResult.visibility, 'revealed_post_count');
assert.equal(workerCountResult.countedCents, '1000');
assert.deepEqual(
  await call(worker2.token, 'get_cash_count_result', {
    p_shop_id: shopId,
    p_session_id: sessionId,
  }),
  { visibility: 'blind' },
  'another Worker reads no foreign count',
);
const outsiderCountResult = await request('/rest/v1/rpc/get_cash_count_result', {
  token: outsider.token,
  method: 'POST',
  body: { p_shop_id: shopId, p_session_id: sessionId },
});
assert.notEqual(
  outsiderCountResult.response.status,
  200,
  'non-member cannot read cash count results',
);
await call(owner.token, 'resume_shop_trading', { p_session_id: sessionId });

// Keep intentionally unresolved sale operations after the closing count: the
// close contract correctly refuses to count while financial operations wait.
const saleWaiting = await call(worker1.token, 'record_digital_sale', {
  p_envelope: envelope(
    worker1,
    'sale.create',
    2,
    {
      saleId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: '100',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
    },
    { dependencyIds: [randomUUID()], membership: null },
  ),
});
assert.equal(
  outcome(saleWaiting),
  'awaiting_dependencies/dependencies_pending',
  'Sale dependency waiting is unchanged',
);
const saleMissingSession = await call(worker1.token, 'record_digital_sale', {
  p_envelope: envelope(
    worker1,
    'sale.create',
    2,
    {
      saleId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: '100',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
    },
    { session: randomUUID(), membership: null },
  ),
});
assert.equal(
  outcome(saleMissingSession),
  'awaiting_dependencies/session_unresolved',
  'Sale missing-session waiting is unchanged',
);

// The shop-level worker snapshot still proves another Worker's accepted movement.
const snapshot = await call(worker2.token, 'worker_sync_snapshot', {
  p_shop_id: shopId,
  p_relevant_session_ids: [],
  p_relevant_operation_ids: [w1a.operationId],
  p_relevant_product_ids: [],
});
assert.deepEqual(
  snapshot.cash.movements.map((movement) => movement.operation_id),
  [w1a.operationId],
  'shop-level sanitized movement proof is unaffected by actor-scoped views',
);
assert.ok(!/actor|description|category/iu.test(JSON.stringify(snapshot.cash.movements)));

// ---------------------------------------------------------------------------
// Membership rotation: preservation only
// ---------------------------------------------------------------------------
const rotating = await user('rotating');
const oldMembership = await membership(shopId, rotating, 'worker');
await call(rotating.token, 'register_device_actor', { p_shop_id: shopId, p_device_id: deviceId });
assert.equal(
  (
    await admin(`/rest/v1/shop_memberships?id=eq.${oldMembership}`, 'PATCH', {
      revoked_at: new Date().toISOString(),
    })
  ).response.status,
  200,
);
const promotedMembership = await membership(shopId, rotating, 'owner');
memberships.set(rotating.id, promotedMembership);
const effectsBefore = (await serviceRows('expense_view', shopQuery)).length;
const rotated = await expense(rotating, expensePayload('supplies'), { membership: oldMembership });
assert.equal(outcome(rotated), 'needs_attention/actor_membership_revoked');
assert.equal(
  (await serviceRows('expense_view', shopQuery)).length,
  effectsBefore,
  'preservation created no expense',
);
assert.equal(
  outcome(await expense(rotating, expensePayload('supplies'), { membership: null })),
  'rejected/not_authorized',
  'proof-less envelope is not executed under the replacement membership',
);
assert.equal(
  outcome(await expense(rotating, expensePayload('bank_charges', { description: 'Bank' }))),
  'accepted/expense_recorded',
  'the new membership can record under its own authority',
);

// ---------------------------------------------------------------------------
// Owner attention reader
// ---------------------------------------------------------------------------
const attention = async (token, args = {}) => {
  const body = { p_shop_id: shopId, ...args };
  let result = await request('/rest/v1/rpc/list_owner_expense_attention', {
    token,
    method: 'POST',
    body,
  });
  if (result.data?.code === '57014')
    result = await request('/rest/v1/rpc/list_owner_expense_attention', {
      token,
      method: 'POST',
      body,
    });
  assert.equal(result.response.status, 200, `list_owner_expense_attention: ${result.raw}`);
  return Array.isArray(result.data) ? result.data[0] : result.data;
};
const firstPage = await attention(owner.token, { p_limit: 50 });
const listed = new Map(firstPage.rows.map((row) => [row.operationId, row]));
assert.ok(listed.has(missingSession.operationId), 'missing-session attempt is listed');
assert.ok(listed.has(rotated.operationId), 'rotation-preserved attempt is listed');
const bankCharges = [...listed.values()].find((row) => row.categoryCode === 'bank_charges');
assert.ok(bankCharges, 'the Worker policy mismatch is listed');
assert.equal(bankCharges.amountCents, '500');
assert.equal(bankCharges.state, 'needs_attention');
for (const row of firstPage.rows)
  assert.deepEqual(
    Object.keys(row).sort(),
    [
      'amountCents',
      'businessDate',
      'categoryCode',
      'categoryLabel',
      'clientCreatedAt',
      'operationId',
      'processedAt',
      'receivedAt',
      'resultCode',
      'sessionId',
      'state',
    ],
    'attention rows carry no actor, device, hash, payload or note',
  );
assert.ok(!JSON.stringify(firstPage).includes('Other: Bread'));
for (const excluded of [depsOperationId])
  assert.ok(
    !listed.has(excluded),
    'malformed (dependency) rejected submissions are not amount-bearing',
  );
for (const who of [worker1, outsider, revokedOwner]) {
  const page = await attention(who.token);
  assert.deepEqual(page.rows, []);
  assert.equal(page.totalCount, '0');
}
assert.ok((await attention(serviceKey)).rows.length > 0, 'service_role keeps the internal reader');

// More than 200 qualifying rows stay discoverable page by page.
const before = Number((await attention(owner.token)).totalCount);
for (let index = 0; index < 230; index++)
  await expense(worker1, expensePayload('supplies'), { session: randomUUID() });
const seen = new Set();
let cursor = null;
let pages = 0;
for (;;) {
  pages += 1;
  const page = await attention(owner.token, {
    p_limit: 50,
    ...(cursor
      ? { p_after_received_at: cursor.receivedAt, p_after_operation_id: cursor.operationId }
      : {}),
  });
  for (const row of page.rows) {
    assert.ok(!seen.has(row.operationId), 'pagination never repeats a row');
    seen.add(row.operationId);
  }
  assert.equal(page.totalCount, String(before + 230));
  if (!page.hasMore) break;
  cursor = page.nextCursor;
  assert.ok(cursor, 'a page with more rows carries a cursor');
  assert.ok(pages < 20);
}
assert.equal(seen.size, before + 230, 'every qualifying row is discoverable beyond 200');
assert.ok(pages >= 5);

console.log(
  `Worker expense API passed: Worker v1 denial, Worker v2 policy, dependencies and sessions, lane safety, Sale isolation, read privacy, rotation preservation, Owner attention with ${seen.size} rows paginated.`,
);
