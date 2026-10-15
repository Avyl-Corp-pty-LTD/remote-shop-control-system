import { describe, expect, it } from 'vitest';
import { formatCents, parseQuantity } from '@avyl/domain';
import {
  isOfflineEligibleOperation,
  isOfflineEligibleWithProductKinds,
} from '@avyl/sync-contracts';
import type { CatalogueProductProjection } from '../../data/local/database';
import {
  calculateCashChange,
  changeLineByOneUnit,
  createSaleSubmission,
  hasFixedSalePrice,
  isPhysicalCatalogueProduct,
  makeSaleCartLine,
  replaceLineQuantity,
  saleLineTotalCents,
  saleQuantityLabel,
  saleTotalCents,
} from './sale-domain';
import { createCreditSaleSubmission, splitCreditSale } from './credit-domain';

const shopId = '10000000-0000-4000-8000-000000000001';
const productId = '20000000-0000-4000-8000-000000000001';
const priceId = '30000000-0000-4000-8000-000000000001';
function idFactory() {
  let index = 0;
  return () => `40000000-0000-4000-8000-${String(++index).padStart(12, '0')}`;
}

function product(overrides: Partial<CatalogueProductProjection> = {}): CatalogueProductProjection {
  return {
    id: productId,
    shopId,
    name: 'Paraffin',
    kind: 'physical',
    unitCode: 'litre',
    unitMaxDecimals: 3,
    pricingMode: 'fixed',
    isActive: true,
    priceId,
    priceCents: '5840',
    priceEffectiveFrom: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    fetchedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Worker sale product and quantity rules', () => {
  it('only accepts active physical products with canonical fixed pricing and unit precision', () => {
    expect(isPhysicalCatalogueProduct(product())).toBe(true);
    expect(hasFixedSalePrice(product())).toBe(true);
    expect(isPhysicalCatalogueProduct(product({ isActive: false }))).toBe(false);
    expect(isPhysicalCatalogueProduct(product({ kind: 'digital_service' }))).toBe(false);
    expect(isPhysicalCatalogueProduct(product({ pricingMode: 'not_for_sale' }))).toBe(false);
    expect(isPhysicalCatalogueProduct(product({ unitMaxDecimals: 0 }))).toBe(false);
    expect(hasFixedSalePrice(product({ priceId: null, priceCents: null }))).toBe(false);
  });

  it('uses exact fractional quantities and canonical sale rounding', () => {
    const line = replaceLineQuantity(makeSaleCartLine(product()), '1.25');
    expect(BigInt(line.quantityThousandths)).toBe(parseQuantity('1.25', 'litre'));
    expect(saleQuantityLabel(line)).toBe('1.25');
    expect(saleLineTotalCents(line)).toBe(7300n);
    expect(formatCents(saleTotalCents([line]))).toBe('R73.00');
  });

  it('rejects zero, negative, scientific notation and unsupported fractional precision', () => {
    const litreLine = makeSaleCartLine(product());
    for (const invalid of ['0', '-1', '1e2', '1.0005', ''])
      expect(() => replaceLineQuantity(litreLine, invalid)).toThrow();
    const eachLine = makeSaleCartLine(product({ unitCode: 'each', unitMaxDecimals: 0 }));
    expect(() => replaceLineQuantity(eachLine, '0.5')).toThrow();
  });

  it('increments by whole canonical units and removes instead of creating zero quantity', () => {
    const line = makeSaleCartLine(product({ unitCode: 'each', unitMaxDecimals: 0 }));
    expect(changeLineByOneUnit(line, 1)?.quantityThousandths).toBe('2000');
    expect(changeLineByOneUnit(line, -1)).toBeNull();
    expect(
      changeLineByOneUnit(replaceLineQuantity(makeSaleCartLine(product()), '0.25'), -1),
    ).toBeNull();
  });
});

describe('Worker cash and card sale payloads', () => {
  it('calculates cash change in integer cents and rejects insufficient tender', () => {
    expect(calculateCashChange(7300n, 10000n)).toBe(2700n);
    expect(calculateCashChange(7300n, 7299n)).toBeNull();
  });

  it('builds the fixed-price cash payload without persisting customer tender', () => {
    const line = replaceLineQuantity(makeSaleCartLine(product()), '1.25');
    const submission = createSaleSubmission([line], 'cash', { createId: idFactory() });
    expect(submission.totalCents).toBe('7300');
    expect(submission.payload.payments).toEqual([
      expect.objectContaining({ method: 'cash', amountCents: '7300' }),
    ]);
    expect(submission.payload.lines).toEqual([
      expect.objectContaining({
        productId,
        pricingMode: 'fixed',
        quantityThousandths: '1250',
        priceId,
        expectedLineTotalCents: '7300',
      }),
    ]);
    expect(JSON.stringify(submission.payload)).not.toContain('tender');
    expect(JSON.stringify(submission.payload)).not.toContain('customerId');
    expect(
      isOfflineEligibleOperation({
        operationType: 'sale.create',
        payloadVersion: 2,
        payload: submission.payload,
      }),
    ).toBe(true);
    expect(
      isOfflineEligibleWithProductKinds(
        { operationType: 'sale.create', payloadVersion: 2, payload: submission.payload },
        new Map([[productId, 'physical']]),
      ),
    ).toBe(true);
  });

  it('builds card tender only after approval and keeps the offline physical policy', () => {
    const submission = createSaleSubmission([makeSaleCartLine(product())], 'card', {
      createId: idFactory(),
      cardTerminalApproved: true,
    });
    expect(submission.payload.payments).toEqual([
      expect.objectContaining({ method: 'card', amountCents: '5840', terminalApproved: true }),
    ]);
    expect(
      isOfflineEligibleOperation({
        operationType: 'sale.create',
        payloadVersion: 2,
        payload: submission.payload,
      }),
    ).toBe(true);
    expect(
      isOfflineEligibleWithProductKinds(
        { operationType: 'sale.create', payloadVersion: 2, payload: submission.payload },
        new Map([[productId, 'physical']]),
      ),
    ).toBe(true);
    expect(
      isOfflineEligibleWithProductKinds(
        { operationType: 'sale.create', payloadVersion: 2, payload: submission.payload },
        new Map([[productId, 'digital_service']]),
      ),
    ).toBe(false);
  });

  it('refuses to construct a card sale without explicit terminal approval', () => {
    expect(() => createSaleSubmission([makeSaleCartLine(product())], 'card')).toThrow(
      'Card sales require confirmed terminal approval.',
    );
  });
});

describe('Worker credit sale amounts', () => {
  it('builds exact full and mixed cash-plus-credit v3 payloads without entering the offline contract', () => {
    const line = replaceLineQuantity(makeSaleCartLine(product()), '1.25');
    const customerId = '45000000-0000-4000-8000-000000000001';
    const full = createCreditSaleSubmission([line], customerId, 7300n, {
      createId: idFactory(),
      createdAt: () => '2026-10-11T08:00:00.000Z',
    });
    expect(full.totalCents).toBe('7300');
    expect(full.payload.customerId).toBe(customerId);
    expect(full.payload.payments).toEqual([
      expect.objectContaining({ method: 'credit', amountCents: '7300' }),
    ]);

    const mixed = createCreditSaleSubmission([line], customerId, 5000n, {
      createId: idFactory(),
    });
    expect(mixed.payload.payments.map((payment) => [payment.method, payment.amountCents])).toEqual([
      ['cash', '2300'],
      ['credit', '5000'],
    ]);
    expect(
      mixed.payload.payments.reduce((sum, payment) => sum + BigInt(payment.amountCents), 0n),
    ).toBe(7300n);
    expect(splitCreditSale(7300n, 5000n)).toEqual({ creditCents: 5000n, cashCents: 2300n });
    expect(
      isOfflineEligibleOperation({
        operationType: 'sale.create',
        payloadVersion: 3,
        payload: mixed.payload,
      }),
    ).toBe(false);
    expect(() => splitCreditSale(7300n, 0n)).toThrow();
    expect(() => splitCreditSale(7300n, 7301n)).toThrow();
  });
});
