import { describe, expect, it } from 'vitest';
import {
  containsIdLikeDigitSequence,
  deviceActorEnrollmentSchema,
  expenseRecordPayloadV1Schema,
  expenseRecordPayloadV2Schema,
  isOfflineEligibleOperation,
  isOfflineEligibleWithProductKinds,
  OFFLINE_ELIGIBLE_OPERATIONS,
  OFFLINE_NEEDS_ATTENTION_CODES,
  OPERATION_TYPE_REGISTRY,
  resolvePayloadVersion,
} from './index';

const id = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c1';
const other = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c2';
const third = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c3';
const cashSale = {
  saleId: id,
  lines: [
    {
      lineId: other,
      productId: id,
      pricingMode: 'fixed',
      quantityThousandths: '1000',
      priceId: other,
      expectedLineTotalCents: '1200',
    },
  ],
  payments: [{ paymentId: id, method: 'cash', amountCents: '1200' }],
};
const cardSale = {
  ...cashSale,
  payments: [{ paymentId: id, method: 'card', amountCents: '1200', terminalApproved: true }],
};
const expense = {
  expenseId: id,
  categoryCode: 'supplies',
  description: 'Cleaning supplies',
  amountCents: '500',
  paymentSource: 'till_cash',
};

describe('known operation registry', () => {
  it('registers stock count operations as known but online-only', () => {
    for (const operationType of ['stock.count_submit', 'stock.reconciliation_decide'] as const) {
      expect(resolvePayloadVersion(OPERATION_TYPE_REGISTRY, operationType, 1)).toBe('supported');
      expect(isOfflineEligibleOperation({ operationType, payloadVersion: 1, payload: {} })).toBe(
        false,
      );
    }
  });

  it('includes the server credit repayment operation without making it offline-eligible', () => {
    expect(OPERATION_TYPE_REGISTRY['credit.repayment.record']).toEqual({
      minPayloadVersion: 1,
      maxPayloadVersion: 1,
    });
    expect(
      isOfflineEligibleOperation({
        operationType: 'credit.repayment.record',
        payloadVersion: 1,
        payload: { repaymentId: id, customerId: other, method: 'cash', amountCents: '100' },
      }),
    ).toBe(false);
  });

  it('declares the offline expense contract as a supported known version', () => {
    expect(resolvePayloadVersion(OPERATION_TYPE_REGISTRY, 'expense.record', 2)).toBe('supported');
    expect(resolvePayloadVersion(OPERATION_TYPE_REGISTRY, 'expense.record', 3)).toBe(
      'payload_version_unsupported',
    );
  });
});

describe('offline eligibility policy', () => {
  it('requires physical catalogue kinds for offline sale lines', () => {
    const operation = { operationType: 'sale.create', payloadVersion: 2, payload: cashSale };
    expect(isOfflineEligibleWithProductKinds(operation, new Map([[id, 'physical']]))).toBe(true);
    expect(isOfflineEligibleWithProductKinds(operation, new Map([[id, 'digital_service']]))).toBe(
      false,
    );
    expect(isOfflineEligibleWithProductKinds(operation, new Map())).toBe(false);
    const mixed = {
      ...cashSale,
      lines: [
        ...cashSale.lines,
        { ...cashSale.lines[0]!, lineId: third, productId: other, priceId: third },
      ],
    };
    expect(
      isOfflineEligibleWithProductKinds(
        { ...operation, payload: mixed },
        new Map([
          [id, 'physical'],
          [other, 'digital_service'],
        ]),
      ),
    ).toBe(false);
  });
  it('allows exactly sale.create v2 and expense.record v2', () => {
    expect(OFFLINE_ELIGIBLE_OPERATIONS).toEqual([
      { operationType: 'sale.create', payloadVersion: 2 },
      { operationType: 'expense.record', payloadVersion: 2 },
    ]);
    expect(Object.isFrozen(OFFLINE_ELIGIBLE_OPERATIONS)).toBe(true);
    for (const entry of OFFLINE_ELIGIBLE_OPERATIONS)
      expect(
        resolvePayloadVersion(OPERATION_TYPE_REGISTRY, entry.operationType, entry.payloadVersion),
      ).toBe('supported');
  });

  it('accepts cash and terminal-approved card sales only', () => {
    const sale = (payload: unknown) =>
      isOfflineEligibleOperation({ operationType: 'sale.create', payloadVersion: 2, payload });
    expect(sale(cashSale)).toBe(true);
    expect(sale(cardSale)).toBe(true);
    expect(
      sale({
        ...cashSale,
        payments: [{ paymentId: id, method: 'card', amountCents: '1200' }],
      }),
    ).toBe(false);
    expect(
      sale({
        ...cashSale,
        payments: [{ paymentId: id, method: 'credit', amountCents: '1200' }],
      }),
    ).toBe(false);
    expect(sale({ ...cashSale, customerId: other })).toBe(false);
    for (const payloadVersion of [1, 3])
      expect(
        isOfflineEligibleOperation({
          operationType: 'sale.create',
          payloadVersion,
          payload: cashSale,
        }),
      ).toBe(false);
  });

  it('accepts the expense subset and rejects purchase-linked or online-only shapes', () => {
    const offline = (payload: unknown) =>
      isOfflineEligibleOperation({ operationType: 'expense.record', payloadVersion: 2, payload });
    expect(offline(expense)).toBe(true);
    expect(offline({ ...expense, paymentSource: 'non_till', categoryCode: 'utilities' })).toBe(
      true,
    );
    expect(offline({ ...expense, categoryCode: 'purchase_payment', purchaseId: other })).toBe(
      false,
    );
    expect(offline({ ...expense, categoryCode: 'purchase_transport', purchaseId: other })).toBe(
      false,
    );
    expect(offline({ ...expense, offline: true })).toBe(false);
    expect(
      isOfflineEligibleOperation({
        operationType: 'expense.record',
        payloadVersion: 1,
        payload: expense,
      }),
    ).toBe(false);
  });

  it('keeps every other known operation offline-disabled regardless of payload', () => {
    for (const [operationType, range] of Object.entries(OPERATION_TYPE_REGISTRY))
      for (
        let version = range.minPayloadVersion;
        version <= range.maxPayloadVersion;
        version += 1
      ) {
        const allowed = OFFLINE_ELIGIBLE_OPERATIONS.some(
          (entry) => entry.operationType === operationType && entry.payloadVersion === version,
        );
        if (!allowed)
          for (const payload of [cashSale, expense, {}])
            expect(
              isOfflineEligibleOperation({ operationType, payloadVersion: version, payload }),
            ).toBe(false);
      }
  });

  it('publishes the stable Needs Attention codes for late and revoked work', () => {
    expect(OFFLINE_NEEDS_ATTENTION_CODES).toEqual([
      'actor_membership_revoked',
      'session_not_active',
      'session_unresolved',
    ]);
  });
});

describe('ID-like expense description guard', () => {
  it.each([
    '8001015009087',
    'Paid 800101 5009 087',
    'Paid 800101-5009-087',
    '80 01 01 5009 08 7',
    '800101.5009.087',
    '800101/5009/087',
    '800101_5009_087',
    '800101\u00a05009\u00a0087',
    '800101\u20135009\u2013087',
  ])('detects %j', (value) => {
    expect(containsIdLikeDigitSequence(value)).toBe(true);
    expect(expenseRecordPayloadV2Schema.safeParse({ ...expense, description: value }).success).toBe(
      false,
    );
  });

  it.each([
    'Invoice INV-2026-00123 paid',
    'Paid R1 234.56 on 2026-10-09',
    'Receipt 12345 dated 2026/10/09',
    'Supplier phone 072 123 4567',
    'Period 2026-10-01 - 2026-10-31',
    'Twelve digits 123456789012',
  ])('allows ordinary business text %j', (value) => {
    expect(containsIdLikeDigitSequence(value)).toBe(false);
    expect(expenseRecordPayloadV2Schema.safeParse({ ...expense, description: value }).success).toBe(
      true,
    );
  });

  it('leaves the online v1 expense contract unchanged', () => {
    expect(
      expenseRecordPayloadV1Schema.safeParse({
        ...expense,
        categoryCode: 'purchase_payment',
        purchaseId: other,
      }).success,
    ).toBe(true);
  });
});

describe('device enrollment result', () => {
  it('parses the register_device_actor result strictly', () => {
    const result = {
      kind: 'device_actor',
      shopId: id,
      deviceId: other,
      actorId: id,
      firstSeenAt: '2026-10-09T08:12:33.123456+00:00',
      replayed: false,
    };
    expect(deviceActorEnrollmentSchema.safeParse(result).success).toBe(true);
    expect(deviceActorEnrollmentSchema.safeParse({ ...result, membershipId: id }).success).toBe(
      false,
    );
    expect(deviceActorEnrollmentSchema.safeParse({ ...result, kind: 'result' }).success).toBe(
      false,
    );
  });
});
