import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  approvalSourceHashMap,
  targetIdentityFingerprint,
} from './sprint4b-approval-signature.mjs';
import {
  assertExternalLocalExecutionRecordPath,
  LOCAL_REHEARSAL_APPROVAL_POLICY,
  localExecutionRecordSha256,
  verifySprint4BExecutionApproval,
} from './sprint4b-local-rehearsal-approval.mjs';
import {
  APPROVED_FINANCIAL_READER_CATEGORY,
  buildSprint4IdentityAssertion,
  isLocalDisposableOracleIdentityAssertion,
  observeSprint4TargetInContainer,
  renderSprint4IdentityAssertion,
} from './sprint4-test-target-identity.mjs';
import {
  ownerFinancialPerformanceV1Schema,
  validateOwnerFinancialPerformancePeriod,
} from '../packages/sync-contracts/src/owner-financial-performance.ts';
import { ownerFinancialPerformanceGoldenScenarios } from '../packages/sync-contracts/src/owner-financial-performance-golden.ts';
import {
  FINANCIAL_AUTH_FIXTURE_IDENTITIES,
  FIXTURE_SET_ID,
  financialFixtureIdentity,
  financialFixtureSetupSha256,
} from './sprint4b-fixture-setup.run.mjs';

export const FINANCIAL_READER_TEST_CATEGORY = 'database-scoped-financial-reader';
export const FINANCIAL_READER_RESULT_MARKER = 'LUNA_S4_FINANCIAL_READER:';
export const FINANCIAL_ORACLE_RESULT_MARKER = 'LUNA_S4_FINANCIAL_SOURCE_ORACLE:';
export const FINANCIAL_ORACLE_ACL_MARKER = 'LUNA_S4_FINANCIAL_ORACLE_ACL:';
const REPOSITORY_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export function appendFinancialReaderEvidence(path, record) {
  if (!path || !isAbsolute(path))
    refuse('financial reader evidence must use an absolute external path');
  const destination = resolve(path);
  const canonicalPath = join(realpathSync(dirname(destination)), basename(destination));
  const repositoryRootReal = realpathSync(REPOSITORY_ROOT);
  const fromRepo = relative(repositoryRootReal, canonicalPath);
  if (fromRepo === '' || (!fromRepo.startsWith(`..${sep}`) && fromRepo !== '..'))
    refuse('financial reader evidence must be stored outside the repository');
  if (existsSync(canonicalPath)) {
    const stat = lstatSync(canonicalPath);
    if (!stat.isFile() || stat.isSymbolicLink())
      refuse('financial reader evidence path must be a regular non-symlink file');
    if ((stat.mode & 0o077) !== 0)
      refuse('existing financial reader evidence file must be owner-only');
    if (realpathSync(canonicalPath) !== canonicalPath)
      refuse('financial reader evidence file cannot resolve through a symlink');
  }
  appendFileSync(canonicalPath, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'a' });
}

export function buildFinancialReaderEvidenceRecord({
  scenarioId,
  target,
  goldenContractSha256,
  oracleResult,
  readerResult,
  numericComparison,
  authorizationResult,
  executionRecordSha256 = null,
  executionAuthorizationMethod = null,
  executionConfirmation = null,
  failureClassification = null,
  timestamp = new Date().toISOString(),
}) {
  const canonicalJson = (value) =>
    value === null || value === undefined ? null : sha256(JSON.stringify(value));
  return {
    kind: 'sprint4b-financial-reader-scenario-evidence-v1',
    scenarioId,
    targetFingerprint: targetIdentityFingerprint(target),
    executionRecordSha256,
    executionAuthorizationMethod,
    executionConfirmation,
    goldenContractSha256,
    oracleResultSha256: canonicalJson(oracleResult),
    readerResultSha256: canonicalJson(readerResult),
    numericComparison,
    authorizationResult,
    timestamp,
    failureClassification,
  };
}

export function financialReaderExecutionSourceBinding() {
  const sha = (url) =>
    createHash('sha256')
      .update(readFileSync(new URL(url, import.meta.url)))
      .digest('hex');
  return {
    assignmentId: 'LUNA-SPRINT4B-FINAL-DATABASE-REHEARSAL',
    readerRunnerSha256: sha('./sprint4-financial-reader.run.mjs'),
    localApprovalPolicySha256: sha('./sprint4b-local-rehearsal-approval.mjs'),
    targetIdentityModuleSha256: sha('./sprint4-test-target-identity.mjs'),
    migrationSha256: sha(
      '../supabase/migrations/20261107010000_phase_2_sprint_4b_financial_performance.sql',
    ),
    goldenContractSha256: sha(
      '../packages/sync-contracts/src/owner-financial-performance-golden.ts',
    ),
    fixtureSetupSha256: sha('./sprint4b-fixture-setup.run.mjs'),
    renderedFixtureSetupSha256: financialFixtureSetupSha256(),
  };
}
export const FINANCIAL_BASE_ORACLE_RELATIONS = Object.freeze([
  'public.shop_sessions',
  'public.sales',
  'public.sale_lines',
  'public.sale_amendments',
  'public.sale_amendment_lines',
  'public.expenses',
  'public.expense_categories',
  'public.operations',
  'public.sale_payments',
]);

const REQUIRED_SCENARIOS = Object.freeze(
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
    .map(({ id }) => id),
);
const SAFE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SAFE_DATE = /^\d{4}-\d{2}-\d{2}$/u;

function refuse(reason) {
  throw new Error(`Refusing Sprint 4 financial-reader execution: ${reason}.`);
}

function localToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function validatePeriod(fixture) {
  try {
    validateOwnerFinancialPerformancePeriod(
      {
        fromDate: fixture.fromDate,
        toDateExclusive: fixture.toDateExclusive,
      },
      localToday(),
    );
  } catch {
    refuse('fixture period is invalid or extends beyond the current Johannesburg business date');
  }
}

export function validateFinancialReaderApproval(approval) {
  if (!approval || approval.category !== FINANCIAL_READER_TEST_CATEGORY)
    refuse('a named external review record for the financial-reader category is required');
  if (approval.gateAExecutionApproved !== true)
    refuse('a separate Gate A read-only execution approval is required');
  if (
    typeof approval.approver !== 'string' ||
    !approval.approver.trim() ||
    typeof approval.approvalRecord !== 'string' ||
    !approval.approvalRecord.trim()
  )
    refuse('named approver and approval record are required');
  if (!approval.target || typeof approval.target !== 'object' || Array.isArray(approval.target))
    refuse('exact independently reviewed rehearsal target identity is required');
  if (approval.target.database !== 'luna_s4_independent_ledger185_4b_rehearsal1')
    refuse('approved target must be the exact Sprint 4B rehearsal database');
  if (
    !Number.isSafeInteger(approval.target.databaseOid) ||
    approval.target.ledgerCount !== 186 ||
    approval.target.ledgerHead !== '20261107010000'
  )
    refuse('approved target must pin its new OID and post-migration ledger identity');
  if (
    JSON.stringify(approval.sourceBinding) !==
    JSON.stringify(financialReaderExecutionSourceBinding())
  )
    refuse(
      'approval is not bound to exact runner, migration, golden contract, fixture setup, and assignment hashes',
    );
  if (approval.fixtureSetId !== FIXTURE_SET_ID)
    refuse('the approved pre-seeded fixture set identity is not the reviewed numeric fixture set');
  if (
    !approval.fixtures ||
    typeof approval.fixtures !== 'object' ||
    Array.isArray(approval.fixtures)
  )
    refuse('a pre-seeded fixture registry is required');
  const keys = Object.keys(approval.fixtures).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...REQUIRED_SCENARIOS].sort()))
    refuse('fixture registry must contain the exact source-controlled scenario set');
  for (const scenarioId of REQUIRED_SCENARIOS) {
    const fixture = approval.fixtures[scenarioId];
    const golden = ownerFinancialPerformanceGoldenScenarios.find(({ id }) => id === scenarioId);
    if (
      !fixture ||
      !SAFE_UUID.test(fixture.shopId) ||
      !SAFE_UUID.test(fixture.ownerUserId) ||
      !SAFE_DATE.test(fixture.fromDate) ||
      !SAFE_DATE.test(fixture.toDateExclusive) ||
      Date.parse(`${fixture.toDateExclusive}T00:00:00Z`) <=
        Date.parse(`${fixture.fromDate}T00:00:00Z`)
    )
      refuse(`fixture ${scenarioId} has invalid typed identifiers or dates`);
    if (golden?.executionClass === 'CANONICAL_FIXTURE') {
      const expectedIdentity = financialFixtureIdentity(scenarioId);
      if (
        fixture.fixtureId !== golden.fixtureId ||
        fixture.shopId !== expectedIdentity.shop ||
        fixture.ownerUserId !== expectedIdentity.owner
      )
        refuse(
          `fixture ${scenarioId} identity differs from the exact source-controlled canonical setup`,
        );
    }
    validatePeriod(fixture);
    if (scenarioId === 'worker-authorization' && !SAFE_UUID.test(fixture.workerUserId ?? ''))
      refuse('worker fixture identity is required');
    if (scenarioId === 'revoked-owner' && !SAFE_UUID.test(fixture.revokedOwnerUserId ?? ''))
      refuse('revoked Owner fixture identity is required');
    if (scenarioId === 'other-shop-isolation' && !SAFE_UUID.test(fixture.otherShopId ?? ''))
      refuse('other-shop fixture identity is required');
    if (
      scenarioId === 'other-shop-isolation' &&
      !SAFE_UUID.test(fixture.otherShopOwnerUserId ?? '')
    )
      refuse('other-shop Owner identity is required');
    if (['worker-authorization', 'revoked-owner', 'other-shop-isolation'].includes(scenarioId)) {
      const expected = FINANCIAL_AUTH_FIXTURE_IDENTITIES;
      const fixedIdentity = {
        shopId: expected.shopId,
        ownerUserId: expected.ownerUserId,
        ...(scenarioId === 'worker-authorization' ? { workerUserId: expected.workerUserId } : {}),
        ...(scenarioId === 'revoked-owner'
          ? { revokedOwnerUserId: expected.revokedOwnerUserId }
          : {}),
        ...(scenarioId === 'other-shop-isolation'
          ? {
              otherShopId: expected.otherShopId,
              otherShopOwnerUserId: expected.otherShopOwnerUserId,
            }
          : {}),
      };
      if (Object.entries(fixedIdentity).some(([key, value]) => fixture[key] !== value))
        refuse(
          `${scenarioId} identity differs from the exact source-controlled authorization setup`,
        );
    }
  }
  return approval;
}

function quotePsql(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function buildFinancialReaderSql(
  fixture,
  { actorUserId = fixture.ownerUserId, shopId = fixture.shopId, identityAssertion = '' } = {},
) {
  validatePeriod(fixture);
  for (const [name, value] of Object.entries({
    actorUserId,
    shopId,
    fromDate: fixture.fromDate,
    toDateExclusive: fixture.toDateExclusive,
  })) {
    if (name.endsWith('Date') || name === 'fromDate' || name === 'toDateExclusive') {
      if (!SAFE_DATE.test(value)) refuse(`${name} is not an ISO business date`);
    } else if (!SAFE_UUID.test(value)) refuse(`${name} is not a UUID`);
  }
  // This is the only role transition permitted by the pre-approved executor
  // graph: a fixed SET LOCAL ROLE authenticated inside a read-only transaction.
  // There is no caller-supplied SQL, role, function name, or SET ROLE value.
  const identitySql = renderSprint4IdentityAssertion(identityAssertion);
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='12s';
SET LOCAL lock_timeout='1s';
${identitySql}
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role','authenticated',true);
SELECT set_config('request.jwt.claim.sub',${quotePsql(actorUserId)},true);
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',${quotePsql(actorUserId)},'role','authenticated','aud','authenticated')::text,true);
SELECT ${quotePsql(FINANCIAL_READER_RESULT_MARKER)} || public.owner_financial_performance_v1(
  ${quotePsql(shopId)}::uuid, ${quotePsql(fixture.fromDate)}::date, ${quotePsql(fixture.toDateExclusive)}::date
)::text;
${identitySql}
ROLLBACK;`;
}

export function buildRepeatedFinancialReaderSql(fixture, identityAssertion = '') {
  validatePeriod(fixture);
  for (const [name, value] of Object.entries({
    shopId: fixture.shopId,
    ownerUserId: fixture.ownerUserId,
    fromDate: fixture.fromDate,
    toDateExclusive: fixture.toDateExclusive,
  })) {
    if (name === 'fromDate' || name === 'toDateExclusive') {
      if (!SAFE_DATE.test(value)) refuse(`${name} is not a safe business date`);
    } else if (!SAFE_UUID.test(value)) refuse(`${name} is not a UUID`);
  }
  const identitySql = renderSprint4IdentityAssertion(identityAssertion);
  const call = `public.owner_financial_performance_v1(${quotePsql(fixture.shopId)}::uuid,${quotePsql(fixture.fromDate)}::date,${quotePsql(fixture.toDateExclusive)}::date)`;
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='12s'; SET LOCAL lock_timeout='1s';
${identitySql}
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role','authenticated',true);
SELECT set_config('request.jwt.claim.sub',${quotePsql(fixture.ownerUserId)},true);
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',${quotePsql(fixture.ownerUserId)},'role','authenticated','aud','authenticated')::text,true);
SELECT ${quotePsql(FINANCIAL_READER_RESULT_MARKER)}||jsonb_build_object('first',${call},'second',${call})::text;
${identitySql}
ROLLBACK;`;
}

export function parseRepeatedFinancialReaderResult(stdout, expectedShopId, expectedPeriod) {
  const rows = String(stdout ?? '')
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(FINANCIAL_READER_RESULT_MARKER));
  if (rows.length !== 1) refuse(`expected one repeated-reader proof, received ${rows.length}`);
  let pair;
  try {
    pair = JSON.parse(rows[0].slice(FINANCIAL_READER_RESULT_MARKER.length));
  } catch {
    refuse('repeated-reader result is invalid JSON');
  }
  const first = ownerFinancialPerformanceV1Schema.safeParse(pair?.first);
  const second = ownerFinancialPerformanceV1Schema.safeParse(pair?.second);
  if (
    !first.success ||
    !second.success ||
    first.data.shopId !== expectedShopId ||
    second.data.shopId !== expectedShopId ||
    first.data.period.from !== expectedPeriod.fromDate ||
    second.data.period.from !== expectedPeriod.fromDate
  )
    refuse('repeated-reader results do not match the typed shop and period contract');
  return { first: first.data, second: second.data };
}

export function buildFinancialReaderAclProofSql(identityAssertion = '') {
  const identitySql = renderSprint4IdentityAssertion(identityAssertion);
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='3s';
SET LOCAL lock_timeout='1s';
${identitySql}
SELECT ${quotePsql(FINANCIAL_READER_RESULT_MARKER)} || jsonb_build_object(
  'signature','public.owner_financial_performance_v1(uuid,date,date)',
  'authenticated',has_function_privilege('authenticated','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE'),
  'anon',has_function_privilege('anon','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE'),
  'service_role',has_function_privilege('service_role','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE'),
  'securityDefiner',p.prosecdef,
  'stable',p.provolatile='s',
  'searchPathPinned',p.proconfig @> array['search_path=""']::text[]
)::text
FROM pg_catalog.pg_proc p
WHERE p.oid='public.owner_financial_performance_v1(uuid,date,date)'::regprocedure;
${identitySql}
ROLLBACK;`;
}

export function buildFinancialOracleAclProofSql(identityAssertion = '') {
  const identitySql = renderSprint4IdentityAssertion(identityAssertion);
  const relations = FINANCIAL_BASE_ORACLE_RELATIONS.map((relation) => {
    const [schema, table] = relation.split('.');
    return `'${relation}',has_table_privilege('authenticated','${schema}.${table}','SELECT')`;
  }).join(',');
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='3s';
SET LOCAL lock_timeout='1s';
${identitySql}
SET LOCAL ROLE authenticated;
SELECT '${FINANCIAL_ORACLE_ACL_MARKER}'||jsonb_build_object('role',current_user,'relations',jsonb_build_object(${relations}),'refundOracleAllowed',false)::text;
${identitySql}
ROLLBACK;`;
}

export function parseFinancialOracleAclProof(stdout) {
  const rows = String(stdout ?? '')
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(FINANCIAL_ORACLE_ACL_MARKER));
  if (rows.length !== 1) refuse('expected one base-oracle ACL proof');
  let proof;
  try {
    proof = JSON.parse(rows[0].slice(FINANCIAL_ORACLE_ACL_MARKER.length));
  } catch {
    refuse('base-oracle ACL proof is malformed');
  }
  if (
    proof.role !== 'authenticated' ||
    proof.refundOracleAllowed !== false ||
    !proof.relations ||
    Object.keys(proof.relations).sort().join('|') !==
      [...FINANCIAL_BASE_ORACLE_RELATIONS].sort().join('|') ||
    Object.values(proof.relations).some((allowed) => allowed !== true)
  )
    refuse(
      'authenticated role lacks SELECT on an exact base-oracle table or proof includes unauthorized fallback',
    );
  return proof;
}

/**
 * Restricted base oracle. It reads only public, canonical source tables used by
 * the eight base fixtures. Refund, costing, loss, and expense-correction facts
 * require separate ACL-reviewed oracle templates and are deliberately omitted.
 */
export function buildFinancialSourceOracleSql(
  fixture,
  identityAssertion,
  { localDisposableAdminOracle = false } = {},
) {
  validatePeriod(fixture);
  if (localDisposableAdminOracle && !isLocalDisposableOracleIdentityAssertion(identityAssertion))
    refuse('admin source oracle is limited to its fixed LOCAL_DISPOSABLE_TEST identity assertion');
  const identitySql = renderSprint4IdentityAssertion(identityAssertion);
  for (const [name, value] of Object.entries({
    shopId: fixture.shopId,
    fromDate: fixture.fromDate,
    toDateExclusive: fixture.toDateExclusive,
  }))
    if (name === 'shopId' ? !SAFE_UUID.test(value) : !SAFE_DATE.test(value))
      refuse(`${name} is not a safe fixture value`);
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='12s';
SET LOCAL lock_timeout='1s';
${identitySql}
${localDisposableAdminOracle ? '' : 'SET LOCAL ROLE authenticated;'}
SELECT set_config('request.jwt.claim.role','authenticated',true);
SELECT set_config('request.jwt.claim.sub',${quotePsql(fixture.ownerUserId)},true);
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',${quotePsql(fixture.ownerUserId)},'role','authenticated','aud','authenticated')::text,true);
WITH sessions AS MATERIALIZED (
  SELECT id,business_date,state FROM public.shop_sessions WHERE shop_id=${quotePsql(fixture.shopId)}::uuid
    AND business_date>=${quotePsql(fixture.fromDate)}::date AND business_date<${quotePsql(fixture.toDateExclusive)}::date
), original AS (
  SELECT l.product_kind,coalesce(sum(l.line_total_cents::numeric),0) amount
    FROM public.sales s JOIN sessions x ON x.id=s.shop_session_id
    JOIN public.sale_lines l ON l.shop_id=s.shop_id AND l.sale_id=s.id
   WHERE s.shop_id=${quotePsql(fixture.shopId)}::uuid GROUP BY l.product_kind
), corrections AS (
  SELECT l.product_kind,coalesce(sum(l.line_total_cents::numeric*CASE l.line_role WHEN 'reversed' THEN -1 ELSE 1 END),0) amount
    FROM public.sale_amendments a JOIN sessions x ON x.id=a.event_session_id
    JOIN public.sale_amendment_lines l ON l.shop_id=a.shop_id AND l.amendment_id=a.id
   WHERE a.shop_id=${quotePsql(fixture.shopId)}::uuid AND a.amendment_kind='correction' GROUP BY l.product_kind
), expenses AS (
  SELECT e.amount_cents::numeric amount,
    (e.shop_session_id IS NOT NULL AND s.business_date IS DISTINCT FROM e.business_date) date_mismatch
    FROM public.expenses e JOIN public.expense_categories c ON c.code=e.category_code
    JOIN public.operations o ON o.shop_id=e.shop_id AND o.operation_id=e.operation_id
    LEFT JOIN public.shop_sessions s ON s.shop_id=e.shop_id AND s.id=e.shop_session_id
   WHERE e.shop_id=${quotePsql(fixture.shopId)}::uuid
     AND (CASE WHEN e.shop_session_id IS NULL THEN e.business_date ELSE s.business_date END)>=${quotePsql(fixture.fromDate)}::date
     AND (CASE WHEN e.shop_session_id IS NULL THEN e.business_date ELSE s.business_date END)<${quotePsql(fixture.toDateExclusive)}::date
     AND c.is_operating_expense AND NOT c.requires_purchase AND e.purchase_id IS NULL
     AND o.operation_type IN ('expense.record','owner.expense.record_off_session')
), tenders AS (
  SELECT p.method,coalesce(sum(p.amount_cents::numeric),0) amount FROM public.sales s JOIN sessions x ON x.id=s.shop_session_id
    JOIN public.sale_payments p ON p.shop_id=s.shop_id AND p.sale_id=s.id
   WHERE s.shop_id=${quotePsql(fixture.shopId)}::uuid GROUP BY p.method
), anomaly AS (
  SELECT count(*) FILTER(WHERE a.amendment_kind='refund')::text refunds,
    count(*) FILTER(WHERE a.amendment_kind NOT IN ('correction','refund'))::text unsupported
    FROM public.sale_amendments a JOIN sessions x ON x.id=a.event_session_id WHERE a.shop_id=${quotePsql(fixture.shopId)}::uuid
)
SELECT '${FINANCIAL_ORACLE_RESULT_MARKER}'||jsonb_build_object(
 'physicalOriginalGrossCents',coalesce((SELECT sum(amount) FROM original WHERE product_kind='physical'),0)::text,
 'physicalSignedCorrectionsCents',coalesce((SELECT sum(amount) FROM corrections WHERE product_kind='physical'),0)::text,
 'physicalCompletedRefundCents','0',
 'digitalOriginalGrossCents',coalesce((SELECT sum(amount) FROM original WHERE product_kind='digital_service'),0)::text,
 'digitalSignedCorrectionsCents',coalesce((SELECT sum(amount) FROM corrections WHERE product_kind='digital_service'),0)::text,
 'digitalCompletedRefundCents','0',
 'requiredCostEventCount','0','coveredCostEventCount','0','missingCostEventCount','0','costingActivated',false,
 'sessionCount',(SELECT count(*)::text FROM sessions),
 'openSessionCount',(SELECT count(*) FILTER(WHERE state<>'closed')::text FROM sessions),
 'physicalCogsCents',null,
 'operatingExpenseOriginalCents',coalesce((SELECT sum(amount) FROM expenses),0)::text,
 'operatingExpenseCorrectionDeltaCents','0',
 'expenseDateMismatchCount',(SELECT count(*) FILTER(WHERE date_mismatch)::text FROM expenses),
 'invalidExpenseCorrectionCount','0','expenseCorrectionReconciliation',
   CASE WHEN EXISTS(SELECT 1 FROM expenses WHERE date_mismatch) THEN 'INCOMPLETE' ELSE 'PASS' END,
 'cashTenderEffectCents',coalesce((SELECT sum(amount) FROM tenders WHERE method='cash'),0)::text,
 'cardTenderEffectCents',coalesce((SELECT sum(amount) FROM tenders WHERE method='card'),0)::text,
 'customerCreditTenderEffectCents',coalesce((SELECT sum(amount) FROM tenders WHERE method='credit'),0)::text,
 'creditRepaymentsCollectedCents','0',
 'inventoryWriteOffCents',null,'inventoryNegativeAdjustmentCents',null,'inventoryConversionLossCents',null,'inventoryUnknownCostCount',null,
 'baseOracleEligibility',jsonb_build_object('refundAmendments',(SELECT refunds FROM anomaly),'unsupportedAmendments',(SELECT unsupported FROM anomaly))
)::text;
${identitySql}
ROLLBACK;`;
}

export function parseFinancialSourceOracle(stdout) {
  const rows = String(stdout ?? '')
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(FINANCIAL_ORACLE_RESULT_MARKER));
  if (rows.length !== 1)
    refuse(`expected one independent source-oracle result, received ${rows.length}`);
  let oracle;
  try {
    oracle = JSON.parse(rows[0].slice(FINANCIAL_ORACLE_RESULT_MARKER.length));
  } catch {
    refuse('source-oracle output is not valid JSON');
  }
  if (
    oracle.baseOracleEligibility?.refundAmendments !== '0' ||
    oracle.baseOracleEligibility?.unsupportedAmendments !== '0'
  )
    refuse(
      'restricted base source oracle is only valid for fixtures without refunds or unsupported amendments',
    );
  for (const key of [
    'physicalOriginalGrossCents',
    'physicalSignedCorrectionsCents',
    'physicalCompletedRefundCents',
    'digitalOriginalGrossCents',
    'digitalSignedCorrectionsCents',
    'digitalCompletedRefundCents',
    'operatingExpenseOriginalCents',
    'operatingExpenseCorrectionDeltaCents',
    'cashTenderEffectCents',
    'cardTenderEffectCents',
    'customerCreditTenderEffectCents',
    'creditRepaymentsCollectedCents',
  ])
    if (!/^-?\d+$/u.test(oracle?.[key] ?? ''))
      refuse(`source-oracle ${key} is not exact integer cents`);
  if (
    !/^-?\d+$/u.test(oracle.requiredCostEventCount ?? '') ||
    !/^-?\d+$/u.test(oracle.coveredCostEventCount ?? '') ||
    !/^-?\d+$/u.test(oracle.missingCostEventCount ?? '') ||
    !/^\d+$/u.test(oracle.sessionCount ?? '') ||
    !/^\d+$/u.test(oracle.openSessionCount ?? '') ||
    typeof oracle.costingActivated !== 'boolean' ||
    !/^\d+$/u.test(oracle.expenseDateMismatchCount ?? '') ||
    !/^\d+$/u.test(oracle.invalidExpenseCorrectionCount ?? '') ||
    !['PASS', 'INCOMPLETE', 'MISMATCH'].includes(oracle.expenseCorrectionReconciliation) ||
    (oracle.physicalCogsCents !== null && !/^-?\d+$/u.test(oracle.physicalCogsCents))
  )
    refuse('source-oracle cost coverage values are invalid');
  for (const key of [
    'inventoryWriteOffCents',
    'inventoryNegativeAdjustmentCents',
    'inventoryConversionLossCents',
  ])
    if (oracle[key] !== null && !/^-?\d+$/u.test(oracle[key]))
      refuse(`source-oracle ${key} is not integer cents or null`);
  if (
    oracle.inventoryUnknownCostCount !== null &&
    !/^\d+$/u.test(oracle.inventoryUnknownCostCount ?? '')
  )
    refuse('source-oracle inventory unknown-cost count is invalid');
  const cents = (value, label) => {
    if (!/^-?\d+$/u.test(value ?? '')) refuse(`source-oracle ${label} is not exact integer cents`);
    return BigInt(value);
  };
  const physicalNet =
    cents(oracle.physicalOriginalGrossCents, 'physical original') +
    cents(oracle.physicalSignedCorrectionsCents, 'physical correction') -
    cents(oracle.physicalCompletedRefundCents, 'physical completed refund');
  const digitalNet =
    cents(oracle.digitalOriginalGrossCents, 'digital original') +
    cents(oracle.digitalSignedCorrectionsCents, 'digital correction') -
    cents(oracle.digitalCompletedRefundCents, 'digital completed refund');
  const expenseTotal =
    cents(oracle.operatingExpenseOriginalCents, 'expense original') +
    cents(oracle.operatingExpenseCorrectionDeltaCents, 'expense correction');
  oracle.physicalNetRecognizedSalesCents = physicalNet.toString();
  oracle.digitalTransactionValueCents = digitalNet.toString();
  oracle.operatingExpenseTotalCents = expenseTotal.toString();
  oracle.physicalGrossProfitCents =
    oracle.physicalCogsCents === null
      ? null
      : (physicalNet - cents(oracle.physicalCogsCents, 'physical COGS')).toString();
  oracle.physicalCogsAvailability = !oracle.costingActivated
    ? 'UNKNOWN'
    : BigInt(oracle.missingCostEventCount) > 0n
      ? 'PARTIAL'
      : 'AVAILABLE';
  oracle.physicalGrossProfitAvailability =
    BigInt(oracle.openSessionCount) > 0n ? 'PARTIAL' : oracle.physicalCogsAvailability;
  const salesCompleteness = BigInt(oracle.openSessionCount) > 0n ? 'PARTIAL' : 'AVAILABLE';
  oracle.inventoryLossAvailability = !oracle.costingActivated
    ? 'UNKNOWN'
    : oracle.inventoryUnknownCostCount !== null && BigInt(oracle.inventoryUnknownCostCount) > 0n
      ? 'PARTIAL'
      : 'AVAILABLE';
  oracle.componentCompleteness = {
    physicalSales: salesCompleteness,
    physicalCogs: oracle.physicalCogsAvailability,
    operatingExpenses:
      oracle.expenseCorrectionReconciliation === 'MISMATCH' ? 'INTEGRITY_ERROR' : 'AVAILABLE',
    collections: BigInt(oracle.openSessionCount) > 0n ? 'PARTIAL' : 'AVAILABLE',
    creditRepayments:
      BigInt(oracle.openSessionCount) > 0n
        ? 'PARTIAL'
        : BigInt(oracle.sessionCount) > 0n
          ? 'AVAILABLE'
          : 'UNAVAILABLE',
    inventoryLosses: oracle.inventoryLossAvailability,
    digitalSales: salesCompleteness,
  };
  oracle.reconciliation = {
    sales: BigInt(oracle.openSessionCount) > 0n ? 'INCOMPLETE' : 'PASS',
    physicalSalesCrossCheck: 'PASS',
    expenseCorrections: oracle.expenseCorrectionReconciliation,
    profitability: 'PASS',
    credit:
      BigInt(oracle.openSessionCount) > 0n
        ? 'INCOMPLETE'
        : BigInt(oracle.sessionCount) > 0n
          ? 'PASS'
          : 'PASS',
    tenders: BigInt(oracle.openSessionCount) > 0n ? 'PARTIAL' : 'AVAILABLE',
  };
  oracle.completenessStatus =
    BigInt(oracle.openSessionCount) > 0n
      ? 'INCOMPLETE'
      : !oracle.costingActivated ||
          BigInt(oracle.missingCostEventCount) > 0n ||
          oracle.expenseCorrectionReconciliation !== 'PASS'
        ? 'PARTIAL'
        : 'OK';
  return oracle;
}

export function assertFinancialReaderMatchesSourceOracle(report, oracle) {
  const equal = (actual, expected, label) => {
    if (actual !== expected) refuse(`${label} differs from independent source-table oracle`);
  };
  equal(
    report.revenue.physicalOriginalGrossCents,
    oracle.physicalOriginalGrossCents,
    'physical original sales',
  );
  equal(
    report.revenue.signedCorrectionEffectsCents,
    oracle.physicalSignedCorrectionsCents,
    'physical corrections',
  );
  equal(
    report.revenue.completedRefundPrincipalCents,
    oracle.physicalCompletedRefundCents,
    'physical completed refunds',
  );
  equal(
    report.revenue.physicalNetRecognizedSalesCents,
    oracle.physicalNetRecognizedSalesCents,
    'physical net sales',
  );
  equal(
    report.revenue.digitalOriginalGrossCents,
    oracle.digitalOriginalGrossCents,
    'digital original sales',
  );
  equal(
    report.revenue.digitalSignedCorrectionEffectsCents,
    oracle.digitalSignedCorrectionsCents,
    'digital corrections',
  );
  equal(
    report.revenue.digitalCompletedRefundPrincipalCents,
    oracle.digitalCompletedRefundCents,
    'digital completed refunds',
  );
  equal(
    report.revenue.digitalTransactionValueCents,
    oracle.digitalTransactionValueCents,
    'digital transaction value',
  );
  equal(
    report.operatingExpenses.originalCents,
    oracle.operatingExpenseOriginalCents,
    'operating expense facts',
  );
  equal(
    report.operatingExpenses.correctionDeltaCents,
    oracle.operatingExpenseCorrectionDeltaCents,
    'expense corrections',
  );
  equal(
    report.operatingExpenses.totalCents,
    oracle.operatingExpenseTotalCents,
    'operating expense total',
  );
  equal(
    String(report.operatingExpenses.sessionDateMismatchCount),
    oracle.expenseDateMismatchCount,
    'session expense date attribution count',
  );
  equal(
    report.collections.cashTenderEffectCents,
    oracle.cashTenderEffectCents,
    'cash tender effect',
  );
  equal(
    report.collections.cardTenderEffectCents,
    oracle.cardTenderEffectCents,
    'card tender effect',
  );
  equal(
    report.collections.customerCreditTenderEffectCents,
    oracle.customerCreditTenderEffectCents,
    'customer-credit tender effect',
  );
  equal(
    report.collections.creditRepaymentsCollectedCents,
    oracle.creditRepaymentsCollectedCents,
    'credit repayment collection',
  );
  for (const [reportKey, oracleKey] of [
    ['writeOffCents', 'inventoryWriteOffCents'],
    ['negativeCountAdjustmentCents', 'inventoryNegativeAdjustmentCents'],
    ['conversionLossCents', 'inventoryConversionLossCents'],
    ['unknownCostCount', 'inventoryUnknownCostCount'],
  ])
    equal(
      report.inventoryLosses[reportKey] == null ? null : String(report.inventoryLosses[reportKey]),
      oracle[oracleKey],
      `inventory loss ${reportKey}`,
    );
  if (oracle.physicalCogsCents === null) {
    if (
      report.physicalCogs.amountCents !== null ||
      report.physicalCogs.grossProfitCents !== null ||
      report.physicalCogs.availability !== oracle.physicalCogsAvailability ||
      report.physicalCogs.grossProfitAvailability !== oracle.physicalGrossProfitAvailability
    )
      refuse(
        'reader reported complete COGS although independent movement-cost coverage is unavailable',
      );
  } else {
    equal(report.physicalCogs.amountCents, oracle.physicalCogsCents, 'physical COGS');
    equal(
      report.physicalCogs.grossProfitCents,
      oracle.physicalGrossProfitCents,
      'physical gross profit',
    );
  }
  return true;
}

/** Compare the independently authored fixture contract, raw-source oracle, and reader. */
export function assertFinancialGoldenThreeWay(golden, report, oracle) {
  if (!golden || golden.executionClass !== 'CANONICAL_FIXTURE' || !golden.expected)
    refuse('scenario has no executable numeric golden contract');
  assertFinancialReaderMatchesSourceOracle(report, oracle);
  const e = golden.expected;
  const triples = [
    [
      'physicalOriginalGrossCents',
      e.physicalOriginalGrossCents,
      oracle.physicalOriginalGrossCents,
      report.revenue.physicalOriginalGrossCents,
    ],
    [
      'physicalSignedCorrectionEffectsCents',
      e.physicalSignedCorrectionEffectsCents,
      oracle.physicalSignedCorrectionsCents,
      report.revenue.signedCorrectionEffectsCents,
    ],
    [
      'physicalCompletedRefundPrincipalCents',
      e.physicalCompletedRefundPrincipalCents,
      oracle.physicalCompletedRefundCents,
      report.revenue.completedRefundPrincipalCents,
    ],
    [
      'physicalNetRecognizedSalesCents',
      e.physicalNetRecognizedSalesCents,
      oracle.physicalNetRecognizedSalesCents,
      report.revenue.physicalNetRecognizedSalesCents,
    ],
    [
      'physicalCogsCents',
      e.physicalCogsCents,
      oracle.physicalCogsCents,
      report.physicalCogs.amountCents,
    ],
    [
      'physicalGrossProfitCents',
      e.physicalGrossProfitCents,
      oracle.physicalGrossProfitCents,
      report.physicalCogs.grossProfitCents,
    ],
    [
      'operatingExpenseOriginalCents',
      e.operatingExpenseOriginalCents,
      oracle.operatingExpenseOriginalCents,
      report.operatingExpenses.originalCents,
    ],
    [
      'operatingExpenseCorrectionDeltaCents',
      e.operatingExpenseCorrectionDeltaCents,
      oracle.operatingExpenseCorrectionDeltaCents,
      report.operatingExpenses.correctionDeltaCents,
    ],
    [
      'operatingExpenseTotalCents',
      e.operatingExpenseTotalCents,
      oracle.operatingExpenseTotalCents,
      report.operatingExpenses.totalCents,
    ],
    [
      'digitalOriginalGrossCents',
      e.digitalOriginalGrossCents,
      oracle.digitalOriginalGrossCents,
      report.revenue.digitalOriginalGrossCents,
    ],
    [
      'digitalSignedCorrectionEffectsCents',
      e.digitalSignedCorrectionEffectsCents,
      oracle.digitalSignedCorrectionsCents,
      report.revenue.digitalSignedCorrectionEffectsCents,
    ],
    [
      'digitalCompletedRefundPrincipalCents',
      e.digitalCompletedRefundPrincipalCents,
      oracle.digitalCompletedRefundCents,
      report.revenue.digitalCompletedRefundPrincipalCents,
    ],
    [
      'digitalTransactionValueCents',
      e.digitalTransactionValueCents,
      oracle.digitalTransactionValueCents,
      report.revenue.digitalTransactionValueCents,
    ],
    [
      'cashTenderEffectCents',
      e.cashTenderEffectCents,
      oracle.cashTenderEffectCents,
      report.collections.cashTenderEffectCents,
    ],
    [
      'cardTenderEffectCents',
      e.cardTenderEffectCents,
      oracle.cardTenderEffectCents,
      report.collections.cardTenderEffectCents,
    ],
    [
      'customerCreditTenderEffectCents',
      e.customerCreditTenderEffectCents,
      oracle.customerCreditTenderEffectCents,
      report.collections.customerCreditTenderEffectCents,
    ],
    [
      'creditRepaymentsCollectedCents',
      e.creditRepaymentsCollectedCents,
      oracle.creditRepaymentsCollectedCents,
      report.collections.creditRepaymentsCollectedCents,
    ],
    [
      'inventoryWriteOffCents',
      e.inventoryWriteOffCents,
      oracle.inventoryWriteOffCents,
      report.inventoryLosses.writeOffCents,
    ],
    [
      'inventoryNegativeAdjustmentCents',
      e.inventoryNegativeAdjustmentCents,
      oracle.inventoryNegativeAdjustmentCents,
      report.inventoryLosses.negativeCountAdjustmentCents,
    ],
    [
      'inventoryConversionLossCents',
      e.inventoryConversionLossCents,
      oracle.inventoryConversionLossCents,
      report.inventoryLosses.conversionLossCents,
    ],
  ];
  for (const [label, expected, source, actual] of triples) {
    if (expected === null) {
      if (source !== null || actual !== null)
        refuse(`${golden.id} ${label} must remain unknown/null`);
    } else if (expected !== source || source !== actual) {
      refuse(`${golden.id} ${label} disagrees across golden, source oracle, and reader`);
    }
  }
  const oracleUnknownLosses =
    oracle.inventoryUnknownCostCount === null ? null : Number(oracle.inventoryUnknownCostCount);
  if (
    e.inventoryUnknownCostCount !== oracleUnknownLosses ||
    report.inventoryLosses.unknownCostCount !== e.inventoryUnknownCostCount
  )
    refuse(
      `${golden.id} inventoryUnknownCostCount differs across golden, source oracle, and reader`,
    );
  if (report.completeness.status !== e.completeness)
    refuse(`${golden.id} completeness differs from the numeric golden contract`);
  if (report.completeness.status !== oracle.completenessStatus)
    refuse(`${golden.id} completeness differs from the source-table coverage state`);
  if (report.operatingExpenses.correctionReconciliation !== oracle.expenseCorrectionReconciliation)
    refuse(`${golden.id} expense-correction reconciliation differs from source integrity`);
  if (
    report.physicalCogs.availability !== e.physicalCogsAvailability ||
    report.physicalCogs.grossProfitAvailability !== e.physicalGrossProfitAvailability
  )
    refuse(`${golden.id} COGS or gross-profit availability differs from numeric contract`);
  for (const [component, expected] of Object.entries(e.reconciliation)) {
    if (oracle.reconciliation[component] !== expected)
      refuse(`${golden.id} ${component} reconciliation differs from the source-table oracle`);
    if (report.reconciliation[component] !== expected)
      refuse(`${golden.id} ${component} reconciliation differs from the numeric golden contract`);
  }
  if (report.collections.creditRepaymentsCollectedCents !== e.creditRepaymentsCollectedCents)
    refuse(`${golden.id} credit repayment disclosure differs from the golden contract`);
  for (const [component, expected] of Object.entries(e.componentCompleteness)) {
    if (oracle.componentCompleteness[component] !== expected)
      refuse(`${golden.id} ${component} completeness differs from source-table coverage`);
    if (report.completeness[component] !== expected)
      refuse(`${golden.id} ${component} completeness differs from source-table coverage`);
  }
  if (report.operatingExpenses.availability !== e.componentCompleteness.operatingExpenses)
    refuse(`${golden.id} expense availability differs from the numeric contract`);
  if (report.collections.availability !== e.componentCompleteness.collections)
    refuse(`${golden.id} collection availability differs from the numeric contract`);
  if (report.collections.creditRepaymentAvailability !== e.componentCompleteness.creditRepayments)
    refuse(`${golden.id} credit-repayment availability differs from the numeric contract`);
  if (report.inventoryLosses.availability !== e.componentCompleteness.inventoryLosses)
    refuse(`${golden.id} inventory-loss availability differs from the numeric contract`);
  if (report.revenue.digitalDisclosure.length === 0)
    refuse(`${golden.id} is missing the digital accounting disclosure`);
  if (
    report.collections.repaymentsAreRevenue !== false ||
    report.collections.cardRepaymentsCreateCashMovement !== false
  )
    refuse(`${golden.id} incorrectly recognizes repayment as revenue or card cash`);
  return true;
}

export function buildFinancialReaderDeniedSql(
  fixture,
  actorUserId,
  classification,
  identityAssertion = '',
) {
  validatePeriod(fixture);
  for (const [name, value] of Object.entries({ actorUserId, shopId: fixture.shopId }))
    if (!SAFE_UUID.test(value)) refuse(`${name} is not a UUID`);
  if (!SAFE_DATE.test(fixture.fromDate) || !SAFE_DATE.test(fixture.toDateExclusive))
    refuse('denied-reader period is not ISO dates');
  if (
    classification === 'OTHER_SHOP_OWNER' &&
    (!SAFE_UUID.test(fixture.otherShopId ?? '') || fixture.otherShopId === fixture.shopId)
  )
    refuse('other-shop denial requires a distinct, valid Owner shop identity');
  const expectedMembership =
    classification === 'WORKER'
      ? `m.shop_id=${quotePsql(fixture.shopId)}::uuid AND m.role='worker' AND m.revoked_at IS NULL`
      : classification === 'REVOKED_OWNER'
        ? `m.shop_id=${quotePsql(fixture.shopId)}::uuid AND m.role='owner' AND m.revoked_at IS NOT NULL`
        : classification === 'OTHER_SHOP_OWNER'
          ? `m.shop_id=${quotePsql(fixture.otherShopId)}::uuid AND m.role='owner' AND m.revoked_at IS NULL`
          : null;
  if (!expectedMembership) refuse('denial classification must match a reviewed actor fixture');
  const identitySql = renderSprint4IdentityAssertion(identityAssertion);
  const body = [
    'DECLARE caught_state text := NULL; caught_message text := NULL;',
    'BEGIN',
    `  IF auth.uid() IS DISTINCT FROM ${quotePsql(actorUserId)}::uuid OR current_setting('request.jwt.claim.role',true) <> 'authenticated' OR current_setting('request.jwt.claims',true)::jsonb->>'sub' <> ${quotePsql(actorUserId)} OR current_setting('request.jwt.claims',true)::jsonb->>'role' <> 'authenticated' OR NOT has_function_privilege('authenticated','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE') THEN RAISE EXCEPTION 'denial proof precondition failed: actor, claims, or function privilege'; END IF;`,
    `  IF NOT EXISTS (SELECT 1 FROM public.shop_memberships m WHERE m.user_id=${quotePsql(actorUserId)}::uuid AND ${expectedMembership}) THEN RAISE EXCEPTION 'denial proof membership classification mismatch'; END IF;`,
    classification === 'OTHER_SHOP_OWNER'
      ? `  IF EXISTS (SELECT 1 FROM public.shop_memberships m WHERE m.user_id=${quotePsql(actorUserId)}::uuid AND m.shop_id=${quotePsql(fixture.shopId)}::uuid AND m.revoked_at IS NULL) THEN RAISE EXCEPTION 'other-shop actor unexpectedly belongs to requested shop'; END IF;`
      : '',
    '  BEGIN',
    `    PERFORM public.owner_financial_performance_v1(${quotePsql(fixture.shopId)}::uuid, ${quotePsql(fixture.fromDate)}::date, ${quotePsql(fixture.toDateExclusive)}::date);`,
    '  EXCEPTION WHEN insufficient_privilege THEN',
    '    GET STACKED DIAGNOSTICS caught_state = RETURNED_SQLSTATE, caught_message = MESSAGE_TEXT;',
    '  END;',
    "  IF caught_state IS DISTINCT FROM '42501' OR caught_message IS DISTINCT FROM 'not_authorized' THEN RAISE EXCEPTION 'financial reader did not reject via Owner authorization' USING ERRCODE='P0001'; END IF;",
    `  PERFORM set_config('luna.financial_reader.denial_proof',jsonb_build_object('state',caught_state,'message',caught_message,'actor',auth.uid(),'requestedShop',${quotePsql(fixture.shopId)}::uuid,'classification',${quotePsql(classification)},'functionExecute',has_function_privilege('authenticated','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE'))::text,true);`,
    'END',
  ]
    .filter(Boolean)
    .join('\n');
  return [
    'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;',
    "SET LOCAL statement_timeout='12s';",
    "SET LOCAL lock_timeout='1s';",
    identitySql,
    'SET LOCAL ROLE authenticated;',
    "SELECT set_config('request.jwt.claim.role','authenticated',true);",
    `SELECT set_config('request.jwt.claim.sub',${quotePsql(actorUserId)},true);`,
    `SELECT set_config('request.jwt.claims',jsonb_build_object('sub',${quotePsql(actorUserId)},'role','authenticated','aud','authenticated')::text,true);`,
    `DO $financial_reader_denial$\n${body}\n$financial_reader_denial$;`,
    `SELECT '${FINANCIAL_READER_RESULT_MARKER}' || current_setting('luna.financial_reader.denial_proof',true);`,
    identitySql,
    'ROLLBACK;',
  ].join('\n');
}

export function parseFinancialReaderDenialProof(stdout, actorUserId, shopId, classification) {
  const rows = String(stdout ?? '')
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(FINANCIAL_READER_RESULT_MARKER));
  if (rows.length !== 1) refuse(`expected one deterministic denial proof, received ${rows.length}`);
  let proof;
  try {
    proof = JSON.parse(rows[0].slice(FINANCIAL_READER_RESULT_MARKER.length));
  } catch {
    refuse('denial proof is not valid JSON');
  }
  if (
    proof?.state !== '42501' ||
    proof.message !== 'not_authorized' ||
    proof.actor !== actorUserId ||
    proof.requestedShop !== shopId ||
    proof.classification !== classification ||
    proof.functionExecute !== true
  )
    refuse('denial proof does not establish the intended Owner authorization refusal');
  return proof;
}

export function parseFinancialReaderResult(stdout, expectedShopId, expectedPeriod) {
  const rows = String(stdout ?? '')
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(FINANCIAL_READER_RESULT_MARKER));
  if (rows.length !== 1) refuse(`expected one typed report result, received ${rows.length}`);
  let report;
  try {
    report = JSON.parse(rows[0].slice(FINANCIAL_READER_RESULT_MARKER.length));
  } catch {
    refuse('report result is not valid JSON');
  }
  const parsed = ownerFinancialPerformanceV1Schema.safeParse(report);
  if (
    !parsed.success ||
    parsed.data.shopId !== expectedShopId ||
    parsed.data.period.from !== expectedPeriod.fromDate ||
    parsed.data.period.toExclusive !== expectedPeriod.toDateExclusive
  )
    refuse('report response does not match the typed reader contract and requested shop/period');
  return parsed.data;
}

export function parseFinancialReaderAclProof(stdout) {
  const rows = String(stdout ?? '')
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(FINANCIAL_READER_RESULT_MARKER));
  if (rows.length !== 1) refuse(`expected one catalog ACL proof, received ${rows.length}`);
  let proof;
  try {
    proof = JSON.parse(rows[0].slice(FINANCIAL_READER_RESULT_MARKER.length));
  } catch {
    refuse('catalog ACL proof is not valid JSON');
  }
  if (
    proof?.signature !== 'public.owner_financial_performance_v1(uuid,date,date)' ||
    proof.authenticated !== true ||
    proof.anon !== false ||
    proof.service_role !== false ||
    proof.securityDefiner !== true ||
    proof.stable !== true ||
    proof.searchPathPinned !== true
  )
    refuse('catalog ACL proof does not confirm the required Owner-reader privilege boundary');
  return proof;
}

function observeFinancialTarget(manifestPath, execFile = execFileSync) {
  if (!manifestPath) refuse('trusted rehearsal identity manifest path is required');
  const result = observeSprint4TargetInContainer(manifestPath, {
    execFile,
    category: APPROVED_FINANCIAL_READER_CATEGORY,
  });
  return { ...result, identityAssertion: buildSprint4IdentityAssertion(result.manifest) };
}

export function validateFinancialReaderSqlOrigin(sql, manifest) {
  if (typeof sql !== 'string' || !manifest || typeof manifest !== 'object')
    refuse('reviewed SQL template and pinned manifest are required');
  const normalized = sql.trim();
  if (!/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/u.test(normalized))
    refuse('financial SQL must begin with the fixed read-only transaction');
  if (!/\nROLLBACK;$/u.test(normalized) || /\bCOMMIT\b/iu.test(normalized))
    refuse('financial SQL must end in ROLLBACK and cannot commit');
  if (
    !/SET LOCAL statement_timeout='(?:3|12)s';/u.test(normalized) ||
    !/SET LOCAL lock_timeout='1s';/u.test(normalized)
  )
    refuse('financial SQL transaction settings are outside the fixed timeout allowlist');
  const identity = renderSprint4IdentityAssertion(buildSprint4IdentityAssertion(manifest));
  const first = normalized.indexOf(identity);
  if (
    first < 0 ||
    normalized.indexOf(identity, first + identity.length) < 0 ||
    normalized.indexOf(
      identity,
      normalized.indexOf(identity, first + identity.length) + identity.length,
    ) >= 0
  )
    refuse('same-session target identity assertion must appear exactly twice');
  const inspected = normalized.replaceAll(identity, '');
  if (
    /\b(?:pg_net|dblink|postgres_fdw|SET\s+(?:SESSION\s+)?ROLE|RESET\s+ROLE|ALTER\s+SYSTEM|CREATE\s+DATABASE)\b/iu.test(
      inspected,
    )
  )
    refuse('financial SQL contains a privileged, external, or cluster-global operation');
  if (
    /\b(?:pg_sleep|pg_read_file|pg_read_binary_file|pg_ls_dir|lo_import|lo_export|http_get|http_post)\s*\(/iu.test(
      inspected,
    )
  )
    refuse('financial SQL contains an unapproved external or side-effecting function');
  const roleChanges = [...inspected.matchAll(/\bSET\s+(?:LOCAL\s+)?ROLE\s+([^;]+);/giu)];
  if (roleChanges.some((match) => match[1].trim() !== 'authenticated') || roleChanges.length > 1)
    refuse('only one fixed SET LOCAL ROLE authenticated transition is allowed');
  for (const match of inspected.matchAll(/\bSET\s+(?!LOCAL\s+ROLE\s+authenticated)([^;]+);/giu))
    if (!/^LOCAL\s+(?:statement_timeout='(?:3|12)s'|lock_timeout='1s')$/u.test(match[1].trim()))
      refuse('financial SQL contains an unapproved transaction setting');
  const qualifiedCalls = [
    ...inspected.matchAll(/\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*\(/giu),
  ];
  if (
    qualifiedCalls.some(
      (match) =>
        !(match[1] === 'public' && match[2] === 'owner_financial_performance_v1') &&
        !(match[1] === 'auth' && match[2] === 'uid'),
    )
  )
    refuse('financial SQL calls an unapproved schema-qualified function');
  if (
    /\b(?:INSERT|UPDATE|DELETE|MERGE|COPY|CREATE|ALTER|DROP|TRUNCATE|VACUUM|CALL|DO\s+\$)/iu.test(
      inspected.replace('DO $financial_reader_denial$', ''),
    )
  )
    refuse('financial SQL contains a write, DDL, utility, or unreviewed procedural statement');
  const isReport =
    normalized.includes(FINANCIAL_READER_RESULT_MARKER) &&
    normalized.includes('public.owner_financial_performance_v1(');
  const isOracle =
    normalized.includes(FINANCIAL_ORACLE_RESULT_MARKER) &&
    normalized.includes('WITH sessions AS MATERIALIZED');
  const isAcl = normalized.includes(
    "'signature','public.owner_financial_performance_v1(uuid,date,date)'",
  );
  const isOracleAcl =
    normalized.includes(FINANCIAL_ORACLE_ACL_MARKER) &&
    normalized.includes("'refundOracleAllowed',false");
  const isDenial =
    normalized.includes('DO $financial_reader_denial$') &&
    normalized.includes("current_setting('luna.financial_reader.denial_proof'");
  if ([isReport, isOracle, isAcl, isOracleAcl, isDenial].filter(Boolean).length !== 1)
    refuse('SQL does not match exactly one reviewed reader, oracle, ACL, or denial template');
  if (
    /\b(?:owner_financial_performance_v1|owner_report_[a-z0-9_]+|profitability_period_facts)\s*\(/iu.test(
      normalized.replaceAll('public.owner_financial_performance_v1(', ''),
    )
  )
    refuse('SQL references an unapproved financial reader function');
  if (isReport && !normalized.includes('public.owner_financial_performance_v1('))
    refuse('reader template is missing the exact approved public reader');
  if (isOracle) {
    const relationTokens = [
      ...inspected.matchAll(/\b(?:FROM|JOIN)\s+([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)/giu),
    ].map((match) => match[1]);
    const aliases = new Set(['e', 's', 'a', 'l', 'c', 'o', 'p', 'x', 'm']);
    const relations = relationTokens.filter((token) => !aliases.has(token.split('.')[0]));
    const unique = [...new Set(relations)].sort();
    if (unique.join('|') !== [...FINANCIAL_BASE_ORACLE_RELATIONS].sort().join('|'))
      refuse('base source oracle references a table outside its reviewed relation allowlist');
    if (relations.some((relation) => !FINANCIAL_BASE_ORACLE_RELATIONS.includes(relation)))
      refuse('base source oracle contains an unexpected or non-public relation reference');
  }
  return {
    kind: isReport
      ? 'reader'
      : isOracle
        ? 'source-oracle'
        : isAcl
          ? 'acl-proof'
          : isOracleAcl
            ? 'oracle-acl-proof'
            : 'denial-proof',
  };
}

function runReaderTemplate(sql, manifest, execFile = execFileSync, manifestPath) {
  // Reject unreviewed SQL before even invoking Docker for live identity inspection.
  validateFinancialReaderSqlOrigin(sql, manifest);
  // Revalidate full Docker, network, authentication, and database identity before
  // each transaction. The transaction template independently asserts catalog
  // identity before and after the tested query in the same PostgreSQL session.
  observeFinancialTarget(manifestPath, execFile);
  return execFile(
    'docker',
    [
      'exec',
      '--user',
      manifest.executorRole,
      '-i',
      manifest.containerId,
      'psql',
      '--no-psqlrc',
      '--quiet',
      '--tuples-only',
      '--no-align',
      '--set',
      'ON_ERROR_STOP=1',
      '--username',
      manifest.executorRole,
      '--dbname',
      manifest.database,
    ],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000 },
  );
}

export function executeFinancialReaderCategory(
  approval,
  {
    execFile = execFileSync,
    manifestPath = process.env.SPRINT4_FINANCIAL_READER_TARGET_MANIFEST,
    evidencePath = process.env.SPRINT4_FINANCIAL_READER_EVIDENCE_FILE,
    operatorConfirmation,
  } = {},
) {
  if (!evidencePath)
    refuse(
      'SPRINT4_FINANCIAL_READER_EVIDENCE_FILE must name an external append-only evidence file',
    );
  validateFinancialReaderApproval(approval);
  const target = observeFinancialTarget(manifestPath, execFile);
  const approvalScope = {
    gateCategory: 'FINANCIAL_READER_EXECUTION',
    executionAssignment: 'LUNA-SPRINT4B-FINAL-DATABASE-REHEARSAL',
    targetDatabase: target.manifest.database,
    targetOid: target.manifest.databaseOid,
    targetIdentityFingerprint: targetIdentityFingerprint(
      Object.fromEntries(
        [
          'containerId',
          'imageId',
          'systemIdentifier',
          'database',
          'databaseOid',
          'disposableMarker',
          'networkId',
          'volumeName',
          'hbaSha256',
          'identSha256',
          'ledgerCount',
          'ledgerHead',
        ].map((key) => [key, target.manifest[key]]),
      ),
    ),
    sourceHashes: approvalSourceHashMap(approval.sourceBinding),
    migrationSha256: approval.sourceBinding.migrationSha256,
    renderedFixtureSqlSha256: null,
  };
  const authorizationEvidence = verifySprint4BExecutionApproval(approval, approvalScope, {
    sourceManifestSha256: sha256(readFileSync(manifestPath)),
    evidenceDirectory: dirname(resolve(evidencePath)),
    operatorConfirmation,
  });
  const executionRecordSha256 = localExecutionRecordSha256(approval);
  const executionAuthorizationMethod =
    approval.executionPolicy === 'LOCAL_REHEARSAL_APPROVED'
      ? 'NONCRYPTOGRAPHIC_WRITTEN_LOCAL_RECORD'
      : 'ED25519_SIGNED_ENVELOPE';
  const executionConfirmation =
    authorizationEvidence.exactConfirmation ?? operatorConfirmation ?? null;
  for (const field of [
    'containerId',
    'imageId',
    'systemIdentifier',
    'database',
    'databaseOid',
    'executorRole',
    'ledgerCount',
    'ledgerHead',
    'disposableMarker',
  ])
    if (approval.target?.[field] !== target.manifest[field])
      refuse(`approved target ${field} differs from trusted live identity`);
  const result = {
    category: FINANCIAL_READER_TEST_CATEGORY,
    target: target.observed,
    executionAuthorizationMethod,
    executionConfirmation,
    executionRecordSha256,
    reports: [],
    aclProof: null,
    oracleAclProof: parseFinancialOracleAclProof(
      runReaderTemplate(
        buildFinancialOracleAclProofSql(target.identityAssertion),
        target.manifest,
        execFile,
        manifestPath,
      ),
    ),
  };
  const goldenContractSha256 = sha256(
    readFileSync(
      new URL(
        '../packages/sync-contracts/src/owner-financial-performance-golden.ts',
        import.meta.url,
      ),
    ),
  );
  const evidenceTarget = Object.fromEntries(
    [
      'containerId',
      'imageId',
      'systemIdentifier',
      'database',
      'databaseOid',
      'disposableMarker',
      'networkId',
      'volumeName',
      'hbaSha256',
      'identSha256',
      'ledgerCount',
      'ledgerHead',
    ].map((key) => [key, target.manifest[key]]),
  );
  for (const scenarioId of REQUIRED_SCENARIOS) {
    const fixture = approval.fixtures[scenarioId];
    let evidenceOracle = null;
    let evidenceReader = null;
    let numericComparison = 'NOT_RUN';
    let authorizationResult = 'NOT_APPLICABLE';
    try {
      if (scenarioId === 'repeated-reader-call') {
        const output = runReaderTemplate(
          buildRepeatedFinancialReaderSql(fixture, target.identityAssertion),
          target.manifest,
          execFile,
          manifestPath,
        );
        const pair = parseRepeatedFinancialReaderResult(output, fixture.shopId, fixture);
        if (JSON.stringify(pair.first) !== JSON.stringify(pair.second))
          refuse('repeated identical read returned different results within one stable snapshot');
        const oracleOutput = runReaderTemplate(
          buildFinancialSourceOracleSql(fixture, target.identityAssertion),
          target.manifest,
          execFile,
          manifestPath,
        );
        const oracle = parseFinancialSourceOracle(oracleOutput);
        assertFinancialGoldenThreeWay(
          ownerFinancialPerformanceGoldenScenarios.find(({ id }) => id === 'cash-sale'),
          pair.first,
          oracle,
        );
        evidenceReader = pair.first;
        evidenceOracle = oracle;
        numericComparison = 'PASS';
        result.reports.push({
          scenarioId,
          report: pair.first,
          oracle,
          repeatedSnapshotEquality: true,
        });
        appendFinancialReaderEvidence(
          evidencePath,
          buildFinancialReaderEvidenceRecord({
            scenarioId,
            target: evidenceTarget,
            goldenContractSha256,
            oracleResult: evidenceOracle,
            readerResult: evidenceReader,
            numericComparison,
            authorizationResult,
            executionRecordSha256,
            executionAuthorizationMethod,
            executionConfirmation,
          }),
        );
        continue;
      }
      if (scenarioId === 'worker-authorization') {
        const ownerControl = runReaderTemplate(
          buildFinancialReaderSql(fixture, { identityAssertion: target.identityAssertion }),
          target.manifest,
          execFile,
          manifestPath,
        );
        parseFinancialReaderResult(ownerControl, fixture.shopId, fixture);
        const output = runReaderTemplate(
          buildFinancialReaderDeniedSql(
            fixture,
            fixture.workerUserId,
            'WORKER',
            target.identityAssertion,
          ),
          target.manifest,
          execFile,
          manifestPath,
        );
        parseFinancialReaderDenialProof(output, fixture.workerUserId, fixture.shopId, 'WORKER');
        evidenceReader = {
          ownerControlHash: sha256(ownerControl),
          denialProofHash: sha256(output),
        };
        authorizationResult = 'OWNER_CONTROL_PASS_WORKER_DENIED';
        result.reports.push({ scenarioId, authorization: 'DENIED' });
        appendFinancialReaderEvidence(
          evidencePath,
          buildFinancialReaderEvidenceRecord({
            scenarioId,
            target: evidenceTarget,
            goldenContractSha256,
            oracleResult: null,
            readerResult: evidenceReader,
            numericComparison: 'NOT_APPLICABLE',
            authorizationResult,
            executionRecordSha256,
            executionAuthorizationMethod,
            executionConfirmation,
          }),
        );
        continue;
      }
      if (scenarioId === 'revoked-owner') {
        const ownerControl = runReaderTemplate(
          buildFinancialReaderSql(fixture, { identityAssertion: target.identityAssertion }),
          target.manifest,
          execFile,
          manifestPath,
        );
        parseFinancialReaderResult(ownerControl, fixture.shopId, fixture);
        const output = runReaderTemplate(
          buildFinancialReaderDeniedSql(
            fixture,
            fixture.revokedOwnerUserId,
            'REVOKED_OWNER',
            target.identityAssertion,
          ),
          target.manifest,
          execFile,
          manifestPath,
        );
        parseFinancialReaderDenialProof(
          output,
          fixture.revokedOwnerUserId,
          fixture.shopId,
          'REVOKED_OWNER',
        );
        evidenceReader = {
          ownerControlHash: sha256(ownerControl),
          denialProofHash: sha256(output),
        };
        authorizationResult = 'OWNER_CONTROL_PASS_REVOKED_OWNER_DENIED';
        result.reports.push({ scenarioId, authorization: 'DENIED' });
        appendFinancialReaderEvidence(
          evidencePath,
          buildFinancialReaderEvidenceRecord({
            scenarioId,
            target: evidenceTarget,
            goldenContractSha256,
            oracleResult: null,
            readerResult: evidenceReader,
            numericComparison: 'NOT_APPLICABLE',
            authorizationResult,
            executionRecordSha256,
            executionAuthorizationMethod,
            executionConfirmation,
          }),
        );
        continue;
      }
      if (scenarioId === 'other-shop-isolation') {
        const ownerControl = runReaderTemplate(
          buildFinancialReaderSql(fixture, { identityAssertion: target.identityAssertion }),
          target.manifest,
          execFile,
          manifestPath,
        );
        parseFinancialReaderResult(ownerControl, fixture.shopId, fixture);
        const output = runReaderTemplate(
          buildFinancialReaderDeniedSql(
            fixture,
            fixture.otherShopOwnerUserId,
            'OTHER_SHOP_OWNER',
            target.identityAssertion,
          ),
          target.manifest,
          execFile,
          manifestPath,
        );
        parseFinancialReaderDenialProof(
          output,
          fixture.otherShopOwnerUserId,
          fixture.shopId,
          'OTHER_SHOP_OWNER',
        );
        evidenceReader = {
          ownerControlHash: sha256(ownerControl),
          denialProofHash: sha256(output),
        };
        authorizationResult = 'OWNER_CONTROL_PASS_OTHER_SHOP_DENIED';
        result.reports.push({ scenarioId, authorization: 'DENIED' });
        appendFinancialReaderEvidence(
          evidencePath,
          buildFinancialReaderEvidenceRecord({
            scenarioId,
            target: evidenceTarget,
            goldenContractSha256,
            oracleResult: null,
            readerResult: evidenceReader,
            numericComparison: 'NOT_APPLICABLE',
            authorizationResult,
            executionRecordSha256,
            executionAuthorizationMethod,
            executionConfirmation,
          }),
        );
        continue;
      }
      const output = runReaderTemplate(
        buildFinancialReaderSql(fixture, { identityAssertion: target.identityAssertion }),
        target.manifest,
        execFile,
        manifestPath,
      );
      const report = parseFinancialReaderResult(output, fixture.shopId, fixture);
      const oracleOutput = runReaderTemplate(
        buildFinancialSourceOracleSql(fixture, target.identityAssertion),
        target.manifest,
        execFile,
        manifestPath,
      );
      const oracle = parseFinancialSourceOracle(oracleOutput);
      assertFinancialGoldenThreeWay(
        ownerFinancialPerformanceGoldenScenarios.find(({ id }) => id === scenarioId),
        report,
        oracle,
      );
      evidenceReader = report;
      evidenceOracle = oracle;
      numericComparison = 'PASS';
      result.reports.push({
        scenarioId,
        report,
        oracle,
      });
      appendFinancialReaderEvidence(
        evidencePath,
        buildFinancialReaderEvidenceRecord({
          scenarioId,
          target: evidenceTarget,
          goldenContractSha256,
          oracleResult: evidenceOracle,
          readerResult: evidenceReader,
          numericComparison,
          authorizationResult,
          executionRecordSha256,
          executionAuthorizationMethod,
          executionConfirmation,
        }),
      );
    } catch (error) {
      const failureClassification =
        typeof error?.code === 'string' && /^[A-Z0-9_]{2,80}$/u.test(error.code)
          ? error.code
          : /authorization|denied|actor/u.test(error?.message ?? '')
            ? 'AUTHORIZATION_FAILURE'
            : /oracle|golden|mismatch|comparison/u.test(error?.message ?? '')
              ? 'NUMERIC_COMPARISON_FAILURE'
              : 'SCENARIO_EXECUTION_FAILURE';
      appendFinancialReaderEvidence(
        evidencePath,
        buildFinancialReaderEvidenceRecord({
          scenarioId,
          target: evidenceTarget,
          goldenContractSha256,
          oracleResult: evidenceOracle,
          readerResult: evidenceReader,
          numericComparison: numericComparison === 'PASS' ? 'FAIL' : 'NOT_RUN',
          authorizationResult,
          executionRecordSha256,
          executionAuthorizationMethod,
          executionConfirmation,
          failureClassification,
        }),
      );
      throw error;
    }
  }
  result.aclProof = parseFinancialReaderAclProof(
    runReaderTemplate(
      buildFinancialReaderAclProofSql(target.identityAssertion),
      target.manifest,
      execFile,
      manifestPath,
    ),
  );
  return result;
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--review') {
    process.stdout.write(
      JSON.stringify(
        {
          category: FINANCIAL_READER_TEST_CATEGORY,
          scenarioCount: REQUIRED_SCENARIOS.length,
          sourceBinding: financialReaderExecutionSourceBinding(),
          localApprovalPolicy: LOCAL_REHEARSAL_APPROVAL_POLICY,
          cryptographicReviewerProof: false,
          requiredApprovals: [
            'rehearsal database and migration approvals completed',
            'fixture provisioning approval completed if fixtures were absent',
            'Gate A read-only execution approval for this target and fixture set',
          ],
          defaultMode: 'review-only',
          liveExecution: 'not run by --review',
        },
        null,
        2,
      ) + '\n',
    );
    return;
  }
  if (args.length !== 5 || args[0] !== '--execute')
    refuse(
      'only --review or --execute <exact-rehearsal-database> <exact-fixture-set-id> <external-evidence.jsonl> <exact-local-execution-confirmation> is supported',
    );
  const approvalPath = process.env.SPRINT4_FINANCIAL_READER_APPROVAL_FILE;
  if (!approvalPath) refuse('SPRINT4_FINANCIAL_READER_APPROVAL_FILE is not set');
  const approval = validateFinancialReaderApproval(
    JSON.parse(readFileSync(assertExternalLocalExecutionRecordPath(approvalPath), 'utf8')),
  );
  if (args[1] !== approval.target.database || args[2] !== approval.fixtureSetId)
    refuse(
      'separate operator confirmation must repeat the approved rehearsal database and fixture set',
    );
  if (args[3] !== process.env.SPRINT4_FINANCIAL_READER_EVIDENCE_FILE)
    refuse('external evidence path must match SPRINT4_FINANCIAL_READER_EVIDENCE_FILE');
  const output = executeFinancialReaderCategory(approval, {
    evidencePath: args[3],
    operatorConfirmation: args[4],
  });
  process.stdout.write(JSON.stringify(output) + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) main();
