import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  canExtendCredit,
  parseCreditObligationPage,
  parseCreditRepaymentDetail,
  parseCreditRepaymentPage,
  parseCustomerCreditPosition,
} from '../packages/domain/src/credit.ts';

/*
 * Permanent reader/writer matrix map:
 * eligible/no-history/headroom/exact cents: this file;
 * unconfigured/R0/exhausted/above-limit/headroom+1: sales-api.test.mjs;
 * active ban/cure/expired-ban overdue/cure: repayment-api.test.mjs;
 * BIGINT max and writer parity, immediately below max, and aggregate above max:
 * this file.
 */

const env = Object.fromEntries(
  execFileSync('pnpm', ['exec', 'supabase', 'status', '-o', 'env'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
    .split(/\r?\n/)
    .flatMap((line) => {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
      return match ? [[match[1], match[2].replace(/^['"]|['"]$/g, '')]] : [];
    }),
);
const dbUrl = env.DB_URL;
const api = new URL(env.API_URL ?? '');
assert.equal(api.protocol, 'http:');
assert.equal(api.hostname, '127.0.0.1');
assert.equal(api.port, '54331');
const url = api.origin;
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');

async function request(path, { token = anonKey, key = anonKey, method = 'GET', body } = {}) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, body: await response.json().catch(() => null) };
}
const admin = (path, method, body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
const rpc = (token, name, args, key = anonKey) =>
  request(`/rest/v1/rpc/${name}`, { token, key, method: 'POST', body: args });
async function newUser() {
  const email = `credit-read-${randomUUID()}@example.test`;
  const password = `CreditRead-${randomUUID()}-Aa9!`;
  const made = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(made.response.status, 200, JSON.stringify(made.body));
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.body));
  return { id: made.body.id, token: login.body.access_token };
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
const unwrap = (result) => (Array.isArray(result.body) ? result.body[0] : result.body);

const owner = await newUser();
const worker = await newUser();
const outsider = await newUser();
const revokedMember = await newUser();
const shopId = randomUUID();
const customerId = randomUUID();
const missingCustomerId = randomUUID();
const foreignShopId = randomUUID();
const foreignCustomerId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: shopId, name: 'Credit reader fixture' })).response
    .status,
  201,
);
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', [
      { shop_id: shopId, user_id: owner.id, role: 'owner' },
      { shop_id: shopId, user_id: worker.id, role: 'worker' },
      { shop_id: shopId, user_id: revokedMember.id, role: 'worker' },
    ])
  ).response.status,
  201,
);
let registered = await rpc(owner.token, 'register_customer', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_name: 'Reader',
  p_surname: 'Fixture',
  p_phone: '0821234567',
  p_id_number: syntheticSaId(),
  p_identity_inspected: true,
});
assert.equal(registered.response.status, 200);
assert.equal(unwrap(registered).code, 'registered');
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: foreignShopId, name: 'Foreign reader fixture' }))
    .response.status,
  201,
);
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: foreignShopId,
      user_id: outsider.id,
      role: 'owner',
    })
  ).response.status,
  201,
);
const foreignRegistered = await rpc(outsider.token, 'register_customer', {
  p_shop_id: foreignShopId,
  p_customer_id: foreignCustomerId,
  p_name: 'Foreign',
  p_surname: 'Reader',
  p_phone: '0821234568',
  p_id_number: syntheticSaId(),
  p_identity_inspected: true,
});
assert.equal(unwrap(foreignRegistered).code, 'registered');
const revokeResult = await admin(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${revokedMember.id}`,
  'PATCH',
  { revoked_at: new Date().toISOString() },
);
assert.ok(revokeResult.response.ok, `membership revoke: ${JSON.stringify(revokeResult.body)}`);

const posArgs = { p_shop_id: shopId, p_customer_id: customerId };
const workerPosition = await rpc(worker.token, 'get_customer_credit_position', posArgs);
assert.equal(workerPosition.response.status, 200, JSON.stringify(workerPosition.body));
const position = parseCustomerCreditPosition(unwrap(workerPosition));
assert.equal(position.policyConfigured, true);
assert.equal(position.effectiveLimitCents, '20000');
assert.equal(position.outstandingCents, '0');
assert.equal(position.overdueOutstandingCents, '0');
assert.equal(position.hasUnpaidOverdue, false);
assert.equal(position.banActive, false);
assert.equal(position.eligible, true);
assert.equal(position.eligibilityReason, 'eligible');
assert.equal(canExtendCredit(position, 20000n), true);
assert.equal(canExtendCredit(position, 20001n), false);
assert.equal(canExtendCredit(position, 0n), false);

// Public position range proofs. Facts are inserted through the local trusted
// legacy guard so each individual obligation remains a valid BIGINT while its
// aggregate can cross BIGINT_MAX.
const sql = (statement) =>
  execFileSync('psql', [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement], {
    encoding: 'utf8',
  }).trim();
const quoteUuid = (value) => `'${value}'::uuid`;
async function registerRangeCustomer(suffix) {
  const id = randomUUID();
  const result = unwrap(
    await rpc(owner.token, 'register_customer', {
      p_shop_id: shopId,
      p_customer_id: id,
      p_name: 'Range',
      p_surname: suffix,
      p_phone: '0821234569',
      p_id_number: syntheticSaId(),
      p_identity_inspected: true,
    }),
  );
  assert.equal(result.code, 'registered');
  return id;
}
async function setLimit(id, cents) {
  const result = unwrap(
    await rpc(owner.token, 'set_customer_credit_limit', {
      p_shop_id: shopId,
      p_customer_id: id,
      p_request_id: randomUUID(),
      p_limit_cents: cents,
    }),
  );
  assert.equal(result.code, 'customer_credit_limit_set');
}
async function positionFor(id) {
  const result = unwrap(
    await rpc(worker.token, 'get_customer_credit_position', {
      p_shop_id: shopId,
      p_customer_id: id,
    }),
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  return parseCustomerCreditPosition(result);
}
async function insertTrustedLegacy(id, centsList) {
  const membershipId = sql(
    `select id from public.shop_memberships where shop_id=${quoteUuid(shopId)} and user_id=${quoteUuid(owner.id)} and revoked_at is null limit 1`,
  );
  const today = sql('select private.johannesburg_date(clock_timestamp())::text');
  const inserts = centsList
    .map((cents) => {
      const legacyId = randomUUID();
      const obligationId = randomUUID();
      return `select set_config('avyl.legacy_credit_write',${quoteUuid(shopId)}::text||':'||${quoteUuid(id)}::text||':'||${quoteUuid(legacyId)}::text,true);
        insert into public.credit_obligations(id,shop_id,customer_id,ledger_seq,source,ageing_basis,original_cents,issued_on,due_on,legacy_balance_id,recorded_by,recorded_membership_id)
        values(${quoteUuid(obligationId)},${quoteUuid(shopId)},${quoteUuid(id)},(select coalesce(max(ledger_seq),0)+1 from public.credit_obligations where shop_id=${quoteUuid(shopId)} and customer_id=${quoteUuid(id)}),'legacy','legacy_known_date',${cents},'${today}'::date,'${today}'::date+90,${quoteUuid(legacyId)},${quoteUuid(owner.id)},${quoteUuid(membershipId)});`;
    })
    .join('\n');
  sql(`begin; ${inserts} commit;`);
}

const hugeLimitCustomer = await registerRangeCustomer('HugeLimit');
await setLimit(hugeLimitCustomer, '9007199254740993');
const hugeLimitPosition = await positionFor(hugeLimitCustomer);
assert.equal(hugeLimitPosition.effectiveLimitCents, '9007199254740993');
assert.equal(hugeLimitPosition.availableHeadroomCents, '9007199254740993');
assert.equal(canExtendCredit(hugeLimitPosition, 9007199254740993n), true);
assert.equal(canExtendCredit(hugeLimitPosition, 9007199254740994n), false);

const bigintMax = '9223372036854775807';
const largeOutstandingCustomer = await registerRangeCustomer('LargeOutstanding');
await setLimit(largeOutstandingCustomer, bigintMax);
await insertTrustedLegacy(largeOutstandingCustomer, ['9007199254740993']);
const largeOutstandingPosition = await positionFor(largeOutstandingCustomer);
assert.equal(largeOutstandingPosition.outstandingCents, '9007199254740993');
assert.equal(largeOutstandingPosition.effectiveLimitCents, bigintMax);
assert.equal(largeOutstandingPosition.availableHeadroomCents, '9214364837600034814');
assert.equal(largeOutstandingPosition.eligible, true);
assert.equal(canExtendCredit(largeOutstandingPosition, 9214364837600034814n), true);
assert.equal(canExtendCredit(largeOutstandingPosition, 9214364837600034815n), false);

const rangeSessionId = randomUUID();
await rpc(owner.token, 'open_shop_session', {
  p_session_id: rangeSessionId,
  p_shop_id: shopId,
});
await rpc(owner.token, 'activate_shop_session', { p_session_id: rangeSessionId });
const rangeProductId = randomUUID();
await rpc(owner.token, 'create_product', {
  p_product_id: rangeProductId,
  p_shop_id: shopId,
  p_name: 'Range parity service',
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'entered_at_sale',
  p_price_id: null,
  p_price_cents: null,
});
async function submitCreditSale(customer, cents) {
  const operation = {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'sale.create',
    payloadVersion: 3,
    shopId,
    actorId: worker.id,
    deviceId: randomUUID(),
    localSequence: 1,
    shopSessionId: rangeSessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      saleId: randomUUID(),
      customerId: customer,
      lines: [
        {
          lineId: randomUUID(),
          productId: rangeProductId,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: String(cents),
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: String(cents) }],
    },
  };
  const reservation = unwrap(
    await rpc(worker.token, 'reserve_credit_sale_operation', {
      p_shop_id: shopId,
      p_reservation_request_id: randomUUID(),
      p_operation_type: operation.operationType,
      p_payload_version: operation.payloadVersion,
    }),
  );
  operation.operationId = reservation.operationId;
  return unwrap(
    await rpc(worker.token, 'create_sale', {
      p_envelope: operation,
    }),
  );
}

const bigintMaxCustomer = await registerRangeCustomer('BigintMax');
await setLimit(bigintMaxCustomer, bigintMax);
await insertTrustedLegacy(bigintMaxCustomer, [bigintMax]);
const bigintMaxPosition = await positionFor(bigintMaxCustomer);
assert.equal(bigintMaxPosition.effectiveLimitCents, bigintMax);
assert.equal(bigintMaxPosition.outstandingCents, bigintMax);
assert.equal(bigintMaxPosition.availableHeadroomCents, '0');
assert.equal(bigintMaxPosition.eligible, false);
assert.equal(bigintMaxPosition.eligibilityReason, 'credit_balance_out_of_range');
const bigintMaxSale = await submitCreditSale(bigintMaxCustomer, 1);
assert.equal(bigintMaxSale.code, 'credit_balance_out_of_range');
assert.equal(bigintMaxSale.code, bigintMaxPosition.eligibilityReason);
assert.equal(bigintMaxSale.state, 'rejected');

const belowMaxCustomer = await registerRangeCustomer('BelowBigintMax');
await setLimit(belowMaxCustomer, bigintMax);
await insertTrustedLegacy(belowMaxCustomer, [(BigInt(bigintMax) - 1n).toString()]);
const belowMaxPosition = await positionFor(belowMaxCustomer);
assert.equal(belowMaxPosition.outstandingCents, '9223372036854775806');
assert.equal(belowMaxPosition.availableHeadroomCents, '1');
assert.equal(belowMaxPosition.eligible, true);
assert.equal(belowMaxPosition.eligibilityReason, 'eligible');
const belowMaxSale = await submitCreditSale(belowMaxCustomer, 1);
assert.equal(belowMaxSale.code, 'sale_recorded');
const atMaxAfterSale = await positionFor(belowMaxCustomer);
assert.equal(atMaxAfterSale.outstandingCents, bigintMax);
assert.equal(atMaxAfterSale.availableHeadroomCents, '0');
assert.equal(atMaxAfterSale.eligibilityReason, 'credit_balance_out_of_range');

const aggregateCustomer = await registerRangeCustomer('AggregateRange');
await setLimit(aggregateCustomer, '20000');
await insertTrustedLegacy(aggregateCustomer, [bigintMax, '1']);
const aggregateRaw = unwrap(
  await rpc(worker.token, 'get_customer_credit_position', {
    p_shop_id: shopId,
    p_customer_id: aggregateCustomer,
  }),
);
assert.equal(aggregateRaw.ok, true, JSON.stringify(aggregateRaw));
const aggregatePosition = parseCustomerCreditPosition(aggregateRaw);
assert.equal(aggregatePosition.outstandingCents, '9223372036854775808');
assert.equal(aggregatePosition.effectiveLimitCents, '20000');
assert.equal(aggregatePosition.availableHeadroomCents, '0');
assert.equal(aggregatePosition.eligible, false);
assert.equal(aggregatePosition.eligibilityReason, 'credit_balance_out_of_range');
assert.equal(canExtendCredit(aggregatePosition, 1n), false);
assert.doesNotMatch(
  JSON.stringify(aggregateRaw),
  /bigint out of range|numeric field overflow|SQLSTATE|constraint/i,
);
const aggregateSale = await submitCreditSale(aggregateCustomer, 1);
assert.equal(aggregateSale.code, aggregatePosition.eligibilityReason);
assert.equal(aggregateSale.code, 'credit_balance_out_of_range');
assert.equal(aggregateSale.state, 'rejected');

const ownerPosition = await rpc(owner.token, 'get_customer_credit_position', posArgs);
assert.deepEqual(parseCustomerCreditPosition(unwrap(ownerPosition)), position);
const emptyObligations = await rpc(worker.token, 'list_customer_credit_obligations', {
  ...posArgs,
  p_status: 'open',
  p_limit: 50,
  p_after_cursor: null,
});
assert.equal(emptyObligations.response.status, 200, JSON.stringify(emptyObligations.body));
assert.deepEqual(parseCreditObligationPage(unwrap(emptyObligations)).items, []);
const allObligations = await rpc(worker.token, 'list_customer_credit_obligations', {
  ...posArgs,
  p_status: 'all',
  p_limit: 200,
  p_after_cursor: null,
});
assert.deepEqual(parseCreditObligationPage(unwrap(allObligations)).items, []);
const emptyRepayments = await rpc(worker.token, 'list_customer_credit_repayments', {
  ...posArgs,
  p_limit: 50,
  p_after_cursor: null,
});
assert.equal(emptyRepayments.response.status, 200, JSON.stringify(emptyRepayments.body));
assert.deepEqual(parseCreditRepaymentPage(unwrap(emptyRepayments)).items, []);
for (const [name, args] of [
  [
    'list_customer_credit_obligations',
    { ...posArgs, p_status: 'open', p_limit: 50, p_after_cursor: 'bad' },
  ],
  ['list_customer_credit_repayments', { ...posArgs, p_limit: 50, p_after_cursor: 'bad' }],
]) {
  const invalid = await rpc(worker.token, name, args);
  assert.equal(unwrap(invalid).code, 'invalid_input', `${name} malformed cursor`);
}
for (const name of ['list_customer_credit_obligations', 'list_customer_credit_repayments']) {
  const tooLarge = await rpc(
    worker.token,
    name,
    name.includes('obligations')
      ? { ...posArgs, p_status: 'open', p_limit: 201, p_after_cursor: null }
      : { ...posArgs, p_limit: 201, p_after_cursor: null },
  );
  assert.equal(unwrap(tooLarge).code, 'invalid_input', `${name} rejects limit > 200`);
}
const missing = unwrap(
  await rpc(worker.token, 'get_customer_credit_position', {
    p_shop_id: shopId,
    p_customer_id: missingCustomerId,
  }),
);
const foreign = unwrap(
  await rpc(worker.token, 'get_customer_credit_position', {
    p_shop_id: shopId,
    p_customer_id: foreignCustomerId,
  }),
);
assert.deepEqual(missing, { ok: false, code: 'customer_unavailable' });
assert.deepEqual(foreign, missing);
const nonmember = unwrap(await rpc(outsider.token, 'get_customer_credit_position', posArgs));
assert.deepEqual(nonmember, missing);
const revoked = unwrap(await rpc(revokedMember.token, 'get_customer_credit_position', posArgs));
assert.deepEqual(revoked, missing);
const anon = await rpc(anonKey, 'get_customer_credit_position', posArgs);
assert.notEqual(anon.response.status, 200, 'anon cannot execute position reader');
const serviceReader = await rpc(serviceKey, 'get_customer_credit_position', posArgs, serviceKey);
assert.notEqual(
  serviceReader.response.status,
  200,
  'service_role has no application-reader execute grant',
);
const raw = await request(`/rest/v1/credit_obligations?shop_id=eq.${shopId}`, {
  token: worker.token,
});
assert.notEqual(raw.response.status, 200, 'raw obligation table is inaccessible');

assert.throws(() =>
  parseCustomerCreditPosition({ ...position, eligibilityReason: 'credit_limit_zero' }),
);
assert.throws(() => parseCustomerCreditPosition({ ...position, asOfDate: '2026-02-31' }));
assert.equal(
  parseCreditObligationPage({
    ok: true,
    asOfDate: position.asOfDate,
    items: [
      {
        obligationId: randomUUID(),
        customerId,
        kind: 'legacy_known_date',
        issuedOn: '2020-01-01',
        dueOn: '2020-03-31',
        originalCents: '15000',
        allocatedCents: '0',
        remainingCents: '15000',
        isOverdue: true,
        isFullyPaid: false,
        recordedAt: '2026-10-08T12:00:00+00:00',
        saleId: null,
      },
    ],
    nextCursor: null,
  }).items[0].recordedAt,
  '2026-10-08T12:00:00+00:00',
);
assert.equal(
  parseCreditRepaymentPage({
    ok: true,
    items: [
      {
        repaymentId: randomUUID(),
        customerId,
        method: 'cash',
        amountCents: '10',
        allocatedCents: '10',
        allocationCount: 1,
        recordedAt: '2026-10-08T12:00:00+00:00',
      },
    ],
    nextCursor: null,
  }).items[0].amountCents,
  '10',
);
assert.throws(() =>
  parseCreditObligationPage({
    ok: true,
    asOfDate: position.asOfDate,
    items: [{ kind: 'unknown' }],
    nextCursor: null,
  }),
);
assert.throws(() =>
  parseCreditRepaymentPage({ ok: true, items: [{ method: 'cheque' }], nextCursor: null }),
);
assert.throws(() =>
  parseCreditRepaymentDetail({
    ok: true,
    method: 'cash',
    allocations: [{ obligationId: customerId, amountCents: '01' }],
  }),
);
console.log(
  'credit read API: PASS (position, authorization, anti-oracle, pagination, range exactness, BigInt parser/helper, writer parity)',
);
