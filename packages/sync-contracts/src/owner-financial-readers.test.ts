import { describe, expect, it } from 'vitest';
import {
  ownerCreditCustomersPageV1Schema,
  ownerExpenseRegisterV1Schema,
  ownerExpenseRegisterV2Schema,
  ownerExpenseRegisterV3Schema,
  ownerCashReportV4Schema,
  ownerCashCutoverProvenanceV1Schema,
  ownerLastVerifiedCashV1Schema,
  ownerSessionHistoryV1Schema,
} from './owner-financial-readers';

const asOf = '2026-11-01T10:00:00Z';

describe('Owner financial read contracts', () => {
  it('keeps an empty expense period distinct from missing or invented data', () => {
    expect(
      ownerExpenseRegisterV1Schema.parse({
        contractVersion: 1,
        asOf,
        status: 'AVAILABLE',
        filters: {
          fromDate: '2026-10-01',
          toDateExclusive: '2026-11-01',
          category: null,
          paymentSource: null,
        },
        definition: 'Recorded immutable expenses only; no corrections or reversals are inferred.',
        items: [],
        hasMore: false,
        nextCursor: null,
      }).items,
    ).toEqual([]);
  });

  it('rejects missing actor attribution and unknown response keys', () => {
    const base = {
      contractVersion: 1,
      asOf,
      status: 'AVAILABLE',
      filters: { fromDate: null, toDateExclusive: null, category: null, paymentSource: null },
      definition: 'Recorded immutable expenses only; no corrections or reversals are inferred.',
      items: [
        {
          expenseId: '00000000-0000-4000-8000-000000000001',
          sessionId: '00000000-0000-4000-8000-000000000002',
          businessDate: '2026-11-01',
          recordedAt: asOf,
          category: 'supplies',
          categoryLabel: 'Supplies',
          isOperatingExpense: true,
          paymentSource: 'till_cash',
          amountCents: '100',
          description: 'Tape',
          actorRole: 'worker',
        },
      ],
      hasMore: false,
      nextCursor: null,
    };
    expect(ownerExpenseRegisterV1Schema.parse(base).items).toHaveLength(1);
    const withoutActor: Partial<(typeof base.items)[number]> = { ...base.items[0]! };
    delete withoutActor.actorRole;
    expect(() => ownerExpenseRegisterV1Schema.parse({ ...base, items: [withoutActor] })).toThrow();
    expect(() => ownerExpenseRegisterV1Schema.parse({ ...base, surprise: true })).toThrow();
    expect(() =>
      ownerExpenseRegisterV1Schema.parse({
        ...base,
        items: [{ ...base.items[0], sessionId: null, provenance: 'OFF_SESSION_OWNER' }],
      }),
    ).toThrow();
  });

  it('accepts null-session provenance only in the version 2 expense register contract', () => {
    expect(
      ownerExpenseRegisterV2Schema.parse({
        contractVersion: 2,
        asOf,
        status: 'AVAILABLE',
        filters: {
          fromDate: '2026-11-01',
          toDateExclusive: '2026-11-02',
          category: null,
          paymentSource: 'non_till',
        },
        definition: 'Recorded immutable expenses only; no corrections or reversals are inferred.',
        items: [
          {
            expenseId: '00000000-0000-4000-8000-000000000001',
            sessionId: null,
            provenance: 'OFF_SESSION_OWNER',
            businessDate: '2026-11-01',
            recordedAt: asOf,
            category: 'utilities',
            categoryLabel: 'Utilities',
            isOperatingExpense: true,
            paymentSource: 'non_till',
            amountCents: '1250',
            description: 'Electricity',
            actorRole: 'owner',
          },
        ],
        hasMore: false,
        nextCursor: null,
      }).items[0],
    ).toMatchObject({
      sessionId: null,
      provenance: 'OFF_SESSION_OWNER',
      businessDate: '2026-11-01',
    });
  });

  it('strictly parses immutable originals with a separately linked V3 correction', () => {
    const result = ownerExpenseRegisterV3Schema.parse({
      contractVersion: 3,
      asOf,
      status: 'AVAILABLE',
      filters: { fromDate: null, toDateExclusive: null, category: null, paymentSource: null },
      definition:
        'Original immutable expenses with separately disclosed Owner bookkeeping corrections.',
      items: [
        {
          expenseId: '00000000-0000-4000-8000-000000000001',
          sessionId: null,
          provenance: 'OFF_SESSION_OWNER',
          businessDate: '2026-11-01',
          recordedAt: asOf,
          category: 'utilities',
          categoryLabel: 'Utilities',
          isOperatingExpense: true,
          paymentSource: 'non_till',
          amountCents: '1250',
          description: 'Electricity',
          actorRole: 'owner',
          ownerOperatingExpense: true,
          effectiveAmountCents: '900',
          effectiveCategory: 'utilities',
          correction: {
            correctionId: '00000000-0000-4000-8000-000000000010',
            correctionOperationId: '00000000-0000-4000-8000-000000000011',
            correctionType: 'amount_correction',
            reason: 'Invoice corrected',
            originalAmountCents: '1250',
            originalCategory: 'utilities',
            originalBusinessDate: '2026-11-01',
            correctedAmountCents: '900',
            correctedCategory: null,
            amountDeltaCents: '-350',
            accountingDate: '2026-11-02',
            recordedAt: asOf,
            actorUserId: '00000000-0000-4000-8000-000000000012',
            effectiveAmountCents: '900',
            effectiveCategory: 'utilities',
          },
        },
      ],
      hasMore: false,
      nextCursor: null,
    });
    expect(result.items[0]?.correction?.amountDeltaCents).toBe('-350');
    expect(() => ownerExpenseRegisterV3Schema.parse({ ...result, surprise: true })).toThrow();
  });

  it('strictly parses V4 correction-period totals without implying a cash receipt', () => {
    const report = ownerCashReportV4Schema.parse({
      definitionVersion: 2,
      report: 'cash',
      period: {
        kind: 'MONTH',
        from: '2026-11-01',
        toExclusive: '2026-12-01',
        status: 'NO_SESSIONS_IN_PERIOD',
        sessionCount: 0,
        sessions: [],
      },
      asOf,
      assumptions: ['CASH_COUNTS_ARE_UNCHANGED_BY_BOOKKEEPING_CORRECTIONS'],
      status: 'NO_SESSIONS_IN_PERIOD',
      quality: 'UNKNOWN',
      metrics: null,
      reconciliation: null,
      qualityDisclosure: {
        missingCountSessions: 0,
        exceptionCloses: 0,
        unreviewedVariances: 0,
        pendingCashAffectingOperations: 0,
        needsAttentionOperations: 0,
        possibleUnsyncedActivity: false,
      },
      financialActivity: {
        status: 'NO_FINANCIAL_ACTIVITY',
        offSessionOperatingExpenseCents: '0',
        offSessionExpenseCount: 0,
        totalOperatingExpenseCents: '0',
        expenseCorrectionActivity: {
          correctionCount: 1,
          originalGrossExpenseCents: '1250',
          periodAdjustmentCents: '-350',
          adjustedOperatingExpenseCents: '900',
          categoryDeltas: [{ category: 'utilities', deltaCents: '-350' }],
        },
      },
    });
    expect(report.financialActivity.expenseCorrectionActivity.adjustedOperatingExpenseCents).toBe(
      '900',
    );
    expect(() => ownerCashReportV4Schema.parse({ ...report, moneyReceivedCents: '350' })).toThrow();
  });

  it('distinguishes missing cash count from a counted zero', () => {
    const common = {
      contractVersion: 1,
      asOf,
      status: 'AVAILABLE',
      items: [],
      hasMore: false,
      nextCursor: null,
    };
    expect(
      ownerSessionHistoryV1Schema.parse({
        ...common,
        items: [
          {
            sessionId: '00000000-0000-4000-8000-000000000003',
            businessDate: '2026-11-01',
            state: 'CLOSED',
            openedAt: asOf,
            closedAt: asOf,
            closeMode: 'exception',
            cashCloseStatus: 'missing_excepted',
            stockCloseStatus: 'satisfied',
            basisSource: 'none',
            expectedCashCents: null,
            countedCashCents: null,
            varianceCents: null,
            countedAt: null,
            reviewState: 'NOT_COUNTED',
            missingCount: true,
          },
        ],
      }).items[0]?.countedCashCents,
    ).toBeNull();
    expect(
      ownerSessionHistoryV1Schema.parse({
        ...common,
        items: [
          {
            sessionId: '00000000-0000-4000-8000-000000000003',
            businessDate: '2026-11-01',
            state: 'CLOSED',
            openedAt: asOf,
            closedAt: asOf,
            closeMode: 'normal',
            cashCloseStatus: 'satisfied',
            stockCloseStatus: 'satisfied',
            basisSource: 'opening_float',
            expectedCashCents: '0',
            countedCashCents: '0',
            varianceCents: '0',
            countedAt: asOf,
            reviewState: 'NOT_APPLICABLE',
            missingCount: false,
          },
        ],
      }).items[0]?.countedCashCents,
    ).toBe('0');
  });

  it('makes unavailable verified cash explicit and rejects exception closes as verified', () => {
    const unavailable = {
      contractVersion: 1,
      asOf,
      status: 'AVAILABLE',
      availability: 'NO_VERIFIED_CASH',
      sessionId: null,
      businessDate: null,
      sessionClosedAt: null,
      countedAt: null,
      countId: null,
      countedCashCents: null,
      expectedCashCents: null,
      varianceCents: null,
      basisSource: null,
    };
    expect(ownerLastVerifiedCashV1Schema.parse(unavailable).availability).toBe('NO_VERIFIED_CASH');
    expect(() =>
      ownerLastVerifiedCashV1Schema.parse({
        ...unavailable,
        availability: 'AVAILABLE',
        closeMode: 'exception',
      }),
    ).toThrow();
  });

  it('preserves a counted normal close with unknown cash basis as AVAILABLE with null derived amounts', () => {
    expect(
      ownerLastVerifiedCashV1Schema.parse({
        contractVersion: 1,
        asOf,
        status: 'AVAILABLE',
        availability: 'AVAILABLE',
        sessionId: '00000000-0000-4000-8000-000000000010',
        businessDate: '2026-11-01',
        sessionClosedAt: asOf,
        countedAt: asOf,
        countId: '00000000-0000-4000-8000-000000000011',
        countedCashCents: '735',
        expectedCashCents: null,
        varianceCents: null,
        basisSource: 'none',
      }),
    ).toMatchObject({
      availability: 'AVAILABLE',
      countedCashCents: '735',
      expectedCashCents: null,
      varianceCents: null,
    });
  });

  it('accepts paged credit rows without imposing a customer-count ceiling', () => {
    const result = ownerCreditCustomersPageV1Schema.parse({
      contractVersion: 1,
      asOf,
      status: 'AVAILABLE',
      hasMore: true,
      nextCursor: '0123456789abcdef0123456789abcdef',
      items: Array.from({ length: 100 }, (_, i) => ({
        customerRef: `cust-${i}`,
        name: null,
        surname: null,
        outstandingCents: '1',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '0',
        eligibilityReason: 'limit_reached',
      })),
    });
    expect(result.items).toHaveLength(100);
  });

  it('preserves correction-only periods with negative adjustment totals as financial activity', () => {
    const result = ownerCashReportV4Schema.parse({
      definitionVersion: 2,
      report: 'cash',
      period: {
        kind: 'DAY',
        from: '2026-11-02',
        toExclusive: '2026-11-03',
        status: 'NO_SESSIONS_IN_PERIOD',
        sessionCount: 0,
        sessions: [],
      },
      asOf,
      assumptions: ['Session opening dates define periods.'],
      status: 'NO_SESSIONS_IN_PERIOD',
      quality: 'UNKNOWN',
      metrics: null,
      reconciliation: null,
      qualityDisclosure: {
        missingCountSessions: 0,
        exceptionCloses: 0,
        unreviewedVariances: 0,
        pendingCashAffectingOperations: 0,
        needsAttentionOperations: 0,
        possibleUnsyncedActivity: false,
      },
      financialActivity: {
        status: 'AVAILABLE',
        offSessionOperatingExpenseCents: '0',
        offSessionExpenseCount: 0,
        totalOperatingExpenseCents: '-600',
        expenseCorrectionActivity: {
          correctionCount: 1,
          originalGrossExpenseCents: '0',
          periodAdjustmentCents: '-600',
          adjustedOperatingExpenseCents: '-600',
          categoryDeltas: [{ category: 'utilities', deltaCents: '-600' }],
        },
      },
    });
    expect(result.financialActivity).toMatchObject({
      status: 'AVAILABLE',
      expenseCorrectionActivity: {
        correctionCount: 1,
        originalGrossExpenseCents: '0',
        periodAdjustmentCents: '-600',
        adjustedOperatingExpenseCents: '-600',
      },
    });
  });

  describe('cash cutover provenance', () => {
    const anchored = {
      contractVersion: 1,
      asOf,
      status: 'AVAILABLE',
      anchored: true,
      evidenceClass: 'legacy_regime_1',
      anchorCountId: '11111111-1111-4111-8111-111111111111',
      anchorSessionId: '22222222-2222-4222-8222-222222222222',
      anchorBusinessDate: '2026-11-10',
      countedCents: '9500',
      selectedAt: '2026-11-17T09:00:00+00:00',
      supersededBySessionId: null,
      supersededBySessionBusinessDate: null,
    };

    it('accepts an anchored record and the no-anchor answer', () => {
      expect(ownerCashCutoverProvenanceV1Schema.parse(anchored).anchored).toBe(true);
      expect(
        ownerCashCutoverProvenanceV1Schema.parse({
          contractVersion: 1,
          asOf,
          status: 'AVAILABLE',
          anchored: false,
        }).anchored,
      ).toBe(false);
    });

    it('rejects an invented source label, a negative or non-integer amount and unknown fields', () => {
      expect(() =>
        ownerCashCutoverProvenanceV1Schema.parse({ ...anchored, evidenceClass: 'blind' }),
      ).toThrow();
      expect(() =>
        ownerCashCutoverProvenanceV1Schema.parse({ ...anchored, countedCents: '95.00' }),
      ).toThrow();
      expect(() =>
        ownerCashCutoverProvenanceV1Schema.parse({ ...anchored, balance: '1' }),
      ).toThrow();
    });

    it('does not accept an anchor-less answer that carries an amount', () => {
      expect(() =>
        ownerCashCutoverProvenanceV1Schema.parse({
          contractVersion: 1,
          asOf,
          status: 'AVAILABLE',
          anchored: false,
          countedCents: '9500',
        }),
      ).toThrow();
    });
  });
});
