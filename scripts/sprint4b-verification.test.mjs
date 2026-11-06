import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ownerFinancialPerformanceGoldenScenarios as scenarios,
  knownCostGrossProfitAcceptanceTarget,
} from '../packages/sync-contracts/src/owner-financial-performance-golden.ts';
import {
  assertFixturePhaseNotPreviouslyAttempted,
  buildFixtureDatabaseIdentitySql,
  buildFixturePhaseSql,
  assertFixturePhaseSqlStructure,
  executeFixtureSqlGuarded,
  buildFixtureFactsSql,
  expectedFixtureRowEffects,
  fixtureFailureStatus,
  fixtureApprovalExpectations,
  validateFixtureApplyRequest,
  validateFixtureBeforeFacts,
} from './sprint4b-fixture-setup.run.mjs';
import {
  assertBaselineInvariant,
  parseDockerMemAvailable,
  partialCreationState,
  validateDockerMemoryHeadroom,
} from './sprint4b-rehearsal-create.run.mjs';
import {
  APPROVED_MIGRATION_SHA256,
  APPROVED_ADMINISTRATIVE_EXECUTOR,
  EXPECTED_MIGRATION_VERSION,
  SPRINT4B_DATABASE,
  SPRINT4B_MARKER,
  SPRINT4B_MIGRATION,
  buildCatalogEvidenceSql,
  buildAtomicMigrationSql,
  migrationExecutionSourceBinding,
  classifyApplyFailure,
  runRehearsalApply,
  validateRehearsalApplyPackage,
  verifyRecoveryArtifact,
  buildDisposableRecloneRecoveryPlan,
} from './sprint4b-migration-rehearsal.run.mjs';
import {
  assertFinancialGoldenThreeWay,
  assertFinancialReaderMatchesSourceOracle,
  appendFinancialReaderEvidence,
  buildFinancialReaderEvidenceRecord,
  parseFinancialSourceOracle,
  FINANCIAL_ORACLE_RESULT_MARKER,
} from './sprint4-financial-reader.run.mjs';
import {
  APPROVED_FINANCIAL_READER_CATEGORY,
  APPROVED_SPRINT4_CLUSTER,
  APPROVED_SPRINT4_TARGET,
  PROHIBITED_TEST_CATEGORIES,
  buildSprint4IdentityAssertion,
} from './sprint4-test-target-identity.mjs';
import {
  renderCanonicalEventsSql,
  renderFixturePlan,
  renderIdentityProvisionSql,
  FINANCIAL_AUTH_FIXTURE_IDENTITIES,
  AUTHORIZATION_FIXTURE_SCENARIO_ID,
  financialFixtureIdentity,
} from './sprint4b-fixture-setup.run.mjs';
import {
  buildClonePreflightSql,
  cloneCommandPlan,
  createRehearsalDatabase,
  validateClonePreflight,
  validateTrustedCloneAuthentication,
  validateCreateApproval,
  REHEARSAL_CREATE_APPROVAL_KIND,
  rehearsalCreationSourceBinding,
} from './sprint4b-rehearsal-create.run.mjs';
import {
  PERFORMANCE_SPEC,
  performancePeriod,
  buildPerformanceQuery,
} from './sprint4b-performance.run.mjs';

const migration = readFileSync(SPRINT4B_MIGRATION, 'utf8');
const digits = (value) => /^-?\d+$/u.test(value);
const artifactDir = mkdtempSync(join(tmpdir(), 'sprint4b-recovery-test-'));
test.after(() => rmSync(artifactDir, { recursive: true, force: true }));

test('known-cost financial acceptance target is numerically exact and remains separately gated', () => {
  assert.equal(knownCostGrossProfitAcceptanceTarget.status, 'SEPARATELY_GATED');
  assert.equal(knownCostGrossProfitAcceptanceTarget.startingQuantityThousandths, '10000');
  assert.equal(knownCostGrossProfitAcceptanceTarget.unitCostCents, '600');
  assert.equal(knownCostGrossProfitAcceptanceTarget.salePrincipalCents, '1000');
  assert.equal(knownCostGrossProfitAcceptanceTarget.expectedPhysicalCogsCents, '600');
  assert.equal(knownCostGrossProfitAcceptanceTarget.expectedPhysicalGrossProfitCents, '400');
  assert.ok(
    knownCostGrossProfitAcceptanceTarget.sourceProvenance.includes(
      'public.inventory_costing_activate(jsonb)',
    ),
  );
  assert.match(knownCostGrossProfitAcceptanceTarget.limitation, /current declaration revision/u);
});

test('golden suite retains the 23 original cases and adds the requested coverage', () => {
  const ids = scenarios.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length, 'scenario identifiers are unique');
  assert.ok(ids.length >= 40);
  for (const required of [
    'cash-sale',
    'card-sale',
    'customer-credit-sale',
    'credit-repayment',
    'completed-refund',
    'pending-refund',
    'later-period-completed-refund',
    'refund-with-restock',
    'refund-without-restock',
    'digital-service-sale',
    'digital-refund',
    'digital-correction',
    'mixed-physical-digital-sale',
    'sale-correction',
    'unknown-cogs',
    'cost-activation-boundary',
    'partial-cost-coverage',
    'session-expense',
    'off-session-expense',
    'no-session-period',
    'prior-period-expense-correction',
    'purchase-transport',
    'inventory-write-off',
    'negative-count-adjustment',
    'cross-midnight-session',
    'open-session',
    'two-shops-one-period',
    'other-shop-isolation',
    'worker-authorization',
    'revoked-owner',
    '366-day-range',
    '367-day-rejected',
    '400-session-limit',
    '401-session-rejected',
    'johannesburg-midnight',
    'today-versus-tomorrow',
    'multi-day-aggregation',
    'credit-r4-mismatch',
    'sales-reconciliation-failure',
    'repeated-reader-call',
    'cost-activation-boundary',
    'no-session-period',
    'failed-reconciliation',
    'inventory-loss',
    'period-cutoff-boundary',
    'live-versus-settled',
    'expense-correction',
  ])
    assert.ok(ids.includes(required), `missing ${required}`);
  for (const scenario of scenarios) {
    assert.ok(
      ['CANONICAL_FIXTURE', 'SEPARATELY_GATED', 'SOURCE_ONLY'].includes(scenario.executionClass),
    );
    if (scenario.executionClass === 'CANONICAL_FIXTURE') {
      assert.ok(scenario.fixtureId);
      assert.ok(scenario.canonicalOperations.length > 0);
      assert.ok(scenario.expected);
      for (const [key, value] of Object.entries(scenario.expected))
        if (key.endsWith('Cents') && value !== null)
          assert.ok(digits(value), `${scenario.id}.${key}`);
    } else {
      assert.equal(scenario.expected, null, `${scenario.id} has no fabricated report amounts`);
      assert.ok(scenario.limitation);
    }
  }
});

const validOracle = () =>
  parseFinancialSourceOracle(
    `${FINANCIAL_ORACLE_RESULT_MARKER}${JSON.stringify({
      physicalOriginalGrossCents: '1000',
      physicalSignedCorrectionsCents: '-100',
      physicalCompletedRefundCents: '200',
      digitalOriginalGrossCents: '500',
      digitalSignedCorrectionsCents: '0',
      digitalCompletedRefundCents: '0',
      requiredCostEventCount: '1',
      coveredCostEventCount: '0',
      missingCostEventCount: '1',
      costingActivated: false,
      sessionCount: '1',
      openSessionCount: '1',
      physicalCogsCents: null,
      operatingExpenseOriginalCents: '300',
      operatingExpenseCorrectionDeltaCents: '-25',
      expenseDateMismatchCount: '0',
      invalidExpenseCorrectionCount: '0',
      expenseCorrectionReconciliation: 'PASS',
      cashTenderEffectCents: '800',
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

test('source oracle uses exact integer cents and keeps unknown COGS null', () => {
  const oracle = validOracle();
  assert.equal(oracle.physicalNetRecognizedSalesCents, '700');
  assert.equal(oracle.digitalTransactionValueCents, '500');
  assert.equal(oracle.operatingExpenseTotalCents, '275');
  assert.equal(oracle.physicalGrossProfitCents, null);
  assert.equal(oracle.physicalCogsCents, null);
  assert.equal(oracle.physicalCogsAvailability, 'UNKNOWN');
  assert.equal(oracle.physicalGrossProfitAvailability, 'PARTIAL');
  assert.equal(oracle.completenessStatus, 'INCOMPLETE');
  assert.throws(
    () =>
      parseFinancialSourceOracle(
        `${FINANCIAL_ORACLE_RESULT_MARKER}${JSON.stringify({
          ...validOracle(),
          physicalOriginalGrossCents: '1.25',
        })}`,
      ),
    /integer cents/u,
  );
});

test('three-way oracle rejects a wrong fixture total and does not coerce unknown amounts to zero', () => {
  const scenario = scenarios.find(({ id }) => id === 'cash-sale');
  const oracle = validOracle();
  const report = {
    revenue: {
      physicalOriginalGrossCents: '1000',
      signedCorrectionEffectsCents: '-100',
      completedRefundPrincipalCents: '200',
      physicalNetRecognizedSalesCents: '700',
      digitalOriginalGrossCents: '500',
      digitalSignedCorrectionEffectsCents: '0',
      digitalCompletedRefundPrincipalCents: '0',
      digitalTransactionValueCents: '500',
      digitalDisclosure: 'unresolved accounting policy',
    },
    physicalCogs: {
      availability: 'UNKNOWN',
      amountCents: null,
      grossProfitAvailability: 'PARTIAL',
      grossProfitCents: null,
    },
    operatingExpenses: {
      availability: 'AVAILABLE',
      originalCents: '300',
      correctionDeltaCents: '-25',
      totalCents: '275',
      correctionReconciliation: 'PASS',
      sessionDateMismatchCount: 0,
    },
    inventoryLosses: {
      availability: 'UNKNOWN',
      writeOffCents: null,
      negativeCountAdjustmentCents: null,
      conversionLossCents: null,
      unknownCostCount: null,
    },
    collections: {
      availability: 'PARTIAL',
      creditRepaymentAvailability: 'PARTIAL',
      cashTenderEffectCents: '800',
      cardTenderEffectCents: '0',
      customerCreditTenderEffectCents: '0',
      creditRepaymentsCollectedCents: '0',
      repaymentsAreRevenue: false,
      cardRepaymentsCreateCashMovement: false,
    },
    completeness: {
      status: 'INCOMPLETE',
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
  };
  assert.throws(
    () =>
      assertFinancialReaderMatchesSourceOracle(
        { ...report, revenue: { ...report.revenue, physicalNetRecognizedSalesCents: '0' } },
        oracle,
      ),
    /physical net sales/u,
  );
  assert.throws(
    () =>
      assertFinancialReaderMatchesSourceOracle(
        { ...report, physicalCogs: { amountCents: '0', grossProfitCents: '0' } },
        oracle,
      ),
    /complete COGS/u,
  );
  assert.throws(
    () => assertFinancialGoldenThreeWay(scenario, report, oracle),
    /cash-sale physicalSignedCorrectionEffectsCents/u,
  );
});

function validPackage() {
  const target = {
    containerId: APPROVED_SPRINT4_TARGET.containerId,
    imageId: APPROVED_SPRINT4_TARGET.imageId,
    imageDigest: APPROVED_SPRINT4_TARGET.imageDigest,
    systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
    database: SPRINT4B_DATABASE,
    databaseOid: 22001,
    disposableMarker: SPRINT4B_MARKER,
    executorRole: 'luna_s4_test_executor',
    administrativeExecutor: APPROVED_ADMINISTRATIVE_EXECUTOR,
    networkId: APPROVED_SPRINT4_TARGET.networkId,
    volumeName: APPROVED_SPRINT4_TARGET.volumeName,
    hbaSha256: APPROVED_SPRINT4_TARGET.hbaSha256,
    identSha256: APPROVED_SPRINT4_TARGET.identSha256,
    peerMap: APPROVED_SPRINT4_TARGET.peerMap,
    ledgerCount: 185,
    ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
  };
  const artifactPath = join(artifactDir, 'rehearsal.dump');
  const artifactBytes = 'mocked verified recovery artifact bytes';
  writeFileSync(artifactPath, artifactBytes);
  const recovery = {
    database: target.database,
    databaseOid: target.databaseOid,
    artifactPath,
    artifactSha256: createHash('sha256').update(artifactBytes).digest('hex'),
    restoreVerificationId: 'restore-proof-1',
  };
  const targetManifestSha256 = (value) =>
    import('node:crypto').then(({ createHash }) =>
      createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    );
  return { target, recovery, targetManifestSha256 };
}

async function approvedPackage() {
  const { target, recovery, targetManifestSha256 } = validPackage();
  const sha = (value) => createHash('sha256').update(value).digest('hex');
  const approval = {
    approvalId: 'independent-review-record-42',
    approver: 'reviewer@example.test',
    approvedAt: '2026-11-05T10:00:00Z',
    database: target.database,
    databaseOid: target.databaseOid,
    systemIdentifier: target.systemIdentifier,
    containerId: target.containerId,
    migrationSha256: APPROVED_MIGRATION_SHA256,
    sourceBinding: migrationExecutionSourceBinding(migration),
    targetManifestSha256: await targetManifestSha256(target),
    recoveryManifestSha256: sha(JSON.stringify(recovery)),
    recoveryArtifactSha256: recovery.artifactSha256,
    administrativeExecutor: target.administrativeExecutor,
  };
  return { target, recovery, approval };
}

test('apply package accepts only exact rehearsal identity, migration, recovery and named approval', async () => {
  const pack = await approvedPackage();
  assert.equal(
    validateRehearsalApplyPackage({
      ...pack,
      migrationText: migration,
      baseline: {
        database: APPROVED_SPRINT4_TARGET.database,
        databaseOid: APPROVED_SPRINT4_TARGET.databaseOid,
        ledgerCount: 185,
        ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
      },
    }).database,
    SPRINT4B_DATABASE,
  );
});

test('admin apply requires repeated target/SHA/executor operator confirmation before Docker access', async () => {
  const pack = await approvedPackage();
  assert.throws(
    () =>
      runRehearsalApply({
        ...pack,
        migrationText: migration,
        postManifestPath: join(artifactDir, 'post-manifest.json'),
        exec: () => {
          throw new Error('Docker must not be called without confirmation');
        },
      }),
    /separate operator confirmation/u,
  );
});

test('recovery gate verifies an actual external artifact checksum', async () => {
  const { recovery } = await approvedPackage();
  assert.equal(verifyRecoveryArtifact(recovery).sha256, recovery.artifactSha256);
  assert.throws(
    () => verifyRecoveryArtifact({ ...recovery, artifactSha256: 'f'.repeat(64) }),
    /bytes differ/u,
  );
  assert.throws(
    () => verifyRecoveryArtifact({ ...recovery, artifactPath: join(artifactDir, 'missing.dump') }),
    /missing or unreadable/u,
  );
});

test('disposable rehearsal recovery plan binds only the approved baseline re-clone path', async () => {
  const { target, targetManifestSha256 } = validPackage();
  const manifestHash = await targetManifestSha256(target);
  const recovery = buildDisposableRecloneRecoveryPlan({
    target,
    targetManifestSha256: manifestHash,
    sourceManifestSha256: '8bf7b213ed00e9d1d18373b7ba14a11327b464947533f0f4e8d3452f14b8af52',
  });
  assert.deepEqual(
    verifyRecoveryArtifact(recovery, {
      target,
      baseline: {
        database: APPROVED_SPRINT4_TARGET.database,
        databaseOid: APPROVED_SPRINT4_TARGET.databaseOid,
        ledgerCount: 185,
        ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
      },
    }),
    {
      mode: 'RECLONE_FROM_PROTECTED_LEDGER_185_BASELINE',
      restorePerformed: false,
      automaticRecovery: false,
      targetDatabase: target.database,
      targetOid: target.databaseOid,
    },
  );
  const packageData = await approvedPackage();
  packageData.recovery = recovery;
  packageData.approval.recoveryManifestSha256 = createHash('sha256')
    .update(JSON.stringify(recovery))
    .digest('hex');
  packageData.approval.recoveryArtifactSha256 = null;
  assert.equal(
    validateRehearsalApplyPackage({
      ...packageData,
      migrationText: migration,
      baseline: {
        database: APPROVED_SPRINT4_TARGET.database,
        databaseOid: APPROVED_SPRINT4_TARGET.databaseOid,
        ledgerCount: 185,
        ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
      },
    }).recoveryBasis.restorePerformed,
    false,
  );
  for (const [label, mutate] of [
    [
      'wrong source manifest',
      (value) => {
        value.protectedSource.sourceManifestSha256 = '0'.repeat(64);
      },
    ],
    [
      'wrong recovery disposition',
      (value) => {
        value.failureDisposition = 'AUTO_DROP_AND_RETRY';
      },
    ],
    [
      'false restore proof',
      (value) => {
        value.restoreVerificationId = 'not-a-restore';
      },
    ],
  ]) {
    const invalid = structuredClone(recovery);
    mutate(invalid);
    assert.throws(
      () =>
        verifyRecoveryArtifact(invalid, {
          target,
          baseline: {
            database: APPROVED_SPRINT4_TARGET.database,
            databaseOid: APPROVED_SPRINT4_TARGET.databaseOid,
            ledgerCount: 185,
            ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
          },
        }),
      new RegExp(
        label === 'wrong source manifest'
          ? 'protected ledger-185 source'
          : 'unreviewed creator, disposition, or restore-proof claim',
        'u',
      ),
    );
  }
  assert.throws(
    () =>
      buildDisposableRecloneRecoveryPlan({
        target: { ...target, database: 'another_db' },
        targetManifestSha256: manifestHash,
        sourceManifestSha256: '8bf7b213ed00e9d1d18373b7ba14a11327b464947533f0f4e8d3452f14b8af52',
      }),
    /exact disposable rehearsal identity/u,
  );
});

for (const [label, mutate] of [
  [
    'protected ledger-185 baseline',
    (p) => {
      p.target.database = APPROVED_SPRINT4_TARGET.database;
      p.target.databaseOid = APPROVED_SPRINT4_TARGET.databaseOid;
    },
  ],
  [
    'wrong container',
    (p) => {
      p.target.containerId = 'b'.repeat(64);
    },
  ],
  [
    'wrong image',
    (p) => {
      p.target.imageId = 'sha256:' + 'b'.repeat(64);
    },
  ],
  [
    'wrong system id',
    (p) => {
      p.target.systemIdentifier = '1';
    },
  ],
  [
    'wrong OID',
    (p) => {
      p.target.databaseOid = APPROVED_SPRINT4_TARGET.databaseOid;
    },
  ],
  [
    'wrong marker',
    (p) => {
      p.target.disposableMarker = 'wrong';
    },
  ],
  [
    'wrong ledger predecessor',
    (p) => {
      p.target.ledgerCount = 184;
    },
  ],
  [
    'wrong migration checksum',
    (p) => {
      p.approval.migrationSha256 = '0'.repeat(64);
    },
  ],
  [
    'wrong source/fixture binding',
    (p) => {
      p.approval.sourceBinding.renderedFixtureSetupSha256 = '0'.repeat(64);
    },
  ],
  [
    'missing restore proof',
    (p) => {
      p.recovery.restoreVerificationId = '';
    },
  ],
  [
    'wrong authorized executor',
    (p) => {
      p.target.administrativeExecutor = 'supabase_admin';
    },
  ],
]) {
  test(`apply wrapper rejects ${label}`, async () => {
    const p = await approvedPackage();
    mutate(p);
    assert.throws(() =>
      validateRehearsalApplyPackage({
        ...p,
        migrationText: migration,
        baseline: {
          database: APPROVED_SPRINT4_TARGET.database,
          databaseOid: APPROVED_SPRINT4_TARGET.databaseOid,
          ledgerCount: 185,
          ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
        },
      }),
    );
  });
}

test('migration and ledger write are one transaction with postconditions before commit', () => {
  const target = {
    database: SPRINT4B_DATABASE,
    databaseOid: 22001,
    systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
    disposableMarker: SPRINT4B_MARKER,
  };
  const sql = buildAtomicMigrationSql(target, migration);
  assert.equal((sql.match(/\bBEGIN;/gu) ?? []).length, 1);
  assert.equal((sql.match(/\bCOMMIT;/gu) ?? []).length, 1);
  assert.ok(
    sql.indexOf('sprint4b_preflight') <
      sql.indexOf('create function public.owner_financial_performance_v1'),
  );
  assert.ok(
    sql.indexOf('INSERT INTO supabase_migrations.schema_migrations') <
      sql.indexOf('sprint4b_postcondition'),
  );
  assert.ok(sql.indexOf('sprint4b_postcondition') < sql.lastIndexOf('COMMIT;'));
  assert.doesNotMatch(migration, /^\s*begin\s*;/iu);
  assert.doesNotMatch(migration, /\bcommit\s*;\s*$/iu);
  assert.throws(() => buildAtomicMigrationSql(target, 'BEGIN; SELECT 1; COMMIT;'), /transaction/u);
});

test('migration failures distinguish rollback from uncertain commit and post-commit evidence', () => {
  for (const phase of [
    'before-migration',
    'during-migration',
    'before-ledger-update',
    'ledger-update',
  ])
    assert.deepEqual(
      classifyApplyFailure(phase, { ledgerCount: 185, ledgerHead: '20261106220000', reader: null }),
      {
        status: 'TRANSACTION_ROLLED_BACK',
        mayHaveCommitted: false,
      },
      `${phase} must have no partial migration state`,
    );
  assert.deepEqual(classifyApplyFailure('commit', null), {
    status: 'COMMIT_UNCERTAIN',
    mayHaveCommitted: true,
  });
  assert.deepEqual(classifyApplyFailure('post-commit-evidence', null), {
    status: 'POST_COMMIT_VERIFICATION_UNCERTAIN',
    mayHaveCommitted: true,
  });
  assert.deepEqual(
    classifyApplyFailure('transaction', {
      ledgerCount: 185,
      ledgerHead: '20261106220000',
      reader: { owner: 'postgres' },
    }),
    {
      status: 'APPLICATION_STATE_UNCERTAIN',
      mayHaveCommitted: true,
    },
    'an existing partial reader must stop and never auto-retry',
  );
  assert.deepEqual(
    classifyApplyFailure('transaction', {
      ledgerCount: 185,
      ledgerHead: '20261106220000',
      reader: null,
    }),
    {
      status: 'TRANSACTION_ROLLED_BACK',
      mayHaveCommitted: false,
    },
    'an unexpected precondition error rolls back atomically',
  );
  assert.deepEqual(classifyApplyFailure('ledger-update', { ledgerCount: 184, reader: true }), {
    status: 'APPLICATION_STATE_UNCERTAIN',
    mayHaveCommitted: true,
  });
});

test('equivalent off-session expense fixture facts have equivalent expected quality', () => {
  const offSession = scenarios.find(({ id }) => id === 'off-session-expense');
  const noSession = scenarios.find(({ id }) => id === 'no-session-period');
  assert.deepEqual(offSession.canonicalOperations, noSession.canonicalOperations);
  assert.deepEqual(offSession.expected, noSession.expected);
  const transport = scenarios.find(({ id }) => id === 'purchase-transport');
  assert.deepEqual(
    transport.expected.componentCompleteness,
    noSession.expected.componentCompleteness,
  );
  assert.deepEqual(transport.expected.reconciliation, noSession.expected.reconciliation);
});

test('unknown-cogs quality is derived from the open-session fixture facts, not activated-cost coverage', () => {
  const unknown = scenarios.find(({ id }) => id === 'unknown-cogs');
  assert.deepEqual(unknown.canonicalOperations, ['create physical sale without cost activation']);
  // This canonical operation sequence opens an active session, accepts one sale,
  // and does not establish all-report sales/credit/tender reconciliation.
  const fixtureFacts = { activeSession: true, acceptedSale: true, allReportSources: false };
  const derived = {
    sales: fixtureFacts.allReportSources ? 'PASS' : 'INCOMPLETE',
    credit: fixtureFacts.allReportSources ? 'PASS' : 'INCOMPLETE',
    tenders: fixtureFacts.allReportSources ? 'AVAILABLE' : 'PARTIAL',
  };
  assert.deepEqual(unknown.expected.reconciliation, {
    ...unknown.expected.reconciliation,
    ...derived,
  });
  assert.equal(unknown.expected.physicalCogsAvailability, 'UNKNOWN');
  assert.equal(unknown.expected.physicalCogsCents, null);
  assert.equal(unknown.expected.physicalNetRecognizedSalesCents, '1000');
  assert.equal(unknown.expected.completeness, 'INCOMPLETE');
});

test('all eight initial runnable fixtures have source-matched numeric and quality contracts', () => {
  const cases = new Map(scenarios.map((scenario) => [scenario.id, scenario]));
  const ids = [
    'cash-sale',
    'card-sale',
    'digital-service-sale',
    'unknown-cogs',
    'session-expense',
    'off-session-expense',
    'no-session-period',
    'purchase-transport',
  ];
  for (const id of ids) assert.equal(cases.get(id).executionClass, 'CANONICAL_FIXTURE', id);
  assert.equal(cases.get('cash-sale').expected.physicalNetRecognizedSalesCents, '1000');
  assert.equal(cases.get('cash-sale').expected.cashTenderEffectCents, '1000');
  assert.equal(cases.get('card-sale').expected.physicalNetRecognizedSalesCents, '1250');
  assert.equal(cases.get('card-sale').expected.cardTenderEffectCents, '1250');
  assert.equal(cases.get('digital-service-sale').expected.digitalTransactionValueCents, '800');
  assert.equal(cases.get('unknown-cogs').expected.physicalCogsCents, null);
  assert.deepEqual(cases.get('session-expense').expected.operatingExpenseTotalCents, '250');
  assert.equal(cases.get('off-session-expense').expected.operatingExpenseTotalCents, '175');
  assert.equal(cases.get('no-session-period').expected.operatingExpenseTotalCents, '175');
  assert.equal(cases.get('purchase-transport').expected.operatingExpenseTotalCents, '120');
  for (const id of ['off-session-expense', 'no-session-period', 'purchase-transport']) {
    assert.equal(cases.get(id).expected.reconciliation.sales, 'PASS', id);
    assert.equal(cases.get(id).expected.reconciliation.credit, 'PASS', id);
    assert.equal(cases.get(id).expected.reconciliation.tenders, 'AVAILABLE', id);
    assert.equal(cases.get(id).expected.completeness, 'PARTIAL', id);
  }
});

test('comment-prefixed identity SQL has an exact identity assertion before the first write', () => {
  const manifest = {
    database: 'luna_s4_independent_ledger185_4b_rehearsal1',
    databaseOid: 22001,
    disposableMarker: 'luna-sprint4b-rehearsal1',
    systemIdentifier: '7704190557767204898',
    ledgerCount: 186,
    ledgerHead: '20261107010000',
  };
  const sql = buildFixturePhaseSql('cash-sale', 'identity', manifest);
  assert.match(sql, /^--[^\n]*\n--[^\n]*\nBEGIN;/u);
  assertFixturePhaseSqlStructure(sql, 'identity');
  assert.ok(sql.indexOf('DO $fixture_database_identity$') < sql.indexOf('INSERT INTO auth.users'));
  assert.match(sql, /luna\.fixture\.execution_category/u);
  assert.match(sql, /current_database\(\).*database/u);
  assert.match(sql, /system_identifier/u);
  assert.match(sql, /schema_migrations/u);
  assert.match(sql, /22001::oid/u);
  assert.match(sql, /luna-sprint4b-rehearsal1/u);
  assert.match(sql, /20261107010000/u);
});

test('identity SQL executor refuses missing or misplaced identity assertions before spawn', () => {
  const manifest = {
    database: 'luna_s4_independent_ledger185_4b_rehearsal1',
    databaseOid: 22001,
    disposableMarker: 'luna-sprint4b-rehearsal1',
    systemIdentifier: '7704190557767204898',
    ledgerCount: 186,
    ledgerHead: '20261107010000',
  };
  const valid = buildFixturePhaseSql('cash-sale', 'identity', manifest);
  for (const invalid of [
    valid.replace(
      /DO \$fixture_database_identity\$[\s\S]*?END \$fixture_database_identity\$;/u,
      '',
    ),
    valid
      .replace('DO $fixture_database_identity$', 'DO $fixture_database_identity_moved$')
      .replace(
        'INSERT INTO auth.users',
        'DO $moved_identity$ BEGIN NULL; END $moved_identity$;\nINSERT INTO auth.users',
      ),
  ]) {
    let spawned = false;
    assert.throws(
      () =>
        executeFixtureSqlGuarded(
          invalid,
          () => {
            spawned = true;
          },
          {
            scenarioId: 'cash-sale',
            phase: 'identity',
            manifest: {
              database: 'luna_s4_independent_ledger185_4b_rehearsal1',
              databaseOid: 22001,
              disposableMarker: 'luna-sprint4b-rehearsal1',
              systemIdentifier: '7704190557767204898',
              ledgerCount: 186,
              ledgerHead: '20261107010000',
            },
          },
        ),
      /identity assertion/u,
    );
    assert.equal(spawned, false);
  }
});

test('authorization fixture is an independent four-user/two-shop/four-membership scenario', () => {
  const manifest = {
    database: 'luna_s4_independent_ledger185_4b_rehearsal1',
    databaseOid: 22001,
    disposableMarker: 'luna-sprint4b-rehearsal1',
    systemIdentifier: '7704190557767204898',
    ledgerCount: 186,
    ledgerHead: '20261107010000',
    containerId: APPROVED_SPRINT4_TARGET.containerId,
    imageId: APPROVED_SPRINT4_TARGET.imageId,
    networkId: APPROVED_SPRINT4_TARGET.networkId,
    volumeName: APPROVED_SPRINT4_TARGET.volumeName,
    hbaSha256: APPROVED_SPRINT4_TARGET.hbaSha256,
    identSha256: APPROVED_SPRINT4_TARGET.identSha256,
  };
  const sql = buildFixturePhaseSql(AUTHORIZATION_FIXTURE_SCENARIO_ID, 'identity', manifest);
  assertFixturePhaseSqlStructure(sql, 'identity', 'authorizationIdentity');
  assert.equal((sql.match(/@sprint4b\.test/g) ?? []).length, 4);
  const userInsert = sql.slice(
    sql.indexOf('INSERT INTO auth.users'),
    sql.indexOf('INSERT INTO public.shops'),
  );
  assert.equal((userInsert.match(/'authenticated','authenticated'/g) ?? []).length, 4);
  assert.match(sql, /'worker',NULL/u);
  assert.match(sql, /'owner',statement_timestamp\(\)/u);
  assert.match(sql, /402c2e87-d395-4d50-a7ac-bc2fef1faf6b/u);
  assert.deepEqual(FINANCIAL_AUTH_FIXTURE_IDENTITIES, {
    ownerUserId: '25767178-70be-4927-a38f-e088c06b3afc',
    shopId: 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8510',
    ownerMembershipId: '12c390a1-0735-4bfc-8010-000000000001',
    workerUserId: '405b2755-c453-4234-b7b4-c89ec0bdbf9e',
    workerMembershipId: '12c390a1-0735-4bfc-8010-000000000002',
    revokedOwnerUserId: '4132c794-5b37-458e-932d-8ac80c11a343',
    revokedOwnerMembershipId: '12c390a1-0735-4bfc-8010-000000000003',
    otherShopId: '402c2e87-d395-4d50-a7ac-bc2fef1faf6b',
    otherShopOwnerUserId: 'bb45d01d-8c37-4bb9-982e-cacbb2f97a2a',
    otherShopMembershipId: '12c390a1-0735-4bfc-8010-000000000004',
  });
  assert.deepEqual(expectedFixtureRowEffects(AUTHORIZATION_FIXTURE_SCENARIO_ID, 'identity'), {
    authUsers: 4,
    shops: 2,
    memberships: 4,
    devices: 0,
    sales: 0,
    saleLines: 0,
    salePayments: 0,
    expenses: 0,
    operations: 0,
  });
  const factSql = buildFixtureFactsSql(AUTHORIZATION_FIXTURE_SCENARIO_ID);
  for (const id of Object.values(FINANCIAL_AUTH_FIXTURE_IDENTITIES))
    assert.ok(factSql.includes(id));
  assert.doesNotThrow(() =>
    validateFixtureBeforeFacts(
      {
        authUsers: 0,
        shops: 0,
        memberships: 0,
        devices: 0,
        sales: 0,
        saleLines: 0,
        salePayments: 0,
        expenses: 0,
        operations: 0,
      },
      'identity',
      AUTHORIZATION_FIXTURE_SCENARIO_ID,
    ),
  );
  assert.throws(
    () =>
      validateFixtureBeforeFacts({ authUsers: 1 }, 'identity', AUTHORIZATION_FIXTURE_SCENARIO_ID),
    /expected 0/u,
  );
  const authorizationApproval = fixtureApprovalExpectations(
    AUTHORIZATION_FIXTURE_SCENARIO_ID,
    'identity',
    manifest,
  );
  const ordinaryApproval = fixtureApprovalExpectations('cash-sale', 'identity', manifest);
  assert.equal(authorizationApproval.gateCategory, 'FIXTURE_AUTHORIZATION_IDENTITIES');
  assert.match(sql, /sprint4b-fixture-authorization-identities/u);
  assert.notEqual(
    authorizationApproval.renderedFixtureSqlSha256,
    ordinaryApproval.renderedFixtureSqlSha256,
  );
  assert.throws(
    () =>
      buildFixturePhaseSql(AUTHORIZATION_FIXTURE_SCENARIO_ID, 'identity', {
        ...manifest,
        database: 'luna_s4_independent_ledger185_20261104',
      }),
    /Invalid rehearsal identity/u,
  );
  assert.throws(
    () =>
      buildFixturePhaseSql(AUTHORIZATION_FIXTURE_SCENARIO_ID, 'identity', {
        ...manifest,
        ledgerCount: 185,
        ledgerHead: '20261106220000',
      }),
    /Invalid rehearsal identity/u,
  );
});

test('reader evidence appends each result and retains prior PASS when a later scenario fails', () => {
  const evidencePath = join(artifactDir, 'reader-evidence.jsonl');
  const target = { database: 'luna_s4_independent_ledger185_4b_rehearsal1', databaseOid: 22001 };
  appendFinancialReaderEvidence(
    evidencePath,
    buildFinancialReaderEvidenceRecord({
      scenarioId: 'cash-sale',
      target,
      goldenContractSha256: 'a'.repeat(64),
      oracleResult: { physicalSalesCents: '1000' },
      readerResult: { physicalSalesCents: '1000' },
      numericComparison: 'PASS',
      authorizationResult: 'NOT_APPLICABLE',
      timestamp: '2026-11-05T12:00:00.000Z',
    }),
  );
  appendFinancialReaderEvidence(
    evidencePath,
    buildFinancialReaderEvidenceRecord({
      scenarioId: 'card-sale',
      target,
      goldenContractSha256: 'a'.repeat(64),
      oracleResult: null,
      readerResult: null,
      numericComparison: 'NOT_RUN',
      authorizationResult: 'NOT_APPLICABLE',
      failureClassification: 'SCENARIO_EXECUTION_FAILURE',
      timestamp: '2026-11-05T12:01:00.000Z',
    }),
  );
  const records = readFileSync(evidencePath, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    records.map(({ scenarioId, numericComparison }) => [scenarioId, numericComparison]),
    [
      ['cash-sale', 'PASS'],
      ['card-sale', 'NOT_RUN'],
    ],
  );
  assert.equal(records[0].oracleResultSha256.length, 64);
  assert.equal(records[0].readerResultSha256.length, 64);
  assert.equal(records[1].failureClassification, 'SCENARIO_EXECUTION_FAILURE');
  assert.equal(JSON.stringify(records).includes('JWT'), false);
  assert.throws(
    () => appendFinancialReaderEvidence(join(process.cwd(), 'forbidden.jsonl'), {}),
    /outside the repository/u,
  );
});

test('all runnable fixture identity and event SQL has guarded transaction structure', () => {
  const manifest = {
    database: 'luna_s4_independent_ledger185_4b_rehearsal1',
    databaseOid: 22001,
    disposableMarker: 'luna-sprint4b-rehearsal1',
    systemIdentifier: '7704190557767204898',
    ledgerCount: 186,
    ledgerHead: '20261107010000',
  };
  for (const scenario of scenarios.filter(
    ({ executionClass }) => executionClass === 'CANONICAL_FIXTURE',
  )) {
    for (const phase of ['identity', 'events']) {
      const sql = buildFixturePhaseSql(scenario.id, phase, manifest);
      assert.deepEqual(
        assertFixturePhaseSqlStructure(sql, phase),
        {
          beginCount: 1,
          identityAssertionCount: 1,
          commitCount: 1,
          identityBeforeMutation: true,
        },
        `${scenario.id}:${phase}`,
      );
    }
  }
});

test('source pins and target classes keep the old expense runner isolated', () => {
  assert.equal(
    APPROVED_MIGRATION_SHA256,
    'ee39bb8887b68dbe9c7b599de2bcb63b519f7fc913a1fc13436588b71bb498b7',
  );
  assert.match(migration, /cac75e98ca517aee59f5526481737fde14b002ea04161fa7d3e7d138db6181b8/u);
  assert.equal(EXPECTED_MIGRATION_VERSION, '20261107010000');
});

test('canonical fixture artifacts use fixed identities and accepted writers only', () => {
  for (const id of [
    'cash-sale',
    'card-sale',
    'digital-service-sale',
    'unknown-cogs',
    'session-expense',
    'off-session-expense',
    'no-session-period',
    'purchase-transport',
  ]) {
    const identity = financialFixtureIdentity(id);
    const admin = renderIdentityProvisionSql(id);
    const events = renderCanonicalEventsSql(id);
    assert.match(admin, /INSERT INTO auth\.users/u);
    assert.match(admin, /INSERT INTO public\.shop_memberships/u);
    assert.match(admin, /fails closed if any do|already exists/u);
    assert.match(events, /SET LOCAL ROLE authenticated/u);
    assert.match(events, /owner_record_|create_sale|record_digital_sale/u);
    assert.match(events, /response->>'state' IS DISTINCT FROM 'accepted'/u);
    assert.doesNotMatch(
      events,
      /INSERT INTO public\.(sales|sale_lines|sale_payments|expenses|inventory_movements)/iu,
    );
    assert.match(identity.shop, /^4b000000-0000-4000-8000-[a-f0-9]{12}$/u);
    assert.deepEqual(
      renderFixturePlan(id).expectedIntegerCents,
      scenarios.find((s) => s.id === id).expected,
    );
    if (id === 'digital-service-sale') {
      assert.match(events, /set_digital_sale_policy/u);
      assert.match(events, /result->>'ok' IS DISTINCT FROM 'true'/u);
    }
  }
});

test('rehearsal clone requires named approval and validates exact source baseline', () => {
  const approval = {
    kind: REHEARSAL_CREATE_APPROVAL_KIND,
    approvalId: 'create-approval-1',
    approver: 'independent reviewer',
    approvedAt: '2026-11-05T10:00:00Z',
    containerId: APPROVED_SPRINT4_TARGET.containerId,
    systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
    sourceDatabase: APPROVED_SPRINT4_TARGET.database,
    sourceOid: APPROVED_SPRINT4_TARGET.databaseOid,
    database: SPRINT4B_DATABASE,
    templateClone: true,
    executorRole: 'luna_s4_test_executor',
    sourceBinding: rehearsalCreationSourceBinding(),
    sourceManifestSha256: 'c'.repeat(64),
  };
  assert.equal(validateCreateApproval(approval), approval);
  assert.throws(
    () =>
      createRehearsalDatabase({
        approval,
        sourceManifestPath: join(artifactDir, 'source.json'),
        outputManifestPath: join(artifactDir, 'clone.json'),
        exec: () => {
          throw new Error('Docker must not be called without confirmation');
        },
      }),
    /separate operator confirmation/u,
  );
  assert.throws(
    () => validateCreateApproval({ ...approval, database: APPROVED_SPRINT4_TARGET.database }),
    /exact ledger-185 template/u,
  );
  assert.throws(
    () =>
      validateCreateApproval({
        ...approval,
        sourceBinding: { ...approval.sourceBinding, creatorSha256: '0'.repeat(64) },
      }),
    /exact clone script/u,
  );
  assert.throws(
    () => validateCreateApproval({ ...approval, sourceManifestSha256: 'invalid' }),
    /source manifest hash/u,
  );
  const preflight = {
    systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
    sourceDatabase: APPROVED_SPRINT4_TARGET.database,
    sourceOid: 16675,
    rehearsalTargetExists: false,
    serverReady: true,
    ledgerCount: 185,
    ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
    databaseIsTemplate: false,
    activeConnections: 0,
    preparedTransactions: 0,
    executorExists: true,
    financialCapabilityDigest: 'cac75e98ca517aee59f5526481737fde14b002ea04161fa7d3e7d138db6181b8',
    databaseSizeBytes: 1000000000,
    extensions: ['plpgsql'],
    databaseSettings: [],
  };
  assert.equal(validateClonePreflight(preflight), preflight);
  assert.throws(
    () => validateClonePreflight({ ...preflight, rehearsalTargetExists: true }),
    /target-absence precondition/u,
  );
  assert.throws(
    () =>
      validateClonePreflight(
        { ...preflight, rehearsalTargetExists: false },
        { targetExists: true },
      ),
    /post-clone baseline observation/u,
  );
  assert.equal(
    validateClonePreflight({ ...preflight, rehearsalTargetExists: true }, { targetExists: true })
      .rehearsalTargetExists,
    true,
  );
  assert.match(buildClonePreflightSql(), /pg_prepared_xacts/u);
  assert.doesNotMatch(buildClonePreflightSql(), /pg_hba_file_rules|pg_ident_file_mappings/u);
  assert.doesNotMatch(buildClonePreflightSql(), /current_database\(\)=ANY\(database\)/u);
  assert.match(cloneCommandPlan().at(-1), /REVOKE ALL PRIVILEGES/u);
  assert.throws(
    () => validateClonePreflight({ ...preflight, activeConnections: 1 }),
    /no active connections/u,
  );
  assert.throws(
    () => validateClonePreflight({ ...preflight, sourceOid: 16676 }, { targetExists: true }),
    /source database identity/u,
  );
  assert.throws(
    () => validateClonePreflight({ ...preflight, ledgerCount: 184 }, { targetExists: true }),
    /ledger-185 predecessor/u,
  );
  assert.throws(
    () =>
      validateClonePreflight(
        { ...preflight, rehearsalTargetExists: false },
        { targetExists: true },
      ),
    /post-clone baseline observation/u,
  );
});

test('clone authentication consumes only complete trusted observer evidence', () => {
  const proof = {
    hbaSha256: APPROVED_SPRINT4_TARGET.hbaSha256,
    identSha256: APPROVED_SPRINT4_TARGET.identSha256,
    peerMappingVerified: true,
    networkConnectionsRejected: true,
    localPeerDatabaseApplicability: [APPROVED_SPRINT4_TARGET.database, SPRINT4B_DATABASE],
  };
  assert.equal(validateTrustedCloneAuthentication(proof), proof);
  assert.throws(
    () => validateTrustedCloneAuthentication({ ...proof, hbaSha256: '0'.repeat(64) }),
    /HBA or ident file hash/u,
  );
  assert.throws(
    () => validateTrustedCloneAuthentication({ ...proof, identSha256: '0'.repeat(64) }),
    /HBA or ident file hash/u,
  );
  assert.throws(
    () => validateTrustedCloneAuthentication({ ...proof, peerMappingVerified: false }),
    /peer\/HBA applicability/u,
  );
  assert.throws(
    () =>
      validateTrustedCloneAuthentication({
        ...proof,
        localPeerDatabaseApplicability: [APPROVED_SPRINT4_TARGET.database],
      }),
    /peer\/HBA applicability/u,
  );
  assert.throws(() => validateTrustedCloneAuthentication(null), /did not return/u);
});

test('migration wrapper captures read-only before and after catalog evidence on the exact rehearsal target', () => {
  const target = {
    ...APPROVED_SPRINT4_TARGET,
    database: SPRINT4B_DATABASE,
    databaseOid: APPROVED_SPRINT4_TARGET.databaseOid + 1,
    ledgerCount: 185,
    ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
    disposableMarker: SPRINT4B_MARKER,
    administrativeExecutor: APPROVED_ADMINISTRATIVE_EXECUTOR,
  };
  const before = buildCatalogEvidenceSql(target, 'before');
  const after = buildCatalogEvidenceSql(target, 'after');
  assert.match(before, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(before, /owner_financial_performance_v1/u);
  assert.match(before, /refundRegistry/u);
  assert.match(before, /assert_sprint13_2a_capabilities/u);
  assert.match(before, /20261106220000/u);
  assert.match(after, /20261107010000/u);
  assert.match(after, /definitionSha256/u);
  assert.match(after, /creditRegistry/u);
  assert.throws(() => buildCatalogEvidenceSql(target, 'during'), /stage is invalid/u);
});

test('performance definitions bound date, session, timeout, and query scope', () => {
  assert.equal(PERFORMANCE_SPEC.statementTimeoutMs, 10000);
  assert.deepEqual(performancePeriod('366-day-period', '2026-11-05'), {
    fromDate: '2025-11-05',
    toDateExclusive: '2026-11-06',
  });
  const identityAssertion = buildSprint4IdentityAssertion({
    schemaVersion: 3,
    approval: 'approved',
    ...APPROVED_SPRINT4_TARGET,
    postgresVersion: '17.11',
    database: SPRINT4B_DATABASE,
    databaseOid: 22001,
    ledgerCount: 186,
    ledgerHead: EXPECTED_MIGRATION_VERSION,
    disposableMarker: SPRINT4B_MARKER,
    allowedTestCategories: [APPROVED_FINANCIAL_READER_CATEGORY],
    prohibitedTestCategories: [...PROHIBITED_TEST_CATEGORIES],
  });
  const query = buildPerformanceQuery({
    shopId: 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8510',
    ownerUserId: '25767178-70be-4927-a38f-e088c06b3afc',
    fromDate: '2026-11-05',
    toDateExclusive: '2026-11-06',
    identityAssertion,
  });
  assert.match(query, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(query, /statement_timeout='10s'/u);
  assert.match(query, /SET LOCAL ROLE authenticated/u);
  assert.match(query, /EXPLAIN \(ANALYZE,BUFFERS,FORMAT JSON\)/u);
  assert.match(query, /ROLLBACK;$/u);
  assert.doesNotMatch(
    query,
    /\b(?:INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|GRANT|REVOKE|COMMIT|SET ROLE)\b/iu,
  );
  assert.equal(PERFORMANCE_SPEC.repetitions, 3);
  assert.throws(() => performancePeriod('no-such-case', '2026-11-05'), /Unknown fixed/u);
});

test('Docker VM memory gate uses MemAvailable and fails closed on unavailable readings', () => {
  assert.equal(
    parseDockerMemAvailable('MemTotal: 2097152 kB\nMemAvailable: 1048576 kB\n'),
    1073741824,
  );
  assert.deepEqual(
    validateDockerMemoryHeadroom({ memAvailableBytes: 1073741824, databaseSizeBytes: 100000000 }),
    {
      availableBytes: 1073741824,
      requiredBytes: 636870912,
    },
  );
  assert.throws(() => parseDockerMemAvailable('MemTotal: 1024 kB'), /MemAvailable/u);
  assert.throws(
    () =>
      validateDockerMemoryHeadroom({ memAvailableBytes: 400000000, databaseSizeBytes: 100000000 }),
    /threshold/u,
  );
});

test('baseline size drift is observational unless material while identity remains strict', () => {
  const before = {
    systemIdentifier: '7704190557767204898',
    sourceDatabase: 'luna_s4_independent_ledger185_20261104',
    sourceOid: 16675,
    sourceComment: 'accepted marker',
    ledgerCount: 185,
    ledgerHead: '20261106220000',
    financialCapabilityDigest: 'cac75e98ca517aee59f5526481737fde14b002ea04161fa7d3e7d138db6181b8',
    executorCanConnect: true,
    databaseSizeBytes: 1000000000,
  };
  const after = { ...before, databaseSizeBytes: 1000000005 };
  assert.deepEqual(assertBaselineInvariant(before, after), {
    sizeBeforeBytes: 1000000000,
    sizeAfterBytes: 1000000005,
    sizeDeltaBytes: 5,
    sizeChangeMaterial: false,
  });
  assert.throws(
    () => assertBaselineInvariant(before, { ...after, ledgerHead: 'other' }),
    /ledgerHead/u,
  );
  assert.throws(
    () => assertBaselineInvariant(before, { ...before, databaseSizeBytes: 1200000000 }),
    /materially/u,
  );
});

test('partial rehearsal clone state is explicit and never recommends automatic drop', () => {
  const state = partialCreationState({
    oid: 19001,
    marker: null,
    completedSteps: ['create-database'],
    failedStep: 'set-disposable-marker',
    baselineAfter: { ledgerCount: 185 },
  });
  assert.equal(state.status, 'REHEARSAL_DATABASE_PARTIALLY_CREATED');
  assert.equal(state.observedOid, 19001);
  assert.match(state.recoveryRecommendation, /manual recovery adjudication/u);
  assert.doesNotMatch(state.recoveryRecommendation, /drop .* automatically/iu);
});

test('fixture apply binds exact target, phase, source and rendered SQL and embeds transaction identity', () => {
  const manifest = {
    ...APPROVED_SPRINT4_TARGET,
    database: 'luna_s4_independent_ledger185_4b_rehearsal1',
    databaseOid: 19001,
    ledgerCount: 186,
    ledgerHead: '20261107010000',
    disposableMarker:
      'RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:luna_s4_independent_ledger185_4b_rehearsal1',
  };
  const expected = fixtureApprovalExpectations('cash-sale', 'events', manifest);
  assert.equal(expected.gateCategory, 'FIXTURE_CANONICAL_EVENTS');
  assert.match(expected.renderedFixtureSqlSha256, /^[a-f0-9]{64}$/u);
  assert.match(buildFixtureDatabaseIdentitySql(manifest), /system_identifier/u);
  const businessSql = renderCanonicalEventsSql('cash-sale', {
    databaseIdentitySql: buildFixtureDatabaseIdentitySql(manifest),
  });
  assert.match(businessSql, /auth\.uid\(\) IS DISTINCT FROM/u);
  assert.match(businessSql, /SET LOCAL ROLE authenticated/u);
  assert.match(businessSql, /ROLLBACK|COMMIT/u);
  assert.doesNotMatch(businessSql, /fixture_duplicate_guard/u);
  assert.doesNotMatch(businessSql, /INSERT\s+INTO\s+public\.(sales|sale_lines|sale_payments)/iu);
  assert.match(buildFixtureFactsSql('cash-sale'), /sale_payments/u);
  assert.deepEqual(expectedFixtureRowEffects('cash-sale', 'events'), {
    authUsers: 0,
    shops: 0,
    memberships: 0,
    devices: 0,
    sales: 1,
    saleLines: 1,
    salePayments: 1,
    expenses: 0,
    operations: 2,
  });
  assert.throws(
    () =>
      validateFixtureBeforeFacts(
        {
          authUsers: 1,
          shops: 0,
          memberships: 0,
          devices: 0,
          sales: 0,
          saleLines: 0,
          salePayments: 0,
          expenses: 0,
          operations: 0,
        },
        'identity',
      ),
    /precondition/u,
  );
  assert.throws(
    () =>
      validateFixtureBeforeFacts(
        {
          authUsers: 1,
          shops: 1,
          memberships: 1,
          devices: 1,
          sales: 0,
          saleLines: 0,
          salePayments: 0,
          expenses: 0,
          operations: 1,
        },
        'events',
      ),
    /operations/u,
  );
  assert.throws(
    () =>
      validateFixtureApplyRequest({
        scenarioId: 'cash-sale',
        phase: 'events',
        approval: null,
        manifest,
      }),
    /approval/u,
  );
  assert.throws(
    () =>
      validateFixtureApplyRequest({
        scenarioId: 'cash-sale',
        phase: 'events',
        approval: { ...expected, targetDatabase: 'protected' },
        manifest,
      }),
    /targetDatabase/u,
  );
  assert.throws(
    () =>
      validateFixtureApplyRequest({
        scenarioId: 'cash-sale',
        phase: 'events',
        approval: { ...expected, renderedFixtureSqlSha256: '0'.repeat(64) },
        manifest,
      }),
    /renderedFixtureSqlSha256/u,
  );
  assert.throws(
    () => fixtureApprovalExpectations('not-a-fixture', 'events', manifest),
    /No canonical fixture/u,
  );
});

test('fixture receipt history is progressive and blocks a repeated phase after any recorded outcome', () => {
  const receiptPath = join(artifactDir, 'fixture-receipts.jsonl');
  assertFixturePhaseNotPreviouslyAttempted(receiptPath, 'cash-sale', 'events');
  writeFileSync(
    receiptPath,
    `${JSON.stringify({ scenarioId: 'cash-sale', phase: 'events', transactionStatus: 'COMMIT_OUTCOME_UNKNOWN' })}\n`,
    { mode: 0o600 },
  );
  assert.throws(
    () => assertFixturePhaseNotPreviouslyAttempted(receiptPath, 'cash-sale', 'events'),
    /reconcile/u,
  );
  assert.doesNotThrow(() =>
    assertFixturePhaseNotPreviouslyAttempted(receiptPath, 'card-sale', 'events'),
  );
});

test('fixture commit faults have distinct uncertain and post-commit evidence statuses', () => {
  assert.deepEqual(fixtureFailureStatus(false), {
    transactionStatus: 'COMMIT_OUTCOME_UNKNOWN',
    errorCategory: 'DATABASE_CLIENT_FAILURE',
  });
  assert.deepEqual(fixtureFailureStatus(true), {
    transactionStatus: 'COMMITTED_POSTCHECK_FAILURE',
    errorCategory: 'POST_COMMIT_FACT_OBSERVATION_FAILURE',
  });
});
