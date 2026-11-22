import assertModule from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

let assertionCount = 0;
const assert = new Proxy(assertModule, {
  get(target, property) {
    const member = Reflect.get(target, property, target);
    if (typeof member !== 'function') return member;
    return (...args) => {
      assertionCount += 1;
      return Reflect.apply(member, target, args);
    };
  },
});

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
const { ANON_KEY: anonKey, SERVICE_ROLE_KEY: serviceKey } = env;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');

async function request(path, { token = anonKey, key = anonKey, method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(method !== 'GET' ? { Prefer: 'return=representation' } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    throw new Error(`Refund lifecycle API request failed for ${method} ${path}`, { cause: error });
  }
  return { response, body: await response.json().catch(() => null) };
}
const admin = (path, method, body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
const sql = (statement) =>
  execFileSync(
    'psql',
    [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    {
      encoding: 'utf8',
    },
  ).trim();
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const securityMatrixResults = [];
const immutabilityMatrixResults = [];
const uuid = () => randomUUID();
function refundFactSnapshot(shop) {
  return sql(`select jsonb_build_object(
    'authorizations',(select count(*) from private.sale_refund_authorizations where shop_id=${q(shop)}::uuid),
    'lines',(select count(*) from private.sale_refund_authorization_lines where shop_id=${q(shop)}::uuid),
    'legs',(select count(*) from private.sale_refund_authorization_legs where shop_id=${q(shop)}::uuid),
    'creditBindings',(select count(*) from private.sale_refund_authorization_credit where shop_id=${q(shop)}::uuid),
    'transitions',(select count(*) from private.sale_refund_authorization_transitions where shop_id=${q(shop)}::uuid),
    'attempts',(select count(*) from private.sale_refund_attempts where shop_id=${q(shop)}::uuid),
    'reports',(select count(*) from private.sale_refund_attempt_reports where shop_id=${q(shop)}::uuid),
    'phases',(select count(*) from private.sale_refund_finalization_phases where shop_id=${q(shop)}::uuid),
    'completions',(select count(*) from private.sale_refund_completions where shop_id=${q(shop)}::uuid),
    'payouts',(select count(*) from private.sale_refund_payouts where shop_id=${q(shop)}::uuid),
    'reimbursements',(select count(*) from private.sale_refund_payout_reimbursements where shop_id=${q(shop)}::uuid),
    'amendments',(select count(*) from public.sale_amendments where shop_id=${q(shop)}::uuid and amendment_kind='refund'),
    'reductions',(select count(*) from private.credit_obligation_reductions where shop_id=${q(shop)}::uuid),
    'cashRefunds',(select count(*) from public.cash_movements where shop_id=${q(shop)}::uuid and movement_type='cash_refund'),
    'restores',(select count(*) from public.inventory_movements where shop_id=${q(shop)}::uuid and movement_type='refund_restore')
  )::text`);
}
function refundAuthorizationFactSnapshot(shop, authorization) {
  return sql(`select jsonb_build_object(
    'authorization',(select count(*) from private.sale_refund_authorizations where shop_id=${q(shop)}::uuid and id=${q(authorization)}::uuid),
    'lines',(select count(*) from private.sale_refund_authorization_lines where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid),
    'legs',(select count(*) from private.sale_refund_authorization_legs where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid),
    'creditBindings',(select count(*) from private.sale_refund_authorization_credit where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid),
    'transitions',(select count(*) from private.sale_refund_authorization_transitions where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid),
    'attempts',(select count(*) from private.sale_refund_attempts where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid),
    'reports',(select count(*) from private.sale_refund_attempt_reports where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid),
    'phases',(select count(*) from private.sale_refund_finalization_phases where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid),
    'completions',(select count(*) from private.sale_refund_completions where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid),
    'payouts',(select count(*) from private.sale_refund_payouts where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid),
    'reimbursements',(select count(*) from private.sale_refund_payout_reimbursements where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid),
    'amendments',(select count(*) from public.sale_amendments where shop_id=${q(shop)}::uuid and id in
      (select amendment_id from private.sale_refund_completions where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid)),
    'reductions',(select count(*) from private.credit_obligation_reductions where shop_id=${q(shop)}::uuid and sale_amendment_id in
      (select amendment_id from private.sale_refund_completions where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid)),
    'cashRefunds',(select count(*) from public.cash_movements where shop_id=${q(shop)}::uuid and movement_type='cash_refund'
      and sale_refund_payout_id in (select id from private.sale_refund_payouts where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid)),
    'restores',(select count(*) from public.inventory_movements where shop_id=${q(shop)}::uuid and movement_type='refund_restore'
      and operation_id in (select completion_operation_id from private.sale_refund_completions where shop_id=${q(shop)}::uuid and authorization_id=${q(authorization)}::uuid))
  )::text`);
}
function rejectRefundMutation(
  caseId,
  shop,
  statement,
  expectedState,
  expectedMessage,
  matrix = securityMatrixResults,
) {
  const before = refundFactSnapshot(shop);
  const tag = `matrix_${caseId.replaceAll('-', '_')}`;
  sql(`do $${tag}$
declare failure_state text; failure_message text;
begin
  begin
    ${statement}
    raise exception 'MATRIX_MUTATION_ACCEPTED' using errcode='P0001';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>'${expectedState}' or position(${q(expectedMessage)} in failure_message)=0 then
      raise exception '${caseId}_WRONG_REJECTION:%:%',failure_state,failure_message using errcode='P0001';
    end if;
  end;
end
$${tag}$;`);
  assert.equal(
    refundFactSnapshot(shop),
    before,
    `${caseId} rejected write leaves canonical refund and financial facts unchanged`,
  );
  matrix.push(`${caseId}:PASS`);
}
let sequence = 0;
async function waitFor(predicate, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${label}`);
}
function refundSessionGate(shop, session) {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    errors += chunk;
  });
  child.stdin.write(
    `begin; select 1 from public.shop_sessions where shop_id=${q(shop)}::uuid and id=${q(session)}::uuid for update; select 'REFUND_GATE:'||pg_backend_pid();\n`,
  );
  return {
    async ready() {
      await waitFor(
        () => output.includes('REFUND_GATE:') || errors.length > 0,
        'refund authorization lock gate',
      );
      assert.equal(errors, '', errors);
      return Number(output.match(/REFUND_GATE:(\d+)/)?.[1]);
    },
    async release() {
      child.stdin.write("commit; select 'REFUND_GATE_RELEASED';\n");
      await waitFor(
        () => output.includes('REFUND_GATE_RELEASED') || errors.length > 0,
        'refund lock gate release',
      );
      assert.equal(errors, '', errors);
      child.stdin.end();
    },
    close() {
      if (child.exitCode === null) child.kill('SIGTERM');
    },
  };
}
function refundMembershipRevocationGate(membershipId) {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    errors += chunk;
  });
  child.stdin.write(
    `begin; select 1 from public.shop_memberships where id=${q(membershipId)}::uuid for update; update public.shop_memberships set revoked_at=clock_timestamp() where id=${q(membershipId)}::uuid; select 'REFUND_REVOKE_GATE:'||pg_backend_pid();\n`,
  );
  return {
    async ready() {
      await waitFor(
        () => output.includes('REFUND_REVOKE_GATE:') || errors.length > 0,
        'membership revocation row gate',
      );
      assert.equal(errors, '', errors);
      return Number(output.match(/REFUND_REVOKE_GATE:(\d+)/)?.[1]);
    },
    async release() {
      child.stdin.write("commit; select 'REFUND_REVOKE_RELEASED';\n");
      await waitFor(
        () => output.includes('REFUND_REVOKE_RELEASED') || errors.length > 0,
        'membership revocation gate release',
      );
      assert.equal(errors, '', errors);
      child.stdin.end();
    },
    close() {
      if (child.exitCode === null) child.kill('SIGTERM');
    },
  };
}
function authenticatedRefundAttemptGate(actorId, operationEnvelope) {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    errors += chunk;
  });
  child.stdin.write(
    `begin; set local role authenticated; select set_config('request.jwt.claim.sub',${q(actorId)},true); select public.sale_refund_attempt_start(${q(JSON.stringify(operationEnvelope))}::jsonb); select 'REFUND_OPERATION_HELD:'||pg_backend_pid();\n`,
  );
  return {
    async ready() {
      await waitFor(
        () => output.includes('REFUND_OPERATION_HELD:') || errors.length > 0,
        'authenticated attempt-start transaction to remain open after acceptance',
      );
      assert.equal(errors, '', errors);
      assert.match(output, /refund_attempt_started/);
      return Number(output.match(/REFUND_OPERATION_HELD:(\d+)/)?.[1]);
    },
    async release() {
      child.stdin.write("commit; select 'REFUND_OPERATION_RELEASED';\n");
      await waitFor(
        () => output.includes('REFUND_OPERATION_RELEASED') || errors.length > 0,
        'authenticated attempt-start transaction commit',
      );
      assert.equal(errors, '', errors);
      child.stdin.end();
    },
    close() {
      if (child.exitCode === null) child.kill('SIGTERM');
    },
  };
}
function refundWaiterSnapshot(rpcName) {
  return JSON.parse(
    sql(`select coalesce(json_agg(json_build_object('pid',a.pid,'blockers',pg_blocking_pids(a.pid))
    order by a.pid),'[]'::json)::text from pg_stat_activity a where a.wait_event_type='Lock'
      and a.query ilike ${q(`%${rpcName}%`)}`),
  );
}
function syntheticSaId() {
  const prefix = `800101${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}0${Math.floor(Math.random() * 10)}`;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    let digit = Number(prefix[i]);
    if ((i + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${prefix}${(10 - (sum % 10)) % 10}`;
}

async function login(email, password) {
  const result = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body.access_token;
}

async function newUser(prefix) {
  const email = `${prefix}-${uuid()}@example.test`;
  const password = `Refund-${uuid()}-Aa9!`;
  const result = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return { id: result.body.id, token: await login(email, password) };
}

async function mustRpc(token, name, args) {
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 200, JSON.stringify({ name, body: result.body }));
  return Array.isArray(result.body) ? result.body[0] : result.body;
}

const owner = await newUser('refund-owner');
const worker = await newUser('refund-worker');
const shopId = uuid();
const sessionId = uuid();
const ownerDevice = uuid();
const workerDevice = uuid();
const nonce = uuid();
const createdShop = await admin('/rest/v1/shops', 'POST', {
  id: shopId,
  name: `Refund API ${nonce}`,
});
assert.equal(createdShop.response.status, 201, JSON.stringify(createdShop.body));
for (const [user, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
]) {
  const result = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: user.id,
    role,
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
}
await mustRpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await mustRpc(owner.token, 'record_opening_cash_float', {
  p_shop_id: shopId,
  p_float_id: uuid(),
  p_amount_cents: '1000000',
  p_shop_session_id: sessionId,
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
// This legacy lifecycle suite exercises older refund integrity probes, so its
// explicit fixture policy admits those test reason codes. Dedicated policy
// behavior is covered by rollback-only test 494 and the live Worker flows.
const lifecycleTestReasons = [
  'customer_return',
  'partial_return',
  'remaining_return',
  'imm1_mixed_same_transaction_savepoint',
  'imm1_mixed_full_rollback_variant',
  'foreign_tenant_probe',
  'correction_race',
  'correction_lost_race',
  'imm8_reimbursement_mutation',
  'unpaid_credit_zero_leg',
  'changed_zero_leg',
  'same_transaction_immutable_plan',
  'imm10_mutation',
  'foreign_attempt_provenance',
  'same_transaction_finalization_immutability',
  'imm6_unique_mutation',
  'imm7_unique_mutation',
  'uncertain_cash_test',
  'changed_reason',
  'attempt_unresolved',
  'operator_cancelled',
  'cancelled_plan_immutability',
  'imm4_cancelled_attempt',
  'repayment_fifo_race',
  'finalize_repayment_race',
  'repaid_credit_return',
  'invalid_card_source',
  'card_reimbursement_one_cent_over_cap',
  'cash_repaid_credit_return',
  'm15_settlement_acceptance',
  'debt_first_check',
  'revoke_wins_race',
  'operation_wins_race',
  'revoked_before_start',
  'authoriser_revoked',
  'recover_after_start',
  'expiry_recovery',
  'expired_credit_reservation',
  'm2_distinct_obligation',
  'm2_distinct_obligation_control',
  'expired_replacement',
  'stock_ack_probe',
  'unknown_count_overlap',
  'closing_wins_race',
  's3a_unexpired_authorized',
  's3a_expired_authorized',
];
const configuredRefundPolicy = await mustRpc(owner.token, 'owner_set_refund_policy_v2', {
  p_shop_id: shopId,
  p_return_window_days: 10,
  p_worker_per_refund_cents: '10000',
  p_worker_daily_cents: '20000',
  p_shop_daily_cents: '1000000000',
  p_allowed_reasons: lifecycleTestReasons.slice(0, 32),
  p_allowed_conditions: [
    'returned_sellable',
    'returned_damaged',
    'returned_expired',
    'not_returned',
  ],
  p_require_return: false,
  p_allow_card_funded_cash: true,
  p_owner_approval_reasons: [...lifecycleTestReasons.slice(32), 'outside_policy'],
  p_blocked_reasons: ['fraud'],
  p_repeat_refund_threshold: 2,
  p_card_rules_confirmed: true,
});
assert.equal(configuredRefundPolicy.code, 'refund_policy_saved');
const configuredCreditPolicy = await mustRpc(owner.token, 'set_credit_policy', {
  p_shop_id: shopId,
  p_request_id: uuid(),
  p_default_limit_cents: '1000000',
});
assert.equal(configuredCreditPolicy.code, 'credit_policy_set');
for (const [user, device] of [
  [owner, ownerDevice],
  [worker, workerDevice],
]) {
  await mustRpc(user.token, 'register_device_actor', { p_shop_id: shopId, p_device_id: device });
  const membership = await request(
    `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${user.id}&select=id`,
    {
      token: user.token,
    },
  );
  assert.equal(membership.response.status, 200, JSON.stringify(membership.body));
  assert.equal(membership.body.length, 1);
  user.membershipId = membership.body[0].id;
}

function envelope(actor, device, operationType, payload, operationId = uuid(), payloadVersion = 1) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId,
    operationType,
    payloadVersion,
    shopId,
    actorId: actor.id,
    actorMembershipId: actor.membershipId,
    deviceId: device,
    localSequence: sequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}

const productId = uuid();
const priceId = uuid();
await mustRpc(owner.token, 'create_product', {
  p_product_id: productId,
  p_shop_id: shopId,
  p_name: `Refund product ${nonce}`,
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: priceId,
  p_price_cents: '1200',
});
const opened = await mustRpc(owner.token, 'inventory_opening_balance', {
  p_envelope: envelope(owner, ownerDevice, 'inventory.opening_balance', {
    openingId: uuid(),
    lines: [{ lineId: uuid(), productId, quantityThousandths: '5000000' }],
  }),
});
assert.equal(opened.code, 'opening_recorded', JSON.stringify(opened));

const saleId = uuid();
const saleLineId = uuid();
const sale = await mustRpc(owner.token, 'create_sale', {
  p_envelope: envelope(
    owner,
    ownerDevice,
    'sale.create',
    {
      saleId,
      payments: [
        { paymentId: uuid(), method: 'cash', amountCents: '700' },
        { paymentId: uuid(), method: 'card', amountCents: '500', terminalApproved: true },
      ],
      lines: [
        {
          lineId: saleLineId,
          productId,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId,
          expectedLineTotalCents: '1200',
        },
      ],
    },
    uuid(),
    2,
  ),
});
assert.equal(sale.code, 'sale_recorded', JSON.stringify(sale));

const authEnvelope = envelope(owner, ownerDevice, 'sale.refund.authorize', {
  saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'returned_sellable',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '700',
    cardReversalCents: '500',
    creditReversalCents: '0',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'defer_to_count',
  reasonCode: 'customer_return',
});
const competingAuthEnvelope = envelope(
  owner,
  ownerDevice,
  'sale.refund.authorize',
  authEnvelope.payload,
);
const authorizationGate = refundSessionGate(shopId, sessionId);
let authorizationResults;
try {
  const gatePid = await authorizationGate.ready();
  const firstAuthorization = mustRpc(owner.token, 'sale_refund_authorize', {
    p_envelope: authEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_authorize').length >= 1,
    'the first refund authorization to wait on the held active-session row',
  );
  const competingAuthorization = mustRpc(owner.token, 'sale_refund_authorize', {
    p_envelope: competingAuthEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_authorize').length >= 2,
    'both competing refund authorizations to wait within the session gate lock chain',
  );
  const authorizationWaiters = refundWaiterSnapshot('sale_refund_authorize');
  assert.equal(
    authorizationWaiters.length,
    2,
    'both same-sale authorizations are observed waiting on database locks',
  );
  assert.ok(
    authorizationWaiters.some((waiter) => waiter.blockers.includes(gatePid)),
    'pg_blocking_pids identifies the held session gate in the authorization wait chain',
  );
  await authorizationGate.release();
  authorizationResults = await Promise.all([firstAuthorization, competingAuthorization]);
} finally {
  authorizationGate.close();
}
const authorizationIndex = authorizationResults.findIndex(
  (result) => result.code === 'refund_authorized',
);
assert.notEqual(authorizationIndex, -1, JSON.stringify(authorizationResults));
assert.equal(
  authorizationResults.filter((result) => result.code === 'refund_authorized').length,
  1,
  'only one same-sale authorization wins the concurrent race',
);
assert.equal(
  authorizationResults.filter((result) => result.code === 'refund_authorization_open').length,
  1,
  'the losing authorization observes the sale-level exclusivity guard',
);
const authorization = authorizationResults[authorizationIndex];
const acceptedAuthorizationEnvelope = [authEnvelope, competingAuthEnvelope][authorizationIndex];
const authorizationId = authorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
assert.ok(authorizationId);
const foreignShopId = uuid();
const foreignSessionId = uuid();
const foreignDeviceId = uuid();
const foreignShopNonce = uuid();
assert.equal(
  (
    await admin('/rest/v1/shops', 'POST', {
      id: foreignShopId,
      name: `Refund foreign ${foreignShopNonce}`,
    })
  ).response.status,
  201,
);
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
await mustRpc(owner.token, 'open_shop_session', {
  p_session_id: foreignSessionId,
  p_shop_id: foreignShopId,
});
await mustRpc(owner.token, 'record_opening_cash_float', {
  p_shop_id: foreignShopId,
  p_float_id: uuid(),
  p_amount_cents: '10000',
  p_shop_session_id: foreignSessionId,
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: foreignSessionId });
await mustRpc(owner.token, 'register_device_actor', {
  p_shop_id: foreignShopId,
  p_device_id: foreignDeviceId,
});
const foreignMembership = await request(
  `/rest/v1/shop_memberships?shop_id=eq.${foreignShopId}&user_id=eq.${owner.id}&select=id`,
  {
    token: owner.token,
  },
);
assert.equal(foreignMembership.response.status, 200);
const foreignOwnerEnvelope = (operationType, payload) => ({
  envelopeVersion: 1,
  operationId: uuid(),
  operationType,
  payloadVersion: 1,
  shopId: foreignShopId,
  actorId: owner.id,
  actorMembershipId: foreignMembership.body[0].id,
  deviceId: foreignDeviceId,
  localSequence: sequence++,
  shopSessionId: foreignSessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload,
});
const foreignAttemptStart = await mustRpc(owner.token, 'sale_refund_attempt_start', {
  p_envelope: foreignOwnerEnvelope('sale.refund.attempt_start', {
    authorizationId,
    method: 'card',
    expectedAmountCents: '500',
  }),
});
assert.equal(
  foreignAttemptStart.code,
  'refund_authorization_not_found',
  'another shop cannot start an attempt on this authorization',
);
const foreignAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: foreignOwnerEnvelope('sale.refund.authorize', authEnvelope.payload),
});
assert.equal(
  foreignAuthorization.code,
  'sale_not_found',
  'another shop cannot authorize a sale from this shop',
);
const foreignCancel = await mustRpc(owner.token, 'sale_refund_cancel', {
  p_envelope: foreignOwnerEnvelope('sale.refund.cancel', {
    authorizationId,
    reasonCode: 'foreign_tenant_probe',
  }),
});
assert.equal(
  foreignCancel.code,
  'refund_authorization_not_found',
  'another shop cannot cancel this authorization',
);
const authorizationReplay = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: acceptedAuthorizationEnvelope,
});
assert.equal(
  authorizationReplay.replayed,
  true,
  'same-ID authorization replay returns the accepted plan',
);
assert.equal(
  sql(
    `select count(*) from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and sale_id=${q(saleId)}::uuid`,
  ),
  '1',
  'same-ID replay and the concurrent loser leave one authorization on the sale',
);
const ownerRefundTasks = await mustRpc(owner.token, 'refund_execution_tasks', {
  p_shop_id: shopId,
});
assert.equal(ownerRefundTasks.status, 'AVAILABLE');
assert.ok(
  ownerRefundTasks.tasks.some(
    (task) =>
      task.authorizationId === authorizationId && task.method === 'cash' && task.action === 'start',
  ),
);
assert.equal(
  ownerRefundTasks.tasks.some(
    (task) => task.authorizationId === authorizationId && task.method === 'card',
  ),
  false,
  'cash-only refund policy never creates a card payout task',
);
const workerRefundTasks = await mustRpc(worker.token, 'refund_execution_tasks', {
  p_shop_id: shopId,
});
assert.ok(
  workerRefundTasks.tasks.some(
    (task) =>
      task.authorizationId === authorizationId && task.method === 'cash' && task.action === 'start',
  ),
);

const deniedWorkerAuthorization = envelope(
  worker,
  workerDevice,
  'sale.refund.authorize',
  authEnvelope.payload,
);
assert.equal(
  (await mustRpc(worker.token, 'sale_refund_authorize', { p_envelope: deniedWorkerAuthorization }))
    .code,
  'refund_authorization_open',
  'the sale-level authorization guard prevents a second authorization before policy eligibility is considered',
);

assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_start', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
        authorizationId,
        method: 'card',
        expectedAmountCents: '1200',
      }),
    })
  ).code,
  'refund_leg_mismatch',
  'cash-only authorization rejects card payout attempts',
);
const cashStartEnvelope = envelope(worker, workerDevice, 'sale.refund.attempt_start', {
  authorizationId,
  method: 'cash',
  expectedAmountCents: '1200',
});
const competingCashStartEnvelope = envelope(worker, workerDevice, 'sale.refund.attempt_start', {
  authorizationId,
  method: 'cash',
  expectedAmountCents: '1200',
});
const attemptGate = refundSessionGate(shopId, sessionId);
let cashStartResults;
try {
  const gatePid = await attemptGate.ready();
  const firstStart = mustRpc(worker.token, 'sale_refund_attempt_start', {
    p_envelope: cashStartEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_attempt_start').length >= 1,
    'the first refund attempt start to wait on the held active-session row',
  );
  const competingStart = mustRpc(worker.token, 'sale_refund_attempt_start', {
    p_envelope: competingCashStartEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_attempt_start').length >= 2,
    'both competing refund attempt starts to wait within the session gate lock chain',
  );
  const attemptWaiters = refundWaiterSnapshot('sale_refund_attempt_start');
  assert.equal(
    attemptWaiters.length,
    2,
    'both concurrent attempt starts are observed waiting on database locks',
  );
  assert.ok(
    attemptWaiters.some((waiter) => waiter.blockers.includes(gatePid)),
    'pg_blocking_pids identifies the held session gate in the attempt-start wait chain',
  );
  await attemptGate.release();
  cashStartResults = await Promise.all([firstStart, competingStart]);
} finally {
  attemptGate.close();
}
const cashStart = cashStartResults.find((result) => result.code === 'refund_attempt_started');
const duplicateCashStart = cashStartResults.find(
  (result) => result.code === 'refund_attempt_active',
);
assert.ok(cashStart, JSON.stringify(cashStartResults));
assert.ok(duplicateCashStart, JSON.stringify(cashStartResults));
assert.equal(
  cashStartResults.filter((result) => result.code === 'refund_attempt_started').length,
  1,
  'only one of two lock-contending starts can create the live cash attempt',
);
assert.equal(
  cashStartResults.filter((result) => result.code === 'refund_attempt_active').length,
  1,
  'the losing concurrent start observes the durable live attempt',
);
const cashAttemptId = cashStart.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
const foreignRefundFactsBeforeReport = sql(`select concat_ws(':',
  (select count(*) from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and authorization_id=${q(authorizationId)}::uuid),
  (select count(*) from private.sale_refund_attempt_reports where shop_id=${q(shopId)}::uuid and authorization_id=${q(authorizationId)}::uuid))`);
const foreignAttemptReport = await mustRpc(owner.token, 'sale_refund_attempt_report', {
  p_envelope: foreignOwnerEnvelope('sale.refund.attempt_report', {
    attemptId: cashAttemptId,
    outcome: 'executed',
  }),
});
assert.equal(
  foreignAttemptReport.code,
  'refund_attempt_not_found',
  'another shop cannot report this shop’s attempt',
);
const foreignRefundFactsAfterReport = sql(`select concat_ws(':',
  (select count(*) from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and authorization_id=${q(authorizationId)}::uuid),
  (select count(*) from private.sale_refund_attempt_reports where shop_id=${q(shopId)}::uuid and authorization_id=${q(authorizationId)}::uuid))`);
assert.equal(
  foreignRefundFactsAfterReport,
  foreignRefundFactsBeforeReport,
  'cross-tenant attempt start/report denials leave lifecycle facts unchanged',
);
const openRefundAttention = await mustRpc(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
});
assert.ok(
  openRefundAttention.items.some(
    (item) =>
      item.attentionId === `refund:${authorizationId}` &&
      item.params.reasonCode === 'refund_attempt_unresolved',
  ),
  'attention reports an unresolved physical cash refund attempt',
);
const cashReportEnvelope = envelope(worker, workerDevice, 'sale.refund.attempt_report', {
  attemptId: cashAttemptId,
  outcome: 'executed',
});

const mismatchedCashReportEnvelope = envelope(worker, workerDevice, 'sale.refund.attempt_report', {
  attemptId: cashAttemptId,
  outcome: 'executed',
});
const cashReportFactsBeforeMismatch = refundAuthorizationFactSnapshot(shopId, authorizationId);
const cashReportSessionMismatchProbe = sql(`begin;
drop index public.shop_sessions_one_nonclosed_per_shop_idx;
set local session_replication_role=replica;
insert into public.shop_sessions(id,shop_id,state,opened_at,opened_by,business_date,session_order_basis)
values(${q(uuid())}::uuid,${q(shopId)}::uuid,'active',clock_timestamp(),${q(worker.id)}::uuid,
  (clock_timestamp() at time zone 'Africa/Johannesburg')::date,'unknown');
set local session_replication_role=origin;
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(worker.id)},true);
select set_config('request.jwt.claim.role','authenticated',true);
select public.sale_refund_attempt_report(jsonb_set(${q(JSON.stringify(mismatchedCashReportEnvelope))}::jsonb,
  '{shopSessionId}',to_jsonb((select id::text from public.shop_sessions where shop_id=${q(shopId)}::uuid
    and state='active' and id<>${q(sessionId)}::uuid limit 1))))::text;
rollback;`);
assert.match(
  cashReportSessionMismatchProbe,
  /refund_report_session_mismatch/,
  'cash report from a different active session is rejected by its execution-session binding',
);
assert.equal(
  refundAuthorizationFactSnapshot(shopId, authorizationId),
  cashReportFactsBeforeMismatch,
  'session-mismatched report leaves attempts, reports, payouts, cash movements, and other canonical facts unchanged',
);
assert.equal(
  (await mustRpc(worker.token, 'sale_refund_attempt_report', { p_envelope: cashReportEnvelope }))
    .code,
  'refund_attempt_reported',
);
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
        attemptId: cashAttemptId,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_already_resolved',
  'a resolved cash attempt cannot be reported again',
);
const foreignFinalize = await mustRpc(owner.token, 'sale_refund_finalize', {
  p_envelope: foreignOwnerEnvelope('sale.refund.finalize', { authorizationId }),
});
assert.equal(
  foreignFinalize.code,
  'refund_authorization_not_found',
  'another shop cannot finalize this authorization',
);

const finalizeEnvelope = envelope(worker, workerDevice, 'sale.refund.finalize', {
  authorizationId,
});
const competingFinalizeEnvelope = envelope(worker, workerDevice, 'sale.refund.finalize', {
  authorizationId,
});
const finalizeGate = refundSessionGate(shopId, sessionId);
let finalizeResults;
try {
  const gatePid = await finalizeGate.ready();
  const firstFinalize = mustRpc(worker.token, 'sale_refund_finalize', {
    p_envelope: finalizeEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_finalize').length >= 1,
    'the first refund finalizer to wait on the held active-session row',
  );
  const competingFinalize = mustRpc(worker.token, 'sale_refund_finalize', {
    p_envelope: competingFinalizeEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_finalize').length >= 2,
    'both refund finalizers to wait within the session gate lock chain',
  );
  const finalizeWaiters = refundWaiterSnapshot('sale_refund_finalize');
  assert.equal(
    finalizeWaiters.length,
    2,
    'both concurrent finalizers are observed waiting on database locks',
  );
  assert.ok(
    finalizeWaiters.some((waiter) => waiter.blockers.includes(gatePid)),
    'pg_blocking_pids identifies the held session gate in the finalization wait chain',
  );
  await finalizeGate.release();
  finalizeResults = await Promise.all([firstFinalize, competingFinalize]);
} finally {
  finalizeGate.close();
}
const completedIndex = finalizeResults.findIndex((result) => result.code === 'refund_completed');
assert.notEqual(completedIndex, -1, JSON.stringify(finalizeResults));
assert.equal(
  finalizeResults.filter((result) => result.code === 'refund_completed').length,
  1,
  'only one concurrent finalization creates canonical financial facts',
);
assert.equal(
  finalizeResults.filter((result) => result.code === 'refund_execution_incomplete').length,
  1,
  'the losing concurrent finalization observes the completed lifecycle',
);
const completed = finalizeResults[completedIndex];
const acceptedFinalizeEnvelope = [finalizeEnvelope, competingFinalizeEnvelope][completedIndex];
const replay = await mustRpc(worker.token, 'sale_refund_finalize', {
  p_envelope: acceptedFinalizeEnvelope,
});
assert.equal(
  replay.code,
  completed.code,
  'same-ID finalization replay returns the accepted result',
);
assert.equal(replay.replayed, true, 'same-ID replay is marked as replayed');
const amendmentId = completed.metadata.entity_refs.find((ref) => ref.type === 'sale_amendment')?.id;
assert.ok(amendmentId);

const facts = JSON.parse(
  sql(`select jsonb_build_object(
    'state',(select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(authorizationId)}::uuid),
    'completions',(select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(authorizationId)}::uuid),
    'payouts',(select count(*) from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(authorizationId)}::uuid),
    'cashMovements',(select count(*) from public.cash_movements where shop_id=${q(shopId)}::uuid and movement_type='cash_refund' and operation_id=${q(acceptedFinalizeEnvelope.operationId)}::uuid),
    'amendments',(select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and id=${q(amendmentId)}::uuid),
    'restores',(select count(*) from public.inventory_movements where shop_id=${q(shopId)}::uuid and movement_type='refund_restore' and operation_id=${q(acceptedFinalizeEnvelope.operationId)}::uuid)
  )::text`),
);
assert.deepEqual(facts, {
  state: 'completed',
  completions: 1,
  payouts: 1,
  cashMovements: 1,
  amendments: 1,
  restores: 1,
});
const ownerSalesSummary = await mustRpc(owner.token, 'owner_sales_summary', {
  p_shop_id: shopId,
  p_window: 'TODAY',
});
assert.equal(
  ownerSalesSummary.grossSalesCents,
  '0',
  'completed reversed lines reduce owner gross once by their event session',
);
const ownerCashSummary = await mustRpc(owner.token, 'owner_cash_summary', { p_shop_id: shopId });
assert.equal(
  ownerCashSummary.movementTotals.cashRefundsNetCents,
  '1200',
  'cash summary counts the full cash-only payout for the mixed-tender original sale',
);
assert.equal(
  ownerCashSummary.openRefundLifecycleItems,
  0,
  'completed refunds are absent from the open lifecycle count',
);
const ownerHomeSummary = await mustRpc(owner.token, 'owner_home_summary', { p_shop_id: shopId });
assert.deepEqual(ownerHomeSummary.refundLifecycle, {
  unresolvedAttempts: 0,
  executedNotCompleted: 0,
  revokedAuthorizerUntouched: 0,
  nearExpiry: 0,
});
const closedRefundAttention = await mustRpc(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
});
assert.ok(
  !closedRefundAttention.items.some((item) => item.attentionId === `refund:${authorizationId}`),
  'completed refund is removed from refund attention',
);
const ownerActivity = await mustRpc(owner.token, 'owner_activity_page', {
  p_shop_id: shopId,
  p_limit: 50,
  p_cursor: null,
});
assert.ok(
  ownerActivity.items.some(
    (item) =>
      item.eventType === 'sale.refund.completed' &&
      item.canonicalRef?.id === authorizationId &&
      item.actorRole === 'worker',
  ),
);
const activityRefundEvents = await mustRpc(owner.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
  p_event_class: null,
  p_session_id: sessionId,
  p_from: null,
  p_to: null,
});
const refundLifecycleEvents = activityRefundEvents.items.filter(
  (item) =>
    item.canonicalRef?.kind === 'refund_authorization' && item.canonicalRef?.id === authorizationId,
);
assert.ok(
  refundLifecycleEvents.some(
    (item) =>
      item.eventType === 'sale.refund.transition.authorized' &&
      item.eventClass === 'LIFECYCLE_STEP' &&
      item.source.table === 'sale_refund_authorization_transitions',
  ),
);
assert.ok(
  refundLifecycleEvents.some(
    (item) =>
      item.eventType === 'sale.refund.attempt_started' &&
      item.eventClass === 'LIFECYCLE_STEP' &&
      item.effectStatus === 'LIFECYCLE_STEP_RECORDED',
  ),
);
assert.ok(
  refundLifecycleEvents.some(
    (item) =>
      item.eventType === 'sale.refund.attempt_reported' &&
      item.eventClass === 'LIFECYCLE_STEP' &&
      item.effectStatus === 'LIFECYCLE_STEP_RECORDED',
  ),
);
const refundCompletionEvents = activityRefundEvents.items.filter(
  (item) => item.source.table === 'sale_refund_completions' && item.source.id === authorizationId,
);
assert.equal(
  refundCompletionEvents.length,
  1,
  'one canonical completion fact creates exactly one completed refund Activity row',
);
assert.equal(refundCompletionEvents[0].eventClass, 'BUSINESS_EVENT');
const payoutEvidenceEvents = activityRefundEvents.items.filter(
  (item) =>
    item.source.table === 'sale_refund_payouts' &&
    item.canonicalRef?.kind === 'sale' &&
    item.canonicalRef?.id === saleId,
);
assert.equal(
  payoutEvidenceEvents.length,
  1,
  'the single canonical cash payout is represented as consequence evidence',
);
assert.ok(payoutEvidenceEvents.every((item) => item.eventClass === 'BUSINESS_EVENT'));

const partialSale = await cashSale();
async function executeCashRefund(saleToRefund, quantity, expectedRevision, reasonCode) {
  const authorized = await mustRpc(owner.token, 'sale_refund_authorize', {
    p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
      saleId: saleToRefund.saleId,
      expectedRevision,
      lines: [
        {
          sourceType: 'sale_line',
          sourceLineId: saleToRefund.saleLineId,
          reverseQuantityThousandths: quantity,
          returnDisposition: 'not_returned',
        },
      ],
      tenderInstruction: {
        cashReversalCents: '600',
        cardReversalCents: '0',
        creditReversalCents: '0',
      },
      reimbursementInstruction: { cashCents: '0', cardCents: '0' },
      stockEffectAck: 'none',
      reasonCode,
    }),
  });
  assert.equal(authorized.code, 'refund_authorized', JSON.stringify(authorized));
  const authId = authorized.metadata.entity_refs.find(
    (ref) => ref.type === 'refund_authorization',
  )?.id;
  const started = await mustRpc(worker.token, 'sale_refund_attempt_start', {
    p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
      authorizationId: authId,
      method: 'cash',
      expectedAmountCents: '600',
    }),
  });
  assert.equal(started.code, 'refund_attempt_started', JSON.stringify(started));
  const attemptId = started.metadata.entity_refs.find((ref) => ref.type === 'refund_attempt')?.id;
  assert.equal(
    (
      await mustRpc(worker.token, 'sale_refund_attempt_report', {
        p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
          attemptId,
          outcome: 'executed',
        }),
      })
    ).code,
    'refund_attempt_reported',
  );
  const finalizationEnvelope = envelope(worker, workerDevice, 'sale.refund.finalize', {
    authorizationId: authId,
  });
  if (reasonCode === 'partial_return') {
    const factsBeforeOrderMutation = refundFactSnapshot(shopId);
    const orderMutation = sql(`begin;
select set_config('request.jwt.claim.sub',${q(worker.id)},true);
do $imm2_order_mutation$
declare source text; transition_block text; amendment_anchor text; mutated text; failure_state text; failure_message text;
begin
  source:=pg_catalog.pg_get_functiondef('private.sale_refund_complete(uuid,uuid,uuid,text)'::regprocedure);
  transition_block:=$transition$  perform private.sale_refund_transition(target_shop,target_authorization,target_operation,'completed',a.reason_code);$transition$;
  amendment_anchor:=$amendment$  perform set_config('avyl.sale_amendment_write',target_shop::text||':'||a.sale_id::text||':'||target_operation::text,true);$amendment$;
  if pg_catalog.strpos(source,transition_block)=0 or pg_catalog.strpos(source,amendment_anchor)=0 then
    raise exception 'IMM2_ORDER_MUTATION_ANCHOR_MISSING';
  end if;
  mutated:=pg_catalog.replace(source,transition_block,'');
  mutated:=pg_catalog.replace(mutated,amendment_anchor,transition_block||E'\\n'||amendment_anchor);
  execute mutated;
  begin
    perform public.sale_refund_finalize(${q(JSON.stringify(finalizationEnvelope))}::jsonb);
    raise exception 'IMM2_ORDER_MUTATION_SURVIVED';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>'42501' or failure_message<>'refund amendment requires canonical open phase' then
      raise exception 'IMM2_ORDER_MUTATION_NOT_DISCRIMINATED:%:%',failure_state,failure_message using errcode='P0001';
    end if;
  end;
  execute source;
  perform set_config('test.refund_imm2_order_mutation','PASS',true);
end
$imm2_order_mutation$;
select current_setting('test.refund_imm2_order_mutation');
commit;`);
    assert.equal(
      orderMutation.trim().split('\n').at(-1),
      'PASS',
      'IMM-2 moving the terminal transition before F4 prevents the refund amendment write and the original function is restored',
    );
    assert.equal(
      refundFactSnapshot(shopId),
      factsBeforeOrderMutation,
      'IMM-2 rejected F6-before-F4 mutation leaves every canonical refund fact unchanged',
    );
    immutabilityMatrixResults.push('IMM-2-ORDER-MUTATION:PASS');

    const factsBeforeMutation = refundFactSnapshot(shopId);
    const mutationResult = sql(`begin;
select set_config('request.jwt.claim.sub',${q(worker.id)},true);
do $imm8$
declare source text; movement_block text; f5_block text; mutated text; failure_state text; failure_message text;
begin
  source:=pg_catalog.pg_get_functiondef('private.sale_refund_complete(uuid,uuid,uuid,text)'::regprocedure);
  movement_block:=$movement$insert into public.cash_movements(shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_refund_payout_id,sale_refund_payout_method)
  select p.shop_id,target_operation,current_session.id,op.actor_user_id,'cash_refund',p.amount_cents,'out',p.id,'cash'
    from private.sale_refund_payouts p where p.shop_id=target_shop and p.authorization_id=target_authorization and p.method='cash';$movement$;
  f5_block:=$f5$perform private.assert_sale_refund_integrity(target_shop,target_authorization,'pre_seal');$f5$;
  if pg_catalog.strpos(source,movement_block)=0 or pg_catalog.strpos(source,f5_block)=0 then
    raise exception 'IMM8_MUTATION_ANCHOR_MISSING';
  end if;
  mutated:=pg_catalog.replace(source,movement_block,'-- IMM8 mutant omits cash movement');
  mutated:=pg_catalog.replace(mutated,f5_block,'-- IMM8 mutant omits explicit pre-seal assertion');
  execute mutated;
  begin
    perform public.sale_refund_finalize(${q(JSON.stringify(finalizationEnvelope))}::jsonb);
    set constraints all immediate;
    raise exception 'IMM8_MUTATION_SURVIVED';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>'23514' or failure_message<>'refund_cash_movement_cardinality_mismatch' then
      raise exception 'IMM8_MUTATION_NOT_DISCRIMINATED:%:%',failure_state,failure_message using errcode='P0001';
    end if;
  end;
  execute source;
  perform set_config('test.refund_imm8','PASS',true);
end
$imm8$;
select current_setting('test.refund_imm8');
commit;`);
    assert.equal(
      mutationResult.trim().split('\n').at(-1),
      'PASS',
      'IMM-8 cash-payout omission and removed F5 are caught by deferred commit integrity and the function is restored',
    );
    assert.equal(
      refundFactSnapshot(shopId),
      factsBeforeMutation,
      'IMM-8 rejected mutant finalisation rolls back every canonical fact',
    );
    immutabilityMatrixResults.push('IMM-8:PASS');

    const factsBeforeSkipSeal = refundFactSnapshot(shopId);
    const transitionFunctionBeforeSkipSeal = sql(
      `select pg_catalog.pg_get_functiondef('private.sale_refund_transition(uuid,uuid,uuid,text,text)'::regprocedure)`,
    );
    const stateGuardBeforeSkipSeal = sql(
      `select pg_catalog.pg_get_functiondef('private.guard_refund_authorization_state()'::regprocedure)`,
    );
    let skipSealCommitFailure = '';
    try {
      sql(`begin;
select set_config('request.jwt.claim.sub',${q(worker.id)},true);
do $imm8_skip_seal_mutation$
declare transition_source text; state_source text; transition_block text; state_block text;
begin
  transition_source:=pg_catalog.pg_get_functiondef('private.sale_refund_transition(uuid,uuid,uuid,text,text)'::regprocedure);
  transition_block:=$block$  if target_to_state='completed' then
    update private.sale_refund_finalization_phases set phase='sealed',sealed_at=clock_timestamp()
      where shop_id=target_shop and authorization_id=target_authorization and operation_id=target_operation and phase='open';
    if not found then raise exception 'refund finalisation phase missing' using errcode='23514'; end if;
  end if;$block$;
  state_source:=pg_catalog.pg_get_functiondef('private.guard_refund_authorization_state()'::regprocedure);
  state_block:=$block$  if new.current_state='completed' and not exists(select 1 from private.sale_refund_finalization_phases p
      where p.shop_id=new.shop_id and p.authorization_id=new.id and p.operation_id=transition_row.operation_id
        and p.phase='sealed' and p.creation_xid=pg_catalog.pg_current_xact_id()) then
    raise exception 'refund completion requires sealed finalisation phase' using errcode='23514';
  end if;$block$;
  if pg_catalog.strpos(transition_source,transition_block)=0 or pg_catalog.strpos(state_source,state_block)=0 then
    raise exception 'IMM8_SKIP_SEAL_MUTATION_ANCHOR_MISSING' using errcode='P0001';
  end if;
  execute pg_catalog.replace(transition_source,transition_block,'-- IMM-8 mutant skips the seal');
  execute pg_catalog.replace(state_source,state_block,'-- IMM-8 mutant permits terminal state before deferred validation');
end
$imm8_skip_seal_mutation$;
select public.sale_refund_finalize(${q(JSON.stringify(finalizationEnvelope))}::jsonb);
commit;`);
    } catch (error) {
      skipSealCommitFailure = String(error.stderr ?? error.message);
    }
    assert.match(
      skipSealCommitFailure,
      /refund_terminal_phase_cardinality_mismatch/,
      'IMM-8 skip-seal mutation reaches deferred integrity and fails at transaction commit',
    );
    assert.equal(
      refundFactSnapshot(shopId),
      factsBeforeSkipSeal,
      'IMM-8 commit-time skip-seal failure rolls back all canonical financial and lifecycle facts',
    );
    assert.equal(
      sql(
        `select pg_catalog.pg_get_functiondef('private.sale_refund_transition(uuid,uuid,uuid,text,text)'::regprocedure)`,
      ),
      transitionFunctionBeforeSkipSeal,
      'IMM-8 skip-seal transaction rollback restores the production transition helper',
    );
    assert.equal(
      sql(
        `select pg_catalog.pg_get_functiondef('private.guard_refund_authorization_state()'::regprocedure)`,
      ),
      stateGuardBeforeSkipSeal,
      'IMM-8 skip-seal transaction rollback restores the production state guard',
    );
    immutabilityMatrixResults.push('IMM-8-SKIP-SEAL-COMMIT-MUTATION:PASS');
  }
  assert.equal(
    (await mustRpc(worker.token, 'sale_refund_finalize', { p_envelope: finalizationEnvelope }))
      .code,
    'refund_completed',
  );
  const finalizationPhase = sql(`select phase from private.sale_refund_finalization_phases
    where shop_id=${q(shopId)}::uuid and authorization_id=${q(authId)}::uuid`);
  assert.equal(
    finalizationPhase,
    'sealed',
    'IMM-2 successful finalization seals its phase after financial children are complete',
  );
  if (!immutabilityMatrixResults.includes('IMM-2:PASS'))
    immutabilityMatrixResults.push('IMM-2:PASS');
}
await executeCashRefund(partialSale, '500', 0, 'partial_return');
const afterPartial = JSON.parse(
  sql(`select jsonb_build_object(
  'remainingQuantity',(select coalesce(sum(quantity),0)::text from private.effective_sale_lines(${q(shopId)}::uuid,${q(partialSale.saleId)}::uuid)),
  'cashTender',(select coalesce(sum(amount_cents),0)::text from private.effective_sale_tenders(${q(shopId)}::uuid,${q(partialSale.saleId)}::uuid) where tender_type='cash'),
  'refundCount',(select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and sale_id=${q(partialSale.saleId)}::uuid)
)::text`),
);
assert.equal(
  Number(afterPartial.remainingQuantity),
  0.5,
  'partial refund leaves the unreturned half of the sale line effective',
);
assert.equal(
  afterPartial.cashTender,
  '600',
  'partial refund reverses exactly 600 cents of the original cash tender',
);
assert.equal(afterPartial.refundCount, 1, 'partial refund creates one completion');
await executeCashRefund(partialSale, '500', 1, 'remaining_return');
const afterFull = JSON.parse(
  sql(`select jsonb_build_object(
  'remainingQuantity',(select coalesce(sum(quantity),0)::text from private.effective_sale_lines(${q(shopId)}::uuid,${q(partialSale.saleId)}::uuid)),
  'cashTender',(select coalesce(sum(amount_cents),0)::text from private.effective_sale_tenders(${q(shopId)}::uuid,${q(partialSale.saleId)}::uuid) where tender_type='cash'),
  'refundCount',(select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and sale_id=${q(partialSale.saleId)}::uuid),
  'cashPayouts',(select count(*) from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and sale_id=${q(partialSale.saleId)}::uuid and method='cash'),
  'cashMovements',(select count(*) from public.cash_movements where shop_id=${q(shopId)}::uuid and movement_type='cash_refund'
    and sale_refund_payout_id in (select id from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and sale_id=${q(partialSale.saleId)}::uuid))
)::text`),
);
assert.equal(
  Number(afterFull.remainingQuantity),
  0,
  'second partial refund fully reverses the remaining sale quantity',
);
assert.equal(
  afterFull.cashTender,
  '0',
  'full cumulative reversal exhausts original cash tender without going negative',
);
assert.equal(afterFull.refundCount, 2, 'two partial completions remain separately attributable');
assert.equal(
  afterFull.cashPayouts,
  2,
  'one canonical payout exists for each authorized partial cash leg',
);
assert.equal(afterFull.cashMovements, 2, 'each partial cash payout has exactly one till movement');

const correctionReplacementProductId = uuid();
const correctionReplacementPriceId = uuid();
await mustRpc(owner.token, 'create_product', {
  p_product_id: correctionReplacementProductId,
  p_shop_id: shopId,
  p_name: `Refund correction replacement ${nonce}`,
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: correctionReplacementPriceId,
  p_price_cents: '1200',
});
assert.equal(
  (
    await mustRpc(owner.token, 'inventory_opening_balance', {
      p_envelope: envelope(owner, ownerDevice, 'inventory.opening_balance', {
        openingId: uuid(),
        lines: [
          {
            lineId: uuid(),
            productId: correctionReplacementProductId,
            quantityThousandths: '5000000',
          },
        ],
      }),
    })
  ).code,
  'opening_recorded',
);
const correctionRaceSale = await cashSale();
const correctionRaceAuthorizationEnvelope = envelope(owner, ownerDevice, 'sale.refund.authorize', {
  saleId: correctionRaceSale.saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: correctionRaceSale.saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '1200',
    cardReversalCents: '0',
    creditReversalCents: '0',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'correction_race',
});
const correctionRaceEnvelope = envelope(
  owner,
  ownerDevice,
  'sale.correct',
  {
    saleId: correctionRaceSale.saleId,
    expectedRevision: 0,
    lineCorrections: [
      {
        sourceType: 'sale_line',
        sourceLineId: correctionRaceSale.saleLineId,
        reverseQuantityThousandths: '1000',
        replacement: {
          productId: correctionReplacementProductId,
          quantityThousandths: '1000',
          pricingMode: 'fixed',
          priceId: correctionReplacementPriceId,
        },
      },
    ],
    effectiveTenderCents: { cash: '1200', card: '0', credit: '0' },
    stockEffectAck: 'none',
  },
  uuid(),
  1,
);
const correctionRaceGate = refundSessionGate(shopId, sessionId);
let correctionRaceResults;
try {
  const gatePid = await correctionRaceGate.ready();
  const refundPromise = mustRpc(owner.token, 'sale_refund_authorize', {
    p_envelope: correctionRaceAuthorizationEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_authorize').length >= 1,
    'refund authorization to wait on the correction race session gate',
  );
  const correctionPromise = mustRpc(owner.token, 'correct_sale', {
    p_envelope: correctionRaceEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('correct_sale').length >= 1,
    'sale correction to wait behind the refund authorization session lock',
  );
  const refundWaiters = refundWaiterSnapshot('sale_refund_authorize');
  const correctionWaiters = refundWaiterSnapshot('correct_sale');
  const refundGateWaiter = refundWaiters.find((waiter) => waiter.blockers.includes(gatePid));
  assert.ok(
    refundGateWaiter &&
      correctionWaiters.some(
        (waiter) =>
          waiter.blockers.includes(gatePid) ||
          (waiter.blockers.includes(refundGateWaiter.pid) &&
            refundGateWaiter.blockers.includes(gatePid)),
      ),
    `pg_blocking_pids proves correction and refund serialize at the session gate: ${JSON.stringify({ refundWaiters, correctionWaiters, gatePid })}`,
  );
  await correctionRaceGate.release();
  correctionRaceResults = await Promise.all([refundPromise, correctionPromise]);
} finally {
  correctionRaceGate.close();
}
const correctionRaceRefund = correctionRaceResults[0];
const correctionRaceCorrection = correctionRaceResults[1];
assert.ok(
  ['refund_authorized', 'sale_revision_conflict'].includes(correctionRaceRefund.code),
  JSON.stringify(correctionRaceResults),
);
assert.ok(
  ['sale_corrected', 'refund_authorization_open', 'sale_refund_pending'].includes(
    correctionRaceCorrection.code,
  ),
  JSON.stringify(correctionRaceResults),
);
assert.equal(
  Number(correctionRaceRefund.code === 'refund_authorized') +
    Number(correctionRaceCorrection.code === 'sale_corrected'),
  1,
  'exactly one of refund authorization or sale correction wins the same-sale revision race',
);
if (correctionRaceRefund.code === 'refund_authorized') {
  const raceAuthId = correctionRaceRefund.metadata.entity_refs.find(
    (ref) => ref.type === 'refund_authorization',
  )?.id;
  assert.equal(
    (
      await mustRpc(owner.token, 'sale_refund_cancel', {
        p_envelope: envelope(owner, ownerDevice, 'sale.refund.cancel', {
          authorizationId: raceAuthId,
          reasonCode: 'correction_lost_race',
        }),
      })
    ).code,
    'refund_cancelled',
  );
}
const correctionRaceResidue = JSON.parse(
  sql(`select jsonb_build_object(
  'corrections',(select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(correctionRaceSale.saleId)}::uuid and amendment_kind='correction'),
  'refunds',(select count(*) from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and sale_id=${q(correctionRaceSale.saleId)}::uuid),
  'refundCompletions',(select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and sale_id=${q(correctionRaceSale.saleId)}::uuid)
)::text`),
);
assert.equal(
  Number(correctionRaceResidue.corrections) + Number(correctionRaceResidue.refunds),
  1,
  'correction/refund race leaves one canonical winner',
);
assert.equal(
  correctionRaceResidue.refundCompletions,
  0,
  'authorization race never creates refund financial facts',
);

async function creditSale(
  label,
  payments,
  existingCustomerId = null,
  saleActor = worker,
  saleDevice = workerDevice,
  registrationActor = owner,
) {
  const customerId = existingCustomerId ?? uuid();
  if (!existingCustomerId) {
    const registration = await mustRpc(registrationActor.token, 'register_customer', {
      p_shop_id: shopId,
      p_customer_id: customerId,
      p_name: 'Refund',
      p_surname: label,
      p_phone: `0${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
      p_id_number: syntheticSaId(),
      p_identity_inspected: true,
    });
    assert.equal(registration.code, 'registered', JSON.stringify(registration));
    const creditAccess = await mustRpc(registrationActor.token, 'set_customer_credit_access', {
      p_shop_id: shopId,
      p_customer_id: customerId,
      p_request_id: uuid(),
      p_credit_enabled: true,
      p_limit_cents: '1000000',
      p_expected_version: 1,
    });
    assert.equal(creditAccess.code, 'credit_access_recorded', JSON.stringify(creditAccess));
  }
  const saleId = uuid();
  const saleLineId = uuid();
  const saleEnvelope = envelope(
    saleActor,
    saleDevice,
    'sale.create',
    {
      saleId,
      customerId,
      payments,
      lines: [
        {
          lineId: saleLineId,
          productId,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId,
          expectedLineTotalCents: '1200',
        },
      ],
    },
    uuid(),
    3,
  );
  const reservation = await mustRpc(saleActor.token, 'reserve_credit_sale_operation', {
    p_shop_id: shopId,
    p_reservation_request_id: uuid(),
    p_operation_type: saleEnvelope.operationType,
    p_payload_version: saleEnvelope.payloadVersion,
  });
  assert.equal(reservation.kind, 'reserved', JSON.stringify(reservation));
  saleEnvelope.operationId = reservation.operationId;
  const result = await mustRpc(saleActor.token, 'create_sale', { p_envelope: saleEnvelope });
  assert.equal(result.code, 'sale_recorded', JSON.stringify(result));
  return { customerId, saleId, saleLineId };
}

const imm8ReimbursementSale = await creditSale('IMM8 reimbursement mutation', [
  { paymentId: uuid(), method: 'credit', amountCents: '1200' },
]);
await recordRepayment(imm8ReimbursementSale.customerId, 'cash', '1200');
const imm8ReimbursementAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: imm8ReimbursementSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: imm8ReimbursementSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '0',
      cardReversalCents: '0',
      creditReversalCents: '1200',
    },
    reimbursementInstruction: { cashCents: '1200', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'imm8_reimbursement_mutation',
  }),
});
const imm8ReimbursementAuthorizationId = imm8ReimbursementAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const imm8ReimbursementAttempt = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
    authorizationId: imm8ReimbursementAuthorizationId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
const imm8ReimbursementAttemptId = imm8ReimbursementAttempt.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
        attemptId: imm8ReimbursementAttemptId,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
const imm8ReimbursementFinalize = envelope(worker, workerDevice, 'sale.refund.finalize', {
  authorizationId: imm8ReimbursementAuthorizationId,
});
const imm8ReimbursementFacts = refundFactSnapshot(shopId);
const imm8ReimbursementMutation = sql(`begin;
select set_config('request.jwt.claim.sub',${q(worker.id)},true);
do $imm8_reimbursement$
declare source text; needle text; mutated text; failure_state text; failure_message text;
begin
  source:=pg_catalog.pg_get_functiondef('private.sale_refund_complete(uuid,uuid,uuid,text)'::regprocedure);
  needle:=$needle$    if leg.reimbursement_cents>0 then
      perform set_config('avyl.refund_reimbursement_write',target_shop::text||':'||target_authorization::text||':'||target_operation::text||':'||pg_catalog.pg_current_xact_id()::text,true);
      insert into private.sale_refund_payout_reimbursements(shop_id,payout_id,authorization_id,sale_id,customer_id,obligation_id,method,reimbursement_cents,creation_xid)
      values(target_shop,payout_id,target_authorization,a.sale_id,customer,obligation,leg.method,leg.reimbursement_cents,pg_catalog.pg_current_xact_id());
    end if;$needle$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'IMM8_REIMBURSEMENT_MUTATION_ANCHOR_MISSING'; end if;
  execute pg_catalog.replace(pg_catalog.replace(source,needle,'-- IMM8 mutant omits reimbursement facts'),
    'perform private.assert_sale_refund_integrity(target_shop,target_authorization,''pre_seal'');','-- IMM8 mutant omits F5');
  begin
    perform public.sale_refund_finalize(${q(JSON.stringify(imm8ReimbursementFinalize))}::jsonb);
    set constraints all immediate;
    raise exception 'IMM8_REIMBURSEMENT_MUTATION_SURVIVED';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>'23514' or failure_message<>'refund_reimbursement_cardinality_mismatch' then
      raise exception 'IMM8_REIMBURSEMENT_MUTATION_NOT_DISCRIMINATED:%:%',failure_state,failure_message using errcode='P0001';
    end if;
  end;
  execute source;
  perform set_config('test.refund_imm8_reimbursement','PASS',true);
end
$imm8_reimbursement$;
select current_setting('test.refund_imm8_reimbursement');
commit;`);
assert.equal(
  imm8ReimbursementMutation.trim().split('\n').at(-1),
  'PASS',
  'IMM-8 missing reimbursement and F5 mutant is rejected by deferred reimbursement cardinality; original function is restored',
);
assert.equal(
  refundFactSnapshot(shopId),
  imm8ReimbursementFacts,
  'IMM-8 reimbursement mutant leaves every canonical financial fact unchanged',
);
immutabilityMatrixResults.push('IMM-8-reimbursement:PASS');
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_finalize', {
      p_envelope: imm8ReimbursementFinalize,
    })
  ).code,
  'refund_completed',
  'the executed reimbursement fixture is completed after its rolled-back mutation probe',
);

const unpaidCreditSale = await creditSale('Unpaid zero-leg', [
  { paymentId: uuid(), method: 'credit', amountCents: '1200' },
]);
const zeroLegCorrection = await mustRpc(owner.token, 'correct_sale', {
  p_envelope: envelope(
    owner,
    ownerDevice,
    'sale.correct',
    {
      saleId: unpaidCreditSale.saleId,
      expectedRevision: 0,
      lineCorrections: [
        {
          sourceType: 'sale_line',
          sourceLineId: unpaidCreditSale.saleLineId,
          reverseQuantityThousandths: '1000',
          replacement: {
            productId: correctionReplacementProductId,
            quantityThousandths: '1000',
            pricingMode: 'fixed',
            priceId: correctionReplacementPriceId,
          },
        },
      ],
      effectiveTenderCents: { cash: '0', card: '0', credit: '1200' },
      stockEffectAck: 'none',
    },
    uuid(),
    1,
  ),
});
assert.equal(zeroLegCorrection.code, 'sale_corrected', JSON.stringify(zeroLegCorrection));
const zeroLegReplacementLineId =
  sql(`select id from public.sale_amendment_lines where shop_id=${q(shopId)}::uuid
  and sale_id=${q(unpaidCreditSale.saleId)}::uuid and line_role='replacement' order by line_number desc limit 1`);
const zeroLegAuthorizationEnvelope = envelope(owner, ownerDevice, 'sale.refund.authorize', {
  saleId: unpaidCreditSale.saleId,
  expectedRevision: 1,
  lines: [
    {
      sourceType: 'replacement_line',
      sourceLineId: zeroLegReplacementLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '0',
    cardReversalCents: '0',
    creditReversalCents: '1200',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'unpaid_credit_zero_leg',
});
const authorizationPlanConstraintProbes = `create function private.refund_sch12_zero_binding_probe()
returns trigger language plpgsql security definer set search_path=''
as $sch12$
declare failed_state text; failed_constraint text; failed_message text;
begin
  begin
    insert into private.sale_refund_authorization_credit(shop_id,authorization_id,sale_id,customer_id,obligation_id,credit_reversal_cents,creation_xid)
    values(new.shop_id,new.authorization_id,new.sale_id,new.customer_id,new.obligation_id,0,pg_catalog.pg_current_xact_id());
    raise exception 'SCH12_ZERO_BINDING_ACCEPTED';
  exception when others then
    get stacked diagnostics failed_state=returned_sqlstate,failed_constraint=constraint_name,failed_message=message_text;
    if failed_state<>'23514' or failed_constraint<>'sale_refund_authorization_credit_credit_reversal_cents_check' then
      raise exception 'SCH12_WRONG_REJECTION:%:%:%',failed_state,failed_constraint,failed_message using errcode='P0001';
    end if;
  end;
  return null;
end
$sch12$;
create trigger refund_sch12_test_zero_binding after insert on private.sale_refund_authorization_credit
for each row execute function private.refund_sch12_zero_binding_probe();
create function private.refund_sch13_line_discriminator_probe()
returns trigger language plpgsql security definer set search_path=''
as $sch13$
declare failed_state text; failed_constraint text; failed_message text; source_sale_line uuid; reversed_source uuid;
begin
  select l.id into source_sale_line from public.sale_lines l where l.shop_id=new.shop_id and l.sale_id=new.sale_id limit 1;
  select l.id into reversed_source from public.sale_amendment_lines l where l.shop_id=new.shop_id
    and l.sale_id=new.sale_id and l.line_role='reversed' limit 1;
  begin
    insert into private.sale_refund_authorization_lines(shop_id,authorization_id,sale_id,line_number,source_type,
      original_sale_line_id,original_amendment_line_id,product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid)
    values(new.shop_id,new.authorization_id,new.sale_id,new.line_number+1,'sale_line',source_sale_line,
      new.original_amendment_line_id,new.product_id,new.product_kind,new.quantity,new.planned_value_cents,
      new.return_disposition,pg_catalog.pg_current_xact_id());
    raise exception 'SCH13_BOTH_DISCRIMINATORS_ACCEPTED';
  exception when others then
    get stacked diagnostics failed_state=returned_sqlstate,failed_constraint=constraint_name,failed_message=message_text;
    if failed_state<>'23514' or failed_constraint<>'sale_refund_authorization_lines_check' then
      raise exception 'SCH13_BOTH_WRONG_REJECTION:%:%:%',failed_state,failed_constraint,failed_message using errcode='P0001';
    end if;
  end;
  begin
    insert into private.sale_refund_authorization_lines(shop_id,authorization_id,sale_id,line_number,source_type,
      original_sale_line_id,original_amendment_line_id,product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid)
    values(new.shop_id,new.authorization_id,new.sale_id,new.line_number+2,'sale_line',null,null,new.product_id,
      new.product_kind,new.quantity,new.planned_value_cents,new.return_disposition,pg_catalog.pg_current_xact_id());
    raise exception 'SCH13_NO_DISCRIMINATOR_ACCEPTED';
  exception when others then
    get stacked diagnostics failed_state=returned_sqlstate,failed_constraint=constraint_name,failed_message=message_text;
    if failed_state<>'23514' or failed_constraint<>'sale_refund_authorization_lines_check' then
      raise exception 'SCH13_NONE_WRONG_REJECTION:%:%:%',failed_state,failed_constraint,failed_message using errcode='P0001';
    end if;
  end;
  begin
    insert into private.sale_refund_authorization_lines(shop_id,authorization_id,sale_id,line_number,source_type,
      original_sale_line_id,original_amendment_line_id,product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid)
    values(new.shop_id,new.authorization_id,new.sale_id,new.line_number+3,'amendment_replacement',null,reversed_source,
      new.product_id,new.product_kind,new.quantity,new.planned_value_cents,new.return_disposition,pg_catalog.pg_current_xact_id());
    raise exception 'SCH13_REVERSED_AMENDMENT_SOURCE_ACCEPTED';
  exception when others then
    get stacked diagnostics failed_state=returned_sqlstate,failed_message=message_text;
    if failed_state<>'23514' or failed_message<>'refund source must be an effective replacement line' then
      raise exception 'SCH13_AMENDMENT_WRONG_REJECTION:%:%',failed_state,failed_message using errcode='P0001';
    end if;
  end;
  return null;
end
$sch13$;
create trigger refund_sch13_test_line_discriminator after insert on private.sale_refund_authorization_lines
for each row execute function private.refund_sch13_line_discriminator_probe();`;
sql(authorizationPlanConstraintProbes);
const sch12MissingBindingMutation = sql(`begin;
select set_config('request.jwt.claim.sub',${q(owner.id)},true);
do $sch12missing$
declare source text; needle text; mutated text; failure_state text; failure_message text;
begin
  source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  needle:=$needle$  if c_credit>0 then
    insert into private.sale_refund_authorization_credit(shop_id,authorization_id,sale_id,customer_id,obligation_id,credit_reversal_cents,creation_xid)
    values(shop,authid,saleid,customer,obligation,c_credit::bigint,creation);
  end if;$needle$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'SCH12_BINDING_MUTATION_ANCHOR_MISSING'; end if;
  mutated:=pg_catalog.replace(source,needle,'-- SCH-12 mutant omits the required credit binding');
  execute mutated;
  begin
    perform public.sale_refund_authorize(${q(JSON.stringify(zeroLegAuthorizationEnvelope))}::jsonb);
    raise exception 'SCH12_MISSING_BINDING_MUTATION_SURVIVED';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>'23514' or failure_message<>'refund_plan_credit_binding_mismatch' then
      raise exception 'SCH12_MISSING_BINDING_WRONG_REJECTION:%:%',failure_state,failure_message using errcode='P0001';
    end if;
  end;
  execute source;
  perform set_config('test.refund.sch12_missing_binding','PASS',true);
end
$sch12missing$;
select current_setting('test.refund.sch12_missing_binding');
commit;`);
assert.equal(
  sch12MissingBindingMutation.trim().split('\n').at(-1),
  'PASS',
  'SCH-12 missing-credit-binding mutation is rejected by the plan assertion and the original authorizer is restored',
);
let zeroLegAuthorization;
try {
  zeroLegAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
    p_envelope: zeroLegAuthorizationEnvelope,
  });
} finally {
  sql(`drop trigger refund_sch12_test_zero_binding on private.sale_refund_authorization_credit;
drop function private.refund_sch12_zero_binding_probe();
drop trigger refund_sch13_test_line_discriminator on private.sale_refund_authorization_lines;
drop function private.refund_sch13_line_discriminator_probe();`);
}
assert.equal(zeroLegAuthorization.code, 'refund_authorized', JSON.stringify(zeroLegAuthorization));
securityMatrixResults.push(
  'SCH-12-zero-binding:PASS',
  'SCH-12-missing-binding:PASS',
  'SCH-13-discriminator:PASS',
  'SCH-13-amendment-source:PASS',
);
const zeroLegAuthorizationId = zeroLegAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const zeroLegFacts = JSON.parse(
  sql(`select jsonb_build_object(
  'state',(select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(zeroLegAuthorizationId)}::uuid),
  'stateSeq',(select state_seq from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(zeroLegAuthorizationId)}::uuid),
  'transitions',(select coalesce(jsonb_agg(jsonb_build_array(seq,from_state,to_state,operation_id) order by seq),'[]'::jsonb)
    from private.sale_refund_authorization_transitions where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid),
  'legs',(select count(*) from private.sale_refund_authorization_legs where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid),
  'completionPath',(select completion_path from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid),
  'payouts',(select count(*) from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid),
  'reduction',(select amount_cents::text from private.credit_obligation_reductions where shop_id=${q(shopId)}::uuid and sale_id=${q(unpaidCreditSale.saleId)}::uuid),
  'remaining',(select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(unpaidCreditSale.customerId)}::uuid)
    where sale_id=${q(unpaidCreditSale.saleId)}::uuid)
)::text`),
);
assert.equal(
  zeroLegFacts.state,
  'completed',
  'fully unpaid credit refund completes during authorization',
);
assert.equal(
  zeroLegFacts.stateSeq,
  2,
  'zero-leg transition sequence is monotonic and contains both events',
);
assert.deepEqual(
  zeroLegFacts.transitions.map((row) => row.slice(0, 3)),
  [
    [1, 'none', 'authorized'],
    [2, 'authorized', 'completed'],
  ],
  'zero-leg transition events preserve deterministic state ordering',
);
assert.equal(zeroLegFacts.transitions[0][3], zeroLegAuthorizationEnvelope.operationId);
assert.equal(
  zeroLegFacts.transitions[1][3],
  zeroLegAuthorizationEnvelope.operationId,
  'the two zero-leg events retain the single canonical authorization operation',
);
assert.equal(zeroLegFacts.legs, 0);
assert.equal(zeroLegFacts.completionPath, 'immediate');
assert.equal(zeroLegFacts.payouts, 0, 'debt-only reversal creates no external payout');
assert.deepEqual(
  { reduction: zeroLegFacts.reduction, remaining: zeroLegFacts.remaining },
  { reduction: '1200', remaining: '0' },
  'D1 fully reduces the unpaid obligation without reimbursement',
);
const zeroLegReplay = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: zeroLegAuthorizationEnvelope,
});
assert.equal(zeroLegReplay.replayed, true, 'zero-leg authorization replay is idempotent');
const zeroLegConflict = await rpc(owner.token, 'sale_refund_authorize', {
  p_envelope: {
    ...zeroLegAuthorizationEnvelope,
    payload: { ...zeroLegAuthorizationEnvelope.payload, reasonCode: 'changed_zero_leg' },
  },
});
assert.deepEqual(
  zeroLegConflict.body,
  {
    kind: 'conflict',
    operationId: zeroLegAuthorizationEnvelope.operationId,
    code: 'operation_id_conflict',
  },
  'changed payload under the zero-leg operation ID conflicts',
);
assert.equal(
  sql(
    `select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid`,
  ),
  '1',
  'replay and conflict create no duplicate completion',
);
const zeroLegCountsBeforeDuplicate = sql(`select concat_ws(':',
  (select count(*) from private.sale_refund_authorization_transitions where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid),
  (select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid),
  (select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(unpaidCreditSale.saleId)}::uuid and amendment_kind='refund'))`);
assert.throws(
  () =>
    sql(`insert into private.sale_refund_authorization_transitions
  select * from private.sale_refund_authorization_transitions where shop_id=${q(shopId)}::uuid
    and authorization_id=${q(zeroLegAuthorizationId)}::uuid and seq=2`),
  /refund transition requires claimed canonical operation|refund_operation_transition_reuse_forbidden|duplicate key value violates unique constraint/,
  'trusted duplicate transition insertion is rejected',
);
assert.equal(
  sql(`select concat_ws(':',
  (select count(*) from private.sale_refund_authorization_transitions where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid),
  (select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid),
  (select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(unpaidCreditSale.saleId)}::uuid and amendment_kind='refund'))`),
  zeroLegCountsBeforeDuplicate,
  'rejected duplicate transition leaves financial and lifecycle facts unchanged',
);

const zeroLegPlanLine = `select shop_id,authorization_id,sale_id,line_number+1,source_type,original_sale_line_id,
  original_amendment_line_id,product_id,product_kind,quantity,planned_value_cents,return_disposition`;
const zeroLegPlanSource = `from private.sale_refund_authorization_lines where shop_id=${q(shopId)}::uuid
  and authorization_id=${q(zeroLegAuthorizationId)}::uuid limit 1`;
rejectRefundMutation(
  'SCH-2',
  shopId,
  `insert into private.sale_refund_authorization_lines
  (shop_id,authorization_id,sale_id,line_number,source_type,original_sale_line_id,original_amendment_line_id,
   product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid)
  ${zeroLegPlanLine},pg_catalog.pg_current_xact_id() ${zeroLegPlanSource};`,
  '42501',
  'refund plan is sealed or lacks canonical authorisation provenance',
);
rejectRefundMutation(
  'SCH-3-operation',
  shopId,
  `perform set_config('avyl.refund_authorization_write',
  ${q(`${shopId}:${unpaidCreditSale.saleId}:${uuid()}:`)}||pg_catalog.pg_current_xact_id()::text,true);
  insert into private.sale_refund_authorization_lines
  (shop_id,authorization_id,sale_id,line_number,source_type,original_sale_line_id,original_amendment_line_id,
   product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid)
  ${zeroLegPlanLine},pg_catalog.pg_current_xact_id() ${zeroLegPlanSource};`,
  '42501',
  'refund plan is sealed or lacks canonical authorisation provenance',
);
rejectRefundMutation(
  'SCH-3-sale',
  shopId,
  `perform set_config('avyl.refund_authorization_write',
  ${q(`${shopId}:${uuid()}:${uuid()}:`)}||pg_catalog.pg_current_xact_id()::text,true);
  insert into private.sale_refund_authorization_lines
  (shop_id,authorization_id,sale_id,line_number,source_type,original_sale_line_id,original_amendment_line_id,
   product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid)
  select shop_id,authorization_id,pg_catalog.gen_random_uuid(),line_number+1,source_type,original_sale_line_id,
    original_amendment_line_id,product_id,product_kind,quantity,planned_value_cents,return_disposition,pg_catalog.pg_current_xact_id()
    from private.sale_refund_authorization_lines where shop_id=${q(shopId)}::uuid
      and authorization_id=${q(zeroLegAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund plan is sealed or lacks canonical authorisation provenance',
);
rejectRefundMutation(
  'SCH-3-xid',
  shopId,
  `perform set_config('avyl.refund_authorization_write',
  (select shop_id::text||':'||sale_id::text||':'||a.operation_id::text||':0'
     from private.sale_refund_authorizations a where a.shop_id=${q(shopId)}::uuid and a.id=${q(zeroLegAuthorizationId)}::uuid),true);
  insert into private.sale_refund_authorization_lines
  (shop_id,authorization_id,sale_id,line_number,source_type,original_sale_line_id,original_amendment_line_id,
   product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid)
  ${zeroLegPlanLine},pg_catalog.pg_current_xact_id() ${zeroLegPlanSource};`,
  '42501',
  'refund plan is sealed or lacks canonical authorisation provenance',
);
rejectRefundMutation(
  'SCH-4',
  shopId,
  `perform set_config('avyl.refund_authorization_write',
  (select shop_id::text||':'||sale_id::text||':'||a.operation_id::text||':'||a.creation_xid::text
     from private.sale_refund_authorizations a where a.shop_id=${q(shopId)}::uuid and a.id=${q(zeroLegAuthorizationId)}::uuid),true);
  insert into private.sale_refund_authorization_lines
  (shop_id,authorization_id,sale_id,line_number,source_type,original_sale_line_id,original_amendment_line_id,
   product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid)
  select shop_id,authorization_id,sale_id,line_number+1,source_type,original_sale_line_id,original_amendment_line_id,
    product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid
    from private.sale_refund_authorization_lines where shop_id=${q(shopId)}::uuid
      and authorization_id=${q(zeroLegAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund plan is sealed or lacks canonical authorisation provenance',
);

const sameTransactionSealedSale = await creditSale('Same-transaction sealed plan', [
  { paymentId: uuid(), method: 'credit', amountCents: '1200' },
]);
const sameTransactionSealedEnvelope = envelope(owner, ownerDevice, 'sale.refund.authorize', {
  saleId: sameTransactionSealedSale.saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: sameTransactionSealedSale.saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '0',
    cardReversalCents: '0',
    creditReversalCents: '1200',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'same_transaction_immutable_plan',
});
const sealedPlanInsertProbe = (authorizationId) => `do $imm10$
declare failure text;
begin
  begin
    insert into private.sale_refund_authorization_lines
      (shop_id,authorization_id,sale_id,line_number,source_type,original_sale_line_id,original_amendment_line_id,
       product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid)
    select shop_id,authorization_id,sale_id,line_number+1,source_type,original_sale_line_id,original_amendment_line_id,
       product_id,product_kind,quantity,planned_value_cents,return_disposition,creation_xid
      from private.sale_refund_authorization_lines
     where shop_id=${q(shopId)}::uuid and authorization_id=${authorizationId}::uuid limit 1;
    raise exception 'IMM10_MUTATION_ACCEPTED';
  exception when others then
    get stacked diagnostics failure=message_text;
    if failure='IMM10_MUTATION_ACCEPTED' or failure not like '%refund plan is sealed or lacks canonical authorisation provenance%' then
      raise exception 'IMM10_UNEXPECTED_REJECTION: %',failure;
    end if;
  end;
end
$imm10$;`;
const expectSealedPlanInsertRejected = (authorizationId) =>
  sql(sealedPlanInsertProbe(q(authorizationId)));
const terminalLifecycleUpdateProbe = (authorizationId, nextState) =>
  sql(`do $imm9$
declare transition_operation uuid; failure text;
begin
  select operation_id into transition_operation from private.sale_refund_authorization_transitions
   where shop_id=${q(shopId)}::uuid and authorization_id=${q(authorizationId)}::uuid order by seq desc limit 1;
  perform set_config('avyl.refund_transition_operation',transition_operation::text,true);
  perform set_config('avyl.refund_transition_write',${q(shopId)}||':'||${q(authorizationId)}||':'||transition_operation::text,true);
  begin
    update private.sale_refund_authorizations set current_state=${q(nextState)},state_seq=state_seq+1
     where shop_id=${q(shopId)}::uuid and id=${q(authorizationId)}::uuid;
    raise exception 'IMM9_MUTATION_ACCEPTED';
  exception when others then
    get stacked diagnostics failure=message_text;
    if failure='IMM9_MUTATION_ACCEPTED' or failure not like '%refund lifecycle transition row missing%' then
      raise exception 'IMM9_UNEXPECTED_REJECTION: %',failure;
    end if;
  end;
end
$imm9$;`);
const sameTransactionSealedResult = sql(`begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(owner.id)},true);
select public.sale_refund_authorize(${q(JSON.stringify(sameTransactionSealedEnvelope))}::jsonb);
reset role;
${sealedPlanInsertProbe(`(select id from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and operation_id=${q(sameTransactionSealedEnvelope.operationId)}::uuid)`)}
commit;
select id from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and operation_id=${q(sameTransactionSealedEnvelope.operationId)}::uuid`);
const sameTransactionSealedAuthorizationId = sameTransactionSealedResult.trim().split('\n').at(-1);
assert.match(
  sameTransactionSealedAuthorizationId,
  /^[0-9a-f-]{36}$/i,
  'same-transaction authorization committed after rejecting the late plan child',
);
expectSealedPlanInsertRejected(sameTransactionSealedAuthorizationId);
assert.equal(
  sql(`select count(*) from private.sale_refund_authorization_lines where shop_id=${q(shopId)}::uuid
  and authorization_id=${q(sameTransactionSealedAuthorizationId)}::uuid`),
  '1',
  'IMM-10 rejects same-transaction and later-transaction plan-child insertion after authorization seals the plan',
);
const imm10MutationSale = await creditSale('IMM10 weakened guard mutation', [
  { paymentId: uuid(), method: 'credit', amountCents: '1200' },
]);
const imm10MutationEnvelope = envelope(owner, ownerDevice, 'sale.refund.authorize', {
  saleId: imm10MutationSale.saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: imm10MutationSale.saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '0',
    cardReversalCents: '0',
    creditReversalCents: '1200',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'imm10_mutation',
});
const imm10Mutation = sql(`begin;
do $imm10_mutation$
declare source text; mutated text; needle text; failure text;
begin
  source:=pg_catalog.pg_get_functiondef('private.guard_refund_plan_child()'::regprocedure);
  needle:=$needle$or parent.current_state<>'authorized' or parent.state_seq<>0
    or current_setting('avyl.refund_authorization_write',true) is distinct from expected
    or op.operation_type<>'sale.refund.authorize' or op.state<>'claimed' or op.actor_user_id is distinct from auth.uid()$needle$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'IMM10_MUTATION_ANCHOR_MISSING'; end if;
  mutated:=pg_catalog.replace(source,needle,'');
  execute mutated;
  perform set_config('request.jwt.claim.sub',${q(owner.id)},true);
  perform public.sale_refund_authorize(${q(JSON.stringify(imm10MutationEnvelope))}::jsonb);
  perform set_config('avyl.refund_authorization_write',${q(shopId)}||':'||${q(imm10MutationSale.saleId)}||':'||
    ${q(imm10MutationEnvelope.operationId)}||':'||pg_catalog.pg_current_xact_id()::text,true);
  insert into private.sale_refund_authorization_legs
    (shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,creation_xid)
  select a.shop_id,a.id,a.sale_id,'cash',1,0,pg_catalog.pg_current_xact_id()
    from private.sale_refund_authorizations a
   where a.shop_id=${q(shopId)}::uuid and a.operation_id=${q(imm10MutationEnvelope.operationId)}::uuid;
  if not found then raise exception 'IMM10_MUTATION_NOT_DISCRIMINATED:no late child inserted'; end if;
  execute source;
  perform set_config('test.refund.imm10_mutation','PASS',true);
end
$imm10_mutation$;
select current_setting('test.refund.imm10_mutation');
rollback;`);
assert.equal(
  imm10Mutation.trim().split('\n').at(-1),
  'PASS',
  'IMM-10 mutation removing sealed-state and canonical-operation checks is detected and rolled back',
);
immutabilityMatrixResults.push('IMM-10:PASS', 'IMM-10-MUTATION:PASS');
terminalLifecycleUpdateProbe(sameTransactionSealedAuthorizationId, 'executing');
assert.equal(
  sql(`select current_state||':'||state_seq::text from private.sale_refund_authorizations
  where shop_id=${q(shopId)}::uuid and id=${q(sameTransactionSealedAuthorizationId)}::uuid`),
  'completed:2',
  'IMM-9 rejects a direct completed-to-executing projection mutation without a legal transition event',
);
const imm9TransitionGuardMutation = sql(`begin;
do $imm9_mutation$
declare source text; needle text; mutated text; transition_operation uuid;
begin
  source:=pg_catalog.pg_get_functiondef('private.guard_refund_authorization_state()'::regprocedure);
  needle:=$needle$  if not found or transition_row.creation_xid<>pg_catalog.pg_current_xact_id() then
    raise exception 'refund lifecycle transition row missing' using errcode='23514';
  end if;$needle$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'IMM9_TRANSITION_GUARD_ANCHOR_MISSING'; end if;
  mutated:=pg_catalog.replace(source,needle,'  if false then raise exception ''refund lifecycle transition row missing'' using errcode=''23514''; end if;');
  execute mutated;
  select operation_id into transition_operation from private.sale_refund_authorization_transitions
   where shop_id=${q(shopId)}::uuid and authorization_id=${q(sameTransactionSealedAuthorizationId)}::uuid order by seq desc limit 1;
  perform set_config('avyl.refund_transition_operation',transition_operation::text,true);
  perform set_config('avyl.refund_transition_write',${q(shopId)}||':'||${q(sameTransactionSealedAuthorizationId)}||':'||transition_operation::text,true);
  update private.sale_refund_authorizations set current_state='executing',state_seq=state_seq+1
   where shop_id=${q(shopId)}::uuid and id=${q(sameTransactionSealedAuthorizationId)}::uuid;
  if not found then raise exception 'IMM9_TRANSITION_MUTATION_NOT_DISCRIMINATED:no parent updated'; end if;
  execute source;
  perform set_config('test.refund.imm9_mutation','PASS',true);
end
$imm9_mutation$;
select current_setting('test.refund.imm9_mutation');
rollback;`);
assert.equal(
  imm9TransitionGuardMutation.trim().split('\n').at(-1),
  'PASS',
  'IMM-9 direct-state update test discriminates removal of the matching-transition requirement and rolls the mutation back',
);
assert.equal(
  sql(`select current_state||':'||state_seq::text from private.sale_refund_authorizations
  where shop_id=${q(shopId)}::uuid and id=${q(sameTransactionSealedAuthorizationId)}::uuid`),
  'completed:2',
  'IMM-9 mutation transaction rollback restores completed lifecycle state',
);
const imm9IllegalEdgeResult = sql(`begin;
alter table private.sale_refund_authorization_transitions disable trigger sale_refund_transitions_guard;
do $imm9_edges$
declare edge record; operation_id uuid; failure_state text; failure_constraint text; attempted integer:=0;
begin
  select t.operation_id into operation_id from private.sale_refund_authorization_transitions t
    where t.shop_id=${q(shopId)}::uuid and t.authorization_id=${q(sameTransactionSealedAuthorizationId)}::uuid
    order by t.seq desc limit 1;
  for edge in
    select f.state from_state,t.state to_state
    from unnest(array['none','authorized','executing','executed','completed','cancelled']) f(state)
    cross join unnest(array['none','authorized','executing','executed','completed','cancelled']) t(state)
    where (f.state,t.state) not in (('none','authorized'),('authorized','completed'),('authorized','executing'),
      ('executing','authorized'),('executing','executed'),('executed','completed'),('authorized','cancelled'))
  loop
    attempted:=attempted+1;
    begin
      insert into private.sale_refund_authorization_transitions
        (shop_id,authorization_id,sale_id,seq,from_state,to_state,operation_id,session_id,actor_user_id,actor_role,
         reason_code,recorded_at,creation_xid)
      values (${q(shopId)}::uuid,${q(sameTransactionSealedAuthorizationId)}::uuid,${q(sameTransactionSealedSale.saleId)}::uuid,
        case when edge.from_state='none' then 1 else 2 end,edge.from_state,edge.to_state,operation_id,${q(sessionId)}::uuid,
        ${q(owner.id)}::uuid,'owner','imm9_illegal_edge',clock_timestamp(),pg_catalog.pg_current_xact_id());
      raise exception 'IMM9_ILLEGAL_EDGE_ACCEPTED:%->%',edge.from_state,edge.to_state using errcode='P0001';
    exception when others then
      get stacked diagnostics failure_state=returned_sqlstate,failure_constraint=constraint_name;
      if failure_state<>'23514' or failure_constraint<>'sale_refund_authorization_transitions_check1' then
        raise exception 'IMM9_EDGE_WRONG_REJECTION:%->%:%:%',edge.from_state,edge.to_state,failure_state,failure_constraint using errcode='P0001';
      end if;
    end;
  end loop;
  if attempted<>29 then raise exception 'IMM9_ILLEGAL_EDGE_MATRIX_COUNT:%',attempted; end if;
  perform set_config('test.refund.imm9_illegal_edges',attempted::text,true);
end
$imm9_edges$;
alter table private.sale_refund_authorization_transitions enable trigger sale_refund_transitions_guard;
select current_setting('test.refund.imm9_illegal_edges');
rollback;`);
assert.equal(
  imm9IllegalEdgeResult.trim().split('\n').at(-1),
  '29',
  'IMM-9 executes all 29 illegal state edges and each is rejected by the transition CHECK',
);
immutabilityMatrixResults.push('IMM-9:PASS', 'IMM-9-MUTATION:PASS');
immutabilityMatrixResults.push('IMM-9-ALL-ILLEGAL-EDGES:PASS');

async function cashSale(actor = owner, device = ownerDevice) {
  const saleId = uuid();
  const saleLineId = uuid();
  const saleEnvelope = envelope(
    actor,
    device,
    'sale.create',
    {
      saleId,
      payments: [{ paymentId: uuid(), method: 'cash', amountCents: '1200' }],
      lines: [
        {
          lineId: saleLineId,
          productId,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId,
          expectedLineTotalCents: '1200',
        },
      ],
    },
    uuid(),
    2,
  );
  const result = await rpc(actor.token, 'create_sale', {
    p_envelope: saleEnvelope,
  });
  assert.equal(
    result.response.status,
    200,
    JSON.stringify({ actorId: actor.id, device, saleEnvelope, body: result.body }),
  );
  const body = Array.isArray(result.body) ? result.body[0] : result.body;
  assert.equal(body.code, 'sale_recorded', JSON.stringify(body));
  return { saleId, saleLineId };
}

const foreignRefundProductId = uuid();
const foreignRefundPriceId = uuid();
await mustRpc(owner.token, 'create_product', {
  p_shop_id: foreignShopId,
  p_product_id: foreignRefundProductId,
  p_name: `Foreign refund ${nonce}`,
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: foreignRefundPriceId,
  p_price_cents: '1200',
});
assert.equal(
  (
    await mustRpc(owner.token, 'inventory_opening_balance', {
      p_envelope: foreignOwnerEnvelope('inventory.opening_balance', {
        openingId: uuid(),
        lines: [{ lineId: uuid(), productId: foreignRefundProductId, quantityThousandths: '5000' }],
      }),
    })
  ).code,
  'opening_recorded',
);
const foreignRefundSaleId = uuid();
const foreignRefundSaleLineId = uuid();
const foreignRefundSaleEnvelope = {
  ...foreignOwnerEnvelope('sale.create', {
    saleId: foreignRefundSaleId,
    payments: [{ paymentId: uuid(), method: 'cash', amountCents: '1200' }],
    lines: [
      {
        lineId: foreignRefundSaleLineId,
        productId: foreignRefundProductId,
        pricingMode: 'fixed',
        quantityThousandths: '1000',
        priceId: foreignRefundPriceId,
        expectedLineTotalCents: '1200',
      },
    ],
  }),
  payloadVersion: 2,
};
assert.equal(
  (await mustRpc(owner.token, 'create_sale', { p_envelope: foreignRefundSaleEnvelope })).code,
  'sale_recorded',
);
const foreignRefundAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: foreignOwnerEnvelope('sale.refund.authorize', {
    saleId: foreignRefundSaleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: foreignRefundSaleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'foreign_attempt_provenance',
  }),
});
const foreignRefundAuthorizationId = foreignRefundAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const foreignRefundAttempt = await mustRpc(owner.token, 'sale_refund_attempt_start', {
  p_envelope: foreignOwnerEnvelope('sale.refund.attempt_start', {
    authorizationId: foreignRefundAuthorizationId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
const foreignRefundAttemptId = foreignRefundAttempt.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_attempt_report', {
      p_envelope: foreignOwnerEnvelope('sale.refund.attempt_report', {
        attemptId: foreignRefundAttemptId,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
const foreignRefundFinalized = await mustRpc(owner.token, 'sale_refund_finalize', {
  p_envelope: foreignOwnerEnvelope('sale.refund.finalize', {
    authorizationId: foreignRefundAuthorizationId,
  }),
});
assert.equal(
  foreignRefundFinalized.code,
  'refund_completed',
  'SCH-5 fixture has a real foreign-shop completion, amendment and payout',
);
const sch5CompletionFactsBefore = refundFactSnapshot(shopId);
sql(`begin;
alter table private.sale_refund_payouts disable trigger sale_refund_payouts_write_guard;
alter table private.sale_refund_payouts drop constraint sale_refund_payouts_shop_id_authorization_id_sale_id_metho_fkey;
alter table private.sale_refund_payouts drop constraint sale_refund_payouts_shop_id_attempt_id_authorization_id_sa_fkey;
do $sch5_completion$
declare failure_state text; failure_constraint text; failure_message text; before_count bigint; after_count bigint;
begin
  select count(*) into before_count from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid;
  begin
    insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,
      execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,
      completion_operation_id,event_session_id,actor_user_id,recorded_at,creation_xid)
    select ${q(shopId)}::uuid,pg_catalog.gen_random_uuid(),c.authorization_id,c.sale_id,c.amendment_id,a.id,'cash',
      a.execution_session_id,'executed',1200,1200,0,'till',c.completion_operation_id,c.event_session_id,
      c.actor_user_id,clock_timestamp(),pg_catalog.pg_current_xact_id()
    from private.sale_refund_completions c join private.sale_refund_attempts a
      on a.shop_id=c.shop_id and a.authorization_id=c.authorization_id and a.id=${q(foreignRefundAttemptId)}::uuid
    where c.shop_id=${q(foreignShopId)}::uuid and c.authorization_id=${q(foreignRefundAuthorizationId)}::uuid;
    raise exception 'SCH5_FOREIGN_COMPLETION_ACCEPTED' using errcode='P0001';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_constraint=constraint_name,failure_message=message_text;
    if failure_state<>'23503' or failure_constraint<>'sale_refund_payouts_shop_id_authorization_id_amendment_id__fkey' then
      raise exception 'SCH5_CROSS_SHOP_COMPLETION_WRONG_REJECTION:%:%:%',failure_state,failure_constraint,failure_message using errcode='P0001';
    end if;
  end;
  select count(*) into after_count from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid;
  if after_count<>before_count then raise exception 'SCH5_CROSS_SHOP_COMPLETION_CHANGED_PAYOUTS' using errcode='P0001'; end if;
end
$sch5_completion$;
alter table private.sale_refund_payouts add constraint sale_refund_payouts_shop_id_authorization_id_sale_id_metho_fkey
  foreign key(shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,amount_cents)
  references private.sale_refund_authorization_legs(shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,amount_cents) on delete restrict;
alter table private.sale_refund_payouts add constraint sale_refund_payouts_shop_id_attempt_id_authorization_id_sa_fkey
  foreign key(shop_id,attempt_id,authorization_id,sale_id,method,amount_cents,execution_session_id,attempt_outcome)
  references private.sale_refund_attempts(shop_id,id,authorization_id,sale_id,method,amount_cents,execution_session_id,outcome) on delete restrict;
alter table private.sale_refund_payouts enable trigger sale_refund_payouts_write_guard;
commit;`);
assert.equal(
  refundFactSnapshot(shopId),
  sch5CompletionFactsBefore,
  'SCH-5 cross-shop completion rejection leaves every target-shop financial and lifecycle fact unchanged',
);
const sch5LegFactsBefore = refundFactSnapshot(shopId);
sql(`begin;
alter table private.sale_refund_payouts disable trigger sale_refund_payouts_write_guard;
alter table private.sale_refund_payouts drop constraint sale_refund_payouts_shop_id_authorization_id_amendment_id__fkey;
alter table private.sale_refund_payouts drop constraint sale_refund_payouts_shop_id_attempt_id_authorization_id_sa_fkey;
do $sch5_leg$
declare failure_state text; failure_constraint text; failure_message text; before_count bigint; after_count bigint;
begin
  select count(*) into before_count from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid;
  begin
    insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,
      execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,
      completion_operation_id,event_session_id,actor_user_id,recorded_at,creation_xid)
    select ${q(shopId)}::uuid,pg_catalog.gen_random_uuid(),c.authorization_id,c.sale_id,c.amendment_id,a.id,'cash',
      a.execution_session_id,'executed',1200,1200,0,'till',c.completion_operation_id,c.event_session_id,
      c.actor_user_id,clock_timestamp(),pg_catalog.pg_current_xact_id()
    from private.sale_refund_completions c join private.sale_refund_attempts a
      on a.shop_id=c.shop_id and a.authorization_id=c.authorization_id and a.id=${q(foreignRefundAttemptId)}::uuid
    where c.shop_id=${q(foreignShopId)}::uuid and c.authorization_id=${q(foreignRefundAuthorizationId)}::uuid;
    raise exception 'SCH5_FOREIGN_LEG_ACCEPTED' using errcode='P0001';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_constraint=constraint_name,failure_message=message_text;
    if failure_state<>'23503' or failure_constraint<>'sale_refund_payouts_shop_id_authorization_id_sale_id_metho_fkey' then
      raise exception 'SCH5_CROSS_SHOP_LEG_WRONG_REJECTION:%:%:%',failure_state,failure_constraint,failure_message using errcode='P0001';
    end if;
  end;
  select count(*) into after_count from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid;
  if after_count<>before_count then raise exception 'SCH5_CROSS_SHOP_LEG_CHANGED_PAYOUTS' using errcode='P0001'; end if;
end
$sch5_leg$;
alter table private.sale_refund_payouts add constraint sale_refund_payouts_shop_id_authorization_id_amendment_id__fkey
  foreign key(shop_id,authorization_id,amendment_id,sale_id,completion_operation_id,event_session_id,creation_xid)
  references private.sale_refund_completions(shop_id,authorization_id,amendment_id,sale_id,completion_operation_id,event_session_id,creation_xid) on delete restrict;
alter table private.sale_refund_payouts add constraint sale_refund_payouts_shop_id_attempt_id_authorization_id_sa_fkey
  foreign key(shop_id,attempt_id,authorization_id,sale_id,method,amount_cents,execution_session_id,attempt_outcome)
  references private.sale_refund_attempts(shop_id,id,authorization_id,sale_id,method,amount_cents,execution_session_id,outcome) on delete restrict;
alter table private.sale_refund_payouts enable trigger sale_refund_payouts_write_guard;
commit;`);
assert.equal(
  refundFactSnapshot(shopId),
  sch5LegFactsBefore,
  'SCH-5 cross-shop leg rejection leaves every target-shop financial and lifecycle fact unchanged',
);
securityMatrixResults.push('SCH-5-CROSS-SHOP-COMPLETION:PASS', 'SCH-5-CROSS-SHOP-LEG:PASS');

const immutableCashSale = await cashSale();
const immutableCashAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: immutableCashSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: immutableCashSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'same_transaction_finalization_immutability',
  }),
});
const immutableCashAuthorizationId = immutableCashAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const immutableCashNotExecutedStart = await mustRpc(owner.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.attempt_start', {
    authorizationId: immutableCashAuthorizationId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
const immutableCashNotExecutedAttemptId = immutableCashNotExecutedStart.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(owner, ownerDevice, 'sale.refund.attempt_report', {
        attemptId: immutableCashNotExecutedAttemptId,
        outcome: 'not_executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
  'SCH-10 fixture records a durable NOT_EXECUTED attempt before retry',
);
const immutableCashAttempt = await mustRpc(owner.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.attempt_start', {
    authorizationId: immutableCashAuthorizationId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
const immutableCashAttemptId = immutableCashAttempt.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(owner, ownerDevice, 'sale.refund.attempt_report', {
        attemptId: immutableCashAttemptId,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
const immutableCashFinalizeEnvelope = envelope(owner, ownerDevice, 'sale.refund.finalize', {
  authorizationId: immutableCashAuthorizationId,
});
const payoutPhaseGuardProbe = `do $imm1$
declare failure text;
begin
  begin
    insert into private.sale_refund_payouts
    select shop_id,gen_random_uuid(),authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,
      attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,
      event_session_id,actor_user_id,recorded_at,creation_xid
      from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid;
    raise exception 'IMM1_MUTATION_ACCEPTED';
  exception when others then
    get stacked diagnostics failure=message_text;
    if failure='IMM1_MUTATION_ACCEPTED' or failure not like '%refund financial child requires an open canonical phase%' then
      raise exception 'IMM1_UNEXPECTED_REJECTION: %',failure;
    end if;
  end;
end
$imm1$;`;
const cashMovementPhaseGuardProbe = `do $imm7$
declare failure text;
begin
  begin
    insert into public.cash_movements
      (id,shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,
       sale_refund_payout_id,sale_refund_payout_method)
    select gen_random_uuid(),shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,
      sale_refund_payout_id,sale_refund_payout_method
      from public.cash_movements where shop_id=${q(shopId)}::uuid and movement_type='cash_refund'
       and sale_refund_payout_id in (select id from private.sale_refund_payouts
         where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid);
    raise exception 'IMM7_MUTATION_ACCEPTED';
  exception when others then
    get stacked diagnostics failure=message_text;
    if failure='IMM7_MUTATION_ACCEPTED' or (failure not like '%cash refund requires canonical open payout phase%'
        and failure not like '%cash refund movement lacks completed payout phase%'
        and failure not like '%cash fact requires trusted operation execution%'
        and failure not like '%correction movement requires trusted operation execution%') then
      raise exception 'IMM7_UNEXPECTED_REJECTION: %',failure;
    end if;
  end;
end
$imm7$;`;
const imm11PhaseAttack = `create function private.refund_imm11_phase_attack()
returns trigger language plpgsql security definer set search_path=''
as $imm11$
declare attempt_row private.sale_refund_attempts; report_row private.sale_refund_attempt_reports;
  failure_state text; failure_message text;
begin
  select a.* into attempt_row from private.sale_refund_attempts a
    where a.shop_id=new.shop_id and a.authorization_id=new.authorization_id limit 1;
  perform set_config('avyl.refund_attempt_write',new.shop_id::text||':'||new.authorization_id::text||':'||
    attempt_row.start_operation_id::text||':'||pg_catalog.pg_current_xact_id()::text,true);
  begin
    insert into private.sale_refund_attempts(shop_id,id,authorization_id,sale_id,method,amount_cents,start_operation_id,
      execution_session_id,started_by,started_role,authority_basis,started_at,outcome,resolved_report_seq,creation_xid)
    values(new.shop_id,pg_catalog.gen_random_uuid(),attempt_row.authorization_id,attempt_row.sale_id,attempt_row.method,
      attempt_row.amount_cents,attempt_row.start_operation_id,attempt_row.execution_session_id,attempt_row.started_by,
      attempt_row.started_role,attempt_row.authority_basis,clock_timestamp(),'unresolved',null,pg_catalog.pg_current_xact_id());
    raise exception 'IMM11_ATTEMPT_INSERT_ACCEPTED';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>'23514' or failure_message<>'refund_state_invalid' then
      raise exception 'IMM11_ATTEMPT_PHASE_GUARD_MISSING:%:%',failure_state,failure_message using errcode='P0001';
    end if;
  end;
  perform set_config('test.refund_imm11_attempt','PASS',true);
  select r.* into report_row from private.sale_refund_attempt_reports r
    where r.shop_id=new.shop_id and r.authorization_id=new.authorization_id limit 1;
  perform set_config('avyl.refund_report_write',new.shop_id::text||':'||report_row.attempt_id::text||':'||
    report_row.operation_id::text||':'||pg_catalog.pg_current_xact_id()::text,true);
  begin
    insert into private.sale_refund_attempt_reports(shop_id,attempt_id,authorization_id,sale_id,seq,reported_outcome,
      operation_id,report_session_id,reporter_user_id,reporter_role,external_reference,recorded_at,creation_xid)
    values(report_row.shop_id,report_row.attempt_id,report_row.authorization_id,report_row.sale_id,report_row.seq+1,
      report_row.reported_outcome,report_row.operation_id,report_row.report_session_id,report_row.reporter_user_id,
      report_row.reporter_role,report_row.external_reference,clock_timestamp(),pg_catalog.pg_current_xact_id());
    raise exception 'IMM11_REPORT_INSERT_ACCEPTED';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>'23514' or failure_message<>'refund_state_invalid' then
      raise exception 'IMM11_REPORT_PHASE_GUARD_MISSING:%:%',failure_state,failure_message using errcode='P0001';
    end if;
  end;
  perform set_config('test.refund_imm11_report','PASS',true);
  return null;
end
$imm11$;
create function private.refund_matrix_expect_rejection(case_name text,expected_state text,expected_constraint text,attack_sql text)
returns void language plpgsql security definer set search_path=''
as $matrix$
declare failure_state text; failure_message text; failure_constraint text;
begin
  begin
    execute attack_sql;
    raise exception 'MATRIX_MUTATION_ACCEPTED' using errcode='P0001';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text,failure_constraint=constraint_name;
    if failure_state is distinct from expected_state or failure_constraint is distinct from expected_constraint then
      raise exception 'MATRIX_WRONG_REJECTION:%:%:%:%',case_name,failure_state,failure_constraint,failure_message using errcode='P0001';
    end if;
  end;
  perform set_config('test.refund.'||case_name,'PASS',true);
end
$matrix$;
create function private.refund_sch5_sch10_f4_attack()
returns trigger language plpgsql security definer set search_path=''
as $sch$
declare leg record; attempt_row private.sale_refund_attempts; failed_attempt private.sale_refund_attempts;
  auth_row private.sale_refund_authorizations; foreign_completion private.sale_refund_completions;
begin
  perform set_config('avyl.refund_completion_write',new.shop_id::text||':'||new.authorization_id::text||':'||
    new.completion_operation_id::text||':'||pg_catalog.pg_current_xact_id()::text,true);
  perform private.refund_matrix_expect_rejection('imm5_duplicate_completion','23505','sale_refund_completions_pkey',
    pg_catalog.format('insert into private.sale_refund_completions(shop_id,authorization_id,sale_id,amendment_id,amendment_kind,completion_operation_id,event_session_id,actor_user_id,actor_role,completion_path,recorded_at,creation_xid) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
      new.shop_id,new.authorization_id,new.sale_id,new.amendment_id,new.amendment_kind,new.completion_operation_id,
      new.event_session_id,new.actor_user_id,new.actor_role,new.completion_path,new.recorded_at,pg_catalog.pg_current_xact_id()));
  select * into leg from private.sale_refund_authorization_legs l
    where l.shop_id=new.shop_id and l.authorization_id=new.authorization_id and l.method='cash';
  select * into attempt_row from private.sale_refund_attempts a
    where a.shop_id=new.shop_id and a.authorization_id=new.authorization_id and a.method='cash' and a.outcome='executed';
  select * into foreign_completion from private.sale_refund_completions c
    where c.shop_id=${q(foreignShopId)}::uuid and c.authorization_id=${q(foreignRefundAuthorizationId)}::uuid;
  select * into failed_attempt from private.sale_refund_attempts a
    where a.shop_id=new.shop_id and a.authorization_id=new.authorization_id and a.method='cash' and a.outcome='not_executed';
  perform set_config('avyl.refund_payout_write',new.shop_id::text||':'||new.authorization_id::text||':'||
    new.completion_operation_id::text||':'||pg_catalog.pg_current_xact_id()::text,true);
  perform private.refund_matrix_expect_rejection('sch5','23503','sale_refund_payouts_shop_id_attempt_id_authorization_id_sa_fkey',
    pg_catalog.format('insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,event_session_id,actor_user_id,recorded_at,creation_xid) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
      new.shop_id,pg_catalog.gen_random_uuid(),new.authorization_id,new.sale_id,new.amendment_id,${q(foreignRefundAttemptId)},
      'cash',new.event_session_id,'executed',leg.amount_cents,leg.tender_reversal_cents,leg.reimbursement_cents,'till',
      new.completion_operation_id,new.event_session_id,new.actor_user_id,clock_timestamp(),pg_catalog.pg_current_xact_id()));
  perform private.refund_matrix_expect_rejection('sch6','23503','sale_refund_payouts_shop_id_authorization_id_sale_id_metho_fkey',
    pg_catalog.format('insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,event_session_id,actor_user_id,recorded_at,creation_xid) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
      new.shop_id,pg_catalog.gen_random_uuid(),new.authorization_id,${q(saleId)},new.amendment_id,attempt_row.id,
      'cash',new.event_session_id,'executed',leg.amount_cents,leg.tender_reversal_cents,leg.reimbursement_cents,'till',
      new.completion_operation_id,new.event_session_id,new.actor_user_id,clock_timestamp(),pg_catalog.pg_current_xact_id()));
  perform private.refund_matrix_expect_rejection('sch8','23503','sale_refund_payouts_shop_id_attempt_id_authorization_id_sa_fkey',
    pg_catalog.format('insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,event_session_id,actor_user_id,recorded_at,creation_xid) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
      new.shop_id,pg_catalog.gen_random_uuid(),new.authorization_id,new.sale_id,new.amendment_id,${q(foreignRefundAttemptId)},
      'cash',new.event_session_id,'executed',leg.amount_cents,leg.tender_reversal_cents,leg.reimbursement_cents,'till',
      new.completion_operation_id,new.event_session_id,new.actor_user_id,clock_timestamp(),pg_catalog.pg_current_xact_id()));
  perform private.refund_matrix_expect_rejection('sch9','23514','sale_refund_payouts_check',
    pg_catalog.format('insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,event_session_id,actor_user_id,recorded_at,creation_xid) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
      new.shop_id,pg_catalog.gen_random_uuid(),new.authorization_id,new.sale_id,new.amendment_id,attempt_row.id,
      'cash',new.event_session_id,'executed',leg.amount_cents+1,leg.tender_reversal_cents,leg.reimbursement_cents,'till',
      new.completion_operation_id,new.event_session_id,new.actor_user_id,clock_timestamp(),pg_catalog.pg_current_xact_id()));
  perform private.refund_matrix_expect_rejection('sch9_split','23503','sale_refund_payouts_shop_id_authorization_id_sale_id_metho_fkey',
    pg_catalog.format('insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,event_session_id,actor_user_id,recorded_at,creation_xid) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
      new.shop_id,pg_catalog.gen_random_uuid(),new.authorization_id,new.sale_id,new.amendment_id,attempt_row.id,
      'cash',new.event_session_id,'executed',greatest(1,leg.amount_cents/2),greatest(1,leg.tender_reversal_cents/2),
      leg.reimbursement_cents/2,'till',new.completion_operation_id,new.event_session_id,new.actor_user_id,
      clock_timestamp(),pg_catalog.pg_current_xact_id()));
  perform private.refund_matrix_expect_rejection('sch10','23514','sale_refund_payouts_attempt_outcome_check',
    pg_catalog.format('insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,event_session_id,actor_user_id,recorded_at,creation_xid) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
      new.shop_id,pg_catalog.gen_random_uuid(),new.authorization_id,new.sale_id,new.amendment_id,attempt_row.id,
      'cash',new.event_session_id,'unresolved',leg.amount_cents,leg.tender_reversal_cents,leg.reimbursement_cents,'till',
      new.completion_operation_id,new.event_session_id,new.actor_user_id,clock_timestamp(),pg_catalog.pg_current_xact_id()));
  perform private.refund_matrix_expect_rejection('sch10_not_executed','23514','sale_refund_payouts_attempt_outcome_check',
    pg_catalog.format('insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,event_session_id,actor_user_id,recorded_at,creation_xid) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
      new.shop_id,pg_catalog.gen_random_uuid(),new.authorization_id,new.sale_id,new.amendment_id,failed_attempt.id,
      'cash',new.event_session_id,'not_executed',leg.amount_cents,leg.tender_reversal_cents,leg.reimbursement_cents,'till',
      new.completion_operation_id,new.event_session_id,new.actor_user_id,clock_timestamp(),pg_catalog.pg_current_xact_id()));
  select * into auth_row from private.sale_refund_authorizations a
    where a.shop_id=new.shop_id and a.id=new.authorization_id;
  perform set_config('avyl.refund_transition_operation',new.completion_operation_id::text,true);
  perform set_config('avyl.refund_transition_write',new.shop_id::text||':'||new.authorization_id::text||':'||new.completion_operation_id::text,true);
  perform private.refund_matrix_expect_rejection('sch14','23514','sale_refund_authorization_transitions_check1',
    pg_catalog.format('insert into private.sale_refund_authorization_transitions(shop_id,authorization_id,sale_id,seq,from_state,to_state,operation_id,session_id,actor_user_id,actor_role,reason_code,recorded_at,creation_xid) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
      new.shop_id,new.authorization_id,new.sale_id,auth_row.state_seq+1,'executed','authorized',new.completion_operation_id,
      new.event_session_id,new.actor_user_id,new.actor_role,'illegal_edge_probe',clock_timestamp(),pg_catalog.pg_current_xact_id()));
  perform set_config('avyl.cash_write',new.shop_id::text||':'||new.completion_operation_id::text,true);
  perform private.refund_matrix_expect_rejection('sch15','23514','',
    pg_catalog.format('insert into public.cash_movements(id,shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_refund_payout_id,sale_refund_payout_method) select pg_catalog.gen_random_uuid(),p.shop_id,%L,%L,%L,''cash_refund'',p.amount_cents,''out'',p.id,''card'' from private.sale_refund_payouts p where p.shop_id=%L and p.authorization_id=%L and p.method=''cash'' limit 1',
      new.completion_operation_id,new.event_session_id,new.actor_user_id,new.shop_id,${q(authorizationId)}));
  return null;
end
$sch$;
create trigger refund_sch5_sch10_test_completion_attack after insert on private.sale_refund_completions
for each row execute function private.refund_sch5_sch10_f4_attack();
create function private.refund_imm6_duplicate_payout()
returns trigger language plpgsql security definer set search_path=''
as $imm6$
declare duplicate_row private.sale_refund_payouts; statement text;
begin
  duplicate_row:=new; duplicate_row.id:=pg_catalog.gen_random_uuid();
  statement:=pg_catalog.format('insert into private.sale_refund_payouts select (%L::private.sale_refund_payouts).*',duplicate_row::text);
  perform private.refund_matrix_expect_rejection('imm6','23505','sale_refund_payouts_shop_id_attempt_id_key',statement);
  return null;
end
$imm6$;
create trigger refund_imm6_test_duplicate_payout after insert on private.sale_refund_payouts
for each row execute function private.refund_imm6_duplicate_payout();
create function private.refund_imm7_duplicate_cash_movement()
returns trigger language plpgsql security definer set search_path=''
as $imm7$
declare statement text;
begin
  if new.movement_type<>'cash_refund' then return null; end if;
  statement:=pg_catalog.format('insert into public.cash_movements(id,shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_refund_payout_id,sale_refund_payout_method,recorded_at) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)',
    pg_catalog.gen_random_uuid(),new.shop_id,new.operation_id,new.shop_session_id,new.actor_user_id,new.movement_type,
    new.amount_cents,new.direction,new.sale_refund_payout_id,new.sale_refund_payout_method,new.recorded_at);
  perform private.refund_matrix_expect_rejection('imm7','23505','cash_movement_refund_payout_uidx',statement);
  return null;
end
$imm7$;
create trigger refund_imm7_test_duplicate_cash_movement after insert on public.cash_movements
for each row execute function private.refund_imm7_duplicate_cash_movement();
create trigger refund_imm11_test_phase_attack after insert on private.sale_refund_finalization_phases
for each row execute function private.refund_imm11_phase_attack();
`;
const imm11FinalizeOutput = sql(`begin;
${imm11PhaseAttack}
select set_config('request.jwt.claim.sub',${q(owner.id)},true);
do $imm11_mutation$
declare source text; needle text; mutated text; failure_state text; failure_message text;
begin
  source:=pg_catalog.pg_get_functiondef('private.guard_refund_attempt_write()'::regprocedure);
  needle:=$needle$    if exists(select 1 from private.sale_refund_finalization_phases p
        where p.shop_id=new.shop_id and p.authorization_id=new.authorization_id and p.phase='open') then
      raise exception 'refund_state_invalid' using errcode='23514';
    end if;
$needle$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'IMM11_MUTATION_ANCHOR_MISSING'; end if;
  mutated:=pg_catalog.replace(source,needle,'');
  execute mutated;
  begin
    perform public.sale_refund_finalize(${q(JSON.stringify(immutableCashFinalizeEnvelope))}::jsonb);
    raise exception 'IMM11_MUTATION_SURVIVED';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>'P0001' or failure_message not like 'IMM11_ATTEMPT_PHASE_GUARD_MISSING:42501:%' then
      raise exception 'IMM11_MUTATION_NOT_DISCRIMINATED:%:%',failure_state,failure_message;
    end if;
  end;
  execute source;
  perform set_config('test.refund_imm11_mutation','PASS',true);
end
$imm11_mutation$;
select public.sale_refund_finalize(${q(JSON.stringify(immutableCashFinalizeEnvelope))}::jsonb);
drop trigger refund_imm11_test_phase_attack on private.sale_refund_finalization_phases;
drop trigger refund_sch5_sch10_test_completion_attack on private.sale_refund_completions;
drop trigger refund_imm6_test_duplicate_payout on private.sale_refund_payouts;
drop trigger refund_imm7_test_duplicate_cash_movement on public.cash_movements;
drop function private.refund_imm11_phase_attack();
drop function private.refund_sch5_sch10_f4_attack();
drop function private.refund_imm6_duplicate_payout();
drop function private.refund_imm7_duplicate_cash_movement();
drop function private.refund_matrix_expect_rejection(text,text,text,text);
select current_setting('test.refund_imm11_attempt')||':'||current_setting('test.refund_imm11_report')||':'||current_setting('test.refund_imm11_mutation')||':'||
  current_setting('test.refund.imm5_duplicate_completion')||':'||
  current_setting('test.refund.sch5')||':'||current_setting('test.refund.sch6')||':'||current_setting('test.refund.sch8')||':'||
  current_setting('test.refund.sch9')||':'||current_setting('test.refund.sch9_split')||':'||
  current_setting('test.refund.sch10')||':'||current_setting('test.refund.sch10_not_executed')||':'||current_setting('test.refund.sch14')||':'||
  current_setting('test.refund.sch15')||':'||current_setting('test.refund.imm6')||':'||current_setting('test.refund.imm7');
set constraints all immediate;
${payoutPhaseGuardProbe}
alter table public.cash_movements disable trigger cash_movements_correction_source_guard;
${cashMovementPhaseGuardProbe}
alter table public.cash_movements enable trigger cash_movements_correction_source_guard;
commit;`);
assert.match(
  imm11FinalizeOutput,
  /PASS:PASS:PASS:PASS:PASS:PASS:PASS:PASS:PASS:PASS:PASS:PASS:PASS:PASS:PASS/,
  'IMM-5/11 and SCH-5/6/8/9/10/14/15 reject F3/F4 attacks at their intended constraints, including split-leg amount and NOT_EXECUTED payout references; IMM-6/7 reject duplicate payout and cash movement, and the attempt-guard mutation is discriminated and restored',
);
securityMatrixResults.push(
  'SCH-5:PASS',
  'SCH-6:PASS',
  'SCH-8:PASS',
  'SCH-9:PASS',
  'SCH-9-split:PASS',
  'SCH-10:PASS',
  'SCH-10-NOT_EXECUTED:PASS',
  'SCH-14:PASS',
  'SCH-15:PASS',
);
immutabilityMatrixResults.push('IMM-5:PASS', 'IMM-6:PASS', 'IMM-7:PASS', 'IMM-11:PASS');
sql(`begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(owner.id)},true);
select public.sale_refund_finalize(${q(JSON.stringify(immutableCashFinalizeEnvelope))}::jsonb);
reset role;
set constraints all immediate;
${payoutPhaseGuardProbe}
alter table public.cash_movements disable trigger cash_movements_correction_source_guard;
${cashMovementPhaseGuardProbe}
alter table public.cash_movements enable trigger cash_movements_correction_source_guard;
commit;`);
sql(payoutPhaseGuardProbe);
sql(cashMovementPhaseGuardProbe);
assert.equal(
  sql(`select concat_ws(':',
  (select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid),
  (select count(*) from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid),
  (select count(*) from public.cash_movements where shop_id=${q(shopId)}::uuid and sale_refund_payout_id in
    (select id from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid)),
  (select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(immutableCashSale.saleId)}::uuid and amendment_kind='refund'))`),
  '1:1:1:1',
  'IMM-1, IMM-3 and IMM-7 reject same-transaction and later-transaction duplicate economic children without changing finalisation facts',
);
const imm6MutationSale = await cashSale();
const imm6MutationAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: imm6MutationSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: imm6MutationSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'imm6_unique_mutation',
  }),
});
const imm6MutationAuthorizationId = imm6MutationAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const imm6MutationAttempt = await mustRpc(owner.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.attempt_start', {
    authorizationId: imm6MutationAuthorizationId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(owner, ownerDevice, 'sale.refund.attempt_report', {
        attemptId: imm6MutationAttempt.metadata.entity_refs.find(
          (ref) => ref.type === 'refund_attempt',
        )?.id,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
const imm6MutationFinalize = envelope(owner, ownerDevice, 'sale.refund.finalize', {
  authorizationId: imm6MutationAuthorizationId,
});
const imm6MutationFactsBefore = refundFactSnapshot(shopId);
const imm6UniqueMutation = sql(`begin;
alter table private.sale_refund_payouts drop constraint sale_refund_payouts_shop_id_attempt_id_key;
alter table private.sale_refund_payouts drop constraint sale_refund_payouts_shop_id_authorization_id_method_key;
create function private.refund_imm6_mutated_uniqueness()
returns trigger language plpgsql security definer set search_path=''
as $imm6mut$
declare duplicate_row private.sale_refund_payouts;
begin
  if pg_catalog.pg_trigger_depth()>1 then return null; end if;
  duplicate_row:=new; duplicate_row.id:=pg_catalog.gen_random_uuid();
  insert into private.sale_refund_payouts(shop_id,id,authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,
    attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,event_session_id,
    actor_user_id,recorded_at,creation_xid)
  values(duplicate_row.shop_id,duplicate_row.id,duplicate_row.authorization_id,duplicate_row.sale_id,duplicate_row.amendment_id,
    duplicate_row.attempt_id,duplicate_row.method,duplicate_row.execution_session_id,duplicate_row.attempt_outcome,
    duplicate_row.amount_cents,duplicate_row.tender_reversal_cents,duplicate_row.reimbursement_cents,duplicate_row.custody_state,
    duplicate_row.completion_operation_id,duplicate_row.event_session_id,duplicate_row.actor_user_id,duplicate_row.recorded_at,
    duplicate_row.creation_xid);
  return null;
end
$imm6mut$;
create trigger refund_imm6_mutated_uniqueness after insert on private.sale_refund_payouts
for each row execute function private.refund_imm6_mutated_uniqueness();
select set_config('request.jwt.claim.sub',${q(owner.id)},true);
do $imm6_probe$
declare failure_state text; failure_message text;
begin
  begin
    perform public.sale_refund_finalize(${q(JSON.stringify(imm6MutationFinalize))}::jsonb);
    set constraints all immediate;
    raise exception 'IMM6_UNIQUE_MUTATION_SURVIVED';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>'23514' or failure_message<>'refund_payout_cardinality_mismatch' then
      raise exception 'IMM6_UNIQUE_MUTATION_NOT_DISCRIMINATED:%:%',failure_state,failure_message;
    end if;
  end;
  perform set_config('test.refund.imm6_unique_mutation','PASS',true);
end
$imm6_probe$;
select current_setting('test.refund.imm6_unique_mutation');
rollback;`);
assert.equal(
  imm6UniqueMutation.trim().split('\n').at(-1),
  'PASS',
  'IMM-6 dropping both payout unique keys is detected by the phase cardinality assertion; DDL and duplicate roll back',
);
assert.equal(
  refundFactSnapshot(shopId),
  imm6MutationFactsBefore,
  'IMM-6 mutation rollback preserves canonical refund facts',
);
assert.equal(
  sql(`select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid
  and id=${q(imm6MutationAuthorizationId)}::uuid`),
  'executed',
  'IMM-6 mutant finalization leaves the authorization recoverably executed',
);
immutabilityMatrixResults.push('IMM-6-MUTATION:PASS');
assert.equal(
  (await mustRpc(owner.token, 'sale_refund_finalize', { p_envelope: imm6MutationFinalize })).code,
  'refund_completed',
  'IMM-6 recovery finalizes the original executed leg once after restoring the unique keys',
);
const imm7MutationSale = await cashSale();
const imm7MutationAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: imm7MutationSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: imm7MutationSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'imm7_unique_mutation',
  }),
});
const imm7MutationAuthorizationId = imm7MutationAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const imm7MutationAttempt = await mustRpc(owner.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.attempt_start', {
    authorizationId: imm7MutationAuthorizationId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(owner, ownerDevice, 'sale.refund.attempt_report', {
        attemptId: imm7MutationAttempt.metadata.entity_refs.find(
          (ref) => ref.type === 'refund_attempt',
        )?.id,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
const imm7MutationFinalize = envelope(owner, ownerDevice, 'sale.refund.finalize', {
  authorizationId: imm7MutationAuthorizationId,
});
const imm7MutationFactsBefore = refundFactSnapshot(shopId);
const imm7UniqueMutation = sql(`begin;
drop index public.cash_movement_refund_payout_uidx;
create function private.refund_imm7_mutated_uniqueness()
returns trigger language plpgsql security definer set search_path=''
as $imm7mut$
begin
  if new.movement_type<>'cash_refund' or pg_catalog.pg_trigger_depth()>1 then return null; end if;
  insert into public.cash_movements(id,shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,
    sale_refund_payout_id,sale_refund_payout_method,recorded_at)
  values(pg_catalog.gen_random_uuid(),new.shop_id,new.operation_id,new.shop_session_id,new.actor_user_id,new.movement_type,
    new.amount_cents,new.direction,new.sale_refund_payout_id,new.sale_refund_payout_method,new.recorded_at);
  return null;
end
$imm7mut$;
create trigger refund_imm7_mutated_uniqueness after insert on public.cash_movements
for each row execute function private.refund_imm7_mutated_uniqueness();
select set_config('request.jwt.claim.sub',${q(owner.id)},true);
do $imm7_probe$
declare failure_state text; failure_message text;
begin
  begin
    perform public.sale_refund_finalize(${q(JSON.stringify(imm7MutationFinalize))}::jsonb);
    set constraints all immediate;
    raise exception 'IMM7_UNIQUE_MUTATION_SURVIVED';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>'23514' or failure_message<>'refund_cash_movement_cardinality_mismatch' then
      raise exception 'IMM7_UNIQUE_MUTATION_NOT_DISCRIMINATED:%:%',failure_state,failure_message;
    end if;
  end;
  perform set_config('test.refund.imm7_unique_mutation','PASS',true);
end
$imm7_probe$;
select current_setting('test.refund.imm7_unique_mutation');
rollback;`);
assert.equal(
  imm7UniqueMutation.trim().split('\n').at(-1),
  'PASS',
  'IMM-7 dropping the cash payout unique index is detected by cash-movement cardinality; DDL and duplicate roll back',
);
assert.equal(
  refundFactSnapshot(shopId),
  imm7MutationFactsBefore,
  'IMM-7 mutation rollback preserves canonical refund facts',
);
assert.equal(
  sql(`select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid
  and id=${q(imm7MutationAuthorizationId)}::uuid`),
  'executed',
  'IMM-7 mutant finalization leaves the authorization recoverably executed',
);
immutabilityMatrixResults.push('IMM-7-MUTATION:PASS');
assert.equal(
  (await mustRpc(owner.token, 'sale_refund_finalize', { p_envelope: imm7MutationFinalize })).code,
  'refund_completed',
  'IMM-7 recovery finalizes the original executed leg once after restoring the unique index',
);
rejectRefundMutation(
  'SCH-11-attempt',
  shopId,
  `insert into private.sale_refund_attempts
  select shop_id,pg_catalog.gen_random_uuid(),authorization_id,sale_id,method,amount_cents,start_operation_id,
    execution_session_id,started_by,started_role,authority_basis,clock_timestamp(),'unresolved',null,pg_catalog.pg_current_xact_id()
    from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund attempt lacks canonical live-leg authority',
);
rejectRefundMutation(
  'SCH-11-report',
  shopId,
  `insert into private.sale_refund_attempt_reports
  select shop_id,attempt_id,authorization_id,sale_id,seq+1,reported_outcome,operation_id,report_session_id,
    reporter_user_id,reporter_role,external_reference,clock_timestamp(),pg_catalog.pg_current_xact_id()
    from private.sale_refund_attempt_reports where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund report lacks unresolved attributable attempt',
);
rejectRefundMutation(
  'SCH-11-transition',
  shopId,
  `insert into private.sale_refund_authorization_transitions
  select shop_id,authorization_id,sale_id,seq+1,to_state,'executing',operation_id,session_id,actor_user_id,actor_role,
    'late_child_probe',clock_timestamp(),pg_catalog.pg_current_xact_id()
    from private.sale_refund_authorization_transitions where shop_id=${q(shopId)}::uuid
      and authorization_id=${q(immutableCashAuthorizationId)}::uuid order by seq desc limit 1;`,
  '42501',
  'refund transition requires claimed canonical operation',
);
rejectRefundMutation(
  'SCH-11-leg',
  shopId,
  `insert into private.sale_refund_authorization_legs
  (shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,creation_xid)
  select shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,pg_catalog.pg_current_xact_id()
    from private.sale_refund_authorization_legs where shop_id=${q(shopId)}::uuid
      and authorization_id=${q(immutableCashAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund plan is sealed or lacks canonical authorisation provenance',
);
rejectRefundMutation(
  'SCH-11-payout',
  shopId,
  `insert into private.sale_refund_payouts
  select shop_id,pg_catalog.gen_random_uuid(),authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,
    attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,
    event_session_id,actor_user_id,recorded_at,pg_catalog.pg_current_xact_id()
    from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid
      and authorization_id=${q(immutableCashAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund financial child requires an open canonical phase',
);
rejectRefundMutation(
  'SCH-11-line',
  shopId,
  `insert into private.sale_refund_authorization_lines
  select shop_id,authorization_id,sale_id,line_number+1,source_type,original_sale_line_id,original_amendment_line_id,
    product_id,product_kind,quantity,planned_value_cents,return_disposition,pg_catalog.pg_current_xact_id()
  from private.sale_refund_authorization_lines where shop_id=${q(shopId)}::uuid
    and authorization_id=${q(immutableCashAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund plan is sealed or lacks canonical authorisation provenance',
);
rejectRefundMutation(
  'SCH-11-credit-binding',
  shopId,
  `insert into private.sale_refund_authorization_credit
  select shop_id,authorization_id,sale_id,customer_id,obligation_id,credit_reversal_cents,pg_catalog.pg_current_xact_id()
  from private.sale_refund_authorization_credit where shop_id=${q(shopId)}::uuid
    and authorization_id=${q(zeroLegAuthorizationId)}::uuid;`,
  '42501',
  'refund plan is sealed or lacks canonical authorisation provenance',
);
rejectRefundMutation(
  'SCH-11-completion',
  shopId,
  `insert into private.sale_refund_completions
  select shop_id,authorization_id,sale_id,amendment_id,amendment_kind,completion_operation_id,event_session_id,
    actor_user_id,actor_role,completion_path,recorded_at,pg_catalog.pg_current_xact_id()
  from private.sale_refund_completions where shop_id=${q(shopId)}::uuid
    and authorization_id=${q(immutableCashAuthorizationId)}::uuid;`,
  '42501',
  'refund financial child requires an open canonical phase',
);
rejectRefundMutation(
  'SCH-11-phase',
  shopId,
  `insert into private.sale_refund_finalization_phases
  select shop_id,authorization_id,sale_id,amendment_id,operation_id,session_id,actor_user_id,actor_role,path,
    'open',clock_timestamp(),null,pg_catalog.pg_current_xact_id()
  from private.sale_refund_finalization_phases where shop_id=${q(shopId)}::uuid
    and authorization_id=${q(immutableCashAuthorizationId)}::uuid;`,
  '42501',
  'refund finalisation phase lacks canonical operation',
);
rejectRefundMutation(
  'SCH-16-amount',
  shopId,
  `update private.sale_refund_authorizations set refund_value_cents=refund_value_cents+1
  where shop_id=${q(shopId)}::uuid and id=${q(immutableCashAuthorizationId)}::uuid;`,
  '23514',
  'refund authorisation plan is immutable',
);
rejectRefundMutation(
  'SCH-16-authorizer',
  shopId,
  `update private.sale_refund_authorizations set authorized_by=pg_catalog.gen_random_uuid()
  where shop_id=${q(shopId)}::uuid and id=${q(immutableCashAuthorizationId)}::uuid;`,
  '23514',
  'refund authorisation plan is immutable',
);
rejectRefundMutation(
  'SCH-16-obligation',
  shopId,
  `update private.sale_refund_authorization_credit set obligation_id=pg_catalog.gen_random_uuid()
  where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid;`,
  '23514',
  'refund plans are immutable',
);
securityMatrixResults.push('SCH-16:PASS');
rejectRefundMutation(
  'IMM-3-attempt-update',
  shopId,
  `update private.sale_refund_attempts set started_at=started_at+interval '1 second'
  where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid;`,
  '42501',
  'refund attempt outcome requires matching report',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-3-report-update',
  shopId,
  `update private.sale_refund_attempt_reports set external_reference='mutated'
  where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid;`,
  '23514',
  'refund attempt reports are immutable',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-3-transition-update',
  shopId,
  `update private.sale_refund_authorization_transitions set reason_code='mutated'
  where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid;`,
  '23514',
  'refund transitions are immutable',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-3-completion-update',
  shopId,
  `update private.sale_refund_completions set completion_path='immediate'
  where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid;`,
  '23514',
  'refund financial facts are immutable',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-3-phase-update',
  shopId,
  `update private.sale_refund_finalization_phases set opened_at=opened_at+interval '1 second'
  where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid;`,
  '42501',
  'refund phase can only be sealed by its terminal transition',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-3-payout-update',
  shopId,
  `update private.sale_refund_payouts set recorded_at=recorded_at+interval '1 second'
  where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid;`,
  '23514',
  'refund financial facts are immutable',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-3-payout',
  shopId,
  `perform set_config('avyl.refund_payout_write',
  ${q(shopId)}||':'||${q(immutableCashAuthorizationId)}||':'||
  (select completion_operation_id::text from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid
    and authorization_id=${q(immutableCashAuthorizationId)}::uuid limit 1)||':'||pg_catalog.pg_current_xact_id()::text,true);
insert into private.sale_refund_payouts
  select shop_id,pg_catalog.gen_random_uuid(),authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,
    attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,
    event_session_id,actor_user_id,recorded_at,pg_catalog.pg_current_xact_id()
    from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund financial child requires an open canonical phase',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-3-cash-movement',
  shopId,
  `perform set_config('avyl.cash_write',${q(shopId)}||':'||
  (select operation_id::text from public.cash_movements where shop_id=${q(shopId)}::uuid and movement_type='cash_refund'
    and sale_refund_payout_id in (select id from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid
      and authorization_id=${q(immutableCashAuthorizationId)}::uuid) limit 1),true);
perform set_config('avyl.operation_claim',${q(shopId)}||':'||(select operation_id::text from public.cash_movements
  where shop_id=${q(shopId)}::uuid and movement_type='cash_refund' and sale_refund_payout_id in
    (select id from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid) limit 1),true);
perform set_config('avyl.operation_execute',${q(shopId)}||':'||(select operation_id::text from public.cash_movements
  where shop_id=${q(shopId)}::uuid and movement_type='cash_refund' and sale_refund_payout_id in
    (select id from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid) limit 1),true);
perform set_config('avyl.inventory_write',${q(shopId)}||':'||(select operation_id::text from public.cash_movements
  where shop_id=${q(shopId)}::uuid and movement_type='cash_refund' and sale_refund_payout_id in
    (select id from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid) limit 1),true);
insert into public.cash_movements(id,shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,
  sale_refund_payout_id,sale_refund_payout_method)
  select pg_catalog.gen_random_uuid(),shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,
    sale_refund_payout_id,sale_refund_payout_method from public.cash_movements where shop_id=${q(shopId)}::uuid
    and movement_type='cash_refund' and sale_refund_payout_id in (select id from private.sale_refund_payouts
      where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid) limit 1;`,
  '23514',
  'cash refund movement lacks completed payout phase',
  immutabilityMatrixResults,
);
const immutableCashReplay = await mustRpc(owner.token, 'sale_refund_finalize', {
  p_envelope: immutableCashFinalizeEnvelope,
});
assert.equal(
  immutableCashReplay.replayed,
  true,
  'IMM-5 replay after closure returns the stored result',
);
immutabilityMatrixResults.push('IMM-3:PASS');
const imm5FactsBeforeMutation = refundFactSnapshot(shopId);
const imm5CompletionGuardBeforeMutation = sql(
  `select pg_catalog.pg_get_functiondef('private.guard_refund_financial_child()'::regprocedure)`,
);
const imm5DroppedUniquenessProbe = sql(`begin;
alter table private.sale_refund_completions drop constraint sale_refund_completions_pkey;
alter table private.sale_refund_completions drop constraint sale_refund_completions_shop_id_amendment_id_key;
alter table private.sale_refund_completions drop constraint sale_refund_completions_shop_id_completion_operation_id_key;
alter table private.sale_refund_completions drop constraint sale_refund_completions_shop_id_authorization_id_amendment__key cascade;
do $imm5_drop_uniqueness$
declare duplicate_count integer;
begin
  execute $mutation$create or replace function private.guard_refund_financial_child()
    returns trigger language plpgsql security definer set search_path=''
    as $body$begin return new; end$body$$mutation$;
  insert into private.sale_refund_completions
    select * from private.sale_refund_completions where shop_id=${q(shopId)}::uuid
      and authorization_id=${q(zeroLegAuthorizationId)}::uuid;
  select count(*) into duplicate_count from private.sale_refund_completions
    where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid;
  if duplicate_count<>2 then raise exception 'IMM5_DROPPED_UNIQUENESS_MUTATION_NOT_DETECTED:%',duplicate_count using errcode='P0001'; end if;
  perform set_config('test.refund.imm5_dropped_uniqueness','PASS',true);
end
$imm5_drop_uniqueness$;
select current_setting('test.refund.imm5_dropped_uniqueness');
rollback;`);
assert.equal(
  imm5DroppedUniquenessProbe.trim().split('\n').at(-1),
  'PASS',
  'IMM-5 dropped-completion-uniqueness mutation permits a duplicate completion and the exact-one test detects it',
);
assert.equal(
  refundFactSnapshot(shopId),
  imm5FactsBeforeMutation,
  'IMM-5 uniqueness mutation transaction rollback restores all canonical facts',
);
assert.equal(
  sql(
    `select pg_catalog.pg_get_functiondef('private.guard_refund_financial_child()'::regprocedure)`,
  ),
  imm5CompletionGuardBeforeMutation,
  'IMM-5 mutation rollback restores the production financial-child guard',
);
assert.equal(
  sql(`select count(*) from pg_catalog.pg_constraint where conrelid='private.sale_refund_completions'::regclass
  and conname in ('sale_refund_completions_pkey','sale_refund_completions_shop_id_amendment_id_key',
    'sale_refund_completions_shop_id_completion_operation_id_key','sale_refund_completions_shop_id_authorization_id_amendment__key')`),
  '4',
  'IMM-5 rollback restores every completion uniqueness constraint and dependent payout FK',
);
assert.equal(
  sql(`select count(*) from pg_catalog.pg_constraint where conrelid='private.sale_refund_payouts'::regclass
  and confrelid='private.sale_refund_completions'::regclass
  and conname='sale_refund_payouts_shop_id_authorization_id_amendment_id__fkey'`),
  '1',
  'IMM-5 rollback restores the payout-to-completion provenance FK cascaded by the uniqueness mutation',
);
immutabilityMatrixResults.push('IMM-5-DROPPED-COMPLETION-UNIQUENESS-MUTATION:PASS');
const completedRefundReduction = sql(`select count(*) from private.credit_obligation_reductions r
  where r.shop_id=${q(shopId)}::uuid and r.sale_id=${q(unpaidCreditSale.saleId)}::uuid
    and r.sale_amendment_id=(select amendment_id from private.sale_refund_completions
      where shop_id=${q(shopId)}::uuid and authorization_id=${q(zeroLegAuthorizationId)}::uuid)`);
assert.equal(
  completedRefundReduction,
  '1',
  'IMM-3 fixture has one canonical completed refund credit reduction',
);
rejectRefundMutation(
  'IMM-3-credit-reduction',
  shopId,
  `perform set_config('avyl.credit_reduction_write',
  ${q(shopId)}||':'||(select r.sale_amendment_id::text from private.credit_obligation_reductions r
    where r.shop_id=${q(shopId)}::uuid and r.sale_id=${q(unpaidCreditSale.saleId)}::uuid limit 1)||':'||
  (select a.operation_id::text from public.sale_amendments a join private.credit_obligation_reductions r
    on r.shop_id=a.shop_id and r.sale_amendment_id=a.id where r.shop_id=${q(shopId)}::uuid
      and r.sale_id=${q(unpaidCreditSale.saleId)}::uuid limit 1)||':'||pg_catalog.pg_current_xact_id()::text,true);
insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents)
  select pg_catalog.gen_random_uuid(),r.shop_id,r.customer_id,r.obligation_id,r.sale_id,r.sale_amendment_id,r.amount_cents
  from private.credit_obligation_reductions r where r.shop_id=${q(shopId)}::uuid and r.sale_id=${q(unpaidCreditSale.saleId)}::uuid limit 1;`,
  '42501',
  'credit reduction requires trusted amendment provenance',
  immutabilityMatrixResults,
);

const uncertainSale = await cashSale();
const uncertainAuthorizationEnvelope = envelope(owner, ownerDevice, 'sale.refund.authorize', {
  saleId: uncertainSale.saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: uncertainSale.saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '1200',
    cardReversalCents: '0',
    creditReversalCents: '0',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'uncertain_cash_test',
});
const uncertainAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: uncertainAuthorizationEnvelope,
});
const uncertainAuthorizationId = uncertainAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
assert.equal(uncertainAuthorization.code, 'refund_authorized');
const uncertainAuthorizationReplay = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: uncertainAuthorizationEnvelope,
});
assert.equal(
  uncertainAuthorizationReplay.replayed,
  true,
  'same-ID authorization replay returns the accepted plan without duplicating it',
);
const authorizationConflict = await rpc(owner.token, 'sale_refund_authorize', {
  p_envelope: {
    ...uncertainAuthorizationEnvelope,
    payload: { ...uncertainAuthorizationEnvelope.payload, reasonCode: 'changed_reason' },
  },
});
assert.deepEqual(
  authorizationConflict.body,
  {
    kind: 'conflict',
    operationId: uncertainAuthorizationEnvelope.operationId,
    code: 'operation_id_conflict',
  },
  'same operation ID with changed authorization payload is a canonical conflict',
);
const uncertainStartEnvelope = envelope(worker, workerDevice, 'sale.refund.attempt_start', {
  authorizationId: uncertainAuthorizationId,
  method: 'cash',
  expectedAmountCents: '1200',
});
const cashCloseGate = refundSessionGate(shopId, sessionId);
let uncertainStartResponse;
let cashCloseBlock;
try {
  const gatePid = await cashCloseGate.ready();
  const attemptStartPromise = rpc(worker.token, 'sale_refund_attempt_start', {
    p_envelope: uncertainStartEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_attempt_start').length >= 1,
    'cash attempt start to wait on the held session row',
  );
  const closePromise = rpc(owner.token, 'begin_shop_closing', { p_session_id: sessionId });
  await waitFor(
    () => refundWaiterSnapshot('begin_shop_closing').length >= 1,
    'session closing to wait behind the held cash attempt session lock',
  );
  const attemptWaiters = refundWaiterSnapshot('sale_refund_attempt_start');
  const closeWaiters = refundWaiterSnapshot('begin_shop_closing');
  assert.ok(
    closeWaiters.some(
      (waiter) =>
        waiter.blockers.includes(gatePid) ||
        attemptWaiters.some(
          (attemptWaiter) =>
            waiter.blockers.includes(attemptWaiter.pid) && attemptWaiter.blockers.includes(gatePid),
        ),
    ),
    'pg_blocking_pids confirms the close-to-attempt-to-session-gate wait chain',
  );
  await cashCloseGate.release();
  [uncertainStartResponse, cashCloseBlock] = await Promise.all([attemptStartPromise, closePromise]);
} finally {
  cashCloseGate.close();
}
assert.equal(
  uncertainStartResponse.response.status,
  200,
  JSON.stringify(uncertainStartResponse.body),
);
const uncertainStart = Array.isArray(uncertainStartResponse.body)
  ? uncertainStartResponse.body[0]
  : uncertainStartResponse.body;
assert.equal(uncertainStart.code, 'refund_attempt_started');
const uncertainAttemptId = uncertainStart.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.notEqual(
  cashCloseBlock.response.status,
  200,
  'unresolved cash attempt blocks canonical session closing',
);
assert.match(JSON.stringify(cashCloseBlock.body), /refund_cash_payout_unresolved/);
assert.equal(
  sql(
    `select state from public.shop_sessions where shop_id=${q(shopId)}::uuid and id=${q(sessionId)}::uuid`,
  ),
  'active',
);
const uncertainStartReplay = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: uncertainStartEnvelope,
});
assert.equal(
  uncertainStartReplay.replayed,
  true,
  'same-ID attempt start replay preserves one live physical attempt',
);
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_start', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
        authorizationId: uncertainAuthorizationId,
        method: 'cash',
        expectedAmountCents: '1200',
      }),
    })
  ).code,
  'refund_attempt_active',
  'a second live attempt cannot sanction a duplicate cash payout',
);
const uncertainReportEnvelope = envelope(worker, workerDevice, 'sale.refund.attempt_report', {
  attemptId: uncertainAttemptId,
  outcome: 'uncertain',
});
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: uncertainReportEnvelope,
    })
  ).code,
  'refund_attempt_reported',
);
const uncertainReportReplay = await mustRpc(worker.token, 'sale_refund_attempt_report', {
  p_envelope: uncertainReportEnvelope,
});
assert.equal(
  uncertainReportReplay.replayed,
  true,
  'same-ID uncertainty report replay adds no report fact',
);
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_finalize', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.finalize', {
        authorizationId: uncertainAuthorizationId,
      }),
    })
  ).code,
  'refund_execution_incomplete',
  'uncertainty remains durable and cannot finalize',
);
const cancelUnresolvedEnvelope = envelope(owner, ownerDevice, 'sale.refund.cancel', {
  authorizationId: uncertainAuthorizationId,
  reasonCode: 'attempt_unresolved',
});
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_cancel', {
      p_envelope: cancelUnresolvedEnvelope,
    })
  ).code,
  'refund_execution_in_progress',
  'an unresolved physical action cannot be silently cancelled',
);
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
        attemptId: uncertainAttemptId,
        outcome: 'not_executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
const cancelConfirmedFailureEnvelope = envelope(owner, ownerDevice, 'sale.refund.cancel', {
  authorizationId: uncertainAuthorizationId,
  reasonCode: 'operator_cancelled',
});
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_cancel', {
      p_envelope: cancelConfirmedFailureEnvelope,
    })
  ).code,
  'refund_cancelled',
  'an authorisation with only confirmed not-executed attempts can be cancelled',
);
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_cancel', {
      p_envelope: cancelConfirmedFailureEnvelope,
    })
  ).replayed,
  true,
  'same-ID cancel replay returns the canonical terminal result',
);
const cancelledFacts = JSON.parse(
  sql(`select jsonb_build_object(
  'state',(select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(uncertainAuthorizationId)}::uuid),
  'attempt',(select outcome from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and id=${q(uncertainAttemptId)}::uuid),
  'completions',(select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(uncertainAuthorizationId)}::uuid),
  'payouts',(select count(*) from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(uncertainAuthorizationId)}::uuid),
  'amendments',(select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(uncertainSale.saleId)}::uuid and amendment_kind='refund')
)::text`),
);
assert.deepEqual(
  cancelledFacts,
  { state: 'cancelled', attempt: 'not_executed', completions: 0, payouts: 0, amendments: 0 },
  'failed attempt and cancellation leave no financial facts',
);

const cancelledPlanSale = await cashSale();
const cancelledPlanAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: cancelledPlanSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: cancelledPlanSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'cancelled_plan_immutability',
  }),
});
assert.equal(cancelledPlanAuthorization.code, 'refund_authorized');
const cancelledPlanAuthorizationId = cancelledPlanAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const sameTransactionCancelEnvelope = envelope(owner, ownerDevice, 'sale.refund.cancel', {
  authorizationId: cancelledPlanAuthorizationId,
  reasonCode: 'cancelled_plan_immutability',
});
const sameTransactionCancelState = sql(`begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(owner.id)},true);
select public.sale_refund_cancel(${q(JSON.stringify(sameTransactionCancelEnvelope))}::jsonb);
reset role;
${sealedPlanInsertProbe(q(cancelledPlanAuthorizationId))}
commit;
select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(cancelledPlanAuthorizationId)}::uuid`);
assert.equal(
  sameTransactionCancelState.trim().split('\n').at(-1),
  'cancelled',
  'IMM-4 cancellation commits after rejecting a same-transaction late plan child',
);
expectSealedPlanInsertRejected(cancelledPlanAuthorizationId);
assert.equal(
  sql(`select count(*) from private.sale_refund_authorization_lines where shop_id=${q(shopId)}::uuid
  and authorization_id=${q(cancelledPlanAuthorizationId)}::uuid`),
  '1',
  'IMM-4 rejects same-transaction and later-transaction plan-child insertion after cancellation',
);
rejectRefundMutation(
  'IMM-4-leg',
  shopId,
  `insert into private.sale_refund_authorization_legs
  (shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,creation_xid)
  select shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,pg_catalog.pg_current_xact_id()
    from private.sale_refund_authorization_legs where shop_id=${q(shopId)}::uuid
      and authorization_id=${q(cancelledPlanAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund plan is sealed or lacks canonical authorisation provenance',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-4-credit-binding',
  shopId,
  `insert into private.sale_refund_authorization_credit
  (shop_id,authorization_id,sale_id,customer_id,obligation_id,credit_reversal_cents,creation_xid)
  select shop_id,${q(cancelledPlanAuthorizationId)}::uuid,${q(cancelledPlanSale.saleId)}::uuid,customer_id,obligation_id,
    credit_reversal_cents,pg_catalog.pg_current_xact_id()
    from private.sale_refund_authorization_credit where shop_id=${q(shopId)}::uuid
      and authorization_id=${q(zeroLegAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund plan is sealed or lacks canonical authorisation provenance',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-4-attempt',
  shopId,
  `insert into private.sale_refund_attempts
  select ${q(shopId)}::uuid,pg_catalog.gen_random_uuid(),${q(cancelledPlanAuthorizationId)}::uuid,
    ${q(cancelledPlanSale.saleId)}::uuid,method,amount_cents,start_operation_id,${q(sessionId)}::uuid,started_by,
    started_role,authority_basis,clock_timestamp(),'unresolved',null,pg_catalog.pg_current_xact_id()
    from private.sale_refund_attempts where shop_id=${q(foreignShopId)}::uuid and id=${q(foreignRefundAttemptId)}::uuid;`,
  '42501',
  'refund attempt lacks canonical live-leg authority',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-4-phase',
  shopId,
  `insert into private.sale_refund_finalization_phases
  (shop_id,authorization_id,sale_id,amendment_id,operation_id,session_id,actor_user_id,actor_role,path,phase,opened_at,sealed_at,creation_xid)
  values (${q(shopId)}::uuid,${q(cancelledPlanAuthorizationId)}::uuid,${q(cancelledPlanSale.saleId)}::uuid,
    pg_catalog.gen_random_uuid(),${q(sameTransactionCancelEnvelope.operationId)}::uuid,${q(sessionId)}::uuid,
    ${q(owner.id)}::uuid,'owner','finalize','open',clock_timestamp(),null,pg_catalog.pg_current_xact_id());`,
  '42501',
  'refund finalisation phase lacks canonical operation',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-4-payout',
  shopId,
  `insert into private.sale_refund_payouts
  select shop_id,pg_catalog.gen_random_uuid(),${q(cancelledPlanAuthorizationId)}::uuid,${q(cancelledPlanSale.saleId)}::uuid,
    amendment_id,attempt_id,method,execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,
    reimbursement_cents,custody_state,completion_operation_id,event_session_id,actor_user_id,recorded_at,pg_catalog.pg_current_xact_id()
    from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(immutableCashAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund financial child requires an open canonical phase',
  immutabilityMatrixResults,
);
const cancelledAttemptSale = await cashSale();
const cancelledAttemptAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: cancelledAttemptSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: cancelledAttemptSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'imm4_cancelled_attempt',
  }),
});
const cancelledAttemptAuthorizationId = cancelledAttemptAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const cancelledAttemptStart = await mustRpc(owner.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.attempt_start', {
    authorizationId: cancelledAttemptAuthorizationId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
const cancelledAttemptId = cancelledAttemptStart.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(owner, ownerDevice, 'sale.refund.attempt_report', {
        attemptId: cancelledAttemptId,
        outcome: 'not_executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_cancel', {
      p_envelope: envelope(owner, ownerDevice, 'sale.refund.cancel', {
        authorizationId: cancelledAttemptAuthorizationId,
        reasonCode: 'imm4_cancelled_attempt',
      }),
    })
  ).code,
  'refund_cancelled',
  'IMM-4 cancel is permitted after the only attempt is durably NOT_EXECUTED',
);
rejectRefundMutation(
  'IMM-4-cancelled-attempt',
  shopId,
  `update private.sale_refund_attempts set started_at=started_at+interval '1 second'
  where shop_id=${q(shopId)}::uuid and id=${q(cancelledAttemptId)}::uuid;`,
  '42501',
  'refund attempt outcome requires matching report',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'IMM-4-cancelled-report',
  shopId,
  `insert into private.sale_refund_attempt_reports
  select shop_id,attempt_id,authorization_id,sale_id,seq+1,reported_outcome,operation_id,report_session_id,reporter_user_id,
    reporter_role,external_reference,clock_timestamp(),pg_catalog.pg_current_xact_id()
  from private.sale_refund_attempt_reports where shop_id=${q(shopId)}::uuid and attempt_id=${q(cancelledAttemptId)}::uuid limit 1;`,
  '42501',
  'refund report lacks unresolved attributable attempt',
  immutabilityMatrixResults,
);
rejectRefundMutation(
  'SCH-11-cancel-attempt',
  shopId,
  `insert into private.sale_refund_attempts
  select shop_id,pg_catalog.gen_random_uuid(),authorization_id,sale_id,method,amount_cents,start_operation_id,
    execution_session_id,started_by,started_role,authority_basis,clock_timestamp(),'unresolved',null,pg_catalog.pg_current_xact_id()
  from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and id=${q(cancelledAttemptId)}::uuid;`,
  '42501',
  'refund attempt lacks canonical live-leg authority',
);
rejectRefundMutation(
  'SCH-11-cancel-transition',
  shopId,
  `insert into private.sale_refund_authorization_transitions
  select shop_id,authorization_id,sale_id,seq+1,to_state,'authorized',operation_id,session_id,actor_user_id,actor_role,
    'late_child_probe',clock_timestamp(),pg_catalog.pg_current_xact_id()
  from private.sale_refund_authorization_transitions where shop_id=${q(shopId)}::uuid
    and authorization_id=${q(cancelledAttemptAuthorizationId)}::uuid order by seq desc limit 1;`,
  '42501',
  'refund transition requires claimed canonical operation',
);
rejectRefundMutation(
  'SCH-11-cancel-completion',
  shopId,
  `insert into private.sale_refund_completions
  select c.shop_id,${q(cancelledAttemptAuthorizationId)}::uuid,${q(cancelledAttemptSale.saleId)}::uuid,c.amendment_id,
    c.amendment_kind,c.completion_operation_id,c.event_session_id,c.actor_user_id,c.actor_role,c.completion_path,
    c.recorded_at,pg_catalog.pg_current_xact_id()
  from private.sale_refund_completions c where c.shop_id=${q(shopId)}::uuid limit 1;`,
  '42501',
  'refund financial child requires an open canonical phase',
);
rejectRefundMutation(
  'SCH-11-cancel-reimbursement',
  shopId,
  `insert into private.sale_refund_payout_reimbursements
  select shop_id,payout_id,authorization_id,sale_id,customer_id,obligation_id,method,reimbursement_cents,pg_catalog.pg_current_xact_id()
  from private.sale_refund_payout_reimbursements where shop_id=${q(shopId)}::uuid limit 1;`,
  '42501',
  'refund financial child requires an open canonical phase',
);

async function recordRepayment(
  customerId,
  method,
  amountCents = '1200',
  actor = worker,
  device = workerDevice,
) {
  const result = await mustRpc(actor.token, 'record_credit_repayment', {
    p_envelope: envelope(actor, device, 'credit.repayment.record', {
      repaymentId: uuid(),
      customerId,
      method,
      amountCents,
      ...(method === 'card' ? { terminalApproved: true } : {}),
    }),
  });
  assert.equal(result.code, 'repayment_recorded', JSON.stringify(result));
  return result;
}

const raceOlderSale = await creditSale('Race older FIFO', [
  { paymentId: uuid(), method: 'credit', amountCents: '1200' },
]);
const raceRefundSale = await creditSale(
  'Race refund obligation',
  [
    { paymentId: uuid(), method: 'cash', amountCents: '800' },
    { paymentId: uuid(), method: 'credit', amountCents: '400' },
  ],
  raceOlderSale.customerId,
);
const raceRefundEnvelope = envelope(owner, ownerDevice, 'sale.refund.authorize', {
  saleId: raceRefundSale.saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: raceRefundSale.saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '800',
    cardReversalCents: '0',
    creditReversalCents: '400',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'repayment_fifo_race',
});
const raceRepaymentEnvelope = envelope(worker, workerDevice, 'credit.repayment.record', {
  repaymentId: uuid(),
  customerId: raceOlderSale.customerId,
  method: 'cash',
  amountCents: '1200',
});
const reservationGate = refundSessionGate(shopId, sessionId);
let reservationRaceResults;
try {
  const gatePid = await reservationGate.ready();
  const authorizationPromise = mustRpc(owner.token, 'sale_refund_authorize', {
    p_envelope: raceRefundEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_authorize').length >= 1,
    'refund authorization to wait on the shared active-session barrier',
  );
  const repaymentPromise = mustRpc(worker.token, 'record_credit_repayment', {
    p_envelope: raceRepaymentEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('record_credit_repayment').length >= 1,
    'FIFO repayment to wait on the shared active-session barrier',
  );
  const authorizationWaiters = refundWaiterSnapshot('sale_refund_authorize');
  const repaymentWaiters = refundWaiterSnapshot('record_credit_repayment');
  const authorizationGateWaiter = authorizationWaiters.find((waiter) =>
    waiter.blockers.includes(gatePid),
  );
  assert.ok(
    authorizationGateWaiter &&
      repaymentWaiters.some(
        (waiter) =>
          waiter.blockers.includes(gatePid) ||
          (waiter.blockers.includes(authorizationGateWaiter.pid) &&
            authorizationGateWaiter.blockers.includes(gatePid)),
      ),
    `pg_blocking_pids proves authorization and repayment are both in the active-session wait chain: ${JSON.stringify({ authorizationWaiters, repaymentWaiters, gatePid })}`,
  );
  await reservationGate.release();
  reservationRaceResults = await Promise.all([authorizationPromise, repaymentPromise]);
} finally {
  reservationGate.close();
}
assert.equal(
  reservationRaceResults[0].code,
  'refund_authorized',
  JSON.stringify(reservationRaceResults),
);
assert.equal(
  reservationRaceResults[1].code,
  'repayment_recorded',
  JSON.stringify(reservationRaceResults),
);
const reservationRaceAuthorizationId = reservationRaceResults[0].metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const fifoReservationFacts = JSON.parse(
  sql(`select jsonb_build_object(
  'olderAllocations',(select coalesce(sum(x.amount_cents),0)::text from public.credit_repayment_allocations x
    join public.credit_obligations o on o.shop_id=x.shop_id and o.id=x.obligation_id where x.shop_id=${q(shopId)}::uuid
      and x.repayment_id=${q(raceRepaymentEnvelope.payload.repaymentId)}::uuid and o.sale_id=${q(raceOlderSale.saleId)}::uuid),
  'newerAllocations',(select coalesce(sum(x.amount_cents),0)::text from public.credit_repayment_allocations x
    join public.credit_obligations o on o.shop_id=x.shop_id and o.id=x.obligation_id where x.shop_id=${q(shopId)}::uuid
      and x.repayment_id=${q(raceRepaymentEnvelope.payload.repaymentId)}::uuid and o.sale_id=${q(raceRefundSale.saleId)}::uuid),
  'reservedReduction',(select planned_reduction_cents::text from private.sale_refund_authorizations
    where shop_id=${q(shopId)}::uuid and id=${q(reservationRaceAuthorizationId)}::uuid),
  'newerRemaining',(select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(raceOlderSale.customerId)}::uuid)
    where sale_id=${q(raceRefundSale.saleId)}::uuid)
)::text`),
);
assert.deepEqual(
  fifoReservationFacts,
  {
    olderAllocations: '1200',
    newerAllocations: '0',
    reservedReduction: '400',
    newerRemaining: '400',
  },
  'repayment-first or authorization-first both preserve oldest-first allocation and reserved headroom',
);
const reservedRepaymentFactsBefore = sql(`select jsonb_build_object(
  'repayments',(select count(*) from public.credit_repayments where shop_id=${q(shopId)}::uuid and customer_id=${q(raceOlderSale.customerId)}::uuid),
  'allocations',(select count(*) from public.credit_repayment_allocations where shop_id=${q(shopId)}::uuid and customer_id=${q(raceOlderSale.customerId)}::uuid),
  'obligations',(select jsonb_agg(jsonb_build_object('sale',sale_id,'remaining',remaining_cents::text) order by ledger_seq)
    from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(raceOlderSale.customerId)}::uuid))
)::text`);
const reservedRepaymentRejected = await mustRpc(worker.token, 'record_credit_repayment', {
  p_envelope: envelope(worker, workerDevice, 'credit.repayment.record', {
    repaymentId: uuid(),
    customerId: raceOlderSale.customerId,
    method: 'cash',
    amountCents: '1',
  }),
});
assert.equal(
  reservedRepaymentRejected.code,
  'credit_refund_pending',
  'repayment cannot consume reserved refund reduction headroom',
);
const reservedRepaymentFactsAfter = sql(`select jsonb_build_object(
  'repayments',(select count(*) from public.credit_repayments where shop_id=${q(shopId)}::uuid and customer_id=${q(raceOlderSale.customerId)}::uuid),
  'allocations',(select count(*) from public.credit_repayment_allocations where shop_id=${q(shopId)}::uuid and customer_id=${q(raceOlderSale.customerId)}::uuid),
  'obligations',(select jsonb_agg(jsonb_build_object('sale',sale_id,'remaining',remaining_cents::text) order by ledger_seq)
    from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(raceOlderSale.customerId)}::uuid))
)::text`);
assert.equal(
  reservedRepaymentFactsAfter,
  reservedRepaymentFactsBefore,
  'rejected repayment preserves exact cents and all canonical obligation and allocation facts',
);
const reservationMutationEnvelope = envelope(worker, workerDevice, 'credit.repayment.record', {
  repaymentId: uuid(),
  customerId: raceOlderSale.customerId,
  method: 'cash',
  amountCents: '1',
});
const reservationMutationProbe = sql(`begin;
do $refund_reservation_mutation$
declare source text; needle text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure);
  needle:=$needle$available:=greatest(allocated-reserved,0);$needle$;
  replacement:=$replacement$available:=allocated;$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'M13B_REFUND_RESERVATION_MUTATION_ANCHOR_MISSING'; end if;
  execute pg_catalog.replace(source,needle,replacement);
end
$refund_reservation_mutation$;
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(worker.id)},true);
select set_config('request.jwt.claim.role','authenticated',true);
select 'MUTATION_RESULT:'||(public.record_credit_repayment(${q(JSON.stringify(reservationMutationEnvelope))}::jsonb)->>'code');
set local role postgres;
select 'MUTATION_REMAINING:'||remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(raceOlderSale.customerId)}::uuid)
  where sale_id=${q(raceRefundSale.saleId)}::uuid;
rollback;`);
assert.match(
  reservationMutationProbe,
  /MUTATION_RESULT:repayment_recorded/,
  'M13B weakened-reservation mutant executes the targeted repayment path and exposes the invariant breach',
);
assert.match(
  reservationMutationProbe,
  /MUTATION_REMAINING:399/,
  'the broken mutant consumes exactly one cent of the 400-cent reserved debt inside its rollback transaction',
);
assert.equal(
  sql(`select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(raceOlderSale.customerId)}::uuid)
  where sale_id=${q(raceRefundSale.saleId)}::uuid`),
  '400',
  'M13B mutation rollback restores the full reserved obligation',
);
assert.equal(
  sql(
    `select count(*) from public.credit_repayments where shop_id=${q(shopId)}::uuid and id=${q(reservationMutationEnvelope.payload.repaymentId)}::uuid`,
  ),
  '0',
  'M13B mutation rollback leaves no canonical repayment fact',
);
const reservationRaceAttempt = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
    authorizationId: reservationRaceAuthorizationId,
    method: 'cash',
    expectedAmountCents: '800',
  }),
});
const reservationRaceAttemptId = reservationRaceAttempt.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(reservationRaceAttempt.code, 'refund_attempt_started');
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
        attemptId: reservationRaceAttemptId,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_finalize', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.finalize', {
        authorizationId: reservationRaceAuthorizationId,
      }),
    })
  ).code,
  'refund_completed',
);
const reservedFinalLedger = JSON.parse(
  sql(`select jsonb_build_object(
  'older',(select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(raceOlderSale.customerId)}::uuid) where sale_id=${q(raceOlderSale.saleId)}::uuid),
  'newer',(select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(raceOlderSale.customerId)}::uuid) where sale_id=${q(raceRefundSale.saleId)}::uuid),
  'reduction',(select amount_cents::text from private.credit_obligation_reductions where shop_id=${q(shopId)}::uuid
    and sale_amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(reservationRaceAuthorizationId)}::uuid))
)::text`),
);
assert.deepEqual(
  reservedFinalLedger,
  { older: '0', newer: '0', reduction: '400' },
  'finalization consumes the reserved 400 cents after FIFO repayment without a duplicate reduction',
);

const finalizeRaceOlderSale = await creditSale('Finalize race older FIFO', [
  { paymentId: uuid(), method: 'credit', amountCents: '1200' },
]);
const finalizeRaceSale = await creditSale(
  'Finalize race refund obligation',
  [
    { paymentId: uuid(), method: 'cash', amountCents: '800' },
    { paymentId: uuid(), method: 'credit', amountCents: '400' },
  ],
  finalizeRaceOlderSale.customerId,
);
const finalizeRaceAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: finalizeRaceSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: finalizeRaceSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '800',
      cardReversalCents: '0',
      creditReversalCents: '400',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'finalize_repayment_race',
  }),
});
const finalizeRaceAuthorizationId = finalizeRaceAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const finalizeRaceAttempt = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
    authorizationId: finalizeRaceAuthorizationId,
    method: 'cash',
    expectedAmountCents: '800',
  }),
});
const finalizeRaceAttemptId = finalizeRaceAttempt.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
        attemptId: finalizeRaceAttemptId,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
const finalizeRaceEnvelope = envelope(worker, workerDevice, 'sale.refund.finalize', {
  authorizationId: finalizeRaceAuthorizationId,
});
const finalizeRaceRepaymentEnvelope = envelope(worker, workerDevice, 'credit.repayment.record', {
  repaymentId: uuid(),
  customerId: finalizeRaceOlderSale.customerId,
  method: 'cash',
  amountCents: '1200',
});
const finalizeReservationGate = refundSessionGate(shopId, sessionId);
let finalizationRaceResults;
try {
  const gatePid = await finalizeReservationGate.ready();
  const finalizationPromise = mustRpc(worker.token, 'sale_refund_finalize', {
    p_envelope: finalizeRaceEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_finalize').length >= 1,
    'refund finalization to wait on the shared session barrier',
  );
  const repaymentPromise = mustRpc(worker.token, 'record_credit_repayment', {
    p_envelope: finalizeRaceRepaymentEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('record_credit_repayment').length >= 1,
    'repayment to wait behind the finalization session lock',
  );
  const finalizerWaiters = refundWaiterSnapshot('sale_refund_finalize');
  const repaymentWaiters = refundWaiterSnapshot('record_credit_repayment');
  const finalizerGateWaiter = finalizerWaiters.find((waiter) => waiter.blockers.includes(gatePid));
  assert.ok(
    finalizerGateWaiter &&
      repaymentWaiters.some(
        (waiter) =>
          waiter.blockers.includes(gatePid) ||
          (waiter.blockers.includes(finalizerGateWaiter.pid) &&
            finalizerGateWaiter.blockers.includes(gatePid)),
      ),
    `pg_blocking_pids proves finalization and repayment are in the shared session wait chain: ${JSON.stringify({ finalizerWaiters, repaymentWaiters, gatePid })}`,
  );
  await finalizeReservationGate.release();
  finalizationRaceResults = await Promise.all([finalizationPromise, repaymentPromise]);
} finally {
  finalizeReservationGate.close();
}
assert.equal(
  finalizationRaceResults[0].code,
  'refund_completed',
  JSON.stringify(finalizationRaceResults),
);
assert.equal(
  finalizationRaceResults[1].code,
  'repayment_recorded',
  JSON.stringify(finalizationRaceResults),
);
const finalizedReservationFacts = JSON.parse(
  sql(`select jsonb_build_object(
  'olderAllocation',(select coalesce(sum(x.amount_cents),0)::text from public.credit_repayment_allocations x
    join public.credit_obligations o on o.shop_id=x.shop_id and o.id=x.obligation_id where x.shop_id=${q(shopId)}::uuid
      and x.repayment_id=${q(finalizeRaceRepaymentEnvelope.payload.repaymentId)}::uuid and o.sale_id=${q(finalizeRaceOlderSale.saleId)}::uuid),
  'newerAllocation',(select coalesce(sum(x.amount_cents),0)::text from public.credit_repayment_allocations x
    join public.credit_obligations o on o.shop_id=x.shop_id and o.id=x.obligation_id where x.shop_id=${q(shopId)}::uuid
      and x.repayment_id=${q(finalizeRaceRepaymentEnvelope.payload.repaymentId)}::uuid and o.sale_id=${q(finalizeRaceSale.saleId)}::uuid),
  'reduction',(select amount_cents::text from private.credit_obligation_reductions where shop_id=${q(shopId)}::uuid
    and sale_amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(finalizeRaceAuthorizationId)}::uuid)),
  'oldRemaining',(select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(finalizeRaceOlderSale.customerId)}::uuid) where sale_id=${q(finalizeRaceOlderSale.saleId)}::uuid),
  'newRemaining',(select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(finalizeRaceOlderSale.customerId)}::uuid) where sale_id=${q(finalizeRaceSale.saleId)}::uuid)
)::text`),
);
assert.deepEqual(
  finalizedReservationFacts,
  {
    olderAllocation: '1200',
    newerAllocation: '0',
    reduction: '400',
    oldRemaining: '0',
    newRemaining: '0',
  },
  'repayment racing finalization remains FIFO while finalization consumes exactly the reserved newer-obligation reduction',
);

const cardRepaidSale = await creditSale('Card repaid', [
  { paymentId: uuid(), method: 'credit', amountCents: '1200' },
]);
await recordRepayment(cardRepaidSale.customerId, 'card');
const sameCustomerDifferentObligationSale = await creditSale(
  'Different obligation',
  [{ paymentId: uuid(), method: 'credit', amountCents: '1200' }],
  cardRepaidSale.customerId,
);
const cashOnlyCreditRefundAuth = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: cardRepaidSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: cardRepaidSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '0',
      cardReversalCents: '0',
      creditReversalCents: '1200',
    },
    reimbursementInstruction: { cashCents: '1200', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'repaid_credit_return',
  }),
});
assert.equal(
  cashOnlyCreditRefundAuth.code,
  'refund_authorized',
  JSON.stringify(cashOnlyCreditRefundAuth),
);
const cashOnlyCreditAuthorizationId = cashOnlyCreditRefundAuth.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const cashOnlyCreditStart = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
    authorizationId: cashOnlyCreditAuthorizationId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
assert.equal(cashOnlyCreditStart.code, 'refund_attempt_started');
const cashOnlyCreditAttemptId = cashOnlyCreditStart.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
        attemptId: cashOnlyCreditAttemptId,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
const cashOnlyCreditCompletionEnvelope = envelope(worker, workerDevice, 'sale.refund.finalize', {
  authorizationId: cashOnlyCreditAuthorizationId,
});
const sch7WrongObligationProbe = `create function private.refund_sch7_wrong_obligation_probe()
returns trigger language plpgsql security definer set search_path=''
as $sch7$
declare wrong_obligation uuid; failed_state text; failed_constraint text; failed_message text;
begin
  if new.authorization_id<>${q(cashOnlyCreditAuthorizationId)}::uuid or new.reimbursement_cents=0
    or current_setting('test.refund.sch7',true)='PASS' then return null; end if;
  select o.id into wrong_obligation from public.credit_obligations o
    where o.shop_id=new.shop_id and o.customer_id=(select c.customer_id from private.sale_refund_authorization_credit c
      where c.shop_id=new.shop_id and c.authorization_id=new.authorization_id)
      and o.sale_id=${q(sameCustomerDifferentObligationSale.saleId)}::uuid;
  perform set_config('avyl.refund_reimbursement_write',new.shop_id::text||':'||new.authorization_id::text||':'||
    new.completion_operation_id::text||':'||
    pg_catalog.pg_current_xact_id()::text,true);
  begin
    insert into private.sale_refund_payout_reimbursements(shop_id,payout_id,authorization_id,sale_id,customer_id,
      obligation_id,method,reimbursement_cents,creation_xid)
    select new.shop_id,new.id,new.authorization_id,new.sale_id,c.customer_id,wrong_obligation,new.method,
      new.reimbursement_cents,pg_catalog.pg_current_xact_id()
      from private.sale_refund_authorization_credit c where c.shop_id=new.shop_id and c.authorization_id=new.authorization_id;
    raise exception 'SCH7_WRONG_OBLIGATION_ACCEPTED';
  exception when others then
    get stacked diagnostics failed_state=returned_sqlstate,failed_constraint=constraint_name,failed_message=message_text;
    if failed_state<>'23503' or failed_constraint<>'sale_refund_payout_reimbursem_shop_id_authorization_id_sal_fkey' then
      raise exception 'SCH7_WRONG_REJECTION:%:%:%',failed_state,failed_constraint,failed_message using errcode='P0001';
    end if;
  end;
  perform set_config('test.refund.sch7','PASS',true);
  return null;
end
$sch7$;
create trigger refund_sch7_test_wrong_obligation after insert on private.sale_refund_payouts
for each row execute function private.refund_sch7_wrong_obligation_probe();`;
sql(sch7WrongObligationProbe);
try {
  assert.equal(
    (
      await mustRpc(worker.token, 'sale_refund_finalize', {
        p_envelope: cashOnlyCreditCompletionEnvelope,
      })
    ).code,
    'refund_completed',
  );
} finally {
  sql(`drop trigger refund_sch7_test_wrong_obligation on private.sale_refund_payouts;
drop function private.refund_sch7_wrong_obligation_probe();`);
}
securityMatrixResults.push('SCH-7:PASS');
const cashOnlyCreditRefundFacts = JSON.parse(
  sql(`select jsonb_build_object(
  'reimbursements',(select count(*) from private.sale_refund_payout_reimbursements r where r.shop_id=${q(shopId)}::uuid and r.authorization_id=${q(cashOnlyCreditAuthorizationId)}::uuid and r.method='cash' and r.reimbursement_cents=1200),
  'payouts',(select count(*) from private.sale_refund_payouts p where p.shop_id=${q(shopId)}::uuid and p.authorization_id=${q(cashOnlyCreditAuthorizationId)}::uuid and p.method='cash'),
  'cardPayouts',(select count(*) from private.sale_refund_payouts p where p.shop_id=${q(shopId)}::uuid and p.authorization_id=${q(cashOnlyCreditAuthorizationId)}::uuid and p.method='card'),
  'cashMovements',(select count(*) from public.cash_movements where shop_id=${q(shopId)}::uuid and movement_type='cash_refund' and operation_id=${q(cashOnlyCreditCompletionEnvelope.operationId)}::uuid),
  'reductions',(select coalesce(sum(amount_cents),0)::integer from private.credit_obligation_reductions where shop_id=${q(shopId)}::uuid and sale_amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(cashOnlyCreditAuthorizationId)}::uuid))
)::text`),
);
assert.deepEqual(
  cashOnlyCreditRefundFacts,
  { reimbursements: 1, payouts: 1, cardPayouts: 0, cashMovements: 1, reductions: 0 },
  'fully repaid credit principal is reimbursed only in cash and creates one till movement without a card payout or duplicate debt reduction',
);
rejectRefundMutation(
  'IMM-3-reimbursement',
  shopId,
  `insert into private.sale_refund_payout_reimbursements
  select shop_id,payout_id,authorization_id,sale_id,customer_id,obligation_id,method,reimbursement_cents,pg_catalog.pg_current_xact_id()
  from private.sale_refund_payout_reimbursements where shop_id=${q(shopId)}::uuid
    and authorization_id=${q(cashOnlyCreditAuthorizationId)}::uuid limit 1;`,
  '42501',
  'refund financial child requires an open canonical phase',
  immutabilityMatrixResults,
);

const cashRepaidSale = await creditSale('Cash repaid', [
  { paymentId: uuid(), method: 'credit', amountCents: '1200' },
]);
await recordRepayment(cashRepaidSale.customerId, 'cash');
const forbiddenCardReimbursement = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: cashRepaidSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: cashRepaidSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '0',
      cardReversalCents: '0',
      creditReversalCents: '1200',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '1200' },
    stockEffectAck: 'none',
    reasonCode: 'invalid_card_source',
  }),
});
assert.equal(
  forbiddenCardReimbursement.code,
  'credit_reimbursement_invalid',
  JSON.stringify(forbiddenCardReimbursement),
  'a card reimbursement unsupported by the credit repayment source is rejected without creating a payout',
);

const oneCentOverCardCapSale = await creditSale('one cent above card repayment cap', [
  { paymentId: uuid(), method: 'credit', amountCents: '1200' },
]);
await recordRepayment(oneCentOverCardCapSale.customerId, 'cash', '600');
await recordRepayment(oneCentOverCardCapSale.customerId, 'card', '200');
const oneCentOverCardCapBefore = sql(`select jsonb_build_object(
  'repayments',(select jsonb_agg(jsonb_build_object('method',method,'amount',amount_cents::text) order by id)
    from public.credit_repayments where shop_id=${q(shopId)}::uuid and customer_id=${q(oneCentOverCardCapSale.customerId)}::uuid),
  'allocations',(select jsonb_agg(jsonb_build_object('repayment',repayment_id,'obligation',obligation_id,'amount',amount_cents::text) order by repayment_id)
    from public.credit_repayment_allocations where shop_id=${q(shopId)}::uuid and customer_id=${q(oneCentOverCardCapSale.customerId)}::uuid),
  'obligation',(select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(oneCentOverCardCapSale.customerId)}::uuid)
    where sale_id=${q(oneCentOverCardCapSale.saleId)}::uuid),
  'refundFacts',${q(refundFactSnapshot(shopId))}::jsonb
)::text`);
const oneCentOverCardCapEnvelope = envelope(owner, ownerDevice, 'sale.refund.authorize', {
  saleId: oneCentOverCardCapSale.saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: oneCentOverCardCapSale.saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '0',
    cardReversalCents: '0',
    creditReversalCents: '1200',
  },
  reimbursementInstruction: { cashCents: '801', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'card_reimbursement_one_cent_over_cap',
});
const oneCentOverCardCap = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: oneCentOverCardCapEnvelope,
});
assert.equal(
  oneCentOverCardCap.code,
  'credit_reimbursement_invalid',
  'cash reimbursement exceeding the 800-cent amount actually repaid by one cent is rejected',
);
const oneCentOverCardCapAfter = sql(`select jsonb_build_object(
  'repayments',(select jsonb_agg(jsonb_build_object('method',method,'amount',amount_cents::text) order by id)
    from public.credit_repayments where shop_id=${q(shopId)}::uuid and customer_id=${q(oneCentOverCardCapSale.customerId)}::uuid),
  'allocations',(select jsonb_agg(jsonb_build_object('repayment',repayment_id,'obligation',obligation_id,'amount',amount_cents::text) order by repayment_id)
    from public.credit_repayment_allocations where shop_id=${q(shopId)}::uuid and customer_id=${q(oneCentOverCardCapSale.customerId)}::uuid),
  'obligation',(select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(oneCentOverCardCapSale.customerId)}::uuid)
    where sale_id=${q(oneCentOverCardCapSale.saleId)}::uuid),
  'refundFacts',${q(refundFactSnapshot(shopId))}::jsonb
)::text`);
assert.equal(
  oneCentOverCardCapAfter,
  oneCentOverCardCapBefore,
  'one-cent over-cap rejection preserves exact repayment allocation, debt, and all canonical refund financial facts',
);
assert.equal(
  (
    await mustRpc(owner.token, 'sale_refund_authorize', {
      p_envelope: oneCentOverCardCapEnvelope,
    })
  ).replayed,
  true,
  'one-cent over-cap rejection replays idempotently',
);

const cashReimbursementAuth = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: cashRepaidSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: cashRepaidSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '0',
      cardReversalCents: '0',
      creditReversalCents: '1200',
    },
    reimbursementInstruction: { cashCents: '1200', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'cash_repaid_credit_return',
  }),
});
assert.equal(
  cashReimbursementAuth.code,
  'refund_authorized',
  JSON.stringify(cashReimbursementAuth),
);
const cashAuthorizationId = cashReimbursementAuth.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const cashReimbursementStart = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
    authorizationId: cashAuthorizationId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
assert.equal(cashReimbursementStart.code, 'refund_attempt_started');
const cashReimbursementAttemptId = cashReimbursementStart.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
        attemptId: cashReimbursementAttemptId,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
);
const cashCompletionEnvelope = envelope(worker, workerDevice, 'sale.refund.finalize', {
  authorizationId: cashAuthorizationId,
});
assert.equal(
  (await mustRpc(worker.token, 'sale_refund_finalize', { p_envelope: cashCompletionEnvelope }))
    .code,
  'refund_completed',
);
const cashReimbursementFacts = JSON.parse(
  sql(`select jsonb_build_object(
  'reimbursements',(select count(*) from private.sale_refund_payout_reimbursements where shop_id=${q(shopId)}::uuid and authorization_id=${q(cashAuthorizationId)}::uuid and method='cash' and reimbursement_cents=1200),
  'payouts',(select count(*) from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(cashAuthorizationId)}::uuid and method='cash' and amount_cents=1200),
  'cashMovements',(select count(*) from public.cash_movements where shop_id=${q(shopId)}::uuid and movement_type='cash_refund' and operation_id=${q(cashCompletionEnvelope.operationId)}::uuid and amount_cents=1200),
  'reductions',(select count(*) from private.credit_obligation_reductions where shop_id=${q(shopId)}::uuid and sale_amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(cashAuthorizationId)}::uuid))
)::text`),
);
assert.deepEqual(
  cashReimbursementFacts,
  { reimbursements: 1, payouts: 1, cashMovements: 1, reductions: 0 },
  'cash reimbursement of repaid credit has one matching payout and till movement',
);

const refundReportingPeriod =
  sql(`select s.business_date::text||'|'||c.event_session_id::text||'|'||p.id::text
  from private.sale_refund_completions c
  join public.shop_sessions s on s.shop_id=c.shop_id and s.id=c.event_session_id
  join private.sale_refund_payouts p on p.shop_id=c.shop_id and p.authorization_id=c.authorization_id
  where c.shop_id=${q(shopId)}::uuid and c.authorization_id=${q(cashAuthorizationId)}::uuid
  order by p.id limit 1`).split('|');
const [refundBusinessDate, refundEventSessionId, refundPayoutId] = refundReportingPeriod;
const canonicalRefundReport = await mustRpc(owner.token, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: refundBusinessDate,
});
const independentlySummedRefundPrincipal = sql(`select coalesce(sum(l.line_total_cents),0)::text
  from private.sale_refund_completions c
  join public.sale_amendment_lines l on l.shop_id=c.shop_id and l.amendment_id=c.amendment_id and l.line_role='reversed'
  join public.shop_sessions s on s.shop_id=c.shop_id and s.id=c.event_session_id
  where c.shop_id=${q(shopId)}::uuid and s.business_date=${q(refundBusinessDate)}::date`);
assert.equal(
  canonicalRefundReport.metrics.completedRefundPrincipalCents,
  independentlySummedRefundPrincipal,
  'M-03 includes each completion-linked principal once for the selected business date',
);
assert.equal(canonicalRefundReport.reconciliation.R1, 'PASS');
assert.ok(
  canonicalRefundReport.period.sessions.some(
    (session) => session.sessionId === refundEventSessionId,
  ),
  'refund report attribution follows the canonical completion event session',
);
const saleValueMutationCheck = sql(`begin;
set local session_replication_role='replica';
update public.sales set total_cents=total_cents+1
  where shop_id=${q(shopId)}::uuid and id=${q(saleId)}::uuid;
select set_config('request.jwt.claim.sub',${q(owner.id)},true);
select jsonb_build_object('mutatedSaleCents',(select total_cents::text from public.sales
  where shop_id=${q(shopId)}::uuid and id=${q(saleId)}::uuid),
  'reconciliation',public.owner_report_sales_v1(${q(shopId)}::uuid,'DAY',${q(refundBusinessDate)}::date)->'reconciliation')::text;
rollback;`)
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);
const saleValueMutationResult = JSON.parse(saleValueMutationCheck.at(-1) ?? '{}');
assert.equal(
  saleValueMutationResult.reconciliation.R1,
  'MISMATCH',
  `R1 detects a sale value that conflicts with independently recorded tenders: ${JSON.stringify(saleValueMutationResult)}`,
);
const payoutMutationCheck = sql(`begin;
set local session_replication_role='replica';
alter table private.sale_refund_payouts drop constraint sale_refund_payouts_check;
update private.sale_refund_payouts set amount_cents=amount_cents+1
  where shop_id=${q(shopId)}::uuid and id=${q(refundPayoutId)}::uuid;
select set_config('request.jwt.claim.sub',${q(owner.id)},true);
select jsonb_build_object('mutatedPayoutCents',(select amount_cents::text from private.sale_refund_payouts
  where shop_id=${q(shopId)}::uuid and id=${q(refundPayoutId)}::uuid),
  'reconciliation',public.owner_report_sales_v1(${q(shopId)}::uuid,'DAY',${q(refundBusinessDate)}::date)->'reconciliation')::text;
rollback;`)
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);
const payoutMutationResult = JSON.parse(payoutMutationCheck.at(-1) ?? '{}');
assert.equal(payoutMutationResult.mutatedPayoutCents, '1201');
assert.equal(
  payoutMutationResult.reconciliation.R7,
  'MISMATCH',
  `R7-linked payout corruption is independently detected and rolled back: ${JSON.stringify(payoutMutationResult)}`,
);

// M-15 acceptance fixture: one credit refund uses a single cash payout row and
// one independent obligation reduction. Original tender and payout method
// remain separate facts; no card payout is supported.
const m15Sale = await creditSale('M15 mixed settlement', [
  { paymentId: uuid(), method: 'credit', amountCents: '1200' },
]);
await recordRepayment(m15Sale.customerId, 'cash', '300');
await recordRepayment(m15Sale.customerId, 'card', '400');
const m15BeforeAuthorization = await mustRpc(owner.token, 'owner_report_refund_settlement_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: refundBusinessDate,
});
const m15Authorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: m15Sale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: m15Sale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'returned_sellable',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '0',
      cardReversalCents: '0',
      creditReversalCents: '1200',
    },
    reimbursementInstruction: { cashCents: '700', cardCents: '0' },
    stockEffectAck: 'defer_to_count',
    reasonCode: 'm15_settlement_acceptance',
  }),
});
assert.equal(m15Authorization.code, 'refund_authorized', JSON.stringify(m15Authorization));
const m15AuthorizationId = m15Authorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const m15AuthorizedNotCompleted = await mustRpc(owner.token, 'owner_report_refund_settlement_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: refundBusinessDate,
});
assert.deepEqual(
  m15AuthorizedNotCompleted.metrics,
  m15BeforeAuthorization.metrics,
  'refund authorization without completion does not enter settlement reporting',
);
for (const [method, amountCents] of [['cash', '700']]) {
  const attempt = await mustRpc(worker.token, 'sale_refund_attempt_start', {
    p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
      authorizationId: m15AuthorizationId,
      method,
      expectedAmountCents: amountCents,
    }),
  });
  assert.equal(attempt.code, 'refund_attempt_started', JSON.stringify(attempt));
  const attemptId = attempt.metadata.entity_refs.find((ref) => ref.type === 'refund_attempt')?.id;
  assert.equal(
    (
      await mustRpc(worker.token, 'sale_refund_attempt_report', {
        p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
          attemptId,
          outcome: 'executed',
        }),
      })
    ).code,
    'refund_attempt_reported',
  );
}
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_finalize', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.finalize', {
        authorizationId: m15AuthorizationId,
      }),
    })
  ).code,
  'refund_completed',
);
const m15Period = JSON.parse(
  sql(`select to_jsonb(jsonb_build_array(s.business_date::text,c.event_session_id::text,c.amendment_id::text))::text
  from private.sale_refund_completions c join public.shop_sessions s
    on s.shop_id=c.shop_id and s.id=c.event_session_id
  where c.shop_id=${q(shopId)}::uuid and c.authorization_id=${q(m15AuthorizationId)}::uuid`),
);
const [m15BusinessDate, m15EventSessionId, m15AmendmentId] = m15Period;
const m15Report = await mustRpc(owner.token, 'owner_report_refund_settlement_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: m15BusinessDate,
});
const independentM15 = JSON.parse(
  sql(`select jsonb_build_object(
  'principal',(select coalesce(sum(l.line_total_cents),0)::text from private.sale_refund_completions c
    join public.sale_amendment_lines l on l.shop_id=c.shop_id and l.amendment_id=c.amendment_id and l.line_role='reversed'
    join public.shop_sessions s on s.shop_id=c.shop_id and s.id=c.event_session_id
    where c.shop_id=${q(shopId)}::uuid and s.business_date=${q(m15BusinessDate)}::date),
  'cash',(select coalesce(sum(p.amount_cents),0)::text from private.sale_refund_payouts p
    join public.shop_sessions s on s.shop_id=p.shop_id and s.id=p.event_session_id
    where p.shop_id=${q(shopId)}::uuid and p.method='cash' and s.business_date=${q(m15BusinessDate)}::date),
  'card',(select coalesce(sum(p.amount_cents),0)::text from private.sale_refund_payouts p
    join public.shop_sessions s on s.shop_id=p.shop_id and s.id=p.event_session_id
    where p.shop_id=${q(shopId)}::uuid and p.method='card' and s.business_date=${q(m15BusinessDate)}::date),
  'credit',(select coalesce(sum(r.amount_cents),0)::text from private.credit_obligation_reductions r
    join public.sale_amendments a on a.shop_id=r.shop_id and a.id=r.sale_amendment_id
    join public.shop_sessions s on s.shop_id=a.shop_id and s.id=a.event_session_id
    where r.shop_id=${q(shopId)}::uuid and a.amendment_kind='refund'
      and s.business_date=${q(m15BusinessDate)}::date)
)::text`),
);
assert.deepEqual(
  {
    principal: m15Report.metrics.completedRefundPrincipalCents,
    cash: m15Report.metrics.cashPayoutCents,
    card: m15Report.metrics.cardPayoutCents,
    credit: m15Report.metrics.creditReductionCents,
  },
  independentM15,
  'M-15 summary matches independent raw canonical source sums',
);
assert.equal(m15Report.reconciliation.R7, 'PASS');
assert.ok(
  m15Report.period.sessions.some((session) => session.sessionId === m15EventSessionId),
  'M-15 period membership follows the canonical refund completion event session',
);
assert.ok(
  BigInt(m15Report.metrics.cardPayoutCents) === 0n,
  'cash-only refund completion records no card payout',
);
assert.equal(
  m15Report.metrics.totalSettlementEvidenceCents,
  (
    BigInt(independentM15.cash) +
    BigInt(independentM15.card) +
    BigInt(independentM15.credit)
  ).toString(),
);
const m15Detail = await mustRpc(owner.token, 'owner_sale_detail_v2', {
  p_shop_id: shopId,
  p_sale_id: m15Sale.saleId,
});
const m15Amendment = m15Detail.amendments.find(
  (amendment) => amendment.amendmentId === m15AmendmentId,
);
assert.equal(m15Amendment.refundSettlement.settlementState, 'RECONCILED');
assert.deepEqual(
  {
    principal: m15Amendment.refundSettlement.principalCents,
    cash: m15Amendment.refundSettlement.cashPayoutCents,
    card: m15Amendment.refundSettlement.cardPayoutCents,
    credit: m15Amendment.refundSettlement.creditReductionCents,
  },
  { principal: '1200', cash: '700', card: '0', credit: '500' },
);
assert.equal(
  m15Amendment.refundSettlement.payoutRows.length,
  1,
  'per-amendment detail preserves the single cash payout row without fanout',
);
assert.equal(m15Amendment.refundSettlement.creditReductionRows.length, 1);
assert.equal(m15Amendment.lines[0].returnDisposition, 'returned_sellable');
assert.equal(
  m15Amendment.lines[0].inventoryEffectState,
  'restore_posted',
  'the returned disposition and actual canonical inventory effect are separately reported',
);
assert.equal(m15Amendment.stockEffectAck, 'defer_to_count');

const m15PayoutMutation = JSON.parse(
  sql(`begin;
set local session_replication_role='replica';
alter table private.sale_refund_payouts drop constraint sale_refund_payouts_check;
update private.sale_refund_payouts set amount_cents=amount_cents+1
  where shop_id=${q(shopId)}::uuid and authorization_id=${q(m15AuthorizationId)}::uuid and method='cash';
select set_config('request.jwt.claim.sub',${q(owner.id)},true);
select jsonb_build_object(
  'report',public.owner_report_refund_settlement_v1(${q(shopId)}::uuid,'DAY',${q(m15BusinessDate)}::date),
  'detail',public.owner_sale_detail_v2(${q(shopId)}::uuid,${q(m15Sale.saleId)}::uuid)
)::text;
rollback;`)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1),
);
assert.equal(
  m15PayoutMutation.report.reconciliation.R7,
  'MISMATCH',
  'R7 detects an independently mutated payout instead of balancing it into principal',
);
assert.equal(m15PayoutMutation.report.quality, 'NEEDS_ATTENTION');
assert.equal(
  m15PayoutMutation.detail.amendments.find((amendment) => amendment.amendmentId === m15AmendmentId)
    .refundSettlement.settlementState,
  'MISMATCH',
);
const m15SalesAfter = await mustRpc(owner.token, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: m15BusinessDate,
});
assert.equal(
  m15SalesAfter.metrics.netCompletedSalesCents,
  (
    BigInt(m15SalesAfter.metrics.originalGrossCents) +
    BigInt(m15SalesAfter.metrics.signedCorrectionEffectsCents) -
    BigInt(m15SalesAfter.metrics.completedRefundPrincipalCents)
  ).toString(),
  'M-15 settlement evidence is not deducted a second time from recognized net sales',
);

const debtFirstSale = await creditSale('Debt first', [
  { paymentId: uuid(), method: 'cash', amountCents: '600' },
  { paymentId: uuid(), method: 'credit', amountCents: '600' },
]);
const debtFirstViolation = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: debtFirstSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: debtFirstSale.saleLineId,
        reverseQuantityThousandths: '500',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '300',
      cardReversalCents: '0',
      creditReversalCents: '300',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'debt_first_check',
  }),
});
assert.equal(
  debtFirstViolation.code,
  'debt_first_violation',
  JSON.stringify(debtFirstViolation),
  'refund allocation cannot reimburse cash while eligible debt on the refunded sale remains',
);

const raceRevokedWorker = await newUser('refund-revocation-race-worker');
const raceRevokedDevice = uuid();
const raceRevokedMembership = await admin('/rest/v1/shop_memberships', 'POST', {
  shop_id: shopId,
  user_id: raceRevokedWorker.id,
  role: 'worker',
});
assert.equal(
  raceRevokedMembership.response.status,
  201,
  JSON.stringify(raceRevokedMembership.body),
);
await mustRpc(raceRevokedWorker.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: raceRevokedDevice,
});
const raceRevokedMembershipRows = await request(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${raceRevokedWorker.id}&select=id`,
  {
    token: raceRevokedWorker.token,
  },
);
raceRevokedWorker.membershipId = raceRevokedMembershipRows.body[0].id;
const revocationRaceSale = await cashSale();
const revocationRaceAuth = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: revocationRaceSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: revocationRaceSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'revoke_wins_race',
  }),
});
const revocationRaceAuthId = revocationRaceAuth.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const revocationRaceEnvelope = envelope(
  raceRevokedWorker,
  raceRevokedDevice,
  'sale.refund.attempt_start',
  {
    authorizationId: revocationRaceAuthId,
    method: 'cash',
    expectedAmountCents: '1200',
  },
);
const revocationGate = refundMembershipRevocationGate(raceRevokedWorker.membershipId);
let revocationRaceResponse;
try {
  const gatePid = await revocationGate.ready();
  const attemptPromise = rpc(raceRevokedWorker.token, 'sale_refund_attempt_start', {
    p_envelope: revocationRaceEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_attempt_start').length >= 1,
    'attempt start to wait on the target Worker membership row',
  );
  const membershipWaiter = refundWaiterSnapshot('sale_refund_attempt_start')[0];
  assert.ok(
    membershipWaiter.blockers.includes(gatePid),
    'pg_blocking_pids confirms attempt start waits on the deterministic revocation transaction',
  );
  await revocationGate.release();
  revocationRaceResponse = await attemptPromise;
} finally {
  revocationGate.close();
}
assert.notEqual(
  revocationRaceResponse.response.status,
  200,
  'revocation committed first rejects the waiting attempt operation',
);
assert.match(JSON.stringify(revocationRaceResponse.body), /42501|not authorized/i);
const revocationRaceFacts = JSON.parse(
  sql(`select jsonb_build_object(
  'operations',(select count(*) from public.operations where shop_id=${q(shopId)}::uuid and operation_id=${q(revocationRaceEnvelope.operationId)}::uuid),
  'attempts',(select count(*) from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and authorization_id=${q(revocationRaceAuthId)}::uuid),
  'transitions',(select count(*) from private.sale_refund_authorization_transitions where shop_id=${q(shopId)}::uuid and authorization_id=${q(revocationRaceAuthId)}::uuid),
  'state',(select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(revocationRaceAuthId)}::uuid)
)::text`),
);
assert.deepEqual(
  revocationRaceFacts,
  { operations: 0, attempts: 0, transitions: 1, state: 'authorized' },
  'revocation-wins race leaves no operation, attempt or extra transition',
);

const operationWinsWorker = await newUser('refund-operation-wins-worker');
const operationWinsDevice = uuid();
const operationWinsMembership = await admin('/rest/v1/shop_memberships', 'POST', {
  shop_id: shopId,
  user_id: operationWinsWorker.id,
  role: 'worker',
});
assert.equal(
  operationWinsMembership.response.status,
  201,
  JSON.stringify(operationWinsMembership.body),
);
await mustRpc(operationWinsWorker.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: operationWinsDevice,
});
const operationWinsMembershipRows = await request(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${operationWinsWorker.id}&select=id`,
  {
    token: operationWinsWorker.token,
  },
);
operationWinsWorker.membershipId = operationWinsMembershipRows.body[0].id;
const operationWinsSaleId = uuid();
const operationWinsLineId = uuid();
const operationWinsSale = await mustRpc(owner.token, 'create_sale', {
  p_envelope: envelope(
    owner,
    ownerDevice,
    'sale.create',
    {
      saleId: operationWinsSaleId,
      payments: [
        { paymentId: uuid(), method: 'cash', amountCents: '600' },
        { paymentId: uuid(), method: 'card', amountCents: '600', terminalApproved: true },
      ],
      lines: [
        {
          lineId: operationWinsLineId,
          productId,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId,
          expectedLineTotalCents: '1200',
        },
      ],
    },
    uuid(),
    2,
  ),
});
assert.equal(operationWinsSale.code, 'sale_recorded');
const operationWinsAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: operationWinsSaleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: operationWinsLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '600',
      cardReversalCents: '600',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'operation_wins_race',
  }),
});
const operationWinsAuthorizationId = operationWinsAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const operationWinsAttemptEnvelope = envelope(
  operationWinsWorker,
  operationWinsDevice,
  'sale.refund.attempt_start',
  {
    authorizationId: operationWinsAuthorizationId,
    method: 'cash',
    expectedAmountCents: '1200',
  },
);
const operationWinsGate = authenticatedRefundAttemptGate(
  operationWinsWorker.id,
  operationWinsAttemptEnvelope,
);
let operationWinsPid;
let revocationWaitResponse;
try {
  operationWinsPid = await operationWinsGate.ready();
  const revokePromise = admin(
    `/rest/v1/shop_memberships?id=eq.${operationWinsWorker.membershipId}`,
    'PATCH',
    {
      revoked_at: new Date().toISOString(),
    },
  );
  await waitFor(
    () =>
      Number(
        sql(`select count(*) from pg_stat_activity a where a.wait_event_type='Lock'
      and ${operationWinsPid}=any(pg_blocking_pids(a.pid)) and a.query ilike '%shop_memberships%'`),
      ) === 1,
    'membership revocation to wait on the accepted attempt operation membership lock',
  );
  assert.equal(
    Number(
      sql(`select count(*) from pg_stat_activity a where a.wait_event_type='Lock'
      and ${operationWinsPid}=any(pg_blocking_pids(a.pid)) and a.query ilike '%shop_memberships%'`),
    ),
    1,
    'pg_blocking_pids shows the one deterministic revocation waiter behind the accepted attempt operation',
  );
  await operationWinsGate.release();
  revocationWaitResponse = await revokePromise;
} finally {
  operationWinsGate.close();
}
assert.equal(
  revocationWaitResponse.response.status,
  200,
  JSON.stringify(revocationWaitResponse.body),
);
const operationWinsAttemptId = sql(`select id::text from private.sale_refund_attempts
  where shop_id=${q(shopId)}::uuid and authorization_id=${q(operationWinsAuthorizationId)}::uuid`);
assert.equal(
  sql(`select started_by::text from private.sale_refund_attempts
  where shop_id=${q(shopId)}::uuid and id=${q(operationWinsAttemptId)}::uuid`),
  operationWinsWorker.id,
  'operation-wins race preserves the revoked Worker as attempt actor',
);
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
        attemptId: operationWinsAttemptId,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
  'another active Worker reports the already-started cash refund after revocation',
);
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_finalize', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.finalize', {
        authorizationId: operationWinsAuthorizationId,
      }),
    })
  ).code,
  'refund_completed',
  'the started cash refund survives revocation and is recovered by another active Worker',
);

const recoveryOwner = await newUser('refund-recovery-owner');
const recoveryDevice = uuid();
const recoveryMembership = await admin('/rest/v1/shop_memberships', 'POST', {
  shop_id: shopId,
  user_id: recoveryOwner.id,
  role: 'owner',
});
assert.equal(recoveryMembership.response.status, 201, JSON.stringify(recoveryMembership.body));
await mustRpc(recoveryOwner.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: recoveryDevice,
});
const recoveryMembershipRows = await request(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${recoveryOwner.id}&select=id`,
  {
    token: recoveryOwner.token,
  },
);
assert.equal(recoveryMembershipRows.response.status, 200);
recoveryOwner.membershipId = recoveryMembershipRows.body[0].id;

const revokedBeforeAttemptSale = await cashSale();
const revokedBeforeAttemptAuth = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: envelope(owner, ownerDevice, 'sale.refund.authorize', {
    saleId: revokedBeforeAttemptSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: revokedBeforeAttemptSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'revoked_before_start',
  }),
});
const revokedBeforeAttemptAuthId = revokedBeforeAttemptAuth.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
assert.equal(revokedBeforeAttemptAuth.code, 'refund_authorized');
const revokedOwnerPatch = await admin(
  `/rest/v1/shop_memberships?id=eq.${owner.membershipId}`,
  'PATCH',
  {
    revoked_at: new Date().toISOString(),
  },
);
assert.equal(revokedOwnerPatch.response.status, 200, JSON.stringify(revokedOwnerPatch.body));
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_start', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
        authorizationId: revokedBeforeAttemptAuthId,
        method: 'cash',
        expectedAmountCents: '1200',
      }),
    })
  ).code,
  'refund_authority_revoked',
  'a revoked authoriser blocks the first external act',
);
assert.equal(
  (
    await mustRpc(recoveryOwner.token, 'sale_refund_cancel', {
      p_envelope: envelope(recoveryOwner, recoveryDevice, 'sale.refund.cancel', {
        authorizationId: revokedBeforeAttemptAuthId,
        reasonCode: 'authoriser_revoked',
      }),
    })
  ).code,
  'refund_cancelled',
  'another active Owner can cancel an untouched plan',
);

const recoverySale = await cashSale(recoveryOwner, recoveryDevice);
const recoveryAuth = await mustRpc(recoveryOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(recoveryOwner, recoveryDevice, 'sale.refund.authorize', {
    saleId: recoverySale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: recoverySale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'recover_after_start',
  }),
});
const recoveryAuthId = recoveryAuth.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
assert.equal(recoveryAuth.code, 'refund_authorized');
const recoveryAttempt = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
    authorizationId: recoveryAuthId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
const recoveryAttemptId = recoveryAttempt.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(recoveryAttempt.code, 'refund_attempt_started');
const revokedAfterStart = await admin(
  `/rest/v1/shop_memberships?id=eq.${recoveryOwner.membershipId}`,
  'PATCH',
  {
    revoked_at: new Date().toISOString(),
  },
);
assert.equal(revokedAfterStart.response.status, 200, JSON.stringify(revokedAfterStart.body));
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
        attemptId: recoveryAttemptId,
        outcome: 'executed',
      }),
    })
  ).code,
  'refund_attempt_reported',
  'an active Worker can report an external act after authoriser revocation',
);
const recoveredCompletion = await mustRpc(worker.token, 'sale_refund_finalize', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.finalize', {
    authorizationId: recoveryAuthId,
  }),
});
assert.equal(
  recoveredCompletion.code,
  'refund_completed',
  'an active Worker can finalize the immutable plan after authoriser revocation',
);
const recoveryAttribution = JSON.parse(
  sql(`select jsonb_build_object(
  'authorizer',(select authorized_by from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(recoveryAuthId)}::uuid),
  'completionActor',(select actor_user_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(recoveryAuthId)}::uuid),
  'state',(select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(recoveryAuthId)}::uuid)
)::text`),
);
assert.deepEqual(
  recoveryAttribution,
  { authorizer: recoveryOwner.id, completionActor: worker.id, state: 'completed' },
  'revocation preserves the authorizer while recording the distinct recovery finalizer',
);

async function mixedImmutabilityRefund(reasonCode) {
  const imm1Owner = await newUser('refund-imm1-owner');
  const imm1Worker = await newUser('refund-imm1-worker');
  const imm1OwnerDevice = uuid();
  const imm1WorkerDevice = uuid();
  for (const [actor, role, device] of [
    [imm1Owner, 'owner', imm1OwnerDevice],
    [imm1Worker, 'worker', imm1WorkerDevice],
  ]) {
    const membershipResponse = await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: shopId,
      user_id: actor.id,
      role,
    });
    assert.equal(membershipResponse.response.status, 201, JSON.stringify(membershipResponse.body));
    await mustRpc(actor.token, 'register_device_actor', { p_shop_id: shopId, p_device_id: device });
    const membershipRows = await request(
      `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${actor.id}&select=id`,
      { token: actor.token },
    );
    actor.membershipId = membershipRows.body[0].id;
  }
  const mixedCreditSale = await creditSale(
    reasonCode,
    [
      { paymentId: uuid(), method: 'cash', amountCents: '400' },
      { paymentId: uuid(), method: 'credit', amountCents: '800' },
    ],
    null,
    worker,
    workerDevice,
    imm1Owner,
  );
  await recordRepayment(mixedCreditSale.customerId, 'card', '400');
  const authorized = await mustRpc(imm1Owner.token, 'sale_refund_authorize', {
    p_envelope: envelope(imm1Owner, imm1OwnerDevice, 'sale.refund.authorize', {
      saleId: mixedCreditSale.saleId,
      expectedRevision: 0,
      lines: [
        {
          sourceType: 'sale_line',
          sourceLineId: mixedCreditSale.saleLineId,
          reverseQuantityThousandths: '1000',
          returnDisposition: 'returned_sellable',
        },
      ],
      tenderInstruction: {
        cashReversalCents: '400',
        cardReversalCents: '0',
        creditReversalCents: '800',
      },
      reimbursementInstruction: { cashCents: '400', cardCents: '0' },
      stockEffectAck: 'defer_to_count',
      reasonCode,
    }),
  });
  assert.equal(authorized.code, 'refund_authorized', JSON.stringify(authorized));
  const id = authorized.metadata.entity_refs.find((ref) => ref.type === 'refund_authorization')?.id;
  for (const [method, cents] of [['cash', '800']]) {
    const started = await mustRpc(imm1Worker.token, 'sale_refund_attempt_start', {
      p_envelope: envelope(imm1Worker, imm1WorkerDevice, 'sale.refund.attempt_start', {
        authorizationId: id,
        method,
        expectedAmountCents: cents,
      }),
    });
    const attemptId = started.metadata.entity_refs.find((ref) => ref.type === 'refund_attempt')?.id;
    assert.equal(
      (
        await mustRpc(imm1Worker.token, 'sale_refund_attempt_report', {
          p_envelope: envelope(imm1Worker, imm1WorkerDevice, 'sale.refund.attempt_report', {
            attemptId,
            outcome: 'executed',
          }),
        })
      ).code,
      'refund_attempt_reported',
    );
  }
  return {
    saleId: mixedCreditSale.saleId,
    authorizationId: id,
    executor: imm1Worker,
    executorId: imm1Worker.id,
    finalizeEnvelope: envelope(imm1Worker, imm1WorkerDevice, 'sale.refund.finalize', {
      authorizationId: id,
    }),
  };
}

const imm1MixedRefund = await mixedImmutabilityRefund('imm1_mixed_same_transaction_savepoint');
sql(`begin;
select set_config('request.jwt.claim.sub',${q(imm1MixedRefund.executorId)},true);
select public.sale_refund_finalize(${q(JSON.stringify(imm1MixedRefund.finalizeEnvelope))}::jsonb);
create function private.refund_imm1_expect(case_name text,expected_state text,expected_message text,attack_sql text)
returns void language plpgsql security definer set search_path=''
as $imm1$
declare before_facts jsonb; after_facts jsonb; failure_state text; failure_message text;
begin
  before_facts:=jsonb_build_object(
    'attempts',(select count(*) from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'reports',(select count(*) from private.sale_refund_attempt_reports where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'phase',(select count(*) from private.sale_refund_finalization_phases where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'completion',(select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'payouts',(select count(*) from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'reimbursements',(select count(*) from private.sale_refund_payout_reimbursements where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'reductions',(select count(*) from private.credit_obligation_reductions where shop_id=${q(shopId)}::uuid and sale_amendment_id in
      (select amendment_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid)),
    'restores',(select count(*) from public.inventory_movements where shop_id=${q(shopId)}::uuid and movement_type='refund_restore'
      and operation_id in (select completion_operation_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid)),
    'cash',(select count(*) from public.cash_movements where shop_id=${q(shopId)}::uuid and movement_type='cash_refund'
      and sale_refund_payout_id in (select id from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid)),
    'amendment',(select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(imm1MixedRefund.saleId)}::uuid and amendment_kind='refund'));
  begin
    execute attack_sql;
    raise exception 'IMM1_MUTATION_ACCEPTED:%',case_name using errcode='P0001';
  exception when others then
    get stacked diagnostics failure_state=returned_sqlstate,failure_message=message_text;
    if failure_state<>expected_state or failure_message<>expected_message then
      raise exception 'IMM1_WRONG_REJECTION:%:%:%',case_name,failure_state,failure_message using errcode='P0001';
    end if;
  end;
  after_facts:=jsonb_build_object(
    'attempts',(select count(*) from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'reports',(select count(*) from private.sale_refund_attempt_reports where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'phase',(select count(*) from private.sale_refund_finalization_phases where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'completion',(select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'payouts',(select count(*) from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'reimbursements',(select count(*) from private.sale_refund_payout_reimbursements where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid),
    'reductions',(select count(*) from private.credit_obligation_reductions where shop_id=${q(shopId)}::uuid and sale_amendment_id in
      (select amendment_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid)),
    'restores',(select count(*) from public.inventory_movements where shop_id=${q(shopId)}::uuid and movement_type='refund_restore'
      and operation_id in (select completion_operation_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid)),
    'cash',(select count(*) from public.cash_movements where shop_id=${q(shopId)}::uuid and movement_type='cash_refund'
      and sale_refund_payout_id in (select id from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(imm1MixedRefund.authorizationId)}::uuid)),
    'amendment',(select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(imm1MixedRefund.saleId)}::uuid and amendment_kind='refund'));
  if before_facts is distinct from after_facts then raise exception 'IMM1_REJECTED_ATTACK_CHANGED_FACTS:%',case_name using errcode='P0001'; end if;
end
$imm1$;
select private.refund_imm1_expect('payout','42501','refund financial child requires an open canonical phase',
  ${q(`insert into private.sale_refund_payouts select shop_id,pg_catalog.gen_random_uuid(),authorization_id,sale_id,amendment_id,attempt_id,method,execution_session_id,attempt_outcome,amount_cents,tender_reversal_cents,reimbursement_cents,custody_state,completion_operation_id,event_session_id,actor_user_id,recorded_at,pg_catalog.pg_current_xact_id() from private.sale_refund_payouts where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid limit 1`)});
select private.refund_imm1_expect('completion','42501','refund financial child requires an open canonical phase',
  ${q(`insert into private.sale_refund_completions select shop_id,authorization_id,sale_id,amendment_id,amendment_kind,completion_operation_id,event_session_id,actor_user_id,actor_role,completion_path,recorded_at,pg_catalog.pg_current_xact_id() from private.sale_refund_completions where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid`)});
select private.refund_imm1_expect('line','42501','refund plan is sealed or lacks canonical authorisation provenance',
  ${q(`insert into private.sale_refund_authorization_lines select shop_id,authorization_id,sale_id,line_number+1,source_type,original_sale_line_id,original_amendment_line_id,product_id,product_kind,quantity,planned_value_cents,return_disposition,pg_catalog.pg_current_xact_id() from private.sale_refund_authorization_lines where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid limit 1`)});
select private.refund_imm1_expect('leg','42501','refund plan is sealed or lacks canonical authorisation provenance',
  ${q(`insert into private.sale_refund_authorization_legs(shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,creation_xid) select shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,pg_catalog.pg_current_xact_id() from private.sale_refund_authorization_legs where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid limit 1`)});
select private.refund_imm1_expect('attempt','42501','refund attempt lacks canonical live-leg authority',
  ${q(`insert into private.sale_refund_attempts select shop_id,pg_catalog.gen_random_uuid(),authorization_id,sale_id,method,amount_cents,start_operation_id,execution_session_id,started_by,started_role,authority_basis,clock_timestamp(),'unresolved',null,pg_catalog.pg_current_xact_id() from private.sale_refund_attempts where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid limit 1`)});
select private.refund_imm1_expect('report','42501','refund report lacks unresolved attributable attempt',
  ${q(`insert into private.sale_refund_attempt_reports select shop_id,attempt_id,authorization_id,sale_id,seq+1,reported_outcome,operation_id,report_session_id,reporter_user_id,reporter_role,external_reference,clock_timestamp(),pg_catalog.pg_current_xact_id() from private.sale_refund_attempt_reports where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid limit 1`)});
select private.refund_imm1_expect('reimbursement','42501','refund financial child requires an open canonical phase',
  ${q(`insert into private.sale_refund_payout_reimbursements select shop_id,payout_id,authorization_id,sale_id,customer_id,obligation_id,method,reimbursement_cents,pg_catalog.pg_current_xact_id() from private.sale_refund_payout_reimbursements where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid limit 1`)});
select private.refund_imm1_expect('reduction','42501','credit reduction requires trusted amendment provenance',
  ${q(`select set_config('avyl.credit_reduction_write','${shopId}:'||(select sale_amendment_id::text from private.credit_obligation_reductions where shop_id='${shopId}'::uuid and sale_id='${imm1MixedRefund.saleId}'::uuid limit 1)||':'||(select operation_id::text from public.sale_amendments where shop_id='${shopId}'::uuid and id=(select sale_amendment_id from private.credit_obligation_reductions where shop_id='${shopId}'::uuid and sale_id='${imm1MixedRefund.saleId}'::uuid limit 1))||':'||pg_catalog.pg_current_xact_id()::text,true); insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents) select pg_catalog.gen_random_uuid(),shop_id,customer_id,obligation_id,sale_id,sale_amendment_id,amount_cents from private.credit_obligation_reductions where shop_id='${shopId}'::uuid and sale_id='${imm1MixedRefund.saleId}'::uuid limit 1`)});
select private.refund_imm1_expect('phase','42501','refund finalisation phase lacks canonical operation',
  ${q(`insert into private.sale_refund_finalization_phases select shop_id,authorization_id,sale_id,amendment_id,operation_id,session_id,actor_user_id,actor_role,path,'open',clock_timestamp(),null,pg_catalog.pg_current_xact_id() from private.sale_refund_finalization_phases where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid`)});
select private.refund_imm1_expect('transition','42501','refund transition requires claimed canonical operation',
  ${q(`insert into private.sale_refund_authorization_transitions select shop_id,authorization_id,sale_id,seq+1,to_state,'executing',operation_id,session_id,actor_user_id,actor_role,'imm1_late_transition',clock_timestamp(),pg_catalog.pg_current_xact_id() from private.sale_refund_authorization_transitions where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid order by seq desc limit 1`)});
select private.refund_imm1_expect('cash-movement','23514','cash refund movement lacks completed payout phase',
  ${q(`insert into public.cash_movements(id,shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_refund_payout_id,sale_refund_payout_method) select pg_catalog.gen_random_uuid(),shop_id,operation_id,shop_session_id,actor_user_id,movement_type,amount_cents,direction,sale_refund_payout_id,sale_refund_payout_method from public.cash_movements where shop_id='${shopId}'::uuid and movement_type='cash_refund' and sale_refund_payout_id in (select id from private.sale_refund_payouts where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid) limit 1`)});
select private.refund_imm1_expect('amendment-line','23514','refund amendment child requires open phase',
  ${q(`insert into public.sale_amendment_lines(id,shop_id,amendment_id,sale_id,line_number,line_role,original_sale_line_id,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id,original_amendment_line_id,inventory_effect_state,overlap_count_id,return_disposition) select pg_catalog.gen_random_uuid(),shop_id,amendment_id,sale_id,line_number+10,line_role,original_sale_line_id,product_id,product_name,product_kind,unit_code,pricing_mode,quantity,unit_price_cents,line_total_cents,product_price_id,original_amendment_line_id,inventory_effect_state,overlap_count_id,return_disposition from public.sale_amendment_lines where shop_id='${shopId}'::uuid and amendment_id=(select amendment_id from private.sale_refund_completions where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid) limit 1`)});
select private.refund_imm1_expect('amendment-tender','23514','refund amendment child requires open phase',
  ${q(`insert into public.sale_amendment_tenders(shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state) select shop_id,amendment_id,sale_id,tender_type,effect_type,amount_cents,direction,custody_state from public.sale_amendment_tenders where shop_id='${shopId}'::uuid and amendment_id=(select amendment_id from private.sale_refund_completions where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid) limit 1`)});
select private.refund_imm1_expect('refund-restore','23514','refund restore lacks canonical open phase',
  ${q(`select set_config('avyl.operation_claim','${shopId}:'||(select completion_operation_id::text from private.sale_refund_completions where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid),true); select set_config('avyl.operation_execute','${shopId}:'||(select completion_operation_id::text from private.sale_refund_completions where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid),true); select set_config('avyl.inventory_write','${shopId}:'||(select completion_operation_id::text from private.sale_refund_completions where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid),true); insert into public.inventory_movements(shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,sale_amendment_line_id,operation_id,shop_session_id,actor_user_id) select shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,sale_amendment_line_id,operation_id,shop_session_id,actor_user_id from public.inventory_movements where shop_id='${shopId}'::uuid and movement_type='refund_restore' and operation_id=(select completion_operation_id from private.sale_refund_completions where shop_id='${shopId}'::uuid and authorization_id='${imm1MixedRefund.authorizationId}'::uuid) limit 1`)});
drop function private.refund_imm1_expect(text,text,text,text);
commit;`);
const imm1MixedFacts = JSON.parse(
  refundAuthorizationFactSnapshot(shopId, imm1MixedRefund.authorizationId),
);
assert.deepEqual(
  {
    authorizations: imm1MixedFacts.authorization,
    lines: imm1MixedFacts.lines,
    legs: imm1MixedFacts.legs,
    creditBindings: imm1MixedFacts.creditBindings,
    attempts: imm1MixedFacts.attempts,
    reports: imm1MixedFacts.reports,
    phases: imm1MixedFacts.phases,
    completions: imm1MixedFacts.completions,
    payouts: imm1MixedFacts.payouts,
    reimbursements: imm1MixedFacts.reimbursements,
    amendments: imm1MixedFacts.amendments,
    reductions: imm1MixedFacts.reductions,
    cashRefunds: imm1MixedFacts.cashRefunds,
    restores: imm1MixedFacts.restores,
  },
  {
    authorizations: 1,
    lines: 1,
    legs: 1,
    creditBindings: 1,
    attempts: 1,
    reports: 1,
    phases: 1,
    completions: 1,
    payouts: 1,
    reimbursements: 1,
    amendments: 1,
    reductions: 1,
    cashRefunds: 1,
    restores: 1,
  },
  'IMM-1 cash-only savepoint attacks preserve one canonical reduction, one obligation-bound reimbursement, and one payout',
);
immutabilityMatrixResults.push('IMM-1-MIXED-SAVEPOINT-MATRIX:PASS');

const imm1RollbackRefund = await mixedImmutabilityRefund('imm1_mixed_full_rollback_variant');
const imm1RollbackBefore = refundAuthorizationFactSnapshot(
  shopId,
  imm1RollbackRefund.authorizationId,
);
let imm1FullRollbackError = '';
try {
  sql(`begin;
select set_config('request.jwt.claim.sub',${q(imm1RollbackRefund.executorId)},true);
select public.sale_refund_finalize(${q(JSON.stringify(imm1RollbackRefund.finalizeEnvelope))}::jsonb);
insert into private.sale_refund_authorization_legs
  (shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,creation_xid)
  select shop_id,authorization_id,sale_id,method,tender_reversal_cents,reimbursement_cents,pg_catalog.pg_current_xact_id()
  from private.sale_refund_authorization_legs where shop_id=${q(shopId)}::uuid
    and authorization_id=${q(imm1RollbackRefund.authorizationId)}::uuid limit 1;
commit;`);
} catch (error) {
  imm1FullRollbackError = String(error.stderr ?? error.message);
}
assert.match(
  imm1FullRollbackError,
  /refund plan is sealed or lacks canonical authorisation provenance/,
  'IMM-1 full-transaction variant fails on the intended sealed-plan guard',
);
assert.equal(
  refundAuthorizationFactSnapshot(shopId, imm1RollbackRefund.authorizationId),
  imm1RollbackBefore,
  'IMM-1 full rollback variant leaves the refund EXECUTED with no finalisation facts committed',
);
immutabilityMatrixResults.push('IMM-1-MIXED-FULL-TRANSACTION-ROLLBACK:PASS');
assert.equal(
  (
    await mustRpc(imm1RollbackRefund.executor.token, 'sale_refund_finalize', {
      p_envelope: imm1RollbackRefund.finalizeEnvelope,
    })
  ).code,
  'refund_completed',
  'IMM-1 full-rollback fixture is then recovered through the normal finalization RPC',
);

const closingRaceOwner = await newUser('refund-closing-race-owner');
const closingRaceDevice = uuid();
const closingRaceMembership = await admin('/rest/v1/shop_memberships', 'POST', {
  shop_id: shopId,
  user_id: closingRaceOwner.id,
  role: 'owner',
});
assert.equal(
  closingRaceMembership.response.status,
  201,
  JSON.stringify(closingRaceMembership.body),
);
await mustRpc(closingRaceOwner.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: closingRaceDevice,
});
const closingRaceMembershipRows = await request(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${closingRaceOwner.id}&select=id`,
  {
    token: closingRaceOwner.token,
  },
);
closingRaceOwner.membershipId = closingRaceMembershipRows.body[0].id;
// F1/F2 review regressions: expiration releases only untouched authorizations.
async function mixedCardCashSale() {
  const saleId = uuid();
  const saleLineId = uuid();
  const result = await mustRpc(closingRaceOwner.token, 'create_sale', {
    p_envelope: envelope(
      closingRaceOwner,
      closingRaceDevice,
      'sale.create',
      {
        saleId,
        payments: [
          { paymentId: uuid(), method: 'cash', amountCents: '600' },
          { paymentId: uuid(), method: 'card', amountCents: '600', terminalApproved: true },
        ],
        lines: [
          {
            lineId: saleLineId,
            productId,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId,
            expectedLineTotalCents: '1200',
          },
        ],
      },
      uuid(),
      2,
    ),
  });
  assert.equal(result.code, 'sale_recorded', JSON.stringify(result));
  return { saleId, saleLineId };
}
function forceRefundExpiry(authId) {
  sql(`begin;
    set local session_replication_role=replica;
    update private.sale_refund_authorizations set authorized_at=clock_timestamp()-interval '25 hours',
      expires_at=clock_timestamp()-interval '1 hour'
      where shop_id=${q(shopId)}::uuid and id=${q(authId)}::uuid;
    set local session_replication_role=origin;
    commit;`);
}
function mixedRefundPayload(sale) {
  return {
    saleId: sale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: sale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '600',
      cardReversalCents: '600',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'expiry_recovery',
  };
}
function cashRefundPayload(sale, reasonCode) {
  return {
    saleId: sale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: sale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode,
  };
}
function saleCorrectionPayload(sale) {
  return {
    saleId: sale.saleId,
    expectedRevision: 0,
    lineCorrections: [
      {
        sourceType: 'sale_line',
        sourceLineId: sale.saleLineId,
        reverseQuantityThousandths: '1000',
        replacement: {
          productId: correctionReplacementProductId,
          quantityThousandths: '1000',
          pricingMode: 'fixed',
          priceId: correctionReplacementPriceId,
        },
      },
    ],
    effectiveTenderCents: { cash: '1200', card: '0', credit: '0' },
    stockEffectAck: 'none',
  };
}
async function executeAttempt(actor, method, authorizationId, cents, outcome = 'executed') {
  const started = await mustRpc(actor.token, 'sale_refund_attempt_start', {
    p_envelope: envelope(
      actor,
      actor === owner ? closingRaceDevice : workerDevice,
      'sale.refund.attempt_start',
      {
        authorizationId,
        method,
        expectedAmountCents: cents,
      },
    ),
  });
  assert.equal(started.code, 'refund_attempt_started', JSON.stringify(started));
  const attemptId = started.metadata.entity_refs.find((ref) => ref.type === 'refund_attempt')?.id;
  return {
    attemptId,
    report: await mustRpc(actor.token, 'sale_refund_attempt_report', {
      p_envelope: envelope(
        actor,
        actor === owner ? closingRaceDevice : workerDevice,
        'sale.refund.attempt_report',
        {
          attemptId,
          outcome,
        },
      ),
    }),
  };
}

// M2: an external execution keeps the credit reduction reserved after nominal expiry.
const expiryCreditSale = await creditSale(
  'executing reservation after expiry',
  [
    { paymentId: uuid(), method: 'cash', amountCents: '600' },
    { paymentId: uuid(), method: 'credit', amountCents: '600' },
  ],
  null,
  worker,
  workerDevice,
  closingRaceOwner,
);
const expiryCreditPayload = {
  saleId: expiryCreditSale.saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: expiryCreditSale.saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '600',
    cardReversalCents: '0',
    creditReversalCents: '600',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'expired_credit_reservation',
};
const expiryCreditAuth = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.refund.authorize',
    expiryCreditPayload,
  ),
});
assert.equal(expiryCreditAuth.code, 'refund_authorized', JSON.stringify(expiryCreditAuth));
const expiryCreditAuthId = expiryCreditAuth.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const expiryCreditAttemptStart = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
    authorizationId: expiryCreditAuthId,
    method: 'cash',
    expectedAmountCents: '600',
  }),
});
assert.equal(
  expiryCreditAttemptStart.code,
  'refund_attempt_started',
  JSON.stringify(expiryCreditAttemptStart),
);
const expiryCreditAttemptId = expiryCreditAttemptStart.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
assert.equal(
  sql(
    `select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiryCreditAuthId)}::uuid`,
  ),
  'executing',
  'unresolved external attempt advances the refund to EXECUTING',
);
assert.equal(
  sql(
    `select outcome from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and id=${q(expiryCreditAttemptId)}::uuid`,
  ),
  'unresolved',
  'M2 reservation fixture leaves the external effect unresolved',
);
forceRefundExpiry(expiryCreditAuthId);
assert.equal(
  sql(
    `select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiryCreditAuthId)}::uuid`,
  ),
  'executing',
  'nominal expiry does not release an unresolved external effect',
);
const expiryCreditReservationBefore = refundAuthorizationFactSnapshot(shopId, expiryCreditAuthId);
const expiryCreditReservationSQL =
  sql(`select planned_reduction_cents::text from private.sale_refund_authorizations a
  join private.sale_refund_authorization_credit c on c.shop_id=a.shop_id and c.authorization_id=a.id
  where a.shop_id=${q(shopId)}::uuid and a.id=${q(expiryCreditAuthId)}::uuid
    and c.obligation_id=(select id from public.credit_obligations where shop_id=${q(shopId)}::uuid and sale_id=${q(expiryCreditSale.saleId)}::uuid)
    and a.current_state in ('authorized','executing','executed')
    and (a.current_state<>'authorized' or a.expires_at>clock_timestamp())`);
assert.equal(
  expiryCreditReservationSQL,
  '600',
  'expired EXECUTING refund still reserves exactly 600 cents by obligation',
);
const expiryCreditAuthorizerSource = sql(
  `select pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure)`,
);
assert.match(
  expiryCreditAuthorizerSource,
  /a\.current_state in \('authorized','executing','executed'\)\s+and \(a\.current_state<>'authorized' or a\.expires_at>clock_timestamp\(\)\)/,
  'authorizer reservation query uses state-aware expiry semantics',
);
const expiryCreditPlanSource = sql(
  `select pg_get_functiondef('private.assert_refund_plan(uuid,uuid)'::regprocedure)`,
);
assert.match(
  expiryCreditPlanSource,
  /a\.current_state in \('authorized','executing','executed'\)\s+and \(a\.current_state<>'authorized' or a\.expires_at>clock_timestamp\(\)\)/,
  'plan assertion uses matching state-aware expiry semantics',
);
const expiryCreditObligationId = sql(`select id::text from public.credit_obligations
  where shop_id=${q(shopId)}::uuid and sale_id=${q(expiryCreditSale.saleId)}::uuid`);
const expiryCreditAuthorizerMutationSnapshot = refundAuthorizationFactSnapshot(
  shopId,
  expiryCreditAuthId,
);
const expiryCreditAuthorizerMutationProbe = sql(`begin;
do $m2_authorizer_reservation_mutation$
declare original_source text; mutant_source text; live_source text; query_text text; mutant_query text;
  query_start integer; query_end integer; state_predicate text; defective_predicate text;
  correct_reserved numeric; defective_reserved numeric;
begin
  original_source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  query_start:=pg_catalog.strpos(original_source,'select coalesce(sum(a.planned_reduction_cents::numeric),0) into reserved_credit');
  if query_start=0 then raise exception 'M2_AUTHORIZE_RESERVATION_QUERY_ANCHOR_MISSING'; end if;
  query_end:=pg_catalog.strpos(pg_catalog.substr(original_source,query_start),';')+query_start-1;
  if query_end<query_start then raise exception 'M2_AUTHORIZE_RESERVATION_QUERY_TERMINATOR_MISSING'; end if;
  query_text:=pg_catalog.substr(original_source,query_start,query_end-query_start);
  state_predicate:='and (a.current_state<>''authorized'' or a.expires_at>clock_timestamp())';
  defective_predicate:='and a.expires_at>clock_timestamp()';
  if pg_catalog.strpos(query_text,state_predicate)=0
    or pg_catalog.strpos(query_text,'c.obligation_id=obligation')=0
    or pg_catalog.strpos(query_text,'c.shop_id=shop')=0 then
    raise exception 'M2_AUTHORIZE_RESERVATION_PREDICATE_OR_BINDING_ANCHOR_MISSING';
  end if;
  query_text:=pg_catalog.replace(query_text,
    'select coalesce(sum(a.planned_reduction_cents::numeric),0) into reserved_credit',
    'select coalesce(sum(a.planned_reduction_cents::numeric),0)');
  query_text:=pg_catalog.replace(query_text,'c.shop_id=shop','c.shop_id=$1');
  query_text:=pg_catalog.replace(query_text,'c.obligation_id=obligation','c.obligation_id=$2');
  execute query_text into correct_reserved using ${q(shopId)}::uuid,${q(expiryCreditObligationId)}::uuid;
  if correct_reserved<>600 then raise exception 'M2_AUTHORIZE_CORRECT_PREDICATE_EXPECTED_600_GOT:%',correct_reserved; end if;

  mutant_query:=pg_catalog.replace(pg_catalog.substr(original_source,query_start,query_end-query_start),
    state_predicate,defective_predicate);
  if mutant_query=pg_catalog.substr(original_source,query_start,query_end-query_start)
    or pg_catalog.strpos(mutant_query,defective_predicate)=0 then raise exception 'M2_AUTHORIZE_PREDICATE_MUTATION_NOT_INSTALLED'; end if;
  mutant_source:=pg_catalog.substr(original_source,1,query_start-1)||mutant_query||pg_catalog.substr(original_source,query_end);
  execute mutant_source;
  live_source:=pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure);
  if live_source=original_source then raise exception 'M2_AUTHORIZE_FUNCTION_MUTATION_NOT_VISIBLE'; end if;
  query_text:=pg_catalog.replace(mutant_query,
    'select coalesce(sum(a.planned_reduction_cents::numeric),0) into reserved_credit',
    'select coalesce(sum(a.planned_reduction_cents::numeric),0)');
  query_text:=pg_catalog.replace(query_text,'c.shop_id=shop','c.shop_id=$1');
  query_text:=pg_catalog.replace(query_text,'c.obligation_id=obligation','c.obligation_id=$2');
  execute query_text into defective_reserved using ${q(shopId)}::uuid,${q(expiryCreditObligationId)}::uuid;
  if defective_reserved<>0 then raise exception 'M2_AUTHORIZE_MUTANT_EXPECTED_0_GOT:%',defective_reserved; end if;

  execute original_source;
  if pg_catalog.pg_get_functiondef('public.sale_refund_authorize(jsonb)'::regprocedure) is distinct from original_source then
    raise exception 'M2_AUTHORIZE_FUNCTION_RESTORE_FAILED';
  end if;
  perform pg_catalog.set_config('test.m2_authorizer_reservation_mutation','600_to_0_pass',true);
end
$m2_authorizer_reservation_mutation$;
select current_setting('test.m2_authorizer_reservation_mutation');
rollback;`);
assert.match(
  expiryCreditAuthorizerMutationProbe,
  /600_to_0_pass/,
  'anchor-checked production reservation query includes 600 cents; its installed expiry mutant excludes the expired EXECUTING reservation and is restored',
);
assert.equal(
  refundAuthorizationFactSnapshot(shopId, expiryCreditAuthId),
  expiryCreditAuthorizerMutationSnapshot,
  'rollback-only authorizer predicate mutation leaves refund facts unchanged',
);
const expiryCreditRepaymentEnvelope = envelope(worker, workerDevice, 'credit.repayment.record', {
  repaymentId: uuid(),
  customerId: expiryCreditSale.customerId,
  method: 'cash',
  amountCents: '1',
});
const expiryCreditRepayment = await mustRpc(worker.token, 'record_credit_repayment', {
  p_envelope: expiryCreditRepaymentEnvelope,
});
assert.equal(
  expiryCreditRepayment.code,
  'credit_refund_pending',
  'one cent cannot consume a fully reserved obligation after nominal expiry',
);
const expiryCreditCompeting = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.refund.authorize',
    expiryCreditPayload,
  ),
});
assert.equal(
  expiryCreditCompeting.code,
  'refund_authorization_open',
  'same-sale replacement control is blocked by sale exclusivity; this result is not counted as reservation proof',
);
const expiryCreditSecondSale = await creditSale(
  'M2 separate obligation control',
  [
    { paymentId: uuid(), method: 'cash', amountCents: '600' },
    { paymentId: uuid(), method: 'credit', amountCents: '600' },
  ],
  expiryCreditSale.customerId,
);
const expiryCreditObligations = JSON.parse(
  sql(`select jsonb_build_object(
  'first',(select id::text from public.credit_obligations where shop_id=${q(shopId)}::uuid and sale_id=${q(expiryCreditSale.saleId)}::uuid),
  'second',(select id::text from public.credit_obligations where shop_id=${q(shopId)}::uuid and sale_id=${q(expiryCreditSecondSale.saleId)}::uuid),
  'binding_fk',(select pg_get_constraintdef(oid) from pg_constraint where conrelid='private.sale_refund_authorization_credit'::regclass
    and pg_get_constraintdef(oid) like 'FOREIGN KEY (shop_id, customer_id, obligation_id, sale_id)%')
)::text`),
);
assert.notEqual(
  expiryCreditObligations.first,
  expiryCreditObligations.second,
  'the same customer receives distinct canonical obligations for distinct credit sales',
);
assert.match(
  expiryCreditObligations.binding_fk,
  /obligation_id, sale_id\)/,
  'refund credit binding structurally requires its obligation sale_id to match the refund sale_id',
);
const expiryCreditSecondSalePayload = {
  saleId: expiryCreditSecondSale.saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: expiryCreditSecondSale.saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '600',
    cardReversalCents: '0',
    creditReversalCents: '600',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'm2_distinct_obligation',
};
const expiryCreditSecondSaleAuth = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.refund.authorize',
    expiryCreditSecondSalePayload,
  ),
});
assert.equal(
  expiryCreditSecondSaleAuth.code,
  'refund_authorized',
  'a different sale does not contend for the first sale’s per-obligation reservation',
);
const expiryCreditSecondSaleAuthId = expiryCreditSecondSaleAuth.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
assert.equal(
  sql(
    `select planned_reduction_cents::text from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiryCreditSecondSaleAuthId)}::uuid`,
  ),
  '600',
  'the second sale reserves its own 600-cent obligation, proving it is not the requested shared-obligation competition',
);
const expiryCreditSecondSaleCancel = await mustRpc(closingRaceOwner.token, 'sale_refund_cancel', {
  p_envelope: envelope(closingRaceOwner, closingRaceDevice, 'sale.refund.cancel', {
    authorizationId: expiryCreditSecondSaleAuthId,
    reasonCode: 'm2_distinct_obligation_control',
  }),
});
assert.equal(
  expiryCreditSecondSaleCancel.code,
  'refund_cancelled',
  'diagnostic second-sale plan is safely cancelled without an external attempt',
);
assert.equal(
  refundAuthorizationFactSnapshot(shopId, expiryCreditAuthId),
  expiryCreditReservationBefore,
  'rejected repayment and competing authorization leave the refund facts unchanged',
);

const expiryCreditMutationEnvelope = envelope(worker, workerDevice, 'credit.repayment.record', {
  repaymentId: uuid(),
  customerId: expiryCreditSale.customerId,
  method: 'cash',
  amountCents: '1',
});
const expiryCreditMutationProbe = sql(`begin;
do $m2_reservation_mutation$
declare source text; needle text; replacement text;
begin
  source:=pg_catalog.pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure);
  needle:=$needle$available:=greatest(allocated-reserved,0);$needle$;
  replacement:=$replacement$available:=allocated;$replacement$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'M2_REPAYMENT_MUTATION_ANCHOR_MISSING'; end if;
  execute pg_catalog.replace(source,needle,replacement);
end
$m2_reservation_mutation$;
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(worker.id)},true);
select set_config('request.jwt.claim.role','authenticated',true);
select 'MUTANT_REPAYMENT:'||(public.record_credit_repayment(${q(JSON.stringify(expiryCreditMutationEnvelope))}::jsonb)->>'code');
set local role postgres;
do $m2_plan_assertion$
declare state text; message text;
begin
  begin
    perform private.assert_refund_plan(${q(shopId)}::uuid,${q(expiryCreditAuthId)}::uuid);
    raise exception 'M2_EXPIRED_RESERVATION_MUTATION_NOT_DETECTED';
  exception when check_violation then
    get stacked diagnostics state=returned_sqlstate,message=message_text;
    if state<>'23514' or message<>'credit_refund_reservation_invalid' then
      raise exception 'M2_WRONG_PLAN_ASSERTION:%:%',state,message;
    end if;
  end;
end
$m2_plan_assertion$;
select 'MUTANT_ASSERTION:credit_refund_reservation_invalid';
rollback;`);
assert.match(
  expiryCreditMutationProbe,
  /MUTANT_REPAYMENT:repayment_recorded/,
  'reservation mutant executes repayment and consumes one cent',
);
assert.match(
  expiryCreditMutationProbe,
  /MUTANT_ASSERTION:credit_refund_reservation_invalid/,
  'state-aware refund-plan assertion detects expired reservation consumption',
);
assert.equal(
  sql(`select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(expiryCreditSale.customerId)}::uuid)
  where sale_id=${q(expiryCreditSale.saleId)}::uuid`),
  '600',
  'M2 rollback restores the 600-cent reserved obligation',
);
assert.equal(
  sql(
    `select count(*) from public.credit_repayments where shop_id=${q(shopId)}::uuid and id=${q(expiryCreditMutationEnvelope.payload.repaymentId)}::uuid`,
  ),
  '0',
  'M2 rollback leaves no repayment fact',
);
const expiryCreditRecoveredReport = await mustRpc(worker.token, 'sale_refund_attempt_report', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
    attemptId: expiryCreditAttemptId,
    outcome: 'executed',
    externalReference: `m2-recovery-${uuid()}`,
  }),
});
assert.equal(
  expiryCreditRecoveredReport.code,
  'refund_attempt_reported',
  JSON.stringify(expiryCreditRecoveredReport),
);
assert.equal(
  sql(`select count(*) from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and authorization_id=${q(expiryCreditAuthId)}::uuid
  and method='cash' and outcome='executed'`),
  '1',
  'recovery reports the existing physical attempt instead of creating a second payout attempt',
);
const expiryCreditFinalize = await mustRpc(worker.token, 'sale_refund_finalize', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.finalize', {
    authorizationId: expiryCreditAuthId,
  }),
});
assert.equal(expiryCreditFinalize.code, 'refund_completed', JSON.stringify(expiryCreditFinalize));
assert.deepEqual(
  JSON.parse(
    sql(`select jsonb_build_object(
  'state',(select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiryCreditAuthId)}::uuid),
  'reductions',(select coalesce(sum(amount_cents),0)::text from private.credit_obligation_reductions where shop_id=${q(shopId)}::uuid
    and sale_amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and authorization_id=${q(expiryCreditAuthId)}::uuid)),
  'payouts',(select count(*)::text from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(expiryCreditAuthId)}::uuid),
  'remaining',(select remaining_cents::text from private.checked_credit_obligation_ledger(${q(shopId)}::uuid,${q(expiryCreditSale.customerId)}::uuid)
    where sale_id=${q(expiryCreditSale.saleId)}::uuid))::text`),
  ),
  { state: 'completed', reductions: '600', payouts: '1', remaining: '0' },
  'M2 recovery finalizes once with exact credit reduction and payout',
);

const unexpiredAuthorizedSale = await cashSale(closingRaceOwner, closingRaceDevice);
const unexpiredAuthorized = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.refund.authorize',
    cashRefundPayload(unexpiredAuthorizedSale, 's3a_unexpired_authorized'),
  ),
});
assert.equal(unexpiredAuthorized.code, 'refund_authorized', JSON.stringify(unexpiredAuthorized));
const unexpiredAuthorizedId = unexpiredAuthorized.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
assert.equal(
  sql(
    `select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(unexpiredAuthorizedId)}::uuid`,
  ),
  'authorized',
  'unexpired authorization fixture is live and still authorized',
);
const unexpiredAuthorizedCorrection = await mustRpc(closingRaceOwner.token, 'correct_sale', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.correct',
    saleCorrectionPayload(unexpiredAuthorizedSale),
  ),
});
assert.equal(
  unexpiredAuthorizedCorrection.code,
  'sale_refund_pending',
  'live unexpired authorized refund prevents sale correction',
);
assert.equal(
  sql(
    `select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(unexpiredAuthorizedSale.saleId)}::uuid`,
  ),
  '0',
  'pending-refund rejection creates no sale amendment',
);

const expiredAuthorizedSale = await cashSale(closingRaceOwner, closingRaceDevice);
const expiredAuthorized = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.refund.authorize',
    cashRefundPayload(expiredAuthorizedSale, 's3a_expired_authorized'),
  ),
});
assert.equal(expiredAuthorized.code, 'refund_authorized', JSON.stringify(expiredAuthorized));
const expiredAuthorizedId = expiredAuthorized.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
forceRefundExpiry(expiredAuthorizedId);
assert.equal(
  sql(
    `select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiredAuthorizedId)}::uuid`,
  ),
  'authorized',
  'expiry changes the deadline without changing the canonical authorization state',
);
const expiredAuthorizedCorrection = await mustRpc(closingRaceOwner.token, 'correct_sale', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.correct',
    saleCorrectionPayload(expiredAuthorizedSale),
  ),
});
assert.equal(
  expiredAuthorizedCorrection.code,
  'sale_corrected',
  'expired untouched authorized refund no longer blocks a valid sale correction',
);

const expiryMixedSale = await mixedCardCashSale();
const expiryMixedAuth = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.refund.authorize',
    mixedRefundPayload(expiryMixedSale),
  ),
});
assert.equal(expiryMixedAuth.code, 'refund_authorized');
const expiryMixedAuthId = expiryMixedAuth.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const expiryCash = await executeAttempt(worker, 'cash', expiryMixedAuthId, '1200');
assert.equal(expiryCash.report.code, 'refund_attempt_reported');
assert.equal(
  sql(
    `select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiryMixedAuthId)}::uuid`,
  ),
  'executed',
  'expired executed case retains its canonical executed state before correction',
);
forceRefundExpiry(expiryMixedAuthId);
const expiryCorrection = await mustRpc(closingRaceOwner.token, 'correct_sale', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.correct',
    {
      saleId: expiryMixedSale.saleId,
      expectedRevision: 0,
      lineCorrections: [
        {
          sourceType: 'sale_line',
          sourceLineId: expiryMixedSale.saleLineId,
          reverseQuantityThousandths: '1000',
          replacement: {
            productId: correctionReplacementProductId,
            quantityThousandths: '1000',
            pricingMode: 'fixed',
            priceId: correctionReplacementPriceId,
          },
        },
      ],
      effectiveTenderCents: { cash: '600', card: '600', credit: '0' },
      stockEffectAck: 'none',
    },
    uuid(),
    1,
  ),
});
assert.equal(
  expiryCorrection.code,
  'sale_refund_pending',
  'executed cash refund retains sale protection after expiration',
);
const executedReplacement = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.refund.authorize',
    mixedRefundPayload(expiryMixedSale),
  ),
});
assert.equal(
  executedReplacement.code,
  'refund_authorization_open',
  'an executed cash refund is never lazily cancelled after expiry',
);
const directAmendmentsBefore = sql(
  `select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(expiryMixedSale.saleId)}::uuid`,
);
rejectRefundMutation(
  'F1-direct-correction-amendment',
  shopId,
  `insert into public.sale_amendments(id,shop_id,sale_id,amendment_kind)
  values(pg_catalog.gen_random_uuid(),${q(shopId)}::uuid,${q(expiryMixedSale.saleId)}::uuid,'correction');`,
  '23514',
  'sale_refund_pending',
);
assert.equal(
  sql(
    `select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(expiryMixedSale.saleId)}::uuid`,
  ),
  directAmendmentsBefore,
  'direct correction-amendment insert after expiry leaves amendment facts unchanged',
);
const expiryFinancialBefore = refundAuthorizationFactSnapshot(shopId, expiryMixedAuthId);
const expiryCashDuplicate = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
    authorizationId: expiryMixedAuthId,
    method: 'cash',
    expectedAmountCents: '600',
  }),
});
assert.equal(
  expiryCashDuplicate.code,
  'refund_state_invalid',
  'one executed cash payout cannot be split into a second leg after expiry',
);
const expiryFinalize = await mustRpc(worker.token, 'sale_refund_finalize', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.finalize', {
    authorizationId: expiryMixedAuthId,
  }),
});
assert.equal(expiryFinalize.code, 'refund_completed', JSON.stringify(expiryFinalize));
assert.equal(
  sql(
    `select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiryMixedAuthId)}::uuid`,
  ),
  'completed',
  'executed refund completes after expiry with no revision mismatch',
);
assert.notEqual(
  refundAuthorizationFactSnapshot(shopId, expiryMixedAuthId),
  expiryFinancialBefore,
  'recovery adds only the expected final financial facts',
);
assert.equal(
  sql(
    `select count(*) from private.sale_refund_payouts where shop_id=${q(shopId)}::uuid and authorization_id=${q(expiryMixedAuthId)}::uuid`,
  ),
  '1',
  'one cash payout is recorded for the full refund while original tender allocation remains separate',
);
const expiryTenderSnapshot = () =>
  sql(`select coalesce(jsonb_agg(jsonb_build_object('type',tender_type,'cents',amount_cents::text,'direction',direction)
  order by tender_type),'[]'::jsonb)::text from public.sale_amendment_tenders where shop_id=${q(shopId)}::uuid
  and amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(shopId)}::uuid
    and authorization_id=${q(expiryMixedAuthId)}::uuid)`);
const expiryTenderBeforeMutation = expiryTenderSnapshot();
let tenderSplitCommitError = '';
try {
  sql(`begin;
    alter table private.sale_refund_authorizations disable trigger sale_refund_authorizations_state_guard;
    alter table public.sale_amendment_tenders disable trigger sale_amendment_tenders_guard;
    update private.sale_refund_authorizations set expires_at=expires_at
      where shop_id=${q(shopId)}::uuid and id=${q(expiryMixedAuthId)}::uuid;
    update public.sale_amendment_tenders set amount_cents=amount_cents+1
      where shop_id=${q(shopId)}::uuid and amendment_id=(select amendment_id from private.sale_refund_completions
        where shop_id=${q(shopId)}::uuid and authorization_id=${q(expiryMixedAuthId)}::uuid) and tender_type='cash';
    update public.sale_amendment_tenders set amount_cents=amount_cents-1
      where shop_id=${q(shopId)}::uuid and amendment_id=(select amendment_id from private.sale_refund_completions
        where shop_id=${q(shopId)}::uuid and authorization_id=${q(expiryMixedAuthId)}::uuid) and tender_type='card';
    commit;`);
} catch (error) {
  tenderSplitCommitError = String(error.stderr ?? error.message);
}
assert.match(
  tenderSplitCommitError,
  /refund_tender_plan_conservation_failed/,
  'deferred F4 assertion rejects a wrong tender split even when the total reversal remains unchanged',
);
assert.equal(
  expiryTenderSnapshot(),
  expiryTenderBeforeMutation,
  'commit-time tender-split rejection rolls back both altered tender rows',
);
assert.equal(
  sql(
    `select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiryMixedAuthId)}::uuid`,
  ),
  'completed',
  'failed tender-split transaction leaves the completed authorization unchanged',
);

const expiryUnresolvedSale = await mixedCardCashSale();
const expiryUnresolvedAuth = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.refund.authorize',
    mixedRefundPayload(expiryUnresolvedSale),
  ),
});
const expiryUnresolvedId = expiryUnresolvedAuth.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const expiryUnresolvedStart = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_start', {
    authorizationId: expiryUnresolvedId,
    method: 'cash',
    expectedAmountCents: '1200',
  }),
});
assert.equal(expiryUnresolvedStart.code, 'refund_attempt_started');
forceRefundExpiry(expiryUnresolvedId);
assert.equal(
  sql(
    `select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiryUnresolvedId)}::uuid`,
  ),
  'executing',
  'expired unresolved case retains its canonical executing state before correction',
);
const unresolvedCorrection = await mustRpc(closingRaceOwner.token, 'correct_sale', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.correct',
    {
      saleId: expiryUnresolvedSale.saleId,
      expectedRevision: 0,
      lineCorrections: [
        {
          sourceType: 'sale_line',
          sourceLineId: expiryUnresolvedSale.saleLineId,
          reverseQuantityThousandths: '1000',
          replacement: {
            productId: correctionReplacementProductId,
            quantityThousandths: '1000',
            pricingMode: 'fixed',
            priceId: correctionReplacementPriceId,
          },
        },
      ],
      effectiveTenderCents: { cash: '600', card: '600', credit: '0' },
      stockEffectAck: 'none',
    },
    uuid(),
    1,
  ),
});
assert.equal(
  unresolvedCorrection.code,
  'sale_refund_pending',
  'unresolved cash effect keeps the sale protected after expiry',
);
const unresolvedReplacement = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.refund.authorize',
    mixedRefundPayload(expiryUnresolvedSale),
  ),
});
assert.equal(
  unresolvedReplacement.code,
  'refund_authorization_open',
  'an unresolved cash refund cannot be replaced after expiry',
);
assert.equal(
  sql(
    `select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiryUnresolvedId)}::uuid`,
  ),
  'executing',
  'an unresolved refund is not silently cancelled by expiry',
);
const expiryUnresolvedAttemptId = expiryUnresolvedStart.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
)?.id;
const expiryUnresolvedReport = await mustRpc(worker.token, 'sale_refund_attempt_report', {
  p_envelope: envelope(worker, workerDevice, 'sale.refund.attempt_report', {
    attemptId: expiryUnresolvedAttemptId,
    outcome: 'not_executed',
  }),
});
assert.equal(
  expiryUnresolvedReport.code,
  'refund_attempt_reported',
  'an expired unresolved attempt can be truthfully reported after checking the physical outcome',
);
const expiryUnresolvedCancel = await mustRpc(closingRaceOwner.token, 'sale_refund_cancel', {
  p_envelope: envelope(closingRaceOwner, closingRaceDevice, 'sale.refund.cancel', {
    authorizationId: expiryUnresolvedId,
    reasonCode: 'operator_cancelled',
  }),
});
assert.equal(
  expiryUnresolvedCancel.code,
  'refund_cancelled',
  'the Owner cancels only after the Worker confirms no cash was handed over',
);

const expiredUntouchedSale = await cashSale(closingRaceOwner, closingRaceDevice);
const expiredUntouchedPayload = {
  saleId: expiredUntouchedSale.saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: expiredUntouchedSale.saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '1200',
    cardReversalCents: '0',
    creditReversalCents: '0',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'expired_replacement',
};
const expiredUntouchedFirst = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(
    closingRaceOwner,
    closingRaceDevice,
    'sale.refund.authorize',
    expiredUntouchedPayload,
  ),
});
const expiredUntouchedId = expiredUntouchedFirst.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
forceRefundExpiry(expiredUntouchedId);
const expiredReplacementEnvelope = envelope(
  closingRaceOwner,
  closingRaceDevice,
  'sale.refund.authorize',
  expiredUntouchedPayload,
);
const expiredReplacement = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: expiredReplacementEnvelope,
});
assert.equal(expiredReplacement.code, 'refund_authorized', JSON.stringify(expiredReplacement));
const expiredReplacementId = expiredReplacement.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
assert.equal(
  sql(
    `select current_state from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and id=${q(expiredUntouchedId)}::uuid`,
  ),
  'cancelled',
  'replacement authorization records canonical cancellation of the expired untouched plan',
);
const expiredReplacementReplay = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: expiredReplacementEnvelope,
});
assert.equal(
  expiredReplacementReplay.authorization_id ??
    expiredReplacementReplay.metadata?.entity_refs?.find(
      (ref) => ref.type === 'refund_authorization',
    )?.id,
  expiredReplacementId,
  'same operation replay returns the same replacement authorization',
);
assert.equal(
  sql(`select count(*) from private.sale_refund_authorization_transitions where shop_id=${q(shopId)}::uuid
  and authorization_id=${q(expiredUntouchedId)}::uuid and to_state='cancelled'`),
  '1',
  'lazy expiry emits one immutable cancellation transition',
);

const stockAckSale = await cashSale(closingRaceOwner, closingRaceDevice);
const stockAckPayload = {
  saleId: stockAckSale.saleId,
  expectedRevision: 0,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: stockAckSale.saleLineId,
      reverseQuantityThousandths: '1000',
      returnDisposition: 'returned_sellable',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '1200',
    cardReversalCents: '0',
    creditReversalCents: '0',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'stock_ack_probe',
};
const stockAckEnvelope = envelope(
  closingRaceOwner,
  closingRaceDevice,
  'sale.refund.authorize',
  stockAckPayload,
);
const stockAckRejected = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: stockAckEnvelope,
});
assert.equal(
  stockAckRejected.code,
  'stock_effect_ack_required',
  'sellable physical return requires explicit stock effect acknowledgement',
);
assert.equal(
  (await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', { p_envelope: stockAckEnvelope }))
    .replayed,
  true,
  'rejected stock acknowledgement operation replays idempotently',
);
assert.equal(
  sql(
    `select count(*) from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and sale_id=${q(stockAckSale.saleId)}::uuid`,
  ),
  '0',
  'stock acknowledgement rejection posts no refund authorization or inventory effect',
);

const zeroLegOverlapSale = await creditSale(
  'unknown refund overlap',
  [{ paymentId: uuid(), method: 'credit', amountCents: '1200' }],
  null,
  worker,
  workerDevice,
  closingRaceOwner,
);
const zeroLegUnknownEnvelope = envelope(
  closingRaceOwner,
  closingRaceDevice,
  'sale.refund.authorize',
  {
    saleId: zeroLegOverlapSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: zeroLegOverlapSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'returned_sellable',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '0',
      cardReversalCents: '0',
      creditReversalCents: '1200',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'unknown_count_overlap',
  },
);
const zeroLegDeferredEnvelope = envelope(
  closingRaceOwner,
  closingRaceDevice,
  'sale.refund.authorize',
  {
    ...zeroLegUnknownEnvelope.payload,
    stockEffectAck: 'defer_to_count',
  },
);
const zeroLegOverlapProbe = sql(`begin;
do $refund_zero_leg_overlap_probe$
declare source text; needle text; mutated text; rejected jsonb; acknowledged jsonb; before_facts jsonb; after_facts jsonb;
begin
  perform set_config('request.jwt.claim.sub',${q(closingRaceOwner.id)},true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  before_facts:=jsonb_build_object(
    'authorizations',(select count(*) from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and sale_id=${q(zeroLegOverlapSale.saleId)}::uuid),
    'completions',(select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and sale_id=${q(zeroLegOverlapSale.saleId)}::uuid),
    'amendments',(select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(zeroLegOverlapSale.saleId)}::uuid),
    'reductions',(select count(*) from private.credit_obligation_reductions where shop_id=${q(shopId)}::uuid and obligation_id=(select id from public.credit_obligations where shop_id=${q(shopId)}::uuid and sale_id=${q(zeroLegOverlapSale.saleId)}::uuid)),
    'restores',(select count(*) from public.inventory_movements where shop_id=${q(shopId)}::uuid and movement_type='refund_restore'
      and operation_id in (${q(zeroLegUnknownEnvelope.operationId)}::uuid,${q(zeroLegDeferredEnvelope.operationId)}::uuid))
  );
  source:=pg_catalog.pg_get_functiondef('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure);
  needle:=$needle$begin
  if target_source_kind='sale_line' then$needle$;
  if pg_catalog.strpos(source,needle)=0 then raise exception 'F5_OVERLAP_MUTATION_ANCHOR_MISSING'; end if;
  mutated:=pg_catalog.replace(source,needle,$mutation$begin
  return query select 'unknown'::text,null::uuid,null::uuid; return;
  if target_source_kind='sale_line' then$mutation$);
  execute mutated;
  rejected:=public.sale_refund_authorize(${q(JSON.stringify(zeroLegUnknownEnvelope))}::jsonb);
  if rejected->>'code'<>'reconciliation_overlap_unknown' then raise exception 'F5_UNKNOWN_OVERLAP_RESULT:%',rejected->>'code'; end if;
  after_facts:=jsonb_build_object(
    'authorizations',(select count(*) from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and sale_id=${q(zeroLegOverlapSale.saleId)}::uuid),
    'completions',(select count(*) from private.sale_refund_completions where shop_id=${q(shopId)}::uuid and sale_id=${q(zeroLegOverlapSale.saleId)}::uuid),
    'amendments',(select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(zeroLegOverlapSale.saleId)}::uuid),
    'reductions',(select count(*) from private.credit_obligation_reductions where shop_id=${q(shopId)}::uuid and obligation_id=(select id from public.credit_obligations where shop_id=${q(shopId)}::uuid and sale_id=${q(zeroLegOverlapSale.saleId)}::uuid)),
    'restores',(select count(*) from public.inventory_movements where shop_id=${q(shopId)}::uuid and movement_type='refund_restore'
      and operation_id in (${q(zeroLegUnknownEnvelope.operationId)}::uuid,${q(zeroLegDeferredEnvelope.operationId)}::uuid))
  );
  if after_facts is distinct from before_facts then raise exception 'F5_REJECTION_POSTED_FINANCIAL_OR_STOCK_FACTS'; end if;
  perform set_config('test.refund.f5_rejected_code',rejected->>'code',false);
  perform set_config('test.refund.f5_rejected_state',rejected->>'state',false);
  acknowledged:=public.sale_refund_authorize(${q(JSON.stringify(zeroLegDeferredEnvelope))}::jsonb);
  if acknowledged->>'code'<>'refund_authorized' then raise exception 'F5_ACKNOWLEDGEMENT_FAILED:%',acknowledged->>'code'; end if;
  perform set_config('test.refund.f5_ack_code',acknowledged->>'code',false);
  execute source;
  if (select l.inventory_effect_state from private.sale_refund_completions c join public.sale_amendment_lines l
      on l.shop_id=c.shop_id and l.amendment_id=c.amendment_id
      where c.shop_id=${q(shopId)}::uuid and c.authorization_id=(select id from private.sale_refund_authorizations
        where shop_id=${q(shopId)}::uuid and sale_id=${q(zeroLegOverlapSale.saleId)}::uuid))<>'deferred_to_count' then
    raise exception 'F5_ACKNOWLEDGEMENT_DID_NOT_DEFER_STOCK';
  end if;
end
$refund_zero_leg_overlap_probe$;
select current_setting('test.refund.f5_rejected_code')||':'||current_setting('test.refund.f5_rejected_state')||':'||current_setting('test.refund.f5_ack_code');
commit;`);
assert.match(
  zeroLegOverlapProbe,
  /reconciliation_overlap_unknown:rejected:refund_authorized/,
  'F5 persists a rejected zero-leg operation and explicit acknowledgement completes with deferred stock',
);
assert.equal(
  (
    await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
      p_envelope: zeroLegUnknownEnvelope,
    })
  ).replayed,
  true,
  'F5 rejected unknown-overlap operation replays idempotently after the overlap helper is restored',
);
assert.equal(
  sql(`select count(*) from private.sale_refund_authorizations where shop_id=${q(shopId)}::uuid and sale_id=${q(zeroLegOverlapSale.saleId)}::uuid
  and current_state='completed'`),
  '1',
  'only the acknowledged zero-leg plan completes',
);
assert.equal(
  sql(`select count(*) from public.inventory_movements where shop_id=${q(shopId)}::uuid and movement_type='refund_restore'
  and operation_id=${q(zeroLegDeferredEnvelope.operationId)}::uuid`),
  '0',
  'deferred count acknowledgement posts no speculative stock restoration',
);

const closingRaceSale = await cashSale(closingRaceOwner, closingRaceDevice);
const closingRaceAuthorization = await mustRpc(closingRaceOwner.token, 'sale_refund_authorize', {
  p_envelope: envelope(closingRaceOwner, closingRaceDevice, 'sale.refund.authorize', {
    saleId: closingRaceSale.saleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: closingRaceSale.saleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'not_returned',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '1200',
      cardReversalCents: '0',
      creditReversalCents: '0',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'none',
    reasonCode: 'closing_wins_race',
  }),
});
const closingRaceAuthorizationId = closingRaceAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
)?.id;
const closingRaceAttemptEnvelope = envelope(worker, workerDevice, 'sale.refund.attempt_start', {
  authorizationId: closingRaceAuthorizationId,
  method: 'cash',
  expectedAmountCents: '1200',
});
const closingGate = refundSessionGate(shopId, sessionId);
let closingRaceResults;
try {
  const gatePid = await closingGate.ready();
  const closePromise = rpc(closingRaceOwner.token, 'begin_shop_closing', {
    p_session_id: sessionId,
  });
  await waitFor(
    () => refundWaiterSnapshot('begin_shop_closing').length >= 1,
    'the close-first transaction to wait on the held active-session row',
  );
  const attemptPromise = mustRpc(worker.token, 'sale_refund_attempt_start', {
    p_envelope: closingRaceAttemptEnvelope,
  });
  await waitFor(
    () => refundWaiterSnapshot('sale_refund_attempt_start').length >= 1,
    'the later cash attempt to wait behind the close-first session transition',
  );
  const closeWaiters = refundWaiterSnapshot('begin_shop_closing');
  const attemptWaiters = refundWaiterSnapshot('sale_refund_attempt_start');
  assert.ok(
    closeWaiters.some((waiter) => waiter.blockers.includes(gatePid)),
    'pg_blocking_pids observes the close-first waiter held by the session barrier',
  );
  assert.ok(
    attemptWaiters.some(
      (waiter) =>
        waiter.blockers.includes(gatePid) ||
        closeWaiters.some(
          (closeWaiter) =>
            waiter.blockers.includes(closeWaiter.pid) && closeWaiter.blockers.includes(gatePid),
        ),
    ),
    'pg_blocking_pids observes the attempt behind the close-to-session-gate wait chain',
  );
  await closingGate.release();
  closingRaceResults = await Promise.all([closePromise, attemptPromise]);
} finally {
  closingGate.close();
}
assert.equal(
  closingRaceResults[0].response.status,
  200,
  JSON.stringify(closingRaceResults[0].body),
);
assert.equal(
  closingRaceResults[1].code,
  'session_not_active',
  'close-first race refuses the external cash action',
);
assert.equal(
  sql(
    `select state from public.shop_sessions where shop_id=${q(shopId)}::uuid and id=${q(sessionId)}::uuid`,
  ),
  'closing',
);
assert.equal(
  sql(
    `select count(*) from private.sale_refund_attempts where shop_id=${q(shopId)}::uuid and authorization_id=${q(closingRaceAuthorizationId)}::uuid`,
  ),
  '0',
  'close-first race leaves no cash attempt or sanctioned payout',
);

console.log(`Security cases executed: ${securityMatrixResults.join(', ')}`);
console.log(`Immutability cases executed: ${immutabilityMatrixResults.join(', ')}`);
console.log(
  `Refund lifecycle API passed (${assertionCount} assertions): mixed card-first execution, partial/full refunds, Owner/Worker authority, real pg_blocking_pids waits for concurrent authorization, attempt start, finalization, cash closing and both deterministic revocation cases, card and cash repaid-credit reimbursement, uncertainty/cancel, payout conservation, replay, and debt-first rejection.`,
);
