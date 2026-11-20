/**
 * Phase 2 / Sprint 1 / Batch 1B — transactional cost capture contract (luna.wac.bounded.v1).
 *
 * The database posts every movement of an activated shop inside the writer's transaction
 * (supabase/migrations/20261103440000_phase_2_sprint_1b_transactional_cost_capture.sql). This
 * module is the domain mirror of that contract: the bounded planning arithmetic (identical,
 * integer for integer, to private.cost_plan_* — proved by the shared golden vectors), the
 * movement coverage matrix, the activation preflight model and the lock-hierarchy model.
 *
 * Units: quantities in milli-units (≤ 12 digits per product position), values in micro-minor
 * units (≤ 17 digits per product position, ≤ 22 digits for a reporting aggregate). Rounding is
 * HALF_EVEN; residuals are diagnostics and never change a posted value.
 */

export const COST_POSTING_CONTRACT_VERSION = 'luna.wac.bounded.v1' as const;
export const MAX_POSITION_QUANTITY_MILLI = 999_999_999_999n;
export const MAX_POSITION_VALUE_SUBMINOR = 99_999_999_999_999_999n;
export const MAX_REPORT_VALUE_SUBMINOR = 9_999_999_999_999_999_999_999n;

export type CostState = 'KNOWN' | 'UNKNOWN' | 'PARTIAL';

/** Failure classes, each mapped to the SQLSTATE the database raises for it. */
export type CostPostingErrorCode =
  | 'OUT_OF_BOUNDS' // 22003
  | 'NEGATIVE_STOCK_REJECTED' // CS001
  | 'SHARE_EXCEEDS_SOURCE' // CR001
  | 'CONVERSION_NET_INPUT_ZERO' // CV001
  | 'CONVERSION_COVERAGE_UNREPRESENTABLE' // CV001
  | 'CONVERSION_MULTI_OUTPUT_ALLOCATION_BASIS_MISSING' // CV001
  | 'CONVERSION_MIXED_COVERAGE_ALLOCATION_BASIS_MISSING'; // CV001

export const COST_POSTING_SQLSTATE: Readonly<Record<CostPostingErrorCode, string>> = Object.freeze({
  OUT_OF_BOUNDS: '22003',
  NEGATIVE_STOCK_REJECTED: 'CS001',
  SHARE_EXCEEDS_SOURCE: 'CR001',
  CONVERSION_NET_INPUT_ZERO: 'CV001',
  CONVERSION_COVERAGE_UNREPRESENTABLE: 'CV001',
  CONVERSION_MULTI_OUTPUT_ALLOCATION_BASIS_MISSING: 'CV001',
  CONVERSION_MIXED_COVERAGE_ALLOCATION_BASIS_MISSING: 'CV001',
});

export class CostPostingError extends RangeError {
  readonly code: CostPostingErrorCode;
  constructor(code: CostPostingErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'CostPostingError';
  }
  get sqlState(): string {
    return COST_POSTING_SQLSTATE[this.code];
  }
}

// ---------------------------------------------------------------------------------------------
// Bounded arithmetic (mirrors private.cost_round_half_even and private.cost_plan_*).
// ---------------------------------------------------------------------------------------------

const CANONICAL = /^(?:0|[1-9]\d*)$/u;

function bounded(value: string, label: string, maximum: bigint): bigint {
  if (typeof value !== 'string' || !CANONICAL.test(value)) {
    throw new CostPostingError(
      'OUT_OF_BOUNDS',
      `${label} must be a canonical non-negative integer string.`,
    );
  }
  const parsed = BigInt(value);
  if (parsed > maximum)
    throw new CostPostingError('OUT_OF_BOUNDS', `${label} exceeds the bounded contract.`);
  return parsed;
}

/** HALF_EVEN division of non-negative integers. */
export function roundHalfEven(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n || numerator < 0n) {
    throw new CostPostingError('OUT_OF_BOUNDS', 'Rounding domain violation.');
  }
  const quotient = numerator / denominator;
  const doubled = (numerator % denominator) * 2n;
  return doubled > denominator || (doubled === denominator && quotient % 2n === 1n)
    ? quotient + 1n
    : quotient;
}

/** A signed residual numerator / positive denominator; diagnostic only. */
export interface Residual {
  readonly numerator: string;
  readonly denominator: string;
}

const residual = (numerator: bigint, denominator: bigint): Residual =>
  Object.freeze({ numerator: String(numerator), denominator: String(denominator) });

export interface IssuePlan {
  readonly costedMilli: string;
  readonly uncostedMilli: string;
  readonly valueSubminor: string;
  readonly state: CostState;
  readonly splitResidual: Residual;
  readonly valueResidual: Residual;
}

const stateOf = (k: bigint, u: bigint): CostState =>
  k > 0n && u > 0n ? 'PARTIAL' : k > 0n ? 'KNOWN' : 'UNKNOWN';

/**
 * Pro-rata issue of `issueMilli` from a pool holding `costedMilli` known units worth
 * `valueSubminor` plus `uncostedMilli` units of unknown cost. Both pools deplete in proportion;
 * a complete depletion takes the exact remaining value. Issues beyond the pool are rejected.
 */
export function planBoundedIssue(
  costedMilli: string,
  valueSubminor: string,
  uncostedMilli: string,
  issueMilli: string,
): IssuePlan {
  const k = bounded(costedMilli, 'Costed quantity', MAX_POSITION_QUANTITY_MILLI);
  const u = bounded(uncostedMilli, 'Uncosted quantity', MAX_POSITION_QUANTITY_MILLI);
  const v = bounded(valueSubminor, 'Value', MAX_POSITION_VALUE_SUBMINOR);
  const q = bounded(issueMilli, 'Issue quantity', MAX_POSITION_QUANTITY_MILLI);
  const total = k + u;
  if (total > MAX_POSITION_QUANTITY_MILLI || q === 0n || (k === 0n && v !== 0n)) {
    throw new CostPostingError('OUT_OF_BOUNDS', 'Issue outside the bounded contract.');
  }
  if (q > total) {
    throw new CostPostingError(
      'NEGATIVE_STOCK_REJECTED',
      `Issue of ${q} milli exceeds the available ${total} milli.`,
    );
  }
  const ik = q === total ? k : roundHalfEven(q * k, total);
  const iv = ik === k ? v : ik === 0n ? 0n : roundHalfEven(v * ik, k);
  return Object.freeze({
    costedMilli: String(ik),
    uncostedMilli: String(q - ik),
    valueSubminor: String(iv),
    state: stateOf(ik, q - ik),
    splitResidual: residual(q * k - ik * total, total),
    valueResidual: k === 0n ? residual(0n, 1n) : residual(v * ik - iv * k, k),
  });
}

export interface SharePlan {
  readonly costedMilli: string;
  readonly uncostedMilli: string;
  readonly valueSubminor: string;
  readonly state: CostState;
  /** Exact cumulative proportional value minus the cumulative posted value, over the source quantity. */
  readonly cumulativeValueResidual: Residual;
}

/**
 * Cumulative proportional share of an immutable source (a purchase line, or a frozen sale or
 * replacement snapshot): `sourceMilli` units, `sourceCostedMilli` of them costed with
 * `sourceValueSubminor`, after `priorMilli` were already taken. The share is the difference of
 * cumulative HALF_EVEN amounts, so taking the whole source returns exactly its value.
 */
export function planCumulativeShare(
  sourceMilli: string,
  sourceCostedMilli: string,
  sourceValueSubminor: string,
  priorMilli: string,
  quantityMilli: string,
): SharePlan {
  const sq = bounded(sourceMilli, 'Source quantity', MAX_POSITION_QUANTITY_MILLI);
  const sk = bounded(sourceCostedMilli, 'Source costed quantity', MAX_POSITION_QUANTITY_MILLI);
  const sv = bounded(sourceValueSubminor, 'Source value', MAX_POSITION_VALUE_SUBMINOR);
  const prior = bounded(priorMilli, 'Prior share', MAX_POSITION_QUANTITY_MILLI);
  const q = bounded(quantityMilli, 'Share quantity', MAX_POSITION_QUANTITY_MILLI);
  if (sq === 0n || q === 0n || sk > sq || (sk === 0n && sv !== 0n)) {
    throw new CostPostingError('OUT_OF_BOUNDS', 'Cumulative share outside the bounded contract.');
  }
  const c1 = prior + q;
  if (c1 > sq) {
    throw new CostPostingError(
      'SHARE_EXCEEDS_SOURCE',
      `Cumulative ${c1} milli exceeds the source quantity of ${sq} milli.`,
    );
  }
  const cumK = (c: bigint) => (c === sq ? sk : roundHalfEven(c * sk, sq));
  const cumV = (kk: bigint) => (kk === sk ? sv : kk === 0n ? 0n : roundHalfEven(sv * kk, sk));
  const k0 = cumK(prior);
  const k1 = cumK(c1);
  const v0 = cumV(k0);
  const v1 = cumV(k1);
  return Object.freeze({
    costedMilli: String(k1 - k0),
    uncostedMilli: String(q - (k1 - k0)),
    valueSubminor: String(v1 - v0),
    state: stateOf(k1 - k0, q - (k1 - k0)),
    cumulativeValueResidual: residual(sv * c1 - v1 * sq, sq),
  });
}

export interface ConversionOutputPlan {
  readonly costedMilli: string;
  readonly uncostedMilli: string;
  readonly valueSubminor: string;
  readonly state: CostState;
  readonly splitResidual: Residual;
}

/** Allocation of a conversion's net (post-loss) input to a single output. */
export function planConversionOutput(
  netCostedMilli: string,
  netValueSubminor: string,
  netUncostedMilli: string,
  outputMilli: string,
): ConversionOutputPlan {
  const nk = bounded(netCostedMilli, 'Net costed quantity', MAX_POSITION_QUANTITY_MILLI);
  const nu = bounded(netUncostedMilli, 'Net uncosted quantity', MAX_POSITION_QUANTITY_MILLI);
  const nv = bounded(netValueSubminor, 'Net value', MAX_POSITION_VALUE_SUBMINOR);
  const out = bounded(outputMilli, 'Output quantity', MAX_POSITION_QUANTITY_MILLI);
  if (out === 0n || (nk === 0n && nv !== 0n)) {
    throw new CostPostingError(
      'OUT_OF_BOUNDS',
      'Conversion allocation outside the bounded contract.',
    );
  }
  const nq = nk + nu;
  if (nq === 0n) {
    throw new CostPostingError('CONVERSION_NET_INPUT_ZERO', 'Every input unit was declared lost.');
  }
  const k = nu === 0n ? out : nk === 0n ? 0n : roundHalfEven(out * nk, nq);
  if (k > 0n !== nk > 0n || out - k > 0n !== nu > 0n) {
    throw new CostPostingError(
      'CONVERSION_COVERAGE_UNREPRESENTABLE',
      `An output of ${out} milli cannot carry the input coverage.`,
    );
  }
  return Object.freeze({
    costedMilli: String(k),
    uncostedMilli: String(out - k),
    valueSubminor: String(nv),
    state: stateOf(k, out - k),
    splitResidual: residual(out * nk - k * nq, nq),
  });
}

export interface ConversionInput {
  /** The input movement's issue from its pool. */
  readonly issue: Pick<IssuePlan, 'costedMilli' | 'uncostedMilli' | 'valueSubminor'>;
  readonly quantityMilli: string;
  readonly declaredLossMilli: string;
}

export interface ConversionPlan {
  readonly losses: readonly IssuePlan[];
  readonly outputs: readonly ConversionOutputPlan[];
}

/**
 * Whole-conversion plan with the database's fail-closed rules: declared loss is split off each
 * input explicitly; the remainder goes to a single output; several outputs are allowed only when
 * no known cost has to be split between them; several inputs must share one coverage class.
 * Value is conserved: Σ input value = Σ output value + Σ loss value.
 */
export function planConversion(
  inputs: readonly ConversionInput[],
  outputMilli: readonly string[],
): ConversionPlan {
  if (inputs.length === 0 || outputMilli.length === 0) {
    throw new CostPostingError(
      'OUT_OF_BOUNDS',
      'A conversion needs at least one input and one output.',
    );
  }
  let nk = 0n;
  let nv = 0n;
  let nu = 0n;
  const classes = new Set<CostState>();
  const losses = inputs.map((input) => {
    const loss = bounded(input.declaredLossMilli, 'Declared loss', MAX_POSITION_QUANTITY_MILLI);
    const plan =
      loss === 0n
        ? null
        : planBoundedIssue(
            input.issue.costedMilli,
            input.issue.valueSubminor,
            input.issue.uncostedMilli,
            String(loss),
          );
    const k = BigInt(input.issue.costedMilli) - BigInt(plan?.costedMilli ?? '0');
    const v = BigInt(input.issue.valueSubminor) - BigInt(plan?.valueSubminor ?? '0');
    const u = BigInt(input.issue.uncostedMilli) - BigInt(plan?.uncostedMilli ?? '0');
    nk += k;
    nv += v;
    nu += u;
    if (k > 0n || u > 0n) classes.add(stateOf(k, u));
    return plan;
  });
  let outputs: ConversionOutputPlan[];
  if (outputMilli.length > 1) {
    if (nk !== 0n || nv !== 0n) {
      throw new CostPostingError(
        'CONVERSION_MULTI_OUTPUT_ALLOCATION_BASIS_MISSING',
        'Known input cost cannot be split between outputs without an approved basis.',
      );
    }
    outputs = outputMilli.map((q) => planConversionOutput('0', '0', String(nu), q));
  } else if (inputs.length > 1 && (classes.has('PARTIAL') || classes.size > 1)) {
    throw new CostPostingError(
      'CONVERSION_MIXED_COVERAGE_ALLOCATION_BASIS_MISSING',
      'Inputs of mixed cost coverage need an approved allocation basis.',
    );
  } else {
    outputs = [planConversionOutput(String(nk), String(nv), String(nu), outputMilli[0]!)];
  }
  return Object.freeze({
    losses: Object.freeze(losses.filter((l): l is IssuePlan => l !== null)),
    outputs: Object.freeze(outputs),
  });
}

/** Reporting aggregate: the 22-digit bound and an explicit coverage label. */
export function reportInventoryValue(
  positions: readonly { costedMilli: string; valueSubminor: string; uncostedMilli: string }[],
): { valueSubminor: string; coverage: 'NO_STOCK' | 'COMPLETE' | 'UNKNOWN' | 'PARTIAL' } {
  let v = 0n;
  let k = 0n;
  let u = 0n;
  for (const p of positions) {
    k += bounded(p.costedMilli, 'Costed quantity', MAX_POSITION_QUANTITY_MILLI);
    u += bounded(p.uncostedMilli, 'Uncosted quantity', MAX_POSITION_QUANTITY_MILLI);
    v += bounded(p.valueSubminor, 'Value', MAX_POSITION_VALUE_SUBMINOR);
  }
  if (v > MAX_REPORT_VALUE_SUBMINOR) {
    throw new CostPostingError('OUT_OF_BOUNDS', 'Reporting aggregate exceeds the 22-digit bound.');
  }
  const coverage =
    k === 0n && u === 0n ? 'NO_STOCK' : u === 0n ? 'COMPLETE' : k === 0n ? 'UNKNOWN' : 'PARTIAL';
  return Object.freeze({ valueSubminor: String(v), coverage });
}

// ---------------------------------------------------------------------------------------------
// Movement coverage matrix (mirrors private.cost_posting_policy and the registered writers).
// ---------------------------------------------------------------------------------------------

export type MovementType =
  | 'opening_balance'
  | 'receipt'
  | 'sale'
  | 'write_off'
  | 'count_adjustment'
  | 'correction_restore'
  | 'correction_replace'
  | 'refund_restore'
  | 'conversion_input'
  | 'conversion_output';

export interface MovementCoverageRow {
  readonly movementType: MovementType;
  readonly direction: 'inflow' | 'outflow' | 'signed';
  readonly operationTypes: readonly string[];
  readonly writers: readonly string[];
  readonly basis: string;
  /** Immutable record written with the entry, if any. */
  readonly companion: 'sale_snapshot' | 'amendment_snapshot' | 'conversion_loss' | null;
  /** Conditions under which the posting fails closed instead of inventing a cost. */
  readonly failsClosedWhen: readonly string[];
}

export const MOVEMENT_COVERAGE: readonly MovementCoverageRow[] = Object.freeze([
  {
    movementType: 'opening_balance',
    direction: 'inflow',
    operationTypes: ['inventory.opening_balance'],
    writers: ['public.inventory_opening_balance(jsonb)'],
    basis:
      'UNKNOWN for a version-1 opening (no cost input); a version-2 opening states its cost (inventory_opening_line_costs): known and known_zero are KNOWN at the stated total, unknown is UNKNOWN',
    companion: null,
    failsClosedWhen: ['position bound exceeded'],
  },
  {
    movementType: 'receipt',
    direction: 'inflow',
    operationTypes: ['purchase.receive', 'purchase.record_emergency', 'inventory.stock_receive'],
    writers: [
      'public.purchase_receive(jsonb)',
      'private.purchase_record_emergency_v1(jsonb)',
      'private.purchase_record_emergency_v2(jsonb)',
      'public.inventory_stock_receive(jsonb)',
    ],
    basis:
      'purchase_line_costs.line_cost_cents by cumulative share; UNKNOWN without a recorded line cost. A stock_in receipt (inventory.stock_receive) is costed from its own stock_receipt_line_costs fact: known and known_zero are KNOWN at the stated total, unknown is UNKNOWN',
    companion: null,
    failsClosedWhen: ['cumulative receipts exceed the purchase line', 'position bound exceeded'],
  },
  {
    movementType: 'sale',
    direction: 'outflow',
    operationTypes: ['sale.create'],
    writers: ['public.create_sale(jsonb)'],
    basis: 'pro-rata issue from the known and unknown pools',
    companion: 'sale_snapshot',
    failsClosedWhen: ['issue exceeds the position (CS001)'],
  },
  {
    movementType: 'write_off',
    direction: 'outflow',
    operationTypes: ['inventory.write_off'],
    writers: ['public.inventory_write_off(jsonb)'],
    basis: 'pro-rata issue, classified as a write-off loss (never sales COGS)',
    companion: null,
    failsClosedWhen: ['issue exceeds the position (CS001)'],
  },
  {
    movementType: 'count_adjustment',
    direction: 'signed',
    operationTypes: ['stock.reconciliation_decide'],
    writers: ['public.stock_reconciliation_decide(jsonb)'],
    basis: 'decrease: pro-rata issue from the pre-adjustment position; increase: UNKNOWN',
    companion: null,
    failsClosedWhen: ['decrease exceeds the position (CS001)'],
  },
  {
    movementType: 'correction_restore',
    direction: 'inflow',
    operationTypes: ['sale.correct'],
    writers: ['public.correct_sale(jsonb)'],
    basis: 'cumulative share of the original frozen snapshot; UNKNOWN for a pre-activation source',
    companion: 'amendment_snapshot',
    failsClosedWhen: ['cumulative restoration exceeds the source line (CR001)'],
  },
  {
    movementType: 'correction_replace',
    direction: 'outflow',
    operationTypes: ['sale.correct'],
    writers: ['public.correct_sale(jsonb)'],
    basis: 'pro-rata issue; frozen as the replacement snapshot',
    companion: 'amendment_snapshot',
    failsClosedWhen: ['issue exceeds the position (CS001)'],
  },
  {
    movementType: 'refund_restore',
    direction: 'inflow',
    operationTypes: ['sale.refund.finalize', 'sale.refund.authorize'],
    writers: ['private.sale_refund_complete(uuid,uuid,uuid,text)'],
    basis: 'cumulative share of the original frozen snapshot (returned_sellable only)',
    companion: 'amendment_snapshot',
    failsClosedWhen: ['cumulative restoration exceeds the source line (CR001)'],
  },
  {
    movementType: 'conversion_input',
    direction: 'outflow',
    operationTypes: ['inventory.convert'],
    writers: ['public.inventory_convert(jsonb)'],
    basis: 'pro-rata issue; declared loss split off as an explicit loss record',
    companion: 'conversion_loss',
    failsClosedWhen: ['issue exceeds the position (CS001)'],
  },
  {
    movementType: 'conversion_output',
    direction: 'inflow',
    operationTypes: ['inventory.convert'],
    writers: ['public.inventory_convert(jsonb)'],
    basis:
      'net input cost to a single output; several outputs only when no known cost must be split',
    companion: null,
    failsClosedWhen: [
      'known cost would be split between outputs (CV001)',
      'inputs of mixed coverage (CV001)',
      'every input unit declared lost (CV001)',
    ],
  },
] satisfies MovementCoverageRow[]);

export function coverageFor(movementType: MovementType): MovementCoverageRow {
  const row = MOVEMENT_COVERAGE.find((r) => r.movementType === movementType);
  if (!row) throw new RangeError(`No costing contract for movement type ${movementType}.`);
  return row;
}

// ---------------------------------------------------------------------------------------------
// Activation preflight model (mirrors private.cost_activation_preflight).
// ---------------------------------------------------------------------------------------------

export type ActivationPreflightCode =
  | 'RELEASE_NOT_APPROVED'
  | 'ALREADY_ACTIVATED'
  | 'UNSUPPORTED_CONTRACT_VERSION'
  | 'CAPTURE_TRIGGER_MISSING'
  | 'WRITER_CONTRACT_INCOMPLETE'
  | 'INVALID_DECLARATION'
  | 'DUPLICATE_DECLARATION'
  | 'NEGATIVE_HISTORICAL_STOCK'
  | 'HISTORICAL_STOCK_OUT_OF_BOUNDS'
  | 'UNDECLARED_HISTORICAL_STOCK'
  | 'DECLARATION_QUANTITY_MISMATCH'
  | 'DECLARATION_WITHOUT_STOCK';

export interface OpeningDeclaration {
  readonly productId: string;
  readonly expectedQuantityThousandths: string;
  readonly basis: 'known' | 'unknown';
  readonly valueMinor?: string;
  readonly evidence: string;
}

export interface ActivationPreflightInput {
  readonly releaseApproved: boolean;
  readonly alreadyActivated: boolean;
  readonly contractVersion: string;
  readonly captureTriggersInstalled: boolean;
  /** Movement types admitted by the schema and writers that insert movements. */
  readonly reachableMovementTypes: readonly string[];
  readonly unregisteredWriters: readonly string[];
  /** Authoritative stock per product, in milli-units (signed canonical strings). */
  readonly historicalStockMilli: Readonly<Record<string, string>>;
  readonly declarations: readonly OpeningDeclaration[];
}

/** Every code blocks activation; an empty result means activation may proceed. */
export function activationPreflight(
  input: ActivationPreflightInput,
): readonly ActivationPreflightCode[] {
  const out = new Set<ActivationPreflightCode>();
  if (!input.releaseApproved) out.add('RELEASE_NOT_APPROVED');
  if (input.alreadyActivated) out.add('ALREADY_ACTIVATED');
  if (input.contractVersion !== COST_POSTING_CONTRACT_VERSION)
    out.add('UNSUPPORTED_CONTRACT_VERSION');
  if (!input.captureTriggersInstalled) out.add('CAPTURE_TRIGGER_MISSING');
  const covered = new Set<string>(MOVEMENT_COVERAGE.map((r) => r.movementType));
  if (
    input.reachableMovementTypes.some((t) => !covered.has(t)) ||
    input.unregisteredWriters.length > 0
  )
    out.add('WRITER_CONTRACT_INCOMPLETE');
  const declared = new Map<string, OpeningDeclaration>();
  for (const d of input.declarations) {
    const valid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(d.productId) &&
      /^[1-9]\d{0,11}$/u.test(d.expectedQuantityThousandths) &&
      (d.basis === 'known') === (d.valueMinor !== undefined) &&
      (d.valueMinor === undefined || /^(?:0|[1-9]\d{0,10})$/u.test(d.valueMinor)) &&
      d.evidence.trim().length >= 1 &&
      d.evidence.trim().length <= 500;
    if (!valid) out.add('INVALID_DECLARATION');
    else if (declared.has(d.productId)) out.add('DUPLICATE_DECLARATION');
    else declared.set(d.productId, d);
  }
  for (const [productId, value] of Object.entries(input.historicalStockMilli)) {
    if (!/^-?(?:0|[1-9]\d*)$/u.test(value))
      throw new RangeError('Stock must be a canonical integer string.');
    const n = BigInt(value);
    if (n === 0n) continue;
    const d = declared.get(productId);
    if (n < 0n) out.add('NEGATIVE_HISTORICAL_STOCK');
    else if (n > MAX_POSITION_QUANTITY_MILLI) out.add('HISTORICAL_STOCK_OUT_OF_BOUNDS');
    else if (!d) out.add('UNDECLARED_HISTORICAL_STOCK');
    else if (BigInt(d.expectedQuantityThousandths) !== n) out.add('DECLARATION_QUANTITY_MISMATCH');
  }
  for (const productId of declared.keys()) {
    const stock = input.historicalStockMilli[productId];
    if (stock === undefined || BigInt(stock) <= 0n) out.add('DECLARATION_WITHOUT_STOCK');
  }
  return Object.freeze([...out]);
}

// ---------------------------------------------------------------------------------------------
// Lock hierarchy model.
// ---------------------------------------------------------------------------------------------

export type LockMode = 'key_share' | 'share' | 'update';
export interface LockStep {
  /** Resource class: operation, shop, session, document, product or gate. */
  readonly resource: string;
  readonly id: string;
  readonly mode: LockMode;
}

/**
 * Global class rank: operation claim → shop row → shop session → command documents → products
 * (ascending, exclusive on first access) → exclusive costing gate → release authorization row.
 */
const CLASS_RANK: Readonly<Record<string, number>> = {
  operation: 0,
  shop: 1,
  session: 2,
  document: 3,
  product: 4,
  gate: 5,
  authorization: 6,
};

const strength: Readonly<Record<LockMode, number>> = { key_share: 0, share: 1, update: 2 };
/** Row-lock conflict table restricted to the modes used here (KEY SHARE conflicts only with UPDATE). */
const conflicts = (a: LockMode, b: LockMode) => a === 'update' || b === 'update';
const stepKey = (s: LockStep) => `${s.resource}:${s.id}`;

/** Violations of the lock protocol in one transaction's acquisition sequence. */
export function lockProtocolViolations(plan: readonly LockStep[]): readonly string[] {
  const issues: string[] = [];
  const held = new Map<string, LockMode>();
  let lastRank = -1;
  let lastProduct = '';
  for (const s of plan) {
    const rank = CLASS_RANK[s.resource];
    if (rank === undefined) {
      issues.push(`unknown resource class ${s.resource}`);
      continue;
    }
    const k = stepKey(s);
    const prior = held.get(k);
    if (prior !== undefined && strength[s.mode] > strength[prior])
      issues.push(`lock upgrade ${prior}→${s.mode} on ${k}`);
    // Re-locking a resource this transaction already holds at least as strongly never waits.
    const relock = prior !== undefined && strength[prior] >= strength[s.mode];
    if (rank < lastRank && !relock) issues.push(`class order inversion at ${k}`);
    if (s.resource === 'product' && prior === undefined) {
      if (s.mode !== 'update') issues.push(`product ${s.id} not taken exclusively on first access`);
      if (lastProduct && s.id.toLowerCase() < lastProduct)
        issues.push(`product order inversion at ${s.id}`);
      lastProduct = s.id.toLowerCase();
    }
    if (prior === undefined || strength[s.mode] > strength[prior]) held.set(k, s.mode);
    lastRank = Math.max(lastRank, rank);
  }
  return issues;
}

/**
 * Pairwise potential deadlocks: two plans that acquire a common pair of resources in opposite
 * orders with conflicting modes on both, or that both upgrade a lock on the same resource.
 */
export function findLockCycles(plans: readonly (readonly LockStep[])[]): readonly string[] {
  const found = new Set<string>();
  const firstIndex = (p: readonly LockStep[], k: string) => p.findIndex((s) => stepKey(s) === k);
  const strongest = (p: readonly LockStep[], k: string): LockMode | undefined =>
    p
      .filter((s) => stepKey(s) === k)
      .reduce<
        LockMode | undefined
      >((m, s) => (m === undefined || strength[s.mode] > strength[m] ? s.mode : m), undefined);
  const upgrades = (p: readonly LockStep[], k: string) => {
    const modes = p.filter((s) => stepKey(s) === k).map((s) => strength[s.mode]);
    return modes.length > 1 && modes.some((m, i) => i > 0 && m > Math.max(...modes.slice(0, i)));
  };
  for (let i = 0; i < plans.length; i++) {
    for (let j = i + 1; j < plans.length; j++) {
      const a = plans[i]!;
      const b = plans[j]!;
      const keys = [...new Set(a.map(stepKey))];
      for (const x of keys) {
        for (const y of keys) {
          if (x === y || firstIndex(a, x) >= firstIndex(a, y)) continue;
          if (firstIndex(b, x) < 0 || firstIndex(b, y) < 0 || firstIndex(b, y) >= firstIndex(b, x))
            continue;
          if (
            conflicts(strongest(a, x)!, strongest(b, x)!) &&
            conflicts(strongest(a, y)!, strongest(b, y)!)
          )
            found.add(`inversion ${x} / ${y} between plans ${i} and ${j}`);
        }
        if (firstIndex(b, x) >= 0 && upgrades(a, x) && upgrades(b, x))
          found.add(`upgrade deadlock on ${x} between plans ${i} and ${j}`);
      }
    }
  }
  return Object.freeze([...found].sort());
}

/** Product lock steps in the protocol order: ascending ids, exclusive. */
export function productLockSteps(productIds: readonly string[]): readonly LockStep[] {
  return Object.freeze(
    [...new Set(productIds.map((p) => p.toLowerCase()))]
      .sort()
      .map((id) => ({ resource: 'product', id, mode: 'update' as const })),
  );
}

/**
 * Audited lock sequences of every cost-affecting writer after the Batch 1B amendments, plus the
 * activation procedure, for given session/product sets. Movement writers end with the posting's
 * no-op product re-lock and shared cost gate. Activation locks the active session, sorted products,
 * exclusive costing gate, and finally the release authorization row.
 */
export function writerLockPlan(
  writer:
    | 'sale.create.cash'
    | 'sale.create.card'
    | 'purchase.receive'
    | 'purchase.record_emergency.till'
    | 'purchase.record_emergency.non_till'
    | 'inventory.opening_balance'
    | 'inventory.write_off'
    | 'inventory.convert'
    | 'stock.reconciliation_decide'
    | 'sale.correct'
    | 'sale.refund.finalize'
    | 'costing.activate',
  shopId: string,
  sessionId: string,
  productIds: readonly string[],
  documentId = 'document',
): readonly LockStep[] {
  const products = productLockSteps(productIds);
  const tail: LockStep[] = [...products, { resource: 'gate', id: shopId, mode: 'share' }];
  const op: LockStep = { resource: 'operation', id: `${writer}:${documentId}`, mode: 'update' };
  switch (writer) {
    case 'sale.create.cash':
      return [op, { resource: 'session', id: sessionId, mode: 'update' }, ...tail];
    case 'sale.create.card':
    case 'purchase.record_emergency.non_till':
    case 'inventory.opening_balance':
    case 'inventory.write_off':
    case 'inventory.convert':
      return [op, { resource: 'session', id: sessionId, mode: 'share' }, ...tail];
    case 'purchase.record_emergency.till':
      return [op, { resource: 'session', id: sessionId, mode: 'update' }, ...tail];
    case 'purchase.receive':
      return [
        op,
        { resource: 'session', id: sessionId, mode: 'share' },
        { resource: 'document', id: `purchase_line:${documentId}`, mode: 'update' },
        ...tail,
      ];
    case 'stock.reconciliation_decide':
      return [
        op,
        { resource: 'shop', id: shopId, mode: 'share' },
        { resource: 'session', id: sessionId, mode: 'update' },
        ...tail,
      ];
    case 'sale.correct':
      return [
        op,
        { resource: 'session', id: sessionId, mode: 'update' },
        { resource: 'document', id: `sale:${documentId}`, mode: 'update' },
        ...tail,
      ];
    case 'sale.refund.finalize':
      return [
        op,
        { resource: 'shop', id: shopId, mode: 'share' },
        { resource: 'session', id: sessionId, mode: 'update' },
        { resource: 'document', id: `sale:${documentId}`, mode: 'update' },
        ...tail,
      ];
    case 'costing.activate':
      // SQL locks the active session FOR UPDATE, sorted products, the exclusive costing gate, then
      // the selected shop authorization row FOR UPDATE.
      return [
        op,
        { resource: 'session', id: sessionId, mode: 'update' },
        ...products,
        { resource: 'gate', id: shopId, mode: 'update' },
        { resource: 'authorization', id: shopId, mode: 'update' },
      ];
  }
}
