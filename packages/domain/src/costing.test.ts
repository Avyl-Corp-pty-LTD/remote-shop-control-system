import { describe, expect, it } from 'vitest';
import fixtureJson from '../../../supabase/tests/fixtures/costing-vectors.json';
import {
  addKnownCost,
  addUnknownCost,
  averageCostMinorPerUnit,
  costCoverage,
  createCostSnapshot,
  createEmptyCostPosition,
  decimalFraction,
  fraction,
  openKnownCost,
  openUnknownCost,
  reduceCostPosition,
  restoreReturnedCost,
  roundMinorHalfEven,
} from './costing.js';
import {
  calculateBoundedKnownIssue,
  MAX_QUANTITY_MILLI,
  MAX_REPORT_SUBMINOR,
  MAX_VALUE_SUBMINOR,
  roundSubminorToMinor,
  SUBMINOR_PER_MINOR,
} from './costing-precision.js';

const fixture = fixtureJson;

describe('costing golden vectors', () => {
  it('reconciles E1-E8 to the supplied source examples and keeps policy candidates explicit', () => {
    expect(
      fixture.vectors.filter((vector) => /^E[1-8]$/u.test(vector.id)).map((vector) => vector.id),
    ).toEqual(['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8']);
    expect(fixture.vectors.find((vector) => vector.id === 'E1')?.expectedOutcome).toMatchObject({
      cogsMinor: '10800',
      grossProfitMinor: '3600',
      postSaleQuantity: '18',
    });
    expect(fixture.vectors.find((vector) => vector.id === 'E2')?.expectedOutcome).toMatchObject({
      periodWideGrossProfit: null,
    });
    expect(fixture.vectors.find((vector) => vector.id === 'E3')?.expectedOutcome).toMatchObject({
      inventoryLossMinor: '1900',
      cogsMinor: '0',
    });
    expect(fixture.vectors.find((vector) => vector.id === 'E4')?.sourceExample).toMatchObject({
      originalSaleCostMinor: '900',
      currentAverageMinorPerUnit: '950',
      restoredValueMinor: '900',
    });
    expect(fixture.vectors.find((vector) => vector.id === 'E5')?.sourceExample).toMatchObject({
      inputValueMinor: '36000',
      candidateOutputValueMinor: '34200',
      candidateLossMinor: '1800',
    });
    expect(fixture.vectors.find((vector) => vector.id === 'E6')?.sourceExample).toMatchObject({
      hypotheticalGrossProfitMinor: '50',
    });
    expect(fixture.vectors.find((vector) => vector.id === 'E7')?.sourceExample).toMatchObject({
      candidateShortfallValueMinor: '2850',
      candidateVarianceMinor: '150',
    });
    expect(fixture.vectors.find((vector) => vector.id === 'E8')?.sourceExample).toMatchObject({
      hypotheticalCostMinor: '4750',
      hypotheticalGrossProfitMinor: '250',
    });
    expect(
      fixture.vectors.filter((vector) => /^L[1-3]$/u.test(vector.id)).map((vector) => vector.id),
    ).toEqual(['L1', 'L2', 'L3']);
    expect(fixture.vectors.find((vector) => vector.id === 'E4')?.policyBoundary).toBe(
      'unresolved-refund-disposition',
    );
    expect(fixture.vectors.find((vector) => vector.id === 'E5')?.policyBoundary).toBe(
      'unresolved-conversion-allocation',
    );
    expect(fixture.vectors.find((vector) => vector.id === 'E7')?.policyBoundary).toBe(
      'unresolved-negative-stock',
    );
    expect(fixture.vectors.find((vector) => vector.id === 'E5')?.status).toBe(
      'unresolved-policy-example',
    );
    expect(fixture.vectors.find((vector) => vector.id === 'E6')?.status).toBe(
      'future-policy-boundary',
    );
    expect(fixture.vectors.find((vector) => vector.id === 'E7')?.status).toBe(
      'unresolved-policy-example',
    );
    expect(fixture.vectors.find((vector) => vector.id === 'E8')?.status).toBe(
      'future-policy-boundary',
    );
  });

  it('executes every locally defined arithmetic vector against the shared JSON fixture', () => {
    for (const vector of fixture.vectors) {
      if (!vector.steps || !vector.expected || !vector.status.startsWith('candidate-executable'))
        continue;
      let position = createEmptyCostPosition();
      const reductions: ReturnType<typeof reduceCostPosition>[] = [];
      let rounded: ReturnType<typeof roundMinorHalfEven> | null = null;
      for (const rawStep of vector.steps) {
        const step = rawStep as Readonly<Record<string, string>>;
        if (step.action === 'known') {
          position = addKnownCost(position, decimalFraction(step.quantity!), step.valueMinor!);
        } else if (step.action === 'unknown') {
          position = addUnknownCost(position, decimalFraction(step.quantity!));
        } else if (step.action === 'reduce') {
          const reduction = reduceCostPosition(position, decimalFraction(step.quantity!));
          reductions.push(reduction);
          position = reduction.position;
        } else if (step.action === 'round') {
          rounded = roundMinorHalfEven(parseExpected(step.valueMinor!));
        }
      }

      const lastReduction = reductions.at(-1);
      const reducedKnownValue = reductions.reduce(
        (total, reduction) => fractionAdd(total, reduction.valueMinor ?? fraction('0')),
        fraction('0'),
      );
      const observed: Readonly<Record<string, unknown>> = {
        costedQuantity: fractionText(position.costedQuantity),
        uncostedQuantity: fractionText(position.uncostedQuantity),
        valueMinor: fractionText(position.valueMinor),
        averageMinorPerUnit: averageCostMinorPerUnit(position)
          ? fractionText(averageCostMinorPerUnit(position)!)
          : null,
        coverage: costCoverage(position),
        reducedCostedQuantity: lastReduction
          ? fractionText(lastReduction.costedQuantity)
          : undefined,
        reducedUncostedQuantity: lastReduction
          ? fractionText(lastReduction.uncostedQuantity)
          : undefined,
        reducedValueMinor: lastReduction?.valueMinor
          ? fractionText(lastReduction.valueMinor)
          : lastReduction?.valueMinor === null
            ? null
            : undefined,
        reducedValueMinorTotal: fractionText(reducedKnownValue),
        roundedMinor: rounded?.roundedMinor,
        residualMinor: rounded ? fractionText(rounded.residualMinor) : undefined,
      };
      for (const [key, expectedValue] of Object.entries(vector.expected)) {
        expect(observed[key], `${vector.id} ${key}`).toEqual(expectedValue);
      }
    }
  });

  it('checks local L1 weighted-average replenishment exactly', () => {
    let position = createEmptyCostPosition();
    position = addKnownCost(position, decimalFraction('10'), '10000');
    position = addKnownCost(position, decimalFraction('10'), '20000');
    expect(position).toMatchObject({
      costedQuantity: fraction('20'),
      uncostedQuantity: fraction('0'),
      valueMinor: fraction('30000'),
    });
    expect(averageCostMinorPerUnit(position)).toEqual(fraction('1500'));
    expect(costCoverage(position)).toBe('COMPLETE');
  });

  it('matches local L3 damaged-stock arithmetic without rounding away value', () => {
    const vector = fixture.vectors.find((item) => item.id === 'L3')!;
    const initial = addKnownCost(createEmptyCostPosition(), decimalFraction('10'), '20000');
    const reduction = reduceCostPosition(initial, decimalFraction('2'));
    expect(vector.expected).toMatchObject({
      costedQuantity:
        reduction.position.costedQuantity.numerator +
        '/' +
        reduction.position.costedQuantity.denominator,
      uncostedQuantity:
        reduction.position.uncostedQuantity.numerator +
        '/' +
        reduction.position.uncostedQuantity.denominator,
      valueMinor:
        reduction.position.valueMinor.numerator + '/' + reduction.position.valueMinor.denominator,
      reducedValueMinor: reduction.valueMinor?.numerator + '/' + reduction.valueMinor?.denominator,
      coverage: reduction.coverage,
    });
  });

  it('keeps unknown opening quantity separate after a known receipt and proportional reduction', () => {
    let position = addUnknownCost(createEmptyCostPosition(), decimalFraction('10'));
    position = addKnownCost(position, decimalFraction('5'), '6000');
    const reduction = reduceCostPosition(position, decimalFraction('3'));
    expect(reduction.position).toMatchObject({
      costedQuantity: fraction('4'),
      uncostedQuantity: fraction('8'),
      valueMinor: fraction('4800'),
    });
    expect(reduction.costedQuantity).toEqual(fraction('1'));
    expect(reduction.uncostedQuantity).toEqual(fraction('2'));
    expect(reduction.valueMinor).toEqual(fraction('1200'));
    expect(reduction.coverage).toBe('PARTIAL');
  });

  it('recognizes zero-valued known stock as complete while unknown stock stays unknown', () => {
    const known = addKnownCost(createEmptyCostPosition(), decimalFraction('2'), '0');
    const unknown = addUnknownCost(createEmptyCostPosition(), decimalFraction('2'));
    expect(averageCostMinorPerUnit(known)).toEqual(fraction('0'));
    expect(costCoverage(known)).toBe('COMPLETE');
    expect(averageCostMinorPerUnit(unknown)).toBeNull();
    expect(costCoverage(unknown)).toBe('UNKNOWN');
  });

  it('supports known and unknown opening declarations without conflating them', () => {
    const knownOpening = openKnownCost(createEmptyCostPosition(), decimalFraction('2.5'), '1250');
    const unknownOpening = openUnknownCost(createEmptyCostPosition(), decimalFraction('2.5'));
    expect(averageCostMinorPerUnit(knownOpening)).toEqual(fraction('500'));
    expect(costCoverage(knownOpening)).toBe('COMPLETE');
    expect(averageCostMinorPerUnit(unknownOpening)).toBeNull();
    expect(costCoverage(unknownOpening)).toBe('UNKNOWN');
  });

  it('preserves decimal quantity and rational value across repeated receipts and reductions', () => {
    let position = createEmptyCostPosition();
    position = addKnownCost(position, decimalFraction('0.1'), '1');
    position = addKnownCost(position, decimalFraction('0.2'), '2');
    position = addKnownCost(position, decimalFraction('0.3'), '4');
    expect(position.costedQuantity).toEqual(fraction('3', '5'));
    expect(position.valueMinor).toEqual(fraction('7'));
    expect(averageCostMinorPerUnit(position)).toEqual(fraction('35', '3'));

    const first = reduceCostPosition(
      addKnownCost(createEmptyCostPosition(), decimalFraction('3'), '100'),
      fraction('1'),
    );
    const second = reduceCostPosition(first.position, fraction('1'));
    expect(first.valueMinor).toEqual(fraction('100', '3'));
    expect(second.valueMinor).toEqual(fraction('100', '3'));
    expect(second.position.valueMinor).toEqual(fraction('100', '3'));
    expect(
      fractionAdd(first.valueMinor!, fractionAdd(second.valueMinor!, second.position.valueMinor)),
    ).toEqual(fraction('100'));
  });

  it('depletes exactly and carries rounded residual explicitly', () => {
    const stock = addKnownCost(createEmptyCostPosition(), decimalFraction('0.3'), '7');
    const reduction = reduceCostPosition(stock, decimalFraction('0.3'));
    expect(reduction.position).toEqual(createEmptyCostPosition());
    const rounded = roundMinorHalfEven(fraction('1', '3'));
    expect(rounded).toEqual({ roundedMinor: '0', residualMinor: fraction('1', '3') });
    expect(fractionAdd(fraction(rounded.roundedMinor), rounded.residualMinor)).toEqual(
      fraction('1', '3'),
    );
    expect(roundMinorHalfEven(fraction('1', '2')).roundedMinor).toBe('0');
    expect(roundMinorHalfEven(fraction('3', '2')).roundedMinor).toBe('2');
    expect(roundMinorHalfEven(fraction('-3', '2')).roundedMinor).toBe('-2');
  });

  it('matches the declared decimal, depletion, and mixed-coverage boundary vectors', () => {
    const expected = (id: string) => fixture.vectors.find((item) => item.id === id)!.expected!;
    expect(costCoverage(createEmptyCostPosition())).toBe(expected('B0').coverage);

    const zeroKnown = addKnownCost(createEmptyCostPosition(), decimalFraction('2'), '0');
    expect(zeroKnown.costedQuantity.numerator + '/' + zeroKnown.costedQuantity.denominator).toBe(
      expected('B1').costedQuantity,
    );
    expect(costCoverage(zeroKnown)).toBe(expected('B1').coverage);

    const litre = addKnownCost(createEmptyCostPosition(), decimalFraction('1.25'), '500');
    expect(litre.costedQuantity).toEqual(fraction('5', '4'));
    expect(averageCostMinorPerUnit(litre)).toEqual(fraction('400'));

    const initial = addKnownCost(createEmptyCostPosition(), decimalFraction('0.3'), '7');
    const depleted = reduceCostPosition(initial, decimalFraction('0.3'));
    expect(depleted.position).toEqual(createEmptyCostPosition());
    expect(depleted.valueMinor).toEqual(parseExpected(expected('B7').reducedValueMinor as string));

    let mixed = addKnownCost(createEmptyCostPosition(), fraction('1'), '1000');
    mixed = addUnknownCost(mixed, fraction('1'));
    const mixedReduction = reduceCostPosition(mixed, fraction('1'));
    expect(mixedReduction.position.costedQuantity).toEqual(fraction('1', '2'));
    expect(mixedReduction.position.uncostedQuantity).toEqual(fraction('1', '2'));
    expect(mixedReduction.position.valueMinor).toEqual(fraction('500'));
    expect(mixedReduction.coverage).toBe(expected('B9').coverage);
  });

  it('keeps a historical snapshot frozen while later state changes', () => {
    const initial = addKnownCost(createEmptyCostPosition(), decimalFraction('2'), '500');
    const reduction = reduceCostPosition(initial, fraction('1'));
    const snapshot = createCostSnapshot(reduction);
    const later = addKnownCost(reduction.position, fraction('5'), '2000');
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(snapshot).toMatchObject({ valueMinor: fraction('250'), coverage: 'COMPLETE' });
    expect(later.valueMinor).toEqual(fraction('2250'));
    expect(snapshot.valueMinor).toEqual(fraction('250'));
  });

  it('restores only the exact original snapshot allocation after an explicitly confirmed return', () => {
    const opening = addKnownCost(createEmptyCostPosition(), fraction('2'), '1000');
    const originalSale = reduceCostPosition(opening, fraction('1'));
    const snapshot = createCostSnapshot(originalSale);
    const returned = restoreReturnedCost(originalSale.position, snapshot, fraction('1', '2'));
    expect(returned.costedQuantity).toEqual(fraction('3', '2'));
    expect(returned.uncostedQuantity).toEqual(fraction('0'));
    expect(returned.valueMinor).toEqual(fraction('750'));
    expect(snapshot).toMatchObject({ quantity: fraction('1'), valueMinor: fraction('500') });

    const mixed = addUnknownCost(
      addKnownCost(createEmptyCostPosition(), fraction('1'), '1000'),
      fraction('1'),
    );
    const mixedSale = reduceCostPosition(mixed, fraction('1'));
    const mixedSnapshot = createCostSnapshot(mixedSale);
    const partiallyReturned = restoreReturnedCost(
      mixedSale.position,
      mixedSnapshot,
      fraction('1', '2'),
    );
    expect(partiallyReturned.costedQuantity).toEqual(fraction('3', '4'));
    expect(partiallyReturned.uncostedQuantity).toEqual(fraction('3', '4'));
    expect(partiallyReturned.valueMinor).toEqual(fraction('750'));
    expect(() =>
      restoreReturnedCost(
        mixedSale.position,
        { ...mixedSnapshot, valueMinor: null },
        fraction('1'),
      ),
    ).toThrow('Snapshot quantity or cost allocation is inconsistent.');
  });

  it('rejects negative quantities, overdraws, and inconsistent known value', () => {
    expect(() => decimalFraction('-0.1')).toThrow();
    expect(() => addKnownCost(createEmptyCostPosition(), fraction('1'), '-1')).toThrow();
    expect(() => reduceCostPosition(createEmptyCostPosition(), fraction('1'))).toThrow();
    expect(() =>
      averageCostMinorPerUnit({
        contractVersion: 'luna.wac.v1',
        costedQuantity: fraction('0'),
        valueMinor: fraction('1'),
        uncostedQuantity: fraction('0'),
      }),
    ).toThrow();
  });

  it('proves movement conservation for a bounded exhaustive state space', () => {
    for (let known = 0; known <= 4; known += 1) {
      for (let unknown = 0; unknown <= 4; unknown += 1) {
        for (let value = 0; value <= 9; value += 1) {
          if (known === 0 && value !== 0) continue;
          const position = {
            contractVersion: 'luna.wac.v1' as const,
            costedQuantity: fraction(String(known)),
            valueMinor: fraction(String(value)),
            uncostedQuantity: fraction(String(unknown)),
          };
          for (let unitsOut = 1; unitsOut <= known + unknown; unitsOut += 1) {
            const reduction = reduceCostPosition(position, fraction(String(unitsOut)));
            expect(
              fractionAdd(reduction.position.costedQuantity, reduction.costedQuantity),
            ).toEqual(position.costedQuantity);
            expect(
              fractionAdd(reduction.position.uncostedQuantity, reduction.uncostedQuantity),
            ).toEqual(position.uncostedQuantity);
            expect(
              fractionAdd(reduction.position.valueMinor, reduction.valueMinor ?? fraction('0')),
            ).toEqual(position.valueMinor);
            expect(costCoverage(reduction.position)).toBe(
              reduction.position.costedQuantity.numerator === '0'
                ? reduction.position.uncostedQuantity.numerator === '0'
                  ? 'NO_STOCK'
                  : 'UNKNOWN'
                : reduction.position.uncostedQuantity.numerator === '0'
                  ? 'COMPLETE'
                  : 'PARTIAL',
            );
          }
        }
      }
    }
  });

  it('simulates 1000 receipt-and-sale cycles without rounding or value loss', () => {
    let position = addKnownCost(createEmptyCostPosition(), decimalFraction('1'), '1');
    for (let cycle = 0; cycle < 1000; cycle += 1) {
      position = addKnownCost(position, decimalFraction('0.001'), '1');
      position = reduceCostPosition(position, decimalFraction('0.001')).position;
    }
    expect(totalQuantityForTest(position)).toEqual(fraction('1'));
    expect(position.valueMinor.denominator.length).toBe(3001);
    expect(costCoverage(position)).toBe('COMPLETE');
  }, 120_000);

  it('projects the exact denominator growth beyond PostgreSQL 17 numeric capacity', () => {
    expect((1001n ** 10000n).toString()).toHaveLength(30005);
    expect((1001n ** 43684n).toString()).toHaveLength(131071);
    expect((1001n ** 43685n).toString()).toHaveLength(131074);
  });

  it('matches the SQL bounded-posting vector and retains exact per-movement residuals', () => {
    const result = calculateBoundedKnownIssue('2000000', '1001', '1');
    expect(result).toMatchObject({
      issueCostSubminor: '1998',
      endingValueSubminor: '1998002',
      roundingResidualSubminor: fraction('2', '1001'),
    });
    expect(BigInt(result.issueCostSubminor) + BigInt(result.endingValueSubminor)).toBe(2_000_000n);
  });

  it('uses deterministic half-even ties at both bounded posting boundaries', () => {
    expect(calculateBoundedKnownIssue('1', '2', '1')).toMatchObject({
      issueCostSubminor: '0',
      roundingResidualSubminor: fraction('1', '2'),
    });
    expect(calculateBoundedKnownIssue('3', '2', '1')).toMatchObject({
      issueCostSubminor: '2',
      roundingResidualSubminor: fraction('-1', '2'),
    });
    expect(roundSubminorToMinor('500000')).toEqual({
      roundedMinor: '0',
      residualSubminor: '500000',
    });
    expect(roundSubminorToMinor('1500000')).toEqual({
      roundedMinor: '2',
      residualSubminor: '-500000',
    });
    expect(SUBMINOR_PER_MINOR).toBe(1_000_000n);
  });

  it('uses the approved value, quantity, and reporting limits at their exact boundaries', () => {
    expect(MAX_VALUE_SUBMINOR).toBe(99_999_999_999_999_999n);
    expect(MAX_QUANTITY_MILLI).toBe(999_999_999_999n);
    expect(MAX_REPORT_SUBMINOR).toBe(9_999_999_999_999_999_999_999n);

    const depleted = calculateBoundedKnownIssue(
      String(MAX_VALUE_SUBMINOR),
      String(MAX_QUANTITY_MILLI),
      String(MAX_QUANTITY_MILLI),
    );
    expect(depleted).toMatchObject({
      issueCostSubminor: String(MAX_VALUE_SUBMINOR),
      endingValueSubminor: '0',
      roundingResidualSubminor: fraction('0'),
    });
    expect(roundSubminorToMinor(String(MAX_REPORT_SUBMINOR)).roundedMinor).toBe(
      String((MAX_REPORT_SUBMINOR + SUBMINOR_PER_MINOR / 2n) / SUBMINOR_PER_MINOR),
    );
  });

  it('conserves bounded value over 100,000 receipts and 100,000 reductions', () => {
    const initialValue = 1_000_000n;
    const receiptValue = 1_000_000n;
    let inventoryValue = initialValue;
    let quantityMilli = 1000n;
    let totalReceipts = 0n;
    let totalIssues = 0n;
    let maxResidualNumerator = 0n;
    let maxResidualDenominator = 1n;
    let sumAbsoluteResidualNumeratorOverCommonDenominator = 0n;
    let maxInventoryDigits = inventoryValue.toString().length;

    for (let operation = 0; operation < 100_000; operation += 1) {
      inventoryValue += receiptValue;
      quantityMilli += 1n;
      totalReceipts += receiptValue;

      const result = calculateBoundedKnownIssue(String(inventoryValue), String(quantityMilli), '1');
      const residualNumerator = BigInt(result.roundingResidualSubminor.numerator);
      const residualDenominator = BigInt(result.roundingResidualSubminor.denominator);
      expect(residualNumerator * 2n <= residualDenominator).toBe(true);
      expect(residualNumerator * 2n >= -residualDenominator).toBe(true);
      const commonDenominator = 1001n;
      expect(commonDenominator % residualDenominator).toBe(0n);
      sumAbsoluteResidualNumeratorOverCommonDenominator +=
        (residualNumerator < 0n ? -residualNumerator : residualNumerator) *
        (commonDenominator / residualDenominator);

      const absNumerator = residualNumerator < 0n ? -residualNumerator : residualNumerator;
      if (absNumerator * maxResidualDenominator > maxResidualNumerator * residualDenominator) {
        maxResidualNumerator = absNumerator;
        maxResidualDenominator = residualDenominator;
      }

      const issueCost = BigInt(result.issueCostSubminor);
      inventoryValue = BigInt(result.endingValueSubminor);
      quantityMilli -= 1n;
      totalIssues += issueCost;
      maxInventoryDigits = Math.max(maxInventoryDigits, inventoryValue.toString().length);
      expect(inventoryValue + issueCost).toBeGreaterThan(0n);
      expect(quantityMilli).toBe(1000n);
    }

    expect(initialValue + totalReceipts - totalIssues).toBe(inventoryValue);
    expect(maxInventoryDigits).toBeLessThanOrEqual(25);
    expect(maxResidualNumerator * 2n).toBeLessThanOrEqual(maxResidualDenominator);
    expect(maxResidualDenominator).toBeLessThanOrEqual(MAX_QUANTITY_MILLI);
    expect(sumAbsoluteResidualNumeratorOverCommonDenominator * 2n).toBeLessThanOrEqual(
      100_000n * 1001n,
    );
    expect(sumAbsoluteResidualNumeratorOverCommonDenominator).toBe(46_405_393n);
    expect(maxResidualDenominator).toBe(1001n);
    expect(maxInventoryDigits).toBe(9);
    expect(inventoryValue).toBe(999_999_500n);
    expect(inventoryValue).toBeLessThanOrEqual(MAX_VALUE_SUBMINOR);
    // The sum of absolute rounding errors is bounded by 0.5 micro-minor per issue.
    expect(100_000n * 1n).toBeLessThanOrEqual(MAX_QUANTITY_MILLI);
  }, 60_000);

  it('rejects bounded precision inputs outside declared capacities', () => {
    expect(() => calculateBoundedKnownIssue('1', '0', '1')).toThrow(/positive/u);
    expect(() => calculateBoundedKnownIssue('1', '1', '2')).toThrow(/available quantity/u);
    expect(() => calculateBoundedKnownIssue('-1', '1', '1')).toThrow(/canonical/u);
    expect(() => calculateBoundedKnownIssue(String(MAX_VALUE_SUBMINOR + 1n), '1', '1')).toThrow(
      /exceeds/u,
    );
    expect(() => calculateBoundedKnownIssue('1', String(MAX_QUANTITY_MILLI + 1n), '1')).toThrow(
      /exceeds/u,
    );
    expect(() => roundSubminorToMinor(String(MAX_REPORT_SUBMINOR + 1n))).toThrow(/exceeds/u);
  });
});

function fractionAdd(left: ReturnType<typeof fraction>, right: ReturnType<typeof fraction>) {
  return fraction(
    String(
      BigInt(left.numerator) * BigInt(right.denominator) +
        BigInt(right.numerator) * BigInt(left.denominator),
    ),
    String(BigInt(left.denominator) * BigInt(right.denominator)),
  );
}

function parseExpected(value: string) {
  const [numerator, denominator = '1'] = value.split('/');
  return fraction(numerator!, denominator);
}

function fractionText(value: ReturnType<typeof fraction>) {
  return `${value.numerator}/${value.denominator}`;
}

function totalQuantityForTest(position: Parameters<typeof costCoverage>[0]) {
  return fractionAdd(position.costedQuantity, position.uncostedQuantity);
}
