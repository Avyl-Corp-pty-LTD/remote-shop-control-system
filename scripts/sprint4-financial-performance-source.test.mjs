import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  APPROVED_FINANCIAL_READER_CATEGORY,
  APPROVED_SPRINT4_TARGET,
  APPROVED_SPRINT4_CLUSTER,
  PROHIBITED_TEST_CATEGORIES,
  buildSprint4IdentityAssertion,
} from './sprint4-test-target-identity.mjs';
import {
  buildFinancialReaderAclProofSql,
  buildFinancialReaderDeniedSql,
  validateFinancialReaderSqlOrigin,
  financialReaderExecutionSourceBinding,
  buildFinancialOracleAclProofSql,
  parseFinancialOracleAclProof,
  FINANCIAL_BASE_ORACLE_RELATIONS,
  buildFinancialReaderSql,
  buildRepeatedFinancialReaderSql,
  buildFinancialSourceOracleSql,
  assertFinancialReaderMatchesSourceOracle,
  FINANCIAL_ORACLE_RESULT_MARKER,
  FINANCIAL_READER_RESULT_MARKER,
  FINANCIAL_READER_TEST_CATEGORY,
  parseFinancialReaderAclProof,
  parseFinancialReaderDenialProof,
  parseFinancialReaderResult,
  parseRepeatedFinancialReaderResult,
  parseFinancialSourceOracle,
  validateFinancialReaderApproval,
} from './sprint4-financial-reader.run.mjs';
import { ownerFinancialPerformanceGoldenScenarios } from '../packages/sync-contracts/src/owner-financial-performance-golden.ts';
import {
  FINANCIAL_AUTH_FIXTURE_IDENTITIES,
  FIXTURE_SET_ID,
  financialFixtureIdentity,
  renderIdentityProvisionSql,
  renderFixturePlan,
} from './sprint4b-fixture-setup.run.mjs';

const migration = readFileSync(
  new URL(
    '../supabase/migrations/20261107010000_phase_2_sprint_4b_financial_performance.sql',
    import.meta.url,
  ),
  'utf8',
);
const contracts = readFileSync(
  new URL('../packages/sync-contracts/src/owner-financial-performance.ts', import.meta.url),
  'utf8',
);
const appReader = readFileSync(
  new URL('../apps/web/src/data/remote/owner-dashboard.ts', import.meta.url),
  'utf8',
);

function fixture(id) {
  if (id === 'repeated-reader-call') return fixture('cash-sale');
  const scenario = ownerFinancialPerformanceGoldenScenarios.find(
    ({ id: candidate }) => candidate === id,
  );
  const canonicalIds =
    scenario?.executionClass === 'CANONICAL_FIXTURE' ? financialFixtureIdentity(id) : null;
  const dateFields = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const dateValues = Object.fromEntries(dateFields.map(({ type, value }) => [type, value]));
  const today = `${dateValues.year}-${dateValues.month}-${dateValues.day}`;
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
  const base = {
    shopId: canonicalIds?.shop ?? 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8510',
    ownerUserId: canonicalIds?.owner ?? '25767178-70be-4927-a38f-e088c06b3afc',
    fromDate: today,
    toDateExclusive: tomorrow,
  };
  if (scenario?.executionClass === 'CANONICAL_FIXTURE') base.fixtureId = scenario.fixtureId;
  if (id === 'worker-authorization') {
    base.shopId = FINANCIAL_AUTH_FIXTURE_IDENTITIES.shopId;
    base.ownerUserId = FINANCIAL_AUTH_FIXTURE_IDENTITIES.ownerUserId;
    base.workerUserId = FINANCIAL_AUTH_FIXTURE_IDENTITIES.workerUserId;
  }
  if (id === 'revoked-owner') {
    base.shopId = FINANCIAL_AUTH_FIXTURE_IDENTITIES.shopId;
    base.ownerUserId = FINANCIAL_AUTH_FIXTURE_IDENTITIES.ownerUserId;
    base.revokedOwnerUserId = FINANCIAL_AUTH_FIXTURE_IDENTITIES.revokedOwnerUserId;
  }
  if (id === 'other-shop-isolation') {
    base.shopId = FINANCIAL_AUTH_FIXTURE_IDENTITIES.shopId;
    base.ownerUserId = FINANCIAL_AUTH_FIXTURE_IDENTITIES.ownerUserId;
    base.otherShopId = FINANCIAL_AUTH_FIXTURE_IDENTITIES.otherShopId;
    base.otherShopOwnerUserId = FINANCIAL_AUTH_FIXTURE_IDENTITIES.otherShopOwnerUserId;
  }
  return base;
}

function approvedFixtureSet() {
  return Object.fromEntries(
    ownerFinancialPerformanceGoldenScenarios
      .filter(
        ({ expected, id }) =>
          expected !== null ||
          [
            'worker-authorization',
            'revoked-owner',
            'other-shop-isolation',
            'repeated-reader-call',
          ].includes(id),
      )
      .map(({ id }) => [id, fixture(id)]),
  );
}

function trustedIdentityAssertion() {
  return buildSprint4IdentityAssertion({
    schemaVersion: 3,
    approval: 'approved',
    profile: APPROVED_SPRINT4_TARGET.profile,
    postgresVersion: APPROVED_SPRINT4_CLUSTER.postgresVersion,
    ...APPROVED_SPRINT4_TARGET,
    database: 'luna_s4_independent_ledger185_4b_rehearsal1',
    databaseOid: 17701,
    ledgerCount: APPROVED_SPRINT4_CLUSTER.ledgerCount + 1,
    ledgerHead: '20261107010000',
    disposableMarker:
      'RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:luna_s4_independent_ledger185_4b_rehearsal1',
    allowedTestCategories: [APPROVED_FINANCIAL_READER_CATEGORY],
    prohibitedTestCategories: [...PROHIBITED_TEST_CATEGORIES],
  });
}

test('base oracle ACL proof is authenticated, exact, and excludes private refund tables', () => {
  const sql = buildFinancialOracleAclProofSql(trustedIdentityAssertion());
  assert.match(sql, /has_table_privilege\('authenticated'/u);
  assert.doesNotMatch(sql, /private\.|sale_refund_completions/u);
  const relations = Object.fromEntries(
    FINANCIAL_BASE_ORACLE_RELATIONS.map((relation) => [relation, true]),
  );
  assert.equal(
    parseFinancialOracleAclProof(
      `LUNA_S4_FINANCIAL_ORACLE_ACL:${JSON.stringify({ role: 'authenticated', relations, refundOracleAllowed: false })}`,
    ).role,
    'authenticated',
  );
  for (const bad of [
    { role: 'anon', relations, refundOracleAllowed: false },
    {
      role: 'authenticated',
      relations: { ...relations, 'public.sales': false },
      refundOracleAllowed: false,
    },
    {
      role: 'authenticated',
      relations: { ...relations, 'private.sale_refund_completions': true },
      refundOracleAllowed: true,
    },
  ])
    assert.throws(() =>
      parseFinancialOracleAclProof(`LUNA_S4_FINANCIAL_ORACLE_ACL:${JSON.stringify(bad)}`),
    );
});

test('SQL origin guard accepts the fixed reader and rejects arbitrary or mutating SQL', () => {
  const fixtureValue = fixture('cash-sale');
  const identity = trustedIdentityAssertion();
  const manifest = {
    schemaVersion: 3,
    approval: 'approved',
    profile: APPROVED_SPRINT4_TARGET.profile,
    postgresVersion: APPROVED_SPRINT4_CLUSTER.postgresVersion,
    ...APPROVED_SPRINT4_TARGET,
    database: 'luna_s4_independent_ledger185_4b_rehearsal1',
    databaseOid: 17701,
    ledgerCount: 186,
    ledgerHead: '20261107010000',
    disposableMarker:
      'RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:luna_s4_independent_ledger185_4b_rehearsal1',
    allowedTestCategories: [APPROVED_FINANCIAL_READER_CATEGORY],
    prohibitedTestCategories: [...PROHIBITED_TEST_CATEGORIES],
  };
  assert.equal(
    validateFinancialReaderSqlOrigin(
      buildFinancialReaderSql(fixtureValue, { identityAssertion: identity }),
      manifest,
    ).kind,
    'reader',
  );
  const oracleSql = buildFinancialSourceOracleSql(fixtureValue, identity);
  assert.equal(validateFinancialReaderSqlOrigin(oracleSql, manifest).kind, 'source-oracle');
  assert.throws(
    () =>
      validateFinancialReaderSqlOrigin(
        oracleSql.replace('public.expenses', 'private.secret_expenses'),
        manifest,
      ),
    /relation allowlist/u,
  );
  for (const sql of [
    'SELECT 1',
    'BEGIN; SELECT pg_sleep(60); COMMIT;',
    `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='12s'; SET LOCAL lock_timeout='1s'; SELECT pg_catalog.pg_sleep(1); ROLLBACK;`,
    buildFinancialReaderSql(fixtureValue, { identityAssertion: identity }).replace(
      'ROLLBACK;',
      'COMMIT;',
    ),
    buildFinancialReaderSql(fixtureValue, { identityAssertion: identity }).replace(
      'SET LOCAL ROLE authenticated;',
      'SET ROLE postgres;',
    ),
    buildFinancialReaderSql(fixtureValue, { identityAssertion: identity }).replace(
      'public.owner_financial_performance_v1(',
      'private.unknown_reader(',
    ),
  ])
    assert.throws(() => validateFinancialReaderSqlOrigin(sql, manifest));
});

test('SQL reader is owner-only, stable, bounded, and composes accepted canonical readers', () => {
  assert.match(
    migration,
    /create function public\.owner_financial_performance_v1\([\s\S]*?language plpgsql stable security definer[\s\S]*?set search_path=''[\s\S]*?set statement_timeout='10s'/iu,
  );
  assert.match(migration, /perform private\.require_owner_dashboard\(p_shop_id\)/u);
  assert.match(migration, /public\.owner_report_sales_v1\(p_shop_id,'DAY',d\)/u);
  assert.match(migration, /private\.profitability_period_facts\(p_shop_id,'DAY',d\)/u);
  assert.match(migration, /public\.owner_report_credit_v1\(p_shop_id,'DAY',d\)/u);
  assert.match(migration, /p_to_date_exclusive - p_from_date > 366/u);
  assert.match(migration, /if session_count > 400/u);
  assert.match(migration, /statement_timestamp\(\)/u);
  assert.match(
    migration,
    /pg_get_functiondef\('public\.owner_financial_performance_v1\(uuid,date,date\)'::regprocedure\)/u,
  );
  assert.match(migration, /SPRINT4B_READER_DIGEST/u);
  assert.match(migration, /extensions\.digest\([\s\S]*?'sha256'/u);
});

test('migration pins the post-3F capability predecessor and remains portable across compatible targets', () => {
  assert.match(migration, /cac75e98ca517aee59f5526481737fde14b002ea04161fa7d3e7d138db6181b8/u);
  assert.doesNotMatch(
    migration,
    /90103d7400ef339e944fd1129130f46607c90d4ca72ebbbc2a075300bf8fbd8f/u,
  );
  assert.match(
    migration,
    /version='20261106220000' and name='phase_2_sprint_3f_refund_preview_product_kind_cast'/u,
  );
  assert.doesNotMatch(
    migration,
    /current_database\(\)|database_oid|databaseOid|<>'luna_s4_independent_ledger185_20261104'|<>16675|<>185|298647f492fd4e63a918e741a83434894b12ed42fe3072bcbfa00ff7e4cc387b/iu,
  );
  for (const assertion of [
    'assert_refund_consumer_registry',
    'assert_sprint13_2a_capabilities',
    'assert_sprint13_2b_capabilities',
    'assert_sprint13c_capabilities',
    'assert_closing_regime_capabilities',
  ])
    assert.match(migration, new RegExp(`select private\\.${assertion}\\(\\)`, 'u'));
});

test('revenue, cost, expense, digital, and loss rules are source traceable', () => {
  assert.match(migration, /private\.sale_refund_completions/u);
  assert.match(migration, /a\.amendment_kind='refund'/u);
  assert.match(migration, /physicalNetRecognizedSalesCents/u);
  assert.match(migration, /lineOriginalGrossCents/u);
  assert.match(migration, /Sale totals do not reconcile to accepted sale and correction lines/u);
  assert.match(migration, /Digital transaction value is original gross plus signed corrections/u);
  assert.match(migration, /public\.owner_expense_corrections/u);
  assert.match(migration, /correction_accounting_date >= p_from_date/u);
  assert.match(migration, /correctionAccountingDateAppliedOnce',true/u);
  assert.match(migration, /physicalCogs/u);
  assert.match(migration, /Inventory losses are separate from COGS/u);
  assert.doesNotMatch(
    migration,
    /\b(netProfit|totalShopProfit|operatingProfit|comprehensiveProfit)\b/iu,
  );
  assert.match(migration, /repaymentsAreRevenue',false/u);
  assert.match(migration, /cardRepaymentsCreateCashMovement',false/u);
  assert.match(migration, /credit_day->'reconciliation'->>'R4' = 'MISMATCH'/u);
  assert.match(migration, /creditRepaymentAvailability',credit_repayment_status/u);
  assert.match(migration, /physical_sales_reconciliation/u);
  assert.match(migration, /expense_date_mismatch_count/u);
  assert.match(migration, /revoke all on function public\.owner_financial_performance_v1/u);
  assert.match(
    migration,
    /grant execute on function public\.owner_financial_performance_v1[^;]+ to authenticated/u,
  );
  assert.match(migration, /sprint4b_financial_reader_acl_invalid/u);
});

test('contract preserves decimal-string money, nullable components, ZAR, and range validation', () => {
  assert.match(contracts, /z\.literal\(FINANCIAL_PERFORMANCE_CURRENCY\)/u);
  assert.match(contracts, /const cents = z\.string\(\)\.regex\(\/\^-\?\\d\+\$\//u);
  assert.match(contracts, /grossProfitCents: cents\.nullable\(\)/u);
  assert.match(contracts, /The period cannot exceed 366 calendar days/u);
  assert.match(contracts, /future business date/u);
});

test('application reader uses one RPC and stable typed error categories', () => {
  // The app reads owner_financial_performance_v2: v1 unchanged plus the covered-sales block (decision D6).
  assert.match(appReader, /owner_financial_performance_v2/u);
  assert.doesNotMatch(appReader, /owner_financial_performance_v1/u);
  assert.match(appReader, /NOT_AUTHORIZED/u);
  assert.match(appReader, /INVALID_PERIOD/u);
  assert.match(appReader, /TRANSIENT_READ_FAILURE/u);
  assert.match(appReader, /ownerFinancialPerformanceV2Schema\.parse/u);
});

test('restricted runner accepts only explicit Gate A approval and source scenario identities', () => {
  const approval = {
    category: FINANCIAL_READER_TEST_CATEGORY,
    gateAExecutionApproved: true,
    fixtureProvisioningApproved: true,
    approver: 'independent reviewer',
    approvalRecord: 'approved-4b-gate-a-record',
    sourceBinding: financialReaderExecutionSourceBinding(),
    fixtureSetId: FIXTURE_SET_ID,
    target: {
      ...APPROVED_SPRINT4_TARGET,
      database: 'luna_s4_independent_ledger185_4b_rehearsal1',
      databaseOid: APPROVED_SPRINT4_TARGET.databaseOid + 1,
      ledgerCount: APPROVED_SPRINT4_CLUSTER.ledgerCount + 1,
      ledgerHead: '20261107010000',
      disposableMarker:
        'RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:luna_s4_independent_ledger185_4b_rehearsal1',
    },
    fixtures: approvedFixtureSet(),
  };
  assert.equal(validateFinancialReaderApproval(approval), approval);
  assert.throws(
    () =>
      validateFinancialReaderApproval({
        ...approval,
        sourceBinding: { ...approval.sourceBinding, renderedFixtureSetupSha256: '0'.repeat(64) },
      }),
    /exact runner, migration, golden contract, fixture setup/u,
  );
  assert.throws(
    () => validateFinancialReaderApproval({ ...approval, gateAExecutionApproved: false }),
    /Gate A/u,
  );
  assert.throws(
    () =>
      validateFinancialReaderApproval({
        ...approval,
        target: { ...approval.target, database: 'protected_source' },
      }),
    /exact Sprint 4B rehearsal/u,
  );
  assert.throws(
    () =>
      validateFinancialReaderApproval({
        ...approval,
        fixtures: { ...approval.fixtures, injection: fixture('x') },
      }),
    /exact source-controlled scenario/u,
  );
  const missingIdentity = approvedFixtureSet();
  delete missingIdentity['cash-sale'];
  assert.throws(
    () => validateFinancialReaderApproval({ ...approval, fixtures: missingIdentity }),
    /exact source-controlled scenario/u,
  );
  assert.throws(
    () =>
      validateFinancialReaderApproval({
        ...approval,
        fixtures: {
          ...approval.fixtures,
          'cash-sale': { ...approval.fixtures['cash-sale'], fixtureId: 'forged' },
        },
      }),
    /identity differs/u,
  );
  assert.throws(
    () =>
      validateFinancialReaderApproval({
        ...approval,
        fixtures: {
          ...approval.fixtures,
          'worker-authorization': {
            ...approval.fixtures['worker-authorization'],
            workerUserId: 'f0c1a331-52da-48a9-9e0d-4ac4f81052aa',
          },
        },
      }),
    /authorization setup/u,
  );
  assert.throws(
    () =>
      validateFinancialReaderApproval({
        ...approval,
        fixtures: {
          ...approval.fixtures,
          'cash-sale': {
            ...approval.fixtures['cash-sale'],
            // Always beyond the current Johannesburg business date. A near-future
            // date here expired on 2026-11-09 and silently stopped testing refusal.
            fromDate: '2099-01-01',
            toDateExclusive: '2099-01-02',
          },
        },
      }),
    /fixture period is invalid/u,
  );
  assert.throws(() => renderFixturePlan('credit-r4-mismatch'), /not runnable/u);
});

test('runner templates are read-only, fixed-function, bounded, and reject unsafe parameters', () => {
  const sample = fixture('cash-sale');
  const assertion = trustedIdentityAssertion();
  const reportSql = buildFinancialReaderSql(sample, { identityAssertion: assertion });
  const denialSql = buildFinancialReaderDeniedSql(
    sample,
    fixture('worker-authorization').workerUserId,
    'WORKER',
    assertion,
  );
  const aclSql = buildFinancialReaderAclProofSql(assertion);
  for (const sql of [reportSql, denialSql, aclSql]) {
    assert.match(sql, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
    assert.match(sql, /lock_timeout/u);
    assert.doesNotMatch(sql, /\b(insert|update|delete|truncate|create role|alter system)\b/iu);
    assert.doesNotMatch(sql, /\bexecute\s+format\b/iu);
  }
  assert.match(reportSql, /public\.owner_financial_performance_v1/u);
  assert.match(reportSql, /luna_s4_independent_ledger185_4b_rehearsal1/u);
  assert.match(denialSql, /SET LOCAL ROLE authenticated/u);
  assert.match(denialSql, /request\.jwt\.claims/u);
  assert.doesNotMatch(denialSql, /RAISE NOTICE/u);
  assert.match(aclSql, /has_function_privilege\('service_role'/u);
  const repeatedSql = buildRepeatedFinancialReaderSql(sample, assertion);
  assert.match(repeatedSql, /jsonb_build_object\('first',public\.owner_financial_performance_v1/u);
  assert.match(repeatedSql, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.throws(
    () =>
      buildFinancialReaderSql(
        { ...sample, fromDate: "2026-11-01'; DROP TABLE sales; --" },
        { identityAssertion: assertion },
      ),
    /period is invalid/u,
  );
});

test('repeated-read proof requires typed equal reports for the same shop and period', () => {
  const period = fixture('cash-sale');
  const report = {
    contractVersion: 1,
    report: 'owner_financial_performance_v1',
    shopId: period.shopId,
    currency: 'ZAR',
    period: {
      from: period.fromDate,
      toExclusive: period.toDateExclusive,
      timezone: 'Africa/Johannesburg',
      status: 'SETTLED_HISTORICAL',
      revisability: 'SETTLED',
      sessionCount: 0,
    },
    asOf: '2026-11-04T10:00:00Z',
    cutoff: '2026-11-04T10:00:00Z',
    revenue: {
      physicalOriginalGrossCents: '0',
      signedCorrectionEffectsCents: '0',
      completedRefundPrincipalCents: '0',
      physicalNetRecognizedSalesCents: '0',
      digitalOriginalGrossCents: '0',
      digitalSignedCorrectionEffectsCents: '0',
      digitalCompletedRefundPrincipalCents: '0',
      digitalTransactionValueCents: '0',
      digitalDisclosure: 'separate',
    },
    physicalCogs: {
      availability: 'AVAILABLE',
      amountCents: '0',
      grossProfitCents: '0',
      grossProfitAvailability: 'AVAILABLE',
      costActivationChecked: true,
      costActivatedAt: '2026-11-01T10:00:00Z',
      requiredCostEventCount: 0,
      coveredCostEventCount: 0,
      missingCostEventCount: 0,
      missingCostReasons: [],
      reconciliation: 'PASS',
    },
    operatingExpenses: {
      availability: 'AVAILABLE',
      originalCents: '0',
      originalExpenseCount: 0,
      correctionDeltaCents: '0',
      correctionCount: 0,
      totalCents: '0',
      correctionReconciliation: 'PASS',
      sessionDateMismatchCount: 0,
      correctionAccountingDateAppliedOnce: true,
      purchaseTransportIsInPhysicalCogs: false,
    },
    inventoryLosses: {
      availability: 'AVAILABLE',
      writeOffCents: '0',
      negativeCountAdjustmentCents: '0',
      conversionLossCents: '0',
      unknownCostCount: 0,
      disclosure: 'separate',
    },
    collections: {
      availability: 'AVAILABLE',
      cashTenderEffectCents: '0',
      cardTenderEffectCents: '0',
      customerCreditTenderEffectCents: '0',
      tenderQuality: 'AVAILABLE',
      creditRepaymentsCollectedCents: '0',
      creditRepaymentAvailability: 'AVAILABLE',
      repaymentsAreRevenue: false,
      cardRepaymentsCreateCashMovement: false,
    },
    reconciliation: {
      sales: 'PASS',
      physicalSalesCrossCheck: 'PASS',
      expenseCorrections: 'PASS',
      profitability: 'PASS',
      credit: 'PASS',
      tenders: 'AVAILABLE',
      salesEvidence: {},
      profitabilityEvidence: {},
      creditEvidence: {},
    },
    completeness: {
      status: 'OK',
      physicalSales: 'AVAILABLE',
      physicalCogs: 'AVAILABLE',
      collections: 'AVAILABLE',
      creditRepayments: 'AVAILABLE',
      operatingExpenses: 'AVAILABLE',
      inventoryLosses: 'AVAILABLE',
      digitalSales: 'AVAILABLE',
    },
    provenance: [{ component: 'sales', source: 'source', contractVersion: 1, rule: 'accepted' }],
    limitations: [],
  };
  const pair = parseRepeatedFinancialReaderResult(
    `${FINANCIAL_READER_RESULT_MARKER}${JSON.stringify({ first: report, second: report })}`,
    period.shopId,
    period,
  );
  assert.deepEqual(pair.first, pair.second);
  assert.throws(
    () =>
      parseRepeatedFinancialReaderResult(
        `${FINANCIAL_READER_RESULT_MARKER}${JSON.stringify({ first: report, second: { ...report, shopId: '00000000-0000-4000-8000-000000000000' } })}`,
        period.shopId,
        period,
      ),
    /typed shop/u,
  );
});

test('reader result checks typed shop and period before exposing a report', () => {
  const period = fixture('cash-sale');
  const expected = {
    contractVersion: 1,
    report: 'owner_financial_performance_v1',
    shopId: period.shopId,
    currency: 'ZAR',
    period: {
      from: period.fromDate,
      toExclusive: period.toDateExclusive,
      timezone: 'Africa/Johannesburg',
      status: 'SETTLED_HISTORICAL',
      revisability: 'SETTLED',
      sessionCount: 0,
    },
    asOf: '2026-11-04T10:00:00Z',
    cutoff: '2026-11-04T10:00:00Z',
    revenue: {
      physicalOriginalGrossCents: '0',
      signedCorrectionEffectsCents: '0',
      completedRefundPrincipalCents: '0',
      physicalNetRecognizedSalesCents: '0',
      digitalOriginalGrossCents: '0',
      digitalSignedCorrectionEffectsCents: '0',
      digitalCompletedRefundPrincipalCents: '0',
      digitalTransactionValueCents: '0',
      digitalDisclosure: 'Digital transaction value is separate.',
    },
    physicalCogs: {
      availability: 'AVAILABLE',
      amountCents: '0',
      grossProfitCents: '0',
      grossProfitAvailability: 'AVAILABLE',
      costActivationChecked: true,
      costActivatedAt: '2026-11-01T10:00:00Z',
      requiredCostEventCount: 0,
      coveredCostEventCount: 0,
      missingCostEventCount: 0,
      missingCostReasons: [],
      reconciliation: 'PASS',
    },
    operatingExpenses: {
      availability: 'AVAILABLE',
      originalCents: '0',
      originalExpenseCount: 0,
      correctionDeltaCents: '0',
      correctionCount: 0,
      totalCents: '0',
      correctionReconciliation: 'PASS',
      sessionDateMismatchCount: 0,
      correctionAccountingDateAppliedOnce: true,
      purchaseTransportIsInPhysicalCogs: false,
    },
    inventoryLosses: {
      availability: 'AVAILABLE',
      writeOffCents: '0',
      negativeCountAdjustmentCents: '0',
      conversionLossCents: '0',
      unknownCostCount: 0,
      disclosure: 'Losses are separate from COGS.',
    },
    collections: {
      availability: 'AVAILABLE',
      cashTenderEffectCents: '0',
      cardTenderEffectCents: '0',
      customerCreditTenderEffectCents: '0',
      tenderQuality: 'AVAILABLE',
      creditRepaymentsCollectedCents: '0',
      creditRepaymentAvailability: 'AVAILABLE',
      repaymentsAreRevenue: false,
      cardRepaymentsCreateCashMovement: false,
    },
    reconciliation: {
      sales: 'PASS',
      physicalSalesCrossCheck: 'PASS',
      expenseCorrections: 'PASS',
      profitability: 'PASS',
      credit: 'PASS',
      tenders: 'AVAILABLE',
      salesEvidence: {},
      profitabilityEvidence: {},
      creditEvidence: {},
    },
    completeness: {
      status: 'OK',
      physicalSales: 'AVAILABLE',
      physicalCogs: 'AVAILABLE',
      collections: 'AVAILABLE',
      creditRepayments: 'AVAILABLE',
      operatingExpenses: 'AVAILABLE',
      inventoryLosses: 'AVAILABLE',
      digitalSales: 'AVAILABLE',
    },
    provenance: [
      {
        component: 'physicalSales',
        source: 'owner_report_sales_v1',
        contractVersion: 1,
        rule: 'accepted facts',
      },
    ],
    limitations: [],
  };
  assert.deepEqual(
    parseFinancialReaderResult(
      `${FINANCIAL_READER_RESULT_MARKER}${JSON.stringify(expected)}`,
      period.shopId,
      period,
    ),
    expected,
  );
  assert.throws(
    () =>
      parseFinancialReaderResult(
        `${FINANCIAL_READER_RESULT_MARKER}${JSON.stringify({ ...expected, shopId: '00000000-0000-4000-8000-000000000000' })}`,
        period.shopId,
        period,
      ),
    /does not match/u,
  );
});

test('catalog ACL proof requires authenticated access and rejects anon/service_role', () => {
  const proof = {
    signature: 'public.owner_financial_performance_v1(uuid,date,date)',
    authenticated: true,
    anon: false,
    service_role: false,
    securityDefiner: true,
    stable: true,
    searchPathPinned: true,
  };
  assert.deepEqual(
    parseFinancialReaderAclProof(`${FINANCIAL_READER_RESULT_MARKER}${JSON.stringify(proof)}`),
    proof,
  );
  assert.throws(
    () =>
      parseFinancialReaderAclProof(
        `${FINANCIAL_READER_RESULT_MARKER}${JSON.stringify({ ...proof, service_role: true })}`,
      ),
    /privilege boundary/u,
  );
});

test('denial proof accepts only expected authorization after actor and grant preconditions', () => {
  const sample = fixture('worker-authorization');
  const sql = buildFinancialReaderDeniedSql(
    sample,
    sample.workerUserId,
    'WORKER',
    trustedIdentityAssertion(),
  );
  assert.match(sql, /auth\.uid\(\) IS DISTINCT FROM/u);
  assert.match(sql, /has_function_privilege\('authenticated'/u);
  assert.match(sql, /shop_memberships/u);
  assert.match(sql, /set_config\('luna\.financial_reader\.denial_proof'/u);
  assert.equal(
    parseFinancialReaderDenialProof(
      `${FINANCIAL_READER_RESULT_MARKER}${JSON.stringify({
        state: '42501',
        message: 'not_authorized',
        actor: sample.workerUserId,
        requestedShop: sample.shopId,
        classification: 'WORKER',
        functionExecute: true,
      })}`,
      sample.workerUserId,
      sample.shopId,
      'WORKER',
    ).state,
    '42501',
  );
  assert.throws(
    () =>
      parseFinancialReaderDenialProof(
        `${FINANCIAL_READER_RESULT_MARKER}${JSON.stringify({
          state: '42501',
          actor: sample.workerUserId,
          requestedShop: sample.shopId,
          classification: 'WORKER',
          functionExecute: false,
        })}`,
        sample.workerUserId,
        sample.shopId,
        'WORKER',
      ),
    /intended Owner authorization/u,
  );
});

test('authorization fixtures provision the exact identities used by positive and negative controls', () => {
  const identitySql = renderIdentityProvisionSql('worker-authorization');
  assert.match(identitySql, new RegExp(FINANCIAL_AUTH_FIXTURE_IDENTITIES.ownerUserId, 'u'));
  assert.match(identitySql, new RegExp(FINANCIAL_AUTH_FIXTURE_IDENTITIES.workerUserId, 'u'));
  assert.match(identitySql, new RegExp(FINANCIAL_AUTH_FIXTURE_IDENTITIES.revokedOwnerUserId, 'u'));
  assert.match(
    identitySql,
    new RegExp(FINANCIAL_AUTH_FIXTURE_IDENTITIES.otherShopOwnerUserId, 'u'),
  );
  assert.match(identitySql, /'worker'/u);
  assert.match(identitySql, /statement_timestamp\(\)/u);
  assert.doesNotMatch(identitySql, /INSERT INTO public\.(sales|expenses|inventory_movements)/u);
});

test('source-table oracle is fixed, read-only, identity-pinned, and independent of financial readers', () => {
  const sample = fixture('cash-sale');
  const sql = buildFinancialSourceOracleSql(sample, trustedIdentityAssertion());
  assert.match(sql, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(sql, /public\.sales/u);
  assert.doesNotMatch(sql, /\bprivate\./u);
  assert.doesNotMatch(sql, /owner_expense_corrections/u);
  assert.match(sql, /baseOracleEligibility/u);
  assert.doesNotMatch(
    sql,
    /\b(owner_financial_performance_v1|owner_report_sales_v1|owner_report_profitability_v1|owner_report_credit_v1)\s*\(/u,
  );
  const oracle = parseFinancialSourceOracle(
    `${FINANCIAL_ORACLE_RESULT_MARKER}${JSON.stringify({
      physicalOriginalGrossCents: '1000',
      physicalSignedCorrectionsCents: '0',
      physicalCompletedRefundCents: '0',
      digitalOriginalGrossCents: '0',
      digitalSignedCorrectionsCents: '0',
      digitalCompletedRefundCents: '0',
      requiredCostEventCount: '0',
      coveredCostEventCount: '0',
      missingCostEventCount: '0',
      costingActivated: false,
      sessionCount: '1',
      openSessionCount: '1',
      physicalCogsCents: null,
      operatingExpenseOriginalCents: '0',
      operatingExpenseCorrectionDeltaCents: '0',
      expenseDateMismatchCount: '0',
      invalidExpenseCorrectionCount: '0',
      expenseCorrectionReconciliation: 'PASS',
      cashTenderEffectCents: '0',
      cardTenderEffectCents: '0',
      customerCreditTenderEffectCents: '0',
      creditRepaymentsCollectedCents: '0',
      inventoryWriteOffCents: null,
      inventoryNegativeAdjustmentCents: null,
      inventoryConversionLossCents: null,
      inventoryUnknownCostCount: null,
      baseOracleEligibility: { refundAmendments: '0', unsupportedAmendments: '0' },
    })}`,
  );
  assert.equal(
    assertFinancialReaderMatchesSourceOracle(
      {
        revenue: {
          physicalOriginalGrossCents: '1000',
          signedCorrectionEffectsCents: '0',
          completedRefundPrincipalCents: '0',
          physicalNetRecognizedSalesCents: '1000',
          digitalOriginalGrossCents: '0',
          digitalSignedCorrectionEffectsCents: '0',
          digitalCompletedRefundPrincipalCents: '0',
          digitalTransactionValueCents: '0',
        },
        physicalCogs: {
          amountCents: null,
          grossProfitCents: null,
          availability: 'UNKNOWN',
          grossProfitAvailability: 'PARTIAL',
        },
        operatingExpenses: {
          originalCents: '0',
          correctionDeltaCents: '0',
          totalCents: '0',
          sessionDateMismatchCount: 0,
        },
        collections: {
          cashTenderEffectCents: '0',
          cardTenderEffectCents: '0',
          customerCreditTenderEffectCents: '0',
          creditRepaymentsCollectedCents: '0',
        },
        inventoryLosses: {
          writeOffCents: null,
          negativeCountAdjustmentCents: null,
          conversionLossCents: null,
          unknownCostCount: null,
        },
      },
      oracle,
    ),
    true,
  );
});
