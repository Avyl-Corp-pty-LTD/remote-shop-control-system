/**
 * Reviewed numeric contracts for Sprint 4B. `CANONICAL_FIXTURE` cases are
 * provisionable only on the separately approved disposable rehearsal DB.
 * Other classifications deliberately carry no invented report values.
 */
export type GoldenExecutionClass = 'CANONICAL_FIXTURE' | 'SEPARATELY_GATED' | 'SOURCE_ONLY';

export interface OwnerFinancialPerformanceGoldenValues {
  readonly physicalOriginalGrossCents: string;
  readonly physicalSignedCorrectionEffectsCents: string;
  readonly physicalCompletedRefundPrincipalCents: string;
  readonly physicalNetRecognizedSalesCents: string;
  readonly physicalCogsAvailability:
    | 'AVAILABLE'
    | 'PARTIAL'
    | 'UNKNOWN'
    | 'UNAVAILABLE'
    | 'INTEGRITY_ERROR';
  readonly physicalCogsCents: string | null;
  readonly physicalGrossProfitAvailability:
    | 'AVAILABLE'
    | 'PARTIAL'
    | 'UNKNOWN'
    | 'UNAVAILABLE'
    | 'INTEGRITY_ERROR';
  readonly physicalGrossProfitCents: string | null;
  readonly operatingExpenseOriginalCents: string;
  readonly operatingExpenseCorrectionDeltaCents: string;
  readonly operatingExpenseTotalCents: string;
  readonly inventoryWriteOffCents: string | null;
  readonly inventoryNegativeAdjustmentCents: string | null;
  readonly inventoryConversionLossCents: string | null;
  readonly inventoryUnknownCostCount: number | null;
  readonly digitalOriginalGrossCents: string;
  readonly digitalSignedCorrectionEffectsCents: string;
  readonly digitalCompletedRefundPrincipalCents: string;
  readonly digitalTransactionValueCents: string;
  readonly cashTenderEffectCents: string;
  readonly cardTenderEffectCents: string;
  readonly customerCreditTenderEffectCents: string;
  readonly creditRepaymentsCollectedCents: string;
  readonly reconciliation: {
    readonly sales: 'PASS' | 'INCOMPLETE' | 'UNAVAILABLE' | 'MISMATCH';
    readonly physicalSalesCrossCheck: 'PASS' | 'MISMATCH';
    readonly expenseCorrections: 'PASS' | 'INCOMPLETE' | 'MISMATCH';
    readonly profitability: 'PASS' | 'INCOMPLETE' | 'MISMATCH';
    readonly credit: 'PASS' | 'INCOMPLETE' | 'UNAVAILABLE' | 'MISMATCH';
    readonly tenders: 'AVAILABLE' | 'PARTIAL' | 'INTEGRITY_ERROR';
  };
  readonly completeness: 'OK' | 'PARTIAL' | 'INCOMPLETE' | 'NEEDS_ATTENTION' | 'UNAVAILABLE';
  readonly componentCompleteness: {
    readonly physicalSales: 'AVAILABLE' | 'PARTIAL' | 'INTEGRITY_ERROR';
    readonly physicalCogs: 'AVAILABLE' | 'PARTIAL' | 'UNKNOWN' | 'UNAVAILABLE' | 'INTEGRITY_ERROR';
    readonly operatingExpenses: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE' | 'INTEGRITY_ERROR';
    readonly collections: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE' | 'INTEGRITY_ERROR';
    readonly creditRepayments: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE' | 'INTEGRITY_ERROR';
    readonly inventoryLosses: 'AVAILABLE' | 'PARTIAL' | 'UNKNOWN' | 'UNAVAILABLE';
    readonly digitalSales: 'AVAILABLE' | 'PARTIAL' | 'INTEGRITY_ERROR';
  };
}

export interface OwnerFinancialPerformanceGoldenScenario {
  readonly id: string;
  readonly executionClass: GoldenExecutionClass;
  readonly fixtureId: string | null;
  readonly sourceProvenance: readonly string[];
  readonly canonicalOperations: readonly string[];
  readonly limitation: string | null;
  readonly expected: OwnerFinancialPerformanceGoldenValues | null;
}

const numeric = (
  patch: Partial<OwnerFinancialPerformanceGoldenValues> = {},
): OwnerFinancialPerformanceGoldenValues => ({
  physicalOriginalGrossCents: '0',
  physicalSignedCorrectionEffectsCents: '0',
  physicalCompletedRefundPrincipalCents: '0',
  physicalNetRecognizedSalesCents: '0',
  physicalCogsAvailability: 'UNKNOWN',
  // No fixture silently assumes cost activation or manufactured costs.
  physicalCogsCents: null,
  physicalGrossProfitAvailability: 'UNKNOWN',
  physicalGrossProfitCents: null,
  operatingExpenseOriginalCents: '0',
  operatingExpenseCorrectionDeltaCents: '0',
  operatingExpenseTotalCents: '0',
  inventoryWriteOffCents: null,
  inventoryNegativeAdjustmentCents: null,
  inventoryConversionLossCents: null,
  inventoryUnknownCostCount: null,
  digitalOriginalGrossCents: '0',
  digitalSignedCorrectionEffectsCents: '0',
  digitalCompletedRefundPrincipalCents: '0',
  digitalTransactionValueCents: '0',
  cashTenderEffectCents: '0',
  cardTenderEffectCents: '0',
  customerCreditTenderEffectCents: '0',
  creditRepaymentsCollectedCents: '0',
  reconciliation: {
    sales: 'PASS',
    physicalSalesCrossCheck: 'PASS',
    expenseCorrections: 'PASS',
    profitability: 'PASS',
    credit: 'PASS',
    tenders: 'AVAILABLE',
  },
  completeness: 'PARTIAL',
  componentCompleteness: {
    physicalSales: 'AVAILABLE',
    physicalCogs: 'UNKNOWN',
    operatingExpenses: 'AVAILABLE',
    collections: 'AVAILABLE',
    creditRepayments: 'UNAVAILABLE',
    inventoryLosses: 'UNKNOWN',
    digitalSales: 'AVAILABLE',
  },
  ...patch,
});

const canonical = (
  id: string,
  sourceProvenance: readonly string[],
  canonicalOperations: readonly string[],
  expected: OwnerFinancialPerformanceGoldenValues,
  fixtureId = `s4b-${id}`,
): OwnerFinancialPerformanceGoldenScenario => ({
  id,
  executionClass: 'CANONICAL_FIXTURE',
  fixtureId,
  sourceProvenance,
  canonicalOperations,
  limitation: null,
  expected,
});

const separatelyGated = (
  id: string,
  sourceProvenance: readonly string[],
  limitation: string,
): OwnerFinancialPerformanceGoldenScenario => ({
  id,
  executionClass: 'SEPARATELY_GATED',
  fixtureId: null,
  sourceProvenance,
  canonicalOperations: [],
  limitation,
  expected: null,
});

const sourceOnly = (
  id: string,
  sourceProvenance: readonly string[],
  limitation: string,
): OwnerFinancialPerformanceGoldenScenario => ({
  id,
  executionClass: 'SOURCE_ONLY',
  fixtureId: null,
  sourceProvenance,
  canonicalOperations: [],
  limitation,
  expected: null,
});

const saleSources = ['public.sales', 'public.sale_lines', 'public.sale_payments'] as const;
const refundSources = [
  'public.sale_amendments',
  'public.sale_amendment_lines',
  'private.sale_refund_completions',
] as const;
const expenseSources = [
  'public.expenses',
  'public.expense_categories',
  'public.operations',
] as const;

export const ownerFinancialPerformanceGoldenScenarios: readonly OwnerFinancialPerformanceGoldenScenario[] =
  [
    canonical(
      'cash-sale',
      saleSources,
      [
        'create_product(physical)',
        'open_shop_session',
        'activate_shop_session',
        'create_sale(cash=1000)',
      ],
      numeric({
        physicalOriginalGrossCents: '1000',
        physicalNetRecognizedSalesCents: '1000',
        cashTenderEffectCents: '1000',
        physicalGrossProfitAvailability: 'PARTIAL',
        componentCompleteness: {
          physicalSales: 'PARTIAL',
          physicalCogs: 'UNKNOWN',
          operatingExpenses: 'AVAILABLE',
          collections: 'PARTIAL',
          creditRepayments: 'PARTIAL',
          inventoryLosses: 'UNKNOWN',
          digitalSales: 'PARTIAL',
        },
        reconciliation: {
          sales: 'INCOMPLETE',
          physicalSalesCrossCheck: 'PASS',
          expenseCorrections: 'PASS',
          profitability: 'PASS',
          credit: 'INCOMPLETE',
          tenders: 'PARTIAL',
        },
        completeness: 'INCOMPLETE',
      }),
    ),
    canonical(
      'card-sale',
      saleSources,
      [
        'create_product(physical)',
        'open_shop_session',
        'activate_shop_session',
        'create_sale(card=1250, terminalApproved=true)',
      ],
      numeric({
        physicalOriginalGrossCents: '1250',
        physicalNetRecognizedSalesCents: '1250',
        cardTenderEffectCents: '1250',
        physicalGrossProfitAvailability: 'PARTIAL',
        componentCompleteness: {
          physicalSales: 'PARTIAL',
          physicalCogs: 'UNKNOWN',
          operatingExpenses: 'AVAILABLE',
          collections: 'PARTIAL',
          creditRepayments: 'PARTIAL',
          inventoryLosses: 'UNKNOWN',
          digitalSales: 'PARTIAL',
        },
        reconciliation: {
          sales: 'INCOMPLETE',
          physicalSalesCrossCheck: 'PASS',
          expenseCorrections: 'PASS',
          profitability: 'PASS',
          credit: 'INCOMPLETE',
          tenders: 'PARTIAL',
        },
        completeness: 'INCOMPLETE',
      }),
    ),
    separatelyGated(
      'customer-credit-sale',
      ['public.sales', 'public.sale_lines', 'public.credit_obligations'],
      'Requires customer registration, credit policy, and the accepted V3 reservation protocol.',
    ),
    separatelyGated(
      'credit-repayment',
      ['public.credit_repayments', 'public.credit_repayment_allocations', 'owner_report_credit_v1'],
      'Requires a canonical credit obligation followed by a reconciled repayment.',
    ),
    separatelyGated(
      'completed-refund',
      refundSources,
      'Requires canonical refund authorization, accepted payout evidence, and completion finalization.',
    ),
    separatelyGated(
      'pending-refund',
      ['public.sale_amendments', 'private.sale_refund_attempts'],
      'Pending attempt requires a controlled processor-evidence lifecycle fixture.',
    ),
    separatelyGated(
      'later-period-completed-refund',
      refundSources,
      'Canonical session opening assigns today; historical later-period event needs an accepted deterministic clock fixture.',
    ),
    separatelyGated(
      'refund-with-restock',
      refundSources,
      'Refund restock is supported only where the canonical completion path posts its accepted restoration event.',
    ),
    separatelyGated(
      'refund-without-restock',
      refundSources,
      'Requires separately reviewed refund disposition lifecycle evidence.',
    ),
    canonical(
      'digital-service-sale',
      ['public.sales', 'public.sale_lines.product_kind'],
      [
        'create_product(digital_service)',
        'open_shop_session',
        'activate_shop_session',
        'record_digital_sale(800)',
      ],
      numeric({
        digitalOriginalGrossCents: '800',
        digitalTransactionValueCents: '800',
        cashTenderEffectCents: '800',
        physicalGrossProfitAvailability: 'PARTIAL',
        componentCompleteness: {
          physicalSales: 'PARTIAL',
          physicalCogs: 'UNKNOWN',
          operatingExpenses: 'AVAILABLE',
          collections: 'PARTIAL',
          creditRepayments: 'PARTIAL',
          inventoryLosses: 'UNKNOWN',
          digitalSales: 'PARTIAL',
        },
        reconciliation: {
          sales: 'INCOMPLETE',
          physicalSalesCrossCheck: 'PASS',
          expenseCorrections: 'PASS',
          profitability: 'PASS',
          credit: 'INCOMPLETE',
          tenders: 'PARTIAL',
        },
        completeness: 'INCOMPLETE',
      }),
    ),
    separatelyGated(
      'digital-refund',
      refundSources,
      'Digital refund completion must be confirmed from the canonical refund writer and product-kind policy.',
    ),
    separatelyGated(
      'digital-correction',
      ['public.sale_amendments', 'public.sale_amendment_lines'],
      'Requires a correction writer fixture that preserves digital product-kind provenance.',
    ),
    separatelyGated(
      'mixed-physical-digital-sale',
      saleSources,
      'Accepted APIs route digital sales separately; mixed product-kind sale acceptance needs source confirmation.',
    ),
    separatelyGated(
      'sale-correction',
      ['public.sale_amendments', 'public.sale_amendment_lines'],
      'Requires stock-effect acknowledgement and canonical corrected sale revision.',
    ),
    canonical(
      'unknown-cogs',
      ['public.inventory_movements', 'private.inventory_cost_entries'],
      ['create physical sale without cost activation'],
      numeric({
        physicalOriginalGrossCents: '1000',
        physicalNetRecognizedSalesCents: '1000',
        cashTenderEffectCents: '1000',
        physicalGrossProfitAvailability: 'PARTIAL',
        componentCompleteness: {
          physicalSales: 'PARTIAL',
          physicalCogs: 'UNKNOWN',
          operatingExpenses: 'AVAILABLE',
          collections: 'PARTIAL',
          creditRepayments: 'PARTIAL',
          inventoryLosses: 'UNKNOWN',
          digitalSales: 'PARTIAL',
        },
        reconciliation: {
          sales: 'INCOMPLETE',
          physicalSalesCrossCheck: 'PASS',
          expenseCorrections: 'PASS',
          profitability: 'PASS',
          credit: 'INCOMPLETE',
          tenders: 'PARTIAL',
        },
        completeness: 'INCOMPLETE',
      }),
    ),
    separatelyGated(
      'cost-activation-boundary',
      [
        'public.inventory_movements',
        'private.inventory_costing_activations',
        'private.inventory_cost_entries',
      ],
      'Exact activation time and movement coverage require the accepted costing declaration/activation workflow.',
    ),
    separatelyGated(
      'partial-cost-coverage',
      ['public.inventory_movements', 'private.inventory_cost_entries'],
      'Accepted writer does not guarantee a one-of-two cost coverage state without reviewed cost declaration fixtures.',
    ),
    canonical(
      'session-expense',
      expenseSources,
      [
        'open_shop_session',
        'activate_shop_session',
        'owner_record_operating_expense_v1(amount=250, category=rent)',
      ],
      numeric({
        operatingExpenseOriginalCents: '250',
        operatingExpenseTotalCents: '250',
        physicalGrossProfitAvailability: 'PARTIAL',
        componentCompleteness: {
          physicalSales: 'PARTIAL',
          physicalCogs: 'UNKNOWN',
          operatingExpenses: 'AVAILABLE',
          collections: 'PARTIAL',
          creditRepayments: 'PARTIAL',
          inventoryLosses: 'UNKNOWN',
          digitalSales: 'PARTIAL',
        },
        reconciliation: {
          sales: 'INCOMPLETE',
          physicalSalesCrossCheck: 'PASS',
          expenseCorrections: 'PASS',
          profitability: 'PASS',
          credit: 'INCOMPLETE',
          tenders: 'PARTIAL',
        },
        completeness: 'INCOMPLETE',
      }),
    ),
    canonical(
      'off-session-expense',
      expenseSources,
      ['owner_record_off_session_expense_v1(amount=175, category=utilities)'],
      numeric({
        operatingExpenseOriginalCents: '175',
        operatingExpenseTotalCents: '175',
      }),
    ),
    canonical(
      'no-session-period',
      expenseSources,
      ['owner_record_off_session_expense_v1(amount=175, category=utilities)'],
      numeric({
        operatingExpenseOriginalCents: '175',
        operatingExpenseTotalCents: '175',
      }),
    ),
    separatelyGated(
      'prior-period-expense-correction',
      ['public.owner_expense_corrections', 'public.expenses'],
      'Correction accounting date is assigned by the canonical writer; prior-period placement needs a deterministic accepted clock.',
    ),
    separatelyGated(
      'expense-correction',
      ['public.owner_expense_corrections', 'public.expenses'],
      'Append-only correction writer is canonical; numeric correction scenario is gated pending stable accounting-date fixture.',
    ),
    canonical(
      'purchase-transport',
      expenseSources,
      ['owner_record_off_session_expense_v1(amount=120, category=purchase_transport)'],
      numeric({
        operatingExpenseOriginalCents: '120',
        operatingExpenseTotalCents: '120',
      }),
    ),
    separatelyGated(
      'inventory-write-off',
      [
        'public.inventory_movements',
        'private.inventory_cost_entries',
        'private.inventory_cost_conversion_losses',
      ],
      'No accepted canonical write-off scenario has independently reviewed exact movement cost facts.',
    ),
    separatelyGated(
      'negative-count-adjustment',
      ['public.inventory_movements', 'private.inventory_cost_entries'],
      'Requires accepted count-adjustment and cost activation fixture.',
    ),
    separatelyGated(
      'cross-midnight-session',
      ['public.shop_sessions.business_date', 'owner_report_period_v1'],
      'Current canonical session opening uses server business date and does not accept historical timestamp override.',
    ),
    separatelyGated(
      'open-session',
      ['public.shop_sessions'],
      'Needs a safely isolated open-session lifecycle fixture; same-day output is revisable.',
    ),
    separatelyGated(
      'two-shops-one-period',
      ['public.shop_sessions', 'public.sales', 'shop-qualified source joins'],
      'Requires two complete canonical identity and sale fixture families.',
    ),
    separatelyGated(
      'other-shop-isolation',
      ['private.require_owner_dashboard'],
      'Identity rows are source-controlled, but actor-bound denial plus positive-control PostgreSQL proofs still require the approved reader execution gate.',
    ),
    separatelyGated(
      'worker-authorization',
      ['private.require_owner_dashboard'],
      'Identity rows are source-controlled, but actor-bound denial plus positive-control PostgreSQL proofs still require the approved reader execution gate.',
    ),
    separatelyGated(
      'revoked-owner',
      ['private.require_owner_dashboard'],
      'Identity rows are source-controlled, but actor-bound denial plus positive-control PostgreSQL proofs still require the approved reader execution gate.',
    ),
    sourceOnly(
      '366-day-range',
      ['owner_financial_performance_v1'],
      'Period validator and SQL boundary test; no monetary fixture required.',
    ),
    sourceOnly(
      '367-day-rejected',
      ['owner_financial_performance_v1'],
      'Period validator and SQL boundary test; no monetary fixture required.',
    ),
    sourceOnly(
      '400-session-limit',
      ['public.shop_sessions', 'owner_financial_performance_v1'],
      'Requires bounded load fixture on approved clone.',
    ),
    sourceOnly(
      '401-session-rejected',
      ['public.shop_sessions', 'owner_financial_performance_v1'],
      'Requires bounded load fixture on approved clone.',
    ),
    sourceOnly(
      'johannesburg-midnight',
      ['statement_timestamp()', 'Africa/Johannesburg'],
      'Requires a controlled session clock boundary.',
    ),
    sourceOnly(
      'today-versus-tomorrow',
      ['statement_timestamp()', 'owner_financial_performance_v1'],
      'Today is live; tomorrow must be rejected by the date guard.',
    ),
    separatelyGated(
      'multi-day-aggregation',
      ['owner_report_sales_v1', 'private.profitability_period_facts', 'owner_report_credit_v1'],
      'Requires at least two canonical business dates, which cannot be deterministically opened in one setup run.',
    ),
    sourceOnly(
      'credit-r4-mismatch',
      ['owner_report_credit_v1.reconciliation.R4'],
      'Canonical writers cannot create corrupt reconciliation facts.',
    ),
    sourceOnly(
      'sales-reconciliation-failure',
      ['owner_report_sales_v1', 'accepted sale facts'],
      'Canonical writers cannot create a source-total mismatch.',
    ),
    separatelyGated(
      'inventory-loss',
      ['public.inventory_movements', 'private.inventory_cost_entries'],
      'Write-off and negative adjustment costs require accepted exact movement-cost fixtures.',
    ),
    sourceOnly(
      'period-cutoff-boundary',
      ['public.shop_sessions.business_date', 'statement_timestamp()'],
      'Half-open business-date boundary is verified with fixed SQL boundary tests.',
    ),
    sourceOnly(
      'live-versus-settled',
      ['statement_timestamp()', 'public.shop_sessions.state'],
      'Historical/live classification requires database snapshot verification.',
    ),
    sourceOnly(
      'failed-reconciliation',
      ['owner_report_sales_v1', 'owner_report_credit_v1'],
      'Corrupt reconciliation facts remain source-only unless an isolated negative-test pathway is approved.',
    ),
    sourceOnly(
      'repeated-reader-call',
      ['owner_financial_performance_v1'],
      'Executed by the bounded reader runner once numerical fixtures are approved.',
    ),
  ] as const;

export const ownerFinancialPerformanceGoldenById = new Map(
  ownerFinancialPerformanceGoldenScenarios.map((scenario) => [scenario.id, scenario]),
);

/**
 * Financial acceptance target for known physical COGS. This is intentionally a
 * contract target, not a runnable fixture until the Sprint 1C session, checkpoint,
 * declaration-revision, shop authorization, and activation lifecycle is encoded.
 */
export const knownCostGrossProfitAcceptanceTarget = Object.freeze({
  status: 'SEPARATELY_GATED' as const,
  sourceProvenance: [
    'public.inventory_opening_balance(jsonb)',
    'public.inventory_costing_declaration_save_v1(jsonb)',
    'public.inventory_costing_checkpoint_attest(jsonb)',
    'public.inventory_costing_activate(jsonb)',
    'public.create_sale(jsonb)',
    'public.owner_report_profitability_v1(uuid,text,date)',
  ],
  startingQuantityThousandths: '10000',
  declaredOpeningValueCents: '6000',
  unitCostCents: '600',
  quantitySoldThousandths: '1000',
  salePrincipalCents: '1000',
  expectedPhysicalNetSalesCents: '1000',
  expectedPhysicalCogsCents: '600',
  expectedPhysicalGrossProfitCents: '400',
  limitation:
    'Requires the accepted closed-session checkpoint, active Owner session, current declaration revision, approved shop authorization, and canonical costing activation. No direct movement-cost inserts are permitted.',
});
