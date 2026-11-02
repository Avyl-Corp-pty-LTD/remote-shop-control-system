import { describe, expect, it, vi } from 'vitest';
import { ownerDashboardReads } from './owner-dashboard';

describe('Owner financial reader RPC adapters', () => {
  it('passes the bounded expense filters and keyset cursor to the owner RPC', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        contractVersion: 1,
        asOf: '2026-11-01T10:00:00Z',
        status: 'AVAILABLE',
        filters: {
          fromDate: '2026-10-01',
          toDateExclusive: '2026-11-01',
          category: 'supplies',
          paymentSource: 'till_cash',
        },
        definition: 'Recorded immutable expenses only; no corrections or reversals are inferred.',
        items: [],
        hasMore: false,
        nextCursor: null,
      },
      error: null,
    });
    const client = { rpc } as never;

    await ownerDashboardReads.expenseRegisterV1(client, 'shop-id', {
      fromDate: '2026-10-01',
      toDateExclusive: '2026-11-01',
      category: 'supplies',
      paymentSource: 'till_cash',
      limit: 50,
      cursor: {
        recordedAt: '2026-10-30T12:00:00Z',
        expenseId: '00000000-0000-4000-8000-000000000001',
      },
    });

    expect(rpc).toHaveBeenCalledWith('owner_expense_register_v1', {
      p_shop_id: 'shop-id',
      p_from_date: '2026-10-01',
      p_to_date_exclusive: '2026-11-01',
      p_category: 'supplies',
      p_payment_source: 'till_cash',
      p_limit: 50,
      p_cursor: {
        recordedAt: '2026-10-30T12:00:00Z',
        expenseId: '00000000-0000-4000-8000-000000000001',
      },
    });
  });

  it('rejects unexpected SQL response fields before UI use', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        contractVersion: 1,
        asOf: '2026-11-01T10:00:00Z',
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
        rawActorId: 'should-not-be-present',
      },
      error: null,
    });
    await expect(
      ownerDashboardReads.lastVerifiedCashV1({ rpc } as never, 'shop-id'),
    ).rejects.toThrow();
  });

  it('uses the additive cash report v2 RPC while retaining R2 validation', async () => {
    const response = {
      definitionVersion: 2,
      report: 'cash',
      period: {
        kind: 'DAY',
        from: '2026-11-01',
        toExclusive: '2026-11-02',
        status: 'NO_SESSIONS_IN_PERIOD',
        sessionCount: 0,
        sessions: [],
      },
      asOf: '2026-11-01T10:00:00Z',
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
    };
    const rpc = vi.fn().mockResolvedValue({ data: response, error: null });
    const result = await ownerDashboardReads.cashReportV2(
      { rpc } as never,
      'shop-id',
      'DAY',
      '2026-11-01',
    );
    expect(result.definitionVersion).toBe(2);
    expect(result.reconciliation).toBeNull();
    expect(rpc).toHaveBeenCalledWith('owner_report_cash_v2', {
      p_shop_id: 'shop-id',
      p_period: 'DAY',
      p_anchor_date: '2026-11-01',
    });
  });

  it('accepts an off-session expense row with a null session and explicit provenance', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        contractVersion: 2,
        asOf: '2026-11-01T10:00:00Z',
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
            recordedAt: '2026-11-01T10:00:00Z',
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
      },
      error: null,
    });
    const result = await ownerDashboardReads.expenseRegisterV2({ rpc } as never, 'shop-id', {
      fromDate: '2026-11-01',
      toDateExclusive: '2026-11-02',
      category: null,
      paymentSource: 'non_till',
      limit: 50,
      cursor: null,
    });
    expect(result.items[0]).toMatchObject({
      sessionId: null,
      provenance: 'OFF_SESSION_OWNER',
      amountCents: '1250',
    });
    expect(rpc).toHaveBeenCalledWith('owner_expense_register_v2', expect.any(Object));
  });

  it('uses the version 3 cash report and distinguishes no activity from no sessions', async () => {
    const response = {
      definitionVersion: 2,
      report: 'cash',
      period: {
        kind: 'DAY',
        from: '2026-11-01',
        toExclusive: '2026-11-02',
        status: 'NO_SESSIONS_IN_PERIOD',
        sessionCount: 0,
        sessions: [],
      },
      asOf: '2026-11-01T10:00:00Z',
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
        status: 'NO_FINANCIAL_ACTIVITY',
        offSessionOperatingExpenseCents: '0',
        offSessionExpenseCount: 0,
        totalOperatingExpenseCents: '0',
      },
    };
    const rpc = vi.fn().mockResolvedValue({ data: response, error: null });
    const result = await ownerDashboardReads.cashReportV3(
      { rpc } as never,
      'shop-id',
      'DAY',
      '2026-11-01',
    );
    expect(result.financialActivity.status).toBe('NO_FINANCIAL_ACTIVITY');
    expect(rpc).toHaveBeenCalledWith('owner_report_cash_v3', {
      p_shop_id: 'shop-id',
      p_period: 'DAY',
      p_anchor_date: '2026-11-01',
    });
  });
});
