import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  approvalSourceHashMap,
  targetIdentityFingerprint,
} from './sprint4b-approval-signature.mjs';
import {
  assertExternalLocalExecutionRecordPath,
  LOCAL_REHEARSAL_APPROVAL_POLICY,
  verifySprint4BExecutionApproval,
} from './sprint4b-local-rehearsal-approval.mjs';
import {
  APPROVED_SPRINT4_CLUSTER,
  APPROVED_SPRINT4_TARGET,
} from './sprint4-test-target-identity.mjs';
import { financialFixtureSetupSha256 } from './sprint4b-fixture-setup.run.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SPRINT4B_MIGRATION = resolve(
  HERE,
  '../supabase/migrations/20261107010000_phase_2_sprint_4b_financial_performance.sql',
);
export const SPRINT4B_DATABASE = 'luna_s4_independent_ledger185_4b_rehearsal1';
export const SPRINT4B_MARKER = `RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:${SPRINT4B_DATABASE}`;
export const PROTECTED_DATABASES = Object.freeze([
  APPROVED_SPRINT4_TARGET.database,
  APPROVED_SPRINT4_CLUSTER.sourceDatabase,
  APPROVED_SPRINT4_CLUSTER.sharedClusterClone,
]);
export const EXPECTED_MIGRATION_VERSION = '20261107010000';
export const EXPECTED_MIGRATION_NAME = 'phase_2_sprint_4b_financial_performance';
export const APPROVED_MIGRATION_SHA256 =
  'ee39bb8887b68dbe9c7b599de2bcb63b519f7fc913a1fc13436588b71bb498b7';
export const APPROVED_ADMINISTRATIVE_EXECUTOR = 'postgres';
export const APPROVED_SOURCE_MANIFEST_SHA256 =
  '8bf7b213ed00e9d1d18373b7ba14a11327b464947533f0f4e8d3452f14b8af52';
export const DISPOSABLE_RECLONE_RECOVERY_MODE = 'RECLONE_FROM_PROTECTED_LEDGER_185_BASELINE';
const DISPOSABLE_RECLONE_DISPOSITION = 'STOP_AND_REQUIRE_SEPARATE_RECLONE_AUTHORIZATION';
const APPROVED_BASELINE_CONTRACT = Object.freeze({
  database: APPROVED_SPRINT4_TARGET.database,
  databaseOid: APPROVED_SPRINT4_TARGET.databaseOid,
  ledgerCount: 185,
  ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
});

const fail = (reason) => {
  throw new Error(`Refusing Sprint 4B migration rehearsal: ${reason}.`);
};
const hash = (value) => createHash('sha256').update(value).digest('hex');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const safeDbName = /^luna_s4_independent_ledger185_4b_rehearsal1$/u;
const CATALOG_EVIDENCE_MARKER = 'LUNA_S4B_CATALOG_EVIDENCE:';

function migrationTargetFingerprint(target) {
  return targetIdentityFingerprint(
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
      ].map((key) => [key, target[key]]),
    ),
  );
}

function migrationApprovalScope(target, approval) {
  return {
    gateCategory: 'MIGRATION_APPLY',
    executionAssignment: 'LUNA-SPRINT4B-FINAL-DATABASE-REHEARSAL',
    targetDatabase: target.database,
    targetOid: target.databaseOid,
    targetIdentityFingerprint: migrationTargetFingerprint(target),
    sourceHashes: approvalSourceHashMap(approval.sourceBinding),
    migrationSha256: approval.migrationSha256,
    renderedFixtureSqlSha256: null,
  };
}

export function migrationSha256(migrationText = readFileSync(SPRINT4B_MIGRATION, 'utf8')) {
  return hash(migrationText);
}

export function migrationExecutionSourceBinding(
  migrationText = readFileSync(SPRINT4B_MIGRATION, 'utf8'),
) {
  const fileHash = (url) => hash(readFileSync(new URL(url, import.meta.url)));
  return {
    assignmentId: 'LUNA-SPRINT4B-FINAL-DATABASE-REHEARSAL',
    migrationSha256: hash(migrationText),
    migrationWrapperSha256: fileHash('./sprint4b-migration-rehearsal.run.mjs'),
    localApprovalPolicySha256: fileHash('./sprint4b-local-rehearsal-approval.mjs'),
    targetIdentityModuleSha256: fileHash('./sprint4-test-target-identity.mjs'),
    readerRunnerSha256: fileHash('./sprint4-financial-reader.run.mjs'),
    goldenContractSha256: fileHash(
      '../packages/sync-contracts/src/owner-financial-performance-golden.ts',
    ),
    fixtureSetupSha256: fileHash('./sprint4b-fixture-setup.run.mjs'),
    renderedFixtureSetupSha256: financialFixtureSetupSha256(),
  };
}

export function buildDisposableRecloneRecoveryPlan({
  target,
  targetManifestSha256,
  sourceManifestSha256,
}) {
  if (
    target?.database !== SPRINT4B_DATABASE ||
    target?.disposableMarker !== SPRINT4B_MARKER ||
    !Number.isSafeInteger(target?.databaseOid) ||
    target.databaseOid < 1 ||
    target.databaseOid === APPROVED_SPRINT4_TARGET.databaseOid
  )
    fail('re-clone recovery is limited to the exact disposable rehearsal identity');
  if (!/^[a-f0-9]{64}$/u.test(targetManifestSha256 ?? ''))
    fail('compact target manifest hash is required for re-clone recovery');
  if (sourceManifestSha256 !== APPROVED_SOURCE_MANIFEST_SHA256)
    fail('re-clone recovery must use the accepted protected-source manifest');
  const creatorSha256 = hash(
    readFileSync(new URL('./sprint4b-rehearsal-create.run.mjs', import.meta.url)),
  );
  return {
    recoveryMode: DISPOSABLE_RECLONE_RECOVERY_MODE,
    database: target.database,
    databaseOid: target.databaseOid,
    targetManifestSha256,
    targetIdentityFingerprint: migrationTargetFingerprint(target),
    protectedSource: {
      database: APPROVED_BASELINE_CONTRACT.database,
      databaseOid: APPROVED_BASELINE_CONTRACT.databaseOid,
      sourceManifestSha256: APPROVED_SOURCE_MANIFEST_SHA256,
      ledgerCount: APPROVED_BASELINE_CONTRACT.ledgerCount,
      ledgerHead: APPROVED_BASELINE_CONTRACT.ledgerHead,
    },
    approvedRecloneCreatorSha256: creatorSha256,
    failureDisposition: DISPOSABLE_RECLONE_DISPOSITION,
  };
}

export function verifyRecoveryArtifact(recovery, context = null) {
  if (recovery?.recoveryMode === DISPOSABLE_RECLONE_RECOVERY_MODE) {
    const { target, baseline } = context ?? {};
    if (!target || !baseline)
      fail('re-clone recovery plan requires the approved target and protected baseline context');
    if (
      recovery.database !== target.database ||
      recovery.databaseOid !== target.databaseOid ||
      recovery.targetManifestSha256 !== hash(JSON.stringify(target)) ||
      recovery.targetIdentityFingerprint !== migrationTargetFingerprint(target)
    )
      fail('re-clone recovery plan is not bound to the exact target manifest, OID, and identity');
    if (
      target.database !== SPRINT4B_DATABASE ||
      target.disposableMarker !== SPRINT4B_MARKER ||
      baseline.database !== APPROVED_BASELINE_CONTRACT.database ||
      baseline.databaseOid !== APPROVED_BASELINE_CONTRACT.databaseOid ||
      baseline.ledgerCount !== APPROVED_BASELINE_CONTRACT.ledgerCount ||
      baseline.ledgerHead !== APPROVED_BASELINE_CONTRACT.ledgerHead ||
      JSON.stringify(recovery.protectedSource) !==
        JSON.stringify({
          database: APPROVED_BASELINE_CONTRACT.database,
          databaseOid: APPROVED_BASELINE_CONTRACT.databaseOid,
          sourceManifestSha256: APPROVED_SOURCE_MANIFEST_SHA256,
          ledgerCount: APPROVED_BASELINE_CONTRACT.ledgerCount,
          ledgerHead: APPROVED_BASELINE_CONTRACT.ledgerHead,
        })
    )
      fail('re-clone recovery plan does not preserve the exact protected ledger-185 source');
    const creatorSha256 = hash(
      readFileSync(new URL('./sprint4b-rehearsal-create.run.mjs', import.meta.url)),
    );
    if (
      recovery.approvedRecloneCreatorSha256 !== creatorSha256 ||
      recovery.failureDisposition !== DISPOSABLE_RECLONE_DISPOSITION ||
      Object.hasOwn(recovery, 'artifactPath') ||
      Object.hasOwn(recovery, 'artifactSha256') ||
      Object.hasOwn(recovery, 'restoreVerificationId')
    )
      fail('re-clone recovery plan has an unreviewed creator, disposition, or restore-proof claim');
    return {
      mode: DISPOSABLE_RECLONE_RECOVERY_MODE,
      restorePerformed: false,
      automaticRecovery: false,
      targetDatabase: target.database,
      targetOid: target.databaseOid,
    };
  }
  if (!recovery || !isAbsolute(recovery.artifactPath))
    fail('absolute database-specific recovery artifact path is required');
  const fromRepo = relative(resolve(HERE, '..'), resolve(recovery.artifactPath));
  if (fromRepo === '' || (!fromRepo.startsWith(`..${sep}`) && fromRepo !== '..'))
    fail('recovery artifact must be stored outside the repository');
  let bytes;
  try {
    bytes = readFileSync(recovery.artifactPath);
  } catch {
    fail('approved recovery artifact is missing or unreadable');
  }
  if (hash(bytes) !== recovery.artifactSha256)
    fail('recovery artifact bytes differ from the approved SHA-256');
  return { path: recovery.artifactPath, sha256: recovery.artifactSha256, bytes: bytes.length };
}

export function validateRehearsalApplyPackage({
  target,
  approval,
  recovery,
  migrationText,
  baseline,
}) {
  if (!target || !approval || !recovery || typeof migrationText !== 'string')
    fail('target identity, independent approval, recovery evidence, and migration are required');
  if (target.containerId !== APPROVED_SPRINT4_TARGET.containerId)
    fail('full approved independent container ID does not match');
  if (
    target.imageId !== APPROVED_SPRINT4_TARGET.imageId ||
    target.imageDigest !== APPROVED_SPRINT4_TARGET.imageDigest
  )
    fail('approved PostgreSQL image identity does not match');
  if (target.systemIdentifier !== APPROVED_SPRINT4_TARGET.systemIdentifier)
    fail('PostgreSQL system ID does not match the independent cluster');
  if (!safeDbName.test(target.database ?? '') || PROTECTED_DATABASES.includes(target.database))
    fail('target is not a new disposable Sprint 4B rehearsal database');
  if (
    !Number.isSafeInteger(target.databaseOid) ||
    target.databaseOid < 1 ||
    target.databaseOid === APPROVED_SPRINT4_TARGET.databaseOid
  )
    fail('new rehearsal database OID is not pinned or collides with the protected baseline');
  if (target.disposableMarker !== `RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:${target.database}`)
    fail('disposable marker does not match the exact rehearsal database');
  if (
    target.executorRole !== 'luna_s4_test_executor' ||
    target.administrativeExecutor !== APPROVED_ADMINISTRATIVE_EXECUTOR
  )
    fail(
      'administrative executor must be the separately gated postgres identity; reader executor remains distinct',
    );
  if (
    baseline?.database !== APPROVED_SPRINT4_TARGET.database ||
    baseline?.databaseOid !== APPROVED_SPRINT4_TARGET.databaseOid ||
    baseline?.ledgerCount !== APPROVED_SPRINT4_CLUSTER.ledgerCount ||
    baseline?.ledgerHead !== APPROVED_SPRINT4_CLUSTER.ledgerHead ||
    target.ledgerCount !== APPROVED_SPRINT4_CLUSTER.ledgerCount ||
    target.ledgerHead !== APPROVED_SPRINT4_CLUSTER.ledgerHead
  )
    fail(
      'rehearsal is not at the exact ledger-185 predecessor or protected baseline evidence differs',
    );
  if (
    target.networkId !== APPROVED_SPRINT4_TARGET.networkId ||
    target.volumeName !== APPROVED_SPRINT4_TARGET.volumeName
  )
    fail('approved isolated network or data volume identity does not match');
  if (
    target.hbaSha256 !== APPROVED_SPRINT4_TARGET.hbaSha256 ||
    target.identSha256 !== APPROVED_SPRINT4_TARGET.identSha256 ||
    target.peerMap !== APPROVED_SPRINT4_TARGET.peerMap
  )
    fail('HBA/ident/peer authentication evidence does not match');
  const migrationDigest = hash(migrationText);
  if (migrationDigest !== APPROVED_MIGRATION_SHA256)
    fail('migration differs from the reviewed source checksum pin');
  if (
    approval.approvalId == null ||
    !String(approval.approvalId).trim() ||
    !approval.approver ||
    !approval.approvedAt
  )
    fail('named independent migration approval record is missing');
  if (
    approval.database !== target.database ||
    approval.databaseOid !== target.databaseOid ||
    approval.systemIdentifier !== target.systemIdentifier ||
    approval.containerId !== target.containerId
  )
    fail('independent approval is not bound to this exact database identity');
  if (approval.migrationSha256 !== migrationDigest)
    fail('migration checksum differs from independently approved SHA-256');
  if (
    JSON.stringify(approval.sourceBinding) !==
    JSON.stringify(migrationExecutionSourceBinding(migrationText))
  )
    fail(
      'approval is not bound to the exact migration, runner, golden contract, fixture setup, and assignment',
    );
  if (approval.targetManifestSha256 !== hash(JSON.stringify(target)))
    fail('target manifest digest differs from independently approved manifest digest');
  const recoveryDigest = hash(JSON.stringify(recovery));
  const recoveryBasis =
    recovery.recoveryMode === DISPOSABLE_RECLONE_RECOVERY_MODE
      ? verifyRecoveryArtifact(recovery, { target, baseline })
      : null;
  const recoveryArtifactSha256 =
    recovery.recoveryMode === DISPOSABLE_RECLONE_RECOVERY_MODE ? null : recovery.artifactSha256;
  if (
    recovery.database !== target.database ||
    recovery.databaseOid !== target.databaseOid ||
    (recovery.recoveryMode !== DISPOSABLE_RECLONE_RECOVERY_MODE &&
      (!isAbsolute(recovery.artifactPath ?? '') ||
        recovery.artifactSha256 == null ||
        !/^[a-f0-9]{64}$/u.test(recovery.artifactSha256) ||
        recovery.restoreVerificationId == null ||
        !String(recovery.restoreVerificationId).trim())) ||
    approval.recoveryManifestSha256 !== recoveryDigest ||
    approval.recoveryArtifactSha256 !== recoveryArtifactSha256
  )
    fail('target-bound recovery basis and matching approval evidence are required');
  if (approval.administrativeExecutor !== target.administrativeExecutor)
    fail('approval does not authorize the exact administrative execution identity');
  if (/\b(?:https?|postgres(?:ql)?):\/\//iu.test(JSON.stringify({ target, approval, recovery })))
    fail('URL-mode database targeting is prohibited');
  if (migrationDigest !== migrationSha256(migrationText))
    fail('migration digest changed during validation');
  return {
    migrationDigest,
    recoveryDigest,
    recoveryBasis,
    database: target.database,
    databaseOid: target.databaseOid,
  };
}

export function buildRehearsalIdentitySql(target, { final = false } = {}) {
  const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
  const count = final ? 186 : 185;
  const head = final ? EXPECTED_MIGRATION_VERSION : APPROVED_SPRINT4_CLUSTER.ledgerHead;
  const identityCheck = `DO $approved_s4b_identity$ BEGIN
  IF (pg_control_system()).system_identifier::text <> ${q(target.systemIdentifier)}
     OR current_database() <> ${q(target.database)}
     OR (SELECT oid FROM pg_database WHERE datname=current_database()) <> ${target.databaseOid}
     OR coalesce(shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database'),'') <> ${q(target.disposableMarker)}
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations) <> ${count}
     OR (SELECT max(version)::text FROM supabase_migrations.schema_migrations) <> ${q(head)} THEN
    RAISE EXCEPTION 'sprint4b_rehearsal_identity_or_ledger_mismatch';
  END IF;
END $approved_s4b_identity$;`;
  return `${identityCheck}\n`;
}

export function buildCatalogEvidenceSql(target, stage) {
  if (!['before', 'after'].includes(stage)) fail('catalog evidence stage is invalid');
  const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='10s';
SET LOCAL lock_timeout='1s';
${buildRehearsalIdentitySql(target, { final: stage === 'after' })}
SELECT ${q(CATALOG_EVIDENCE_MARKER)}||jsonb_build_object(
  'stage',${q(stage)},
  'database',current_database(),
  'databaseOid',(SELECT oid FROM pg_database WHERE datname=current_database()),
  'systemIdentifier',(pg_control_system()).system_identifier::text,
  'ledgerCount',(SELECT count(*) FROM supabase_migrations.schema_migrations),
  'ledgerHead',(SELECT max(version)::text FROM supabase_migrations.schema_migrations),
  'reader',(SELECT jsonb_build_object('owner',r.rolname,'securityDefiner',p.prosecdef,'volatility',p.provolatile,
    'config',p.proconfig,'acl',p.proacl::text,
    'definitionSha256',encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex'))
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_catalog.pg_roles r ON r.oid=p.proowner
    WHERE n.nspname='public' AND p.proname='owner_financial_performance_v1'
      AND pg_catalog.pg_get_function_identity_arguments(p.oid)='p_shop_id uuid, p_from_date date, p_to_date_exclusive date'),
  'capabilities',(SELECT jsonb_object_agg(x.signature,CASE WHEN p.oid IS NULL THEN NULL ELSE
      encode(extensions.digest(pg_catalog.pg_get_functiondef(p.oid),'sha256'),'hex') END)
    FROM (VALUES ('private.assert_sprint13_2a_capabilities()'),('private.assert_sprint13_2b_capabilities()'),
      ('private.assert_sprint13c_capabilities()'),('private.assert_refund_consumer_registry()'),
      ('private.assert_closing_regime_capabilities()')) x(signature)
    LEFT JOIN LATERAL (SELECT pg_catalog.to_regprocedure(x.signature) oid) p ON true),
  'refundRegistry',EXISTS(SELECT 1 FROM private.refund_consumer_registry
    WHERE consumer_signature='public.owner_financial_performance_v1(uuid,date,date)'),
  'creditRegistry',EXISTS(SELECT 1 FROM private.credit_consumer_registry
    WHERE consumer_signature='public.owner_financial_performance_v1(uuid,date,date)')
)::text;
${buildRehearsalIdentitySql(target, { final: stage === 'after' })}
ROLLBACK;`;
}

function captureCatalogEvidence(target, stage, exec = execFileSync) {
  const output = exec(
    'docker',
    [
      'exec',
      '--user',
      target.administrativeExecutor,
      '-i',
      target.containerId,
      'psql',
      '--no-psqlrc',
      '--quiet',
      '--tuples-only',
      '--no-align',
      '--set',
      'ON_ERROR_STOP=1',
      '--username',
      target.administrativeExecutor,
      '--dbname',
      target.database,
    ],
    {
      input: buildCatalogEvidenceSql(target, stage),
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  const rows = String(output)
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(CATALOG_EVIDENCE_MARKER));
  if (rows.length !== 1) fail(`catalog evidence query returned ${rows.length} rows`);
  try {
    return JSON.parse(rows[0].slice(CATALOG_EVIDENCE_MARKER.length));
  } catch {
    fail('catalog evidence result is malformed');
  }
}

export function buildApplyLedgerSql(migrationText) {
  if (/^\s*begin\s*;/iu.test(migrationText) || /\bcommit\s*;\s*$/iu.test(migrationText))
    fail(
      'migration must not manage its own transaction; wrapper owns migration and ledger atomicity',
    );
  if (
    /\b(?:create\s+index\s+concurrently|vacuum|alter\s+system|create\s+database|drop\s+database)\b/iu.test(
      migrationText,
    )
  )
    fail('migration contains a statement that cannot run safely in the approved transaction');
  const literal = `'${String(migrationText).replaceAll("'", "''")}'`;
  return `INSERT INTO supabase_migrations.schema_migrations(version,name,statements)
VALUES ('${EXPECTED_MIGRATION_VERSION}','${EXPECTED_MIGRATION_NAME}',ARRAY[${literal}]::text[]);
SELECT private.assert_refund_consumer_registry();
SELECT private.assert_sprint13_2a_capabilities();
SELECT private.assert_sprint13_2b_capabilities();
SELECT private.assert_sprint13c_capabilities();
SELECT private.assert_closing_regime_capabilities();
DO $sprint4b_postcondition$
BEGIN
  IF (SELECT count(*) FROM supabase_migrations.schema_migrations) <> 186
     OR (SELECT max(version)::text FROM supabase_migrations.schema_migrations) <> '${EXPECTED_MIGRATION_VERSION}'
     OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p
      WHERE p.oid='public.owner_financial_performance_v1(uuid,date,date)'::regprocedure
        AND p.proowner='postgres'::regrole::oid AND p.prosecdef AND p.provolatile='s'
        AND p.proconfig @> ARRAY['search_path=""','statement_timeout=10s']::text[])
     OR has_function_privilege('anon','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE')
     OR has_function_privilege('service_role','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.owner_financial_performance_v1(uuid,date,date)','EXECUTE')
     OR NOT EXISTS(SELECT 1 FROM private.refund_consumer_registry WHERE consumer_signature='public.owner_financial_performance_v1(uuid,date,date)')
     OR NOT EXISTS(SELECT 1 FROM private.credit_consumer_registry WHERE consumer_signature='public.owner_financial_performance_v1(uuid,date,date)') THEN
    RAISE EXCEPTION 'sprint4b_migration_postconditions_failed';
  END IF;
END $sprint4b_postcondition$;`;
}

export function buildAtomicMigrationSql(target, migrationText) {
  const migration = String(migrationText);
  return `BEGIN;
SET LOCAL statement_timeout='60s';
SET LOCAL lock_timeout='2s';
${buildRehearsalIdentitySql(target)}
${migration}
${buildApplyLedgerSql(migration)}
COMMIT;`;
}

export function classifyApplyFailure(stage, observation) {
  if (stage === 'commit') return { status: 'COMMIT_UNCERTAIN', mayHaveCommitted: true };
  if (stage === 'post-commit-evidence')
    return { status: 'POST_COMMIT_VERIFICATION_UNCERTAIN', mayHaveCommitted: true };
  if (
    observation?.ledgerCount === 185 &&
    observation?.ledgerHead === APPROVED_SPRINT4_CLUSTER.ledgerHead &&
    observation?.reader === null
  )
    return { status: 'TRANSACTION_ROLLED_BACK', mayHaveCommitted: false };
  if (observation?.ledgerCount === 185 && observation?.reader === false)
    return { status: 'ROLLED_BACK_OR_NOT_APPLIED', mayHaveCommitted: false };
  return { status: 'APPLICATION_STATE_UNCERTAIN', mayHaveCommitted: true };
}

function readOnlyPreflight(target, exec = execFileSync) {
  const psql = (sql) =>
    exec(
      'docker',
      [
        'exec',
        '--user',
        target.administrativeExecutor,
        '-i',
        target.containerId,
        'psql',
        '--no-psqlrc',
        '--quiet',
        '--tuples-only',
        '--no-align',
        '--set',
        'ON_ERROR_STOP=1',
        '--username',
        target.administrativeExecutor,
        '--dbname',
        target.database,
      ],
      { input: sql, encoding: 'utf8', timeout: 15_000, stdio: ['pipe', 'pipe', 'pipe'] },
    );
  const identity = psql(
    `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n${buildRehearsalIdentitySql(target)}\nSELECT current_database()||'|'||(SELECT oid FROM pg_database WHERE datname=current_database())||'|'||(SELECT count(*) FROM supabase_migrations.schema_migrations)||'|'||(SELECT max(version) FROM supabase_migrations.schema_migrations);\nROLLBACK;`,
  );
  return String(identity).trim();
}

export function runRehearsalApply({
  target,
  targetManifestPath,
  approval,
  recovery,
  migrationText,
  postManifestPath,
  beforeEvidencePath,
  afterEvidencePath,
  confirmation,
  exec = execFileSync,
}) {
  if (
    confirmation?.database !== target.database ||
    confirmation?.migrationSha256 !== migrationSha256(migrationText) ||
    confirmation?.administrativeExecutor !== APPROVED_ADMINISTRATIVE_EXECUTOR
  )
    fail(
      'separate operator confirmation must repeat the exact rehearsal database, migration SHA-256, and administrative executor',
    );
  if (!postManifestPath || !isAbsolute(postManifestPath))
    fail('absolute external post-migration manifest path is required');
  if (!targetManifestPath || !isAbsolute(targetManifestPath))
    fail('absolute trusted rehearsal target manifest path is required');
  for (const [label, path] of [
    ['post-migration identity manifest', postManifestPath],
    ['before catalog evidence', beforeEvidencePath],
    ['after catalog evidence', afterEvidencePath],
  ]) {
    if (!path || !isAbsolute(path)) fail(`${label} must use an absolute external path`);
    const fromRepo = relative(resolve(HERE, '..'), resolve(path));
    if (fromRepo === '' || (!fromRepo.startsWith(`..${sep}`) && fromRepo !== '..'))
      fail(`${label} must be stored outside the repository`);
  }
  const evidenceDirectories = new Set(
    [postManifestPath, beforeEvidencePath, afterEvidencePath].map((path) => dirname(resolve(path))),
  );
  if (evidenceDirectories.size !== 1)
    fail('post-manifest and catalog evidence must use the one approved evidence directory');
  const authorizationEvidence = verifySprint4BExecutionApproval(
    approval,
    migrationApprovalScope(target, approval),
    {
      sourceManifestSha256: hash(readFileSync(targetManifestPath)),
      evidenceDirectory: dirname(resolve(afterEvidencePath)),
      operatorConfirmation: confirmation?.localExecutionConfirmation,
    },
  );
  const validated = validateRehearsalApplyPackage({
    target,
    approval,
    recovery,
    migrationText,
    baseline: {
      database: APPROVED_SPRINT4_TARGET.database,
      databaseOid: APPROVED_SPRINT4_TARGET.databaseOid,
      ledgerCount: 185,
      ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
    },
  });
  const recoveryBasis = verifyRecoveryArtifact(recovery, {
    target,
    baseline: APPROVED_BASELINE_CONTRACT,
  });
  const docker = (...args) =>
    exec('docker', args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const container = JSON.parse(docker('inspect', '--format', '{{json .}}', target.containerId));
  if (container.Id !== target.containerId || container.Image !== target.imageId)
    fail('live full container ID or image identity differs from pinned target');
  const volumeMatches = container.Mounts?.some((mount) => mount.Name === target.volumeName);
  const network = container.NetworkSettings?.Networks?.[target.networkName];
  if (!volumeMatches || network?.NetworkID !== target.networkId)
    fail('live isolated volume or network identity differs from the approved target');
  const authHashes = String(
    docker(
      'exec',
      '--user',
      'postgres',
      target.containerId,
      'sha256sum',
      target.hbaFile,
      target.identFile,
    ),
  )
    .trim()
    .split(/\r?\n/u)
    .map((line) => line.split(/\s+/u)[0]);
  if (authHashes[0] !== target.hbaSha256 || authHashes[1] !== target.identSha256)
    fail('live HBA or ident file hash differs from the reviewed baseline');
  const preflight = readOnlyPreflight(target, exec);
  if (!preflight.endsWith(`|${target.databaseOid}|185|20261106220000`))
    fail('same-database read-only ledger preflight failed');
  const beforeCatalog = captureCatalogEvidence(target, 'before', exec);
  if (
    beforeCatalog.stage !== 'before' ||
    beforeCatalog.database !== target.database ||
    Number(beforeCatalog.databaseOid) !== target.databaseOid ||
    beforeCatalog.ledgerCount !== 185 ||
    beforeCatalog.ledgerHead !== APPROVED_SPRINT4_CLUSTER.ledgerHead ||
    beforeCatalog.reader !== null ||
    beforeCatalog.refundRegistry !== false ||
    beforeCatalog.creditRegistry !== false
  )
    fail('before catalog evidence does not prove the clean ledger-185 predecessor');
  writeFileSync(beforeEvidencePath, `${JSON.stringify(beforeCatalog, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
  const psqlArgs = [
    'exec',
    '--user',
    target.administrativeExecutor,
    '-i',
    target.containerId,
    'psql',
    '--no-psqlrc',
    '--quiet',
    '--set',
    'ON_ERROR_STOP=1',
    '--username',
    target.administrativeExecutor,
    '--dbname',
    target.database,
  ];
  try {
    exec('docker', psqlArgs, {
      input: buildAtomicMigrationSql(target, migrationText),
      encoding: 'utf8',
      timeout: 75_000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    // A lost Docker/psql response around COMMIT does not prove rollback. Never
    // retry automatically; preserve the pre-commit evidence and report uncertainty.
    let observation;
    try {
      observation = captureCatalogEvidence(target, 'before', exec);
    } catch {
      observation = null;
    }
    const state = classifyApplyFailure('transaction', observation);
    const wrapped = new Error(
      `Migration transaction failed; ${state.status}; automatic retry is prohibited.`,
    );
    wrapped.cause = error;
    wrapped.status = state.status;
    throw wrapped;
  }
  let afterCatalog;
  try {
    afterCatalog = captureCatalogEvidence(target, 'after', exec);
  } catch (error) {
    const wrapped = new Error(
      'Migration committed; POST_COMMIT_VERIFICATION_UNCERTAIN; preserve target for read-only recovery review.',
    );
    wrapped.cause = error;
    wrapped.status = 'POST_COMMIT_VERIFICATION_UNCERTAIN';
    throw wrapped;
  }
  afterCatalog.executionAuthorizationMethod =
    approval.executionPolicy === 'LOCAL_REHEARSAL_APPROVED'
      ? 'NONCRYPTOGRAPHIC_WRITTEN_LOCAL_RECORD'
      : 'ED25519_SIGNED_ENVELOPE';
  afterCatalog.executionRecordSha256 = authorizationEvidence.recordSha256 ?? null;
  afterCatalog.localExecutionConfirmation =
    authorizationEvidence.exactConfirmation ?? confirmation.localExecutionConfirmation;
  if (
    afterCatalog.stage !== 'after' ||
    afterCatalog.database !== target.database ||
    Number(afterCatalog.databaseOid) !== target.databaseOid ||
    !afterCatalog.reader ||
    afterCatalog.reader.owner !== 'postgres' ||
    afterCatalog.reader.securityDefiner !== true ||
    afterCatalog.reader.volatility !== 's' ||
    !Array.isArray(afterCatalog.reader.config) ||
    !afterCatalog.reader.config.includes('search_path=""') ||
    !afterCatalog.reader.config.includes('statement_timeout=10s') ||
    !/^[a-f0-9]{64}$/u.test(afterCatalog.reader.definitionSha256 ?? '') ||
    afterCatalog.refundRegistry !== true ||
    afterCatalog.creditRegistry !== true ||
    afterCatalog.ledgerCount !== 186 ||
    afterCatalog.ledgerHead !== EXPECTED_MIGRATION_VERSION
  ) {
    const error = new Error(
      'Post-commit catalog evidence failed required reader, registry, or ledger postconditions.',
    );
    error.status = 'POST_COMMIT_VERIFICATION_FAILED';
    throw error;
  }
  try {
    writeFileSync(afterEvidencePath, `${JSON.stringify(afterCatalog, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (cause) {
    const error = new Error(
      'Migration committed; POST_COMMIT_VERIFICATION_UNCERTAIN; evidence could not be archived.',
    );
    error.status = 'POST_COMMIT_VERIFICATION_UNCERTAIN';
    error.cause = cause;
    throw error;
  }
  try {
    const afterContainer = JSON.parse(
      docker('inspect', '--format', '{{json .}}', target.containerId),
    );
    const afterNetwork = afterContainer.NetworkSettings?.Networks?.[target.networkName];
    const afterHashes = String(
      docker(
        'exec',
        '--user',
        'postgres',
        target.containerId,
        'sha256sum',
        target.hbaFile,
        target.identFile,
      ),
    )
      .trim()
      .split(/\r?\n/u)
      .map((line) => line.split(/\s+/u)[0]);
    if (
      afterContainer.Id !== target.containerId ||
      afterContainer.Image !== target.imageId ||
      !afterContainer.Mounts?.some((mount) => mount.Name === target.volumeName) ||
      afterNetwork?.NetworkID !== target.networkId ||
      afterHashes[0] !== target.hbaSha256 ||
      afterHashes[1] !== target.identSha256
    )
      throw new Error(
        'container, volume, network, HBA, or ident identity changed during the migration rehearsal',
      );
  } catch (cause) {
    const error = new Error(
      'Migration committed; post-commit identity verification failed; preserve the rehearsal for read-only adjudication.',
    );
    error.status = 'POST_COMMIT_VERIFICATION_FAILED';
    error.cause = cause;
    throw error;
  }
  const postManifest = {
    ...target,
    schemaVersion: 3,
    approval: 'approved',
    profile: APPROVED_SPRINT4_TARGET.profile,
    ledgerCount: 186,
    ledgerHead: EXPECTED_MIGRATION_VERSION,
    allowedTestCategories: ['database-scoped-financial-reader'],
    prohibitedTestCategories: [
      'cluster-wide-role-changes',
      'alter-system',
      'cluster-global-mutations',
      'external-database-resets',
      'independent-cluster-suites',
      'suite-490',
      'role-mutating-negative-proofs',
      'privileged-role-proofs',
    ],
    manifestState: 'post-4b-migration',
    migrationSha256: validated.migrationDigest,
    migrationApprovalId: approval.approvalId,
    executionAuthorizationMethod:
      approval.executionPolicy === 'LOCAL_REHEARSAL_APPROVED'
        ? 'NONCRYPTOGRAPHIC_WRITTEN_LOCAL_RECORD'
        : 'ED25519_SIGNED_ENVELOPE',
    executionRecordSha256: authorizationEvidence.recordSha256 ?? null,
    localExecutionConfirmation:
      authorizationEvidence.exactConfirmation ?? confirmation.localExecutionConfirmation,
  };
  try {
    writeFileSync(postManifestPath, `${JSON.stringify(postManifest, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (cause) {
    const error = new Error(
      'Migration committed; post-migration identity manifest could not be archived.',
    );
    error.status = 'POST_COMMIT_VERIFICATION_UNCERTAIN';
    error.cause = cause;
    throw error;
  }
  return {
    ...validated,
    recoveryBasis,
    preflight,
    postcondition: 'ledger=186;head=20261107010000',
    postManifestPath,
    beforeEvidencePath,
    afterEvidencePath,
    executionAuthorizationMethod:
      approval.executionPolicy === 'LOCAL_REHEARSAL_APPROVED'
        ? 'NONCRYPTOGRAPHIC_WRITTEN_LOCAL_RECORD'
        : 'ED25519_SIGNED_ENVELOPE',
    executionRecordSha256: authorizationEvidence.recordSha256 ?? null,
  };
}

function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--review') {
    process.stdout.write(
      JSON.stringify(
        {
          mode: 'review-only',
          migration: SPRINT4B_MIGRATION,
          migrationSha256: migrationSha256(),
          sourceBinding: migrationExecutionSourceBinding(),
          target: SPRINT4B_DATABASE,
          protectedDatabases: PROTECTED_DATABASES,
          localApprovalPolicy: LOCAL_REHEARSAL_APPROVAL_POLICY,
          cryptographicReviewerProof: false,
          mutationExecuted: false,
        },
        null,
        2,
      ) + '\n',
    );
    return;
  }
  if (args[0] === '--dry-run' || args[0] === '--apply') {
    const apply = args[0] === '--apply';
    if (args.length !== (apply ? 11 : 5))
      fail(
        `${args[0]} requires target, execution record, recovery${apply ? ', external post-manifest, before/after evidence paths, exact database/SHA/executor confirmations, and exact local execution confirmation' : ' manifest and exact local confirmation'} paths`,
      );
    const [targetPath, approvalPath, recoveryPath] = args.slice(1);
    const target = readJson(targetPath);
    const approval = readJson(assertExternalLocalExecutionRecordPath(approvalPath));
    const recovery = readJson(recoveryPath);
    const migrationText = readFileSync(SPRINT4B_MIGRATION, 'utf8');
    const evidence = validateRehearsalApplyPackage({
      target,
      approval,
      recovery,
      migrationText,
      baseline: {
        database: APPROVED_SPRINT4_TARGET.database,
        databaseOid: APPROVED_SPRINT4_TARGET.databaseOid,
        ledgerCount: 185,
        ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
      },
    });
    const recoveryBasis = verifyRecoveryArtifact(recovery, {
      target,
      baseline: APPROVED_BASELINE_CONTRACT,
    });
    const expectedApproval = migrationApprovalScope(target, approval);
    if (!apply) {
      verifySprint4BExecutionApproval(approval, expectedApproval, {
        sourceManifestSha256: hash(readFileSync(targetPath)),
        evidenceDirectory: dirname(resolve(targetPath)),
        operatorConfirmation: args[4],
        confirmationAction: 'REVIEW',
      });
      process.stdout.write(
        JSON.stringify(
          {
            mode: 'dry-run',
            ...evidence,
            recoveryBasis,
            liveTargetInspected: false,
            mutationExecuted: false,
          },
          null,
          2,
        ) + '\n',
      );
      return;
    }
    process.stdout.write(
      JSON.stringify(
        runRehearsalApply({
          target,
          targetManifestPath: targetPath,
          approval,
          recovery,
          migrationText,
          postManifestPath: args[4],
          beforeEvidencePath: args[5],
          afterEvidencePath: args[6],
          confirmation: {
            database: args[7],
            migrationSha256: args[8],
            administrativeExecutor: args[9],
            localExecutionConfirmation: args[10],
          },
        }),
        null,
        2,
      ) + '\n',
    );
    return;
  }
  fail('only --review, --dry-run, or separately approved --apply is supported');
}

if (import.meta.url === `file://${process.argv[1]}`) main();
