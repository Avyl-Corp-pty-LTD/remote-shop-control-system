import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { ownerAttentionPageSchema } from '../packages/sync-contracts/src/owner-dashboard.ts';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const url = requireLocalUrl(env.API_URL);
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
const dbUrl = env.DB_URL;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');
async function request(path, { token = anonKey, method = 'GET', body, service = false } = {}) {
  const key = service ? serviceKey : anonKey;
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
  request(path, { method, body, service: true, token: serviceKey });
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
const reservationRequestIds = new WeakMap();
async function mustRpc(token, name, args) {
  if (name === 'create_sale' && args?.p_envelope?.payloadVersion === 3) {
    const envelope = args.p_envelope;
    let reservationRequestId = reservationRequestIds.get(envelope);
    if (!reservationRequestId) {
      reservationRequestId = randomUUID();
      reservationRequestIds.set(envelope, reservationRequestId);
    }
    const reservation = await rpc(token, 'reserve_credit_sale_operation', {
      p_shop_id: envelope.shopId,
      p_reservation_request_id: reservationRequestId,
      p_operation_type: envelope.operationType,
      p_payload_version: envelope.payloadVersion,
    });
    assert.equal(reservation.response.status, 200, JSON.stringify(reservation.body));
    envelope.operationId = reservation.body.operationId;
  }
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 200, `${name}: ${JSON.stringify(result.body)}`);
  return Array.isArray(result.body) ? result.body[0] : result.body;
}
async function login(email, password) {
  const result = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body.access_token;
}
async function newUser() {
  const email = `repayment-${randomUUID()}@example.test`;
  const password = `Repayment-${randomUUID()}-Aa9!`;
  const made = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(made.response.status, 200, JSON.stringify(made.body));
  return { id: made.body.id, token: await login(email, password) };
}
const sqlScalar = (sql) =>
  execFileSync('psql', [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
  }).trim();
const johannesburgToday = sqlScalar('select private.johannesburg_date(clock_timestamp())::text');
const databaseToday = sqlScalar('select current_date::text');
const cutoverDueNextWeek = sqlScalar(
  'select (private.johannesburg_date(clock_timestamp()) + 7)::text',
);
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
const owner = await newUser();
const worker = await newUser();
const shopId = randomUUID();
const customerId = randomUUID();
const sessionId = randomUUID();
const deviceId = randomUUID();
async function setCustomerCreditAccess(customerId, limitCents, expectedVersion) {
  const result = await mustRpc(owner.token, 'set_customer_credit_access', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_request_id: randomUUID(),
    p_credit_enabled: true,
    p_limit_cents: limitCents,
    p_expected_version: expectedVersion,
  });
  assert.equal(result.code, 'credit_access_recorded', JSON.stringify(result));
  return result;
}
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: shopId, name: 'Synthetic repayment shop' })).response
    .status,
  201,
);
const memberships = await admin('/rest/v1/shop_memberships', 'POST', [
  { shop_id: shopId, user_id: owner.id, role: 'owner' },
  { shop_id: shopId, user_id: worker.id, role: 'worker' },
]);
assert.equal(memberships.response.status, 201);
const workerMembershipId = memberships.body.find(
  (membership) => membership.user_id === worker.id,
).id;
const ownerMembershipId = memberships.body.find((membership) => membership.user_id === owner.id).id;
await mustRpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await mustRpc(owner.token, 'record_opening_cash_float', {
  p_shop_id: shopId,
  p_float_id: randomUUID(),
  p_shop_session_id: sessionId,
  p_amount_cents: '1000',
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
assert.equal(
  (
    await mustRpc(owner.token, 'register_customer', {
      p_shop_id: shopId,
      p_customer_id: customerId,
      p_name: 'FIFO',
      p_surname: 'Fixture',
      p_phone: '0821234567',
      p_id_number: syntheticSaId(),
      p_identity_inspected: true,
    })
  ).code,
  'registered',
);
for (const [cents, date] of [
  ['10000', '2020-01-01'],
  ['8000', '2020-02-01'],
  ['5000', '2020-03-01'],
]) {
  assert.equal(
    (
      await mustRpc(owner.token, 'record_legacy_credit_balance', {
        p_shop_id: shopId,
        p_legacy_balance_id: randomUUID(),
        p_customer_id: customerId,
        p_amount_cents: cents,
        p_known_issued_on: date,
        p_cutover_due_on: null,
      })
    ).code,
    'legacy_credit_recorded',
  );
}
const unapprovedPosition = await mustRpc(worker.token, 'get_customer_credit_position', {
  p_shop_id: shopId,
  p_customer_id: customerId,
});
assert.equal(unapprovedPosition.effectiveLimitCents, null);
assert.equal(unapprovedPosition.availableHeadroomCents, null);
assert.equal(unapprovedPosition.eligible, false);
await setCustomerCreditAccess(customerId, '20000', 1);
let obligationCursor = null;
const obligationIds = [];
for (let pageNumber = 0; pageNumber < 3; pageNumber += 1) {
  const page = await rpc(worker.token, 'list_customer_credit_obligations', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_status: 'open',
    p_limit: 1,
    p_after_cursor: obligationCursor,
  });
  assert.equal(page.response.status, 200, JSON.stringify(page.body));
  assert.equal(page.body.ok, true);
  assert.equal(page.body.items.length, 1);
  assert.equal(page.body.items[0].kind, 'legacy_known_date');
  assert.equal(page.body.items[0].issuedOn, ['2020-01-01', '2020-02-01', '2020-03-01'][pageNumber]);
  obligationIds.push(page.body.items[0].obligationId);
  obligationCursor = page.body.nextCursor;
  if (pageNumber < 2) assert.equal(typeof obligationCursor, 'string');
}
assert.equal(obligationCursor, null);
assert.equal(new Set(obligationIds).size, 3, 'obligation keyset pages have no duplicate rows');
const allPage = await rpc(worker.token, 'list_customer_credit_obligations', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_status: 'all',
  p_limit: 200,
  p_after_cursor: null,
});
assert.equal(allPage.body.items.length, 3);
const openingCustomer = randomUUID();
assert.equal(
  (
    await mustRpc(owner.token, 'register_customer', {
      p_shop_id: shopId,
      p_customer_id: openingCustomer,
      p_name: 'Opening',
      p_surname: 'Balance',
      p_phone: '0821234567',
      p_id_number: syntheticSaId(),
      p_identity_inspected: true,
    })
  ).code,
  'registered',
);
assert.equal(
  (
    await mustRpc(owner.token, 'record_legacy_credit_balance', {
      p_shop_id: shopId,
      p_legacy_balance_id: randomUUID(),
      p_customer_id: openingCustomer,
      p_amount_cents: '2500',
      p_known_issued_on: null,
      p_cutover_due_on: johannesburgToday,
    })
  ).code,
  'legacy_credit_recorded',
);
const openingPage = await rpc(worker.token, 'list_customer_credit_obligations', {
  p_shop_id: shopId,
  p_customer_id: openingCustomer,
  p_status: 'all',
  p_limit: 50,
  p_after_cursor: null,
});
assert.equal(openingPage.body.items[0].kind, 'legacy_opening_balance');
assert.equal(openingPage.body.items[0].issuedOn, null, 'unknown opening issue date stays null');
let sequence = 0;
function envelope(payload, operationId = randomUUID()) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId,
    operationType: 'credit.repayment.record',
    payloadVersion: 1,
    shopId,
    actorId: worker.id,
    deviceId,
    localSequence: sequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}
async function record(payload, operationId) {
  const result = await rpc(worker.token, 'record_credit_repayment', {
    p_envelope: envelope(payload, operationId),
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return Array.isArray(result.body) ? result.body[0] : result.body;
}
async function creditCustomer(label, obligations) {
  let id;
  let result;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    id = randomUUID();
    result = await mustRpc(owner.token, 'register_customer', {
      p_shop_id: shopId,
      p_customer_id: id,
      p_name: 'FIFO',
      p_surname: label,
      p_phone: '0821234567',
      p_id_number: syntheticSaId(),
      p_identity_inspected: true,
    });
    if (result.code === 'registered') break;
    assert.equal(result.code, 'customer_already_registered', JSON.stringify(result));
  }
  assert.equal(result.code, 'registered');
  for (const [amount, date] of obligations.entries()) {
    const inserted = await mustRpc(owner.token, 'record_legacy_credit_balance', {
      p_shop_id: shopId,
      p_legacy_balance_id: randomUUID(),
      p_customer_id: id,
      p_amount_cents: date.amount,
      p_known_issued_on: date.issuedOn ?? `2021-0${amount + 1}-01`,
      p_cutover_due_on: date.cutoverDueOn ?? null,
    });
    assert.equal(inserted.code, 'legacy_credit_recorded');
  }
  return id;
}
const position = async (id) => {
  const result = await request(
    `/rest/v1/customer_credit_position_view?shop_id=eq.${shopId}&customer_id=eq.${id}&select=outstanding_cents`,
    { token: worker.token },
  );
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body[0].outstanding_cents;
};
const counts = async (id) => {
  const repayments = await request(
    `/rest/v1/credit_repayment_view?shop_id=eq.${shopId}&customer_id=eq.${id}&select=repayment_id,allocations`,
    { token: worker.token },
  );
  assert.equal(repayments.response.status, 200, JSON.stringify(repayments.body));
  const cashCount = Number(
    sqlScalar(`select count(*) from public.cash_movements m
      join public.credit_repayments r on r.shop_id=m.shop_id and r.id=m.repayment_id
      where m.shop_id='${shopId}'::uuid and r.customer_id='${id}'::uuid
        and m.movement_type='cash_repayment'`),
  );
  return {
    repayments: repayments.body.length,
    allocations: repayments.body.reduce((n, row) => n + row.allocations.length, 0),
    cash: cashCount,
  };
};
const firstPayload = {
  repaymentId: randomUUID(),
  customerId,
  method: 'cash',
  amountCents: '15000',
};
const firstEnvelope = envelope(firstPayload);
const accepted = await rpc(worker.token, 'record_credit_repayment', { p_envelope: firstEnvelope });
assert.equal(accepted.response.status, 200, JSON.stringify(accepted.body));
assert.equal(accepted.body.state, 'accepted');
assert.equal(accepted.body.code, 'repayment_recorded');
const effectsAfterFirstRepayment = await counts(customerId);
const firstRepaymentPage = await rpc(worker.token, 'list_customer_credit_repayments', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_limit: 1,
  p_after_cursor: null,
});
assert.equal(firstRepaymentPage.response.status, 200, JSON.stringify(firstRepaymentPage.body));
assert.equal(firstRepaymentPage.body.items[0].repaymentId, firstPayload.repaymentId);
assert.equal(firstRepaymentPage.body.items[0].allocatedCents, '15000');
const firstRepaymentDetail = await rpc(worker.token, 'get_credit_repayment_detail', {
  p_shop_id: shopId,
  p_repayment_id: firstPayload.repaymentId,
});
assert.equal(firstRepaymentDetail.response.status, 200, JSON.stringify(firstRepaymentDetail.body));
assert.deepEqual(
  firstRepaymentDetail.body.allocations.map((allocation) => allocation.amountCents),
  ['10000', '5000'],
  'FIFO allocates oldest obligation first before using the next obligation',
);
assert.equal(firstRepaymentPage.body.items[0].allocationCount, 2);
assert.equal('operationId' in firstRepaymentDetail.body, false);
const repeated = await rpc(worker.token, 'record_credit_repayment', { p_envelope: firstEnvelope });
assert.equal(repeated.response.status, 200, JSON.stringify(repeated.body));
assert.equal(repeated.body.replayed, true);
const operationConflict = await rpc(worker.token, 'record_credit_repayment', {
  p_envelope: { ...envelope({ ...firstPayload, amountCents: '14999' }, firstEnvelope.operationId) },
});
assert.equal(operationConflict.body.kind, 'conflict');
assert.equal(operationConflict.body.code, 'operation_id_conflict');
const repaymentIdReplay = await record(firstPayload);
assert.equal(repaymentIdReplay.state, 'accepted');
assert.equal(repaymentIdReplay.code, 'repayment_replayed');
const repaymentIdConflict = await record({ ...firstPayload, amountCents: '14999' });
assert.equal(repaymentIdConflict.state, 'rejected');
assert.equal(repaymentIdConflict.code, 'repayment_id_conflict');
assert.deepEqual(
  await counts(customerId),
  effectsAfterFirstRepayment,
  'operation replay and repayment-id replay create no duplicate repayment, allocation, or cash effect',
);
const afterFirst = await request(
  `/rest/v1/customer_credit_position_view?shop_id=eq.${shopId}&customer_id=eq.${customerId}&select=outstanding_cents,available_headroom_cents`,
  { token: worker.token },
);
assert.equal(afterFirst.body[0].outstanding_cents, '8000');
assert.equal(afterFirst.body[0].available_headroom_cents, '12000');
const firstRead = await request(
  `/rest/v1/credit_repayment_view?shop_id=eq.${shopId}&repayment_id=eq.${firstPayload.repaymentId}&select=repayment_id,method,amount_cents,allocations`,
  { token: worker.token },
);
assert.equal(firstRead.response.status, 200, JSON.stringify(firstRead.body));
assert.deepEqual(
  firstRead.body[0].allocations.map((a) => a.amountCents),
  ['10000', '5000'],
);
const cashMovement = await request(
  `/rest/v1/cash_movement_view?shop_id=eq.${shopId}&operation_id=eq.${firstEnvelope.operationId}&select=movement_type,signed_delta_cents`,
  { token: worker.token },
);
assert.equal(cashMovement.response.status, 200, JSON.stringify(cashMovement.body));
assert.equal(cashMovement.body[0].movement_type, 'cash_repayment');
assert.equal(cashMovement.body[0].signed_delta_cents, '15000');
const cashAfterRepayment = await request(
  `/rest/v1/cash_position_view?shop_id=eq.${shopId}&shop_session_id=eq.${sessionId}&select=expected_cash_cents`,
  { token: worker.token },
);
assert.equal(
  cashAfterRepayment.body[0].expected_cash_cents,
  '16000',
  'cash repayment increases expected physical custody by its exact amount',
);
await mustRpc(owner.token, 'set_cash_policy', {
  p_shop_id: shopId,
  p_policy_id: randomUUID(),
  p_petty_cash_target_cents: '1',
  p_banking_weekdays: [0, 1, 2, 3, 4, 5, 6],
});
const ownerDeviceId = randomUUID();
await mustRpc(worker.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: deviceId,
});
await mustRpc(owner.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: ownerDeviceId,
});
const custodyRequestId = randomUUID();
const custodyRequest = {
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType: 'cash_deposit.request',
  payloadVersion: 1,
  shopId,
  actorId: worker.id,
  actorMembershipId: workerMembershipId,
  deviceId,
  localSequence: 1001,
  shopSessionId: sessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: { requestId: custodyRequestId, amountCents: '15999' },
};
const custodyRequestResult = await mustRpc(worker.token, 'cash_deposit_command', {
  p_envelope: custodyRequest,
});
assert.equal(custodyRequestResult.state, 'accepted', JSON.stringify(custodyRequestResult));
const custodyApproval = await mustRpc(owner.token, 'cash_deposit_command', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'cash_deposit.decision',
    payloadVersion: 1,
    shopId,
    actorId: owner.id,
    actorMembershipId: ownerMembershipId,
    deviceId: ownerDeviceId,
    localSequence: 1,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      requestId: custodyRequestId,
      decision: 'approve',
      amountCents: '15999',
      custodianUserId: owner.id,
    },
  },
});
assert.equal(custodyApproval.state, 'accepted', JSON.stringify(custodyApproval));
const depositEnvelope = {
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType: 'bank_deposit.record',
  payloadVersion: 2,
  shopId,
  actorId: worker.id,
  actorMembershipId: workerMembershipId,
  deviceId,
  localSequence: 1002,
  shopSessionId: sessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    depositId: randomUUID(),
    requestId: custodyRequestId,
    custodianUserId: owner.id,
    amountCents: '15999',
  },
};
const depositResult = await mustRpc(worker.token, 'bank_deposit_record', {
  p_envelope: depositEnvelope,
});
assert.equal(depositResult.state, 'accepted');
const custodyView = await mustRpc(worker.token, 'cash_deposit_custody_v1', {
  p_shop_id: shopId,
});
const handedOverRequest = custodyView.items.find((item) => item.requestId === custodyRequestId);
assert.equal(handedOverRequest.state, 'HANDED_OVER');
assert.equal(handedOverRequest.amountCents, '15999');
const depositRead = JSON.parse(
  sqlScalar(`
    select jsonb_build_object(
      'available_before_cents', available_before_cents::text,
      'expected_deposit_cents', expected_deposit_cents::text,
      'amount_cents', amount_cents::text
    )::text
    from public.bank_deposits
    where shop_id='${shopId}' and id='${depositEnvelope.payload.depositId}'
  `),
);
assert.deepEqual(
  depositRead,
  { available_before_cents: '16000', expected_deposit_cents: '15999', amount_cents: '15999' },
  'custody handover calculation includes physical repayment at the exact expected cash amount',
);
const cashAfterDeposit = await request(
  `/rest/v1/cash_position_view?shop_id=eq.${shopId}&shop_session_id=eq.${sessionId}&select=expected_cash_cents`,
  { token: worker.token },
);
assert.equal(cashAfterDeposit.body[0].expected_cash_cents, '1');

const suspendedPosition = await mustRpc(worker.token, 'get_customer_credit_position', {
  p_shop_id: shopId,
  p_customer_id: openingCustomer,
});
assert.equal(suspendedPosition.effectiveLimitCents, null);
assert.equal(suspendedPosition.availableHeadroomCents, null);
assert.equal(suspendedPosition.eligible, false);
const suspendedRepayment = await record({
  repaymentId: randomUUID(),
  customerId: openingCustomer,
  method: 'cash',
  amountCents: '500',
});
assert.equal(suspendedRepayment.code, 'repayment_recorded');
assert.equal(await position(openingCustomer), '2000');
const cashAfterSuspendedRepayment = await request(
  `/rest/v1/cash_position_view?shop_id=eq.${shopId}&shop_session_id=eq.${sessionId}&select=expected_cash_cents`,
  { token: worker.token },
);
assert.equal(cashAfterSuspendedRepayment.body[0].expected_cash_cents, '501');
const suspensionStillApplies = await mustRpc(worker.token, 'get_customer_credit_position', {
  p_shop_id: shopId,
  p_customer_id: openingCustomer,
});
assert.equal(suspensionStillApplies.effectiveLimitCents, null);
assert.equal(suspensionStillApplies.eligible, false);

for (const terminalApproved of [undefined, false, 'true', 1, null]) {
  const payload = {
    repaymentId: randomUUID(),
    customerId,
    method: 'card',
    amountCents: '1000',
    ...(terminalApproved === undefined ? {} : { terminalApproved }),
  };
  const rejected = await record(payload);
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.code, 'terminal_approval_required');
}
const cardPayload = {
  repaymentId: randomUUID(),
  customerId,
  method: 'card',
  amountCents: '8000',
  terminalApproved: true,
};
const cardEnvelope = envelope(cardPayload);
const cardResponse = await rpc(worker.token, 'record_credit_repayment', {
  p_envelope: cardEnvelope,
});
assert.equal(cardResponse.body.state, 'accepted');
const cardFactsBeforeReplay = await counts(customerId);
const cardReplay = await rpc(worker.token, 'record_credit_repayment', { p_envelope: cardEnvelope });
assert.equal(cardReplay.body.replayed, true);
assert.deepEqual(await counts(customerId), cardFactsBeforeReplay);
const card = cardResponse.body;
assert.equal(card.state, 'accepted');
assert.equal(card.code, 'repayment_recorded');
const repaymentPageOne = await rpc(worker.token, 'list_customer_credit_repayments', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_limit: 1,
  p_after_cursor: null,
});
assert.equal(repaymentPageOne.body.items[0].repaymentId, cardPayload.repaymentId);
assert.equal(typeof repaymentPageOne.body.nextCursor, 'string');
const repaymentPageTwo = await rpc(worker.token, 'list_customer_credit_repayments', {
  p_shop_id: shopId,
  p_customer_id: customerId,
  p_limit: 1,
  p_after_cursor: repaymentPageOne.body.nextCursor,
});
assert.deepEqual(
  repaymentPageTwo.body.items.map((item) => item.repaymentId),
  [firstPayload.repaymentId],
);
assert.equal(repaymentPageTwo.body.nextCursor, null);
assert.equal(
  new Set(
    [...repaymentPageOne.body.items, ...repaymentPageTwo.body.items].map(
      (item) => item.repaymentId,
    ),
  ).size,
  2,
);
const cardDetail = await rpc(worker.token, 'get_credit_repayment_detail', {
  p_shop_id: shopId,
  p_repayment_id: cardPayload.repaymentId,
});
assert.equal(cardDetail.body.method, 'card');
assert.deepEqual(
  cardDetail.body.allocations.map((allocation) => allocation.amountCents),
  ['3000', '5000'],
);
assert.equal('actorUserId' in cardDetail.body, false);
assert.equal('sessionId' in cardDetail.body, false);
assert.equal(
  (
    await request(
      `/rest/v1/cash_movement_view?shop_id=eq.${shopId}&operation_id=eq.${card.operationId}&select=id`,
      { token: worker.token },
    )
  ).body.length,
  0,
);
const cashAfterCard = await request(
  `/rest/v1/cash_position_view?shop_id=eq.${shopId}&shop_session_id=eq.${sessionId}&select=expected_cash_cents`,
  { token: worker.token },
);
assert.equal(
  cashAfterCard.body[0].expected_cash_cents,
  '501',
  'card repayment leaves expected physical custody unchanged',
);
const over = await record({
  repaymentId: randomUUID(),
  customerId,
  method: 'cash',
  amountCents: '1',
});
assert.equal(over.code, 'repayment_exceeds_outstanding');
const finalPosition = await request(
  `/rest/v1/customer_credit_position_view?shop_id=eq.${shopId}&customer_id=eq.${customerId}&select=outstanding_cents`,
  { token: worker.token },
);
assert.equal(finalPosition.body[0].outstanding_cents, '0');
// Partial-first FIFO: a repayment does not emit a zero allocation for later debt.
const partialCustomer = await creditCustomer('partial-first', [
  { amount: '10000', issuedOn: '2021-01-01' },
  { amount: '10000', issuedOn: '2021-02-01' },
]);
const partial = await record({
  repaymentId: randomUUID(),
  customerId: partialCustomer,
  method: 'card',
  amountCents: '4000',
  terminalApproved: true,
});
assert.equal(partial.code, 'repayment_recorded');
const partialRows = await request(
  `/rest/v1/credit_obligation_view?shop_id=eq.${shopId}&customer_id=eq.${partialCustomer}&select=ledger_seq,original_cents,allocated_cents,remaining_cents`,
  { token: worker.token },
);
assert.deepEqual(
  partialRows.body
    .sort((a, b) => a.ledger_seq - b.ledger_seq)
    .map((row) => [row.original_cents, row.allocated_cents, row.remaining_cents]),
  [
    ['10000', '4000', '6000'],
    ['10000', '0', '10000'],
  ],
);
assert.equal(await position(partialCustomer), '16000');
const repaymentReveal = await mustRpc(worker.token, 'reveal_customer_id_number', {
  p_shop_id: shopId,
  p_customer_id: partialCustomer,
  p_context: 'repayment',
});
assert.equal(repaymentReveal.allowed, false);
assert.equal(repaymentReveal.idNumber, null);
assert.equal(repaymentReveal.maskedIdNumber, null);

// Prior allocations are subtracted before determining the remaining FIFO capacity.
const priorCustomer = await creditCustomer('prior-allocation', [
  { amount: '10000', issuedOn: '2022-01-01' },
  { amount: '10000', issuedOn: '2022-02-01' },
]);
const priorFirst = await record({
  repaymentId: randomUUID(),
  customerId: priorCustomer,
  method: 'card',
  amountCents: '7000',
  terminalApproved: true,
});
assert.equal(priorFirst.code, 'repayment_recorded');
const priorSecond = await record({
  repaymentId: randomUUID(),
  customerId: priorCustomer,
  method: 'card',
  amountCents: '8000',
  terminalApproved: true,
});
assert.equal(priorSecond.code, 'repayment_recorded');
const priorRows = await request(
  `/rest/v1/credit_obligation_view?shop_id=eq.${shopId}&customer_id=eq.${priorCustomer}&select=ledger_seq,original_cents,allocated_cents,remaining_cents`,
  { token: worker.token },
);
assert.deepEqual(
  priorRows.body
    .sort((a, b) => a.ledger_seq - b.ledger_seq)
    .map((row) => [row.allocated_cents, row.remaining_cents]),
  [
    ['10000', '0'],
    ['5000', '5000'],
  ],
);
assert.equal(await position(priorCustomer), '5000');

// Legacy known-date, legacy cutover, and sale debt share one ledger_seq FIFO.
const crossSourceCustomer = randomUUID();
assert.equal(
  (
    await mustRpc(owner.token, 'register_customer', {
      p_shop_id: shopId,
      p_customer_id: crossSourceCustomer,
      p_name: 'FIFO',
      p_surname: 'Cross source',
      p_phone: '0821234567',
      p_id_number: syntheticSaId(),
      p_identity_inspected: true,
    })
  ).code,
  'registered',
);
for (const entry of [
  { amount: '7000', known: databaseToday, cutover: null },
  { amount: '8000', known: null, cutover: cutoverDueNextWeek },
]) {
  const legacy = await mustRpc(owner.token, 'record_legacy_credit_balance', {
    p_shop_id: shopId,
    p_legacy_balance_id: randomUUID(),
    p_customer_id: crossSourceCustomer,
    p_amount_cents: entry.amount,
    p_known_issued_on: entry.known,
    p_cutover_due_on: entry.cutover,
  });
  assert.equal(legacy.code, 'legacy_credit_recorded', JSON.stringify({ entry, legacy }));
}
await setCustomerCreditAccess(crossSourceCustomer, '30000', 1);
const crossProduct = randomUUID();
const crossPrice = randomUUID();
await mustRpc(owner.token, 'create_product', {
  p_product_id: crossProduct,
  p_shop_id: shopId,
  p_name: 'Cross source fixture',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: crossPrice,
  p_price_cents: '9000',
});
// Canonical stock opening (Sprint 11.4): the physical Sale must find an initialized product.
const openingOutcome = await mustRpc(owner.token, 'inventory_opening_balance', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'inventory.opening_balance',
    payloadVersion: 1,
    shopId,
    actorId: owner.id,
    deviceId: randomUUID(),
    localSequence: 1,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      openingId: randomUUID(),
      lines: [{ lineId: randomUUID(), productId: crossProduct, quantityThousandths: '0' }],
    },
  },
});
assert.equal(
  openingOutcome.code ?? openingOutcome.body?.code,
  'opening_recorded',
  JSON.stringify(openingOutcome),
);
const saleOpId = randomUUID();
const saleCreated = await mustRpc(worker.token, 'create_sale', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: saleOpId,
    operationType: 'sale.create',
    payloadVersion: 3,
    shopId,
    actorId: worker.id,
    deviceId,
    localSequence: 1000,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      saleId: randomUUID(),
      customerId: crossSourceCustomer,
      lines: [
        {
          lineId: randomUUID(),
          productId: crossProduct,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId: crossPrice,
          expectedLineTotalCents: '9000',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: '9000' }],
    },
  },
});
assert.equal(saleCreated.code, 'sale_recorded');
const crossSourceRepayment = await record({
  repaymentId: randomUUID(),
  customerId: crossSourceCustomer,
  method: 'card',
  amountCents: '24000',
  terminalApproved: true,
});
assert.equal(crossSourceRepayment.code, 'repayment_recorded');
const crossObligations = await request(
  `/rest/v1/credit_obligation_view?shop_id=eq.${shopId}&customer_id=eq.${crossSourceCustomer}&select=ledger_seq,source,ageing_basis,issued_on,original_cents,allocated_cents`,
  { token: worker.token },
);
crossObligations.body.sort((a, b) => a.ledger_seq - b.ledger_seq);
assert.deepEqual(
  crossObligations.body.map((row) => [
    row.source,
    row.ageing_basis,
    row.issued_on,
    row.original_cents,
    row.allocated_cents,
  ]),
  [
    ['legacy', 'legacy_known_date', databaseToday, '7000', '7000'],
    ['legacy', 'legacy_cutover_due_date', null, '8000', '8000'],
    ['sale', 'sale_issue', crossObligations.body[2].issued_on, '9000', '9000'],
  ],
);

// Exact multi-obligation payoff and immutable allocation count replay check.
const exactCustomer = await creditCustomer('exact-payoff', [
  { amount: '10000', issuedOn: '2023-01-01' },
  { amount: '8000', issuedOn: '2023-02-01' },
]);
const exactPayload = {
  repaymentId: randomUUID(),
  customerId: exactCustomer,
  method: 'cash',
  amountCents: '18000',
};
const exactEnvelope = envelope(exactPayload);
const exactAccepted = await rpc(worker.token, 'record_credit_repayment', {
  p_envelope: exactEnvelope,
});
assert.equal(exactAccepted.body.code, 'repayment_recorded');
const exactCounts = await counts(exactCustomer);
const exactReplay = await rpc(worker.token, 'record_credit_repayment', {
  p_envelope: exactEnvelope,
});
assert.equal(exactReplay.body.replayed, true);
assert.deepEqual(await counts(exactCustomer), exactCounts);
assert.deepEqual(exactCounts, { repayments: 1, allocations: 2, cash: 1 });
assert.equal(await position(exactCustomer), '0');

// Rejections preserve repayment, allocation, and cash facts atomically.
const overCustomer = await creditCustomer('overpay-atomicity', [
  { amount: '10000', issuedOn: '2024-01-01' },
]);
const overBefore = await counts(overCustomer);
const overRejected = await record({
  repaymentId: randomUUID(),
  customerId: overCustomer,
  method: 'cash',
  amountCents: '10001',
});
assert.equal(overRejected.code, 'repayment_exceeds_outstanding');
assert.deepEqual(await counts(overCustomer), overBefore);
for (const method of ['cash', 'card']) {
  const zeroCustomer = await creditCustomer(`zero-${method}`, []);
  const before = await counts(zeroCustomer);
  const rejected = await record({
    repaymentId: randomUUID(),
    customerId: zeroCustomer,
    method,
    amountCents: '1',
    ...(method === 'card' ? { terminalApproved: true } : {}),
  });
  assert.equal(rejected.code, 'repayment_exceeds_outstanding');
  assert.deepEqual(await counts(zeroCustomer), before);
  const deniedReveal = await mustRpc(worker.token, 'reveal_customer_id_number', {
    p_shop_id: shopId,
    p_customer_id: zeroCustomer,
    p_context: 'repayment',
  });
  assert.equal(deniedReveal.allowed, false);
  assert.equal(deniedReveal.idNumber, null);
  const confirmationReveal = await mustRpc(worker.token, 'reveal_customer_id_number', {
    p_shop_id: shopId,
    p_customer_id: zeroCustomer,
    p_context: 'identity_confirmation',
  });
  assert.equal(
    confirmationReveal.allowed,
    true,
    'the repayment outstanding gate does not change identity confirmation',
  );
  assert.equal(confirmationReveal.code, 'confirmed');
  assert.equal(confirmationReveal.idNumber, null);
  assert.match(confirmationReveal.maskedIdNumber, /^\*{9}\d{4}$/);
  const ownerReveal = await mustRpc(owner.token, 'reveal_customer_id_number', {
    p_shop_id: shopId,
    p_customer_id: zeroCustomer,
    p_context: 'owner_review',
  });
  assert.equal(ownerReveal.allowed, true, 'Owner review can still reveal full identity');
  assert.equal(ownerReveal.maskedIdNumber, null);
  assert.match(ownerReveal.idNumber, /^\d{13}$/);
}
const zeroRevealCustomer = await creditCustomer('bounded-reveal-denial', []);
const deniedCount = () =>
  Number(
    sqlScalar(
      `select count(*) from private.customer_identity_reveal_audit where shop_id='${shopId}'::uuid and actor_user_id='${worker.id}'::uuid and outcome='denied' and revealed_at>clock_timestamp()-interval '1 hour'`,
    ),
  );
for (let attempt = deniedCount(); attempt < 20; attempt += 1) {
  const denial = await mustRpc(worker.token, 'reveal_customer_id_number', {
    p_shop_id: shopId,
    p_customer_id: zeroRevealCustomer,
    p_context: 'repayment',
  });
  assert.equal(denial.allowed, false);
  assert.equal(denial.idNumber, null);
}
assert.equal(
  deniedCount(),
  20,
  'valid-member zero-outstanding denials are audited up to the configured hourly cap',
);
const auditColumns = sqlScalar(
  "select string_agg(column_name,',' order by ordinal_position) from information_schema.columns where table_schema='private' and table_name='customer_identity_reveal_audit'",
);
assert.equal(
  auditColumns,
  'id,shop_id,customer_id,actor_user_id,actor_role,revealed_at,reveal_context,outcome',
  'audit storage contains safe metadata only',
);
const cappedDenial = await mustRpc(worker.token, 'reveal_customer_id_number', {
  p_shop_id: shopId,
  p_customer_id: zeroRevealCustomer,
  p_context: 'repayment',
});
assert.equal(cappedDenial.allowed, false);
assert.equal(cappedDenial.idNumber, null);
assert.equal(
  deniedCount(),
  20,
  'denial audit rows stop increasing at the configured hourly cap without allowing reveal',
);
for (const amountCents of [
  '',
  ' ',
  '+1',
  '01',
  '1.0',
  '1e3',
  'NaN',
  'Infinity',
  '-1',
  '0',
  '9223372036854775808',
  '9'.repeat(10000),
]) {
  const invalidCustomer = await creditCustomer(`invalid-${randomUUID()}`, [
    { amount: '10000', issuedOn: '2024-02-01' },
  ]);
  const before = await counts(invalidCustomer);
  const rejected = await record({
    repaymentId: randomUUID(),
    customerId: invalidCustomer,
    method: 'cash',
    amountCents,
  });
  assert.equal(rejected.state, 'rejected');
  assert.ok(['invalid_amount', 'amount_out_of_range'].includes(rejected.code));
  assert.deepEqual(await counts(invalidCustomer), before);
  assert.ok(
    !JSON.stringify(rejected).match(
      /sqlstate|constraint|trigger|parse_credit_cents|credit_repayments/i,
    ),
  );
}
// Decimal text above JavaScript's exact integer range remains exact end to end.
const largeAmount = '9007199254740993';
const largeCustomer = await creditCustomer('bigint-exact', [
  { amount: largeAmount, issuedOn: '2024-03-01' },
]);
const largeAccepted = await record({
  repaymentId: randomUUID(),
  customerId: largeCustomer,
  method: 'card',
  amountCents: largeAmount,
  terminalApproved: true,
});
assert.equal(largeAccepted.code, 'repayment_recorded');
assert.equal(await position(largeCustomer), '0');
const largeRead = await request(
  `/rest/v1/credit_repayment_view?shop_id=eq.${shopId}&customer_id=eq.${largeCustomer}&select=amount_cents,allocations`,
  { token: worker.token },
);
assert.equal(largeRead.body[0].amount_cents, largeAmount);
assert.equal(largeRead.body[0].allocations[0].amountCents, largeAmount);
// Above bigint max is a structured rejection with no financial effects.
const rangeCustomer = await creditCustomer('bigint-range', [
  { amount: '9223372036854775807', issuedOn: '2024-04-01' },
]);
const rangeBefore = await counts(rangeCustomer);
assert.equal(
  await position(rangeCustomer),
  '9223372036854775807',
  'numeric obligation aggregation returns exact bigint maximum as text',
);
const tooLarge = await record({
  repaymentId: randomUUID(),
  customerId: rangeCustomer,
  method: 'cash',
  amountCents: '9223372036854775808',
});
assert.equal(tooLarge.state, 'rejected');
assert.equal(tooLarge.code, 'amount_out_of_range');
assert.deepEqual(await counts(rangeCustomer), rangeBefore);
const bigintMax = await record({
  repaymentId: randomUUID(),
  customerId: rangeCustomer,
  method: 'card',
  amountCents: '9223372036854775807',
  terminalApproved: true,
});
assert.equal(
  bigintMax.code,
  'repayment_recorded',
  'BIGINT max is accepted exactly when the card repayment is domain-valid',
);
assert.equal(
  await position(rangeCustomer),
  '0',
  'numeric outstanding subtraction reaches exact zero without overflow',
);
for (const table of ['credit_repayments', 'credit_repayment_allocations']) {
  const raw = await request(`/rest/v1/${table}?shop_id=eq.${shopId}`, { token: worker.token });
  assert.ok(raw.response.status >= 400, `${table} is not directly readable`);
}

const daysAgo = (days) => sqlScalar(`select ('${johannesburgToday}'::date-${days})::text`);
await setCustomerCreditAccess(rangeCustomer, '100000', 1);
const operationFacts = (operationId) =>
  sqlScalar(`select
    (select count(*) from public.sales where shop_id='${shopId}' and operation_id='${operationId}')||','||
    (select count(*) from public.sale_lines l join public.sales s on s.shop_id=l.shop_id and s.id=l.sale_id where s.shop_id='${shopId}' and s.operation_id='${operationId}')||','||
    (select count(*) from public.sale_payments where shop_id='${shopId}' and operation_id='${operationId}')||','||
    (select count(*) from public.inventory_movements where shop_id='${shopId}' and operation_id='${operationId}')||','||
    (select count(*) from public.cash_movements where shop_id='${shopId}' and operation_id='${operationId}')||','||
    (select count(*) from public.credit_obligations where shop_id='${shopId}' and operation_id='${operationId}')`);
const saleEnvelopeFor = (customer, payments, operationId = randomUUID(), payloadVersion = 3) => ({
  envelopeVersion: 1,
  operationId,
  operationType: 'sale.create',
  payloadVersion,
  shopId,
  actorId: worker.id,
  deviceId,
  localSequence: 3000 + Math.floor(Math.random() * 1000000),
  shopSessionId: sessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    saleId: randomUUID(),
    ...(payloadVersion === 3 ? { customerId: customer } : {}),
    lines: [
      {
        lineId: randomUUID(),
        productId: crossProduct,
        pricingMode: 'fixed',
        quantityThousandths: '1000',
        priceId: crossPrice,
        expectedLineTotalCents: '9000',
      },
    ],
    payments: payments.map(([method, amountCents]) => ({
      paymentId: randomUUID(),
      method,
      amountCents,
      ...(method === 'card' ? { terminalApproved: true } : {}),
    })),
  },
});
const createSale = (saleEnvelope) =>
  mustRpc(worker.token, 'create_sale', { p_envelope: saleEnvelope });
const readPosition = (customerId) =>
  mustRpc(worker.token, 'get_customer_credit_position', {
    p_shop_id: shopId,
    p_customer_id: customerId,
  });

// The obligation is 90 days due after issue. Issued 120 days ago means its
// first overdue day is within the active ban window today.
const activeBanCustomer = await creditCustomer('active-ban-api', [
  { amount: '10000', issuedOn: daysAgo(120) },
]);
await setCustomerCreditAccess(activeBanCustomer, '20000', 1);
let activePosition = await readPosition(activeBanCustomer);
assert.equal(activePosition.eligibilityReason, 'credit_ban_active');
assert.equal(activePosition.availableHeadroomCents, '10000');
const activeBanState = sqlScalar(
  `select overdue_outstanding::text||','||has_unpaid_overdue||','||ban_active||','||ban_start_on||','||ban_until_exclusive from private.credit_delinquency_state_now('${shopId}','${activeBanCustomer}')`,
);
assert.equal(
  activeBanState.split(',').slice(1).join(','),
  `true,true,${daysAgo(29)},${sqlScalar(`select ('${daysAgo(29)}'::date+90)::text`)}`,
);
const restrictedPayments = [
  [['credit', '9000']],
  [
    ['cash', '3000'],
    ['credit', '6000'],
  ],
];
for (const payments of restrictedPayments) {
  const blockedEnvelope = saleEnvelopeFor(activeBanCustomer, payments);
  assert.equal(activePosition.eligibilityReason, 'credit_ban_active');
  const before = operationFacts(blockedEnvelope.operationId);
  const blocked = await createSale(blockedEnvelope);
  assert.equal(blocked.code, 'credit_ban_active');
  assert.equal(blocked.state, 'rejected');
  assert.equal(operationFacts(blockedEnvelope.operationId), before);
  assert.equal(before, '0,0,0,0,0,0');
  const replay = await createSale(blockedEnvelope);
  assert.equal(replay.code, 'credit_ban_active');
  assert.equal(replay.state, 'rejected');
  assert.equal(operationFacts(blockedEnvelope.operationId), before);
}
for (const payments of [
  [['cash', '9000']],
  [['card', '9000']],
  [
    ['cash', '4500'],
    ['card', '4500'],
  ],
]) {
  const ordinary = await createSale(saleEnvelopeFor(activeBanCustomer, payments, randomUUID(), 2));
  assert.equal(ordinary.code, 'sale_recorded');
  assert.equal(ordinary.state, 'accepted');
}
assert.equal(
  (
    await record({
      repaymentId: randomUUID(),
      customerId: activeBanCustomer,
      method: 'card',
      amountCents: '10000',
      terminalApproved: true,
    })
  ).code,
  'repayment_recorded',
  'repayment remains accepted during an active ban',
);
const curedActiveState = sqlScalar(
  `select overdue_outstanding::text||','||has_unpaid_overdue||','||ban_active from private.credit_delinquency_state_now('${shopId}','${activeBanCustomer}')`,
);
assert.equal(curedActiveState, '0,false,true');
activePosition = await readPosition(activeBanCustomer);
assert.equal(activePosition.outstandingCents, '0');
assert.equal(activePosition.overdueOutstandingCents, '0');
assert.equal(activePosition.availableHeadroomCents, '20000');
assert.equal(activePosition.banActive, true);
assert.equal(activePosition.eligibilityReason, 'credit_ban_active');
const afterActiveCure = await createSale(saleEnvelopeFor(activeBanCustomer, [['credit', '9000']]));
assert.equal(afterActiveCure.code, activePosition.eligibilityReason);

const expiredBanCustomer = await creditCustomer('expired-ban-api', [
  { amount: '10000', issuedOn: daysAgo(220) },
]);
await setCustomerCreditAccess(expiredBanCustomer, '20000', 1);
const expiredState = sqlScalar(
  `select overdue_outstanding::text||','||has_unpaid_overdue||','||ban_active from private.credit_delinquency_state_now('${shopId}','${expiredBanCustomer}')`,
);
assert.equal(expiredState, '10000,true,false');
let expiredPosition = await readPosition(expiredBanCustomer);
assert.equal(expiredPosition.banActive, false);
assert.equal(expiredPosition.overdueOutstandingCents, '10000');
assert.equal(expiredPosition.availableHeadroomCents, '10000');
assert.equal(expiredPosition.eligibilityReason, 'credit_overdue_outstanding');
const expiredDeniedEnvelope = saleEnvelopeFor(expiredBanCustomer, [['credit', '9000']]);
const expiredDeniedBefore = operationFacts(expiredDeniedEnvelope.operationId);
const expiredDenied = await createSale(expiredDeniedEnvelope);
assert.equal(expiredDenied.code, expiredPosition.eligibilityReason);
assert.equal(expiredDenied.state, 'rejected');
assert.equal(expiredDeniedBefore, '0,0,0,0,0,0');
assert.equal(operationFacts(expiredDeniedEnvelope.operationId), expiredDeniedBefore);
const expiredReplay = await createSale(expiredDeniedEnvelope);
assert.equal(expiredReplay.code, expiredPosition.eligibilityReason);
assert.equal(expiredReplay.state, 'rejected');
assert.equal(operationFacts(expiredDeniedEnvelope.operationId), expiredDeniedBefore);
assert.equal(
  (
    await record({
      repaymentId: randomUUID(),
      customerId: expiredBanCustomer,
      method: 'card',
      amountCents: '10000',
      terminalApproved: true,
    })
  ).code,
  'repayment_recorded',
  'repayment remains accepted after ban expiry while overdue debt exists',
);
const curedExpiredState = sqlScalar(
  `select overdue_outstanding::text||','||has_unpaid_overdue||','||ban_active from private.credit_delinquency_state_now('${shopId}','${expiredBanCustomer}')`,
);
assert.equal(curedExpiredState, '0,false,false');
expiredPosition = await readPosition(expiredBanCustomer);
assert.equal(expiredPosition.banActive, false);
assert.equal(expiredPosition.overdueOutstandingCents, '0');
assert.equal(expiredPosition.availableHeadroomCents, '20000');
assert.equal(expiredPosition.eligible, true);
assert.equal(expiredPosition.eligibilityReason, 'eligible');
assert.equal(
  (await createSale(saleEnvelopeFor(expiredBanCustomer, [['credit', '9000']]))).code,
  'sale_recorded',
);

const zeroLimitBanCustomer = await creditCustomer('ban-zero-limit', [
  { amount: '10000', issuedOn: daysAgo(120) },
]);
await setCustomerCreditAccess(zeroLimitBanCustomer, '0', 1);
assert.equal(
  (await createSale(saleEnvelopeFor(zeroLimitBanCustomer, [['credit', '9000']]))).code,
  'credit_ban_active',
);
const creditAttention = await mustRpc(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(creditAttention);
const overdueAttention = creditAttention.items.find(
  (item) => item.attentionId === `credit_overdue:${zeroLimitBanCustomer}`,
);
assert.ok(overdueAttention, 'overdue canonical obligation is represented in Owner attention');
assert.equal(overdueAttention.type, 'A9');
assert.equal(overdueAttention.severity, 'ACTION_REQUIRED');
assert.ok(
  overdueAttention.childReasons.some((reason) => reason.reasonCode === 'credit_ban_active'),
);
assert.doesNotMatch(JSON.stringify(creditAttention), /near_limit|riskScore|predictive/i);

if (
  sqlScalar('select exists(select 1 from public.closing_regime_activation_gate where id)') !== 't'
) {
  const enabled = await admin('/rest/v1/rpc/enable_closing_regime_activation', 'POST', {
    p_capability_version: '11.5-worker-privacy-api',
    p_enabled_by: owner.id,
  });
  assert.equal(enabled.response.status, 200, JSON.stringify(enabled.body));
}
const closingRegime = await admin('/rest/v1/rpc/activate_stock_count_regime', 'POST', {
  p_shop_id: shopId,
  p_activated_by: owner.id,
});
assert.equal(closingRegime.response.status, 200, JSON.stringify(closingRegime.body));
const cashBeforeClose = await request(
  `/rest/v1/cash_position_view?shop_id=eq.${shopId}&shop_session_id=eq.${sessionId}&select=expected_cash_cents`,
  { token: worker.token },
);
assert.equal(cashBeforeClose.response.status, 200, JSON.stringify(cashBeforeClose.body));
const closingCashExpected = cashBeforeClose.body[0].expected_cash_cents;
await mustRpc(worker.token, 'begin_shop_closing_v2', {
  p_session_id: sessionId,
  p_blind_contract: 3,
});
const closingCashContext = await mustRpc(worker.token, 'get_cash_count_context', {
  p_shop_id: shopId,
  p_session_id: sessionId,
});
const closingCashCount = await mustRpc(worker.token, 'cash_count', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: 'cash.count',
    payloadVersion: 2,
    shopId,
    actorId: worker.id,
    actorMembershipId: workerMembershipId,
    deviceId,
    localSequence: 900001,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      countId: randomUUID(),
      countedCents: closingCashExpected,
      blindContext: closingCashContext,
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
assert.equal(closingCashCount.code, 'cash_counted');
const closingCashResult = await mustRpc(worker.token, 'get_cash_count_result', {
  p_shop_id: shopId,
  p_session_id: sessionId,
});
assert.equal(
  closingCashResult.expectedCents,
  closingCashExpected,
  'closing expected cash matches the session ledger, including recorded repayment inflows',
);

console.log(
  `Repayment and overdue-ban API passed: FIFO, repayment semantics, active/expired bans, cure, denial replay, mixed-sale atomicity, cash/card bypass, exact money for ${shopId}.`,
);
