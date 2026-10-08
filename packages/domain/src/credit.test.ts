import { describe, expect, it } from 'vitest';
import {
  canExtendCredit,
  parseCreditObligationPage,
  parseCreditRepaymentDetail,
  parseCreditRepaymentPage,
  parseCustomerCreditPosition,
} from './credit';

const position = {
  ok: true,
  shopId: '00000000-0000-4000-8000-000000000001',
  customerId: '00000000-0000-4000-8000-000000000002',
  policyConfigured: true,
  effectiveLimitCents: '9007199254740993',
  outstandingCents: '9007199254740992',
  availableHeadroomCents: '1',
  overdueOutstandingCents: '0',
  hasUnpaidOverdue: false,
  openObligationCount: 1,
  oldestOpenDueOn: '2026-10-08',
  banActive: false,
  banStartedOn: null,
  banUntilExclusive: null,
  asOfDate: '2026-10-08',
  eligible: true,
  eligibilityReason: 'eligible',
};

describe('credit wire contracts', () => {
  it('parses a valid customer credit position and rejects unknown eligibility reasons', () => {
    expect(parseCustomerCreditPosition(position)).toEqual(position);
    expect(() =>
      parseCustomerCreditPosition({ ...position, eligibilityReason: 'unknown_reason' }),
    ).toThrow();
  });

  it('rejects malformed money strings without numeric coercion', () => {
    expect(() => parseCustomerCreditPosition({ ...position, outstandingCents: '01' })).toThrow();
    expect(() => parseCustomerCreditPosition({ ...position, outstandingCents: '1.25' })).toThrow();
  });

  it('accepts an opening legacy balance without an issue date', () => {
    const parsed = parseCreditObligationPage({
      ok: true,
      asOfDate: '2026-10-08',
      nextCursor: null,
      items: [
        {
          obligationId: '00000000-0000-4000-8000-000000000003',
          customerId: position.customerId,
          kind: 'legacy_opening_balance',
          issuedOn: null,
          dueOn: '2027-01-06',
          originalCents: '9007199254740993',
          allocatedCents: '0',
          remainingCents: '9007199254740993',
          isOverdue: false,
          isFullyPaid: false,
          recordedAt: '2026-10-08T12:00:00Z',
          saleId: null,
        },
      ],
    });
    expect(parsed.items[0]!.issuedOn).toBeNull();
    expect(() =>
      parseCreditObligationPage({
        ...parsed,
        items: [{ ...parsed.items[0], kind: 'sale', issuedOn: null }],
      }),
    ).toThrow();
  });

  it('parses repayment pages and details with exact decimal text', () => {
    const repayment = {
      repaymentId: '00000000-0000-4000-8000-000000000004',
      customerId: position.customerId,
      method: 'cash',
      amountCents: '9007199254740993',
      allocatedCents: '9007199254740993',
      allocationCount: 1,
      recordedAt: '2026-10-08T12:00:00Z',
    } as const;
    expect(
      parseCreditRepaymentPage({ ok: true, items: [repayment], nextCursor: null }).items,
    ).toEqual([repayment]);
    expect(
      parseCreditRepaymentDetail({
        ok: true,
        repaymentId: repayment.repaymentId,
        customerId: repayment.customerId,
        method: repayment.method,
        amountCents: repayment.amountCents,
        recordedAt: repayment.recordedAt,
        allocations: [
          { obligationId: '00000000-0000-4000-8000-000000000003', amountCents: '9007199254740993' },
        ],
      }).allocations[0]!.amountCents,
    ).toBe('9007199254740993');
  });

  it('uses bigint for headroom boundaries above the JavaScript safe integer', () => {
    const parsed = parseCustomerCreditPosition(position);
    expect(canExtendCredit(parsed, 1n)).toBe(true);
    expect(canExtendCredit(parsed, 2n)).toBe(false);
    expect(
      canExtendCredit({ ...parsed, availableHeadroomCents: '9007199254740993' }, 9007199254740993n),
    ).toBe(true);
    expect(
      canExtendCredit({ ...parsed, availableHeadroomCents: '9007199254740993' }, 9007199254740994n),
    ).toBe(false);
  });
});
