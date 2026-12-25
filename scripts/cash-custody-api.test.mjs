import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';
import { isResumeRpc, withCurrentClosingAttempt } from './resume-shop-trading.mjs';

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
const businessDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(
  new Date(),
);
const priorBusinessDate = (() => {
  const date = new Date(`${businessDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
})();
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
const rpc = async (token, name, args) => {
  if (isResumeRpc(name)) args = withCurrentClosingAttempt(args, sql);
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
const owner = await user('custody-owner');
const worker = await user('custody-worker');
const shopId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: shopId, name: 'Custody cross-shop fixture' }))
    .response.status,
  201,
);
for (const [member, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
]) {
  assert.equal(
    (
      await admin('/rest/v1/shop_memberships', 'POST', {
        shop_id: shopId,
        user_id: member.id,
        role,
      })
    ).response.status,
    201,
  );
}

// Sprint 3E: requested/approved/declaration facts do not move cash. Only the
// approved physical handover creates one negative movement, while delivery and
// evidence review remain custody evidence rather than settlement.
const custodian = await user('custodian');
const revokedCustodian = await user('revoked-custodian');
const outsider = await user('outsider');
const custodyShopId = randomUUID();
const custodySessionId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: custodyShopId, name: 'Custody test shop' })).response
    .status,
  201,
);
for (const [member, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
  [custodian, 'worker'],
  [revokedCustodian, 'worker'],
])
  assert.equal(
    (
      await admin('/rest/v1/shop_memberships', 'POST', {
        shop_id: custodyShopId,
        user_id: member.id,
        role,
      })
    ).response.status,
    201,
  );
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: shopId,
      user_id: outsider.id,
      role: 'owner',
    })
  ).response.status,
  201,
  'outsider is an Owner of a different shop only',
);
const membershipFor = async (member) => {
  const found = await admin(
    `/rest/v1/shop_memberships?shop_id=eq.${custodyShopId}&user_id=eq.${member.id}&select=id`,
    'GET',
  );
  assert.equal(found.response.status, 200, JSON.stringify(found.body));
  assert.equal(found.body.length, 1);
  return found.body[0].id;
};
const [ownerMembership, workerMembership, custodianMembership, revokedCustodianMembership] =
  await Promise.all([
    membershipFor(owner),
    membershipFor(worker),
    membershipFor(custodian),
    membershipFor(revokedCustodian),
  ]);
await call(owner.token, 'open_shop_session', {
  p_session_id: custodySessionId,
  p_shop_id: custodyShopId,
});
await call(owner.token, 'set_cash_policy', {
  p_shop_id: custodyShopId,
  p_policy_id: randomUUID(),
  p_petty_cash_target_cents: '0',
  p_banking_weekdays: [1, 2, 3, 4, 5],
});
await call(owner.token, 'record_opening_cash_float', {
  p_shop_id: custodyShopId,
  p_float_id: randomUUID(),
  p_shop_session_id: custodySessionId,
  p_amount_cents: '100000',
});
await call(owner.token, 'activate_shop_session', { p_session_id: custodySessionId });
const outsiderMembershipResult = await admin(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${outsider.id}&select=id`,
  'GET',
);
assert.equal(outsiderMembershipResult.response.status, 200);
const outsiderMembership = outsiderMembershipResult.body[0].id;
const custodyDevices = {
  [owner.id]: randomUUID(),
  [worker.id]: randomUUID(),
  [custodian.id]: randomUUID(),
  [revokedCustodian.id]: randomUUID(),
  [outsider.id]: randomUUID(),
};
const custodyMemberships = {
  [owner.id]: ownerMembership,
  [worker.id]: workerMembership,
  [custodian.id]: custodianMembership,
  [revokedCustodian.id]: revokedCustodianMembership,
  [outsider.id]: outsiderMembership,
};
for (const member of [owner, worker, custodian, revokedCustodian])
  await call(member.token, 'register_device_actor', {
    p_shop_id: custodyShopId,
    p_device_id: custodyDevices[member.id],
  });
await call(outsider.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: custodyDevices[outsider.id],
});
const custodySeq = new Map();
function custodyEnvelope(member, type, payload, payloadVersion = 1, operationId = randomUUID()) {
  const localSequence = (custodySeq.get(member.id) ?? 0) + 1;
  custodySeq.set(member.id, localSequence);
  return {
    envelopeVersion: 1,
    operationId,
    operationType: type,
    payloadVersion,
    shopId: custodyShopId,
    actorId: member.id,
    actorMembershipId: custodyMemberships[member.id],
    deviceId: custodyDevices[member.id],
    localSequence,
    shopSessionId: custodySessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}
const custodyRpc = (token, name, operation) => rpc(token, name, { p_envelope: operation });
const requestId = randomUUID();
const requestEnvelope = custodyEnvelope(worker, 'cash_deposit.request', {
  requestId,
  amountCents: '25000',
});
const requestResult = await call(worker.token, 'cash_deposit_command', {
  p_envelope: requestEnvelope,
});
assert.equal(requestResult.state, 'accepted');
assert.equal(
  (await rows(owner.token, 'cash_movements', `shop_id=eq.${custodyShopId}&select=id`)).length,
  0,
  'request creates no cash movement',
);
const exactRequestReplay = await call(worker.token, 'cash_deposit_command', {
  p_envelope: requestEnvelope,
});
assert.equal(exactRequestReplay.replayed, true, 'exact request replay is idempotent');
const changedRequest = structuredClone(requestEnvelope);
changedRequest.payload.amountCents = '25001';
const requestConflict = await custodyRpc(worker.token, 'cash_deposit_command', changedRequest);
assert.equal(requestConflict.response.status, 200);
assert.equal(requestConflict.body.kind, 'conflict', 'changed semantic payload conflicts');
const invalidAmount = await call(worker.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(worker, 'cash_deposit.request', {
    requestId: randomUUID(),
    amountCents: '0',
  }),
});
assert.equal(invalidAmount.state, 'rejected', 'zero amount is rejected');
assert.equal(invalidAmount.code, 'invalid_payload');
const rejectedRequestId = randomUUID();
await call(worker.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(worker, 'cash_deposit.request', {
    requestId: rejectedRequestId,
    amountCents: '1000',
  }),
});
const rejection = await call(owner.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(owner, 'cash_deposit.decision', {
    requestId: rejectedRequestId,
    decision: 'reject',
    reason: 'Till total needs checking',
  }),
});
assert.equal(rejection.state, 'accepted');
const cancelledRequestId = randomUUID();
await call(worker.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(worker, 'cash_deposit.request', {
    requestId: cancelledRequestId,
    amountCents: '1000',
  }),
});
const cancellation = await call(worker.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(worker, 'cash_deposit.cancel', {
    requestId: cancelledRequestId,
    reason: 'No longer required',
  }),
});
assert.equal(cancellation.state, 'accepted');
const invalidCustodianRequestId = randomUUID();
await call(worker.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(worker, 'cash_deposit.request', {
    requestId: invalidCustodianRequestId,
    amountCents: '1000',
  }),
});
const invalidCustodian = await call(owner.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(owner, 'cash_deposit.decision', {
    requestId: invalidCustodianRequestId,
    decision: 'approve',
    amountCents: '1000',
    custodianUserId: outsider.id,
  }),
});
assert.equal(invalidCustodian.state, 'rejected', 'a member from another shop cannot be selected');
assert.equal(invalidCustodian.code, 'approval_details_mismatch');
const crossShopActor = await custodyRpc(
  outsider.token,
  'cash_deposit_command',
  custodyEnvelope(outsider, 'cash_deposit.request', {
    requestId: randomUUID(),
    amountCents: '1000',
  }),
);
assert.ok(
  crossShopActor.response.status >= 400 || crossShopActor.body.state !== 'accepted',
  'another-shop membership cannot authorize a custody request',
);
const crossShopOwnerApproval = await custodyRpc(
  outsider.token,
  'cash_deposit_command',
  custodyEnvelope(outsider, 'cash_deposit.decision', {
    requestId,
    decision: 'approve',
    amountCents: '25000',
    custodianUserId: custodian.id,
  }),
);
assert.ok(
  crossShopOwnerApproval.response.status >= 400 || crossShopOwnerApproval.body.state !== 'accepted',
  'an Owner from another shop cannot approve this request',
);
const workerRosterAccess = await custodyRpc(worker.token, 'cash_deposit_eligible_custodians_v1', {
  p_shop_id: custodyShopId,
});
assert.ok(workerRosterAccess.response.status >= 400, 'custodian roster is Owner-only');
const ownerRoster = await call(owner.token, 'cash_deposit_eligible_custodians_v1', {
  p_shop_id: custodyShopId,
});
assert.ok(ownerRoster.items.some((member) => member.userId === custodian.id));
const offlineEligibility = sql(
  `select bool_and(not private.offline_operation_eligible(code,version,'{}'::jsonb))::text from (values
    ('cash_deposit.request',1),('cash_deposit.decision',1),('cash_deposit.cancel',1),
    ('cash_deposit.delivery_report',1),('cash_deposit.evidence_review',1),('bank_deposit.record',2)
  ) as t(code,version)`,
);
assert.equal(offlineEligibility, 'true', 'all cash custody operations are rejected offline');
assert.equal(
  (await rows(owner.token, 'cash_movements', `shop_id=eq.${custodyShopId}&select=id`)).length,
  0,
  'rejection and cancellation create no till movement',
);

const legacyBypass = await custodyRpc(
  worker.token,
  'bank_deposit_record',
  custodyEnvelope(worker, 'bank_deposit.record', {
    depositId: randomUUID(),
    amountCents: '25000',
    bankedOn: businessDate,
  }),
);
assert.equal(legacyBypass.response.status, 200);
assert.equal(legacyBypass.body.code, 'cash_custody_required', 'new legacy v1 direct RPC is denied');
const ownerLegacyBypass = await custodyRpc(
  owner.token,
  'bank_deposit_record',
  custodyEnvelope(owner, 'bank_deposit.record', {
    depositId: randomUUID(),
    amountCents: '25000',
    bankedOn: businessDate,
  }),
);
assert.equal(ownerLegacyBypass.response.status, 200);
assert.equal(
  ownerLegacyBypass.body.code,
  'cash_custody_required',
  'Owner direct v1 RPC also requires custody workflow',
);
const excessiveRequestId = randomUUID();
await call(worker.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(worker, 'cash_deposit.request', {
    requestId: excessiveRequestId,
    amountCents: '100001',
  }),
});
await call(owner.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(owner, 'cash_deposit.decision', {
    requestId: excessiveRequestId,
    decision: 'approve',
    amountCents: '100001',
    custodianUserId: custodian.id,
  }),
});
const exceedsTillCash = await call(worker.token, 'bank_deposit_record', {
  p_envelope: custodyEnvelope(
    worker,
    'bank_deposit.record',
    {
      depositId: randomUUID(),
      requestId: excessiveRequestId,
      custodianUserId: custodian.id,
      amountCents: '100001',
    },
    2,
  ),
});
assert.equal(
  exceedsTillCash.code,
  'cash_insufficient',
  'handover cannot drive expected till cash negative',
);
const noApprovalHandover = await custodyRpc(
  worker.token,
  'bank_deposit_record',
  custodyEnvelope(
    worker,
    'bank_deposit.record',
    { depositId: randomUUID(), requestId, custodianUserId: custodian.id, amountCents: '25000' },
    2,
  ),
);
assert.equal(noApprovalHandover.response.status, 200);
assert.equal(
  noApprovalHandover.body.code,
  'approval_invalid',
  'direct v2 handover without Owner approval is denied',
);

const workerApproval = await call(worker.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(worker, 'cash_deposit.decision', {
    requestId,
    decision: 'approve',
    amountCents: '25000',
    custodianUserId: custodian.id,
  }),
});
assert.equal(workerApproval.state, 'rejected', 'Worker cannot self-approve');
assert.equal(workerApproval.code, 'owner_required');
const approvalEnvelopes = [0, 1].map(() =>
  custodyEnvelope(owner, 'cash_deposit.decision', {
    requestId,
    decision: 'approve',
    amountCents: '25000',
    custodianUserId: custodian.id,
  }),
);
const approvalResults = await Promise.all(
  approvalEnvelopes.map((operation) => custodyRpc(owner.token, 'cash_deposit_command', operation)),
);
for (const result of approvalResults)
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
assert.equal(
  approvalResults.filter((result) => result.body.state === 'accepted').length,
  1,
  'concurrent Owner approvals accept exactly one lifecycle decision',
);
assert.equal(
  (await rows(owner.token, 'cash_movements', `shop_id=eq.${custodyShopId}&select=id`)).length,
  0,
  'approval creates no cash movement',
);

const handoverEnvelopes = [0, 1].map(() =>
  custodyEnvelope(
    worker,
    'bank_deposit.record',
    {
      depositId: randomUUID(),
      requestId,
      custodianUserId: custodian.id,
      amountCents: '25000',
    },
    2,
  ),
);
const handoverResults = await Promise.all(
  handoverEnvelopes.map((operation) => custodyRpc(worker.token, 'bank_deposit_record', operation)),
);
for (const result of handoverResults)
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
assert.equal(
  handoverResults.filter((result) => result.body.state === 'accepted').length,
  1,
  'concurrent handovers create a single accepted custody transition',
);
const acceptedHandoverIndex = handoverResults.findIndex(
  (result) => result.body.state === 'accepted',
);
const exactHandoverReplay = await call(worker.token, 'bank_deposit_record', {
  p_envelope: handoverEnvelopes[acceptedHandoverIndex],
});
assert.equal(exactHandoverReplay.replayed, true, 'exact handover replay is idempotent');
const changedHandover = structuredClone(handoverEnvelopes[acceptedHandoverIndex]);
changedHandover.payload.amountCents = '25001';
const handoverConflict = await custodyRpc(worker.token, 'bank_deposit_record', changedHandover);
assert.equal(handoverConflict.response.status, 200);
assert.equal(handoverConflict.body.kind, 'conflict', 'changed handover payload conflicts');
const custodyMovement = await rows(
  owner.token,
  'cash_movements',
  `shop_id=eq.${custodyShopId}&select=signed_delta_cents,movement_type`,
);
assert.equal(custodyMovement.length, 1);
assert.deepEqual(custodyMovement[0], {
  signed_delta_cents: '-25000',
  movement_type: 'bank_deposit',
});
const expectedAfterHandover = await rows(
  owner.token,
  'cash_position_view',
  `shop_id=eq.${custodyShopId}&shop_session_id=eq.${custodySessionId}&select=expected_cash_cents`,
);
assert.deepEqual(expectedAfterHandover, [{ expected_cash_cents: '75000' }]);
const cashSummaryAfterHandover = await call(owner.token, 'owner_cash_summary_v2', {
  p_shop_id: custodyShopId,
});
assert.equal(cashSummaryAfterHandover.expectedCents, '75000');
assert.equal(cashSummaryAfterHandover.custody.outstandingHandoverCents, '25000');
assert.equal(
  cashSummaryAfterHandover.deposits.length,
  0,
  'unconfirmed custody is absent from settled legacy deposits',
);
assert.equal(
  (await rows(owner.token, 'bank_deposits', `shop_id=eq.${custodyShopId}&select=id`)).length,
  0,
  'legacy deposit reader hides custody until delivery evidence is separately reported',
);
const delivery = await call(custodian.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(custodian, 'cash_deposit.delivery_report', {
    requestId,
    bankReference: 'BANK-REF-17',
    evidenceMetadata: 'Receipt photo recorded',
  }),
});
assert.equal(delivery.state, 'accepted');
const review = await call(owner.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(owner, 'cash_deposit.evidence_review', {
    requestId,
    reviewOutcome: 'ACCEPTED',
    reviewNote: null,
  }),
});
assert.equal(review.state, 'accepted');
assert.equal(
  (await rows(owner.token, 'cash_movements', `shop_id=eq.${custodyShopId}&select=id`)).length,
  1,
  'delivery claim and Owner review create no further movement',
);
const custodyHistory = await call(owner.token, 'cash_deposit_custody_v1', {
  p_shop_id: custodyShopId,
});
const completedCustody = custodyHistory.items.find((item) => item.requestId === requestId);
assert.equal(completedCustody.state, 'OWNER_REVIEWED');
assert.equal(completedCustody.timeline.length, 5);
assert.equal(completedCustody.selfReported, false);
assert.equal(
  completedCustody.timeline.find((event) => event.type === 'APPROVED').actorUserId,
  owner.id,
);
const handoverEvidence = completedCustody.timeline.find((event) => event.type === 'HANDED_OVER');
assert.equal(handoverEvidence.actorUserId, worker.id);
assert.equal(handoverEvidence.giverUserId, worker.id);
assert.equal(handoverEvidence.custodianUserId, custodian.id);
assert.equal(handoverEvidence.amountCents, '25000');
assert.equal(
  completedCustody.timeline.find((event) => event.type === 'DELIVERY_REPORTED').actorUserId,
  custodian.id,
);
assert.equal(
  completedCustody.timeline.find((event) => event.type === 'OWNER_REVIEWED').actorUserId,
  owner.id,
);
const postHandoverCancellation = await call(worker.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(worker, 'cash_deposit.cancel', {
    requestId,
    reason: 'Cancellation must not reverse a handover',
  }),
});
assert.equal(postHandoverCancellation.state, 'rejected');
assert.equal(postHandoverCancellation.code, 'request_not_cancellable');
const selfReportedRequestId = randomUUID();
await call(worker.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(worker, 'cash_deposit.request', {
    requestId: selfReportedRequestId,
    amountCents: '1000',
  }),
});
await call(owner.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(owner, 'cash_deposit.decision', {
    requestId: selfReportedRequestId,
    decision: 'approve',
    amountCents: '1000',
    custodianUserId: owner.id,
  }),
});
await call(worker.token, 'bank_deposit_record', {
  p_envelope: custodyEnvelope(
    worker,
    'bank_deposit.record',
    {
      depositId: selfReportedRequestId,
      requestId: selfReportedRequestId,
      custodianUserId: owner.id,
      amountCents: '1000',
    },
    2,
  ),
});
await call(owner.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(owner, 'cash_deposit.delivery_report', {
    requestId: selfReportedRequestId,
    bankReference: null,
    evidenceMetadata: 'Owner delivered and self-reported',
  }),
});
const selfReportedHistory = await call(owner.token, 'cash_deposit_custody_v1', {
  p_shop_id: custodyShopId,
});
const selfReportedItem = selfReportedHistory.items.find(
  (item) => item.requestId === selfReportedRequestId,
);
assert.equal(selfReportedItem.selfReported, true);
assert.equal(selfReportedItem.state, 'DELIVERY_REPORTED');
assert.equal(
  selfReportedItem.timeline.find((event) => event.type === 'DELIVERY_REPORTED').actorUserId,
  owner.id,
);
const emptyCashReportV5 = await call(owner.token, 'owner_report_cash_v5', {
  p_shop_id: custodyShopId,
  p_period: 'DAY',
  p_anchor_date: priorBusinessDate,
});
assert.ok(emptyCashReportV5, 'an empty cash period still returns a report object');
assert.equal(emptyCashReportV5.definitionVersion, 5);
assert.equal(emptyCashReportV5.status, 'NO_SESSIONS_IN_PERIOD');
assert.equal(emptyCashReportV5.metrics, null);
assert.deepEqual(emptyCashReportV5.custody, {
  cashRemovedFromTillCents: '0',
  bankDeliveryReportedCents: '0',
  ownerReviewedCents: '0',
  settlementConfirmedCents: '0',
});
const cashReportV5 = await call(owner.token, 'owner_report_cash_v5', {
  p_shop_id: custodyShopId,
  p_period: 'DAY',
  p_anchor_date: businessDate,
});
assert.equal(cashReportV5.custody.cashRemovedFromTillCents, '26000');
assert.equal(cashReportV5.custody.bankDeliveryReportedCents, '26000');
assert.equal(cashReportV5.custody.ownerReviewedCents, '25000');
assert.equal(cashReportV5.custody.settlementConfirmedCents, '0');
const unrelatedFinancialCounts = sql(
  `select (select count(*) from public.expenses where shop_id=${q(custodyShopId)})::text||'|'||
    (select count(*) from public.sales where shop_id=${q(custodyShopId)})::text||'|'||
    (select count(*) from public.inventory_movements where shop_id=${q(custodyShopId)})::text||'|'||
    (select count(*) from public.credit_repayments where shop_id=${q(custodyShopId)})::text||'|'||
    (select count(*) from public.credit_obligations where shop_id=${q(custodyShopId)})::text`,
);
assert.equal(unrelatedFinancialCounts, '0|0|0|0|0', 'custody creates no unrelated financial facts');
const revokedRequestId = randomUUID();
await call(worker.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(worker, 'cash_deposit.request', {
    requestId: revokedRequestId,
    amountCents: '1000',
  }),
});
await call(owner.token, 'cash_deposit_command', {
  p_envelope: custodyEnvelope(owner, 'cash_deposit.decision', {
    requestId: revokedRequestId,
    decision: 'approve',
    amountCents: '1000',
    custodianUserId: revokedCustodian.id,
  }),
});
const revoked = await admin(
  `/rest/v1/shop_memberships?id=eq.${revokedCustodianMembership}`,
  'PATCH',
  {
    revoked_at: new Date().toISOString(),
  },
);
assert.equal(revoked.response.status, 200, JSON.stringify(revoked.body));
assert.equal(revoked.body.length, 1, 'the targeted custodian membership was updated');
assert.ok(revoked.body[0].revoked_at, 'the custodian membership is revoked');
const revokedCustodianHandover = await custodyRpc(
  worker.token,
  'bank_deposit_record',
  custodyEnvelope(
    worker,
    'bank_deposit.record',
    {
      depositId: revokedRequestId,
      requestId: revokedRequestId,
      custodianUserId: revokedCustodian.id,
      amountCents: '1000',
    },
    2,
  ),
);
assert.equal(revokedCustodianHandover.body.code, 'approval_invalid');
assert.equal(
  (await rows(owner.token, 'cash_movements', `shop_id=eq.${custodyShopId}&select=id`)).length,
  2,
  'revoked custodian membership cannot authorize handover',
);

// An approval may outlive the session's ability to accept physical cash:
// the lock and cash-count watermark forbid a post-count handover, and CLOSED
// remains immutable.
const preCountRequestId = randomUUID();
const postCountRequestId = randomUUID();
for (const nextRequestId of [preCountRequestId, postCountRequestId]) {
  await call(worker.token, 'cash_deposit_command', {
    p_envelope: custodyEnvelope(worker, 'cash_deposit.request', {
      requestId: nextRequestId,
      amountCents: '1000',
    }),
  });
  await call(owner.token, 'cash_deposit_command', {
    p_envelope: custodyEnvelope(owner, 'cash_deposit.decision', {
      requestId: nextRequestId,
      decision: 'approve',
      amountCents: '1000',
      custodianUserId: custodian.id,
    }),
  });
}
const closingRegimeEnabled = await admin('/rest/v1/rpc/enable_closing_regime_activation', 'POST', {
  p_capability_version: '11.5-cash-custody-api',
  p_enabled_by: owner.id,
});
assert.equal(closingRegimeEnabled.response.status, 200, JSON.stringify(closingRegimeEnabled.body));
const activatedCustody = await admin('/rest/v1/rpc/activate_stock_count_regime', 'POST', {
  p_shop_id: custodyShopId,
  p_activated_by: owner.id,
});
assert.equal(activatedCustody.response.status, 200, JSON.stringify(activatedCustody.body));
await call(worker.token, 'begin_shop_closing_v2', {
  p_session_id: custodySessionId,
  p_blind_contract: 3,
});
const preCountHandover = await call(worker.token, 'bank_deposit_record', {
  p_envelope: custodyEnvelope(
    worker,
    'bank_deposit.record',
    {
      depositId: randomUUID(),
      requestId: preCountRequestId,
      custodianUserId: custodian.id,
      amountCents: '1000',
    },
    2,
  ),
});
assert.equal(preCountHandover.state, 'accepted', 'CLOSING permits handover before cash count');
const custodyCountContext = await call(worker.token, 'get_cash_count_context', {
  p_shop_id: custodyShopId,
  p_session_id: custodySessionId,
});
const finalCount = await call(worker.token, 'cash_count', {
  p_envelope: custodyEnvelope(
    worker,
    'cash.count',
    {
      countId: randomUUID(),
      countedCents: '73000',
      blindContext: custodyCountContext,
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
});
assert.equal(finalCount.code, 'cash_counted');
const countedHandover = await call(worker.token, 'bank_deposit_record', {
  p_envelope: custodyEnvelope(
    worker,
    'bank_deposit.record',
    {
      depositId: randomUUID(),
      requestId: postCountRequestId,
      custodianUserId: custodian.id,
      amountCents: '1000',
    },
    2,
  ),
});
assert.equal(
  countedHandover.code,
  'session_cash_counted',
  'no handover can cross the cash-count watermark',
);
assert.equal(
  (await rows(owner.token, 'cash_movements', `shop_id=eq.${custodyShopId}&select=id`)).length,
  3,
);
const custodyClosed = await call(owner.token, 'close_shop_session_with_exception', {
  p_session_id: custodySessionId,
  p_closing_attempt_seq: Number(custodyCountContext.closingAttemptSeq),
  p_close_id: randomUUID(),
  p_reason_code: 'worker_unavailable',
  p_note: null,
  p_acknowledged_items: ['stock_count_missing'],
});
assert.equal(custodyClosed.state, 'closed');
const closedHandover = await call(worker.token, 'bank_deposit_record', {
  p_envelope: custodyEnvelope(
    worker,
    'bank_deposit.record',
    {
      depositId: randomUUID(),
      requestId: postCountRequestId,
      custodianUserId: custodian.id,
      amountCents: '1000',
    },
    2,
  ),
});
assert.equal(
  closedHandover.code,
  'session_not_active',
  'CLOSED session rejects cash custody mutation',
);
assert.equal(
  (await rows(owner.token, 'cash_movements', `shop_id=eq.${custodyShopId}&select=id`)).length,
  3,
);
console.log('Sprint 3E cash custody API tests passed.');
