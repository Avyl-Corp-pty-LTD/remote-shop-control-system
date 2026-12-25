import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';
import {
  ownerActivityPageSchema,
  ownerAttentionPageSchema,
  ownerCashSummaryV2Schema,
} from '../packages/sync-contracts/src/owner-dashboard.ts';
import { isResumeRpc, withCurrentClosingAttempt } from './resume-shop-trading.mjs';
import { withCommittedFixture } from './with-committed-fixture.mjs';
import { seedHistoricalPurchase, seedHistoricalSupplier } from './historical-purchase-fixtures.mjs';

const env = localSupabaseEnvironment();
const url = requireLocalUrl(env.API_URL);
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'local API keys are available');
const sql = (statement) =>
  execFileSync(
    'psql',
    [env.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    {
      encoding: 'utf8',
    },
  ).trim();
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const canonicalDeposit = (shopId, depositId) => {
  const result = sql(`
    select jsonb_build_object(
      'id',id::text,'shop_id',shop_id::text,'shop_session_id',shop_session_id::text,
      'operation_id',operation_id::text,'custody_request_id',custody_request_id::text,
      'policy_id',policy_id::text,'amount_cents',amount_cents::text,
      'available_before_cents',available_before_cents::text,
      'petty_cash_target_cents',petty_cash_target_cents::text,
      'expected_deposit_cents',expected_deposit_cents::text,'variance_cents',variance_cents::text
    )::text
    from public.bank_deposits
    where shop_id=${q(shopId)} and id=${q(depositId)}
  `);
  return result ? JSON.parse(result) : null;
};
const depositSnapshot = (deposit) => ({
  available_before_cents: deposit.available_before_cents,
  petty_cash_target_cents: deposit.petty_cash_target_cents,
  expected_deposit_cents: deposit.expected_deposit_cents,
  amount_cents: deposit.amount_cents,
  variance_cents: deposit.variance_cents,
});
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
  return { response, body: await response.json().catch(() => null) };
}
const admin = (path, method, body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
const digitalProducts = new Set();
const usersById = new Map();
const depositActorCache = new Map();
const depositSequence = new Map();
const preparedDeposits = new Map();

async function depositActor(member, shopId) {
  const key = `${shopId}:${member.id}`;
  const cached = depositActorCache.get(key);
  if (cached) return cached;
  const membership = await admin(
    `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${member.id}&revoked_at=is.null&select=id`,
    'GET',
  );
  assert.equal(membership.response.status, 200, JSON.stringify(membership.body));
  assert.equal(membership.body.length, 1, `deposit participant has one membership in ${shopId}`);
  const actor = { membershipId: membership.body[0].id, deviceId: randomUUID() };
  await call(member.token, 'register_device_actor', {
    p_shop_id: shopId,
    p_device_id: actor.deviceId,
  });
  depositActorCache.set(key, actor);
  return actor;
}

function custodyOperation(member, shopId, sessionId, actor, operationType, payload) {
  const key = `${shopId}:${member.id}`;
  const localSequence = (depositSequence.get(key) ?? 0) + 1;
  depositSequence.set(key, localSequence);
  return {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType,
    payloadVersion: 1,
    shopId,
    actorId: member.id,
    actorMembershipId: actor.membershipId,
    deviceId: actor.deviceId,
    localSequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}

async function prepareCurrentDeposit(envelope) {
  if (envelope.payloadVersion === 2) return envelope;
  const key = `${envelope.shopId}:${envelope.operationId}`;
  if (preparedDeposits.has(key)) return preparedDeposits.get(key);
  const preparation = (async () => {
    const worker = usersById.get(envelope.actorId);
    assert.ok(worker, 'deposit fixture actor was created by this test suite');
    const ownerRow = await admin(
      `/rest/v1/shop_memberships?shop_id=eq.${envelope.shopId}&role=eq.owner&revoked_at=is.null&select=user_id`,
      'GET',
    );
    assert.equal(ownerRow.response.status, 200, JSON.stringify(ownerRow.body));
    assert.ok(ownerRow.body.length > 0, 'deposit fixture shop has an Owner');
    const owner = usersById.get(ownerRow.body[0].user_id);
    assert.ok(owner, 'deposit fixture Owner was created by this test suite');

    const requestId = randomUUID();
    const amountCents = envelope.payload.amountCents;
    const workerActor = await depositActor(worker, envelope.shopId);
    const ownerActor = await depositActor(owner, envelope.shopId);
    const amountIsValid =
      typeof amountCents === 'string' &&
      /^[1-9][0-9]{0,18}$/u.test(amountCents) &&
      BigInt(amountCents) <= 9223372036854775807n;
    if (amountIsValid) {
      const requestEnvelope = custodyOperation(
        worker,
        envelope.shopId,
        envelope.shopSessionId,
        workerActor,
        'cash_deposit.request',
        { requestId, amountCents },
      );
      const requestResult = await call(worker.token, 'cash_deposit_command', {
        p_envelope: requestEnvelope,
      });
      assert.equal(requestResult.state, 'accepted', 'current deposit fixture request is accepted');
      const approvalEnvelope = custodyOperation(
        owner,
        envelope.shopId,
        envelope.shopSessionId,
        ownerActor,
        'cash_deposit.decision',
        {
          requestId,
          decision: 'approve',
          amountCents,
          custodianUserId: worker.id,
        },
      );
      const approvalResult = await call(owner.token, 'cash_deposit_command', {
        p_envelope: approvalEnvelope,
      });
      assert.equal(
        approvalResult.state,
        'accepted',
        'current deposit fixture approval is accepted',
      );
    }

    envelope.actorMembershipId = workerActor.membershipId;
    envelope.deviceId = workerActor.deviceId;
    const workerKey = `${envelope.shopId}:${worker.id}`;
    const depositSequenceNumber = (depositSequence.get(workerKey) ?? 0) + 1;
    depositSequence.set(workerKey, depositSequenceNumber);
    envelope.localSequence = depositSequenceNumber;
    envelope.payloadVersion = 2;
    envelope.payload = {
      depositId: envelope.payload.depositId,
      requestId,
      custodianUserId: worker.id,
      amountCents,
    };
    return envelope;
  })();
  preparedDeposits.set(key, preparation);
  return preparation;
}

const rpc = async (token, name, args) => {
  if (isResumeRpc(name)) args = withCurrentClosingAttempt(args, sql);
  if (
    (name === 'bank_deposit_record' || name === 'cash_with_local_fault') &&
    args.p_envelope?.operationType === 'bank_deposit.record'
  )
    args.p_envelope = await prepareCurrentDeposit(args.p_envelope);
  const targetName =
    name === 'create_sale' &&
    args.p_envelope?.payload?.lines?.some((line) => digitalProducts.has(line.productId))
      ? 'record_digital_sale'
      : name;
  return request(`/rest/v1/rpc/${targetName}`, { token, method: 'POST', body: args });
};
async function user(label) {
  const email = `cash-${label}-${randomUUID()}@example.test`;
  const password = `Cash-${randomUUID()}-Aa9!`;
  const createUser = {
    email,
    password,
    email_confirm: true,
  };
  let made = await admin('/auth/v1/admin/users', 'POST', createUser);
  if (made.response.status === 504) {
    const existingId = sql(`select id::text from auth.users where email=${q(email)} limit 1`);
    if (existingId) made = { response: { status: 200 }, body: { id: existingId } };
    else made = await admin('/auth/v1/admin/users', 'POST', createUser);
  }
  assert.equal(made.response.status, 200, JSON.stringify(made.body));
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.body));
  const result = { id: made.body.id, token: login.body.access_token };
  usersById.set(result.id, result);
  return result;
}
async function call(token, name, args) {
  const r = await rpc(token, name, args);
  assert.equal(r.response.status, 200, JSON.stringify(r.body));
  return Array.isArray(r.body) ? r.body[0] : r.body;
}
async function rows(token, table, query) {
  const safeTable =
    {
      sale_payments: 'sale_payment_view',
      expenses: 'expense_view',
      bank_deposits: 'bank_deposit_view',
      cash_counts: 'cash_count_view',
      cash_opening_floats: 'cash_opening_float_view',
      cash_movements: 'cash_movement_view',
      cash_policies: 'cash_policy_view',
    }[table] ?? table;
  const r = await request(`/rest/v1/${safeTable}?${query}`, { token });
  assert.equal(r.response.status, 200, JSON.stringify(r.body));
  return r.body;
}
async function serviceRows(table, query) {
  const safeTable =
    {
      sale_payments: 'sale_payment_view',
      expenses: 'expense_view',
      bank_deposits: 'bank_deposit_view',
      cash_counts: 'cash_count_view',
      cash_opening_floats: 'cash_opening_float_view',
      cash_movements: 'cash_movement_view',
      cash_policies: 'cash_policy_view',
    }[table] ?? table;
  const r = await admin(`/rest/v1/${safeTable}?${query}`, 'GET');
  assert.equal(r.response.status, 200, JSON.stringify(r.body));
  return r.body;
}
async function assertNoFinancialOperationEffects(operation, ids, label) {
  const checks = [
    [
      'operations',
      `shop_id=eq.${shopId}&operation_id=eq.${operation.operationId}&select=operation_id`,
    ],
    [
      'operation_payloads',
      `shop_id=eq.${shopId}&operation_id=eq.${operation.operationId}&select=operation_id`,
    ],
    ['sales', `shop_id=eq.${shopId}&operation_id=eq.${operation.operationId}&select=id`],
    ['sale_payments', `shop_id=eq.${shopId}&operation_id=eq.${operation.operationId}&select=id`],
    [
      'inventory_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${operation.operationId}&select=id`,
    ],
    ['cash_movements', `shop_id=eq.${shopId}&operation_id=eq.${operation.operationId}&select=id`],
  ];
  if (ids.saleId)
    checks.push(['sale_lines', `shop_id=eq.${shopId}&sale_id=eq.${ids.saleId}&select=id`]);
  if (ids.expenseId)
    checks.push(['expenses', `shop_id=eq.${shopId}&id=eq.${ids.expenseId}&select=id`]);
  if (ids.depositId)
    checks.push(['bank_deposits', `shop_id=eq.${shopId}&id=eq.${ids.depositId}&select=id`]);
  if (ids.countId)
    checks.push(['cash_counts', `shop_id=eq.${shopId}&id=eq.${ids.countId}&select=id`]);
  for (const [table, query] of checks) {
    const result =
      table === 'operation_payloads'
        ? await serviceRows(table, query)
        : await rows(owner.token, table, query);
    assert.equal(result.length, 0, `${label} leaves no ${table}`);
  }
}
const owner = await user('owner');
const worker = await user('worker');
const shopId = randomUUID();
const sessionId = randomUUID();
const now = new Date().toISOString();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: shopId, name: 'Synthetic Cash Control' })).response
    .status,
  201,
);
for (const [u, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
])
  assert.equal(
    (await admin('/rest/v1/shop_memberships', 'POST', { shop_id: shopId, user_id: u.id, role }))
      .response.status,
    201,
  );
await call(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
const beforeFloat = await rows(
  owner.token,
  'cash_position_view',
  `shop_id=eq.${shopId}&shop_session_id=eq.${sessionId}&select=basis_cents,basis_source,expected_cash_cents,cash_control_enabled`,
);
assert.deepEqual(beforeFloat, [
  {
    basis_cents: null,
    basis_source: 'no_basis',
    expected_cash_cents: null,
    cash_control_enabled: false,
  },
]);
const policyId = randomUUID();
const policyResult = await call(owner.token, 'set_cash_policy', {
  p_shop_id: shopId,
  p_policy_id: policyId,
  p_petty_cash_target_cents: '15000',
  p_banking_weekdays: [3, 6],
});
assert.equal(policyResult.petty_cash_target_cents, '15000');
assert.equal(typeof policyResult.petty_cash_target_cents, 'string');
await call(owner.token, 'record_opening_cash_float', {
  p_shop_id: shopId,
  p_float_id: randomUUID(),
  p_shop_session_id: sessionId,
  p_amount_cents: '115000',
});
const openingBasis = await rows(
  owner.token,
  'cash_position_view',
  `shop_id=eq.${shopId}&shop_session_id=eq.${sessionId}&select=basis_cents,basis_source,cash_control_enabled`,
);
assert.deepEqual(openingBasis, [
  { basis_cents: '115000', basis_source: 'opening_float', cash_control_enabled: true },
]);
const repeatFloat = await call(owner.token, 'record_opening_cash_float', {
  p_shop_id: shopId,
  p_float_id: (await rows(owner.token, 'cash_opening_floats', `shop_id=eq.${shopId}&select=id`))[0]
    .id,
  p_shop_session_id: sessionId,
  p_amount_cents: '115000',
});
assert.equal(repeatFloat.amount_cents, '115000');
const secondFloat = await rpc(owner.token, 'record_opening_cash_float', {
  p_shop_id: shopId,
  p_float_id: randomUUID(),
  p_shop_session_id: sessionId,
  p_amount_cents: '1',
});
assert.notEqual(secondFloat.response.status, 200, 'a different float cannot become an adjustment');
const workerFloat = await rpc(worker.token, 'record_opening_cash_float', {
  p_shop_id: shopId,
  p_float_id: randomUUID(),
  p_shop_session_id: sessionId,
  p_amount_cents: '1',
});
assert.notEqual(workerFloat.response.status, 200, 'Worker cannot initialize opening float');
assert.equal(
  (await rows(owner.token, 'cash_opening_floats', `shop_id=eq.${shopId}&select=id`)).length,
  1,
);
const workerConfig = await rpc(worker.token, 'set_cash_policy', {
  p_shop_id: shopId,
  p_policy_id: randomUUID(),
  p_petty_cash_target_cents: '0',
  p_banking_weekdays: [1],
});
assert.notEqual(workerConfig.response.status, 200, 'Worker cannot set cash policy');
await call(owner.token, 'activate_shop_session', { p_session_id: sessionId });
let seq = 0;
const deviceId = randomUUID();
function envelope(type, payload, envelopeSession = sessionId) {
  return {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: type,
    payloadVersion: 1,
    shopId,
    actorId: worker.id,
    deviceId,
    localSequence: ++seq,
    shopSessionId: envelopeSession,
    clientCreatedAt: now,
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}
// Sprint 11.3: Worker expense.record v1 is denied. The v1 ledger semantics below
// (overflow, non_till, faults, replay) are exercised as Owner v1, which is unchanged.
const ownerEnvelope = (type, payload, envelopeSession = sessionId) => ({
  ...envelope(type, payload, envelopeSession),
  actorId: owner.id,
});
const cardProduct = randomUUID();
digitalProducts.add(cardProduct);
await call(owner.token, 'create_product', {
  p_product_id: cardProduct,
  p_shop_id: shopId,
  p_name: 'Synthetic card item',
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
const rollbackPhysicalProduct = randomUUID();
const rollbackPhysicalPrice = randomUUID();
await call(owner.token, 'create_product', {
  p_product_id: rollbackPhysicalProduct,
  p_shop_id: shopId,
  p_name: 'Synthetic rollback stock item',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: rollbackPhysicalPrice,
  p_price_cents: 100,
});
const rollbackOpeningEnvelope = envelope('inventory.opening_balance', {
  openingId: randomUUID(),
  lines: [
    { lineId: randomUUID(), productId: rollbackPhysicalProduct, quantityThousandths: '5000' },
  ],
});
rollbackOpeningEnvelope.actorId = owner.id;
assert.equal(
  (await call(owner.token, 'inventory_opening_balance', { p_envelope: rollbackOpeningEnvelope }))
    .state,
  'accepted',
  'physical sale rollback fixture has valid stock',
);
const cardSaleEnv = {
  ...envelope('sale.create', {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: cardProduct,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '100',
      },
    ],
    payments: [
      { paymentId: randomUUID(), method: 'card', amountCents: '100', terminalApproved: true },
    ],
  }),
  payloadVersion: 2,
};
const cardSale = await call(worker.token, 'create_sale', { p_envelope: cardSaleEnv });
assert.equal(cardSale.state, 'accepted', JSON.stringify(cardSale));
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${cardSale.operationId}&select=id`,
    )
  ).length,
  0,
  'card sale creates no till movement',
);
const cashReplayEnv = {
  ...envelope('sale.create', {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: cardProduct,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '250',
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '250' }],
  }),
  payloadVersion: 2,
};
const cashReplayResults = await Promise.all(
  Array.from({ length: 10 }, () => rpc(worker.token, 'create_sale', { p_envelope: cashReplayEnv })),
);
for (const result of cashReplayResults)
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
assert.equal(
  (
    await rows(
      owner.token,
      'sales',
      `shop_id=eq.${shopId}&operation_id=eq.${cashReplayEnv.operationId}&select=id`,
    )
  ).length,
  1,
);
assert.equal(
  (
    await rows(
      owner.token,
      'sale_payments',
      `shop_id=eq.${shopId}&sale_id=eq.${cashReplayEnv.payload.saleId}&select=id`,
    )
  ).length,
  1,
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${cashReplayEnv.operationId}&select=id,signed_delta_cents`,
    )
  ).length,
  1,
);
assert.deepEqual(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${cashReplayEnv.operationId}&select=signed_delta_cents`,
    )
  )[0],
  { signed_delta_cents: '250' },
);
for (const fault of [
  'after_sale_payment',
  'after_cash_movement',
  'finish_operation',
  'deferred',
  'unknown_unique',
]) {
  const saleFaultEnv = {
    ...envelope('sale.create', {
      saleId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId: cardProduct,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: '100',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
    }),
    payloadVersion: 2,
  };
  const failed = await rpc(worker.token, 'cash_with_local_fault', {
    p_envelope: saleFaultEnv,
    p_fault: fault,
  });
  assert.ok(failed.response.status >= 400, `sale ${fault} fault aborts request`);
  if (fault === 'unknown_unique') assert.equal(failed.body.code, '23505');
  if (fault === 'deferred') {
    assert.equal(failed.body.code, 'P0001');
    assert.match(failed.body.message, /local deferred cash fault/);
  }
  for (const [table, queryKey] of [
    ['operations', 'operation_id'],
    ['operation_payloads', 'operation_id'],
    ['sales', 'operation_id'],
    ['sale_lines', `sale_id=eq.${saleFaultEnv.payload.saleId}&shop_id=eq.${shopId}&select=sale_id`],
    ['sale_payments', 'operation_id'],
    ['inventory_movements', 'operation_id'],
    ['cash_movements', 'operation_id'],
  ]) {
    const query = queryKey.includes('=')
      ? queryKey
      : `shop_id=eq.${shopId}&${queryKey}=eq.${saleFaultEnv.operationId}&select=${queryKey}`;
    const found =
      table === 'operation_payloads'
        ? await serviceRows(table, query)
        : await rows(owner.token, table, query);
    assert.equal(found.length, 0, `${fault} leaves no ${table} row`);
  }
  const retry = await call(worker.token, 'create_sale', { p_envelope: saleFaultEnv });
  assert.equal(retry.state, 'accepted', `${fault} retry accepts the same operation`);
  const saleReplay = await call(worker.token, 'create_sale', { p_envelope: saleFaultEnv });
  assert.equal(saleReplay.replayed, true, `${fault} retry replays deterministically`);
  assert.equal(
    (
      await rows(
        worker.token,
        'sales',
        `shop_id=eq.${shopId}&operation_id=eq.${saleFaultEnv.operationId}&select=id`,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await rows(
        worker.token,
        'sale_lines',
        `shop_id=eq.${shopId}&sale_id=eq.${saleFaultEnv.payload.saleId}&select=id`,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await rows(
        worker.token,
        'sale_payments',
        `shop_id=eq.${shopId}&operation_id=eq.${saleFaultEnv.operationId}&select=id`,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await rows(
        owner.token,
        'cash_movements',
        `shop_id=eq.${shopId}&operation_id=eq.${saleFaultEnv.operationId}&select=id`,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await rows(
        owner.token,
        'inventory_movements',
        `shop_id=eq.${shopId}&operation_id=eq.${saleFaultEnv.operationId}&select=id`,
      )
    ).length,
    0,
  );
}
const failedThenChangedSale = {
  ...envelope('sale.create', {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: cardProduct,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '70',
      },
    ],
    payments: [
      { paymentId: randomUUID(), method: 'card', amountCents: '70', terminalApproved: true },
    ],
  }),
  payloadVersion: 2,
};
const failedThenChangedResult = await rpc(worker.token, 'cash_with_local_fault', {
  p_envelope: failedThenChangedSale,
  p_fault: 'after_sale_payment',
});
assert.ok(failedThenChangedResult.response.status >= 400);
await assertNoFinancialOperationEffects(
  failedThenChangedSale,
  { saleId: failedThenChangedSale.payload.saleId },
  'failed sale before changed-payload retry',
);
const changedAfterFailure = structuredClone(failedThenChangedSale);
changedAfterFailure.payload.lines[0].unitPriceCents = '71';
changedAfterFailure.payload.payments[0].amountCents = '71';
const changedAfterFailureResult = await call(worker.token, 'create_sale', {
  p_envelope: changedAfterFailure,
});
assert.equal(
  changedAfterFailureResult.state,
  'accepted',
  'fully rolled-back operation ID may accept changed payload',
);
const changedAfterFailureReplay = await call(worker.token, 'create_sale', {
  p_envelope: changedAfterFailure,
});
assert.equal(changedAfterFailureReplay.replayed, true);
const changedAfterSuccess = structuredClone(changedAfterFailure);
changedAfterSuccess.payload.lines[0].unitPriceCents = '72';
changedAfterSuccess.payload.payments[0].amountCents = '72';
const successfulPayloadConflict = await rpc(worker.token, 'create_sale', {
  p_envelope: changedAfterSuccess,
});
assert.equal(successfulPayloadConflict.response.status, 200);
assert.equal(successfulPayloadConflict.body.code, 'operation_id_conflict');
const physicalSaleFaultEnv = {
  ...envelope('sale.create', {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: rollbackPhysicalProduct,
        pricingMode: 'fixed',
        priceId: rollbackPhysicalPrice,
        expectedLineTotalCents: '100',
        quantityThousandths: '1000',
      },
    ],
    payments: [
      { paymentId: randomUUID(), method: 'card', amountCents: '100', terminalApproved: true },
    ],
  }),
  payloadVersion: 2,
};
const physicalInventoryFault = await rpc(worker.token, 'cash_with_local_fault', {
  p_envelope: physicalSaleFaultEnv,
  p_fault: 'after_inventory_movement',
});
assert.ok(
  physicalInventoryFault.response.status >= 400,
  'physical sale fails after inventory effect',
);
await assertNoFinancialOperationEffects(
  physicalSaleFaultEnv,
  { saleId: physicalSaleFaultEnv.payload.saleId },
  'sale after inventory fault',
);
const physicalSaleRetry = await call(worker.token, 'create_sale', {
  p_envelope: physicalSaleFaultEnv,
});
assert.equal(physicalSaleRetry.state, 'accepted', 'physical sale retries after inventory rollback');
assert.equal(
  (
    await rows(
      owner.token,
      'inventory_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${physicalSaleFaultEnv.operationId}&select=id`,
    )
  ).length,
  1,
  'physical sale retry creates one inventory movement',
);
assert.equal(
  (
    await rows(
      worker.token,
      'sales',
      `shop_id=eq.${shopId}&operation_id=eq.${physicalSaleFaultEnv.operationId}&select=id`,
    )
  ).length,
  1,
);
assert.equal(
  (
    await rows(
      worker.token,
      'sale_lines',
      `shop_id=eq.${shopId}&sale_id=eq.${physicalSaleFaultEnv.payload.saleId}&select=id`,
    )
  ).length,
  1,
);
assert.equal(
  (
    await rows(
      worker.token,
      'sale_payments',
      `shop_id=eq.${shopId}&operation_id=eq.${physicalSaleFaultEnv.operationId}&select=id`,
    )
  ).length,
  1,
);
assert.equal(
  (await call(worker.token, 'create_sale', { p_envelope: physicalSaleFaultEnv })).replayed,
  true,
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${physicalSaleFaultEnv.operationId}&select=id`,
    )
  ).length,
  0,
  'physical card sale retry creates no cash movement',
);
const expenseEnvelope = ownerEnvelope('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'utilities',
  description: 'Shop electricity',
  amountCents: '500',
  paymentSource: 'till_cash',
});
const injectedExpense = await rpc(owner.token, 'cash_with_local_fault', {
  p_envelope: expenseEnvelope,
  p_fault: 'after_expense',
});
assert.ok(injectedExpense.response.status >= 400, 'expense insertion fault aborts request');
await assertNoFinancialOperationEffects(
  expenseEnvelope,
  { expenseId: expenseEnvelope.payload.expenseId },
  'expense after-insert fault',
);
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&id=eq.${expenseEnvelope.payload.expenseId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (
    await rows(
      worker.token,
      'operations',
      `shop_id=eq.${shopId}&operation_id=eq.${expenseEnvelope.operationId}&select=operation_id`,
    )
  ).length,
  0,
);
const expense = await call(owner.token, 'expense_record', { p_envelope: expenseEnvelope });
assert.equal(expense.state, 'accepted', JSON.stringify(expense));
assert.equal(expense.code, 'expense_recorded');
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: expenseEnvelope })).replayed,
  true,
);
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&id=eq.${expenseEnvelope.payload.expenseId}&select=id`,
    )
  ).length,
  1,
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${expenseEnvelope.operationId}&select=id`,
    )
  ).length,
  1,
);
const finishFaultEnv = ownerEnvelope('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'other',
  description: 'Finish fault',
  amountCents: '10',
  paymentSource: 'non_till',
});
const expenseUnknownUnique = await rpc(owner.token, 'cash_with_local_fault', {
  p_envelope: finishFaultEnv,
  p_fault: 'unknown_unique',
});
assert.equal(expenseUnknownUnique.response.status, 409);
assert.equal(expenseUnknownUnique.body.code, '23505');
for (const [table, query] of [
  [
    'operations',
    `shop_id=eq.${shopId}&operation_id=eq.${finishFaultEnv.operationId}&select=operation_id`,
  ],
  [
    'operation_payloads',
    `shop_id=eq.${shopId}&operation_id=eq.${finishFaultEnv.operationId}&select=operation_id`,
  ],
  ['expenses', `shop_id=eq.${shopId}&id=eq.${finishFaultEnv.payload.expenseId}&select=id`],
  [
    'cash_movements',
    `shop_id=eq.${shopId}&operation_id=eq.${finishFaultEnv.operationId}&select=id`,
  ],
]) {
  const found =
    table === 'operation_payloads'
      ? await serviceRows(table, query)
      : await rows(owner.token, table, query);
  assert.equal(found.length, 0, `unknown expense unique leaves no ${table}`);
}
const finishFault = await rpc(owner.token, 'cash_with_local_fault', {
  p_envelope: finishFaultEnv,
  p_fault: 'finish_operation',
});
assert.ok(finishFault.response.status >= 400, 'finish_operation fault aborts expense transaction');
await assertNoFinancialOperationEffects(
  finishFaultEnv,
  { expenseId: finishFaultEnv.payload.expenseId },
  'expense finish fault',
);
assert.equal(
  (
    await rows(
      worker.token,
      'operations',
      `shop_id=eq.${shopId}&operation_id=eq.${finishFaultEnv.operationId}&select=operation_id`,
    )
  ).length,
  0,
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: finishFaultEnv })).code,
  'expense_recorded',
  'same operation retries after finish rollback',
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: finishFaultEnv })).replayed,
  true,
);
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&id=eq.${finishFaultEnv.payload.expenseId}&select=id`,
    )
  ).length,
  1,
);
const deferredFaultEnv = ownerEnvelope('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'other',
  description: 'Deferred fault',
  amountCents: '1',
  paymentSource: 'till_cash',
});
const movementFault = await rpc(owner.token, 'cash_with_local_fault', {
  p_envelope: deferredFaultEnv,
  p_fault: 'after_movement',
});
assert.ok(movementFault.response.status >= 400, 'expense cash movement fault aborts request');
await assertNoFinancialOperationEffects(
  deferredFaultEnv,
  { expenseId: deferredFaultEnv.payload.expenseId },
  'expense after-movement fault',
);
const deferredFault = await rpc(owner.token, 'cash_with_local_fault', {
  p_envelope: deferredFaultEnv,
  p_fault: 'deferred',
});
assert.ok(
  deferredFault.response.status >= 400,
  'deferred cash invariant fault aborts expense transaction',
);
assert.equal(deferredFault.body.code, 'P0001');
assert.match(deferredFault.body.message, /local deferred cash fault/);
await assertNoFinancialOperationEffects(
  deferredFaultEnv,
  { expenseId: deferredFaultEnv.payload.expenseId },
  'expense deferred fault',
);
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&id=eq.${deferredFaultEnv.payload.expenseId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: deferredFaultEnv })).code,
  'expense_recorded',
  'same operation retries after deferred rollback',
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: deferredFaultEnv })).replayed,
  true,
);
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&id=eq.${deferredFaultEnv.payload.expenseId}&select=id`,
    )
  ).length,
  1,
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${deferredFaultEnv.operationId}&select=id`,
    )
  ).length,
  1,
);
const nonTillFaultEnv = ownerEnvelope('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'utilities',
  description: 'Non till path rollback',
  amountCents: '80',
  paymentSource: 'non_till',
});
const nonTillFault = await rpc(owner.token, 'cash_with_local_fault', {
  p_envelope: nonTillFaultEnv,
  p_fault: 'after_expense',
});
assert.ok(nonTillFault.response.status >= 400);
await assertNoFinancialOperationEffects(
  nonTillFaultEnv,
  { expenseId: nonTillFaultEnv.payload.expenseId },
  'non-till expense rollback',
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: nonTillFaultEnv })).code,
  'expense_recorded',
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${nonTillFaultEnv.operationId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: nonTillFaultEnv })).replayed,
  true,
);
const expenseReplayEnv = ownerEnvelope('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'supplies',
  description: 'Non-cash replay',
  amountCents: '250',
  paymentSource: 'non_till',
});
const expenseReplay = await Promise.all(
  Array.from({ length: 10 }, () =>
    rpc(owner.token, 'expense_record', { p_envelope: expenseReplayEnv }),
  ),
);
for (const r of expenseReplay) assert.equal(r.response.status, 200, JSON.stringify(r.body));
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&id=eq.${expenseReplayEnv.payload.expenseId}&select=id`,
    )
  ).length,
  1,
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${expenseReplayEnv.operationId}&select=id`,
    )
  ).length,
  0,
);
const bankedOn = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Johannesburg',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
const firstDepositEnvelope = envelope('bank_deposit.record', {
  depositId: randomUUID(),
  amountCents: '60000',
  bankedOn,
});
const depositFault = await rpc(worker.token, 'cash_with_local_fault', {
  p_envelope: firstDepositEnvelope,
  p_fault: 'unknown_unique',
});
assert.equal(
  depositFault.response.status,
  409,
  'unknown deposit uniqueness remains a raw database error',
);
assert.equal(depositFault.body.code, '23505');
const depositInsertFault = await rpc(worker.token, 'cash_with_local_fault', {
  p_envelope: firstDepositEnvelope,
  p_fault: 'after_deposit',
});
assert.ok(depositInsertFault.response.status >= 400, 'deposit insertion fault aborts request');
await assertNoFinancialOperationEffects(
  firstDepositEnvelope,
  { depositId: firstDepositEnvelope.payload.depositId },
  'deposit after-insert fault',
);
for (const fault of ['after_movement', 'finish_operation', 'deferred']) {
  const failed = await rpc(worker.token, 'cash_with_local_fault', {
    p_envelope: firstDepositEnvelope,
    p_fault: fault,
  });
  assert.ok(failed.response.status >= 400, `deposit ${fault} fault aborts request`);
  if (fault === 'deferred') {
    assert.equal(failed.body.code, 'P0001');
    assert.match(failed.body.message, /local deferred cash fault/);
  }
  await assertNoFinancialOperationEffects(
    firstDepositEnvelope,
    { depositId: firstDepositEnvelope.payload.depositId },
    `deposit ${fault} fault`,
  );
  assert.equal(
    (
      await rows(
        owner.token,
        'bank_deposits',
        `shop_id=eq.${shopId}&id=eq.${firstDepositEnvelope.payload.depositId}&select=id`,
      )
    ).length,
    0,
  );
  assert.equal(
    (
      await rows(
        owner.token,
        'cash_movements',
        `shop_id=eq.${shopId}&operation_id=eq.${firstDepositEnvelope.operationId}&select=id`,
      )
    ).length,
    0,
  );
  assert.equal(
    (
      await rows(
        worker.token,
        'operations',
        `shop_id=eq.${shopId}&operation_id=eq.${firstDepositEnvelope.operationId}&select=operation_id`,
      )
    ).length,
    0,
  );
  assert.equal(
    (
      await serviceRows(
        'operation_payloads',
        `shop_id=eq.${shopId}&operation_id=eq.${firstDepositEnvelope.operationId}&select=operation_id`,
      )
    ).length,
    0,
  );
}
assert.equal(
  (
    await rows(
      owner.token,
      'bank_deposits',
      `shop_id=eq.${shopId}&id=eq.${firstDepositEnvelope.payload.depositId}&select=id`,
    )
  ).length,
  0,
);
const firstDeposit = await call(worker.token, 'bank_deposit_record', {
  p_envelope: firstDepositEnvelope,
});
assert.equal(firstDeposit.state, 'accepted', JSON.stringify(firstDeposit));
assert.equal(
  (await call(worker.token, 'bank_deposit_record', { p_envelope: firstDepositEnvelope })).replayed,
  true,
);
assert.equal(
  (
    await rows(
      owner.token,
      'bank_deposits',
      `shop_id=eq.${shopId}&id=eq.${firstDepositEnvelope.payload.depositId}&select=id`,
    )
  ).length,
  0,
  'unsettled custody handovers stay out of the legacy settled-deposit view',
);
assert.ok(canonicalDeposit(shopId, firstDepositEnvelope.payload.depositId));
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${firstDepositEnvelope.operationId}&select=id`,
    )
  ).length,
  1,
);
const parallelDepositEnvelopes = [
  envelope('bank_deposit.record', { depositId: randomUUID(), amountCents: '10000', bankedOn }),
  envelope('bank_deposit.record', { depositId: randomUUID(), amountCents: '5000', bankedOn }),
];
const parallelDeposits = await Promise.all(
  parallelDepositEnvelopes.map((p_envelope) =>
    rpc(worker.token, 'bank_deposit_record', { p_envelope }),
  ),
);
for (const r of parallelDeposits) {
  assert.equal(r.response.status, 200, JSON.stringify(r.body));
  assert.equal((Array.isArray(r.body) ? r.body[0] : r.body).state, 'accepted');
}
const depositReplayEnv = envelope('bank_deposit.record', {
  depositId: randomUUID(),
  amountCents: '100',
  bankedOn,
});
const depositReplays = await Promise.all(
  Array.from({ length: 10 }, () =>
    rpc(worker.token, 'bank_deposit_record', { p_envelope: depositReplayEnv }),
  ),
);
for (const r of depositReplays) assert.equal(r.response.status, 200, JSON.stringify(r.body));
assert.equal(
  (
    await rows(
      owner.token,
      'bank_deposits',
      `shop_id=eq.${shopId}&id=eq.${depositReplayEnv.payload.depositId}&select=id`,
    )
  ).length,
  0,
  'an unsettled replay remains absent from the legacy settled-deposit view',
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${depositReplayEnv.operationId}&select=id`,
    )
  ).length,
  1,
);
const deposits = await rows(
  owner.token,
  'bank_deposit_view',
  `shop_id=eq.${shopId}&select=id,shop_session_id,amount_cents,available_before_cents,expected_deposit_cents,variance_cents&order=recorded_at.asc`,
);
assert.equal(deposits.length, 0, 'new custody handovers are omitted from the legacy view');
const canonicalDeposits = JSON.parse(
  sql(`
    select coalesce(jsonb_agg(jsonb_build_object(
      'expected_deposit_cents',expected_deposit_cents::text,
      'variance_cents',variance_cents::text
    ) order by recorded_at,id),'[]'::jsonb)::text
    from public.bank_deposits
    where shop_id=${q(shopId)} and shop_session_id=${q(sessionId)} and custody_request_id is not null
  `),
);
const snapshots = canonicalDeposits
  .map((deposit) => BigInt(deposit.expected_deposit_cents))
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
assert.equal(snapshots.length, 4);
assert.equal(snapshots[0], 25249n);
assert.equal(snapshots[2], 40249n);
assert.equal(snapshots[3], 100249n);
assert.ok(snapshots[1] === 30249n || snapshots[1] === 35249n);
assert.equal(canonicalDeposits[0].variance_cents, '-40249');
await call(owner.token, 'begin_shop_closing', { p_session_id: sessionId });
const closingContext = await call(owner.token, 'owner_closing_context', {
  p_shop_id: shopId,
  p_session_id: sessionId,
});
assert.deepEqual(
  Object.keys(closingContext).sort(),
  ['asOf', 'closingAttemptSeq', 'closingStartedAt', 'sessionId', 'state'].sort(),
);
assert.equal(closingContext.state, 'closing');
assert.equal(closingContext.sessionId, sessionId);
assert.ok(Number.isInteger(closingContext.closingAttemptSeq));
const workerClosingContext = await rpc(worker.token, 'owner_closing_context', {
  p_shop_id: shopId,
  p_session_id: sessionId,
});
assert.equal(workerClosingContext.response.status, 403);
for (const token of [anonKey, serviceKey]) {
  const denied = await rpc(token, 'owner_closing_context', {
    p_shop_id: shopId,
    p_session_id: sessionId,
  });
  assert.notEqual(denied.response.status, 200);
}
const blockedClose = await rpc(owner.token, 'close_shop_session', { p_session_id: sessionId });
assert.notEqual(blockedClose.response.status, 200, 'cash controlled close is blocked before count');
const countEnvelope = envelope('cash.count', { countId: randomUUID(), countedCents: '35149' });
const countUnknownUnique = await rpc(worker.token, 'cash_with_local_fault', {
  p_envelope: countEnvelope,
  p_fault: 'unknown_unique',
});
assert.equal(countUnknownUnique.response.status, 409);
assert.equal(countUnknownUnique.body.code, '23505');
const countFault = await rpc(worker.token, 'cash_with_local_fault', {
  p_envelope: countEnvelope,
  p_fault: 'after_count',
});
assert.ok(countFault.response.status >= 400, 'count insertion fault aborts request');
await assertNoFinancialOperationEffects(
  countEnvelope,
  { countId: countEnvelope.payload.countId },
  'count after-insert fault',
);
for (const fault of ['finish_operation', 'deferred']) {
  const failed = await rpc(worker.token, 'cash_with_local_fault', {
    p_envelope: countEnvelope,
    p_fault: fault,
  });
  assert.ok(failed.response.status >= 400, `count ${fault} fault aborts request`);
  if (fault === 'deferred') {
    assert.equal(failed.body.code, 'P0001');
    assert.match(failed.body.message, /local deferred cash fault/);
  }
  await assertNoFinancialOperationEffects(
    countEnvelope,
    { countId: countEnvelope.payload.countId },
    `count ${fault} fault`,
  );
  assert.equal(
    (
      await rows(
        owner.token,
        'cash_counts',
        `shop_id=eq.${shopId}&id=eq.${countEnvelope.payload.countId}&select=id`,
      )
    ).length,
    0,
  );
  assert.equal(
    (
      await rows(
        worker.token,
        'operations',
        `shop_id=eq.${shopId}&operation_id=eq.${countEnvelope.operationId}&select=operation_id`,
      )
    ).length,
    0,
  );
  assert.equal(
    (
      await serviceRows(
        'operation_payloads',
        `shop_id=eq.${shopId}&operation_id=eq.${countEnvelope.operationId}&select=operation_id`,
      )
    ).length,
    0,
  );
}
assert.equal(
  (
    await rows(
      owner.token,
      'cash_counts',
      `shop_id=eq.${shopId}&id=eq.${countEnvelope.payload.countId}&select=id`,
    )
  ).length,
  0,
);
const count = await call(worker.token, 'cash_count', { p_envelope: countEnvelope });
assert.equal(count.state, 'accepted', JSON.stringify(count));
assert.equal(count.code, 'cash_counted');
assert.equal(
  (await call(worker.token, 'cash_count', { p_envelope: countEnvelope })).replayed,
  true,
);
const countReplays = await Promise.all(
  Array.from({ length: 10 }, () => rpc(worker.token, 'cash_count', { p_envelope: countEnvelope })),
);
for (const replay of countReplays) {
  assert.equal(replay.response.status, 200);
  const result = Array.isArray(replay.body) ? replay.body[0] : replay.body;
  assert.equal(result.state, 'accepted');
  assert.equal(result.replayed, true);
}
assert.equal(
  (
    await rows(
      owner.token,
      'cash_counts',
      `shop_id=eq.${shopId}&id=eq.${countEnvelope.payload.countId}&select=id`,
    )
  ).length,
  1,
  'count replay preserves exactly one immutable anchor',
);
const movements = await rows(
  owner.token,
  'cash_movements',
  `shop_id=eq.${shopId}&select=movement_type,signed_delta_cents`,
);
assert.equal(movements.length, 12);
assert.equal(
  movements.reduce((s, x) => s + BigInt(x.signed_delta_cents), 0n),
  -74851n,
);
const counts = await rows(
  owner.token,
  'cash_count_view',
  `shop_id=eq.${shopId}&select=expected_cents,counted_cents,variance_cents,is_effective_tip`,
);
assert.deepEqual(counts, [
  {
    expected_cents: '40149',
    counted_cents: '35149',
    variance_cents: '-5000',
    is_effective_tip: true,
  },
]);
const closed = await call(owner.token, 'close_shop_session', { p_session_id: sessionId });
assert.equal(closed.state, 'closed');
const countAttemptSeq = Number(
  sql(
    `select closing_attempt_seq from public.cash_counts where shop_id=${q(shopId)} and id=${q(countEnvelope.payload.countId)}`,
  ),
);
assert.equal(closingContext.closingAttemptSeq, countAttemptSeq);

const historicalSubject = await call(owner.token, 'owner_cash_variance_subject', {
  p_shop_id: shopId,
  p_cash_count_id: countEnvelope.payload.countId,
});
assert.deepEqual(
  Object.keys(historicalSubject).sort(),
  [
    'asOf',
    'attemptStatus',
    'businessDate',
    'closingAttemptSeq',
    'countId',
    'countedCents',
    'effective',
    'expectedCents',
    'ineligibleReason',
    'recordedAt',
    'reviewable',
    'sessionId',
    'sessionOrdinal',
    'varianceCents',
  ].sort(),
  'historical subject returns exactly its allow-listed evidence',
);
assert.deepEqual(
  [
    historicalSubject.countId,
    historicalSubject.sessionId,
    historicalSubject.closingAttemptSeq,
    historicalSubject.expectedCents,
    historicalSubject.countedCents,
    historicalSubject.varianceCents,
    historicalSubject.effective,
    historicalSubject.reviewable,
    historicalSubject.attemptStatus,
  ],
  [
    countEnvelope.payload.countId,
    sessionId,
    countAttemptSeq,
    '40149',
    '35149',
    '-5000',
    true,
    true,
    'CLOSED_SESSION',
  ],
  'historical subject returns stored exact money and attempt facts',
);
assert.equal(Object.hasOwn(historicalSubject, 'actor_user_id'), false);

// Sprint 12.0: Owner disposition is tied to this effective, non-zero canonical
// count. Compare the canonical accounting/close views around every revision.
const reviewSubject = {
  p_shop_id: shopId,
  p_session_id: sessionId,
  p_closing_attempt_seq: countAttemptSeq,
  p_cash_count_id: countEnvelope.payload.countId,
};
const accountingBeforeReview = {
  count: await rows(
    owner.token,
    'cash_count_view',
    `shop_id=eq.${shopId}&select=id,expected_cents,counted_cents,variance_cents,is_effective_tip`,
  ),
  movements: await rows(
    owner.token,
    'cash_movement_view',
    `shop_id=eq.${shopId}&select=id,signed_delta_cents&order=id`,
  ),
  deposits: await rows(
    owner.token,
    'bank_deposit_view',
    `shop_id=eq.${shopId}&select=id,amount_cents,expected_deposit_cents,variance_cents&order=id`,
  ),
  openingFloats: await rows(
    owner.token,
    'cash_opening_float_view',
    `shop_id=eq.${shopId}&select=id,shop_session_id,amount_cents&order=id`,
  ),
  positions: await rows(
    owner.token,
    'cash_position_view',
    `shop_id=eq.${shopId}&select=shop_session_id,basis_cents,basis_source,expected_cash_cents,ledger_watermark&order=shop_session_id`,
  ),
  reconciliation: await rows(
    owner.token,
    'cash_session_reconciliation_view',
    `shop_id=eq.${shopId}&select=shop_session_id,state,basis_cents,basis_source,movement_net_cents,expected_cash_cents,effective_count_id,counted_cents,variance_cents,closing_attempt_seq,count_valid&order=shop_session_id`,
  ),
  close: await call(owner.token, 'get_session_close_result', {
    p_shop_id: shopId,
    p_session_id: sessionId,
  }),
};
const reviewCommandId = randomUUID();
const reviewArgs = {
  ...reviewSubject,
  p_disposition: 'REVIEWED',
  p_note: 'Reviewed against the closing count.',
  p_expected_revision: 0,
  p_review_command_id: reviewCommandId,
};
const reviewResult = await call(owner.token, 'review_cash_variance', reviewArgs);
assert.deepEqual(
  [reviewResult.outcome, reviewResult.code, reviewResult.revision],
  ['ACCEPTED', 'accepted', 1],
);
assert.equal(
  reviewResult.current.disposition,
  'REVIEWED',
  'REVIEWED closes current operational attention',
);
assert.equal(reviewResult.current.status, 'CLOSED', 'REVIEWED reports the attention as closed');
for (const [label, invalidNote] of [
  ['right-to-left override', `safe\u202e note`],
  ['zero-width space', `safe\u200b note`],
  ['control character', `safe\u0001 note`],
]) {
  const invalidNoteCommandId = randomUUID();
  const invalidNoteResponse = await rpc(owner.token, 'review_cash_variance', {
    ...reviewArgs,
    p_note: invalidNote,
    p_review_command_id: invalidNoteCommandId,
  });
  assert.equal(invalidNoteResponse.response.status, 400, `${label} is rejected`);
  assert.equal(invalidNoteResponse.body.message, 'invalid_review_note');
  assert.equal(
    sql(
      `select count(*) from public.owner_cash_variance_reviews where shop_id=${q(shopId)} and cash_count_id=${q(countEnvelope.payload.countId)}`,
    ),
    '1',
    `${label} creates no review row`,
  );
  assert.equal(
    sql(
      `select count(*) from public.owner_cash_variance_review_commands where shop_id=${q(shopId)} and review_command_id=${q(invalidNoteCommandId)}`,
    ),
    '0',
    `${label} creates no command result`,
  );
}
assert.deepEqual(
  await call(owner.token, 'review_cash_variance', reviewArgs),
  reviewResult,
  'same command ID and request returns the same canonical result',
);
const changedReview = await call(owner.token, 'review_cash_variance', {
  ...reviewArgs,
  p_note: 'Changed request.',
});
assert.deepEqual(
  [changedReview.outcome, changedReview.code],
  ['CONFLICT', 'review_command_conflict'],
);
const reviewRowCount = () =>
  Number(
    sql(
      `select count(*) from public.owner_cash_variance_reviews where shop_id=${q(shopId)} and cash_count_id=${q(countEnvelope.payload.countId)}`,
    ),
  );
assert.equal(
  reviewRowCount(),
  1,
  'review replay or command conflict creates no duplicate revision',
);
assert.equal(
  sql(
    `select actor_user_id||':'||actor_role||':'||(actor_membership_id is not null)::text||':'||(recorded_at<=clock_timestamp())::text from public.owner_cash_variance_reviews where shop_id=${q(shopId)} and cash_count_id=${q(countEnvelope.payload.countId)} and revision=1`,
  ),
  `${owner.id}:owner:true:true`,
  'review row records the authenticated Owner, membership provenance and server time',
);
const staleReview = await call(owner.token, 'review_cash_variance', {
  ...reviewArgs,
  p_review_command_id: randomUUID(),
  p_expected_revision: 0,
});
assert.deepEqual(
  [staleReview.outcome, staleReview.code, staleReview.current.revision],
  ['REJECTED', 'disposition_stale', 1],
);
assert.equal(reviewRowCount(), 1, 'stale expected revision writes no review row');
const reviewState = await call(owner.token, 'get_cash_variance_review_state', {
  p_shop_id: shopId,
  p_cash_count_id: countEnvelope.payload.countId,
});
assert.deepEqual(
  [reviewState.revision, reviewState.status],
  [1, 'CLOSED'],
  'Owner review state reports the REVIEWED discrepancy as closed attention',
);
const reviewedOwnerCash = await call(owner.token, 'owner_cash_summary_v2', { p_shop_id: shopId });
ownerCashSummaryV2Schema.parse(reviewedOwnerCash);
assert.equal(reviewedOwnerCash.status, 'AVAILABLE');
assert.equal(reviewedOwnerCash.countState, 'SUBMITTED');
assert.deepEqual(reviewedOwnerCash.latestCount, {
  ...reviewedOwnerCash.latestCount,
  countId: countEnvelope.payload.countId,
  countedCents: '35149',
  expectedCents: '40149',
  varianceCents: '-5000',
});
assert.deepEqual(reviewedOwnerCash.latestCount.review, {
  status: 'CLOSED',
  disposition: 'REVIEWED',
});
const reviewedAttention = await call(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(reviewedAttention);
const reviewedAttentionItems = [...reviewedAttention.items];
let reviewedAttentionCursor = reviewedAttention.nextCursor;
while (reviewedAttentionCursor) {
  const nextReviewedAttention = await call(owner.token, 'owner_attention_page', {
    p_shop_id: shopId,
    p_limit: 100,
    p_cursor: reviewedAttentionCursor,
  });
  ownerAttentionPageSchema.parse(nextReviewedAttention);
  reviewedAttentionItems.push(...nextReviewedAttention.items);
  reviewedAttentionCursor = nextReviewedAttention.nextCursor;
}
assert.ok(
  !reviewedAttentionItems.some((item) => item.canonicalRef.id === countEnvelope.payload.countId),
  'REVIEWED cash variance is absent from current open attention',
);
const workerReviewState = await rpc(worker.token, 'get_cash_variance_review_state', {
  p_shop_id: shopId,
  p_cash_count_id: countEnvelope.payload.countId,
});
assert.equal(workerReviewState.response.status, 403, 'Worker cannot read the review state');
assert.equal(workerReviewState.body.message, 'not_authorized');
const workerCashSubject = await rpc(worker.token, 'owner_cash_variance_subject', {
  p_shop_id: shopId,
  p_cash_count_id: countEnvelope.payload.countId,
});
assert.equal(workerCashSubject.response.status, 403, 'Worker cannot read historical cash evidence');
assert.equal(workerCashSubject.body.message, 'not_authorized');
const anonCashSubject = await rpc(anonKey, 'owner_cash_variance_subject', {
  p_shop_id: shopId,
  p_cash_count_id: countEnvelope.payload.countId,
});
assert.notEqual(anonCashSubject.response.status, 200, 'anon cannot read historical cash evidence');
const workerDeniedCommandId = randomUUID();
const workerReview = await rpc(worker.token, 'review_cash_variance', {
  ...reviewArgs,
  p_review_command_id: workerDeniedCommandId,
});
assert.equal(workerReview.response.status, 403, 'Worker cannot review a cash variance');
assert.equal(workerReview.body.message, 'not_authorized', 'Worker denial is server authorization');
const anonDeniedCommandId = randomUUID();
const anonReview = await rpc(anonKey, 'review_cash_variance', {
  ...reviewArgs,
  p_review_command_id: anonDeniedCommandId,
});
assert.equal(anonReview.response.status, 401, 'anon has no execute privilege on the review RPC');
assert.equal(anonReview.body.code, '42501');
assert.equal(
  sql(
    `select count(*) from public.owner_cash_variance_review_commands where shop_id=${q(shopId)} and review_command_id in (${q(workerDeniedCommandId)},${q(anonDeniedCommandId)})`,
  ),
  '0',
  'unauthorized requests create no command ledger rows',
);
const wrongShopCommandId = randomUUID();
const reviewForeign = await user('review-foreign-owner');
const reviewForeignShopId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: reviewForeignShopId, name: 'Review foreign shop' }))
    .response.status,
  201,
);
const serviceCashSubject = await rpc(serviceKey, 'owner_cash_variance_subject', {
  p_shop_id: shopId,
  p_cash_count_id: countEnvelope.payload.countId,
});
assert.notEqual(
  serviceCashSubject.response.status,
  200,
  'service role has no Owner subject read grant',
);
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: reviewForeignShopId,
      user_id: reviewForeign.id,
      role: 'owner',
    })
  ).response.status,
  201,
);
const foreignUnknownSubject = await rpc(reviewForeign.token, 'owner_cash_variance_subject', {
  p_shop_id: reviewForeignShopId,
  p_cash_count_id: countEnvelope.payload.countId,
});
const absentSubject = await rpc(reviewForeign.token, 'owner_cash_variance_subject', {
  p_shop_id: reviewForeignShopId,
  p_cash_count_id: randomUUID(),
});
assert.deepEqual(
  [
    foreignUnknownSubject.response.status,
    foreignUnknownSubject.body.code,
    foreignUnknownSubject.body.message,
  ],
  [absentSubject.response.status, absentSubject.body.code, absentSubject.body.message],
  'foreign count under caller shop is indistinguishable from an unknown subject',
);
const otherShopClosingContext = await rpc(reviewForeign.token, 'owner_closing_context', {
  p_shop_id: shopId,
  p_session_id: sessionId,
});
assert.equal(otherShopClosingContext.response.status, 403);
// A real Owner of another shop passes this shop's identifiers: the membership must be
// for the target shop, so the attempt is denied before any subject is read.
const wrongShopReview = await rpc(reviewForeign.token, 'review_cash_variance', {
  ...reviewArgs,
  p_review_command_id: wrongShopCommandId,
});
assert.equal(wrongShopReview.response.status, 403, 'Owner of another shop cannot review this shop');
assert.equal(wrongShopReview.body.message, 'not_authorized');
assert.equal(reviewRowCount(), 1, 'wrong-shop Owner creates no review revision');
assert.equal(
  sql(
    `select count(*) from public.owner_cash_variance_review_commands where review_command_id=${q(wrongShopCommandId)}`,
  ),
  '0',
  'wrong-shop Owner denial creates no command ledger row',
);
const revokedReviewOwner = await user('review-revoked-owner');
const revokedReviewMembership = await admin('/rest/v1/shop_memberships', 'POST', {
  shop_id: shopId,
  user_id: revokedReviewOwner.id,
  role: 'owner',
});
assert.equal(
  revokedReviewMembership.response.status,
  201,
  JSON.stringify(revokedReviewMembership.body),
);
const revokedReviewMembershipId = revokedReviewMembership.body[0].id;
const revokeReviewMembershipAt = new Date(
  Date.parse(revokedReviewMembership.body[0].created_at) + 1000,
).toISOString();
const revokeBeforeReview = await admin(
  `/rest/v1/shop_memberships?id=eq.${revokedReviewMembershipId}`,
  'PATCH',
  { revoked_at: revokeReviewMembershipAt },
);
assert.equal(revokeBeforeReview.response.status, 200, JSON.stringify(revokeBeforeReview.body));
const revokedClosingContext = await rpc(revokedReviewOwner.token, 'owner_closing_context', {
  p_shop_id: shopId,
  p_session_id: sessionId,
});
assert.equal(revokedClosingContext.response.status, 403);
const revokedOwnerCommandId = randomUUID();
const revokedOwnerReview = await rpc(revokedReviewOwner.token, 'review_cash_variance', {
  ...reviewArgs,
  p_review_command_id: revokedOwnerCommandId,
});
assert.equal(revokedOwnerReview.response.status, 403);
assert.equal(revokedOwnerReview.body.message, 'not_authorized');
const revokedCashSubject = await rpc(revokedReviewOwner.token, 'owner_cash_variance_subject', {
  p_shop_id: shopId,
  p_cash_count_id: countEnvelope.payload.countId,
});
assert.equal(
  revokedCashSubject.response.status,
  403,
  'revoked Owner cannot read historical cash evidence',
);
assert.equal(reviewRowCount(), 1, 'revoked Owner creates no review row');
assert.equal(
  sql(
    `select count(*) from public.owner_cash_variance_review_commands where shop_id=${q(shopId)} and review_command_id=${q(revokedOwnerCommandId)}`,
  ),
  '0',
  'revoked Owner creates no command result',
);
assert.deepEqual(
  {
    count: await rows(
      owner.token,
      'cash_count_view',
      `shop_id=eq.${shopId}&select=id,expected_cents,counted_cents,variance_cents,is_effective_tip`,
    ),
    movements: await rows(
      owner.token,
      'cash_movement_view',
      `shop_id=eq.${shopId}&select=id,signed_delta_cents&order=id`,
    ),
    deposits: await rows(
      owner.token,
      'bank_deposit_view',
      `shop_id=eq.${shopId}&select=id,amount_cents,expected_deposit_cents,variance_cents&order=id`,
    ),
    openingFloats: await rows(
      owner.token,
      'cash_opening_float_view',
      `shop_id=eq.${shopId}&select=id,shop_session_id,amount_cents&order=id`,
    ),
    positions: await rows(
      owner.token,
      'cash_position_view',
      `shop_id=eq.${shopId}&select=shop_session_id,basis_cents,basis_source,expected_cash_cents,ledger_watermark&order=shop_session_id`,
    ),
    reconciliation: await rows(
      owner.token,
      'cash_session_reconciliation_view',
      `shop_id=eq.${shopId}&select=shop_session_id,state,basis_cents,basis_source,movement_net_cents,expected_cash_cents,effective_count_id,counted_cents,variance_cents,closing_attempt_seq,count_valid&order=shop_session_id`,
    ),
    close: await call(owner.token, 'get_session_close_result', {
      p_shop_id: shopId,
      p_session_id: sessionId,
    }),
  },
  accountingBeforeReview,
  'revoked Owner denial leaves accounting unchanged',
);
const invalidSubjectId = randomUUID();
const invalidSubject = await call(owner.token, 'review_cash_variance', {
  ...reviewArgs,
  p_cash_count_id: invalidSubjectId,
  p_review_command_id: randomUUID(),
});
assert.deepEqual([invalidSubject.outcome, invalidSubject.code], ['REJECTED', 'subject_not_found']);
assert.equal(
  sql(
    `select count(*) from public.owner_cash_variance_reviews where shop_id=${q(shopId)} and cash_count_id=${q(invalidSubjectId)}`,
  ),
  '0',
);
const wrongAttempt = await call(owner.token, 'review_cash_variance', {
  ...reviewArgs,
  p_closing_attempt_seq: countAttemptSeq + 1,
  p_review_command_id: randomUUID(),
});
assert.deepEqual([wrongAttempt.outcome, wrongAttempt.code], ['REJECTED', 'subject_not_found']);
const reopened = await call(owner.token, 'review_cash_variance', {
  ...reviewArgs,
  p_disposition: 'REOPENED',
  p_note: null,
  p_expected_revision: 1,
  p_review_command_id: randomUUID(),
});
assert.deepEqual(
  [reopened.outcome, reopened.revision, reopened.current.disposition],
  ['ACCEPTED', 2, 'REOPENED'],
);
assert.equal(reopened.current.status, 'OPEN', 'REOPENED restores current operational attention');
const reopenedOwnerCash = await call(owner.token, 'owner_cash_summary_v2', { p_shop_id: shopId });
ownerCashSummaryV2Schema.parse(reopenedOwnerCash);
assert.deepEqual(reopenedOwnerCash.latestCount.review, {
  status: 'OPEN',
  disposition: 'REOPENED',
});
const reopenedAttention = await call(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(reopenedAttention);
assert.ok(
  reopenedAttention.items.some((item) => item.canonicalRef.id === countEnvelope.payload.countId),
  'REOPENED restores the cash variance to current attention',
);
const reviewedAgain = await call(owner.token, 'review_cash_variance', {
  ...reviewArgs,
  p_note: null,
  p_expected_revision: 2,
  p_review_command_id: randomUUID(),
});
assert.deepEqual(
  [reviewedAgain.outcome, reviewedAgain.revision, reviewedAgain.current.disposition],
  ['ACCEPTED', 3, 'REVIEWED'],
);
const activityEvents = [];
let activityCursor = null;
do {
  const page = await call(owner.token, 'owner_activity_page', {
    p_shop_id: shopId,
    p_limit: 100,
    p_cursor: activityCursor,
  });
  ownerActivityPageSchema.parse(page);
  activityEvents.push(...page.items);
  activityCursor = page.nextCursor;
} while (activityCursor);
assert.ok(activityEvents.some((event) => event.eventType === 'session.closing'));
assert.ok(activityEvents.some((event) => event.eventType === 'cash_variance.reviewed'));
assert.ok(activityEvents.some((event) => event.eventType === 'cash_variance.reopened'));
assert.ok(activityEvents.some((event) => event.eventType === 'cash.counted'));
assert.ok(activityEvents.every((event) => /^[a-z][a-z0-9_.]*$/.test(event.eventType)));
assert.equal(reviewRowCount(), 3, 'review then reopen then review appends three revisions');
assert.equal(
  sql(
    `select count(*) from public.owner_cash_variance_reviews where shop_id=${q(shopId)} and cash_count_id=${q(countEnvelope.payload.countId)} and revision=1 and disposition='REVIEWED' and note='Reviewed against the closing count.'`,
  ),
  '1',
  'earlier Owner review remains immutable after later revisions',
);
assert.deepEqual(
  {
    count: await rows(
      owner.token,
      'cash_count_view',
      `shop_id=eq.${shopId}&select=id,expected_cents,counted_cents,variance_cents,is_effective_tip`,
    ),
    movements: await rows(
      owner.token,
      'cash_movement_view',
      `shop_id=eq.${shopId}&select=id,signed_delta_cents&order=id`,
    ),
    deposits: await rows(
      owner.token,
      'bank_deposit_view',
      `shop_id=eq.${shopId}&select=id,amount_cents,expected_deposit_cents,variance_cents&order=id`,
    ),
    openingFloats: await rows(
      owner.token,
      'cash_opening_float_view',
      `shop_id=eq.${shopId}&select=id,shop_session_id,amount_cents&order=id`,
    ),
    positions: await rows(
      owner.token,
      'cash_position_view',
      `shop_id=eq.${shopId}&select=shop_session_id,basis_cents,basis_source,expected_cash_cents,ledger_watermark&order=shop_session_id`,
    ),
    reconciliation: await rows(
      owner.token,
      'cash_session_reconciliation_view',
      `shop_id=eq.${shopId}&select=shop_session_id,state,basis_cents,basis_source,movement_net_cents,expected_cash_cents,effective_count_id,counted_cents,variance_cents,closing_attempt_seq,count_valid&order=shop_session_id`,
    ),
    close: await call(owner.token, 'get_session_close_result', {
      p_shop_id: shopId,
      p_session_id: sessionId,
    }),
  },
  accountingBeforeReview,
  'review lifecycle leaves count, cash movement, deposit and close accounting unchanged',
);
assert.equal(
  sql(
    `select count(*) from public.owner_cash_variance_review_commands where shop_id=${q(shopId)} and review_command_id=${q(reviewCommandId)} and outcome='ACCEPTED' and resulting_revision=1`,
  ),
  '1',
  'accepted command ledger retains Owner review provenance and revision',
);

// Use a second session to prove same-entity races and serialized count supersession.
const nextSessionId = randomUUID();
await call(owner.token, 'open_shop_session', { p_session_id: nextSessionId, p_shop_id: shopId });
await call(owner.token, 'activate_shop_session', { p_session_id: nextSessionId });
const independentVarianceDepositEnvelope = envelope(
  'bank_deposit.record',
  { depositId: randomUUID(), amountCents: '10000', bankedOn },
  nextSessionId,
);
const independentVarianceDeposit = await call(worker.token, 'bank_deposit_record', {
  p_envelope: independentVarianceDepositEnvelope,
});
assert.equal(independentVarianceDeposit.state, 'accepted');
const independentVarianceDepositRow = canonicalDeposit(
  shopId,
  independentVarianceDepositEnvelope.payload.depositId,
);
assert.ok(
  BigInt(independentVarianceDepositRow.variance_cents) !== 0n,
  'the next-session deposit has a nonzero canonical deposit variance',
);
let independentDepositAttention = await call(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
const independentDepositAttentionIds = [...independentDepositAttention.items];
while (independentDepositAttention.nextCursor) {
  independentDepositAttention = await call(owner.token, 'owner_attention_page', {
    p_shop_id: shopId,
    p_limit: 100,
    p_cursor: independentDepositAttention.nextCursor,
  });
  independentDepositAttentionIds.push(...independentDepositAttention.items);
}
assert.ok(
  independentDepositAttentionIds.some(
    (item) =>
      item.attentionId ===
      `custody_outstanding:${independentVarianceDepositEnvelope.payload.requestId}`,
  ),
  'reviewing the prior cash-count variance does not close an outstanding custody handover',
);
assert.ok(
  independentDepositAttentionIds.every(
    (item) =>
      item.attentionId !==
      `deposit_variance:${independentVarianceDepositEnvelope.payload.depositId}`,
  ),
  'a cash handover is not reported as an unsettled bank deposit variance',
);
const saleBeforeClosingEnv = {
  ...envelope(
    'sale.create',
    {
      saleId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId: cardProduct,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: '100',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
    },
    nextSessionId,
  ),
  payloadVersion: 2,
};
assert.equal(
  (await call(worker.token, 'create_sale', { p_envelope: saleBeforeClosingEnv })).code,
  'sale_recorded',
);
const sharedExpenseId = randomUUID();
const sameExpenseOps = [
  ownerEnvelope(
    'expense.record',
    {
      expenseId: sharedExpenseId,
      categoryCode: 'supplies',
      description: 'Expense ID race',
      amountCents: '50',
      paymentSource: 'till_cash',
    },
    nextSessionId,
  ),
  ownerEnvelope(
    'expense.record',
    {
      expenseId: sharedExpenseId,
      categoryCode: 'supplies',
      description: 'Expense ID race',
      amountCents: '50',
      paymentSource: 'till_cash',
    },
    nextSessionId,
  ),
];
const sameExpenseResults = await Promise.all(
  sameExpenseOps.map((p_envelope) => rpc(owner.token, 'expense_record', { p_envelope })),
);
for (const result of sameExpenseResults) assert.equal(result.response.status, 200);
const expenseOutcomes = sameExpenseResults.map((r) => (Array.isArray(r.body) ? r.body[0] : r.body));
assert.deepEqual(
  expenseOutcomes.map((x) => [x.state, x.code]).sort((a, b) => a[0].localeCompare(b[0])),
  [
    ['accepted', 'expense_recorded'],
    ['rejected', 'entity_id_conflict'],
  ],
);
assert.equal(
  (await rows(owner.token, 'expenses', `shop_id=eq.${shopId}&id=eq.${sharedExpenseId}&select=id`))
    .length,
  1,
);
const sharedDepositId = randomUUID();
const sameDepositOps = [
  envelope(
    'bank_deposit.record',
    { depositId: sharedDepositId, amountCents: '100', bankedOn },
    nextSessionId,
  ),
  envelope(
    'bank_deposit.record',
    { depositId: sharedDepositId, amountCents: '100', bankedOn },
    nextSessionId,
  ),
];
const sameDepositResults = await Promise.all(
  sameDepositOps.map((p_envelope) => rpc(worker.token, 'bank_deposit_record', { p_envelope })),
);
for (const result of sameDepositResults) assert.equal(result.response.status, 200);
const depositOutcomes = sameDepositResults.map((r) => (Array.isArray(r.body) ? r.body[0] : r.body));
assert.deepEqual(
  depositOutcomes.map((x) => [x.state, x.code]).sort((a, b) => a[0].localeCompare(b[0])),
  [
    ['accepted', 'cash_handed_over'],
    ['rejected', 'entity_id_conflict'],
  ],
);
assert.equal(
  (
    await rows(
      owner.token,
      'bank_deposits',
      `shop_id=eq.${shopId}&id=eq.${sharedDepositId}&select=id`,
    )
  ).length,
  0,
  'unsettled handovers stay outside the legacy deposit view',
);
const policyV1BeforeChange = canonicalDeposit(shopId, sharedDepositId);
assert.equal(policyV1BeforeChange.policy_id, policyId);
assert.equal(policyV1BeforeChange.petty_cash_target_cents, '15000');
const nextPolicyId = randomUUID();
await call(owner.token, 'set_cash_policy', {
  p_shop_id: shopId,
  p_policy_id: nextPolicyId,
  p_petty_cash_target_cents: '20000',
  p_banking_weekdays: [1, 4],
});
const policyV2DepositEnv = envelope(
  'bank_deposit.record',
  { depositId: randomUUID(), amountCents: '100', bankedOn },
  nextSessionId,
);
assert.equal(
  (await call(worker.token, 'bank_deposit_record', { p_envelope: policyV2DepositEnv })).code,
  'cash_handed_over',
);
const policySnapshots = [
  policyV1BeforeChange,
  canonicalDeposit(shopId, policyV2DepositEnv.payload.depositId),
];
assert.equal(
  (
    await rows(
      owner.token,
      'bank_deposit_view',
      `shop_id=eq.${shopId}&id=in.(${sharedDepositId},${policyV2DepositEnv.payload.depositId})&select=id`,
    )
  ).length,
  0,
  'unsettled policy snapshots stay outside the legacy deposit view',
);
assert.deepEqual(
  policySnapshots
    .map((x) => [x.id, x.petty_cash_target_cents])
    .sort((a, b) => a[0].localeCompare(b[0])),
  [
    [sharedDepositId, '15000'],
    [policyV2DepositEnv.payload.depositId, '20000'],
  ].sort((a, b) => a[0].localeCompare(b[0])),
  'deposit rows retain their policy snapshots across policy versions',
);
const retainedPolicyV1 = policySnapshots.find((x) => x.id === sharedDepositId);
assert.deepEqual(
  {
    id: retainedPolicyV1.id,
    policy_id: retainedPolicyV1.policy_id,
    petty_cash_target_cents: retainedPolicyV1.petty_cash_target_cents,
    available_before_cents: retainedPolicyV1.available_before_cents,
    expected_deposit_cents: retainedPolicyV1.expected_deposit_cents,
    variance_cents: retainedPolicyV1.variance_cents,
  },
  {
    id: sharedDepositId,
    policy_id: policyV1BeforeChange.policy_id,
    petty_cash_target_cents: policyV1BeforeChange.petty_cash_target_cents,
    available_before_cents: policyV1BeforeChange.available_before_cents,
    expected_deposit_cents: policyV1BeforeChange.expected_deposit_cents,
    variance_cents: policyV1BeforeChange.variance_cents,
  },
  'policy v2 leaves policy v1 deposit target, expected amount and variance unchanged',
);
const policyV2Deposit = policySnapshots.find((x) => x.id === policyV2DepositEnv.payload.depositId);
assert.equal(policyV2Deposit.policy_id, nextPolicyId);
assert.equal(policyV2Deposit.petty_cash_target_cents, '20000');
assert.equal(
  BigInt(policyV2Deposit.expected_deposit_cents),
  BigInt(policyV2Deposit.available_before_cents ?? '0') > 20000n
    ? BigInt(policyV2Deposit.available_before_cents) - 20000n
    : 0n,
);
const positionBeforeClose = await rows(
  owner.token,
  'cash_position_view',
  `shop_id=eq.${shopId}&shop_session_id=eq.${nextSessionId}&select=expected_cash_cents,movement_net_cents,basis_cents,basis_source`,
);
await call(owner.token, 'begin_shop_closing', { p_session_id: nextSessionId });
const lateSaleEnv = {
  ...envelope(
    'sale.create',
    {
      saleId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId: cardProduct,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: '100',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
    },
    nextSessionId,
  ),
  payloadVersion: 2,
};
const lateSale = await call(worker.token, 'create_sale', { p_envelope: lateSaleEnv });
assert.equal(lateSale.state, 'needs_attention');
assert.equal(lateSale.code, 'session_not_active');
assert.equal(
  (
    await rows(
      owner.token,
      'sales',
      `shop_id=eq.${shopId}&operation_id=eq.${lateSaleEnv.operationId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (
    await rows(
      owner.token,
      'sale_payments',
      `shop_id=eq.${shopId}&operation_id=eq.${lateSaleEnv.operationId}&select=id`,
    )
  ).length,
  0,
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${shopId}&operation_id=eq.${lateSaleEnv.operationId}&select=id`,
    )
  ).length,
  0,
);
const movementsBeforeCountRaces = (
  await rows(owner.token, 'cash_movements', `shop_id=eq.${shopId}&select=id`)
).length;
const sharedCountId = randomUUID();
const countRaceOps = [
  envelope('cash.count', { countId: sharedCountId, countedCents: '0' }, nextSessionId),
  envelope('cash.count', { countId: sharedCountId, countedCents: '0' }, nextSessionId),
];
const countRaceResults = await Promise.all(
  countRaceOps.map((p_envelope) => rpc(worker.token, 'cash_count', { p_envelope })),
);
for (const result of countRaceResults) assert.equal(result.response.status, 200);
const countRaceOutcomes = countRaceResults.map((r) => (Array.isArray(r.body) ? r.body[0] : r.body));
assert.deepEqual(
  countRaceOutcomes.map((x) => [x.state, x.code]).sort((a, b) => a[0].localeCompare(b[0])),
  [
    ['accepted', 'cash_counted'],
    ['rejected', 'entity_id_conflict'],
  ],
);
const rootCount = (
  await rows(owner.token, 'cash_counts', `shop_id=eq.${shopId}&id=eq.${sharedCountId}&select=id`)
)[0];
assert.ok(rootCount);
const rootCountSnapshot = await rows(
  owner.token,
  'cash_count_view',
  `shop_id=eq.${shopId}&id=eq.${sharedCountId}&select=expected_cents,movement_net_cents,basis_cents,basis_source`,
);
assert.deepEqual(
  rootCountSnapshot.map((x) => [
    x.expected_cents,
    x.movement_net_cents,
    x.basis_cents,
    x.basis_source,
  ]),
  positionBeforeClose.map((x) => [
    x.expected_cash_cents,
    x.movement_net_cents,
    x.basis_cents,
    x.basis_source,
  ]),
  'expense, sale and deposits committed before count appear in its exact snapshot',
);
const recountIds = [randomUUID(), randomUUID()];
const recountOps = recountIds.map((countId) =>
  envelope(
    'cash.count',
    { countId, countedCents: '0', supersedesCountId: sharedCountId },
    nextSessionId,
  ),
);
const recountResults = await Promise.all(
  recountOps.map((p_envelope) => rpc(worker.token, 'cash_count', { p_envelope })),
);
for (const result of recountResults) assert.equal(result.response.status, 200);
const recountOutcomes = recountResults.map((r) => (Array.isArray(r.body) ? r.body[0] : r.body));
const recountWinner = recountOutcomes.find((x) => x.state === 'accepted');
const recountLoser = recountOutcomes.find((x) => x.state === 'rejected');
assert.equal(recountWinner?.code, 'cash_counted');
assert.equal(recountLoser?.code, 'count_supersession_invalid');
const recounts = await rows(
  owner.token,
  'cash_counts',
  `shop_id=eq.${shopId}&shop_session_id=eq.${nextSessionId}&select=id,supersedes_count_id&order=recorded_at.asc`,
);
assert.equal(recounts.length, 2, 'count ID race leaves one root and recount race one successor');
assert.equal(recounts[1].supersedes_count_id, sharedCountId);
assert.ok(
  recountIds.includes(recounts[1].id),
  'one concurrent recount becomes the effective successor',
);
assert.equal(
  (await rows(owner.token, 'cash_movements', `shop_id=eq.${shopId}&select=id`)).length,
  movementsBeforeCountRaces,
  'count and recount remain zero-movement anchors',
);
const effectiveCounts = await rows(
  owner.token,
  'cash_count_view',
  `shop_id=eq.${shopId}&shop_session_id=eq.${nextSessionId}&is_effective_tip=eq.true&select=id`,
);
assert.equal(effectiveCounts.length, 1);
assert.ok(recountIds.includes(effectiveCounts[0].id));
const supersededEvidence = await call(owner.token, 'owner_cash_variance_subject', {
  p_shop_id: shopId,
  p_cash_count_id: sharedCountId,
});
assert.deepEqual(
  [
    supersededEvidence.effective,
    supersededEvidence.reviewable,
    supersededEvidence.ineligibleReason,
  ],
  [false, false, 'SUPERSEDED'],
);

// Sprint 12.0: a superseded count and a zero-variance count are never review subjects.
// Both are refused by the canonical guard, and neither writes a review revision.
const c3Attempt = Number(
  sql(
    `select closing_attempt_seq from public.cash_counts where shop_id=${q(shopId)} and id=${q(sharedCountId)}`,
  ),
);
const supersededReview = await call(owner.token, 'review_cash_variance', {
  p_shop_id: shopId,
  p_session_id: nextSessionId,
  p_closing_attempt_seq: c3Attempt,
  p_cash_count_id: sharedCountId,
  p_disposition: 'REVIEWED',
  p_note: null,
  p_expected_revision: 0,
  p_review_command_id: randomUUID(),
});
assert.deepEqual(
  [supersededReview.outcome, supersededReview.code],
  ['REJECTED', 'subject_not_found'],
  'a superseded count is not a review subject',
);
assert.equal(
  sql(
    `select count(*) from public.owner_cash_variance_reviews where shop_id=${q(shopId)} and cash_count_id=${q(sharedCountId)}`,
  ),
  '0',
  'superseded subject creates no review revision',
);
const lateExpenseEnv = ownerEnvelope(
  'expense.record',
  {
    expenseId: randomUUID(),
    categoryCode: 'supplies',
    description: 'After count',
    amountCents: '50',
    paymentSource: 'till_cash',
  },
  nextSessionId,
);
const lateExpense = await call(owner.token, 'expense_record', { p_envelope: lateExpenseEnv });
assert.equal(lateExpense.state, 'needs_attention');
assert.equal(lateExpense.code, 'session_cash_counted');
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&id=eq.${lateExpenseEnv.payload.expenseId}&select=id`,
    )
  ).length,
  0,
);
const lateDepositRequestId = randomUUID();
const lateDepositActor = await depositActor(worker, shopId);
const lateDepositEnv = custodyOperation(
  worker,
  shopId,
  nextSessionId,
  lateDepositActor,
  'cash_deposit.request',
  { requestId: lateDepositRequestId, amountCents: '50' },
);
const lateDeposit = await call(worker.token, 'cash_deposit_command', {
  p_envelope: lateDepositEnv,
});
assert.equal(lateDeposit.state, 'needs_attention');
assert.equal(lateDeposit.code, 'session_cash_counted');
assert.equal(
  sql(`
    select count(*)::text
    from public.bank_deposits
    where shop_id=${q(shopId)} and custody_request_id=${q(lateDepositRequestId)}
  `),
  '0',
  'a late deposit after stock and cash counts creates no canonical deposit row',
);
await call(owner.token, 'close_shop_session', { p_session_id: nextSessionId });
const closedLateSaleEnvelope = {
  ...envelope(
    'sale.create',
    {
      saleId: randomUUID(),
      lines: [
        {
          lineId: randomUUID(),
          productId: cardProduct,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: '100',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
    },
    nextSessionId,
  ),
  payloadVersion: 2,
};
const closedLateSale = await call(worker.token, 'create_sale', {
  p_envelope: closedLateSaleEnvelope,
});
assert.equal(closedLateSale.state, 'needs_attention');
assert.equal(closedLateSale.code, 'session_not_active');
const closedLateSaleReplay = await call(worker.token, 'create_sale', {
  p_envelope: closedLateSaleEnvelope,
});
assert.equal(closedLateSaleReplay.replayed, true);
assert.equal(closedLateSaleReplay.state, closedLateSale.state);
assert.equal(closedLateSaleReplay.code, closedLateSale.code);
for (const [table, query] of [
  ['sales', `shop_id=eq.${shopId}&operation_id=eq.${closedLateSaleEnvelope.operationId}&select=id`],
  [
    'sale_lines',
    `shop_id=eq.${shopId}&sale_id=eq.${closedLateSaleEnvelope.payload.saleId}&select=id`,
  ],
  [
    'sale_payments',
    `shop_id=eq.${shopId}&operation_id=eq.${closedLateSaleEnvelope.operationId}&select=id`,
  ],
  [
    'inventory_movements',
    `shop_id=eq.${shopId}&operation_id=eq.${closedLateSaleEnvelope.operationId}&select=id`,
  ],
  [
    'cash_movements',
    `shop_id=eq.${shopId}&operation_id=eq.${closedLateSaleEnvelope.operationId}&select=id`,
  ],
])
  assert.equal(
    (await rows(owner.token, table, query)).length,
    0,
    `closed late sale leaves no ${table}`,
  );
const thirdSessionId = randomUUID();
await call(owner.token, 'open_shop_session', { p_session_id: thirdSessionId, p_shop_id: shopId });
const priorCountBasis = await rows(
  owner.token,
  'cash_position_view',
  `shop_id=eq.${shopId}&shop_session_id=eq.${thirdSessionId}&select=basis_cents,basis_source`,
);
assert.deepEqual(priorCountBasis, [{ basis_cents: '0', basis_source: 'prior_count' }]);
await call(owner.token, 'activate_shop_session', { p_session_id: thirdSessionId });
const excessiveDepositEnv = envelope(
  'bank_deposit.record',
  {
    depositId: randomUUID(),
    amountCents: '100',
    bankedOn,
  },
  thirdSessionId,
);
assert.equal(
  (await call(worker.token, 'bank_deposit_record', { p_envelope: excessiveDepositEnv })).code,
  'cash_insufficient',
);
assert.deepEqual(
  await rows(
    owner.token,
    'bank_deposits',
    `shop_id=eq.${shopId}&id=eq.${excessiveDepositEnv.payload.depositId}&select=id`,
  ),
  [],
  'a handover above available till cash creates no deposit',
);
assert.deepEqual(
  await rows(
    owner.token,
    'bank_deposit_view',
    `shop_id=eq.${shopId}&id=eq.${excessiveDepositEnv.payload.depositId}&select=id`,
  ),
  [],
  'unsettled excessive handover stays outside the legacy deposit view',
);
const underflowExpenseEnv = ownerEnvelope(
  'expense.record',
  {
    expenseId: randomUUID(),
    categoryCode: 'utilities',
    description: 'Cash underflow',
    amountCents: '50',
    paymentSource: 'till_cash',
  },
  thirdSessionId,
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: underflowExpenseEnv })).code,
  'expense_recorded',
);
const negativePosition = await rows(
  owner.token,
  'cash_position_view',
  `shop_id=eq.${shopId}&shop_session_id=eq.${thirdSessionId}&select=expected_cash_cents,is_negative`,
);
assert.deepEqual(negativePosition, [{ expected_cash_cents: '-50', is_negative: true }]);
await call(owner.token, 'begin_shop_closing', { p_session_id: thirdSessionId });
const attemptOneCount = envelope(
  'cash.count',
  { countId: randomUUID(), countedCents: '0' },
  thirdSessionId,
);
assert.equal(
  (await call(worker.token, 'cash_count', { p_envelope: attemptOneCount })).code,
  'cash_counted',
);
await call(owner.token, 'resume_shop_trading', { p_session_id: thirdSessionId });
await call(owner.token, 'begin_shop_closing', { p_session_id: thirdSessionId });
const attemptOneView = await rows(
  owner.token,
  'cash_count_view',
  `shop_id=eq.${shopId}&shop_session_id=eq.${thirdSessionId}&select=is_current_attempt`,
);
assert.deepEqual(attemptOneView, [{ is_current_attempt: false }]);
const closeWithoutAttemptTwoCount = await rpc(owner.token, 'close_shop_session', {
  p_session_id: thirdSessionId,
});
assert.notEqual(closeWithoutAttemptTwoCount.response.status, 200);
const attemptTwoCount = envelope(
  'cash.count',
  { countId: randomUUID(), countedCents: '0' },
  thirdSessionId,
);
assert.equal(
  (await call(worker.token, 'cash_count', { p_envelope: attemptTwoCount })).code,
  'cash_counted',
);
const attemptTwoView = await rows(
  owner.token,
  'cash_count_view',
  `shop_id=eq.${shopId}&shop_session_id=eq.${thirdSessionId}&select=is_current_attempt,is_effective_tip&order=recorded_at.asc`,
);
assert.deepEqual(attemptTwoView, [
  { is_current_attempt: false, is_effective_tip: true },
  { is_current_attempt: true, is_effective_tip: true },
]);
await call(owner.token, 'close_shop_session', { p_session_id: thirdSessionId });

// Sprint 12.0: the closed third session's effective count is a canonical zero-variance
// count (basis zero carried from the prior count, no movements). Zero is not a subject.
const zeroSessionId = randomUUID();
await call(owner.token, 'open_shop_session', { p_session_id: zeroSessionId, p_shop_id: shopId });
await call(owner.token, 'activate_shop_session', { p_session_id: zeroSessionId });
assert.deepEqual(
  await rows(
    owner.token,
    'cash_position_view',
    `shop_id=eq.${shopId}&shop_session_id=eq.${zeroSessionId}&select=basis_cents,basis_source,expected_cash_cents`,
  ),
  [{ basis_cents: '0', basis_source: 'prior_count', expected_cash_cents: '0' }],
  'fresh session carries the zero counted basis and has no movements',
);
const zeroExpectedOwnerCash = await call(owner.token, 'owner_cash_summary_v2', {
  p_shop_id: shopId,
});
ownerCashSummaryV2Schema.parse(zeroExpectedOwnerCash);
assert.equal(zeroExpectedOwnerCash.expectedCents, '0');
assert.equal(zeroExpectedOwnerCash.basisState, 'ESTABLISHED');
assert.equal(zeroExpectedOwnerCash.countState, 'NOT_SUBMITTED');
await call(owner.token, 'begin_shop_closing', { p_session_id: zeroSessionId });
const zeroCountEnvelope = envelope(
  'cash.count',
  { countId: randomUUID(), countedCents: '0' },
  zeroSessionId,
);
assert.equal(
  (await call(worker.token, 'cash_count', { p_envelope: zeroCountEnvelope })).code,
  'cash_counted',
);
const thirdZeroCountId = zeroCountEnvelope.payload.countId;
assert.equal(
  sql(
    `select variance_cents from public.cash_counts where shop_id=${q(shopId)} and id=${q(thirdZeroCountId)}`,
  ),
  '0',
  'the zero-movement count is a canonical zero variance',
);
const zeroEvidence = await call(owner.token, 'owner_cash_variance_subject', {
  p_shop_id: shopId,
  p_cash_count_id: thirdZeroCountId,
});
assert.deepEqual(
  [zeroEvidence.varianceCents, zeroEvidence.reviewable, zeroEvidence.ineligibleReason],
  ['0', false, 'ZERO_VARIANCE'],
);
const thirdZeroAttempt = Number(
  sql(
    `select closing_attempt_seq from public.cash_counts where shop_id=${q(shopId)} and id=${q(thirdZeroCountId)}`,
  ),
);
const zeroReview = await call(owner.token, 'review_cash_variance', {
  p_shop_id: shopId,
  p_session_id: zeroSessionId,
  p_closing_attempt_seq: thirdZeroAttempt,
  p_cash_count_id: thirdZeroCountId,
  p_disposition: 'REVIEWED',
  p_note: null,
  p_expected_revision: 0,
  p_review_command_id: randomUUID(),
});
assert.deepEqual(
  [zeroReview.outcome, zeroReview.code],
  ['REJECTED', 'not_a_discrepancy'],
  'a zero canonical variance is not a review subject',
);
assert.equal(
  sql(
    `select count(*) from public.owner_cash_variance_reviews where shop_id=${q(shopId)} and cash_count_id=${q(thirdZeroCountId)}`,
  ),
  '0',
  'zero-variance subject creates no review revision',
);
const zeroVarianceRead = await call(owner.token, 'owner_cash_summary_v2', { p_shop_id: shopId });
ownerCashSummaryV2Schema.parse(zeroVarianceRead);
assert.equal(zeroVarianceRead.latestCount.countId, thirdZeroCountId);
assert.equal(zeroVarianceRead.latestCount.expectedCents, '0');
assert.equal(zeroVarianceRead.latestCount.countedCents, '0');
assert.equal(zeroVarianceRead.latestCount.varianceCents, '0');
assert.equal(
  zeroVarianceRead.latestCount.review.status,
  'NOT_APPLICABLE',
  'a zero variance is not incorrectly exposed as an open review state',
);
await call(owner.token, 'close_shop_session', { p_session_id: zeroSessionId });

// Isolated sequential partial deposits: the second snapshot must observe the first actual outflow.
const partialShopId = randomUUID();
const partialSessionId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: partialShopId, name: 'Synthetic partial deposits' }))
    .response.status,
  201,
);
for (const [u, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
])
  assert.equal(
    (
      await admin('/rest/v1/shop_memberships', 'POST', {
        shop_id: partialShopId,
        user_id: u.id,
        role,
      })
    ).response.status,
    201,
  );
await call(owner.token, 'open_shop_session', {
  p_session_id: partialSessionId,
  p_shop_id: partialShopId,
});
await call(owner.token, 'set_cash_policy', {
  p_shop_id: partialShopId,
  p_policy_id: randomUUID(),
  p_petty_cash_target_cents: '15000',
  p_banking_weekdays: [3, 6],
});
await call(owner.token, 'record_opening_cash_float', {
  p_shop_id: partialShopId,
  p_float_id: randomUUID(),
  p_shop_session_id: partialSessionId,
  p_amount_cents: '115000',
});
await call(owner.token, 'activate_shop_session', { p_session_id: partialSessionId });
const partialEnvelope = (amountCents) => ({
  ...envelope(
    'bank_deposit.record',
    { depositId: randomUUID(), amountCents, bankedOn },
    partialSessionId,
  ),
  shopId: partialShopId,
});
const partialOne = partialEnvelope('60000');
assert.equal(
  (await call(worker.token, 'bank_deposit_record', { p_envelope: partialOne })).code,
  'cash_handed_over',
);
const partialOneView = canonicalDeposit(partialShopId, partialOne.payload.depositId);
assert.deepEqual(depositSnapshot(partialOneView), {
  available_before_cents: '115000',
  petty_cash_target_cents: '15000',
  expected_deposit_cents: '100000',
  amount_cents: '60000',
  variance_cents: '-40000',
});
const partialTwo = partialEnvelope('20000');
assert.equal(
  (await call(worker.token, 'bank_deposit_record', { p_envelope: partialTwo })).code,
  'cash_handed_over',
);
const partialTwoView = canonicalDeposit(partialShopId, partialTwo.payload.depositId);
assert.deepEqual(depositSnapshot(partialTwoView), {
  available_before_cents: '55000',
  petty_cash_target_cents: '15000',
  expected_deposit_cents: '40000',
  amount_cents: '20000',
  variance_cents: '-20000',
});
const partialMoves = await rows(
  owner.token,
  'cash_movements',
  `shop_id=eq.${partialShopId}&shop_session_id=eq.${partialSessionId}&select=signed_delta_cents`,
);
assert.deepEqual(partialMoves.map((m) => m.signed_delta_cents).sort(), ['-60000', '-20000'].sort());
assert.deepEqual(
  await rows(
    owner.token,
    'cash_position_view',
    `shop_id=eq.${partialShopId}&shop_session_id=eq.${partialSessionId}&select=expected_cash_cents`,
  ),
  [{ expected_cash_cents: '35000' }],
);

const largeMoneyEnvelope = ownerEnvelope(
  'expense.record',
  {
    expenseId: randomUUID(),
    categoryCode: 'other',
    description: 'Exact bigint wire probe',
    amountCents: '9007199254740993',
    paymentSource: 'non_till',
  },
  randomUUID(),
);
await call(owner.token, 'open_shop_session', {
  p_session_id: largeMoneyEnvelope.shopSessionId,
  p_shop_id: shopId,
});
await call(owner.token, 'activate_shop_session', {
  p_session_id: largeMoneyEnvelope.shopSessionId,
});
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: largeMoneyEnvelope })).code,
  'expense_recorded',
);
const largeWire = await rows(
  owner.token,
  'expenses',
  `shop_id=eq.${shopId}&id=eq.${largeMoneyEnvelope.payload.expenseId}&select=id,amount_cents`,
);
assert.deepEqual(largeWire, [
  { id: largeMoneyEnvelope.payload.expenseId, amount_cents: '9007199254740993' },
]);
assert.equal(typeof largeWire[0].amount_cents, 'string');
const bigintMaxEnvelope = ownerEnvelope(
  'expense.record',
  {
    expenseId: randomUUID(),
    categoryCode: 'other',
    description: 'Bigint upper boundary',
    amountCents: '9223372036854775807',
    paymentSource: 'non_till',
  },
  largeMoneyEnvelope.shopSessionId,
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: bigintMaxEnvelope })).code,
  'expense_recorded',
);
assert.deepEqual(
  await rows(
    owner.token,
    'expenses',
    `shop_id=eq.${shopId}&id=eq.${bigintMaxEnvelope.payload.expenseId}&select=amount_cents`,
  ),
  [{ amount_cents: '9223372036854775807' }],
);
const zeroExpense = ownerEnvelope(
  'expense.record',
  {
    expenseId: randomUUID(),
    categoryCode: 'other',
    description: 'Zero is invalid',
    amountCents: '0',
    paymentSource: 'non_till',
  },
  largeMoneyEnvelope.shopSessionId,
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: zeroExpense })).code,
  'invalid_payload',
);
const zeroDeposit = envelope(
  'bank_deposit.record',
  { depositId: randomUUID(), amountCents: '0', bankedOn },
  largeMoneyEnvelope.shopSessionId,
);
assert.equal(
  (await call(worker.token, 'bank_deposit_record', { p_envelope: zeroDeposit })).code,
  'invalid_payload',
);
const overRangeExpense = ownerEnvelope(
  'expense.record',
  {
    expenseId: randomUUID(),
    categoryCode: 'other',
    description: 'Above bigint maximum',
    amountCents: '9223372036854775808',
    paymentSource: 'non_till',
  },
  largeMoneyEnvelope.shopSessionId,
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: overRangeExpense })).code,
  'invalid_payload',
);
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&id=eq.${overRangeExpense.payload.expenseId}&select=id`,
    )
  ).length,
  0,
);
const underRangeExpense = ownerEnvelope(
  'expense.record',
  {
    expenseId: randomUUID(),
    categoryCode: 'other',
    description: 'Below bigint minimum',
    amountCents: '-9223372036854775809',
    paymentSource: 'till_cash',
  },
  largeMoneyEnvelope.shopSessionId,
);
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: underRangeExpense })).code,
  'invalid_payload',
);
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&id=eq.${underRangeExpense.payload.expenseId}&select=id`,
    )
  ).length,
  0,
);

async function exactMoneyShop(
  label,
  openingCents,
  pettyTargetCents,
  cashControl = true,
  activateClosingRegime = true,
) {
  const id = randomUUID();
  const session = randomUUID();
  assert.equal((await admin('/rest/v1/shops', 'POST', { id, name: label })).response.status, 201);
  for (const [member, role] of [
    [owner, 'owner'],
    [worker, 'worker'],
  ])
    assert.equal(
      (await admin('/rest/v1/shop_memberships', 'POST', { shop_id: id, user_id: member.id, role }))
        .response.status,
      201,
    );
  await call(owner.token, 'open_shop_session', { p_session_id: session, p_shop_id: id });
  if (cashControl) {
    await call(owner.token, 'set_cash_policy', {
      p_shop_id: id,
      p_policy_id: randomUUID(),
      p_petty_cash_target_cents: pettyTargetCents,
      p_banking_weekdays: [3, 6],
    });
    const floatResult = await call(owner.token, 'record_opening_cash_float', {
      p_shop_id: id,
      p_float_id: randomUUID(),
      p_shop_session_id: session,
      p_amount_cents: openingCents,
    });
    assert.equal(floatResult.amount_cents, String(openingCents));
  }
  await call(owner.token, 'activate_shop_session', { p_session_id: session });
  const productId = randomUUID();
  await call(owner.token, 'create_product', {
    p_product_id: productId,
    p_shop_id: id,
    p_name: `${label} service`,
    p_kind: 'digital_service',
    p_unit_code: 'each',
    p_pricing_mode: 'entered_at_sale',
    p_price_id: null,
    p_price_cents: null,
  });
  digitalProducts.add(productId);
  const policy = await call(owner.token, 'set_digital_sale_policy', {
    p_shop_id: id,
    p_enabled: true,
    p_ceiling_cents: '9223372036854775807',
    p_expected_version: 0,
  });
  assert.equal(policy.code, 'policy_recorded');
  if (
    activateClosingRegime &&
    sql('select exists(select 1 from public.closing_regime_activation_gate where id)') === 't'
  ) {
    const closingRegime = await admin('/rest/v1/rpc/activate_stock_count_regime', 'POST', {
      p_shop_id: id,
      p_activated_by: owner.id,
    });
    assert.equal(closingRegime.response.status, 200, JSON.stringify(closingRegime.body));
  }
  let localSequence = 0;
  const makeOperation = (type, payload, payloadVersion = 1) => ({
    ...envelope(type, payload, session),
    shopId: id,
    actorId: type === 'expense.record' ? owner.id : worker.id,
    localSequence: ++localSequence,
    payloadVersion,
  });
  return { id, session, productId, makeOperation };
}

function assertBehavioralMutation(shop, targetSession, label, needle, replacement, mutatedCents) {
  const functionOid = q('private.cash_session_basis(uuid,uuid)');
  sql(`do $mutation$
  declare original text; mutant text; actual bigint; actual_activated bigint; restored text;
  begin
    select pg_catalog.pg_get_functiondef(${functionOid}::regprocedure) into original;
    mutant:=replace(original,${q(needle)},${q(replacement)});
    if mutant=original then raise exception 'mutation source not found: ${label}'; end if;
    execute mutant;
    select b.basis_cents into actual from private.cash_session_basis(${q(shop)}::uuid,${q(targetSession)}::uuid) b;
    if actual is distinct from ${mutatedCents}::bigint then raise exception 'behavioral mutation ${label} survived: got %',actual; end if;
    execute original;
    select pg_catalog.pg_get_functiondef('private.cash_session_basis(uuid,uuid)'::regprocedure) into restored;
    if restored is distinct from original then raise exception 'canonical basis definition not restored after ${label}'; end if;
  exception when others then
    if original is not null then execute original; end if;
    raise;
  end
  $mutation$`);
}

const exactShop = await exactMoneyShop(
  'Synthetic exact cash arithmetic',
  '9007199254740993',
  '15000',
);
const exactSale = exactShop.makeOperation(
  'sale.create',
  {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: exactShop.productId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '50000',
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '50000' }],
  },
  2,
);
assert.equal(
  (await call(worker.token, 'create_sale', { p_envelope: exactSale })).code,
  'sale_recorded',
);
const exactTillExpense = exactShop.makeOperation('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'supplies',
  description: 'Exact cash arithmetic',
  amountCents: '1234',
  paymentSource: 'till_cash',
});
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: exactTillExpense })).code,
  'expense_recorded',
);
const exactBeforeDeposit = (
  await rows(
    owner.token,
    'cash_position_view',
    `shop_id=eq.${exactShop.id}&shop_session_id=eq.${exactShop.session}&select=expected_cash_cents`,
  )
)[0];
assert.equal(
  exactBeforeDeposit.expected_cash_cents,
  (9007199254740993n + 50000n - 1234n).toString(),
);
const exactDeposit = exactShop.makeOperation('bank_deposit.record', {
  depositId: randomUUID(),
  amountCents: '3000',
  bankedOn,
});
assert.equal(
  (await call(worker.token, 'bank_deposit_record', { p_envelope: exactDeposit })).code,
  'cash_handed_over',
);
const exactDepositSnapshot = canonicalDeposit(exactShop.id, exactDeposit.payload.depositId);
assert.deepEqual(depositSnapshot(exactDepositSnapshot), {
  available_before_cents: (9007199254740993n + 50000n - 1234n).toString(),
  petty_cash_target_cents: '15000',
  expected_deposit_cents: (9007199254740993n + 50000n - 1234n - 15000n).toString(),
  amount_cents: '3000',
  variance_cents: (3000n - (9007199254740993n + 50000n - 1234n - 15000n)).toString(),
});
await call(owner.token, 'begin_shop_closing', { p_session_id: exactShop.session });
const exactZeroCount = exactShop.makeOperation('cash.count', {
  countId: randomUUID(),
  countedCents: '0',
});
assert.equal(
  (await call(worker.token, 'cash_count', { p_envelope: exactZeroCount })).code,
  'cash_counted',
);
const exactCountRow = (
  await rows(
    owner.token,
    'cash_counts',
    `shop_id=eq.${exactShop.id}&id=eq.${exactZeroCount.payload.countId}&select=expected_cents,counted_cents,variance_cents`,
  )
)[0];
assert.deepEqual(exactCountRow, {
  expected_cents: (9007199254740993n + 50000n - 1234n - 3000n).toString(),
  counted_cents: '0',
  variance_cents: (-(9007199254740993n + 50000n - 1234n - 3000n)).toString(),
});
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movements',
      `shop_id=eq.${exactShop.id}&operation_id=eq.${exactZeroCount.operationId}&select=id`,
    )
  ).length,
  0,
);
const nearMaxBasis = 9223372036854675807n;
const nearMaxShop = await exactMoneyShop(
  'Synthetic near bigint maximum',
  nearMaxBasis.toString(),
  '0',
);
const nearMaxSale = nearMaxShop.makeOperation(
  'sale.create',
  {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: nearMaxShop.productId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '50000',
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '50000' }],
  },
  2,
);
assert.equal(
  (await call(worker.token, 'create_sale', { p_envelope: nearMaxSale })).code,
  'sale_recorded',
);
const nearMaxExpense = nearMaxShop.makeOperation('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'supplies',
  description: 'Near maximum expense',
  amountCents: '25000',
  paymentSource: 'till_cash',
});
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: nearMaxExpense })).code,
  'expense_recorded',
);
const nearMaxAvailable = 9223372036854775807n - 75000n;
const nearMaxDeposit = nearMaxShop.makeOperation('bank_deposit.record', {
  depositId: randomUUID(),
  amountCents: '1000',
  bankedOn,
});
assert.equal(
  (await call(worker.token, 'bank_deposit_record', { p_envelope: nearMaxDeposit })).code,
  'cash_handed_over',
);
const nearMaxSnapshot = canonicalDeposit(nearMaxShop.id, nearMaxDeposit.payload.depositId);
assert.deepEqual(depositSnapshot(nearMaxSnapshot), {
  available_before_cents: nearMaxAvailable.toString(),
  petty_cash_target_cents: '0',
  expected_deposit_cents: nearMaxAvailable.toString(),
  amount_cents: '1000',
  variance_cents: (1000n - nearMaxAvailable).toString(),
});
const nearMaxExpected = (
  await rows(
    owner.token,
    'cash_position_view',
    `shop_id=eq.${nearMaxShop.id}&shop_session_id=eq.${nearMaxShop.session}&select=expected_cash_cents`,
  )
)[0].expected_cash_cents;
assert.equal(nearMaxExpected, (nearMaxAvailable - 1000n).toString());
await call(owner.token, 'begin_shop_closing', { p_session_id: nearMaxShop.session });
const nearMaxCount = nearMaxShop.makeOperation('cash.count', {
  countId: randomUUID(),
  countedCents: '0',
});
assert.equal(
  (await call(worker.token, 'cash_count', { p_envelope: nearMaxCount })).code,
  'cash_counted',
);
const nearMaxCountRow = (
  await rows(
    owner.token,
    'cash_counts',
    `shop_id=eq.${nearMaxShop.id}&id=eq.${nearMaxCount.payload.countId}&select=expected_cents,counted_cents,variance_cents`,
  )
)[0];
assert.deepEqual(nearMaxCountRow, {
  expected_cents: nearMaxExpected,
  counted_cents: '0',
  variance_cents: (-BigInt(nearMaxExpected)).toString(),
});
const nearMaxCustodyHistory = await call(owner.token, 'cash_deposit_custody_v1', {
  p_shop_id: nearMaxShop.id,
});
assert.ok(
  nearMaxCustodyHistory.items.some(
    (item) => item.requestId === nearMaxDeposit.payload.requestId && item.state === 'HANDED_OVER',
  ),
  'Owner reads the handed-over deposit through the custody contract',
);
const bigConfigValue = '9007199254740993';
const bigConfigShop = await exactMoneyShop(
  'Synthetic exact config RPC inputs',
  bigConfigValue,
  bigConfigValue,
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_opening_float_view',
      `shop_id=eq.${bigConfigShop.id}&shop_session_id=eq.${bigConfigShop.session}&select=amount_cents`,
    )
  )[0].amount_cents,
  bigConfigValue,
  'opening-float RPC receives and stores above-safe-integer decimal text exactly',
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_policy_view',
      `shop_id=eq.${bigConfigShop.id}&select=petty_cash_target_cents`,
    )
  )[0].petty_cash_target_cents,
  bigConfigValue,
  'cash-policy RPC receives and stores above-safe-integer decimal text exactly',
);
const overRangePolicy = await rpc(owner.token, 'set_cash_policy', {
  p_shop_id: bigConfigShop.id,
  p_policy_id: randomUUID(),
  p_petty_cash_target_cents: '9223372036854775808',
  p_banking_weekdays: [3],
});
assert.equal(overRangePolicy.response.status, 400);
assert.equal(overRangePolicy.body.code, '22003');
const overRangeFloat = await rpc(owner.token, 'record_opening_cash_float', {
  p_shop_id: bigConfigShop.id,
  p_float_id: randomUUID(),
  p_shop_session_id: bigConfigShop.session,
  p_amount_cents: '9223372036854775808',
});
assert.equal(overRangeFloat.response.status, 400);
assert.equal(overRangeFloat.body.code, '22003');
const negativeShop = await exactMoneyShop('Synthetic large negative cash', '1000', '0');
const largeNegativeExpense = negativeShop.makeOperation('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'other',
  description: 'Large negative expected cash',
  amountCents: '9007199254740993',
  paymentSource: 'till_cash',
});
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: largeNegativeExpense })).code,
  'expense_recorded',
);
const largeNegativeExpected = (
  await rows(
    owner.token,
    'cash_position_view',
    `shop_id=eq.${negativeShop.id}&shop_session_id=eq.${negativeShop.session}&select=expected_cash_cents`,
  )
)[0].expected_cash_cents;
assert.equal(largeNegativeExpected, (1000n - 9007199254740993n).toString());
assert.equal(typeof largeNegativeExpected, 'string');
const noBasisOverflowShop = await exactMoneyShop('Synthetic no-basis overflow', '0', '0', false);
const noBasisFirstExpense = noBasisOverflowShop.makeOperation('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'supplies',
  description: 'No-basis first large outflow',
  amountCents: '5000000000000000000',
  paymentSource: 'till_cash',
});
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: noBasisFirstExpense })).code,
  'expense_recorded',
);
const noBasisSecondExpense = noBasisOverflowShop.makeOperation('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'supplies',
  description: 'No-basis overflowing outflow',
  amountCents: '5000000000000000000',
  paymentSource: 'till_cash',
});
const noBasisSecondResult = await call(owner.token, 'expense_record', {
  p_envelope: noBasisSecondExpense,
});
assert.deepEqual(
  [noBasisSecondResult.state, noBasisSecondResult.code],
  ['rejected', 'amount_out_of_range'],
);
assert.deepEqual(
  (
    await rows(
      owner.token,
      'cash_position_view',
      `shop_id=eq.${noBasisOverflowShop.id}&shop_session_id=eq.${noBasisOverflowShop.session}&select=basis_cents,basis_source,movement_net_cents`,
    )
  )[0],
  { basis_cents: null, basis_source: 'no_basis', movement_net_cents: '-5000000000000000000' },
);
assert.equal(
  (
    await rows(
      owner.token,
      'expense_view',
      `shop_id=eq.${noBasisOverflowShop.id}&operation_id=eq.${noBasisSecondExpense.operationId}&select=id`,
    )
  ).length,
  0,
  'no-basis overflow rejection leaves no expense fact',
);
const movementNetExpenseShop = await exactMoneyShop(
  'Synthetic movement net underflow protection',
  '9223372036854775807',
  '0',
);
const movementNetExpenseA = movementNetExpenseShop.makeOperation('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'supplies',
  description: 'First large outflow with near maximum basis',
  amountCents: '9000000000000000000',
  paymentSource: 'till_cash',
});
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: movementNetExpenseA })).code,
  'expense_recorded',
);
const movementNetExpenseB = movementNetExpenseShop.makeOperation('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'supplies',
  description: 'Second outflow would underflow movement net',
  amountCents: '9000000000000000000',
  paymentSource: 'till_cash',
});
const movementNetExpenseFailure = await call(owner.token, 'expense_record', {
  p_envelope: movementNetExpenseB,
});
assert.deepEqual(
  [movementNetExpenseFailure.state, movementNetExpenseFailure.code],
  ['rejected', 'amount_out_of_range'],
  'movement-net underflow rejects even though basis plus proposed net fits bigint',
);
const movementNetExpenseReplay = await call(owner.token, 'expense_record', {
  p_envelope: movementNetExpenseB,
});
assert.equal(movementNetExpenseReplay.replayed, true);
assert.deepEqual(
  Object.fromEntries(
    Object.entries(movementNetExpenseReplay).filter(([key]) => key !== 'replayed'),
  ),
  Object.fromEntries(
    Object.entries(movementNetExpenseFailure).filter(([key]) => key !== 'replayed'),
  ),
  'movement-net rejection replays the same stored terminal fields',
);
assert.equal(
  (
    await rows(
      owner.token,
      'expense_view',
      `shop_id=eq.${movementNetExpenseShop.id}&id=eq.${movementNetExpenseB.payload.expenseId}&select=id`,
    )
  ).length,
  0,
  'movement-net rejected expense leaves no source fact',
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movement_view',
      `shop_id=eq.${movementNetExpenseShop.id}&operation_id=eq.${movementNetExpenseB.operationId}&select=id`,
    )
  ).length,
  0,
  'movement-net rejected expense leaves no cash movement',
);
const movementNetBeforeCount = (
  await rows(
    owner.token,
    'cash_position_view',
    `shop_id=eq.${movementNetExpenseShop.id}&shop_session_id=eq.${movementNetExpenseShop.session}&select=basis_cents,movement_net_cents,expected_cash_cents`,
  )
)[0];
assert.deepEqual(movementNetBeforeCount, {
  basis_cents: '9223372036854775807',
  movement_net_cents: '-9000000000000000000',
  expected_cash_cents: '223372036854775807',
});
await call(owner.token, 'begin_shop_closing', {
  p_session_id: movementNetExpenseShop.session,
});
const movementNetExpenseCount = movementNetExpenseShop.makeOperation('cash.count', {
  countId: randomUUID(),
  countedCents: '0',
});
assert.equal(
  (await call(worker.token, 'cash_count', { p_envelope: movementNetExpenseCount })).code,
  'cash_counted',
  'a rejected net-overflow expense does not make the session impossible to count',
);

const movementNetDepositShop = await exactMoneyShop(
  'Synthetic deposit movement net underflow protection',
  '9223372036854775807',
  '0',
);
const movementNetDepositExpense = movementNetDepositShop.makeOperation('expense.record', {
  expenseId: randomUUID(),
  categoryCode: 'supplies',
  description: 'Creates a negative movement net while basis offsets projected cash',
  amountCents: '9000000000000000000',
  paymentSource: 'till_cash',
});
assert.equal(
  (await call(owner.token, 'expense_record', { p_envelope: movementNetDepositExpense })).code,
  'expense_recorded',
);
const movementNetDeposit = movementNetDepositShop.makeOperation('bank_deposit.record', {
  depositId: randomUUID(),
  amountCents: '9000000000000000000',
  bankedOn,
});
const movementNetDepositFailure = await call(worker.token, 'bank_deposit_record', {
  p_envelope: movementNetDeposit,
});
assert.deepEqual(
  [movementNetDepositFailure.state, movementNetDepositFailure.code],
  ['rejected', 'cash_insufficient'],
  'cash-insufficient deposit is rejected before it can underflow the movement net',
);
assert.equal(
  (
    await rows(
      owner.token,
      'bank_deposit_view',
      `shop_id=eq.${movementNetDepositShop.id}&id=eq.${movementNetDeposit.payload.depositId}&select=id,amount_cents,expected_deposit_cents,variance_cents`,
    )
  ).length,
  0,
  'rejected deposit leaves no snapshot fact',
);
assert.equal(
  (
    await rows(
      owner.token,
      'cash_movement_view',
      `shop_id=eq.${movementNetDepositShop.id}&operation_id=eq.${movementNetDeposit.operationId}&select=id`,
    )
  ).length,
  0,
  'rejected deposit leaves no cash movement',
);
await call(owner.token, 'begin_shop_closing', { p_session_id: movementNetDepositShop.session });
const movementNetDepositCount = movementNetDepositShop.makeOperation('cash.count', {
  countId: randomUUID(),
  countedCents: '0',
});
assert.equal(
  (await call(worker.token, 'cash_count', { p_envelope: movementNetDepositCount })).code,
  'cash_counted',
  'a rejected net-overflow deposit leaves the session countable',
);

const saleMovementNetShop = await exactMoneyShop(
  'Synthetic sale movement net overflow protection',
  '0',
  '0',
);
const maximumCashSale = saleMovementNetShop.makeOperation(
  'sale.create',
  {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: saleMovementNetShop.productId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '9223372036854775807',
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '9223372036854775807' }],
  },
  2,
);
assert.equal(
  (await call(worker.token, 'create_sale', { p_envelope: maximumCashSale })).code,
  'sale_recorded',
);
const saleMovementNetOverflow = saleMovementNetShop.makeOperation(
  'sale.create',
  {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: saleMovementNetShop.productId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '1',
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '1' }],
  },
  2,
);
const saleMovementNetFailure = await call(worker.token, 'create_sale', {
  p_envelope: saleMovementNetOverflow,
});
assert.deepEqual(
  [saleMovementNetFailure.state, saleMovementNetFailure.code],
  ['rejected', 'amount_out_of_range'],
  'cash sale cannot push movement net above bigint maximum',
);
for (const table of [
  'sales',
  'sale_lines',
  'sale_payments',
  'inventory_movements',
  'cash_movement_view',
]) {
  const query =
    table === 'sale_lines'
      ? `shop_id=eq.${saleMovementNetShop.id}&sale_id=eq.${saleMovementNetOverflow.payload.saleId}&select=id`
      : `shop_id=eq.${saleMovementNetShop.id}&operation_id=eq.${saleMovementNetOverflow.operationId}&select=id`;
  assert.equal(
    (await rows(owner.token, table, query)).length,
    0,
    `movement-net sale rejection creates no ${table}`,
  );
}
const overflowShop = await exactMoneyShop(
  'Synthetic derived cash overflow',
  '9223372036854775807',
  '0',
);
const overflowSale = overflowShop.makeOperation(
  'sale.create',
  {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: overflowShop.productId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '1',
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '1' }],
  },
  2,
);
const overflowSaleResult = await call(worker.token, 'create_sale', { p_envelope: overflowSale });
assert.equal(overflowSaleResult.state, 'rejected');
assert.equal(overflowSaleResult.code, 'amount_out_of_range');
for (const table of [
  'sales',
  'sale_lines',
  'sale_payments',
  'inventory_movements',
  'cash_movements',
]) {
  const query =
    table === 'sale_lines'
      ? `shop_id=eq.${overflowShop.id}&sale_id=eq.${overflowSale.payload.saleId}&select=id`
      : `shop_id=eq.${overflowShop.id}&operation_id=eq.${overflowSale.operationId}&select=id`;
  assert.equal(
    (await rows(owner.token, table, query)).length,
    0,
    `derived overflow creates no ${table}`,
  );
}
const ownRowsViews = new Set(['cash_movement_view', 'bank_deposit_view', 'cash_count_view']);
for (const publicView of [
  'sale_payment_view',
  'cash_movement_view',
  'expense_view',
  'bank_deposit_view',
  'cash_count_view',
  'cash_opening_float_view',
  'cash_policy_view',
  'sale_tender_view',
  'cash_position_view',
  'cash_session_reconciliation_view',
]) {
  for (const [role, token] of [
    ['Owner', owner.token],
    ['Worker', worker.token],
  ]) {
    const viewRows = await rows(token, publicView, `shop_id=eq.${nearMaxShop.id}&select=*`);
    // Sprint 11.3: expense detail is Owner-only; actor-bearing sibling views are own-rows for a Worker.
    if (role === 'Worker' && publicView === 'expense_view')
      assert.equal(viewRows.length, 0, 'Worker reads zero expense detail');
    else if (publicView === 'bank_deposit_view')
      assert.equal(
        viewRows.length,
        0,
        `${role} legacy deposit view excludes deposits governed by custody workflow`,
      );
    else if (role === 'Worker' && ownRowsViews.has(publicView))
      assert.ok(
        viewRows.every((row) => row.actor_user_id === worker.id),
        `Worker only reads own rows of ${publicView}`,
      );
    else assert.ok(viewRows.length > 0, `${role} reads exact-money view ${publicView}`);
    for (const row of viewRows)
      for (const [key, value] of Object.entries(row))
        if (/cents/i.test(key) && value !== null)
          assert.equal(typeof value, 'string', `${role} ${publicView}.${key} remains text`);
  }
}

const safeViews = [
  'sale_payment_view',
  'cash_movement_view',
  'expense_view',
  'bank_deposit_view',
  'cash_count_view',
  'cash_opening_float_view',
  'cash_policy_view',
  'sale_tender_view',
  'cash_position_view',
  'cash_session_reconciliation_view',
];
for (const view of safeViews) {
  for (const [who, token] of [
    ['owner', owner.token],
    ['worker', worker.token],
  ]) {
    const result = await rows(token, view, `shop_id=eq.${shopId}&select=*`);
    if (who === 'worker' && view === 'expense_view')
      assert.equal(result.length, 0, 'worker reads zero expense detail');
    else if (view === 'bank_deposit_view')
      assert.equal(
        result.length,
        0,
        `${who} legacy deposit view excludes deposits governed by custody workflow`,
      );
    else if (who === 'worker' && ownRowsViews.has(view))
      assert.ok(
        result.every((row) => row.actor_user_id === worker.id),
        `worker only reads own rows of ${view}`,
      );
    else assert.ok(result.length > 0, `${who} sees same-shop ${view}`);
    for (const row of result)
      for (const [field, value] of Object.entries(row))
        if (/cents/i.test(field) && value !== null)
          assert.equal(typeof value, 'string', `${view}.${field} is decimal text`);
  }
  const serviceResult = await serviceRows(view, `shop_id=eq.${shopId}&select=*`);
  if (view === 'bank_deposit_view')
    assert.equal(
      serviceResult.length,
      0,
      'legacy deposit view excludes custody handovers for service_role',
    );
  else assert.ok(serviceResult.length > 0, `service_role can use safe ${view}`);
}

const foreign = await user('foreign');
const foreignShopId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: foreignShopId, name: 'Foreign cash shop' })).response
    .status,
  201,
);
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: foreignShopId,
      user_id: foreign.id,
      role: 'owner',
    })
  ).response.status,
  201,
);

// Establish real same-shop and foreign purchase sources for the private-ID
// anti-oracle probes. Reuse the active exact-money probe session.
const antiSessionId = largeMoneyEnvelope.shopSessionId;
const foreignSessionId = randomUUID();
await call(foreign.token, 'open_shop_session', {
  p_session_id: foreignSessionId,
  p_shop_id: foreignShopId,
});
await call(foreign.token, 'set_cash_policy', {
  p_shop_id: foreignShopId,
  p_policy_id: randomUUID(),
  p_petty_cash_target_cents: '15000',
  p_banking_weekdays: [3, 6],
});
await call(foreign.token, 'record_opening_cash_float', {
  p_shop_id: foreignShopId,
  p_float_id: randomUUID(),
  p_shop_session_id: foreignSessionId,
  p_amount_cents: '115000',
});
await call(foreign.token, 'activate_shop_session', { p_session_id: foreignSessionId });
const localSupplierId = randomUUID();
const foreignSupplierId = randomUUID();
seedHistoricalSupplier(sql, {
  shopId,
  supplierId: localSupplierId,
  name: 'Anti-oracle local supplier',
  actorId: owner.id,
});
seedHistoricalSupplier(sql, {
  shopId: foreignShopId,
  supplierId: foreignSupplierId,
  name: 'Anti-oracle foreign supplier',
  actorId: foreign.id,
});
const localPurchaseProductId = randomUUID();
await call(owner.token, 'create_product', {
  p_product_id: localPurchaseProductId,
  p_shop_id: shopId,
  p_name: 'Anti-oracle local physical item',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: randomUUID(),
  p_price_cents: 100,
});
const foreignProductId = randomUUID();
await call(foreign.token, 'create_product', {
  p_product_id: foreignProductId,
  p_shop_id: foreignShopId,
  p_name: 'Foreign service tender probe',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: randomUUID(),
  p_price_cents: 100,
});
const foreignSaleProductId = randomUUID();
digitalProducts.add(foreignSaleProductId);
await call(foreign.token, 'create_product', {
  p_product_id: foreignSaleProductId,
  p_shop_id: foreignShopId,
  p_name: 'Anti-oracle foreign service',
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'entered_at_sale',
  p_price_id: null,
  p_price_cents: null,
});
const foreignDigitalPolicy = await call(foreign.token, 'set_digital_sale_policy', {
  p_shop_id: foreignShopId,
  p_enabled: true,
  p_ceiling_cents: '9223372036854775807',
  p_expected_version: 0,
});
assert.equal(foreignDigitalPolicy.code, 'policy_recorded');
const submitPurchase = async ({
  actor,
  operationShop,
  session,
  supplier,
  supplierName,
  product,
}) => {
  const purchaseId = randomUUID();
  const operation = {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'purchase.record',
    payloadVersion: 1,
    shopId: operationShop,
    actorId: actor.id,
    deviceId,
    localSequence: ++seq,
    shopSessionId: session,
    clientCreatedAt: now,
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      purchaseId,
      supplierId: supplier,
      purchaseDate: '2026-10-07',
      lines: [
        {
          lineId: randomUUID(),
          productId: product,
          quantityThousandths: '1000',
          lineCostCents: '100',
        },
      ],
    },
  };
  seedHistoricalPurchase(sql, {
    shopId: operationShop,
    supplierId: supplier,
    supplierName,
    actor,
    sessionId: session,
    operation,
    purchaseId,
    purchaseDate: operation.payload.purchaseDate,
    lines: operation.payload.lines.map((line) => ({
      lineId: line.lineId,
      productId: line.productId,
      quantityThousandths: line.quantityThousandths,
      lineCostCents: line.lineCostCents,
    })),
  });
  return purchaseId;
};
const sameShopPurchaseId = await submitPurchase({
  token: owner.token,
  actor: owner,
  operationShop: shopId,
  session: antiSessionId,
  supplier: localSupplierId,
  supplierName: 'Anti-oracle local supplier',
  product: localPurchaseProductId,
});
const foreignPurchaseId = await submitPurchase({
  token: foreign.token,
  actor: foreign,
  operationShop: foreignShopId,
  session: foreignSessionId,
  supplier: foreignSupplierId,
  supplierName: 'Anti-oracle foreign supplier',
  product: foreignProductId,
});
const submitPurchasePayment = async (purchaseId, actor = owner) => {
  const expenseId = randomUUID();
  const operation = {
    ...ownerEnvelope(
      'expense.record',
      {
        expenseId,
        categoryCode: 'purchase_payment',
        description: 'Anti-oracle purchase payment',
        amountCents: '100',
        paymentSource: 'till_cash',
        purchaseId,
      },
      antiSessionId,
    ),
    actorId: actor.id,
  };
  const result = await rpc(actor.token, 'expense_record', { p_envelope: operation });
  return { status: result.response.status, body: result.body, expenseId };
};
// Sprint 11.3: a Worker v1 purchase payment is denied before any purchase lookup, so
// foreign, missing and same-shop purchases are indistinguishable and none consumes the slot.
const workerForeignPurchase = await submitPurchasePayment(foreignPurchaseId, worker);
const workerMissingPurchase = await submitPurchasePayment(randomUUID(), worker);
const workerOwnPurchase = await submitPurchasePayment(sameShopPurchaseId, worker);
for (const attempt of [workerForeignPurchase, workerMissingPurchase, workerOwnPurchase]) {
  const outcome = Array.isArray(attempt.body) ? attempt.body[0] : attempt.body;
  assert.equal(attempt.status, 200, JSON.stringify(attempt.body));
  assert.equal(outcome.state, 'rejected');
  assert.equal(outcome.code, 'not_authorized');
}
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&purchase_id=eq.${sameShopPurchaseId}&select=id`,
    )
  ).length,
  0,
  'Worker v1 purchase payment created no expense and left the purchase slot free',
);
const foreignPurchaseResult = await submitPurchasePayment(foreignPurchaseId);
const missingPurchaseResult = await submitPurchasePayment(randomUUID());
const externallyVisibleOperationResult = ({ status, body }) => {
  const result = Array.isArray(body) ? body[0] : body;
  return {
    status,
    keys: Object.keys(result ?? {}).sort(),
    kind: result?.kind,
    state: result?.state,
    code: result?.code,
    message: result?.message ?? null,
    metadata: result?.metadata ?? null,
    entity_refs: result?.entity_refs ?? result?.metadata?.entity_refs ?? null,
    replayed: result?.replayed,
  };
};
assert.deepEqual(
  externallyVisibleOperationResult(foreignPurchaseResult),
  externallyVisibleOperationResult(missingPurchaseResult),
  'foreign and nonexistent purchase IDs have identical complete observable results',
);
assert.equal(externallyVisibleOperationResult(foreignPurchaseResult).code, 'purchase_not_found');
const validPurchasePayment = await submitPurchasePayment(sameShopPurchaseId);
assert.equal(validPurchasePayment.status, 200, JSON.stringify(validPurchasePayment.body));
assert.equal(
  (Array.isArray(validPurchasePayment.body)
    ? validPurchasePayment.body[0]
    : validPurchasePayment.body
  ).code,
  'expense_recorded',
);
assert.equal(
  (
    await rows(
      owner.token,
      'expenses',
      `shop_id=eq.${shopId}&purchase_id=eq.${sameShopPurchaseId}&select=id,payment_source`,
    )
  ).length,
  1,
  'same-shop purchase payment creates its expense fact',
);
assert.deepEqual(
  await rows(
    owner.token,
    'cash_movements',
    `shop_id=eq.${shopId}&expense_id=eq.${validPurchasePayment.expenseId}&select=signed_delta_cents`,
  ),
  [{ signed_delta_cents: '-100' }],
  'same-shop till-funded purchase payment creates the exact cash outflow',
);

// The only private linked IDs in Sprint 8 command payloads are purchaseId and
// supersedesCountId. Create a real foreign count for the latter comparison.
const foreignSale = {
  ...{
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'sale.create',
    payloadVersion: 2,
    shopId: foreignShopId,
    actorId: foreign.id,
    deviceId,
    localSequence: ++seq,
    shopSessionId: foreignSessionId,
    clientCreatedAt: now,
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
  },
  payload: {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: foreignSaleProductId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '100',
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
  },
};
assert.equal(
  (await call(foreign.token, 'create_sale', { p_envelope: foreignSale })).code,
  'sale_recorded',
);
const foreignExpense = {
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType: 'expense.record',
  payloadVersion: 1,
  shopId: foreignShopId,
  actorId: foreign.id,
  deviceId,
  localSequence: ++seq,
  shopSessionId: foreignSessionId,
  clientCreatedAt: now,
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    expenseId: randomUUID(),
    categoryCode: 'supplies',
    description: 'Foreign operational expense',
    amountCents: '100',
    paymentSource: 'till_cash',
  },
};
assert.equal(
  (await call(foreign.token, 'expense_record', { p_envelope: foreignExpense })).code,
  'expense_recorded',
);
const foreignDepositDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Johannesburg',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
const foreignDeposit = {
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType: 'bank_deposit.record',
  payloadVersion: 1,
  shopId: foreignShopId,
  actorId: foreign.id,
  deviceId,
  localSequence: ++seq,
  shopSessionId: foreignSessionId,
  clientCreatedAt: now,
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: { depositId: randomUUID(), amountCents: '100', bankedOn: foreignDepositDate },
};
const foreignDepositResult = await request('/rest/v1/rpc/bank_deposit_record', {
  token: foreign.token,
  method: 'POST',
  body: { p_envelope: foreignDeposit },
});
assert.equal(foreignDepositResult.response.status, 200);
assert.deepEqual(
  [foreignDepositResult.body.state, foreignDepositResult.body.code],
  ['rejected', 'not_authorized'],
  'Owner cannot submit a Worker-owned deposit operation',
);
await call(foreign.token, 'begin_shop_closing', { p_session_id: foreignSessionId });
const foreignCount = {
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType: 'cash.count',
  payloadVersion: 1,
  shopId: foreignShopId,
  actorId: foreign.id,
  deviceId,
  localSequence: ++seq,
  shopSessionId: foreignSessionId,
  clientCreatedAt: now,
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: { countId: randomUUID(), countedCents: '0' },
};
assert.equal(
  (await call(foreign.token, 'cash_count', { p_envelope: foreignCount })).code,
  'cash_counted',
);
await call(owner.token, 'begin_shop_closing', { p_session_id: antiSessionId });
const localCountRoot = {
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType: 'cash.count',
  payloadVersion: 1,
  shopId,
  actorId: worker.id,
  deviceId,
  localSequence: ++seq,
  shopSessionId: antiSessionId,
  clientCreatedAt: now,
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: { countId: randomUUID(), countedCents: '0' },
};
assert.equal(
  (await call(worker.token, 'cash_count', { p_envelope: localCountRoot })).code,
  'cash_counted',
);
const submitCountReference = async (supersedesCountId) => {
  const operation = {
    ...localCountRoot,
    operationId: randomUUID(),
    localSequence: ++seq,
    payload: { countId: randomUUID(), countedCents: '0', supersedesCountId },
  };
  const response = await rpc(worker.token, 'cash_count', { p_envelope: operation });
  return { status: response.response.status, body: response.body };
};
const foreignCountResult = await submitCountReference(foreignCount.payload.countId);
const missingCountResult = await submitCountReference(randomUUID());
assert.deepEqual(
  externallyVisibleOperationResult(foreignCountResult),
  externallyVisibleOperationResult(missingCountResult),
  'foreign and nonexistent count references have identical complete observable results',
);
assert.equal(
  externallyVisibleOperationResult(foreignCountResult).code,
  'count_supersession_invalid',
);
const validCountRecount = await submitCountReference(localCountRoot.payload.countId);
assert.equal(validCountRecount.status, 200);
assert.equal(
  (Array.isArray(validCountRecount.body) ? validCountRecount.body[0] : validCountRecount.body).code,
  'cash_counted',
);
const staleSameShopCount = await submitCountReference(localCountRoot.payload.countId);
assert.equal(staleSameShopCount.status, 200);
assert.equal(
  (Array.isArray(staleSameShopCount.body) ? staleSameShopCount.body[0] : staleSameShopCount.body)
    .code,
  'count_supersession_invalid',
  'existing same-shop non-tip count has a truthful stale-reference result',
);

// Exercise config RPCs against fixture-only, intentionally unmapped 23505
// trigger failures. Production functions have no blanket unique_violation map.
const unknownPolicyId = randomUUID();
const unknownPolicyUnique = await rpc(foreign.token, 'cash_set_policy_with_local_fault', {
  p_shop_id: foreignShopId,
  p_policy_id: unknownPolicyId,
  p_petty_cash_target_cents: '987654321',
  p_banking_weekdays: [1],
});
assert.equal(unknownPolicyUnique.response.status, 409);
assert.equal(unknownPolicyUnique.body.code, '23505');
assert.equal(unknownPolicyUnique.body.message, 'synthetic unmapped policy unique failure');
assert.equal(
  (
    await rows(
      foreign.token,
      'cash_policies',
      `shop_id=eq.${foreignShopId}&id=eq.${unknownPolicyId}&select=id`,
    )
  ).length,
  0,
  'unmapped policy uniqueness leaves no partial config row',
);
await call(foreign.token, 'set_cash_policy', {
  p_shop_id: foreignShopId,
  p_policy_id: unknownPolicyId,
  p_petty_cash_target_cents: '987654321',
  p_banking_weekdays: [1],
});

const floatFaultShopId = randomUUID();
const floatFaultSessionId = randomUUID();
assert.equal(
  (
    await admin('/rest/v1/shops', 'POST', {
      id: floatFaultShopId,
      name: 'Opening float unique probe',
    })
  ).response.status,
  201,
);
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: floatFaultShopId,
      user_id: owner.id,
      role: 'owner',
    })
  ).response.status,
  201,
);
await call(owner.token, 'open_shop_session', {
  p_session_id: floatFaultSessionId,
  p_shop_id: floatFaultShopId,
});
const floatRetryId = randomUUID();
const unknownFloatUnique = await rpc(owner.token, 'cash_record_float_with_local_fault', {
  p_shop_id: floatFaultShopId,
  p_float_id: floatRetryId,
  p_session_id: floatFaultSessionId,
  p_amount: '987654321',
});
assert.equal(unknownFloatUnique.response.status, 409);
assert.equal(unknownFloatUnique.body.code, '23505');
assert.equal(unknownFloatUnique.body.message, 'synthetic unmapped opening-float unique failure');
assert.equal(
  (await rows(owner.token, 'cash_opening_floats', `shop_id=eq.${floatFaultShopId}&select=id`))
    .length,
  0,
  'unmapped opening-float uniqueness leaves no partial row',
);
await call(owner.token, 'record_opening_cash_float', {
  p_shop_id: floatFaultShopId,
  p_float_id: floatRetryId,
  p_shop_session_id: floatFaultSessionId,
  p_amount_cents: '987654321',
});
for (const view of safeViews) {
  assert.equal(
    (await rows(foreign.token, view, `shop_id=eq.${shopId}&select=*`)).length,
    0,
    `foreign member cannot read ${view}`,
  );
  const anonymous = await request(`/rest/v1/${view}?shop_id=eq.${shopId}&select=*`);
  assert.notEqual(anonymous.response.status, 200, `anon cannot read ${view}`);
}
const activeWorker = await user('direct-write-active-worker');
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: shopId,
      user_id: activeWorker.id,
      role: 'worker',
    })
  ).response.status,
  201,
);
assert.equal(
  (
    await admin(`/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${worker.id}`, 'PATCH', {
      revoked_at: new Date().toISOString(),
    })
  ).response.status,
  200,
);
for (const view of safeViews)
  assert.equal(
    (await rows(worker.token, view, `shop_id=eq.${shopId}&select=*`)).length,
    0,
    `revoked member cannot read ${view}`,
  );

const factTables = [
  'sale_payments',
  'cash_movements',
  'expenses',
  'bank_deposits',
  'cash_counts',
  'cash_opening_floats',
  'cash_policies',
];
const safeViewNames = {
  sale_payments: 'sale_payment_view',
  cash_movements: 'cash_movement_view',
  expenses: 'expense_view',
  bank_deposits: 'bank_deposit_view',
  cash_counts: 'cash_count_view',
  cash_opening_floats: 'cash_opening_float_view',
  cash_policies: 'cash_policy_view',
};
const selects = {
  sale_payments:
    'id,shop_id,sale_id,operation_id,shop_session_id,actor_user_id,method,amount_cents,terminal_approved',
  cash_movements:
    'id,shop_id,operation_id,shop_session_id,actor_user_id,movement_type,signed_delta_cents,sale_payment_id,expense_id,bank_deposit_id',
  expenses:
    'id,shop_id,operation_id,shop_session_id,actor_user_id,category_code,description,amount_cents,payment_source,purchase_id',
  bank_deposits:
    'id,shop_id,operation_id,shop_session_id,actor_user_id,amount_cents,banked_on,policy_id,available_before_cents,petty_cash_target_cents,expected_deposit_cents,variance_cents',
  cash_counts:
    'id,shop_id,operation_id,shop_session_id,actor_user_id,closing_attempt_seq,basis_cents,basis_source,movement_watermark,movement_net_cents,expected_cents,counted_cents,variance_cents,supersedes_count_id',
  cash_opening_floats: 'id,shop_id,shop_session_id,amount_cents,actor_user_id',
  cash_policies: 'id,shop_id,version_number,petty_cash_target_cents,banking_weekdays,created_by',
};
const insertBody = (table, row, id) => {
  if (table === 'sale_payments') return { ...row, id, amount_cents: '1' };
  if (table === 'cash_movements') {
    const delta = BigInt(row.signed_delta_cents);
    return {
      id,
      shop_id: row.shop_id,
      operation_id: row.operation_id,
      shop_session_id: row.shop_session_id,
      actor_user_id: row.actor_user_id,
      movement_type: row.movement_type,
      amount_cents: '1',
      direction: delta < 0n ? 'out' : 'in',
      sale_payment_id: row.sale_payment_id,
      expense_id: row.expense_id,
      bank_deposit_id: row.bank_deposit_id,
    };
  }
  if (table === 'expenses') return { ...row, id, amount_cents: '1' };
  if (table === 'bank_deposits') return { ...row, id, amount_cents: '1' };
  if (table === 'cash_counts') return { ...row, id, counted_cents: '0' };
  if (table === 'cash_opening_floats') return { ...row, id, amount_cents: '1' };
  return { ...row, id, petty_cash_target_cents: '1' };
};
const directBankDepositRows = (shopId, depositId) => {
  const depositFilter = depositId ? ` and id=${q(depositId)}` : '';
  return JSON.parse(
    sql(`
      select coalesce(jsonb_agg(jsonb_build_object(
        'id',id::text,'shop_id',shop_id::text,'operation_id',operation_id::text,
        'shop_session_id',shop_session_id::text,'actor_user_id',actor_user_id::text,
        'amount_cents',amount_cents::text,'banked_on',banked_on::text,
        'policy_id',policy_id::text,'available_before_cents',available_before_cents::text,
        'petty_cash_target_cents',petty_cash_target_cents::text,
        'expected_deposit_cents',expected_deposit_cents::text,'variance_cents',variance_cents::text
      ) order by recorded_at), '[]'::jsonb)::text
      from public.bank_deposits where shop_id=${q(shopId)}${depositFilter}
    `),
  );
};
const witnessFor = (targetShop) => (targetShop === shopId ? owner : foreign);
const directRoles = [
  { label: 'Owner', token: owner.token, key: anonKey, targetShop: shopId },
  { label: 'Worker', token: activeWorker.token, key: anonKey, targetShop: shopId },
  { label: 'foreign active member', token: foreign.token, key: anonKey, targetShop: shopId },
  { label: 'revoked member', token: worker.token, key: anonKey, targetShop: shopId },
  { label: 'anon', token: anonKey, key: anonKey, targetShop: shopId },
  { label: 'service_role', token: serviceKey, key: serviceKey, targetShop: shopId },
];
const directResults = [];
const directResult = (role, table, action, result) => {
  const code = result.body?.code ?? '-';
  const message = String(result.body?.message ?? '-')
    .replaceAll(/\s+/g, ' ')
    .slice(0, 90);
  return `${role}:${table}:${action}:HTTP ${result.response.status}:code=${code}:message=${message}:mutation=NO`;
};
for (const table of factTables) {
  for (const role of directRoles) {
    const witness = witnessFor(role.targetShop);
    const view = safeViewNames[table];
    const targetRows =
      table === 'bank_deposits'
        ? directBankDepositRows(role.targetShop)
        : await rows(witness.token, view, `shop_id=eq.${role.targetShop}&select=${selects[table]}`);
    assert.ok(
      targetRows.length > 0,
      `${role.label} direct-write probe has an existing ${table} row`,
    );
    const target = targetRows[0];
    const candidateId = randomUUID();
    const post = await request(`/rest/v1/${table}?select=id`, {
      token: role.token,
      key: role.key,
      method: 'POST',
      body: insertBody(table, target, candidateId),
    });
    const afterInsert =
      table === 'bank_deposits'
        ? directBankDepositRows(role.targetShop, candidateId)
        : await rows(
            witness.token,
            view,
            `shop_id=eq.${role.targetShop}&id=eq.${candidateId}&select=id`,
          );
    assert.equal(afterInsert.length, 0, `${role.label} POST did not create ${table}`);
    directResults.push(directResult(role.label, table, 'POST', post));

    const before =
      table === 'bank_deposits'
        ? [target]
        : await rows(
            witness.token,
            view,
            `shop_id=eq.${role.targetShop}&id=eq.${target.id}&select=${selects[table]}`,
          );
    assert.equal(before.length, 1);
    const patchField =
      table === 'expenses'
        ? { description: 'unauthorized rewrite' }
        : table === 'cash_counts'
          ? { counted_cents: '1' }
          : table === 'cash_policies'
            ? { petty_cash_target_cents: '2' }
            : { amount_cents: '2' };
    const patch = await request(
      `/rest/v1/${table}?shop_id=eq.${role.targetShop}&id=eq.${target.id}`,
      {
        token: role.token,
        key: role.key,
        method: 'PATCH',
        body: patchField,
      },
    );
    const afterPatch =
      table === 'bank_deposits'
        ? directBankDepositRows(role.targetShop, target.id)
        : await rows(
            witness.token,
            view,
            `shop_id=eq.${role.targetShop}&id=eq.${target.id}&select=${selects[table]}`,
          );
    assert.deepEqual(afterPatch, before, `${role.label} PATCH did not change ${table}`);
    directResults.push(directResult(role.label, table, 'PATCH', patch));

    const deletion = await request(
      `/rest/v1/${table}?shop_id=eq.${role.targetShop}&id=eq.${target.id}`,
      {
        token: role.token,
        key: role.key,
        method: 'DELETE',
      },
    );
    const afterDelete =
      table === 'bank_deposits'
        ? directBankDepositRows(role.targetShop, target.id)
        : await rows(
            witness.token,
            view,
            `shop_id=eq.${role.targetShop}&id=eq.${target.id}&select=${selects[table]}`,
          );
    assert.deepEqual(afterDelete, before, `${role.label} DELETE did not remove ${table}`);
    directResults.push(directResult(role.label, table, 'DELETE', deletion));
  }
}
assert.equal(directResults.length, 6 * 7 * 3);

for (const table of factTables) {
  for (const [who, token, key] of [
    ['owner', owner.token, anonKey],
    ['worker', activeWorker.token, anonKey],
    ['foreign', foreign.token, anonKey],
    ['revoked', worker.token, anonKey],
    ['anon', anonKey, anonKey],
    ['service_role', serviceKey, serviceKey],
  ]) {
    const raw = await request(`/rest/v1/${table}?shop_id=eq.${shopId}&select=*`, { token, key });
    assert.notEqual(raw.response.status, 200, `${who} cannot read raw ${table}`);
  }
}

for (const [name, token] of [
  ['active Worker', activeWorker.token],
  ['revoked Worker', worker.token],
]) {
  for (const [rpcName, args] of [
    [
      'set_cash_policy',
      {
        p_shop_id: shopId,
        p_policy_id: randomUUID(),
        p_petty_cash_target_cents: '7',
        p_banking_weekdays: [2],
      },
    ],
    [
      'record_opening_cash_float',
      {
        p_shop_id: shopId,
        p_float_id: randomUUID(),
        p_shop_session_id: sessionId,
        p_amount_cents: '7',
      },
    ],
  ]) {
    const deniedConfig = await rpc(token, rpcName, args);
    assert.notEqual(deniedConfig.response.status, 200, `${name} cannot invoke ${rpcName}`);
  }
}
// Trusted local poison fixture: one unrelated shop has individually valid
// bigint movement rows whose basis-plus-net exceeds bigint. The authenticated
// Owner's filtered reads must compute only their authorized requested shop.
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: foreignShopId,
      user_id: owner.id,
      role: 'owner',
    })
  ).response.status,
  201,
);
const poisonOperationId = randomUUID();
const poisonPaymentId = randomUUID();
await withCommittedFixture({
  create: async () => {
    const poisonSql = `BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_payment_id)
VALUES ('${foreignShopId}','${poisonOperationId}','${foreignSessionId}','${foreign.id}','cash_sale',9223372036854775807,'in','${poisonPaymentId}');
COMMIT;`;
    execFileSync('psql', [env.DB_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-c', poisonSql], {
      stdio: 'pipe',
    });
  },
  exercise: async () => {
    for (const view of ['cash_position_view', 'cash_session_reconciliation_view']) {
      const scoped = await rows(
        owner.token,
        view,
        `shop_id=eq.${shopId}&select=shop_id,shop_session_id,basis_source`,
      );
      assert.ok(
        scoped.length > 0,
        `healthy shop read succeeds despite poisoned unrelated ${view} history`,
      );
      assert.ok(
        scoped.every((row) => row.shop_id === shopId),
        `${view} returns only requested shop rows`,
      );
    }
  },
  cleanup: async () => {
    const cleanupSql = `BEGIN;
SET LOCAL session_replication_role = replica;
DELETE FROM public.cash_movements
WHERE shop_id = '${foreignShopId}'
  AND operation_id = '${poisonOperationId}'
  AND sale_payment_id = '${poisonPaymentId}';
COMMIT;`;
    execFileSync('psql', [env.DB_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-c', cleanupSql], {
      stdio: 'pipe',
    });
  },
  assertClean: async () => {
    assert.equal(
      sql(
        `select count(*) from public.cash_movements where shop_id='${foreignShopId}' and operation_id='${poisonOperationId}' and sale_payment_id='${poisonPaymentId}'`,
      ),
      '0',
      'poison fixture is absent after its API assertions',
    );
    assert.equal(
      sql("select current_setting('session_replication_role')"),
      'origin',
      'replication role returns to origin after fixture cleanup',
    );
  },
});
const denied = directResults;
const anonRead = await request(`/rest/v1/cash_movement_view?shop_id=eq.${shopId}&select=id`);
assert.notEqual(anonRead.response.status, 200);

// The legacy supersession fixture must enter CLOSING before the deployment gate is enabled.
// The gate correctly rejects new legacy closing attempts after activation, while this fixture
// verifies that the historical basis selector excludes a superseded legacy count.
const supersededBasisFixture = await exactMoneyShop(
  'Superseded count basis anchor',
  '1000',
  '0',
  true,
  false,
);
await call(owner.token, 'begin_shop_closing', {
  p_session_id: supersededBasisFixture.session,
});
const supersededRootId = randomUUID();
const supersededRoot = await call(worker.token, 'cash_count', {
  p_envelope: supersededBasisFixture.makeOperation('cash.count', {
    countId: supersededRootId,
    countedCents: '1111',
  }),
});
assert.equal(supersededRoot.code, 'cash_counted');
const effectiveCountId = randomUUID();
const effectiveCount = await call(worker.token, 'cash_count', {
  p_envelope: supersededBasisFixture.makeOperation('cash.count', {
    countId: effectiveCountId,
    countedCents: '2222',
    supersedesCountId: supersededRootId,
  }),
});
assert.equal(effectiveCount.code, 'cash_counted');
await call(owner.token, 'close_shop_session', { p_session_id: supersededBasisFixture.session });
const supersededLaterSession = randomUUID();
await call(owner.token, 'open_shop_session', {
  p_session_id: supersededLaterSession,
  p_shop_id: supersededBasisFixture.id,
});
await call(owner.token, 'activate_shop_session', { p_session_id: supersededLaterSession });

// Real Worker-token privacy probe for the activated CLOSING pre-count state.
// The distinctive opening amount would reveal the basis if any reader bypassed
// the central server visibility predicate.
const privacyShopId = randomUUID();
const privacySessionId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: privacyShopId, name: '11.5 privacy probe' }))
    .response.status,
  201,
);
for (const [u, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
])
  assert.equal(
    (
      await admin('/rest/v1/shop_memberships', 'POST', {
        shop_id: privacyShopId,
        user_id: u.id,
        role,
      })
    ).response.status,
    201,
  );
const privacyWorkerMembership = (
  await serviceRows(
    'shop_memberships',
    `shop_id=eq.${privacyShopId}&user_id=eq.${worker.id}&select=id`,
  )
)[0].id;
await call(owner.token, 'open_shop_session', {
  p_session_id: privacySessionId,
  p_shop_id: privacyShopId,
});
await call(owner.token, 'set_cash_policy', {
  p_shop_id: privacyShopId,
  p_policy_id: randomUUID(),
  p_petty_cash_target_cents: '10000',
  p_banking_weekdays: [1, 3, 6],
});
await call(owner.token, 'record_opening_cash_float', {
  p_shop_id: privacyShopId,
  p_float_id: randomUUID(),
  p_shop_session_id: privacySessionId,
  p_amount_cents: '73129',
});
await call(owner.token, 'activate_shop_session', { p_session_id: privacySessionId });
const enableBody = {
  p_capability_version: '11.5-worker-privacy-api',
  p_enabled_by: owner.id,
};
let enabled = await admin('/rest/v1/rpc/enable_closing_regime_activation', 'POST', enableBody);
// This one-time activation is idempotent. Retry one cold catalog-cache timeout; the exact same
// security assertion runs again and either completes or remains a visible failure.
if (enabled.body?.code === '57014')
  enabled = await admin('/rest/v1/rpc/enable_closing_regime_activation', 'POST', enableBody);
assert.equal(enabled.response.status, 200, JSON.stringify(enabled.body));
const activated = await admin('/rest/v1/rpc/activate_stock_count_regime', 'POST', {
  p_shop_id: privacyShopId,
  p_activated_by: owner.id,
});
assert.equal(activated.response.status, 200, JSON.stringify(activated.body));

// The first closed count below must absorb these real pre-count cash facts.
const privacyDeviceId = randomUUID();
const privacyOwnerDeviceId = randomUUID();
await call(worker.token, 'register_device_actor', {
  p_shop_id: privacyShopId,
  p_device_id: privacyDeviceId,
});
await call(owner.token, 'register_device_actor', {
  p_shop_id: privacyShopId,
  p_device_id: privacyOwnerDeviceId,
});
const privacyProductId = randomUUID();
digitalProducts.add(privacyProductId);
await call(owner.token, 'create_product', {
  p_product_id: privacyProductId,
  p_shop_id: privacyShopId,
  p_name: 'Float boundary cash item',
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'entered_at_sale',
  p_price_id: null,
  p_price_cents: null,
});
const privacyDigitalPolicy = await call(owner.token, 'set_digital_sale_policy', {
  p_shop_id: privacyShopId,
  p_enabled: true,
  p_ceiling_cents: '9223372036854775807',
  p_expected_version: 0,
});
assert.equal(privacyDigitalPolicy.code, 'policy_recorded');
assert.equal(
  (
    await call(worker.token, 'create_sale', {
      p_envelope: {
        envelopeVersion: 1,
        operationId: randomUUID(),
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: privacyShopId,
        actorId: worker.id,
        deviceId: privacyDeviceId,
        localSequence: 1,
        shopSessionId: privacySessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          saleId: randomUUID(),
          lines: [
            {
              lineId: randomUUID(),
              productId: privacyProductId,
              pricingMode: 'entered_at_sale',
              quantityThousandths: '1000',
              unitPriceCents: '100',
            },
          ],
          payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
        },
      },
    })
  ).code,
  'sale_recorded',
);
assert.equal(
  (
    await call(owner.token, 'expense_record', {
      p_envelope: {
        envelopeVersion: 1,
        operationId: randomUUID(),
        operationType: 'expense.record',
        payloadVersion: 1,
        shopId: privacyShopId,
        actorId: owner.id,
        deviceId: privacyOwnerDeviceId,
        localSequence: 1,
        shopSessionId: privacySessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          expenseId: randomUUID(),
          categoryCode: 'supplies',
          description: 'Pre-count cash expense',
          amountCents: '20',
          paymentSource: 'till_cash',
        },
      },
    })
  ).code,
  'expense_recorded',
);

// Real-value boundary proof for the float anchor. Each fixture closes through
// the existing exception path without creating a count, so the later session
// must carry the float and all post-float cash movements from the anchor session.
async function floatAnchorCase(
  label,
  saleCents,
  expenseCents,
  expectedCents,
  laterSaleCents = 0,
  laterExpenseCents = 0,
) {
  const fixture = await exactMoneyShop(`Float boundary ${label}`, '1000', '0');
  const regime = await admin('/rest/v1/rpc/activate_stock_count_regime', 'POST', {
    p_shop_id: fixture.id,
    p_activated_by: owner.id,
  });
  assert.equal(regime.response.status, 200, JSON.stringify(regime.body));
  if (saleCents > 0) {
    const sale = fixture.makeOperation(
      'sale.create',
      {
        saleId: randomUUID(),
        lines: [
          {
            lineId: randomUUID(),
            productId: fixture.productId,
            pricingMode: 'entered_at_sale',
            quantityThousandths: '1000',
            unitPriceCents: String(saleCents),
          },
        ],
        payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: String(saleCents) }],
      },
      2,
    );
    assert.equal(
      (await call(worker.token, 'create_sale', { p_envelope: sale })).code,
      'sale_recorded',
      `${label}: canonical sale accepted`,
    );
  }
  if (expenseCents > 0) {
    const expense = fixture.makeOperation('expense.record', {
      expenseId: randomUUID(),
      categoryCode: 'supplies',
      description: label,
      amountCents: String(expenseCents),
      paymentSource: 'till_cash',
    });
    assert.equal(
      (await call(owner.token, 'expense_record', { p_envelope: expense })).code,
      'expense_recorded',
      `${label}: canonical expense accepted`,
    );
  }
  await call(owner.token, 'begin_shop_closing_v2', {
    p_session_id: fixture.session,
    p_blind_contract: 3,
  });
  const attempt = Number(
    sql(
      `select max(seq) from public.shop_session_state_history where session_id=${q(fixture.session)} and to_state='closing'`,
    ),
  );
  const close = await call(owner.token, 'close_shop_session_with_exception', {
    p_session_id: fixture.session,
    p_closing_attempt_seq: attempt,
    p_close_id: randomUUID(),
    p_reason_code: 'worker_unavailable',
    p_note: null,
    p_acknowledged_items: ['cash_count_missing', 'stock_count_missing'],
  });
  assert.equal(close.state, 'closed', `${label}: no-count close preserves float-anchor path`);
  const laterSession = randomUUID();
  await call(owner.token, 'open_shop_session', {
    p_session_id: laterSession,
    p_shop_id: fixture.id,
  });
  await call(owner.token, 'activate_shop_session', { p_session_id: laterSession });
  if (laterSaleCents > 0) {
    const sale = {
      ...envelope(
        'sale.create',
        {
          saleId: randomUUID(),
          lines: [
            {
              lineId: randomUUID(),
              productId: fixture.productId,
              pricingMode: 'entered_at_sale',
              quantityThousandths: '1000',
              unitPriceCents: String(laterSaleCents),
            },
          ],
          payments: [
            { paymentId: randomUUID(), method: 'cash', amountCents: String(laterSaleCents) },
          ],
        },
        laterSession,
      ),
      shopId: fixture.id,
      actorId: worker.id,
      payloadVersion: 2,
    };
    assert.equal(
      (await call(worker.token, 'create_sale', { p_envelope: sale })).code,
      'sale_recorded',
      `${label}: later-session canonical sale`,
    );
  }
  if (laterExpenseCents > 0) {
    const expense = {
      ...envelope(
        'expense.record',
        {
          expenseId: randomUUID(),
          categoryCode: 'supplies',
          description: `${label} later`,
          amountCents: String(laterExpenseCents),
          paymentSource: 'till_cash',
        },
        laterSession,
      ),
      shopId: fixture.id,
      actorId: owner.id,
    };
    assert.equal(
      (await call(owner.token, 'expense_record', { p_envelope: expense })).code,
      'expense_recorded',
      `${label}: later-session canonical expense`,
    );
  }
  let basisSession = laterSession;
  if (laterSaleCents || laterExpenseCents) {
    await call(owner.token, 'begin_shop_closing_v2', {
      p_session_id: laterSession,
      p_blind_contract: 3,
    });
    const laterAttempt = Number(
      sql(
        `select max(seq) from public.shop_session_state_history where session_id=${q(laterSession)} and to_state='closing'`,
      ),
    );
    const laterClose = await call(owner.token, 'close_shop_session_with_exception', {
      p_session_id: laterSession,
      p_closing_attempt_seq: laterAttempt,
      p_close_id: randomUUID(),
      p_reason_code: 'worker_unavailable',
      p_note: null,
      p_acknowledged_items: ['cash_count_missing', 'stock_count_missing'],
    });
    assert.equal(
      laterClose.state,
      'closed',
      `${label}: later movement session closes without count`,
    );
    basisSession = randomUUID();
    await call(owner.token, 'open_shop_session', {
      p_session_id: basisSession,
      p_shop_id: fixture.id,
    });
    await call(owner.token, 'activate_shop_session', { p_session_id: basisSession });
  }
  const position = await rows(
    owner.token,
    'cash_position_view',
    `shop_id=eq.${fixture.id}&shop_session_id=eq.${basisSession}&select=basis_cents,basis_source,expected_cash_cents`,
  );
  assert.deepEqual(
    position,
    [
      {
        basis_cents: String(expectedCents),
        basis_source: 'carried_uncounted',
        expected_cash_cents: String(expectedCents),
      },
    ],
    `${label}: exact canonical carried cash`,
  );
  const legacy = sql(
    `select basis_cents::text from private.cash_session_basis_legacy(${q(fixture.id)}::uuid,${q(basisSession)}::uuid)`,
  );
  assert.equal(legacy, String(expectedCents), `${label}: legacy helper matches activated basis`);
  if (label.includes('F2')) {
    const originalBoundaryResult =
      sql(`select (f.amount_cents::numeric+coalesce(sum(m.delta_cents::numeric) filter(where
        (ms.opened_at,ms.id)>(fs.opened_at,fs.id) and
        (ms.opened_at,ms.id)<(select opened_at,id from public.shop_sessions where id=${q(basisSession)}::uuid)),0))::text
      from public.cash_opening_floats f join public.shop_sessions fs on fs.id=f.shop_session_id and fs.shop_id=f.shop_id
      left join public.cash_movements m on m.shop_id=f.shop_id
      left join public.shop_sessions ms on ms.shop_id=m.shop_id and ms.id=m.shop_session_id
      where f.shop_id=${q(fixture.id)} group by f.amount_cents`);
    assert.equal(
      originalBoundaryResult,
      '1000',
      'M1 discriminator: the original strictly-after-session sum omits the same-session +100 sale',
    );
    assert.notEqual(
      originalBoundaryResult,
      String(expectedCents),
      'same-session sale fixture distinguishes the known defect',
    );
    assertBehavioralMutation(
      fixture.id,
      basisSession,
      'M1 old strict session boundary',
      'and m.recorded_at>float_row.recorded_at;',
      'and ms.session_ordinal>float_session.session_ordinal;',
      1000,
    );
    assertBehavioralMutation(
      fixture.id,
      basisSession,
      'M5 omit same-session sale',
      'and m.recorded_at>float_row.recorded_at;',
      "and m.recorded_at>float_row.recorded_at and m.movement_type<>'cash_sale';",
      1000,
    );
  }
  if (label.includes('F1'))
    assertBehavioralMutation(
      fixture.id,
      basisSession,
      'M2 double-count opening float',
      'carried:=float_row.amount_cents::numeric+net;',
      'carried:=float_row.amount_cents::numeric+net+float_row.amount_cents;',
      2000,
    );
  if (label.includes('F3'))
    assertBehavioralMutation(
      fixture.id,
      basisSession,
      'M4 omit same-session expense',
      'and m.recorded_at>float_row.recorded_at;',
      "and m.recorded_at>float_row.recorded_at and m.movement_type<>'cash_expense';",
      1000,
    );
  return fixture;
}

await floatAnchorCase('F1 float only', 0, 0, 1000);
await floatAnchorCase('F2 same-session sale', 100, 0, 1100);
await floatAnchorCase('F3 same-session expense', 0, 20, 980);
await floatAnchorCase('F4 sale plus expense exactly once', 100, 20, 1080);
await floatAnchorCase('F5 anchor and later-session sale', 100, 0, 1150, 50, 0);
await floatAnchorCase('F6 multiple movements across sessions', 100, 20, 1110, 40, 10);

// Directly prove both basis selectors exclude a superseded count. The root
// and effective successor deliberately record different actual amounts so a
// selector mutation is visible in the later carried basis.
const countSelection = await rows(
  owner.token,
  'cash_counts',
  `shop_id=eq.${supersededBasisFixture.id}&select=id,counted_cents,supersedes_count_id&order=recorded_at.asc`,
);
assert.deepEqual(countSelection, [
  { id: supersededRootId, counted_cents: '1111', supersedes_count_id: null },
  { id: effectiveCountId, counted_cents: '2222', supersedes_count_id: supersededRootId },
]);
const activatedSupersededBasis = sql(
  `select basis_cents::text||':'||basis_source from private.cash_session_basis(${q(supersededBasisFixture.id)}::uuid,${q(supersededLaterSession)}::uuid)`,
);
const legacySupersededBasis = sql(
  `select basis_cents::text||':'||basis_source from private.cash_session_basis_legacy(${q(supersededBasisFixture.id)}::uuid,${q(supersededLaterSession)}::uuid)`,
);
assert.equal(activatedSupersededBasis, '2222:prior_count');
assert.equal(legacySupersededBasis, '2222:prior_count');
assert.deepEqual(
  await rows(
    owner.token,
    'cash_position_view',
    `shop_id=eq.${supersededBasisFixture.id}&shop_session_id=eq.${supersededLaterSession}&select=basis_cents,basis_source,expected_cash_cents`,
  ),
  [{ basis_cents: '2222', basis_source: 'prior_count', expected_cash_cents: '2222' }],
  'later cash position carries the canonical successor actual, not superseded actual 1111',
);
assert.equal(
  sql(
    `select id::text from public.cash_counts where shop_id=${q(supersededBasisFixture.id)} and id=${q(effectiveCountId)}::uuid`,
  ),
  effectiveCountId,
  'basis amount and source match the canonical successor row identifier',
);
sql(`do $mutation$
  declare original text; mutant text; actual bigint; actual_activated bigint; restored_hash text;
  begin
    select pg_catalog.pg_get_functiondef('private.cash_session_basis_legacy(uuid,uuid)'::regprocedure) into original;
    mutant:=replace(original,
      'and not exists(select 1 from public.cash_counts n where n.shop_id=c.shop_id and n.supersedes_count_id=c.id)',
      'and c.id = '||quote_literal(${q(supersededRootId)})||'::uuid');
    if mutant=original then raise exception 'C3 mutation source not found'; end if;
    execute mutant;
    select b.basis_cents into actual from private.cash_session_basis_legacy(${q(supersededBasisFixture.id)}::uuid,${q(supersededLaterSession)}::uuid) b;
    if actual is distinct from 1111 then raise exception 'C3 broken selector mutation did not select superseded count: %',actual; end if;
    select b.basis_cents into actual_activated from private.cash_session_basis(${q(supersededBasisFixture.id)}::uuid,${q(supersededLaterSession)}::uuid) b;
    if actual_activated is distinct from 1111 then raise exception 'C3 main helper did not expose the broken legacy selector: %',actual_activated; end if;
    execute original;
    select encode(extensions.digest(pg_catalog.pg_get_functiondef('private.cash_session_basis_legacy(uuid,uuid)'::regprocedure),'sha256'),'hex') into restored_hash;
    if restored_hash is distinct from '1d849a9495f9c9c5fe5bcbdbe020ca7abba2e8ddb8a16f0d3dd87b534b1df680' then raise exception 'canonical legacy basis fingerprint not restored after C3 mutation'; end if;
  exception when others then
    if original is not null then execute original; end if;
    raise;
  end
$mutation$`);
sql('select private.assert_closing_regime_capabilities()');

// Timestamp ties are not ordered across the float and movement tables. Set an
// otherwise canonical float row to the sale event timestamp in this isolated
// local fixture, then prove both implementations fail closed.
const tiedFixture = await exactMoneyShop('Float event timestamp tie', '1000', '0');
const tiedRegime = await admin('/rest/v1/rpc/activate_stock_count_regime', 'POST', {
  p_shop_id: tiedFixture.id,
  p_activated_by: owner.id,
});
assert.equal(tiedRegime.response.status, 200, JSON.stringify(tiedRegime.body));
const tiedSale = tiedFixture.makeOperation(
  'sale.create',
  {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: tiedFixture.productId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '100',
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents: '100' }],
  },
  2,
);
assert.equal(
  (await call(worker.token, 'create_sale', { p_envelope: tiedSale })).code,
  'sale_recorded',
);
sql(`begin; set local session_replication_role=replica;
  update public.cash_opening_floats f set recorded_at=(select m.recorded_at from public.cash_movements m where m.shop_id=f.shop_id order by m.ledger_seq limit 1)
  where f.shop_id=${q(tiedFixture.id)}; commit;`);
await call(owner.token, 'begin_shop_closing_v2', {
  p_session_id: tiedFixture.session,
  p_blind_contract: 3,
});
const tiedAttempt = Number(
  sql(
    `select max(seq) from public.shop_session_state_history where session_id=${q(tiedFixture.session)} and to_state='closing'`,
  ),
);
const tiedClose = await call(owner.token, 'close_shop_session_with_exception', {
  p_session_id: tiedFixture.session,
  p_closing_attempt_seq: tiedAttempt,
  p_close_id: randomUUID(),
  p_reason_code: 'worker_unavailable',
  p_note: null,
  p_acknowledged_items: ['cash_count_missing', 'stock_count_missing'],
});
assert.equal(tiedClose.state, 'closed');
const tiedLaterSession = randomUUID();
await call(owner.token, 'open_shop_session', {
  p_session_id: tiedLaterSession,
  p_shop_id: tiedFixture.id,
});
await call(owner.token, 'activate_shop_session', { p_session_id: tiedLaterSession });
const tiedPosition = await rows(
  owner.token,
  'cash_position_view',
  `shop_id=eq.${tiedFixture.id}&shop_session_id=eq.${tiedLaterSession}&select=basis_cents,basis_source,expected_cash_cents`,
);
assert.deepEqual(
  tiedPosition,
  [{ basis_cents: null, basis_source: 'none', expected_cash_cents: null }],
  'ambiguous float/movement event timestamp fails closed',
);
assert.equal(
  sql(
    `select coalesce((select basis_cents::text from private.cash_session_basis_legacy(${q(tiedFixture.id)}::uuid,${q(tiedLaterSession)}::uuid)),'NULL')`,
  ),
  'NULL',
  'legacy helper also fails closed on event-time tie',
);

// An activated V2 shop with no opening cash basis creates a canonical cash
// count whose expected and variance values are both NULL.
const noBasisShopId = randomUUID();
const noBasisSessionId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: noBasisShopId, name: 'No-basis review fixture' }))
    .response.status,
  201,
);
for (const [member, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
])
  assert.equal(
    (
      await admin('/rest/v1/shop_memberships', 'POST', {
        shop_id: noBasisShopId,
        user_id: member.id,
        role,
      })
    ).response.status,
    201,
  );
await call(owner.token, 'open_shop_session', {
  p_session_id: noBasisSessionId,
  p_shop_id: noBasisShopId,
});
await call(owner.token, 'activate_shop_session', { p_session_id: noBasisSessionId });
const noBasisActivated = await admin('/rest/v1/rpc/activate_stock_count_regime', 'POST', {
  p_shop_id: noBasisShopId,
  p_activated_by: owner.id,
});
assert.equal(noBasisActivated.response.status, 200, JSON.stringify(noBasisActivated.body));
await call(worker.token, 'begin_shop_closing_v2', {
  p_session_id: noBasisSessionId,
  p_blind_contract: 3,
});
const noBasisPrerequisites = await call(owner.token, 'get_session_close_prerequisites', {
  p_shop_id: noBasisShopId,
  p_session_id: noBasisSessionId,
});
const independentClosingAttention = await call(owner.token, 'owner_attention_page', {
  p_shop_id: noBasisShopId,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(independentClosingAttention);
const independentClosingBlocker = independentClosingAttention.items.find(
  (item) => item.type === 'A3' && item.canonicalRef.id === noBasisSessionId,
);
assert.ok(independentClosingBlocker, 'independent closing prerequisite remains its own parent');
assert.deepEqual(
  independentClosingBlocker.childReasons.map((reason) => reason.reasonCode).sort(),
  noBasisPrerequisites.missingItems,
);
const noBasisDeviceId = randomUUID();
await call(worker.token, 'register_device_actor', {
  p_shop_id: noBasisShopId,
  p_device_id: noBasisDeviceId,
});
const noBasisContext = await call(worker.token, 'get_cash_count_context', {
  p_shop_id: noBasisShopId,
  p_session_id: noBasisSessionId,
});
const noBasisCountId = randomUUID();
const noBasisOperationId = randomUUID();
const noBasisCountEnvelope = {
  envelopeVersion: 1,
  operationId: noBasisOperationId,
  operationType: 'cash.count',
  payloadVersion: 2,
  shopId: noBasisShopId,
  actorId: worker.id,
  deviceId: noBasisDeviceId,
  localSequence: 1,
  shopSessionId: noBasisSessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    countId: noBasisCountId,
    countedCents: '1000',
    blindContext: noBasisContext,
    localPhysicalOperationAttestation: {
      queued: 0,
      leased: 0,
      awaitingDependencies: 0,
      needsAttention: 0,
      rejected: 0,
      localRecovery: 0,
    },
  },
};
const noBasisCountResult = await call(worker.token, 'cash_count', {
  p_envelope: noBasisCountEnvelope,
});
assert.equal(noBasisCountResult.code, 'cash_counted');
assert.deepEqual(
  JSON.parse(
    sql(
      `select jsonb_build_object('expected',expected_cents,'variance',variance_cents)::text from public.cash_counts where shop_id=${q(noBasisShopId)} and id=${q(noBasisCountId)}`,
    ),
  ),
  { expected: null, variance: null },
  'canonical API count stores NULL expected cash and NULL variance',
);
const noBasisOwnerCash = await call(owner.token, 'owner_cash_summary_v2', {
  p_shop_id: noBasisShopId,
});
ownerCashSummaryV2Schema.parse(noBasisOwnerCash);
assert.equal(noBasisOwnerCash.expectedCents, null);
assert.equal(noBasisOwnerCash.basisState, 'EXPECTED_UNKNOWN');
assert.equal(noBasisOwnerCash.latestCount.countedCents, '1000');
assert.equal(noBasisOwnerCash.latestCount.expectedCents, null);
assert.equal(noBasisOwnerCash.latestCount.varianceCents, null);
const noBasisEvidence = await call(owner.token, 'owner_cash_variance_subject', {
  p_shop_id: noBasisShopId,
  p_cash_count_id: noBasisCountId,
});
assert.deepEqual(
  [
    noBasisEvidence.expectedCents,
    noBasisEvidence.varianceCents,
    noBasisEvidence.reviewable,
    noBasisEvidence.ineligibleReason,
  ],
  [null, null, false, 'NO_EXPECTED_BASIS'],
);
const noBasisAttempt = Number(
  sql(
    `select closing_attempt_seq from public.cash_counts where shop_id=${q(noBasisShopId)} and id=${q(noBasisCountId)}`,
  ),
);
const noBasisCommandId = randomUUID();
const noBasisAccountingBefore = sql(`select jsonb_build_object(
  'count',(select to_jsonb(c) from public.cash_counts c where c.shop_id=${q(noBasisShopId)} and c.id=${q(noBasisCountId)}),
  'movements',(select count(*) from public.cash_movements where shop_id=${q(noBasisShopId)}),
  'deposits',(select count(*) from public.bank_deposits where shop_id=${q(noBasisShopId)}),
  'closes',(select count(*) from public.shop_session_closes where shop_id=${q(noBasisShopId)})
)::text`);
const noBasisReviewArgs = {
  p_shop_id: noBasisShopId,
  p_session_id: noBasisSessionId,
  p_closing_attempt_seq: noBasisAttempt,
  p_cash_count_id: noBasisCountId,
  p_disposition: 'REVIEWED',
  p_note: null,
  p_expected_revision: 0,
  p_review_command_id: noBasisCommandId,
};
const noBasisReview = await rpc(owner.token, 'review_cash_variance', noBasisReviewArgs);
assert.equal(noBasisReview.response.status, 200, noBasisReview.raw);
assert.deepEqual(noBasisReview.body, {
  outcome: 'REJECTED',
  code: 'no_expected_basis',
  revision: null,
  current: { revision: 0, disposition: null, status: 'OPEN' },
});
const noBasisCommand = sql(`select jsonb_build_object(
  'outcome',outcome,'code',code,'resulting_revision',resulting_revision,'current_state',current_state
)::text from public.owner_cash_variance_review_commands where shop_id=${q(noBasisShopId)} and review_command_id=${q(noBasisCommandId)}`);
assert.deepEqual(JSON.parse(noBasisCommand), {
  outcome: 'REJECTED',
  code: 'no_expected_basis',
  resulting_revision: null,
  current_state: { revision: 0, disposition: null, status: 'OPEN' },
});
const noBasisReplay = await rpc(owner.token, 'review_cash_variance', noBasisReviewArgs);
assert.equal(noBasisReplay.response.status, 200, noBasisReplay.raw);
assert.deepEqual(
  noBasisReplay.body,
  noBasisReview.body,
  'same rejected command replay returns exact stored result',
);
const noBasisChangedRequest = await rpc(owner.token, 'review_cash_variance', {
  ...noBasisReviewArgs,
  p_note: 'changed request',
});
assert.equal(noBasisChangedRequest.response.status, 200, noBasisChangedRequest.raw);
assert.deepEqual(noBasisChangedRequest.body, {
  outcome: 'CONFLICT',
  code: 'review_command_conflict',
});
assert.equal(
  sql(
    `select count(*) from public.owner_cash_variance_reviews where shop_id=${q(noBasisShopId)} and cash_count_id=${q(noBasisCountId)}`,
  ),
  '0',
  'NULL-variance review creates no review row',
);
assert.equal(
  sql(
    `select count(*) from public.owner_cash_variance_review_commands where shop_id=${q(noBasisShopId)} and review_command_id=${q(noBasisCommandId)}`,
  ),
  '1',
  'NULL-variance review stores one terminal command result',
);
assert.equal(
  sql(`select jsonb_build_object(
    'count',(select to_jsonb(c) from public.cash_counts c where c.shop_id=${q(noBasisShopId)} and c.id=${q(noBasisCountId)}),
    'movements',(select count(*) from public.cash_movements where shop_id=${q(noBasisShopId)}),
    'deposits',(select count(*) from public.bank_deposits where shop_id=${q(noBasisShopId)}),
    'closes',(select count(*) from public.shop_session_closes where shop_id=${q(noBasisShopId)})
  )::text`),
  noBasisAccountingBefore,
  'NULL-variance denial leaves canonical accounting unchanged',
);
const activeCash = await rows(
  worker.token,
  'cash_position_view',
  `shop_id=eq.${privacyShopId}&shop_session_id=eq.${privacySessionId}&select=basis_cents,expected_cash_cents`,
);
const cashMovementFacts = await serviceRows(
  'cash_movements',
  `shop_id=eq.${privacyShopId}&shop_session_id=eq.${privacySessionId}&select=movement_type,signed_delta_cents`,
);
const independentlyDerivedCash = (
  73129n +
  cashMovementFacts.reduce((total, movement) => total + BigInt(movement.signed_delta_cents), 0n)
).toString();
assert.equal(
  independentlyDerivedCash,
  '73209',
  '73129 opening float plus canonical cash movement facts independently derives 73209',
);
assert.deepEqual(
  activeCash,
  [{ basis_cents: '73129', expected_cash_cents: '73209' }],
  'ACTIVE Worker position includes real post-float sale and expense once',
);
await call(worker.token, 'begin_shop_closing_v2', {
  p_session_id: privacySessionId,
  p_blind_contract: 3,
});
for (const [view, query] of [
  ['cash_position_view', `shop_id=eq.${privacyShopId}&select=*`],
  ['cash_session_reconciliation_view', `shop_id=eq.${privacyShopId}&select=*`],
  ['cash_movement_view', `shop_id=eq.${privacyShopId}&select=*`],
  ['cash_count_view', `shop_id=eq.${privacyShopId}&select=*`],
  ['expense_view', `shop_id=eq.${privacyShopId}&select=*`],
  ['sale_tender_view', `shop_id=eq.${privacyShopId}&select=*`],
  ['sale_payment_view', `shop_id=eq.${privacyShopId}&select=*`],
  ['bank_deposit_view', `shop_id=eq.${privacyShopId}&select=*`],
  ['cash_opening_float_view', `shop_id=eq.${privacyShopId}&select=*`],
]) {
  const hidden = await rows(worker.token, view, query);
  assert.deepEqual(hidden, [], `Worker CLOSING pre-count returns no rows from ${view}`);
}
const workerCashPolicy = await rows(
  worker.token,
  'cash_policy_view',
  `shop_id=eq.${privacyShopId}&select=petty_cash_target_cents`,
);
assert.deepEqual(workerCashPolicy, [{ petty_cash_target_cents: '10000' }]);
assert.ok(
  !JSON.stringify(workerCashPolicy).includes('73129'),
  'allowed cash policy target does not reveal Expected',
);
const blindCountResult = await call(worker.token, 'get_cash_count_result', {
  p_shop_id: privacyShopId,
  p_session_id: privacySessionId,
});
assert.deepEqual(
  blindCountResult,
  { visibility: 'blind' },
  'Worker cash count result is blind before count',
);
const preCountCloseResult = await call(worker.token, 'get_session_close_result', {
  p_shop_id: privacyShopId,
  p_session_id: privacySessionId,
});
assert.equal(
  preCountCloseResult.state,
  'closing',
  'Worker receives current CLOSING state without financial result',
);
assert.equal(
  preCountCloseResult.closeResult,
  null,
  'Worker close result omits financial values before cash count',
);
const workerSnapshots = [];
for (const rpcName of [
  'worker_sync_snapshot',
  'worker_sync_snapshot_v2',
  'worker_sync_snapshot_v3',
]) {
  const snapshot = await rpc(worker.token, rpcName, {
    p_shop_id: privacyShopId,
    p_relevant_session_ids: [privacySessionId],
    p_relevant_operation_ids: [],
    p_relevant_product_ids: [],
  });
  if (snapshot.response.status === 200) workerSnapshots.push([rpcName, snapshot.body]);
  else assert.match(String(snapshot.body.message), /stock_hidden_during_count/);
}
const sensitiveCashKey =
  /(?:expected|basis|variance|available|bankable|movement[_-]?net|counted|deposit[_-]?derived)/i;
function collectCashFields(value, path = '$', found = []) {
  if (Array.isArray(value))
    value.forEach((item, index) => collectCashFields(item, `${path}[${index}]`, found));
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (sensitiveCashKey.test(key)) found.push(`${path}.${key}`);
      collectCashFields(child, `${path}.${key}`, found);
    }
  }
  return found;
}
for (const [rpcName, snapshot] of workerSnapshots) {
  assert.deepEqual(
    collectCashFields(snapshot),
    [],
    `${rpcName} contains no Expected-derived fields during CLOSING pre-count`,
  );
  assert.ok(
    !JSON.stringify(snapshot).includes('73129'),
    `${rpcName} does not reveal the distinctive 73129-cent cash basis`,
  );
}
const blindContext = await call(worker.token, 'get_cash_count_context', {
  p_shop_id: privacyShopId,
  p_session_id: privacySessionId,
});
const privacyCountId = randomUUID();
const privacyCountEnvelope = {
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType: 'cash.count',
  payloadVersion: 2,
  shopId: privacyShopId,
  actorId: worker.id,
  deviceId: privacyDeviceId,
  localSequence: 2,
  shopSessionId: privacySessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    countId: privacyCountId,
    countedCents: '70000',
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
};
const privacyCount = await call(worker.token, 'cash_count', { p_envelope: privacyCountEnvelope });
assert.equal(privacyCount.code, 'cash_counted');
const revealedCount = await call(worker.token, 'get_cash_count_result', {
  p_shop_id: privacyShopId,
  p_session_id: privacySessionId,
});
assert.equal(
  revealedCount.expectedCents,
  '73209',
  'pre-count sale and expense are each reflected in server-derived Expected',
);
assert.equal(
  revealedCount.countedCents,
  '70000',
  'post-count Worker reveal returns the submitted physical actual',
);
assert.equal(
  revealedCount.varianceCents,
  '-3209',
  'post-count Worker variance equals actual minus Expected including both movements',
);
const revealedCashPosition = await rows(
  worker.token,
  'cash_position_view',
  `shop_id=eq.${privacyShopId}&shop_session_id=eq.${privacySessionId}&select=basis_cents,expected_cash_cents`,
);
assert.deepEqual(revealedCashPosition, [{ basis_cents: '73129', expected_cash_cents: '73209' }]);
const immutableCountSnapshot = sql(`select jsonb_build_object(
  'basis',basis_cents,'basis_source',basis_source,'movement_watermark',movement_watermark,
  'movement_net',movement_net_cents,'expected',expected_cents,'counted',counted_cents,'variance',variance_cents
)::text from public.cash_counts where shop_id=${q(privacyShopId)} and id=${q(privacyCountId)}`);
assert.deepEqual(JSON.parse(immutableCountSnapshot), {
  basis: 73129,
  basis_source: 'opening_float',
  movement_watermark: Number(JSON.parse(immutableCountSnapshot).movement_watermark),
  movement_net: 80,
  expected: 73209,
  counted: 70000,
  variance: -3209,
});
const ownerException = await call(owner.token, 'close_shop_session_with_exception', {
  p_session_id: privacySessionId,
  p_closing_attempt_seq: 3,
  p_close_id: randomUUID(),
  p_reason_code: 'worker_unavailable',
  p_note: null,
  p_acknowledged_items: ['stock_count_missing'],
});
assert.equal(ownerException.state, 'closed');
const latestWorkerClose = await call(worker.token, 'get_session_close_result', {
  p_shop_id: privacyShopId,
  p_session_id: privacySessionId,
});
assert.equal(
  latestWorkerClose.countedCents,
  '70000',
  'Worker can recover only the latest exact close result',
);
const ownerHistoricalClose = await call(owner.token, 'get_session_close_result', {
  p_shop_id: privacyShopId,
  p_session_id: privacySessionId,
});
assert.equal(
  ownerHistoricalClose.countedCents,
  '70000',
  'Owner can read authorized historical close detail',
);
const nextPrivacySession = randomUUID();
await call(owner.token, 'open_shop_session', {
  p_session_id: nextPrivacySession,
  p_shop_id: privacyShopId,
});
await call(owner.token, 'activate_shop_session', { p_session_id: nextPrivacySession });
await call(worker.token, 'begin_shop_closing_v2', {
  p_session_id: nextPrivacySession,
  p_blind_contract: 3,
});
const historicalWorkerResult = await rpc(worker.token, 'get_session_close_result', {
  p_shop_id: privacyShopId,
  p_session_id: privacySessionId,
});
assert.equal(historicalWorkerResult.response.status, 403);
assert.equal(historicalWorkerResult.body.message, 'not_authorized');
const historicalWorkerCount = await call(worker.token, 'get_cash_count_result', {
  p_shop_id: privacyShopId,
  p_session_id: privacySessionId,
});
assert.deepEqual(
  historicalWorkerCount,
  { visibility: 'blind' },
  'Worker historical count result is redacted after a newer session exists',
);
await call(owner.token, 'resume_shop_trading', { p_session_id: nextPrivacySession });
const resumedWorkerCash = await rows(
  worker.token,
  'cash_position_view',
  `shop_id=eq.${privacyShopId}&shop_session_id=eq.${nextPrivacySession}&select=basis_cents,expected_cash_cents`,
);
assert.deepEqual(
  resumedWorkerCash,
  [{ basis_cents: '70000', expected_cash_cents: '70000' }],
  'future basis derives from prior Actual, not prior Expected',
);
assert.equal(
  sql(
    `select basis_cents::text from private.cash_session_basis_legacy(${q(privacyShopId)}::uuid,${q(nextPrivacySession)}::uuid)`,
  ),
  '70000',
  'legacy helper also resets to actual cash count without re-adding absorbed movements',
);
const carriedExpense = await call(worker.token, 'expense_record', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'expense.record',
    payloadVersion: 2,
    shopId: privacyShopId,
    actorId: worker.id,
    deviceId: privacyDeviceId,
    localSequence: 3,
    shopSessionId: nextPrivacySession,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    actorMembershipId: privacyWorkerMembership,
    payload: {
      expenseId: randomUUID(),
      categoryCode: 'supplies',
      description: 'Supplies',
      amountCents: '129',
      paymentSource: 'till_cash',
    },
  },
});
assert.equal(carriedExpense.code, 'expense_recorded');
const afterCountExpense = await rows(
  owner.token,
  'cash_position_view',
  `shop_id=eq.${privacyShopId}&shop_session_id=eq.${nextPrivacySession}&select=expected_cash_cents`,
);
assert.deepEqual(
  afterCountExpense,
  [{ expected_cash_cents: '69871' }],
  'post-count expense is subtracted exactly once from Actual 70000',
);
const carriedDeposit = await call(worker.token, 'bank_deposit_record', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'bank_deposit.record',
    payloadVersion: 1,
    shopId: privacyShopId,
    actorId: worker.id,
    deviceId: privacyDeviceId,
    localSequence: 4,
    shopSessionId: nextPrivacySession,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    actorMembershipId: privacyWorkerMembership,
    payload: {
      depositId: randomUUID(),
      amountCents: '500',
      bankedOn: '2026-10-14',
    },
  },
});
assert.equal(carriedDeposit.code, 'cash_handed_over');
const afterCountDeposit = await rows(
  owner.token,
  'cash_position_view',
  `shop_id=eq.${privacyShopId}&shop_session_id=eq.${nextPrivacySession}&select=basis_cents,expected_cash_cents`,
);
assert.deepEqual(
  afterCountDeposit,
  [{ basis_cents: '70000', expected_cash_cents: '69371' }],
  'deposit removes custody once after the post-count expense',
);
assert.equal(
  sql(`select jsonb_build_object(
  'basis',basis_cents,'basis_source',basis_source,'movement_watermark',movement_watermark,
  'movement_net',movement_net_cents,'expected',expected_cents,'counted',counted_cents,'variance',variance_cents
)::text from public.cash_counts where shop_id=${q(privacyShopId)} and id=${q(privacyCountId)}`),
  immutableCountSnapshot,
  'later expense and deposit leave historical count values and watermark immutable',
);
await call(worker.token, 'begin_shop_closing_v2', {
  p_session_id: nextPrivacySession,
  p_blind_contract: 3,
});
const staleAttemptCount = await call(worker.token, 'get_cash_count_result', {
  p_shop_id: privacyShopId,
  p_session_id: nextPrivacySession,
});
assert.deepEqual(staleAttemptCount, { visibility: 'blind' });
const sessionBException = await call(owner.token, 'close_shop_session_with_exception', {
  p_session_id: nextPrivacySession,
  p_closing_attempt_seq: 5,
  p_close_id: randomUUID(),
  p_reason_code: 'physical_count_unavailable',
  p_note: null,
  p_acknowledged_items: ['cash_count_missing', 'stock_count_missing'],
});
assert.equal(sessionBException.state, 'closed');
const sessionC = randomUUID();
await call(owner.token, 'open_shop_session', { p_session_id: sessionC, p_shop_id: privacyShopId });
await call(owner.token, 'activate_shop_session', { p_session_id: sessionC });
const carriedBasis = await rows(
  worker.token,
  'cash_position_view',
  `shop_id=eq.${privacyShopId}&shop_session_id=eq.${sessionC}&select=basis_cents,basis_source,expected_cash_cents`,
);
assert.deepEqual(
  carriedBasis,
  [{ basis_cents: '69371', basis_source: 'carried_uncounted', expected_cash_cents: '69371' }],
  'exception-closed session carries prior Actual plus all intervening canonical movements',
);
assertBehavioralMutation(
  privacyShopId,
  sessionC,
  'M3 re-add pre-count movements',
  'ms.session_ordinal>anchor_session.session_ordinal',
  'ms.session_ordinal>=anchor_session.session_ordinal',
  69451,
);
await call(worker.token, 'begin_shop_closing_v2', { p_session_id: sessionC, p_blind_contract: 3 });
for (const view of [
  'cash_position_view',
  'cash_session_reconciliation_view',
  'cash_movement_view',
  'cash_count_view',
  'expense_view',
  'sale_tender_view',
  'sale_payment_view',
  'bank_deposit_view',
  'cash_opening_float_view',
]) {
  const hidden = await rows(worker.token, view, `shop_id=eq.${privacyShopId}&select=*`);
  assert.deepEqual(
    hidden,
    [],
    `Worker cannot reconstruct prior count plus expense/deposit through ${view}`,
  );
}
const priorCloseDuringCurrentBlind = await rpc(worker.token, 'get_session_close_result', {
  p_shop_id: privacyShopId,
  p_session_id: nextPrivacySession,
});
assert.equal(
  priorCloseDuringCurrentBlind.response.status,
  403,
  'Worker cannot read prior close while current attempt is blind',
);
const sessionCSnapshots = [];
for (const rpcName of [
  'worker_sync_snapshot',
  'worker_sync_snapshot_v2',
  'worker_sync_snapshot_v3',
]) {
  const snapshot = await rpc(worker.token, rpcName, {
    p_shop_id: privacyShopId,
    p_relevant_session_ids: [nextPrivacySession, sessionC],
    p_relevant_operation_ids: [],
    p_relevant_product_ids: [],
  });
  if (snapshot.response.status === 200) sessionCSnapshots.push([rpcName, snapshot.body]);
  else assert.match(String(snapshot.body.message), /stock_hidden_during_count/);
}
for (const [rpcName, snapshot] of sessionCSnapshots) {
  assert.deepEqual(
    collectCashFields(snapshot),
    [],
    `${rpcName} cannot reconstruct basis or movement net`,
  );
  assert.ok(
    !JSON.stringify(snapshot).includes('69371'),
    `${rpcName} hides distinctive 69371-cent carried Expected`,
  );
}
const sessionCContext = await call(worker.token, 'get_cash_count_context', {
  p_shop_id: privacyShopId,
  p_session_id: sessionC,
});
const sessionCCount = await call(worker.token, 'cash_count', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'cash.count',
    payloadVersion: 2,
    shopId: privacyShopId,
    actorId: worker.id,
    deviceId: privacyDeviceId,
    localSequence: 5,
    shopSessionId: sessionC,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    actorMembershipId: privacyWorkerMembership,
    payload: {
      countId: randomUUID(),
      countedCents: '70000',
      blindContext: sessionCContext,
      localPhysicalOperationAttestation: {
        queued: 0,
        leased: 0,
        awaitingDependencies: 0,
        needsAttention: 0,
        rejected: 0,
        localRecovery: 0,
      },
    },
  },
});
assert.equal(sessionCCount.code, 'cash_counted');
const sessionCResult = await call(worker.token, 'get_cash_count_result', {
  p_shop_id: privacyShopId,
  p_session_id: sessionC,
});
assert.equal(
  sessionCResult.expectedCents,
  '69371',
  'next session Expected uses carried Actual plus movement net',
);
assert.equal(
  sessionCResult.countedCents,
  '70000',
  'next session preserves the newly submitted Actual',
);
assert.equal(
  sessionCResult.varianceCents,
  '629',
  'next session variance uses corrected carried Expected',
);
const ownerCash = await rows(
  owner.token,
  'cash_position_view',
  `shop_id=eq.${privacyShopId}&shop_session_id=eq.${sessionC}&select=basis_cents,expected_cash_cents`,
);
assert.deepEqual(ownerCash, [{ basis_cents: '69371', expected_cash_cents: '69371' }]);
console.log(
  `Cash API passed: anti-oracles, activated Worker pre-count reader privacy, config unique propagation and ${denied.length} direct-write probes (all mutations absent).`,
);
console.log(directResults.join('\n'));
