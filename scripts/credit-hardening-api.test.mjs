import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = env.DB_URL;
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey);
const sql = (statement) =>
  execFileSync('psql', [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement], {
    encoding: 'utf8',
  }).trim();
const request = async (path, { token = anonKey, key = anonKey, method = 'GET', body } = {}) => {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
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
};
const admin = (path, method, body) =>
  request(path, { token: serviceKey, key: serviceKey, method, body });
const rpc = (token, name, args, key = anonKey) =>
  request(`/rest/v1/rpc/${name}`, { token, key, method: 'POST', body: args });

// The live ACL manifest is queried from PostgreSQL rather than inferred from
// migration text. Include non-SELECT capabilities on views, which table-reader
// tests alone miss.
for (const view of [
  'credit_obligation_view',
  'credit_repayment_view',
  'customer_credit_position_view',
]) {
  const privileges = sql(
    `select string_agg(p||'='||has_table_privilege('service_role','public.${view}',p)::text,',' order by p) from unnest(array['select','insert','update','delete','truncate','references','trigger']) p`,
  );
  assert.equal(
    privileges,
    'delete=false,insert=false,references=false,select=false,trigger=false,truncate=false,update=false',
    `${view} service_role ACL`,
  );
  assert.equal(
    sql(
      `select coalesce(array_to_string(reloptions,','),'') from pg_class where oid='public.${view}'::regclass`,
    ),
    'security_invoker=true',
  );
}
for (const fn of [
  'create_sale(jsonb)',
  'record_digital_sale(jsonb)',
  'record_credit_repayment(jsonb)',
  'set_credit_policy(uuid,uuid,text)',
  'set_customer_credit_limit(uuid,uuid,uuid,text)',
  'record_legacy_credit_balance(uuid,uuid,uuid,text,text,text)',
  'get_customer_credit_position(uuid,uuid)',
  'list_customer_credit_obligations(uuid,uuid,text,integer,text)',
  'list_customer_credit_repayments(uuid,uuid,integer,text)',
  'get_credit_repayment_detail(uuid,uuid)',
]) {
  assert.equal(
    sql(`select has_function_privilege('service_role','public.${fn}','execute')::text`),
    'false',
    `${fn} denies service_role`,
  );
}

async function newUser(label) {
  const email = `credit-hardening-${label}-${randomUUID()}@example.test`;
  const password = `Hardening-${randomUUID()}-Aa9!`;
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
function syntheticSaId(seed) {
  const digits = `800101${String(seed).padStart(4, '0').slice(-4)}01`;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    let digit = Number(digits[i]);
    if ((i + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}
const userA = await newUser('a');
const userB = await newUser('b');
const worker = await newUser('worker');
const activeWorker = await newUser('active-worker');
const revokedWorker = await newUser('revoked-worker');
const shopA = randomUUID();
const shopB = randomUUID();
const customerA = randomUUID();
const customerB = randomUUID();
for (const [shop, owner] of [
  [shopA, userA],
  [shopB, userB],
]) {
  const made = await admin('/rest/v1/shops', 'POST', { id: shop, name: `Hardening ${shop}` });
  assert.equal(made.response.status, 201, made.raw);
  const membership = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shop,
    user_id: owner.id,
    role: 'owner',
  });
  assert.equal(membership.response.status, 201, membership.raw);
}
for (const member of [activeWorker, revokedWorker]) {
  const memberRow = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shopA,
    user_id: member.id,
    role: 'worker',
  });
  assert.equal(memberRow.response.status, 201, memberRow.raw);
}
for (const [shop, customer, owner, seed] of [
  [shopA, customerA, userA, 1234],
  [shopB, customerB, userB, 5678],
]) {
  const registered = await rpc(owner.token, 'register_customer', {
    p_shop_id: shop,
    p_customer_id: customer,
    p_name: 'Hardening',
    p_surname: 'Fixture',
    p_phone: '0821234567',
    p_id_number: syntheticSaId(seed),
    p_identity_inspected: true,
  });
  assert.equal(registered.response.status, 200, registered.raw);
  assert.equal(registered.body.code, 'registered', registered.raw);
  assert.ok(
    !registered.raw.includes(syntheticSaId(seed)),
    'registration result does not echo SA ID',
  );
}

const today = sql('select current_date::text');
const proofCustomer = randomUUID();
const workerRegistration = await rpc(activeWorker.token, 'register_customer', {
  p_shop_id: shopA,
  p_customer_id: proofCustomer,
  p_name: 'Worker',
  p_surname: 'Allowed',
  p_phone: '0821234568',
  p_id_number: syntheticSaId(6789),
  p_identity_inspected: true,
});
assert.equal(workerRegistration.body.code, 'not_authorized', workerRegistration.raw);
const ownerProofRegistration = await rpc(userA.token, 'owner_register_customer', {
  p_shop_id: shopA,
  p_customer_id: proofCustomer,
  p_name: 'Owner',
  p_surname: 'Registered',
  p_phone: '0821234568',
  p_id_number: syntheticSaId(6789),
  p_identity_inspected: true,
});
assert.equal(ownerProofRegistration.body.code, 'registered', ownerProofRegistration.raw);
const proofCustomerInitialCredit = sql(
  `select private.effective_credit_limit('${shopA}'::uuid,'${proofCustomer}'::uuid) is null;`,
);
assert.equal(proofCustomerInitialCredit, 't', 'registration does not inherit the shop default');
const ownerPolicy = await rpc(userA.token, 'set_credit_policy', {
  p_shop_id: shopA,
  p_request_id: randomUUID(),
  p_default_limit_cents: '30000',
});
assert.equal(ownerPolicy.body.code, 'credit_policy_set');
const ownerLimit = await rpc(userA.token, 'set_customer_credit_access', {
  p_shop_id: shopA,
  p_customer_id: proofCustomer,
  p_request_id: randomUUID(),
  p_credit_enabled: true,
  p_limit_cents: '30000',
  p_expected_version: 1,
});
assert.equal(ownerLimit.body.code, 'credit_access_recorded');
const workerDenied = [
  [
    'set_credit_policy',
    { p_shop_id: shopA, p_request_id: randomUUID(), p_default_limit_cents: '40000' },
  ],
  [
    'set_customer_credit_limit',
    {
      p_shop_id: shopA,
      p_customer_id: proofCustomer,
      p_request_id: randomUUID(),
      p_limit_cents: '40000',
    },
  ],
  [
    'record_legacy_credit_balance',
    {
      p_shop_id: shopA,
      p_legacy_balance_id: randomUUID(),
      p_customer_id: proofCustomer,
      p_amount_cents: '100',
      p_known_issued_on: today,
      p_cutover_due_on: null,
    },
  ],
  [
    'revise_customer',
    {
      p_shop_id: shopA,
      p_customer_id: proofCustomer,
      p_name: 'Worker',
      p_surname: 'Denied',
      p_phone: '0821234568',
      p_id_number: syntheticSaId(6789),
      p_identity_inspected: true,
    },
  ],
];
for (const [method, args] of workerDenied) {
  const denied = await rpc(activeWorker.token, method, args);
  assert.equal(denied.response.status, 200, denied.raw);
  assert.equal(denied.body.code, 'not_authorized', `${method} remains Owner only`);
}
const workerReview = await rpc(activeWorker.token, 'reveal_customer_id_number', {
  p_shop_id: shopA,
  p_customer_id: proofCustomer,
  p_context: 'owner_review',
});
assert.equal(workerReview.body.allowed, false, 'Worker cannot use Owner identity review context');
assert.equal(workerReview.body.idNumber, null);
const ownerRevision = await rpc(userA.token, 'revise_customer', {
  p_shop_id: shopA,
  p_customer_id: proofCustomer,
  p_name: 'Owner',
  p_surname: 'Revised',
  p_phone: '0821234568',
  p_id_number: syntheticSaId(6789),
  p_identity_inspected: true,
});
assert.equal(ownerRevision.body.code, 'revised', ownerRevision.raw);
const ownerReview = await rpc(userA.token, 'reveal_customer_id_number', {
  p_shop_id: shopA,
  p_customer_id: proofCustomer,
  p_context: 'owner_review',
});
assert.equal(ownerReview.body.allowed, true, 'Owner review context remains available to Owner');
assert.equal(ownerReview.body.idNumber, syntheticSaId(6789));
const legacyA = await rpc(userA.token, 'record_legacy_credit_balance', {
  p_shop_id: shopA,
  p_legacy_balance_id: randomUUID(),
  p_customer_id: proofCustomer,
  p_amount_cents: '10000',
  p_known_issued_on: today,
  p_cutover_due_on: null,
});
assert.equal(legacyA.body.code, 'legacy_credit_recorded');
const legacyB = await rpc(userB.token, 'record_legacy_credit_balance', {
  p_shop_id: shopB,
  p_legacy_balance_id: randomUUID(),
  p_customer_id: customerB,
  p_amount_cents: '10000',
  p_known_issued_on: today,
  p_cutover_due_on: null,
});
assert.equal(legacyB.body.code, 'legacy_credit_recorded');

const sessionA = randomUUID();
const sessionB = randomUUID();
const deviceId = randomUUID();
for (const [shop, owner, session] of [
  [shopA, userA, sessionA],
  [shopB, userB, sessionB],
]) {
  await rpc(owner.token, 'open_shop_session', { p_session_id: session, p_shop_id: shop });
  await rpc(owner.token, 'activate_shop_session', { p_session_id: session });
}
const saleProduct = randomUUID();
await rpc(userA.token, 'create_product', {
  p_product_id: saleProduct,
  p_shop_id: shopA,
  p_name: 'Hardening permission sale',
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'entered_at_sale',
  p_price_id: null,
  p_price_cents: null,
});
const digitalPolicy = await rpc(userA.token, 'set_digital_sale_policy', {
  p_shop_id: shopA,
  p_enabled: true,
  p_ceiling_cents: '9223372036854775807',
  p_expected_version: 0,
});
assert.equal(digitalPolicy.body.code, 'policy_recorded', digitalPolicy.raw);
let localSequence = 0;
const envelope = (shop, session, actor, operationType, payload, payloadVersion = 1) => ({
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType,
  payloadVersion,
  shopId: shop,
  actorId: actor.id,
  deviceId,
  localSequence: ++localSequence,
  shopSessionId: session,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload,
});
const allowedSale = envelope(
  shopA,
  sessionA,
  activeWorker,
  'sale.create',
  {
    saleId: randomUUID(),
    customerId: proofCustomer,
    lines: [
      {
        lineId: randomUUID(),
        productId: saleProduct,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '1000',
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: '1000' }],
  },
  3,
);
const saleReservation = await rpc(activeWorker.token, 'reserve_credit_sale_operation', {
  p_shop_id: allowedSale.shopId,
  p_reservation_request_id: randomUUID(),
  p_operation_type: allowedSale.operationType,
  p_payload_version: allowedSale.payloadVersion,
});
assert.equal(saleReservation.response.status, 200, saleReservation.raw);
allowedSale.operationId = saleReservation.body.operationId;
const saleAllowed = await rpc(activeWorker.token, 'record_digital_sale', {
  p_envelope: allowedSale,
});
assert.equal(saleAllowed.body.state, 'accepted', saleAllowed.raw);
const repaymentAId = randomUUID();
const allowedRepayment = envelope(shopA, sessionA, activeWorker, 'credit.repayment.record', {
  repaymentId: repaymentAId,
  customerId: proofCustomer,
  method: 'card',
  amountCents: '500',
  terminalApproved: true,
});
const repaymentAllowed = await rpc(activeWorker.token, 'record_credit_repayment', {
  p_envelope: allowedRepayment,
});
assert.equal(repaymentAllowed.body.state, 'accepted', repaymentAllowed.raw);
const repaymentBId = randomUUID();
const repaymentB = envelope(shopB, sessionB, userB, 'credit.repayment.record', {
  repaymentId: repaymentBId,
  customerId: customerB,
  method: 'card',
  amountCents: '500',
  terminalApproved: true,
});
assert.equal(
  (await rpc(userB.token, 'record_credit_repayment', { p_envelope: repaymentB })).body.state,
  'accepted',
);
for (const [method, args] of [
  ['get_customer_credit_position', { p_shop_id: shopA, p_customer_id: proofCustomer }],
  [
    'list_customer_credit_obligations',
    {
      p_shop_id: shopA,
      p_customer_id: proofCustomer,
      p_status: 'all',
      p_limit: 20,
      p_after_cursor: null,
    },
  ],
  [
    'list_customer_credit_repayments',
    { p_shop_id: shopA, p_customer_id: proofCustomer, p_limit: 20, p_after_cursor: null },
  ],
  ['get_credit_repayment_detail', { p_shop_id: shopA, p_repayment_id: repaymentAId }],
]) {
  const allowed = await rpc(activeWorker.token, method, args);
  assert.equal(allowed.response.status, 200, `${method} Owner+Worker access: ${allowed.raw}`);
}
console.log(
  'Owner/Worker RPC permission map passed: owner-only policy/limit/legacy; worker registration/sale/repayment/readers allowed.',
);

const missingCustomer = randomUUID();
const customerArgs = (customerId) => ({ p_shop_id: shopA, p_customer_id: customerId });
for (const [name, args] of [
  ['position', customerArgs(missingCustomer)],
  [
    'obligations',
    { ...customerArgs(missingCustomer), p_status: 'all', p_limit: 50, p_after_cursor: null },
  ],
  ['repayments', { ...customerArgs(missingCustomer), p_limit: 50, p_after_cursor: null }],
]) {
  const method =
    name === 'position' ? 'get_customer_credit_position' : `list_customer_credit_${name}`;
  const missing = await rpc(userA.token, method, args);
  const foreignId = name === 'position' ? customerB : { ...args, p_customer_id: customerB };
  const foreignArgs = name === 'position' ? customerArgs(customerB) : foreignId;
  const foreign = await rpc(userA.token, method, foreignArgs);
  assert.deepEqual(
    foreign.body,
    missing.body,
    `${name}: foreign and nonexistent targets are indistinguishable`,
  );
  assert.equal(missing.body.code, 'customer_unavailable');
  const nonmember = await rpc(worker.token, method, args);
  assert.equal(nonmember.body.code, 'customer_unavailable', `${name}: nonmember target hidden`);
}
const unavailableDetail = await rpc(userA.token, 'get_credit_repayment_detail', {
  p_shop_id: shopA,
  p_repayment_id: randomUUID(),
});
assert.equal(unavailableDetail.body.code, 'repayment_unavailable');
for (const repaymentId of [repaymentBId, randomUUID()]) {
  const target = await rpc(userA.token, 'get_credit_repayment_detail', {
    p_shop_id: shopA,
    p_repayment_id: repaymentId,
  });
  assert.deepEqual(
    target.body,
    unavailableDetail.body,
    'foreign-shop and nonexistent repayment IDs share unavailable response',
  );
}
const revokedMembership = await admin(
  `/rest/v1/shop_memberships?shop_id=eq.${shopA}&user_id=eq.${revokedWorker.id}&revoked_at=is.null`,
  'GET',
);
assert.equal(revokedMembership.response.status, 200);
assert.equal(revokedMembership.body.length, 1);
const revokeResult = await admin(
  `/rest/v1/shop_memberships?id=eq.${revokedMembership.body[0].id}`,
  'PATCH',
  { revoked_at: new Date().toISOString() },
);
assert.ok([200, 204].includes(revokeResult.response.status), revokeResult.raw);
for (const [caller, label] of [
  [revokedWorker, 'revoked'],
  [worker, 'nonmember'],
]) {
  const missing = await rpc(caller.token, 'get_credit_repayment_detail', {
    p_shop_id: shopA,
    p_repayment_id: randomUUID(),
  });
  const present = await rpc(caller.token, 'get_credit_repayment_detail', {
    p_shop_id: shopA,
    p_repayment_id: repaymentAId,
  });
  assert.deepEqual(
    present.body,
    missing.body,
    `${label} detail caller cannot learn repayment existence`,
  );
  assert.equal(missing.body.code, 'repayment_unavailable');
  for (const customerId of [proofCustomer, missingCustomer, customerB]) {
    const reveal = await rpc(caller.token, 'reveal_customer_id_number', {
      p_shop_id: shopA,
      p_customer_id: customerId,
      p_context: 'owner_review',
    });
    assert.equal(reveal.body.allowed, false, `${label} identity reveal denied`);
    assert.equal(reveal.body.idNumber, null, `${label} identity reveal contains no SA ID`);
    assert.ok(
      !/ciphertext|blind.?index|sqlstate|constraint|trigger|identity_versions/i.test(reveal.raw),
    );
  }
}
const publicBodies = [
  saleAllowed.raw,
  repaymentAllowed.raw,
  workerRegistration.raw,
  ownerPolicy.raw,
  ownerLimit.raw,
];
for (const raw of publicBodies) {
  assert.ok(
    !/SQLSTATE|"code"\s*:\s*"[0-9A-Z]{5}"|constraint|trigger|credit_local_fault|id_ciphertext|blind_index|vault|identity_versions|credit_obligations/i.test(
      raw,
    ),
    `public result is sanitized: ${raw}`,
  );
}
for (const customerId of [customerB, missingCustomer]) {
  const reveal = await rpc(userA.token, 'reveal_customer_id_number', {
    p_shop_id: shopA,
    p_customer_id: customerId,
    p_context: 'owner_review',
  });
  assert.equal(reveal.body.allowed, false);
  assert.equal(reveal.body.idNumber, null);
  assert.ok(!/ciphertext|blind.?index|sqlstate|constraint|trigger/i.test(reveal.raw));
}
assert.ok(
  Number(
    sql(
      `select count(*) from private.customer_identity_reveal_audit where shop_id='${shopA}'::uuid and actor_user_id='${userA.id}'::uuid and outcome='denied'`,
    ),
  ) >= 2,
  'valid member denial attempts preserve identity reveal audit behavior',
);
for (const [token, name, args] of [
  [anonKey, 'get_customer_credit_position', customerArgs(customerA)],
  [serviceKey, 'get_customer_credit_position', customerArgs(customerA)],
  [serviceKey, 'record_credit_repayment', { p_envelope: {} }],
]) {
  const denied = await rpc(token, name, args, token === serviceKey ? serviceKey : anonKey);
  assert.ok(denied.response.status >= 400, `${name} caller denied (${denied.response.status})`);
  assert.ok(
    !/sqlstate|constraint|trigger|private\.|credit_obligations|blind_index|ciphertext/i.test(
      denied.raw,
    ),
    `${name} denial is sanitized`,
  );
}
for (const view of [
  'credit_obligation_view',
  'credit_repayment_view',
  'customer_credit_position_view',
]) {
  const denied = await request(`/rest/v1/${view}?select=*`, { token: serviceKey, key: serviceKey });
  assert.ok(denied.response.status >= 400, `${view} is unavailable to service_role`);
}
for (const table of [
  'credit_obligations',
  'credit_repayments',
  'credit_repayment_allocations',
  'customer_credit_limits',
  'credit_policies',
]) {
  const denied = await request(`/rest/v1/${table}?select=*`, {
    token: serviceKey,
    key: serviceKey,
  });
  assert.ok(denied.response.status >= 400, `${table} is unavailable to service_role`);
}
console.log(
  'Credit hardening API passed: live service_role ACLs, invoker views, anti-oracle targets, identity privacy and raw table denial.',
);
