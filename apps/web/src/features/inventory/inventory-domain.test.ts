import { describe, expect, it } from 'vitest';
import {
  formatThousandths,
  parseQuantityThousandths,
  parseCentsText,
  planReceiveLine,
  reviewEmergency,
  reviewReceive,
  tillCashStatement,
  type EmergencyDraft,
  type ReceivableLine,
} from './inventory-domain';

const line: ReceivableLine = {
  purchaseLineId: 'l1',
  productName: 'Paraffin',
  unitMaxDecimals: 3,
  remainingThousandths: '4000',
};

describe('exact quantities and display', () => {
  it('formats thousandths exactly for the unit precision', () => {
    expect(formatThousandths('2500', 3)).toBe('2.500');
    expect(formatThousandths('50', 3)).toBe('0.050');
    expect(formatThousandths('-2000', 3)).toBe('−2.000');
    expect(formatThousandths('7000', 0)).toBe('7');
  });

  it('parses only exact quantities within the unit decimals', () => {
    expect(parseQuantityThousandths('2.5', 3)).toBe('2500');
    expect(parseQuantityThousandths('2.5', 0)).toBeNull();
    expect(parseQuantityThousandths('-1', 3)).toBeNull();
    expect(parseQuantityThousandths('1e3', 3)).toBeNull();
    expect(parseQuantityThousandths('2.1234', 3)).toBeNull();
  });
});

describe('receiving: explicit Received or Short per line', () => {
  it('requires a confirmation on every line', () => {
    expect(planReceiveLine(line, undefined).kind).toBe('problem');
  });

  it('Received records exactly the remaining quantity', () => {
    expect(planReceiveLine(line, { kind: 'received' })).toEqual({
      kind: 'include',
      purchaseLineId: 'l1',
      thousandths: '4000',
    });
  });

  it('Short takes an exact typed quantity and refuses more than remains', () => {
    expect(planReceiveLine(line, { kind: 'short', text: '1.5' })).toMatchObject({
      kind: 'include',
      thousandths: '1500',
    });
    expect(planReceiveLine(line, { kind: 'short', text: '0' })).toMatchObject({ kind: 'omit' });
    expect(planReceiveLine(line, { kind: 'short', text: '5' }).kind).toBe('problem');
  });

  it('a review with no included quantity is refused', () => {
    expect(reviewReceive([line], { l1: { kind: 'short', text: '0' } })).toMatchObject({
      ok: false,
    });
  });
});

describe('emergency purchase review', () => {
  const base: EmergencyDraft = {
    supplierName: '  Corner   Supply ',
    reason: 'urgent_restock',
    paymentSource: 'till_cash',
    paymentText: '3000',
    lines: [
      {
        productId: 'p1',
        productName: 'Paraffin',
        unitMaxDecimals: 3,
        quantityText: '2',
        costText: '1800',
      },
      { productId: 'p2', productName: 'Wick', unitMaxDecimals: 0, quantityText: '1', costText: '' },
    ],
  };

  it('normalizes the supplier name and keeps unknown cost as null, never zero', () => {
    const review = reviewEmergency(base);
    expect(review).toMatchObject({
      ok: true,
      supplierName: 'Corner Supply',
      costsKnown: false,
      tillDecreaseCents: '3000',
    });
    if (review.ok) expect(review.lines[1]!.lineCostCents).toBeNull();
  });

  it.each([
    ['a contiguous 13-digit run', 'Supplier 8001015009087'],
    ['a separator-joined 13-digit run', 'Supplier 800101 5009 087'],
    ['digits split across words that total 13', 'A 1234567 B 123456'],
    ['a control character', 'Corner\u0007Supply'],
    ['a zero-width format character', 'Corner\u200bSupply'],
  ])(
    'rejects a supplier name with %s before any attempt can be prepared',
    (_label, supplierName) => {
      const review = reviewEmergency({ ...base, supplierName });
      expect(review.ok).toBe(false);
      if (!review.ok) expect(review.problems.join(' ')).toMatch(/supplier name/u);
    },
  );

  it('accepts ordinary supplier names that contain a few digits', () => {
    expect(reviewEmergency({ ...base, supplierName: 'Shop 12 Unit 345 (Pty) Ltd' }).ok).toBe(true);
  });

  it('rejects known costs that do not reconcile with the paid amount', () => {
    const review = reviewEmergency({
      ...base,
      lines: [
        {
          productId: 'p1',
          productName: 'Paraffin',
          unitMaxDecimals: 3,
          quantityText: '2',
          costText: '1000',
        },
        {
          productId: 'p2',
          productName: 'Wick',
          unitMaxDecimals: 0,
          quantityText: '1',
          costText: '1500',
        },
      ],
    });
    expect(review.ok).toBe(false);
  });

  it('requires an exact positive paid amount and no zero cost', () => {
    expect(reviewEmergency({ ...base, paymentText: '0' }).ok).toBe(false);
    expect(reviewEmergency({ ...base, paymentText: '12.50' }).ok).toBe(false);
    expect(reviewEmergency({ ...base, lines: [{ ...base.lines[0]!, costText: '0' }] }).ok).toBe(
      false,
    );
    expect(parseCentsText('1200')).toBe('1200');
  });

  it('states the exact till decrease before confirmation, and nothing for non-till', () => {
    const review = reviewEmergency(base);
    if (!review.ok) throw new Error('review should be ok');
    const format = (cents: string) => `R${(Number(cents) / 100).toFixed(2)}`;
    expect(tillCashStatement(review, format)).toBe('Till cash will decrease by R30.00.');
    const nonTill = reviewEmergency({ ...base, paymentSource: 'non_till' });
    if (!nonTill.ok) throw new Error('review should be ok');
    expect(tillCashStatement(nonTill, format)).toBe('No till cash will change.');
  });
});

import { refusalCopy, stockStateFor } from './inventory-domain';

describe('stock state terminology', () => {
  it('follows the frozen priority order and never clamps negative expected stock', () => {
    expect(
      stockStateFor({
        isInitialized: false,
        expectedQuantityThousandths: '0',
        lowStockThresholdThousandths: null,
      }),
    ).toBe('not_initialized');
    expect(
      stockStateFor({
        isInitialized: true,
        expectedQuantityThousandths: '-2000',
        lowStockThresholdThousandths: '5000',
      }),
    ).toBe('negative_expected');
    expect(
      stockStateFor({
        isInitialized: true,
        expectedQuantityThousandths: '0',
        lowStockThresholdThousandths: '5000',
      }),
    ).toBe('out_of_stock');
    expect(
      stockStateFor({
        isInitialized: true,
        expectedQuantityThousandths: '3000',
        lowStockThresholdThousandths: '3000',
      }),
    ).toBe('low_stock');
    expect(
      stockStateFor({
        isInitialized: true,
        expectedQuantityThousandths: '3000',
        lowStockThresholdThousandths: null,
      }),
    ).toBe('in_stock');
  });

  it('shows plain-language refusal copy, never a raw code', () => {
    expect(refusalCopy('quantity_exceeds_remaining')).toContain('Nothing was added to stock');
    expect(refusalCopy('some_unknown_code')).not.toContain('some_unknown_code');
  });
});
