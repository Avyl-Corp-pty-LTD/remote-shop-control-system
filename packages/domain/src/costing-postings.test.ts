import { describe, expect, it } from 'vitest';
import goldenJson from '../../../supabase/tests/fixtures/cost-posting-golden-vectors.json';
import {
  COST_POSTING_CONTRACT_VERSION,
  CostPostingError,
  MOVEMENT_COVERAGE,
  activationPreflight,
  coverageFor,
  findLockCycles,
  lockProtocolViolations,
  planBoundedIssue,
  planConversion,
  planConversionOutput,
  planCumulativeShare,
  reportInventoryValue,
  roundHalfEven,
  writerLockPlan,
  type ActivationPreflightInput,
  type LockStep,
} from './costing-postings.js';

type Args4 = [string, string, string, string];
type Args5 = [string, string, string, string, string];
const golden = goldenJson as unknown as {
  contractVersion: string;
  issue: { id: string; args: Args4; expected: unknown }[];
  issueErrors: { id: string; args: Args4; error: string; sqlState: string }[];
  cumulativeShare: { id: string; args: Args5; expected: unknown }[];
  cumulativeShareErrors: { id: string; args: Args5; error: string; sqlState: string }[];
  conversionOutput: { id: string; args: Args4; expected: unknown }[];
  conversionOutputErrors: { id: string; args: Args4; error: string; sqlState: string }[];
  chain: {
    steps: (
      | { kind: 'known_receipt'; quantityMilli: string; valueSubminor: string }
      | { kind: 'unknown_receipt'; quantityMilli: string }
      | {
          kind: 'issue';
          position: [string, string, string];
          quantityMilli: string;
          expected: { costedMilli: string; uncostedMilli: string; valueSubminor: string };
        }
    )[];
    final: { costedMilli: string; valueSubminor: string; uncostedMilli: string };
  };
};

const errorCode = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof CostPostingError) return [error.code, error.sqlState];
    throw error;
  }
  return null;
};
/** |numerator/denominator| ≤ 1/2: the posted integer is the nearest one to the exact amount. */
const withinHalf = (r: { numerator: string; denominator: string }) => {
  const n = BigInt(r.numerator);
  return 2n * (n < 0n ? -n : n) <= BigInt(r.denominator);
};

describe('golden vectors shared with pgTAP suite 473', () => {
  it('uses the database contract version', () => {
    expect(golden.contractVersion).toBe(COST_POSTING_CONTRACT_VERSION);
  });

  it('reproduces every issue, cumulative-share and conversion-output vector', () => {
    for (const v of golden.issue) expect(planBoundedIssue(...v.args), v.id).toEqual(v.expected);
    for (const v of golden.cumulativeShare)
      expect(planCumulativeShare(...v.args), v.id).toEqual(v.expected);
    for (const v of golden.conversionOutput)
      expect(planConversionOutput(...v.args), v.id).toEqual(v.expected);
  });

  it('reproduces every failure vector with its SQLSTATE', () => {
    for (const v of golden.issueErrors)
      expect(
        errorCode(() => planBoundedIssue(...v.args)),
        v.id,
      ).toEqual([v.error, v.sqlState]);
    for (const v of golden.cumulativeShareErrors)
      expect(
        errorCode(() => planCumulativeShare(...v.args)),
        v.id,
      ).toEqual([v.error, v.sqlState]);
    for (const v of golden.conversionOutputErrors)
      expect(
        errorCode(() => planConversionOutput(...v.args)),
        v.id,
      ).toEqual([v.error, v.sqlState]);
  });

  it('conserves value exactly over the long receipt/issue chain', () => {
    let k = 0n;
    let v = 0n;
    let u = 0n;
    let issues = 0;
    for (const step of golden.chain.steps) {
      if (step.kind === 'known_receipt') {
        k += BigInt(step.quantityMilli);
        v += BigInt(step.valueSubminor);
      } else if (step.kind === 'unknown_receipt') {
        u += BigInt(step.quantityMilli);
      } else {
        issues += 1;
        expect(step.position).toEqual([String(k), String(v), String(u)]);
        const plan = planBoundedIssue(String(k), String(v), String(u), step.quantityMilli);
        expect(plan).toMatchObject(step.expected);
        expect(withinHalf(plan.valueResidual) && withinHalf(plan.splitResidual)).toBe(true);
        k -= BigInt(plan.costedMilli);
        v -= BigInt(plan.valueSubminor);
        u -= BigInt(plan.uncostedMilli);
        expect(k >= 0n && v >= 0n && u >= 0n && (k > 0n || v === 0n)).toBe(true);
      }
    }
    expect(issues).toBeGreaterThan(100);
    expect({ costedMilli: String(k), valueSubminor: String(v), uncostedMilli: String(u) }).toEqual(
      golden.chain.final,
    );
  });
});

describe('bounded issue', () => {
  it('rounds HALF_EVEN in both directions', () => {
    expect(roundHalfEven(5n, 2n)).toBe(2n);
    expect(roundHalfEven(7n, 2n)).toBe(4n);
    expect(roundHalfEven(0n, 3n)).toBe(0n);
    expect(() => roundHalfEven(-1n, 2n)).toThrow(CostPostingError);
  });

  it('posts the nearest integer to the exact WAC share and keeps the residual separately', () => {
    const plan = planBoundedIssue('29000', '28000000000', '0', '12000');
    expect(plan).toMatchObject({
      costedMilli: '12000',
      valueSubminor: '11586206897',
      state: 'KNOWN',
    });
    // exact = 28e9 * 12/29 = 11586206896.55…; residual = exact - posted = -13000/29000.
    expect(plan.valueResidual).toEqual({ numerator: '-13000', denominator: '29000' });
  });

  it('depletes known and unknown pools in proportion and labels the result PARTIAL', () => {
    expect(planBoundedIssue('5000', '5000000000', '5000', '3000')).toMatchObject({
      costedMilli: '1500',
      uncostedMilli: '1500',
      valueSubminor: '1500000000',
      state: 'PARTIAL',
    });
    expect(planBoundedIssue('0', '0', '7000', '2500')).toMatchObject({
      valueSubminor: '0',
      state: 'UNKNOWN',
    });
  });

  it('takes the exact remaining value on complete depletion', () => {
    let k = 3000n;
    let v = 1000000000n;
    for (const q of ['1000', '1000', '1000']) {
      const p = planBoundedIssue(String(k), String(v), '0', q);
      k -= BigInt(p.costedMilli);
      v -= BigInt(p.valueSubminor);
    }
    expect([k, v]).toEqual([0n, 0n]);
  });

  it('rejects shortfalls instead of inventing cost', () => {
    expect(errorCode(() => planBoundedIssue('1000', '100', '0', '1001'))).toEqual([
      'NEGATIVE_STOCK_REJECTED',
      'CS001',
    ]);
  });
});

describe('cumulative share (receipts and snapshot restorations)', () => {
  it('returns exactly the source value when the whole source is taken in parts', () => {
    let prior = 0n;
    let value = 0n;
    for (const q of ['1000', '1000', '1000']) {
      value += BigInt(
        planCumulativeShare('3000', '3000', '1000000000', String(prior), q).valueSubminor,
      );
      prior += BigInt(q);
    }
    expect(value).toBe(1000000000n);
  });

  it('restores the frozen snapshot cost, not a later WAC', () => {
    const first = planCumulativeShare('12000', '12000', '11586206897', '0', '5000');
    const rest = planCumulativeShare('12000', '12000', '11586206897', '5000', '7000');
    expect(BigInt(first.valueSubminor) + BigInt(rest.valueSubminor)).toBe(11586206897n);
  });

  it('keeps the unknown share of a PARTIAL snapshot unknown', () => {
    expect(planCumulativeShare('3000', '1500', '1500000000', '0', '1000')).toMatchObject({
      costedMilli: '500',
      uncostedMilli: '500',
      valueSubminor: '500000000',
      state: 'PARTIAL',
    });
  });

  it('refuses a cumulative restoration above the source quantity', () => {
    expect(errorCode(() => planCumulativeShare('12000', '12000', '1', '12000', '1'))).toEqual([
      'SHARE_EXCEEDS_SOURCE',
      'CR001',
    ]);
  });
});

describe('conversion allocation', () => {
  const known = { costedMilli: '4000', uncostedMilli: '0', valueSubminor: '4000000000' };
  const unknown = { costedMilli: '0', uncostedMilli: '2000', valueSubminor: '0' };

  it('splits declared loss off explicitly and conserves value', () => {
    const plan = planConversion(
      [{ issue: known, quantityMilli: '4000', declaredLossMilli: '1000' }],
      ['6000'],
    );
    expect(plan.losses[0]).toMatchObject({ costedMilli: '1000', valueSubminor: '1000000000' });
    expect(plan.outputs[0]).toMatchObject({
      costedMilli: '6000',
      valueSubminor: '3000000000',
      state: 'KNOWN',
    });
    expect(BigInt(plan.outputs[0]!.valueSubminor) + BigInt(plan.losses[0]!.valueSubminor)).toBe(
      4000000000n,
    );
  });

  it('never creates value from nothing', () => {
    const plan = planConversion(
      [{ issue: unknown, quantityMilli: '2000', declaredLossMilli: '0' }],
      ['5000'],
    );
    expect(plan.outputs[0]).toMatchObject({ valueSubminor: '0', state: 'UNKNOWN' });
  });

  it('fails closed where no authoritative allocation basis exists', () => {
    expect(
      errorCode(() =>
        planConversion(
          [{ issue: known, quantityMilli: '4000', declaredLossMilli: '0' }],
          ['1000', '1000'],
        ),
      ),
    ).toEqual(['CONVERSION_MULTI_OUTPUT_ALLOCATION_BASIS_MISSING', 'CV001']);
    expect(
      errorCode(() =>
        planConversion(
          [
            { issue: known, quantityMilli: '4000', declaredLossMilli: '0' },
            { issue: unknown, quantityMilli: '2000', declaredLossMilli: '0' },
          ],
          ['1000'],
        ),
      ),
    ).toEqual(['CONVERSION_MIXED_COVERAGE_ALLOCATION_BASIS_MISSING', 'CV001']);
    expect(
      errorCode(() =>
        planConversion(
          [{ issue: known, quantityMilli: '4000', declaredLossMilli: '4000' }],
          ['1000'],
        ),
      ),
    ).toEqual(['CONVERSION_NET_INPUT_ZERO', 'CV001']);
  });

  it('allows several outputs when every input is of unknown cost', () => {
    const plan = planConversion(
      [{ issue: unknown, quantityMilli: '2000', declaredLossMilli: '0' }],
      ['1000', '3000'],
    );
    expect(plan.outputs.map((o) => o.state)).toEqual(['UNKNOWN', 'UNKNOWN']);
  });
});

describe('reporting aggregate', () => {
  it('labels coverage and enforces the 22-digit bound', () => {
    expect(reportInventoryValue([])).toEqual({ valueSubminor: '0', coverage: 'NO_STOCK' });
    expect(
      reportInventoryValue([
        { costedMilli: '1', valueSubminor: '5', uncostedMilli: '0' },
        { costedMilli: '0', valueSubminor: '0', uncostedMilli: '3' },
      ]).coverage,
    ).toBe('PARTIAL');
    const max = { costedMilli: '1', valueSubminor: '99999999999999999', uncostedMilli: '0' };
    expect(reportInventoryValue(Array.from({ length: 100000 }, () => max)).valueSubminor).toBe(
      '9999999999999999900000',
    );
    expect(
      errorCode(() => reportInventoryValue(Array.from({ length: 100001 }, () => max))),
    ).toEqual(['OUT_OF_BOUNDS', '22003']);
  });
});

describe('movement coverage matrix', () => {
  it('covers every movement type admitted by the schema with exactly one contract', () => {
    expect(MOVEMENT_COVERAGE.map((r) => r.movementType).sort()).toEqual([
      'conversion_input',
      'conversion_output',
      'correction_replace',
      'correction_restore',
      'count_adjustment',
      'opening_balance',
      'receipt',
      'refund_restore',
      'sale',
      'write_off',
    ]);
    expect(coverageFor('sale').companion).toBe('sale_snapshot');
    expect(coverageFor('refund_restore').companion).toBe('amendment_snapshot');
  });

  it('names the eleven registered writers', () => {
    expect([...new Set(MOVEMENT_COVERAGE.flatMap((r) => r.writers))].sort()).toEqual([
      'private.purchase_record_emergency_v1(jsonb)',
      'private.purchase_record_emergency_v2(jsonb)',
      'private.sale_refund_complete(uuid,uuid,uuid,text)',
      'public.correct_sale(jsonb)',
      'public.create_sale(jsonb)',
      'public.inventory_convert(jsonb)',
      'public.inventory_opening_balance(jsonb)',
      'public.inventory_stock_receive(jsonb)',
      'public.inventory_write_off(jsonb)',
      'public.purchase_receive(jsonb)',
      'public.stock_reconciliation_decide(jsonb)',
    ]);
  });
});

describe('activation preflight model', () => {
  const p1 = 'b1b40000-0000-4000-8000-000000000001';
  const p2 = 'b1b40000-0000-4000-8000-000000000002';
  const declaration = {
    productId: p1,
    expectedQuantityThousandths: '9000',
    basis: 'known' as const,
    valueMinor: '9000',
    evidence: 'supplier invoice 77',
  };
  const ready: ActivationPreflightInput = {
    releaseApproved: true,
    alreadyActivated: false,
    contractVersion: COST_POSTING_CONTRACT_VERSION,
    captureTriggersInstalled: true,
    reachableMovementTypes: MOVEMENT_COVERAGE.map((r) => r.movementType),
    unregisteredWriters: [],
    historicalStockMilli: { [p1]: '9000', [p2]: '0' },
    declarations: [declaration],
  };

  it('passes only a fully declared, approved, covered shop', () => {
    expect(activationPreflight(ready)).toEqual([]);
  });

  it('reports each blocking condition', () => {
    const codes = (patch: Partial<ActivationPreflightInput>) =>
      activationPreflight({ ...ready, ...patch });
    expect(codes({ releaseApproved: false })).toContain('RELEASE_NOT_APPROVED');
    expect(codes({ alreadyActivated: true })).toContain('ALREADY_ACTIVATED');
    expect(codes({ contractVersion: 'luna.wac.v1' })).toContain('UNSUPPORTED_CONTRACT_VERSION');
    expect(codes({ captureTriggersInstalled: false })).toContain('CAPTURE_TRIGGER_MISSING');
    expect(codes({ reachableMovementTypes: ['sale', 'transfer'] })).toContain(
      'WRITER_CONTRACT_INCOMPLETE',
    );
    expect(codes({ unregisteredWriters: ['public.new_writer(jsonb)'] })).toContain(
      'WRITER_CONTRACT_INCOMPLETE',
    );
    expect(codes({ declarations: [] })).toContain('UNDECLARED_HISTORICAL_STOCK');
    expect(codes({ historicalStockMilli: { [p1]: '-1' }, declarations: [] })).toContain(
      'NEGATIVE_HISTORICAL_STOCK',
    );
    expect(
      codes({ declarations: [{ ...declaration, expectedQuantityThousandths: '8000' }] }),
    ).toContain('DECLARATION_QUANTITY_MISMATCH');
    expect(codes({ declarations: [declaration, declaration] })).toContain('DUPLICATE_DECLARATION');
    expect(
      codes({
        declarations: [
          { productId: p1, expectedQuantityThousandths: '9000', basis: 'known', evidence: 'x' },
        ],
      }),
    ).toContain('INVALID_DECLARATION');
    expect(
      codes({
        declarations: [
          declaration,
          { productId: p2, expectedQuantityThousandths: '1', basis: 'unknown', evidence: 'x' },
        ],
      }),
    ).toContain('DECLARATION_WITHOUT_STOCK');
  });
});

describe('lock hierarchy', () => {
  const shop = 'b1b00000-0000-4000-8000-000000000001';
  const session = 'b1b20000-0000-4000-8000-000000000001';
  const pA = 'b1b40000-0000-4000-8000-00000000000a';
  const pB = 'b1b40000-0000-4000-8000-00000000000b';
  const writers = [
    'sale.create.cash',
    'sale.create.card',
    'purchase.receive',
    'purchase.record_emergency.till',
    'purchase.record_emergency.non_till',
    'inventory.opening_balance',
    'inventory.write_off',
    'inventory.convert',
    'stock.reconciliation_decide',
    'sale.correct',
    'sale.refund.finalize',
    'costing.activate',
  ] as const;

  it('every amended writer and the activation follow the protocol', () => {
    for (const w of writers)
      expect(lockProtocolViolations(writerLockPlan(w, shop, session, [pB, pA])), w).toEqual([]);
  });

  it('models the SQL activation lock sequence and modes exactly', () => {
    expect(writerLockPlan('costing.activate', shop, session, [pB, pA])).toEqual([
      { resource: 'operation', id: 'costing.activate:document', mode: 'update' },
      { resource: 'session', id: session, mode: 'update' },
      { resource: 'product', id: pA, mode: 'update' },
      { resource: 'product', id: pB, mode: 'update' },
      { resource: 'gate', id: shop, mode: 'update' },
      { resource: 'authorization', id: shop, mode: 'update' },
    ]);
  });

  it('no pair of writers (or a writer and the activation) can deadlock', () => {
    const plans = writers.flatMap((w, i) => [
      writerLockPlan(w, shop, session, [pA, pB], `d${i}`),
      writerLockPlan(w, shop, session, [pB], `e${i}`),
    ]);
    expect(findLockCycles(plans)).toEqual([]);
  });

  it('detects the pre-amendment share-to-exclusive upgrade that the amendment removes', () => {
    const legacySale: LockStep[] = [
      { resource: 'session', id: session, mode: 'share' },
      { resource: 'product', id: pA, mode: 'share' },
      { resource: 'product', id: pA, mode: 'update' },
      { resource: 'gate', id: shop, mode: 'share' },
    ];
    expect(lockProtocolViolations(legacySale)).toContain(
      `lock upgrade share→update on product:${pA}`,
    );
    expect(findLockCycles([legacySale, legacySale])).toContain(
      `upgrade deadlock on product:${pA} between plans 0 and 1`,
    );
  });

  it('detects product order inversions', () => {
    const inverted: LockStep[] = [
      { resource: 'product', id: pB, mode: 'update' },
      { resource: 'product', id: pA, mode: 'update' },
    ];
    expect(lockProtocolViolations(inverted)).toContain(`product order inversion at ${pA}`);
    expect(
      findLockCycles([inverted, writerLockPlan('inventory.convert', shop, session, [pA, pB])])
        .length,
    ).toBeGreaterThan(0);
  });
});
