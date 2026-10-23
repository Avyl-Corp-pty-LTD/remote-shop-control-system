import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const api = requireLocalUrl(env.API_URL);
const { ANON_KEY: anonKey, SERVICE_ROLE_KEY: serviceKey } = env;
const uuid = () => randomUUID();
function syntheticSouthAfricanId() {
  const prefix = `800101${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}0${Math.floor(Math.random() * 10)}`;
  let sum = 0;
  for (let index = 0; index < 12; index += 1) {
    let digit = Number(prefix[index]);
    if ((index + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${prefix}${(10 - (sum % 10)) % 10}`;
}

async function request(path, { token = anonKey, method = 'GET', body, service = false } = {}) {
  const key = service ? serviceKey : anonKey;
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  return { response, body: await response.json().catch(() => null) };
}
const admin = (path, method, body) =>
  request(path, { method, body, service: true, token: serviceKey });
const rpc = (token, name, body) => request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body });

async function createActor(prefix) {
  const email = `${prefix}-${uuid()}@example.test`;
  const password = `Sprint135-${uuid()}-Q9!`;
  const created = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.response.status, 200, JSON.stringify(created.body));
  const signedIn = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(signedIn.response.status, 200, JSON.stringify(signedIn.body));
  return { id: created.body.id, token: signedIn.body.access_token };
}
async function mustRpc(token, name, body) {
  const result = await rpc(token, name, body);
  assert.equal(result.response.status, 200, `${name}: ${JSON.stringify(result.body)}`);
  return Array.isArray(result.body) ? result.body[0] : result.body;
}

const owner = await createActor('s135-sales-owner');
const worker = await createActor('s135-sales-worker');
const shopId = uuid();
const sessionId = uuid();
const nonce = uuid();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: shopId, name: `Sprint 13.5 ${nonce}` })).response
    .status,
  201,
);
for (const [actor, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
]) {
  const membership = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: actor.id,
    role,
  });
  assert.equal(membership.response.status, 201, JSON.stringify(membership.body));
}
await mustRpc(owner.token, 'open_shop_session', { p_shop_id: shopId, p_session_id: sessionId });
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
const productId = uuid();
await mustRpc(owner.token, 'create_product', {
  p_product_id: productId,
  p_shop_id: shopId,
  p_name: `Synthetic report line ${nonce}`,
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'entered_at_sale',
  p_price_id: null,
  p_price_cents: null,
});
const operationId = uuid();
const saleId = uuid();
const lineId = uuid();
const operation = {
  envelopeVersion: 1,
  operationId,
  operationType: 'sale.create',
  payloadVersion: 2,
  shopId,
  actorId: worker.id,
  deviceId: uuid(),
  localSequence: 1,
  shopSessionId: sessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    saleId,
    payments: [{ paymentId: uuid(), method: 'cash', amountCents: '1000' }],
    lines: [
      {
        lineId,
        productId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '1000',
      },
    ],
  },
};
const created = await mustRpc(worker.token, 'create_sale', { p_envelope: operation });
assert.equal(created.code, 'sale_recorded', JSON.stringify(created));

const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
const report = await mustRpc(owner.token, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.equal(report.definitionVersion, 1);
assert.equal(report.period.from, day);
assert.equal(report.period.status, 'IN_PROGRESS');
assert.equal(report.metrics.originalGrossCents, '1000');
assert.equal(report.metrics.signedCorrectionEffectsCents, '0');
assert.equal(report.metrics.completedRefundPrincipalCents, '0');
assert.equal(report.metrics.netCompletedSalesCents, '1000');
assert.equal(report.metrics.originalSaleTransactions, 1);
assert.equal(report.metrics.netBasketDenominator, 1);
assert.equal(report.reconciliation.R1, 'PASS');
assert.equal(report.reconciliation.R7, 'PASS');

const creditCustomerId = uuid();
const customerRegistered = await mustRpc(owner.token, 'register_customer', {
  p_shop_id: shopId,
  p_customer_id: creditCustomerId,
  p_name: 'Historical',
  p_surname: `Credit ${nonce}`,
  p_phone: '0821234567',
  p_id_number: syntheticSouthAfricanId(),
  p_identity_inspected: true,
});
assert.equal(customerRegistered.code, 'registered');
assert.equal(
  (
    await mustRpc(owner.token, 'set_customer_credit_limit', {
      p_shop_id: shopId,
      p_customer_id: creditCustomerId,
      p_request_id: uuid(),
      p_limit_cents: '5000',
    })
  ).code,
  'customer_credit_limit_set',
);
const creditSaleOperation = {
  envelopeVersion: 1,
  operationId: uuid(),
  operationType: 'sale.create',
  payloadVersion: 3,
  shopId,
  actorId: worker.id,
  deviceId: uuid(),
  localSequence: 2,
  shopSessionId: sessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    saleId: uuid(),
    customerId: creditCustomerId,
    payments: [{ paymentId: uuid(), method: 'credit', amountCents: '2000' }],
    lines: [
      {
        lineId: uuid(),
        productId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: '2000',
      },
    ],
  },
};
const creditReservation = await mustRpc(worker.token, 'reserve_credit_sale_operation', {
  p_shop_id: shopId,
  p_reservation_request_id: uuid(),
  p_operation_type: creditSaleOperation.operationType,
  p_payload_version: creditSaleOperation.payloadVersion,
});
creditSaleOperation.operationId = creditReservation.operationId;
assert.equal(
  (await mustRpc(worker.token, 'create_sale', { p_envelope: creditSaleOperation })).code,
  'sale_recorded',
);

const creditReport = await mustRpc(owner.token, 'owner_report_credit_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.equal(creditReport.definitionVersion, 1);
assert.equal(creditReport.report, 'credit');
assert.ok(creditReport.assumptions.includes('BALANCE_AS_OF_EVENT_TIME_BOUNDARY'));
assert.equal(creditReport.metrics.creditIssuedCents, '2000');
assert.equal(creditReport.metrics.endingOutstandingCents, '2000');
assert.equal(creditReport.reconciliation.R4, 'PASS');
assert.ok(
  !JSON.stringify(creditReport).includes('0821234567'),
  'report does not expose customer phone',
);

const repayment = await mustRpc(worker.token, 'record_credit_repayment', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: uuid(),
    operationType: 'credit.repayment.record',
    payloadVersion: 1,
    shopId,
    actorId: worker.id,
    deviceId: uuid(),
    localSequence: 3,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      repaymentId: uuid(),
      customerId: creditCustomerId,
      method: 'cash',
      amountCents: '500',
    },
  },
});
assert.equal(repayment.code, 'repayment_recorded');
const creditAfterRepayment = await mustRpc(owner.token, 'owner_report_credit_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.equal(creditAfterRepayment.metrics.creditIssuedCents, '2000');
assert.equal(creditAfterRepayment.metrics.repaymentsCollectedCents, '500');
assert.equal(creditAfterRepayment.metrics.repaymentAllocationsCents, '500');
assert.equal(creditAfterRepayment.metrics.endingOutstandingCents, '1500');
assert.equal(creditAfterRepayment.reconciliation.R4, 'PASS');
assert.equal(creditAfterRepayment.metrics.unallocatedCollectionsCents, '0');
assert.equal(
  [
    'notYetDueCents',
    'overdue1To30Cents',
    'overdue31To60Cents',
    'overdue61To90Cents',
    'overdueOver90Cents',
  ]
    .reduce((sum, key) => sum + BigInt(creditAfterRepayment.metrics.aging[key]), 0n)
    .toString(),
  creditAfterRepayment.metrics.endingOutstandingCents,
  'M-23 age buckets partition the same historical ending obligation balance',
);
assert.equal(creditAfterRepayment.metrics.historicalBanState, 'NOT_RECORDED');
const salesAfterRepayment = await mustRpc(owner.token, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.equal(
  salesAfterRepayment.metrics.netCompletedSalesCents,
  (
    BigInt(report.metrics.netCompletedSalesCents) + BigInt(creditReport.metrics.creditIssuedCents)
  ).toString(),
  'credit repayment reduces receivable and does not create sales revenue',
);

const creditMutationSql = `begin;
set local session_replication_role='replica';
update public.credit_repayment_allocations set amount_cents=amount_cents+2000
  where shop_id='${shopId}'::uuid and customer_id='${creditCustomerId}'::uuid;
select set_config('request.jwt.claim.sub','${owner.id}',true);
select public.owner_report_credit_v1('${shopId}'::uuid,'DAY','${day}'::date);
rollback;`;
const creditMutationOutput = execFileSync(
  'psql',
  [env.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'],
  {
    input: creditMutationSql,
    encoding: 'utf8',
  },
);
const mutatedCreditReport = JSON.parse(creditMutationOutput.trim().split(/\r?\n/u).at(-1));
assert.equal(
  mutatedCreditReport.reconciliation.R4,
  'MISMATCH',
  'R4 rejects non-conserving checked credit ledger facts',
);
assert.equal(
  mutatedCreditReport.quality,
  'NEEDS_ATTENTION',
  'R4 mismatch remains visible in report quality',
);

const stockReport = await mustRpc(owner.token, 'owner_report_stock_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.equal(stockReport.definitionVersion, 1);
assert.equal(stockReport.report, 'stock');
assert.ok(stockReport.assumptions.includes('QUANTITY_BY_PRODUCT_AND_UNIT'));
assert.equal(stockReport.metrics.nativeUnitsPreserved, true);
assert.equal(stockReport.reconciliation.R3, 'PASS');
const stockProducts = [];
for (const [name, unitCode, quantityThousandths] of [
  ['Historical each stock', 'each', '5000'],
  ['Historical litre stock', 'litre', '2000'],
]) {
  const productId = uuid();
  const openingOperationId = uuid();
  await mustRpc(owner.token, 'create_product', {
    p_product_id: productId,
    p_shop_id: shopId,
    p_name: `${name} ${nonce}`,
    p_kind: 'physical',
    p_unit_code: unitCode,
    p_pricing_mode: 'fixed',
    p_price_id: uuid(),
    p_price_cents: '100',
  });
  const opening = await mustRpc(owner.token, 'inventory_opening_balance', {
    p_envelope: {
      envelopeVersion: 1,
      operationId: openingOperationId,
      operationType: 'inventory.opening_balance',
      payloadVersion: 1,
      shopId,
      actorId: owner.id,
      deviceId: uuid(),
      localSequence: stockProducts.length + 1,
      shopSessionId: sessionId,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: {
        openingId: uuid(),
        lines: [{ lineId: uuid(), productId, quantityThousandths }],
      },
    },
  });
  assert.equal(opening.code, 'opening_recorded');
  stockProducts.push({
    productId,
    unitCode,
    openingOperationId,
    quantity: (Number(quantityThousandths) / 1000).toFixed(3),
  });
}
const stockWithMovements = await mustRpc(owner.token, 'owner_report_stock_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
for (const expected of stockProducts) {
  const item = stockWithMovements.metrics.products.find(
    (row) => row.productId === expected.productId,
  );
  assert.ok(item, `missing product ${expected.productId}`);
  assert.equal(item.unitCode, expected.unitCode);
  assert.equal(item.beginningQuantity, '0');
  assert.equal(item.inPeriodMovement, expected.quantity);
  assert.equal(item.endingQuantity, expected.quantity);
  assert.equal(item.movementCount, 1);
  assert.equal(
    Number(item.beginningQuantity) + Number(item.inPeriodMovement),
    Number(item.endingQuantity),
    'R3 product/unit conservation',
  );
}
assert.equal(stockWithMovements.reconciliation.R3, 'PASS');

// Prove the report detects source/ledger disagreement. This deliberately
// bypasses immutable guards only inside a rollback-only transaction against
// the identity-verified disposable database supplied by the wrapper.
const corruptedOpeningOperation = stockProducts[0].openingOperationId;
const mutationSql = `begin;
set local session_replication_role='replica';
delete from public.inventory_movements where shop_id='${shopId}'::uuid and operation_id='${corruptedOpeningOperation}'::uuid;
select set_config('request.jwt.claim.sub','${owner.id}',true);
select public.owner_report_stock_v1('${shopId}'::uuid,'DAY','${day}'::date);
rollback;`;
const mutationOutput = execFileSync(
  'psql',
  [env.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'],
  {
    input: mutationSql,
    encoding: 'utf8',
  },
);
const mutatedStockReport = JSON.parse(mutationOutput.trim().split(/\r?\n/u).at(-1));
assert.equal(
  mutatedStockReport.reconciliation.R3,
  'MISMATCH',
  'R3 detects missing source-linked stock movement',
);
assert.equal(mutatedStockReport.quality, 'NEEDS_ATTENTION', 'R3 mismatch stays visible to Owner');

const attentionQuality = await mustRpc(owner.token, 'owner_attention_quality_totals', {
  p_shop_id: shopId,
});
assert.equal(attentionQuality.definitionVersion, 1);
assert.equal(attentionQuality.status, 'AVAILABLE');
assert.equal(
  attentionQuality.assessedCount + attentionQuality.couldNotBeFullyAssessed,
  attentionQuality.openParents,
  'quality counts reconcile to the canonical derived Attention set',
);
assert.equal(
  Object.values(attentionQuality.qualityCounts).reduce((sum, count) => sum + count, 0),
  attentionQuality.assessedCount,
);
assert.equal(attentionQuality.allClear, false, 'unknown cash basis must not produce all-clear');

for (const name of [
  'owner_report_credit_v1',
  'owner_report_stock_v1',
  'owner_attention_quality_totals',
]) {
  const args =
    name === 'owner_attention_quality_totals'
      ? { p_shop_id: shopId }
      : { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day };
  const denied = await rpc(worker.token, name, {
    ...args,
  });
  assert.equal(denied.response.status, 403, `${name} worker guard: ${JSON.stringify(denied.body)}`);
  const anonymous = await rpc(anonKey, name, {
    ...args,
  });
  assert.equal(anonymous.response.status, 401, `${name} anonymous guard`);
}

const cashReport = await mustRpc(owner.token, 'owner_report_cash_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.equal(cashReport.report, 'cash');
assert.equal(cashReport.period.sessionCount, 1);
assert.ok(cashReport.assumptions.includes('MISSING_OPENING_BASIS_REMAINS_UNKNOWN'));
assert.equal(cashReport.quality, 'UNKNOWN', 'missing opening basis is not presented as zero');
assert.equal(cashReport.metrics.sessions[0].expectedClosingCashCents, null);
assert.equal(cashReport.metrics.sessions[0].cashVarianceCents, null);
assert.equal(cashReport.reconciliation.R2, 'UNKNOWN');
assert.equal(cashReport.reconciliation.expectedClosingEqualsOpeningPlusMovements, false);

const r2ExpenseId = uuid();
const r2ExpenseOperationId = uuid();
const r2Expense = await mustRpc(owner.token, 'expense_record', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: r2ExpenseOperationId,
    operationType: 'expense.record',
    payloadVersion: 1,
    shopId,
    actorId: owner.id,
    deviceId: uuid(),
    localSequence: 10,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      expenseId: r2ExpenseId,
      categoryCode: 'utilities',
      description: 'R2 source reconciliation fixture',
      amountCents: '23',
      paymentSource: 'till_cash',
    },
  },
});
assert.equal(r2Expense.code, 'expense_recorded');
const r2MutationSql = `begin;
set local session_replication_role='replica';
delete from public.cash_movements where shop_id='${shopId}'::uuid and expense_id='${r2ExpenseId}'::uuid;
select set_config('request.jwt.claim.sub','${owner.id}',true);
select public.owner_report_cash_v1('${shopId}'::uuid,'DAY','${day}'::date);
rollback;`;
const r2MutationOutput = execFileSync(
  'psql',
  [env.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'],
  {
    input: r2MutationSql,
    encoding: 'utf8',
  },
);
const mutatedCashReport = JSON.parse(r2MutationOutput.trim().split(/\r?\n/u).at(-1));
assert.equal(
  mutatedCashReport.reconciliation.R2,
  'MISMATCH',
  'R2 detects till expense without independent cash movement',
);
assert.equal(mutatedCashReport.quality, 'NEEDS_ATTENTION', 'R2 mismatch remains visible to Owner');

const procurementReport = await mustRpc(owner.token, 'owner_report_procurement_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.equal(procurementReport.report, 'procurement');
assert.ok(procurementReport.assumptions.includes('PURCHASE_VALUE_IS_NOT_PAYMENT'));
assert.equal(procurementReport.metrics.purchases.length, 0);
assert.equal(procurementReport.metrics.totals.purchaseCount, 0);
assert.equal(procurementReport.metrics.totals.purchasePaymentCents, '0');
assert.deepEqual(procurementReport.metrics.totals.inTransitLines, []);

const procurementProductId = uuid();
const procurementPriceId = uuid();
await mustRpc(owner.token, 'create_product', {
  p_product_id: procurementProductId,
  p_shop_id: shopId,
  p_name: `Procurement report ${nonce}`,
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: procurementPriceId,
  p_price_cents: '100',
});
const supplierId = uuid();
await mustRpc(owner.token, 'create_supplier', {
  p_supplier_id: supplierId,
  p_shop_id: shopId,
  p_name: `Synthetic ${nonce}`,
});
const purchaseId = uuid();
const purchaseLineId = uuid();
const purchaseRecord = await mustRpc(owner.token, 'purchase_record', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: uuid(),
    operationType: 'purchase.record',
    payloadVersion: 1,
    shopId,
    actorId: owner.id,
    deviceId: uuid(),
    localSequence: 1,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      purchaseId,
      supplierId,
      purchaseDate: day,
      lines: [
        {
          lineId: purchaseLineId,
          productId: procurementProductId,
          quantityThousandths: '10000',
          lineCostCents: '5000',
        },
      ],
    },
  },
});
assert.equal(purchaseRecord.code, 'purchase_recorded');
const procurementWorkerMembership = await request(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${worker.id}&select=id`,
  { token: worker.token },
);
assert.equal(procurementWorkerMembership.response.status, 200);
assert.equal(
  (
    await mustRpc(owner.token, 'inventory_opening_balance', {
      p_envelope: {
        envelopeVersion: 1,
        operationId: uuid(),
        operationType: 'inventory.opening_balance',
        payloadVersion: 1,
        shopId,
        actorId: owner.id,
        deviceId: uuid(),
        localSequence: 2,
        shopSessionId: sessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          openingId: uuid(),
          lines: [{ lineId: uuid(), productId: procurementProductId, quantityThousandths: '1000' }],
        },
      },
    })
  ).code,
  'opening_recorded',
);
assert.equal(
  (
    await mustRpc(worker.token, 'purchase_receive', {
      p_envelope: {
        envelopeVersion: 1,
        operationId: uuid(),
        operationType: 'purchase.receive',
        payloadVersion: 1,
        shopId,
        actorId: worker.id,
        actorMembershipId: procurementWorkerMembership.body[0].id,
        deviceId: uuid(),
        localSequence: 4,
        shopSessionId: sessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          receiptId: uuid(),
          purchaseId,
          lines: [{ receiptLineId: uuid(), purchaseLineId, quantityThousandths: '4000' }],
        },
      },
    })
  ).code,
  'receipt_recorded',
);
const procurementWithReceipt = await mustRpc(owner.token, 'owner_report_procurement_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
const reportedPurchase = procurementWithReceipt.metrics.purchases.find(
  (row) => row.purchaseId === purchaseId,
);
assert.ok(reportedPurchase, 'canonical purchase is reported');
assert.equal(reportedPurchase.purchaseDate, day);
assert.equal(reportedPurchase.purchaseSessionId, sessionId);
assert.equal(reportedPurchase.lines[0].purchasedQuantity, '10.000');
assert.equal(reportedPurchase.lines[0].receivedQuantity, '4.000');
assert.equal(reportedPurchase.lines[0].inTransitQuantity, '6.000');
assert.equal(
  reportedPurchase.payments.length,
  0,
  'purchase and receipt do not fabricate a payment',
);
assert.equal(reportedPurchase.receipts.length, 1);
assert.equal(reportedPurchase.receipts[0].receiptSessionId, sessionId);
assert.equal(reportedPurchase.receipts[0].lines[0].quantity, '4.000');
assert.equal(procurementWithReceipt.metrics.totals.purchaseCount, 1);
assert.equal(procurementWithReceipt.metrics.totals.purchasePaymentCents, '0');
assert.equal(procurementWithReceipt.metrics.totals.inTransitLines[0].quantity, '6.000');

const replacementProductId = uuid();
const replacementPriceId = uuid();
await mustRpc(owner.token, 'create_product', {
  p_product_id: replacementProductId,
  p_shop_id: shopId,
  p_name: `Replacement ${nonce}`,
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: replacementPriceId,
  p_price_cents: '1000',
});
const membership = await request(
  `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${worker.id}&select=id`,
  { token: worker.token },
);
assert.equal(membership.response.status, 200);
const correction = await mustRpc(worker.token, 'correct_sale', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: uuid(),
    operationType: 'sale.correct',
    payloadVersion: 1,
    shopId,
    actorId: worker.id,
    actorMembershipId: membership.body[0].id,
    deviceId: uuid(),
    localSequence: 1,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      saleId,
      expectedRevision: 0,
      lineCorrections: [
        {
          sourceType: 'sale_line',
          sourceLineId: lineId,
          reverseQuantityThousandths: '1000',
          replacement: {
            productId: replacementProductId,
            quantityThousandths: '1000',
            pricingMode: 'fixed',
            priceId: replacementPriceId,
          },
        },
      ],
      effectiveTenderCents: { cash: '1000', card: '0', credit: '0' },
      stockEffectAck: 'none',
    },
  },
});
assert.equal(correction.code, 'sale_corrected', JSON.stringify(correction));
const afterCorrection = await mustRpc(owner.token, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.equal(afterCorrection.metrics.originalGrossCents, '3000');
assert.equal(afterCorrection.metrics.signedCorrectionEffectsCents, '0');
assert.equal(afterCorrection.metrics.netCompletedSalesCents, '3000');
assert.equal(afterCorrection.metrics.originalSaleTransactions, 2);
assert.equal(afterCorrection.metrics.cashTenderEffectCents, '1000');
assert.equal(afterCorrection.metrics.creditTenderEffectCents, '2000');
assert.equal(afterCorrection.reconciliation.R1, 'PASS');

const anchorDay = new Date(`${day}T00:00:00.000Z`);
const mondayOffset = (anchorDay.getUTCDay() + 6) % 7;
const weekStartDate = new Date(anchorDay.getTime() - mondayOffset * 86_400_000);
const dailyR5 = [];
for (let offset = 0; offset < 7; offset += 1) {
  const date = new Date(weekStartDate.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
  const reportForDay = await mustRpc(owner.token, 'owner_report_sales_v1', {
    p_shop_id: shopId,
    p_period: 'DAY',
    p_anchor_date: date,
  });
  assert.equal(
    reportForDay.period.from,
    date,
    'R5 daily ranges begin at their exact half-open date',
  );
  assert.equal(
    reportForDay.period.toExclusive,
    new Date(weekStartDate.getTime() + (offset + 1) * 86_400_000).toISOString().slice(0, 10),
  );
  dailyR5.push(reportForDay);
}
const weeklyR5 = await mustRpc(owner.token, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'WEEK',
  p_anchor_date: weekStartDate.toISOString().slice(0, 10),
});
assert.equal(weeklyR5.period.from, weekStartDate.toISOString().slice(0, 10));
assert.equal(
  weeklyR5.period.toExclusive,
  new Date(weekStartDate.getTime() + 7 * 86_400_000).toISOString().slice(0, 10),
);
const dailyR5Net = dailyR5.reduce(
  (sum, reportForDay) => sum + BigInt(reportForDay.metrics?.netCompletedSalesCents ?? '0'),
  0n,
);
assert.equal(
  dailyR5Net.toString(),
  weeklyR5.metrics.netCompletedSalesCents,
  'R5 adjacent disjoint day periods add to the Monday-start week total',
);
const dailySessionIds = dailyR5.flatMap((reportForDay) =>
  reportForDay.period.sessions.map((session) => session.sessionId),
);
assert.equal(
  new Set(dailySessionIds).size,
  dailySessionIds.length,
  'R5 daily periods have no overlapping session population',
);
assert.deepEqual(
  new Set(dailySessionIds),
  new Set(weeklyR5.period.sessions.map((session) => session.sessionId)),
  'R5 daily and weekly session populations agree',
);

const detail = await mustRpc(owner.token, 'owner_sale_detail_v1', {
  p_shop_id: shopId,
  p_sale_id: saleId,
});
assert.equal(detail.saleId, saleId);
assert.equal(detail.originalSessionId, sessionId);
assert.equal(detail.lines[0].lineId, lineId);
assert.equal(detail.amendments.length, 1);
assert.equal(detail.amendments[0].eventSessionId, sessionId);
assert.equal(detail.amendments[0].lines.length, 2);
const creditSaleDetail = await mustRpc(owner.token, 'owner_sale_detail_v1', {
  p_shop_id: shopId,
  p_sale_id: creditSaleOperation.payload.saleId,
});
const sourceIdentifiedSales = [
  detailForR6(saleId, detail),
  detailForR6(creditSaleOperation.payload.saleId, creditSaleDetail),
];
assert.equal(
  new Set(sourceIdentifiedSales.map((row) => row.saleId)).size,
  2,
  'R6 source identity has no duplicate sale rows',
);
const detailReproducedNet = sourceIdentifiedSales.reduce((sum, row) => sum + row.netCents, 0n);
assert.equal(
  detailReproducedNet.toString(),
  afterCorrection.metrics.netCompletedSalesCents,
  'R6 independently identified sale details reproduce the period headline',
);

for (let index = 0; index < 21; index += 1) {
  const tiedProductId = uuid();
  await mustRpc(owner.token, 'create_product', {
    p_product_id: tiedProductId,
    p_shop_id: shopId,
    p_name: `Top product tie ${index} ${nonce}`,
    p_kind: 'digital_service',
    p_unit_code: 'each',
    p_pricing_mode: 'entered_at_sale',
    p_price_id: null,
    p_price_cents: null,
  });
  const tiedSaleId = uuid();
  assert.equal(
    (
      await mustRpc(worker.token, 'create_sale', {
        p_envelope: {
          envelopeVersion: 1,
          operationId: uuid(),
          operationType: 'sale.create',
          payloadVersion: 2,
          shopId,
          actorId: worker.id,
          deviceId: uuid(),
          localSequence: 1,
          shopSessionId: sessionId,
          clientCreatedAt: new Date().toISOString(),
          timezone: 'Africa/Johannesburg',
          dependencyIds: [],
          payload: {
            saleId: tiedSaleId,
            payments: [{ paymentId: uuid(), method: 'cash', amountCents: '100' }],
            lines: [
              {
                lineId: uuid(),
                productId: tiedProductId,
                pricingMode: 'entered_at_sale',
                quantityThousandths: '1000',
                unitPriceCents: '100',
              },
            ],
          },
        },
      })
    ).code,
    'sale_recorded',
  );
}
const productPerformance = await mustRpc(owner.token, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.equal(
  productPerformance.metrics.productsByQuantity.length,
  20,
  'M-08 returns top 20 native product/unit groups',
);
assert.equal(productPerformance.metrics.productsByValue.length, 20);
assert.equal(
  productPerformance.metrics.productsTruncated,
  true,
  'M-08 explicitly reports when eligible product groups exceed 20',
);
const byQuantity = productPerformance.metrics.productsByQuantity;
assert.deepEqual(
  [...byQuantity].sort((a, b) => {
    const quantityOrder = Number(
      BigInt(b.netQuantity.replace('.', '')) - BigInt(a.netQuantity.replace('.', '')),
    );
    return (
      quantityOrder ||
      a.productId.localeCompare(b.productId) ||
      a.unitCode.localeCompare(b.unitCode)
    );
  }),
  byQuantity,
  'M-08 ties use stable product and native-unit ordering',
);
const pendingOperationId = uuid();
const pendingSale = await mustRpc(worker.token, 'create_sale', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: pendingOperationId,
    operationType: 'sale.create',
    payloadVersion: 2,
    shopId,
    actorId: worker.id,
    deviceId: uuid(),
    localSequence: 1,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [uuid()],
    payload: {
      saleId: uuid(),
      payments: [{ paymentId: uuid(), method: 'cash', amountCents: '100' }],
      lines: [
        {
          lineId: uuid(),
          productId,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: '100',
        },
      ],
    },
  },
});
assert.equal(pendingSale.state, 'awaiting_dependencies');
const pendingExposureReport = await mustRpc(owner.token, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.equal(
  pendingExposureReport.metrics.possibleEffects.count,
  1,
  'M-09 discloses a canonical pending operation',
);
assert.equal(
  pendingExposureReport.metrics.possibleEffects.operations[0].operationId,
  pendingOperationId,
);
assert.equal(
  pendingExposureReport.metrics.possibleEffects.operations[0].amountState,
  'UNKNOWN_AMOUNT',
);
assert.equal(
  pendingExposureReport.metrics.netCompletedSalesCents,
  productPerformance.metrics.netCompletedSalesCents,
  'M-09 pending source payload never changes booked sales',
);

const activityFirst = await mustRpc(owner.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 2,
  p_cursor: null,
  p_event_class: null,
  p_session_id: null,
  p_from: null,
  p_to: null,
});
assert.equal(activityFirst.definitionVersion, 2);
assert.equal(activityFirst.items.length, 2);
assert.equal(activityFirst.hasMore, true);
assert.ok(activityFirst.items[0].serverTime >= activityFirst.items[1].serverTime);
assert.ok(activityFirst.items.every((event) => event.shopId === shopId));
const activityNext = await mustRpc(owner.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 2,
  p_cursor: activityFirst.nextCursor,
  p_event_class: null,
  p_session_id: null,
  p_from: null,
  p_to: null,
});
assert.ok(
  activityNext.items.every(
    (event) => !activityFirst.items.some((prior) => prior.eventId === event.eventId),
  ),
);

const equalTimePriceIds = [uuid(), uuid()];
for (const [index, equalTimePriceId] of equalTimePriceIds.entries()) {
  await mustRpc(owner.token, 'create_product', {
    p_product_id: uuid(),
    p_shop_id: shopId,
    p_name: `Activity equal-time price ${index} ${nonce}`,
    p_kind: 'digital_service',
    p_unit_code: 'each',
    p_pricing_mode: 'fixed',
    p_price_id: equalTimePriceId,
    p_price_cents: '19',
  });
}
const equalTimeFilterFrom = '2001-01-01T00:00:00Z';
const equalTimeFilterTo = '2001-01-01T00:00:01Z';
const equalTimeSql = `begin;
set local session_replication_role='replica';
update public.product_prices set created_at='2001-01-01T00:00:00Z'::timestamptz
where shop_id='${shopId}'::uuid and id=any(array['${equalTimePriceIds[0]}','${equalTimePriceIds[1]}']::uuid[]);
select set_config('request.jwt.claim.sub','${owner.id}',true);
with first_page as (
  select public.owner_activity_feed_v2('${shopId}'::uuid,1,null,'INTEGRITY',null,
    '${equalTimeFilterFrom}'::timestamptz,'${equalTimeFilterTo}'::timestamptz) response
), second_page as (
  select public.owner_activity_feed_v2('${shopId}'::uuid,1,first_page.response->'nextCursor','INTEGRITY',null,
    '${equalTimeFilterFrom}'::timestamptz,'${equalTimeFilterTo}'::timestamptz) response from first_page
)
select jsonb_build_object('first',first_page.response,'second',second_page.response)::text
from first_page cross join second_page;
rollback;`;
const equalTimeOutput = execFileSync(
  'psql',
  [env.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'],
  {
    input: equalTimeSql,
    encoding: 'utf8',
  },
);
const equalTimePages = JSON.parse(equalTimeOutput.trim().split(/\r?\n/u).at(-1));
const equalTimeEvents = [...equalTimePages.first.items, ...equalTimePages.second.items];
assert.equal(
  equalTimePages.first.hasMore,
  true,
  'equal-time Activity fixture continues through the cursor',
);
assert.equal(equalTimePages.second.hasMore, false);
assert.deepEqual(
  equalTimeEvents.map((event) => event.eventId),
  equalTimeEvents
    .map((event) => event.eventId)
    .slice()
    .sort()
    .reverse(),
  'Activity uses stable event-id descending order when server timestamps tie',
);
assert.deepEqual(
  new Set(equalTimeEvents.map((event) => event.sourceId)),
  new Set(equalTimePriceIds),
  'equal-time keyset pagination returns every filtered source once',
);
assert.ok(
  equalTimeEvents.every(
    (event) => Date.parse(event.serverTime) === Date.parse(equalTimeFilterFrom),
  ),
);
const saleActivity = await mustRpc(owner.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
  p_event_class: 'BUSINESS_EVENT',
  p_session_id: sessionId,
  p_from: null,
  p_to: null,
});
assert.ok(saleActivity.items.some((event) => event.eventType === 'sale.recorded'));
assert.ok(saleActivity.items.some((event) => event.eventType === 'sale.corrected'));
assert.ok(saleActivity.items.every((event) => event.eventSessionId === sessionId));
assert.ok(saleActivity.items.every((event) => event.eventClass === 'BUSINESS_EVENT'));
const saleEvents = saleActivity.items.filter((event) => event.eventType.startsWith('sale.'));
assert.ok(saleEvents.length >= 2);
assert.ok(saleEvents.every((event) => event.sourceClass === 'sale'));
assert.ok(saleEvents.every((event) => event.source.id === event.sourceId));
assert.ok(
  saleEvents
    .filter((event) => event.eventType === 'sale.recorded')
    .every((event) => event.canonicalRef.id === event.sourceId),
);
assert.ok(saleEvents.every((event) => event.detailRoute.startsWith('/owner/')));
const recordedSaleEvent = saleEvents.find(
  (event) => event.eventType === 'sale.recorded' && event.sourceId === saleId,
);
assert.equal(recordedSaleEvent.sourceId, saleId);
assert.equal(recordedSaleEvent.source.id, saleId);
assert.equal(recordedSaleEvent.recordedAt, recordedSaleEvent.serverTime);
assert.equal(recordedSaleEvent.sessionId, sessionId);
assert.equal(
  recordedSaleEvent.actorRef,
  operation.deviceId,
  'Activity exposes only the opaque actor device reference',
);
assert.equal(recordedSaleEvent.detailRoute, `/owner/reports/sale/${saleId}`);
const correctionActivity = saleActivity.items.find((event) => event.eventType === 'sale.corrected');
assert.ok(correctionActivity, 'canonical correction appears exactly as a business event');
assert.equal(
  correctionActivity.canonicalRef.id,
  saleId,
  'correction keeps the original sale reference',
);
assert.equal(correctionActivity.eventSessionId, sessionId, 'correction keeps its event session');
const businessEvents = await mustRpc(owner.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
  p_event_class: 'BUSINESS_EVENT',
  p_session_id: sessionId,
  p_from: null,
  p_to: null,
});
const purchaseActivity = businessEvents.items.find(
  (event) => event.eventId === `purchase:${purchaseId}`,
);
assert.equal(purchaseActivity?.source.table, 'purchases');
const receiptActivity = businessEvents.items.find(
  (event) => event.eventType === 'purchase.received',
);
assert.equal(receiptActivity?.source.table, 'receipts');
assert.equal(receiptActivity?.eventClass, 'BUSINESS_EVENT');
const openingActivity = businessEvents.items.find(
  (event) => event.eventType === 'inventory.opening_recorded',
);
assert.equal(openingActivity?.source.table, 'inventory_openings');
assert.equal(openingActivity?.eventClass, 'BUSINESS_EVENT');
for (const event of businessEvents.items) {
  assert.equal(
    event.source.id,
    event.sourceId,
    `${event.eventType} preserves canonical source identity`,
  );
  assert.equal(
    event.recordedAt,
    event.serverTime,
    `${event.eventType} orders by server record time`,
  );
  assert.ok(
    ['owner', 'worker', 'unknown'].includes(event.actorRole),
    `${event.eventType} preserves supported actor role`,
  );
  assert.ok(
    event.detailRoute === '/owner' || event.detailRoute.startsWith('/owner/'),
    `${event.eventType} points to an Owner destination`,
  );
}
assert.equal(
  new Set(businessEvents.items.map((event) => event.eventId)).size,
  businessEvents.items.length,
);
const lifecycleActivity = await mustRpc(owner.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
  p_event_class: 'LIFECYCLE_STEP',
  p_session_id: sessionId,
  p_from: null,
  p_to: null,
});
assert.ok(lifecycleActivity.items.some((event) => event.eventType === 'operation.accepted'));
assert.ok(lifecycleActivity.items.every((event) => event.eventClass === 'LIFECYCLE_STEP'));
const nonSessionActivity = await mustRpc(owner.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
  p_event_class: null,
  p_session_id: null,
  p_from: null,
  p_to: null,
});
assert.ok(
  nonSessionActivity.items.some(
    (event) =>
      event.eventType === 'customer.registered' &&
      event.source.table === 'customers' &&
      event.actorRole === 'unknown' &&
      event.eventClass === 'INTEGRITY',
  ),
);
assert.ok(
  nonSessionActivity.items.some(
    (event) =>
      event.eventType === 'customer.credit_limit_changed' &&
      event.source.table === 'customer_credit_limits' &&
      event.eventClass === 'INTEGRITY',
  ),
);
assert.ok(
  nonSessionActivity.items.some(
    (event) =>
      event.eventType === 'catalogue.price_changed' &&
      event.source.table === 'product_prices' &&
      event.eventClass === 'INTEGRITY',
  ),
);
assert.ok(
  nonSessionActivity.items.some(
    (event) =>
      event.eventType === 'credit.repayment.recorded' &&
      event.source.table === 'credit_repayments' &&
      event.canonicalRef.kind === 'credit_repayment',
  ),
);
const mismatchedCursor = await rpc(owner.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 2,
  p_cursor: activityFirst.nextCursor,
  p_event_class: 'BUSINESS_EVENT',
  p_session_id: null,
  p_from: null,
  p_to: null,
});
assert.notEqual(mismatchedCursor.response.status, 200, 'cursor cannot cross a filter scope');

const workerDenied = await rpc(worker.token, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.notEqual(workerDenied.response.status, 200, 'Worker cannot call Owner financial reporting');
const procurementWorkerDenied = await rpc(worker.token, 'owner_report_procurement_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.notEqual(
  procurementWorkerDenied.response.status,
  200,
  'Worker cannot call Owner procurement reporting',
);
const anonymousDenied = await rpc(anonKey, 'owner_sale_detail_v1', {
  p_shop_id: shopId,
  p_sale_id: saleId,
});
assert.notEqual(
  anonymousDenied.response.status,
  200,
  'anonymous caller cannot read Owner sale detail',
);
const invalidPeriod = await rpc(owner.token, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'CUSTOM',
  p_anchor_date: day,
});
assert.notEqual(invalidPeriod.response.status, 200, 'arbitrary report ranges are rejected');
const activityWorkerDenied = await rpc(worker.token, 'owner_activity_feed_v2', {
  p_shop_id: shopId,
  p_limit: 20,
  p_cursor: null,
  p_event_class: null,
  p_session_id: null,
  p_from: null,
  p_to: null,
});
assert.notEqual(activityWorkerDenied.response.status, 200, 'Worker cannot call Owner Activity v2');

// Full reader authority boundary: an authenticated Owner still cannot use an
// unrelated shop id, and membership revocation takes effect immediately.
const otherOwner = await createActor('s135-other-owner');
const revokedOwner = await createActor('s135-revoked-owner');
const nonMember = await createActor('s135-non-member');
const otherShopId = uuid();
assert.equal(
  (
    await admin('/rest/v1/shops', 'POST', {
      id: otherShopId,
      name: `Sprint 13.5 other ${uuid()}`,
    })
  ).response.status,
  201,
);
for (const actor of [otherOwner, revokedOwner]) {
  assert.equal(
    (
      await admin('/rest/v1/shop_memberships', 'POST', {
        shop_id: otherShopId,
        user_id: actor.id,
        role: 'owner',
      })
    ).response.status,
    201,
  );
}
const revokedMembership = await admin('/rest/v1/shop_memberships', 'POST', {
  shop_id: shopId,
  user_id: revokedOwner.id,
  role: 'owner',
});
assert.equal(revokedMembership.response.status, 201, JSON.stringify(revokedMembership.body));
const revokedMembershipLookup = await admin(
  `/rest/v1/shop_memberships?select=id&shop_id=eq.${shopId}&user_id=eq.${revokedOwner.id}&revoked_at=is.null`,
  'GET',
);
const revokedMembershipId = revokedMembershipLookup.body?.[0]?.id;
assert.ok(revokedMembershipId, 'revocation fixture has a canonical membership row');
const revokeResult = await admin(
  `/rest/v1/shop_memberships?id=eq.${revokedMembershipId}`,
  'PATCH',
  { revoked_at: new Date().toISOString() },
);
assert.equal(revokeResult.response.status, 204, JSON.stringify(revokeResult.body));

const foreignSessionId = uuid();
await mustRpc(otherOwner.token, 'open_shop_session', {
  p_shop_id: otherShopId,
  p_session_id: foreignSessionId,
});
await mustRpc(otherOwner.token, 'activate_shop_session', { p_session_id: foreignSessionId });
const foreignProductId = uuid();
await mustRpc(otherOwner.token, 'create_product', {
  p_product_id: foreignProductId,
  p_shop_id: otherShopId,
  p_name: `Foreign ${uuid()}`,
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'entered_at_sale',
  p_price_id: null,
  p_price_cents: null,
});
const foreignSaleId = uuid();
const foreignSale = await mustRpc(otherOwner.token, 'create_sale', {
  p_envelope: {
    envelopeVersion: 1,
    operationId: uuid(),
    operationType: 'sale.create',
    payloadVersion: 2,
    shopId: otherShopId,
    actorId: otherOwner.id,
    deviceId: uuid(),
    localSequence: 1,
    shopSessionId: foreignSessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      saleId: foreignSaleId,
      payments: [{ paymentId: uuid(), method: 'cash', amountCents: '1' }],
      lines: [
        {
          lineId: uuid(),
          productId: foreignProductId,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: '1',
        },
      ],
    },
  },
});
assert.equal(foreignSale.code, 'sale_recorded');
const crossTenantDetail = await rpc(owner.token, 'owner_sale_detail_v1', {
  p_shop_id: shopId,
  p_sale_id: foreignSaleId,
});
assert.notEqual(
  crossTenantDetail.response.status,
  200,
  'foreign sale reference is not resolved in another shop scope',
);
assert.ok(
  !JSON.stringify(crossTenantDetail.body).includes(foreignSaleId),
  'foreign detail error does not leak referenced record identity',
);

for (const [reader, args] of [
  ['owner_report_sales_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_refund_settlement_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_cash_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_credit_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_stock_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_procurement_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_attention_quality_totals', { p_shop_id: shopId }],
  [
    'owner_activity_feed_v2',
    {
      p_shop_id: shopId,
      p_limit: 10,
      p_cursor: null,
      p_event_class: null,
      p_session_id: null,
      p_from: null,
      p_to: null,
    },
  ],
  ['owner_sale_detail_v1', { p_shop_id: shopId, p_sale_id: saleId }],
  ['owner_sale_detail_v2', { p_shop_id: shopId, p_sale_id: saleId }],
]) {
  assert.notEqual(
    (await rpc(worker.token, reader, args)).response.status,
    200,
    `${reader} denies Worker role`,
  );
  assert.notEqual(
    (await rpc(nonMember.token, reader, args)).response.status,
    200,
    `${reader} denies non-member`,
  );
  const wrongShop = await rpc(otherOwner.token, reader, args);
  assert.notEqual(wrongShop.response.status, 200, `${reader} denies an Owner from another shop`);
  const revoked = await rpc(revokedOwner.token, reader, args);
  assert.notEqual(revoked.response.status, 200, `${reader} denies revoked shop membership`);
}
for (const [reader, args] of [
  ['owner_report_sales_v1', { p_shop_id: null, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_refund_settlement_v1', { p_shop_id: null, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_cash_v1', { p_shop_id: null, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_credit_v1', { p_shop_id: null, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_stock_v1', { p_shop_id: null, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_procurement_v1', { p_shop_id: null, p_period: 'DAY', p_anchor_date: day }],
  ['owner_attention_quality_totals', { p_shop_id: null }],
  [
    'owner_activity_feed_v2',
    {
      p_shop_id: null,
      p_limit: 10,
      p_cursor: null,
      p_event_class: null,
      p_session_id: null,
      p_from: null,
      p_to: null,
    },
  ],
  ['owner_sale_detail_v1', { p_shop_id: null, p_sale_id: saleId }],
  ['owner_sale_detail_v2', { p_shop_id: null, p_sale_id: saleId }],
]) {
  const invalidContext = await rpc(owner.token, reader, args);
  assert.notEqual(invalidContext.response.status, 200, `${reader} rejects missing shop context`);
}
const serviceRoleDenied = await rpc(serviceKey, 'owner_report_sales_v1', {
  p_shop_id: shopId,
  p_period: 'DAY',
  p_anchor_date: day,
});
assert.notEqual(
  serviceRoleDenied.response.status,
  200,
  'service_role has no report-reader execute grant',
);
for (const reader of [
  'owner_report_refund_settlement_v1',
  'owner_report_cash_v1',
  'owner_report_procurement_v1',
  'owner_report_credit_v1',
  'owner_report_stock_v1',
]) {
  const emptyPeriod = await mustRpc(owner.token, reader, {
    p_shop_id: shopId,
    p_period: 'DAY',
    p_anchor_date: '2020-01-01',
  });
  assert.equal(
    emptyPeriod.status,
    'NO_SESSIONS_IN_PERIOD',
    `${reader} exposes an empty period distinctly`,
  );
  assert.ok(emptyPeriod.assumptions.length > 0, `${reader} carries assumptions on empty periods`);
}
for (const [reader, args] of [
  ['owner_report_sales_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_refund_settlement_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_cash_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_credit_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_stock_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_report_procurement_v1', { p_shop_id: shopId, p_period: 'DAY', p_anchor_date: day }],
  ['owner_attention_quality_totals', { p_shop_id: shopId }],
  [
    'owner_activity_feed_v2',
    {
      p_shop_id: shopId,
      p_limit: 10,
      p_cursor: null,
      p_event_class: null,
      p_session_id: null,
      p_from: null,
      p_to: null,
    },
  ],
  ['owner_sale_detail_v1', { p_shop_id: shopId, p_sale_id: saleId }],
  ['owner_sale_detail_v2', { p_shop_id: shopId, p_sale_id: saleId }],
]) {
  assert.notEqual(
    (await rpc(anonKey, reader, args)).response.status,
    200,
    `${reader} denies anonymous callers`,
  );
  assert.notEqual(
    (await rpc(serviceKey, reader, args)).response.status,
    200,
    `${reader} denies service_role execute`,
  );
}

console.log(
  'Sprint 13.5 report/API checks passed: Sales/R1, Credit/R4, Stock/R3, procurement, Attention, Activity, R5/R6 targeted checks, and reader authority across Owner, Worker, other shop, revoked membership, anonymous and service-role contexts.',
);

function detailForR6(saleId, saleDetail) {
  assert.equal(saleDetail.saleId, saleId, 'R6 detail identity matches requested canonical sale');
  const correctionEffect = saleDetail.amendments
    .filter((amendment) => amendment.kind === 'correction')
    .flatMap((amendment) => amendment.lines)
    .reduce(
      (sum, line) => sum + BigInt(line.lineTotalCents) * (line.role === 'reversed' ? -1n : 1n),
      0n,
    );
  return { saleId, netCents: BigInt(saleDetail.originalGrossCents) + correctionEffect };
}
