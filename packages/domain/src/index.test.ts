import { describe, expect, it } from 'vitest';
import { isNonEmptyText, resolveAccess, type MembershipRecord } from './index';
import roundingVectors from '../../../tests/fixtures/sale-rounding-vectors.json';

describe('domain package boundary', () => {
  it('provides a deterministic pure primitive', () => {
    expect(isNonEmptyText(' shop ')).toBe(true);
    expect(isNonEmptyText('  ')).toBe(false);
  });

  it('runs without browser globals', () => {
    for (const globalName of ['window', 'document', 'localStorage']) {
      expect(globalName in globalThis).toBe(false);
    }
  });
});

describe('membership access resolution', () => {
  const owner: MembershipRecord = {
    id: 'm1',
    shopId: 's1',
    shopName: 'Example Shop',
    role: 'owner',
    revokedAt: null,
  };

  it('resolves owner, worker, no membership and revoked history', () => {
    expect(resolveAccess([owner]).kind).toBe('owner_ready');
    expect(resolveAccess([{ ...owner, role: 'worker' }]).kind).toBe('worker_ready');
    expect(resolveAccess([]).kind).toBe('no_membership');
    expect(resolveAccess([{ ...owner, revokedAt: '2026-01-01T00:00:00Z' }]).kind).toBe('revoked');
  });

  it('fails closed for multiple active memberships', () => {
    expect(resolveAccess([owner, { ...owner, id: 'm2' }]).kind).toBe('ambiguous');
    expect(
      resolveAccess([
        { ...owner, revokedAt: '2026-01-01T00:00:00Z' },
        { ...owner, id: 'm2', revokedAt: '2026-01-02T00:00:00Z' },
      ]).kind,
    ).toBe('revoked');
  });
});

describe('shop session domain', () => {
  it('allows only the approved lifecycle edges', async () => {
    const { canTransition, nextStates } = await import('./index');
    expect(nextStates('open')).toEqual(['active']);
    expect(nextStates('active')).toEqual(['closing']);
    expect(nextStates('closing')).toEqual(['active', 'closed']);
    expect(nextStates('closed')).toEqual([]);
    expect(canTransition('open', 'active')).toBe(true);
    expect(canTransition('closing', 'active')).toBe(true);
    expect(canTransition('open', 'closed')).toBe(false);
    expect(canTransition('active', 'closed')).toBe(false);
    expect(canTransition('closed', 'open')).toBe(false);
  });

  it('derives the Johannesburg date across the UTC boundary', async () => {
    const { businessDateOf } = await import('./index');
    expect(businessDateOf('2026-10-05T21:59:59Z')).toBe('2026-10-05');
    expect(businessDateOf('2026-10-05T22:00:00Z')).toBe('2026-10-06');
    expect(businessDateOf('2026-10-05T16:00:00Z')).toBe('2026-10-05');
  });
});

describe('exact catalogue money and quantity primitives', () => {
  it('parses and formats money using integer cents', async () => {
    const { formatCents, parseRandsToCents } = await import('./index');
    expect(parseRandsToCents('R14.50')).toBe(1450n);
    expect(parseRandsToCents('1.00')).toBe(100n);
    expect(formatCents(parseRandsToCents('0.05'))).toBe('R0.05');
    expect(parseRandsToCents('90071992547409.99')).toBe(9007199254740999n);
    expect(formatCents(9007199254740999n)).toBe('R90071992547409.99');
    for (const malformed of ['1.001', '1,20', '-1.00', '0', '1.'])
      expect(() => parseRandsToCents(malformed)).toThrow();
  });

  it('enforces unit precision with integer thousandths', async () => {
    const { formatQuantity, parseQuantity, quantityFitsUnit } = await import('./index');
    expect(parseQuantity('1.25', 'litre')).toBe(1250n);
    expect(formatQuantity(parseQuantity('1.250', 'litre'), 'litre')).toBe('1.25');
    expect(parseQuantity('35', 'each')).toBe(35000n);
    expect(parseQuantity('99999999999.999', 'litre')).toBe(99999999999999n);
    expect(quantityFitsUnit(500n, 'litre')).toBe(true);
    expect(quantityFitsUnit(500n, 'each')).toBe(false);
    expect(quantityFitsUnit(1500n, 'each')).toBe(false);
    expect(quantityFitsUnit(1500n, 'litre')).toBe(true);
    expect(quantityFitsUnit(1234n, 'litre')).toBe(true);
    expect(quantityFitsUnit(2000n, 'each')).toBe(true);
    expect(() => parseQuantity('0.5', 'each')).toThrow();
    expect(() => parseQuantity('1.0005', 'litre')).toThrow();
  });

  it('normalizes product labels and applies kind, unit and mode rules', async () => {
    const { productInvariant, validateProductName } = await import('./index');
    expect(validateProductName(' Paraffin   ')).toBe('Paraffin');
    expect(productInvariant('physical', 'litre', 'fixed')).toBe(true);
    expect(productInvariant('physical', 'each', 'entered_at_sale')).toBe(false);
    expect(productInvariant('digital_service', 'each', 'entered_at_sale')).toBe(true);
    expect(productInvariant('digital_service', 'litre', 'fixed')).toBe(false);
  });
});

describe('exact sale calculations', () => {
  it('matches half-up golden vectors and rejects zero-rounded or overflowing amounts', async () => {
    const { calculateLineTotalCents, MAX_SALE_AMOUNT_CENTS, sumLineTotals } =
      await import('./index');
    for (const vector of roundingVectors) {
      if ('resultCents' in vector) {
        expect(
          calculateLineTotalCents({
            quantityThousandths: BigInt(vector.quantityThousandths),
            unitPriceCents: BigInt(vector.unitPriceCents),
          }),
        ).toBe(BigInt(vector.resultCents));
      } else {
        expect(() =>
          calculateLineTotalCents({
            quantityThousandths: BigInt(vector.quantityThousandths),
            unitPriceCents: BigInt(vector.unitPriceCents),
          }),
        ).toThrow();
      }
    }
    expect(() =>
      calculateLineTotalCents({
        quantityThousandths: 99999999999999n,
        unitPriceCents: MAX_SALE_AMOUNT_CENTS,
      }),
    ).toThrow();
    expect(sumLineTotals([833n, 835n])).toBe(1668n);
    expect(() => sumLineTotals([MAX_SALE_AMOUNT_CENTS, 1n])).toThrow();
  });
});

describe('cash control arithmetic', () => {
  it('derives signed movements, variance, bankable cash and projections exactly', async () => {
    const {
      cashMovementDelta,
      cashVariance,
      depositVariance,
      bankableAmount,
      expectedCash,
      pendingCashDelta,
      localExpectedCash,
    } = await import('./index');
    expect(cashMovementDelta('cash_sale', 2500n)).toBe(2500n);
    expect(cashMovementDelta('cash_expense', 500n)).toBe(-500n);
    expect(cashMovementDelta('bank_deposit', 1000n)).toBe(-1000n);
    expect(cashVariance(85000n, 100000n)).toBe(-15000n);
    expect(depositVariance(85000n, 100000n)).toBe(-15000n);
    expect(bankableAmount(115000n, 15000n)).toBe(100000n);
    expect(bankableAmount(-1000n, 15000n)).toBe(0n);
    expect(expectedCash(100000n, [-5000n, -100000n])).toBe(-5000n);
    const pending = pendingCashDelta([
      { type: 'cash_sale', amountCents: 2000n },
      { type: 'cash_expense', amountCents: 300n },
    ]);
    expect(localExpectedCash(1000n, pending)).toBe(2700n);
    expect(cashVariance(0n, 100n)).toBe(-100n);
    expect(() => cashMovementDelta('cash_expense', 0n)).toThrow();
    expect(() => localExpectedCash(9223372036854775807n, 1n)).toThrow();
  });

  it('keeps bigint boundaries and derived cash exact without number coercion', async () => {
    const {
      MAX_CASH_CENTS,
      cents,
      formatCents,
      cashVariance,
      depositVariance,
      expectedCash,
      localExpectedCash,
    } = await import('./index');
    const aboveSafe = 9007199254740993n;
    expect(cents(aboveSafe)).toBe(aboveSafe);
    expect(formatCents(aboveSafe)).toBe('R90071992547409.93');
    expect(expectedCash(aboveSafe, [aboveSafe, -1234n, -2500n])).toBe(18014398509478252n);
    expect(depositVariance(3000n, 9007199254774759n)).toBe(-9007199254771759n);
    expect(cashVariance(0n, 9007199254786759n)).toBe(-9007199254786759n);
    const nearMax = MAX_CASH_CENTS - 100000n;
    expect(expectedCash(nearMax, [50000n, -25000n, -1000n])).toBe(MAX_CASH_CENTS - 76000n);
    expect(localExpectedCash(-9007199254740993n, -50000n)).toBe(-9007199254790993n);
    expect(cents(-MAX_CASH_CENTS - 1n)).toBe(-9223372036854775808n);
    expect(() => cents(MAX_CASH_CENTS + 1n)).toThrow(RangeError);
    expect(() => cents(-MAX_CASH_CENTS - 2n)).toThrow(RangeError);
    expect(() => expectedCash(MAX_CASH_CENTS, [1n])).toThrow(RangeError);
    expect(() => expectedCash(-MAX_CASH_CENTS - 1n, [-1n])).toThrow(RangeError);
    expect(() => depositVariance(0n, 1n)).toThrow(RangeError);
    expect(cashVariance(0n, 0n)).toBe(0n);
  });
});

describe('inventory domain arithmetic', () => {
  it('parses signed thousandths and sums movement deltas exactly', async () => {
    const { parseSignedQuantityThousandths, sumMovementThousandths, MOVEMENT_SIGN } =
      await import('./index');
    expect(parseSignedQuantityThousandths('-333')).toBe(-333n);
    expect(sumMovementThousandths([1500n, -333n, -167n, 250n])).toBe(1250n);
    expect(MOVEMENT_SIGN.sale).toBe(-1);
    expect(MOVEMENT_SIGN.receipt).toBe(1);
    for (const invalid of ['0', '-0', '1.5', '100000000000000'])
      expect(() => parseSignedQuantityThousandths(invalid)).toThrow();
  });

  it('derives rounded unit cents from a line total and thousandths quantity', async () => {
    const { unitCostFromLine } = await import('./index');
    // Result unit is cents per whole unit, rounded half-up from exact line economics.
    expect(unitCostFromLine(1000n, 3000n)).toBe(333n);
    expect(unitCostFromLine(1001n, 3000n)).toBe(334n);
    expect(() => unitCostFromLine(0n, 1000n)).toThrow();
  });

  it('derives partial, complete and over-received fulfilment without floats', async () => {
    const { receiptFulfilment } = await import('./index');
    expect(receiptFulfilment(100000n, 80000n)).toEqual({
      purchased: 100000n,
      received: 80000n,
      outstanding: 20000n,
      overReceived: 0n,
    });
    expect(receiptFulfilment(100000n, 105000n)).toEqual({
      purchased: 100000n,
      received: 105000n,
      outstanding: 0n,
      overReceived: 5000n,
    });
  });

  it('validates conversion roles, positive quantities and declared loss bounds', async () => {
    const { validateConversionShape } = await import('./index');
    expect(
      validateConversionShape(
        [{ productId: 'a', quantity: 1000n, declaredLoss: 100n }],
        [{ productId: 'b', quantity: 900n }],
      ),
    ).toBe(true);
    expect(
      validateConversionShape(
        [{ productId: 'a', quantity: 1000n, declaredLoss: 1001n }],
        [{ productId: 'b', quantity: 1n }],
      ),
    ).toBe(false);
    expect(
      validateConversionShape(
        [{ productId: 'a', quantity: 1000n, declaredLoss: 0n }],
        [{ productId: 'a', quantity: 1n }],
      ),
    ).toBe(false);
  });
});
