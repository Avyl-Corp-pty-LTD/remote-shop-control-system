import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { targetIdentityFingerprint } from './sprint4b-approval-signature.mjs';
import {
  assertExternalLocalExecutionRecordPath,
  LOCAL_REHEARSAL_APPROVAL_POLICY,
  localExecutionConfirmation,
  localExecutionRecordSha256,
  verifySprint4BExecutionApproval,
} from './sprint4b-local-rehearsal-approval.mjs';
import {
  APPROVED_FINANCIAL_READER_CATEGORY,
  APPROVED_SPRINT4_TARGET,
  observeSprint4TargetInContainer,
} from './sprint4-test-target-identity.mjs';
import { ownerFinancialPerformanceGoldenScenarios as scenarios } from '../packages/sync-contracts/src/owner-financial-performance-golden.ts';

export const FIXTURE_SET_ID = 'luna-sprint4b-numeric-v1';
export const FIXTURE_EXECUTION_ASSIGNMENT = 'LUNA-SPRINT4B-FINAL-DATABASE-REHEARSAL';
export const AUTHORIZATION_FIXTURE_SCENARIO_ID = 'authorization-identities';
export const AUTHORIZATION_FIXTURE_ID = 's4b-authorization-identities-v1';
const FIXTURE_PHASE_CATEGORIES = Object.freeze({
  identity: 'sprint4b-fixture-identity',
  authorizationIdentity: 'sprint4b-fixture-authorization-identities',
  events: 'sprint4b-fixture-events',
});
const REPOSITORY_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const runnable = new Map(
  scenarios
    .filter((scenario) => scenario.executionClass === 'CANONICAL_FIXTURE')
    .map((scenario) => [scenario.id, scenario]),
);
export const FINANCIAL_AUTH_FIXTURE_IDENTITIES = Object.freeze({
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
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const shaHex = (value) => createHash('sha256').update(value).digest('hex');

function uuidFor(scenarioId, part) {
  const tail = shaHex(`${FIXTURE_SET_ID}:${scenarioId}:${part}`).slice(0, 12);
  return `4b000000-0000-4000-8000-${tail}`;
}

export function financialFixtureIdentity(scenarioId) {
  if (!runnable.has(scenarioId)) throw new Error(`No canonical fixture exists for ${scenarioId}.`);
  return Object.fromEntries(
    [
      'owner',
      'shop',
      'membership',
      'device',
      'session',
      'product',
      'price',
      'sale',
      'line',
      'payment',
      'opening',
      'expense',
      'operation',
    ].map((part) => [part, uuidFor(scenarioId, part)]),
  );
}

export function renderIdentityProvisionSql(scenarioId, { databaseIdentitySql = '' } = {}) {
  if (scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID)
    return renderAuthorizationIdentitySql({ databaseIdentitySql });
  if (['worker-authorization', 'revoked-owner', 'other-shop-isolation'].includes(scenarioId))
    return renderAuthorizationIdentitySql({ databaseIdentitySql });
  const ids = financialFixtureIdentity(scenarioId);
  return `-- Administrative identity/shop fixture only. No business facts are inserted here.
-- Run only on the separately approved Sprint 4B rehearsal database.
BEGIN;
${databaseIdentitySql}
DO $fixture_identity_preflight$ BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE id=${quote(ids.owner)}::uuid)
     OR EXISTS (SELECT 1 FROM public.shops WHERE id=${quote(ids.shop)}::uuid)
     OR EXISTS (SELECT 1 FROM public.shop_memberships WHERE id=${quote(ids.membership)}::uuid)
     OR EXISTS (SELECT 1 FROM public.devices WHERE shop_id=${quote(ids.shop)}::uuid AND id=${quote(ids.device)}::uuid) THEN
    RAISE EXCEPTION 'sprint4b fixture identity already exists; restore the disposable rehearsal baseline first';
  END IF;
END $fixture_identity_preflight$;
INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
VALUES (${quote(ids.owner)}::uuid,'authenticated','authenticated',${quote(`${ids.owner}@sprint4b.test`)},'',statement_timestamp(),'{}','{}');
INSERT INTO public.shops(id,name) VALUES (${quote(ids.shop)}::uuid,${quote(`Sprint 4B ${scenarioId} golden fixture`)});
INSERT INTO public.shop_memberships(id,shop_id,user_id,role)
VALUES (${quote(ids.membership)}::uuid,${quote(ids.shop)}::uuid,${quote(ids.owner)}::uuid,'owner');
INSERT INTO public.devices(shop_id,id,first_seen_by)
VALUES (${quote(ids.shop)}::uuid,${quote(ids.device)}::uuid,${quote(ids.owner)}::uuid);
COMMIT;
`;
}

export function renderAuthorizationIdentitySql({ databaseIdentitySql = '' } = {}) {
  const id = FINANCIAL_AUTH_FIXTURE_IDENTITIES;
  return `-- Synthetic identities and membership classifications only; no business facts are inserted.
-- Separately approve and run only on the disposable Sprint 4B rehearsal database.
BEGIN;
${databaseIdentitySql}
DO $auth_fixture_identity_preflight$ BEGIN
  IF EXISTS(SELECT 1 FROM auth.users WHERE id IN (${quote(id.ownerUserId)}::uuid,${quote(id.workerUserId)}::uuid,${quote(id.revokedOwnerUserId)}::uuid,${quote(id.otherShopOwnerUserId)}::uuid))
     OR EXISTS(SELECT 1 FROM public.shops WHERE id IN (${quote(id.shopId)}::uuid,${quote(id.otherShopId)}::uuid))
     OR EXISTS(SELECT 1 FROM public.shop_memberships WHERE id IN (${quote(id.ownerMembershipId)}::uuid,${quote(id.workerMembershipId)}::uuid,${quote(id.revokedOwnerMembershipId)}::uuid,${quote(id.otherShopMembershipId)}::uuid)) THEN
    RAISE EXCEPTION 'sprint4b authorization fixture identity already exists; recreate the disposable rehearsal database';
  END IF;
END $auth_fixture_identity_preflight$;
INSERT INTO auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) VALUES
 (${quote(id.ownerUserId)}::uuid,'authenticated','authenticated',${quote(`${id.ownerUserId}@sprint4b.test`)},'',statement_timestamp(),'{}','{}'),
 (${quote(id.workerUserId)}::uuid,'authenticated','authenticated',${quote(`${id.workerUserId}@sprint4b.test`)},'',statement_timestamp(),'{}','{}'),
 (${quote(id.revokedOwnerUserId)}::uuid,'authenticated','authenticated',${quote(`${id.revokedOwnerUserId}@sprint4b.test`)},'',statement_timestamp(),'{}','{}'),
 (${quote(id.otherShopOwnerUserId)}::uuid,'authenticated','authenticated',${quote(`${id.otherShopOwnerUserId}@sprint4b.test`)},'',statement_timestamp(),'{}','{}');
INSERT INTO public.shops(id,name) VALUES
 (${quote(id.shopId)}::uuid,'Sprint 4B authorization target'),
 (${quote(id.otherShopId)}::uuid,'Sprint 4B other-shop isolation target');
INSERT INTO public.shop_memberships(id,shop_id,user_id,role,revoked_at) VALUES
 (${quote(id.ownerMembershipId)}::uuid,${quote(id.shopId)}::uuid,${quote(id.ownerUserId)}::uuid,'owner',NULL),
 (${quote(id.workerMembershipId)}::uuid,${quote(id.shopId)}::uuid,${quote(id.workerUserId)}::uuid,'worker',NULL),
 (${quote(id.revokedOwnerMembershipId)}::uuid,${quote(id.shopId)}::uuid,${quote(id.revokedOwnerUserId)}::uuid,'owner',statement_timestamp()),
 (${quote(id.otherShopMembershipId)}::uuid,${quote(id.otherShopId)}::uuid,${quote(id.otherShopOwnerUserId)}::uuid,'owner',NULL);
COMMIT;
`;
}

export function financialFixtureSetupSha256() {
  const ids = [
    ...runnable.keys(),
    AUTHORIZATION_FIXTURE_SCENARIO_ID,
    'worker-authorization',
    'revoked-owner',
    'other-shop-isolation',
  ].sort();
  const rendered = ids.map((scenarioId) => ({
    scenarioId,
    identitySql: renderIdentityProvisionSql(scenarioId),
    eventSql: runnable.has(scenarioId) ? renderCanonicalEventsSql(scenarioId) : null,
  }));
  return shaHex(JSON.stringify({ fixtureSetId: FIXTURE_SET_ID, rendered }));
}

function envelope(ids, operationId, operationType, payloadVersion, sessionId, sequence, payload) {
  return `jsonb_build_object('envelopeVersion',1,'operationId',${quote(operationId)}::uuid,'operationType',${quote(operationType)},'payloadVersion',${payloadVersion},'shopId',${quote(ids.shop)}::uuid,'actorId',${quote(ids.owner)}::uuid,'actorMembershipId',${quote(ids.membership)}::uuid,'deviceId',${quote(ids.device)}::uuid,'localSequence',${sequence},'shopSessionId',${sessionId ? `${quote(sessionId)}::uuid` : 'NULL'},'clientCreatedAt',statement_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',${payload})`;
}

function requireAcceptedOperation(call) {
  return `DO $accepted_fixture_operation$ DECLARE response jsonb; BEGIN
  response := ${call};
  IF response->>'kind' IS DISTINCT FROM 'result' OR response->>'state' IS DISTINCT FROM 'accepted' THEN
    RAISE EXCEPTION 'canonical fixture operation was not accepted' USING DETAIL=coalesce(response::text,'null');
  END IF;
END $accepted_fixture_operation$;`;
}

export function renderCanonicalEventsSql(scenarioId, { databaseIdentitySql = '' } = {}) {
  const scenario = runnable.get(scenarioId);
  if (!scenario) throw new Error(`No canonical fixture exists for ${scenarioId}.`);
  const ids = financialFixtureIdentity(scenarioId);
  const needsSession = [
    'cash-sale',
    'card-sale',
    'digital-service-sale',
    'unknown-cogs',
    'session-expense',
  ].includes(scenarioId);
  const sessionSetup = needsSession
    ? `
DO $fixture_session$ DECLARE s public.shop_sessions; BEGIN
  s := public.open_shop_session(${quote(ids.session)}::uuid,${quote(ids.shop)}::uuid);
  IF s.state IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'fixture session did not open'; END IF;
  s := public.activate_shop_session(${quote(ids.session)}::uuid);
  IF s.state IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'fixture session did not activate'; END IF;
END $fixture_session$;`
    : '';
  const digital = scenarioId === 'digital-service-sale';
  const digitalPolicySetup = digital
    ? `DO $fixture_digital_policy$ DECLARE result jsonb; BEGIN
  result := public.set_digital_sale_policy(${quote(ids.shop)}::uuid,true,'800',0);
  IF result->>'ok' IS DISTINCT FROM 'true' OR result->>'code' IS DISTINCT FROM 'policy_recorded' THEN
    RAISE EXCEPTION 'digital fixture policy was not accepted' USING DETAIL=coalesce(result::text,'null');
  END IF;
END $fixture_digital_policy$;`
    : '';
  const sale = ['cash-sale', 'card-sale', 'digital-service-sale', 'unknown-cogs'].includes(
    scenarioId,
  );
  const cents =
    scenario.expected?.physicalOriginalGrossCents !== '0'
      ? scenario.expected.physicalOriginalGrossCents
      : scenario.expected?.digitalOriginalGrossCents;
  let productSetup = '';
  let operationSql = '';
  if (sale) {
    const centsNumber = cents;
    productSetup = `
SELECT public.create_product(${quote(ids.product)}::uuid,${quote(ids.shop)}::uuid,
  ${quote(`S4B ${scenarioId}`)},${quote(digital ? 'digital_service' : 'physical')},'each',
  ${quote(digital ? 'entered_at_sale' : 'fixed')},${digital ? 'NULL' : `${quote(ids.price)}::uuid`},${digital ? 'NULL' : `${centsNumber}::bigint`});
${digital ? '' : requireAcceptedOperation(`public.inventory_opening_balance(${envelope(ids, ids.opening, 'inventory.opening_balance', 1, ids.session, 1, `jsonb_build_object('openingId',${quote(ids.opening)}::uuid,'lines',jsonb_build_array(jsonb_build_object('lineId',${quote(ids.opening)}::uuid,'productId',${quote(ids.product)}::uuid,'quantityThousandths','10000')))`)} )`)}`;
    const method = scenarioId === 'card-sale' ? 'card' : 'cash';
    const payment = digital ? '800' : centsNumber;
    const line = digital
      ? `jsonb_build_object('lineId',${quote(ids.line)}::uuid,'productId',${quote(ids.product)}::uuid,'pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','800')`
      : `jsonb_build_object('lineId',${quote(ids.line)}::uuid,'productId',${quote(ids.product)}::uuid,'pricingMode','fixed','quantityThousandths','1000','priceId',${quote(ids.price)}::uuid,'expectedLineTotalCents',${quote(centsNumber)})`;
    const payload = `jsonb_build_object('saleId',${quote(ids.sale)}::uuid,'payments',jsonb_build_array(jsonb_build_object('paymentId',${quote(ids.payment)}::uuid,'method',${quote(method)},'amountCents',${quote(payment)}${method === 'card' ? ",'terminalApproved',true" : ''})),'lines',jsonb_build_array(${line}))`;
    operationSql = requireAcceptedOperation(
      `public.${digital ? 'record_digital_sale' : 'create_sale'}(${envelope(ids, ids.operation, 'sale.create', 2, ids.session, 2, payload)})`,
    );
  } else if (
    ['session-expense', 'off-session-expense', 'no-session-period', 'purchase-transport'].includes(
      scenarioId,
    )
  ) {
    const sessionId = scenarioId === 'session-expense' ? ids.session : null;
    const category =
      scenarioId === 'session-expense'
        ? 'rent'
        : scenarioId === 'purchase-transport'
          ? 'purchase_transport'
          : 'utilities';
    const amount = scenario.expected.operatingExpenseOriginalCents;
    const kind = sessionId ? 'expense.record' : 'owner.expense.record_off_session';
    const payload = `jsonb_build_object('expenseId',${quote(ids.expense)}::uuid,'categoryCode',${quote(category)},'description',${quote(`S4B ${scenarioId} golden`)},'amountCents',${quote(amount)},'paymentSource','non_till')`;
    operationSql = requireAcceptedOperation(
      `public.${sessionId ? 'owner_record_operating_expense_v1' : 'owner_record_off_session_expense_v1'}(${envelope(ids, ids.operation, kind, 1, sessionId, 1, payload)})`,
    );
  }
  if (!operationSql) throw new Error(`No canonical operation template exists for ${scenarioId}.`);
  return `-- Canonical business events only: invoke accepted RPC writers, never insert financial facts.
-- Capture this output, SQLSTATE, operation result JSON, and exact row-effect report outside Git.
-- Use only after separately approved migration and fixture provisioning gates.
BEGIN;
SET LOCAL statement_timeout='15s';
SET LOCAL lock_timeout='2s';
SET LOCAL luna.fixture.execution_category='${FIXTURE_PHASE_CATEGORIES.events}';
${databaseIdentitySql}
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role','authenticated',true);
SELECT set_config('request.jwt.claim.sub',${quote(ids.owner)},true);
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',${quote(ids.owner)},'role','authenticated','aud','authenticated')::text,true);
DO $fixture_actor_guard$ BEGIN
  IF auth.uid() IS DISTINCT FROM ${quote(ids.owner)}::uuid
     OR NOT EXISTS (SELECT 1 FROM public.shop_memberships m WHERE m.id=${quote(ids.membership)}::uuid AND m.shop_id=${quote(ids.shop)}::uuid AND m.user_id=auth.uid() AND m.role='owner' AND m.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'fixture_actor_or_owner_membership_mismatch';
  END IF;
END $fixture_actor_guard$;
${sessionSetup}
${productSetup}
${digitalPolicySetup}
${operationSql}
COMMIT;
`;
}

export function renderFixturePlan(scenarioId) {
  const scenario = runnable.get(scenarioId);
  if (!scenario) throw new Error(`Scenario is not runnable as a canonical fixture: ${scenarioId}.`);
  const identity = financialFixtureIdentity(scenarioId);
  const saleCase = ['cash-sale', 'card-sale', 'digital-service-sale', 'unknown-cogs'].includes(
    scenarioId,
  );
  const physicalSale = saleCase && scenarioId !== 'digital-service-sale';
  const digital = scenarioId === 'digital-service-sale';
  return {
    fixtureSetId: FIXTURE_SET_ID,
    scenarioId,
    fixtureId: scenario.fixtureId,
    shopIdentity: identity,
    reportPeriod: '[today in Africa/Johannesburg, next date exclusive)',
    startingSourceState:
      'No rows may exist for these fixed fixture identities; identity SQL fails closed if any do.',
    setupPermissions: {
      identityProvisioning: 'separately approved administrative setup only',
      businessEvents: 'SET LOCAL ROLE authenticated with the synthetic Owner JWT actor',
      reader: 'restricted luna_s4_test_executor using the approved read-only runner',
    },
    idempotencyOperationIds: physicalSale
      ? [identity.opening, identity.operation]
      : [identity.operation],
    expectedOperationEffects: saleCase
      ? {
          acceptedOperations: physicalSale ? 2 : 1,
          sales: 1,
          saleLines: 1,
          salePayments: 1,
          inventoryMovements: physicalSale ? 2 : 0,
          expenses: 0,
          digitalSalePolicyEvents: digital ? 1 : 0,
        }
      : {
          acceptedOperations: 1,
          sales: 0,
          saleLines: 0,
          salePayments: 0,
          inventoryMovements: 0,
          expenses: 1,
          digitalSalePolicyEvents: 0,
        },
    expectedReconciliation: scenario.expected.reconciliation,
    expectedCompleteness: scenario.expected.completeness,
    expectedIntegerCents: scenario.expected,
    identitySetup:
      'Generated only after loading the observed, trusted rehearsal identity manifest; see --render identity <manifest.json>.',
    canonicalEvents:
      'Generated only after loading the observed, trusted rehearsal identity manifest; see --render events <manifest.json>.',
    recovery:
      'Do not delete append-only facts; discard and recreate only the approved disposable rehearsal database from the protected baseline.',
  };
}

const hashFile = (path) => shaHex(readFileSync(new URL(path, import.meta.url)));

export function fixtureApprovalExpectations(scenarioId, phase, manifest) {
  if (!runnable.has(scenarioId) && scenarioId !== AUTHORIZATION_FIXTURE_SCENARIO_ID)
    throw new Error(`No canonical fixture exists for ${scenarioId}.`);
  if (!['identity', 'events'].includes(phase))
    throw new Error('Fixture phase must be identity or events.');
  if (
    manifest?.database !== 'luna_s4_independent_ledger185_4b_rehearsal1' ||
    manifest?.ledgerCount !== 186 ||
    manifest?.ledgerHead !== '20261107010000' ||
    !Number.isSafeInteger(manifest?.databaseOid)
  )
    throw new Error('Fixture apply requires the exact observed ledger-186 rehearsal manifest.');
  if (scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID && phase !== 'identity')
    throw new Error('Authorization identity fixture has no financial event phase.');
  const sql = buildFixturePhaseSql(scenarioId, phase, manifest);
  assertFixturePhaseSqlStructure(
    sql,
    phase,
    scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID && phase === 'identity'
      ? 'authorizationIdentity'
      : phase,
  );
  const target = Object.fromEntries(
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
    ].map((key) => [key, manifest[key]]),
  );
  return {
    gateCategory:
      scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID
        ? 'FIXTURE_AUTHORIZATION_IDENTITIES'
        : phase === 'identity'
          ? 'FIXTURE_IDENTITY_SETUP'
          : 'FIXTURE_CANONICAL_EVENTS',
    executionAssignment: FIXTURE_EXECUTION_ASSIGNMENT,
    targetDatabase: manifest.database,
    targetOid: manifest.databaseOid,
    targetIdentityFingerprint: targetIdentityFingerprint(target),
    sourceHashes: {
      fixtureSetup: hashFile('./sprint4b-fixture-setup.run.mjs'),
      localApprovalPolicy: hashFile('./sprint4b-local-rehearsal-approval.mjs'),
      targetIdentityModule: hashFile('./sprint4-test-target-identity.mjs'),
      goldenContract: shaHex(
        readFileSync(
          new URL(
            '../packages/sync-contracts/src/owner-financial-performance-golden.ts',
            import.meta.url,
          ),
        ),
      ),
    },
    migrationSha256: shaHex(
      readFileSync(
        new URL(
          '../supabase/migrations/20261107010000_phase_2_sprint_4b_financial_performance.sql',
          import.meta.url,
        ),
      ),
    ),
    renderedFixtureSqlSha256: shaHex(sql),
  };
}

export function buildFixtureDatabaseIdentitySql(manifest, executionCategory = 'identity') {
  if (
    manifest?.database !== 'luna_s4_independent_ledger185_4b_rehearsal1' ||
    !Number.isSafeInteger(manifest?.databaseOid) ||
    manifest?.ledgerCount !== 186 ||
    manifest?.ledgerHead !== '20261107010000'
  )
    throw new Error('Invalid rehearsal identity for fixture transaction.');
  if (!Object.hasOwn(FIXTURE_PHASE_CATEGORIES, executionCategory))
    throw new Error('Invalid fixture execution category.');
  return `SET LOCAL luna.fixture.execution_category='${FIXTURE_PHASE_CATEGORIES[executionCategory]}';
DO $fixture_database_identity$ BEGIN
  IF (pg_control_system()).system_identifier::text IS DISTINCT FROM ${quote(manifest.systemIdentifier)}
     OR current_database() IS DISTINCT FROM ${quote(manifest.database)}
     OR (SELECT oid FROM pg_database WHERE datname=current_database()) IS DISTINCT FROM ${manifest.databaseOid}::oid
     OR shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database') IS DISTINCT FROM ${quote(manifest.disposableMarker)}
     OR current_setting('luna.fixture.execution_category',true) IS DISTINCT FROM '${FIXTURE_PHASE_CATEGORIES[executionCategory]}'
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations) <> 186
     OR (SELECT max(version)::text FROM supabase_migrations.schema_migrations) IS DISTINCT FROM '20261107010000' THEN
    RAISE EXCEPTION 'sprint4b_fixture_database_identity_mismatch';
  END IF;
END $fixture_database_identity$;`;
}

export function buildFixturePhaseSql(scenarioId, phase, manifest) {
  if (!['identity', 'events'].includes(phase)) throw new Error('Unsupported fixture phase.');
  const executionCategory =
    phase === 'identity' && scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID
      ? 'authorizationIdentity'
      : phase;
  const identity = buildFixtureDatabaseIdentitySql(manifest, executionCategory);
  if (phase === 'identity') {
    return scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID
      ? renderAuthorizationIdentitySql({ databaseIdentitySql: identity })
      : renderIdentityProvisionSql(scenarioId, { databaseIdentitySql: identity });
  }
  if (scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID)
    throw new Error('Authorization identity fixture has no financial event phase.');
  return renderCanonicalEventsSql(scenarioId, { databaseIdentitySql: identity });
}

/** Structural checks apply to the fixed generated templates, before a Docker process is spawned. */
export function assertFixturePhaseSqlStructure(sql, phase, executionCategory = phase) {
  if (typeof sql !== 'string' || !['identity', 'events'].includes(phase))
    throw new Error('Fixture SQL phase is malformed.');
  const beginMatches = [...sql.matchAll(/\bBEGIN\s*;/giu)];
  const commitMatches = [...sql.matchAll(/\bCOMMIT\s*;/giu)];
  const identityIndex = sql.indexOf('DO $fixture_database_identity$');
  const identityEnd = sql.indexOf('END $fixture_database_identity$;', identityIndex);
  const identityBody =
    identityIndex < 0 || identityEnd < 0 ? '' : sql.slice(identityIndex, identityEnd);
  const requiredIdentityChecks = [
    '(pg_control_system()).system_identifier::text',
    'current_database()',
    'FROM pg_database WHERE datname=current_database()',
    "shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database')",
    "current_setting('luna.fixture.execution_category',true)",
    'SELECT count(*) FROM supabase_migrations.schema_migrations',
    'SELECT max(version)::text FROM supabase_migrations.schema_migrations',
  ];
  if (
    !/^\s*(?:--[^\n]*\n\s*)*BEGIN\s*;/iu.test(sql) ||
    beginMatches.length !== 1 ||
    commitMatches.length !== 1 ||
    !/COMMIT\s*;\s*$/iu.test(sql) ||
    identityIndex < 0 ||
    identityEnd < identityIndex ||
    sql.indexOf('DO $fixture_database_identity$', identityIndex + 1) !== -1 ||
    requiredIdentityChecks.some((check) => !identityBody.includes(check)) ||
    !sql
      .slice(0, identityIndex)
      .includes(
        `SET LOCAL luna.fixture.execution_category='${FIXTURE_PHASE_CATEGORIES[executionCategory]}';`,
      ) ||
    identityIndex < sql.indexOf('BEGIN;')
  )
    throw new Error('Fixture SQL is missing the exact in-transaction database identity assertion.');
  const mutation =
    phase === 'identity'
      ? Math.min(
          ...[
            'INSERT INTO auth.users',
            'INSERT INTO public.shops',
            'INSERT INTO public.shop_memberships',
            'INSERT INTO public.devices',
          ].map((token) => {
            const at = sql.indexOf(token);
            return at < 0 ? Number.POSITIVE_INFINITY : at;
          }),
        )
      : Math.min(
          ...[
            'public.open_shop_session(',
            'public.create_product(',
            'public.inventory_opening_balance(',
            'public.record_digital_sale(',
            'public.create_sale(',
            'public.owner_record_operating_expense_v1(',
            'public.owner_record_off_session_expense_v1(',
          ].map((token) => {
            const at = sql.indexOf(token);
            return at < 0 ? Number.POSITIVE_INFINITY : at;
          }),
        );
  if (!Number.isFinite(mutation) || identityEnd >= mutation)
    throw new Error('Fixture identity assertion must execute before the first mutation.');
  if (phase === 'events') {
    const actor = sql.indexOf('DO $fixture_actor_guard$');
    if (actor < identityEnd || actor > mutation)
      throw new Error(
        'Canonical fixture actor/shop precondition must follow identity and precede mutation.',
      );
  }
  return { beginCount: 1, identityAssertionCount: 1, commitCount: 1, identityBeforeMutation: true };
}

export function executeFixtureSqlGuarded(sql, spawn, { scenarioId, phase, manifest } = {}) {
  if (!scenarioId || !phase || !manifest)
    throw new Error(
      'Fixture process execution requires an exact scenario, phase and target manifest.',
    );
  const approvedSql = buildFixturePhaseSql(scenarioId, phase, manifest);
  if (sql !== approvedSql)
    throw new Error('Fixture SQL differs from the exact approved template or identity assertion.');
  const executionCategory =
    scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID && phase === 'identity'
      ? 'authorizationIdentity'
      : phase;
  assertFixturePhaseSqlStructure(sql, phase, executionCategory);
  if (typeof spawn !== 'function')
    throw new Error('Fixture database process launcher is required.');
  return spawn(sql);
}

export function buildFixtureFactsSql(scenarioId) {
  if (scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID) {
    const id = FINANCIAL_AUTH_FIXTURE_IDENTITIES;
    return `SELECT jsonb_build_object(
  'authUsers',(SELECT count(*)::int FROM auth.users WHERE id IN (${quote(id.ownerUserId)}::uuid,${quote(id.workerUserId)}::uuid,${quote(id.revokedOwnerUserId)}::uuid,${quote(id.otherShopOwnerUserId)}::uuid)),
  'shops',(SELECT count(*)::int FROM public.shops WHERE id IN (${quote(id.shopId)}::uuid,${quote(id.otherShopId)}::uuid)),
  'memberships',(SELECT count(*)::int FROM public.shop_memberships WHERE id IN (${quote(id.ownerMembershipId)}::uuid,${quote(id.workerMembershipId)}::uuid,${quote(id.revokedOwnerMembershipId)}::uuid,${quote(id.otherShopMembershipId)}::uuid)),
  'devices',0,'sales',0,'saleLines',0,'salePayments',0,'expenses',0,'operations',0
)::text;`;
  }
  const ids = financialFixtureIdentity(scenarioId);
  return `SELECT jsonb_build_object(
  'authUsers',(SELECT count(*)::int FROM auth.users WHERE id=${quote(ids.owner)}::uuid),
  'shops',(SELECT count(*)::int FROM public.shops WHERE id=${quote(ids.shop)}::uuid),
  'memberships',(SELECT count(*)::int FROM public.shop_memberships WHERE id=${quote(ids.membership)}::uuid),
  'devices',(SELECT count(*)::int FROM public.devices WHERE shop_id=${quote(ids.shop)}::uuid AND id=${quote(ids.device)}::uuid),
  'sales',(SELECT count(*)::int FROM public.sales WHERE shop_id=${quote(ids.shop)}::uuid AND id=${quote(ids.sale)}::uuid),
  'saleLines',(SELECT count(*)::int FROM public.sale_lines WHERE shop_id=${quote(ids.shop)}::uuid AND sale_id=${quote(ids.sale)}::uuid),
  'salePayments',(SELECT count(*)::int FROM public.sale_payments WHERE shop_id=${quote(ids.shop)}::uuid AND sale_id=${quote(ids.sale)}::uuid),
  'expenses',(SELECT count(*)::int FROM public.expenses WHERE shop_id=${quote(ids.shop)}::uuid AND id=${quote(ids.expense)}::uuid),
  'operations',(SELECT count(*)::int FROM public.operations WHERE shop_id=${quote(ids.shop)}::uuid AND operation_id IN (${quote(ids.operation)}::uuid,${quote(ids.opening)}::uuid))
)::text;`;
}

export function expectedFixtureRowEffects(scenarioId, phase) {
  if (phase === 'identity' && scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID)
    return {
      authUsers: 4,
      shops: 2,
      memberships: 4,
      devices: 0,
      sales: 0,
      saleLines: 0,
      salePayments: 0,
      expenses: 0,
      operations: 0,
    };
  if (phase === 'identity')
    return {
      authUsers: 1,
      shops: 1,
      memberships: 1,
      devices: 1,
      sales: 0,
      saleLines: 0,
      salePayments: 0,
      expenses: 0,
      operations: 0,
    };
  const sale = ['cash-sale', 'card-sale', 'digital-service-sale', 'unknown-cogs'].includes(
    scenarioId,
  );
  return {
    authUsers: 0,
    shops: 0,
    memberships: 0,
    devices: 0,
    sales: sale ? 1 : 0,
    saleLines: sale ? 1 : 0,
    salePayments: sale ? 1 : 0,
    expenses: sale ? 0 : 1,
    operations: sale && scenarioId !== 'digital-service-sale' ? 2 : 1,
  };
}

export function validateFixtureBeforeFacts(facts, phase, scenarioId = null) {
  const expected =
    phase === 'identity'
      ? Object.fromEntries(Object.keys(facts).map((key) => [key, 0]))
      : {
          authUsers: 1,
          shops: 1,
          memberships: 1,
          devices: 1,
          sales: 0,
          saleLines: 0,
          salePayments: 0,
          expenses: 0,
          operations: 0,
        };
  if (phase === 'identity' && scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID) {
    for (const [key, count] of Object.entries(facts))
      if (Number(count) !== 0)
        throw new Error(
          `Fixture precondition ${key} expected 0, found ${count}; do not execute or retry.`,
        );
    return facts;
  }
  for (const [key, count] of Object.entries(expected))
    if (Number(facts[key]) !== count)
      throw new Error(
        `Fixture precondition ${key} expected ${count}, found ${facts[key]}; do not execute or retry.`,
      );
  return facts;
}

export function fixtureFailureStatus(commitConfirmed) {
  return commitConfirmed
    ? {
        transactionStatus: 'COMMITTED_POSTCHECK_FAILURE',
        errorCategory: 'POST_COMMIT_FACT_OBSERVATION_FAILURE',
      }
    : { transactionStatus: 'COMMIT_OUTCOME_UNKNOWN', errorCategory: 'DATABASE_CLIENT_FAILURE' };
}

function observeFixtureFacts(exec, manifest, sql) {
  const output = exec(
    'docker',
    [
      'exec',
      '--user',
      'postgres',
      '-i',
      APPROVED_SPRINT4_TARGET.containerId,
      'psql',
      '--no-psqlrc',
      '--quiet',
      '--tuples-only',
      '--no-align',
      '--set',
      'ON_ERROR_STOP=1',
      '--username',
      'postgres',
      '--dbname',
      manifest.database,
    ],
    { input: sql, encoding: 'utf8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  return JSON.parse(String(output).trim());
}

function assertExternalReceiptPath(path) {
  if (!path || !isAbsolute(path)) throw new Error('Fixture receipt must use an absolute path.');
  const fromRepo = relative(REPOSITORY_ROOT, resolve(path));
  if (fromRepo === '' || (!fromRepo.startsWith(`..${sep}`) && fromRepo !== '..'))
    throw new Error('Fixture receipt must be stored outside the repository.');
}

function appendReceipt(path, receipt) {
  assertExternalReceiptPath(path);
  appendFileSync(path, `${JSON.stringify(receipt)}\n`, { mode: 0o600, flag: 'a' });
}

export function assertFixturePhaseNotPreviouslyAttempted(path, scenarioId, phase) {
  assertExternalReceiptPath(path);
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  let receipts;
  try {
    receipts = text
      .split(/\r?\n/u)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    throw new Error(
      'Existing fixture receipt log is malformed; manual reconciliation is required.',
    );
  }
  if (receipts.some((receipt) => receipt.scenarioId === scenarioId && receipt.phase === phase))
    throw new Error(
      'Fixture phase already has a durable attempt receipt; reconcile before any retry.',
    );
}

export function validateFixtureApplyRequest({ scenarioId, phase, approval, manifest }) {
  const expected = fixtureApprovalExpectations(scenarioId, phase, manifest);
  for (const [field, value] of Object.entries(expected))
    if (JSON.stringify(approval?.[field]) !== JSON.stringify(value))
      throw new Error(
        `Fixture approval ${field} does not match the exact reviewed target and template.`,
      );
  return expected;
}

export function applyCanonicalFixture({
  scenarioId,
  phase,
  approval,
  manifestPath,
  receiptPath,
  localExecutionConfirmation: operatorConfirmation,
  exec = execFileSync,
}) {
  assertExternalReceiptPath(receiptPath);
  assertFixturePhaseNotPreviouslyAttempted(receiptPath, scenarioId, phase);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const expected = validateFixtureApplyRequest({ scenarioId, phase, approval, manifest });
  const sql = buildFixturePhaseSql(scenarioId, phase, manifest);
  const executionCategory =
    scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID && phase === 'identity'
      ? 'authorizationIdentity'
      : phase;
  assertFixturePhaseSqlStructure(sql, phase, executionCategory);
  const receiptStat = existsSync(receiptPath) ? lstatSync(receiptPath) : null;
  if (receiptStat && (!receiptStat.isFile() || receiptStat.isSymbolicLink()))
    throw new Error('Fixture receipt path is not a regular file.');
  const gateConfirmation = localExecutionConfirmation({
    gateCategory: expected.gateCategory,
    targetDatabase: expected.targetDatabase,
    targetOid: expected.targetOid,
    scenarioId,
    phase,
  });
  verifySprint4BExecutionApproval(approval, expected, {
    sourceManifestSha256: shaHex(readFileSync(manifestPath)),
    evidenceDirectory: dirname(resolve(receiptPath)),
    operatorConfirmation,
    scenarioId,
    phase,
  });
  const live = observeSprint4TargetInContainer(manifestPath, {
    execFile: exec,
    category: APPROVED_FINANCIAL_READER_CATEGORY,
  });
  for (const field of [
    'containerId',
    'imageId',
    'systemIdentifier',
    'database',
    'databaseOid',
    'disposableMarker',
    'ledgerCount',
    'ledgerHead',
  ])
    if (live.manifest[field] !== manifest[field])
      throw new Error(`Live fixture target ${field} differs from the approved manifest.`);
  const ids =
    scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID ? null : financialFixtureIdentity(scenarioId);
  const fixture = scenarios.find((item) => item.id === scenarioId) ?? {
    fixtureId: AUTHORIZATION_FIXTURE_ID,
    canonicalOperations: [],
  };
  const operationId = phase === 'events' && ids ? ids.operation : null;
  const factsSql = buildFixtureFactsSql(scenarioId);
  const beforeFacts = validateFixtureBeforeFacts(
    observeFixtureFacts(exec, manifest, factsSql),
    phase,
    scenarioId,
  );
  const startedAt = new Date().toISOString();
  let committed = false;
  let observedAfterFacts = 'NOT_OBSERVED';
  let observedRowEffects = null;
  try {
    const result = executeFixtureSqlGuarded(
      sql,
      (guardedSql) =>
        exec(
          'docker',
          [
            'exec',
            '--user',
            'postgres',
            '-i',
            APPROVED_SPRINT4_TARGET.containerId,
            'psql',
            '--no-psqlrc',
            '--quiet',
            '--set',
            'ON_ERROR_STOP=1',
            '--username',
            'postgres',
            '--dbname',
            manifest.database,
          ],
          { input: guardedSql, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'] },
        ),
      { scenarioId, phase, manifest },
    );
    committed = true;
    const output = typeof result === 'string' ? result : result.toString();
    observedAfterFacts = observeFixtureFacts(exec, manifest, factsSql);
    observedRowEffects = Object.fromEntries(
      Object.keys(beforeFacts).map((key) => [
        key,
        Number(observedAfterFacts[key]) - Number(beforeFacts[key]),
      ]),
    );
    const expectedRowEffects = expectedFixtureRowEffects(scenarioId, phase);
    for (const [key, expectedCount] of Object.entries(expectedRowEffects))
      if (observedRowEffects[key] !== expectedCount)
        throw new Error(
          `Fixture committed but postcondition ${key} row count differs from the reviewed effect.`,
        );
    const receipt = {
      kind: 'sprint4b-fixture-phase-receipt-v1',
      target: {
        containerId: manifest.containerId,
        systemIdentifier: manifest.systemIdentifier,
        database: manifest.database,
        databaseOid: manifest.databaseOid,
        marker: manifest.disposableMarker,
      },
      executionRecordSha256: localExecutionRecordSha256(approval),
      executionAuthorizationMethod:
        approval.executionPolicy === 'LOCAL_REHEARSAL_APPROVED'
          ? 'NONCRYPTOGRAPHIC_WRITTEN_LOCAL_RECORD'
          : 'ED25519_SIGNED_ENVELOPE',
      exactExecutionConfirmation: gateConfirmation,
      fixtureSetId: FIXTURE_SET_ID,
      scenarioId,
      fixtureId: fixture.fixtureId,
      phase,
      canonicalRpc: phase === 'events' ? fixture.canonicalOperations : null,
      idempotencyIdentifier: operationId,
      beforeFacts,
      afterFacts: observedAfterFacts,
      rowEffectCounts: observedRowEffects,
      expectedRowEffects,
      transactionStatus: 'COMMITTED',
      errorCategory: null,
      timestamp: new Date().toISOString(),
      outputSha256: shaHex(output),
      startedAt,
    };
    appendReceipt(receiptPath, receipt);
    return receipt;
  } catch (error) {
    // psql process failure cannot establish whether COMMIT reached the server.
    // Persist evidence and stop; never replay automatically.
    const receipt = {
      kind: 'sprint4b-fixture-phase-receipt-v1',
      target: {
        containerId: manifest.containerId,
        systemIdentifier: manifest.systemIdentifier,
        database: manifest.database,
        databaseOid: manifest.databaseOid,
        marker: manifest.disposableMarker,
      },
      executionRecordSha256: localExecutionRecordSha256(approval),
      executionAuthorizationMethod:
        approval.executionPolicy === 'LOCAL_REHEARSAL_APPROVED'
          ? 'NONCRYPTOGRAPHIC_WRITTEN_LOCAL_RECORD'
          : 'ED25519_SIGNED_ENVELOPE',
      exactExecutionConfirmation: gateConfirmation,
      fixtureSetId: FIXTURE_SET_ID,
      scenarioId,
      fixtureId: fixture.fixtureId,
      phase,
      canonicalRpc: phase === 'events' ? fixture.canonicalOperations : null,
      idempotencyIdentifier: operationId,
      beforeFacts,
      afterFacts: observedAfterFacts,
      rowEffectCounts: observedRowEffects,
      expectedRowEffects: expectedFixtureRowEffects(scenarioId, phase),
      ...fixtureFailureStatus(committed),
      timestamp: new Date().toISOString(),
      outputSha256: null,
      errorOutputSha256:
        error?.stdout || error?.stderr
          ? shaHex(
              Buffer.concat([Buffer.from(error.stdout ?? ''), Buffer.from(error.stderr ?? '')]),
            )
          : null,
      startedAt,
    };
    appendReceipt(receiptPath, receipt);
    throw Object.assign(
      new Error(
        committed
          ? 'Fixture transaction committed but post-commit verification failed. Independently reconcile source rows and operation IDs before any retry.'
          : 'Fixture phase stopped with an unknown commit outcome. Independently reconcile source rows and operation IDs before any retry.',
      ),
      { code: 'FIXTURE_COMMIT_OUTCOME_UNKNOWN', receipt, cause: error },
    );
  }
}

function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--review') {
    process.stdout.write(
      JSON.stringify(
        {
          fixtureSetId: FIXTURE_SET_ID,
          canonicalScenarioIds: [...runnable.keys()],
          authorizationFixtureScenarioId: AUTHORIZATION_FIXTURE_SCENARIO_ID,
          authorizationFixtureId: AUTHORIZATION_FIXTURE_ID,
          localApprovalPolicy: LOCAL_REHEARSAL_APPROVAL_POLICY,
          cryptographicReviewerProof: false,
          mode: 'review-only',
          writesExecuted: false,
        },
        null,
        2,
      ) + '\n',
    );
    return;
  }
  if (args[0] === '--apply' && args.length === 7) {
    const [, scenarioId, phase, approvalPath, manifestPath, receiptPath, operatorConfirmation] =
      args;
    const receipt = applyCanonicalFixture({
      scenarioId,
      phase,
      approval: JSON.parse(
        readFileSync(assertExternalLocalExecutionRecordPath(approvalPath), 'utf8'),
      ),
      manifestPath,
      receiptPath,
      localExecutionConfirmation: operatorConfirmation,
    });
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
    return;
  }
  if (args[0] !== '--render' || !['identity', 'events', 'plan'].includes(args[2]))
    throw new Error(
      'Use --review, --render <scenario-id> <plan>, --render <scenario-id> <identity|events> <observed-rehearsal-manifest.json>, or --apply <scenario-id> <identity|events> <local-execution-record.json> <rehearsal-manifest.json> <external-receipt.jsonl> <exact-local-execution-confirmation>.',
    );
  const [, scenarioId, kind] = args;
  let output;
  if (kind === 'plan') {
    if (args.length !== 3) throw new Error('Plan rendering takes no database manifest.');
    output = JSON.stringify(renderFixturePlan(scenarioId), null, 2);
  } else {
    if (args.length !== 4)
      throw new Error('Executable fixture SQL rendering requires the observed rehearsal manifest.');
    const manifest = JSON.parse(readFileSync(args[3], 'utf8'));
    output = buildFixturePhaseSql(scenarioId, kind, manifest);
    const executionCategory =
      scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID && kind === 'identity'
        ? 'authorizationIdentity'
        : kind;
    assertFixturePhaseSqlStructure(output, kind, executionCategory);
  }
  process.stdout.write(output.endsWith('\n') ? output : `${output}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
