import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
  REQUIRED_EXECUTIVE_SCOPE_DIRECTION,
  localExecutionConfirmation,
  localExecutionRecordSha256,
  verifySprint4BExecutionApproval,
} from './sprint4b-local-rehearsal-approval.mjs';
import { financialFixtureSetupSha256 } from './sprint4b-fixture-setup.run.mjs';
import {
  APPROVED_SPRINT4_CLUSTER,
  APPROVED_SPRINT4_TARGET,
  APPROVED_TEST_CATEGORY,
  observeSprint4TargetInContainer,
} from './sprint4-test-target-identity.mjs';
import {
  APPROVED_ADMINISTRATIVE_EXECUTOR,
  SPRINT4B_DATABASE,
  SPRINT4B_MARKER,
} from './sprint4b-migration-rehearsal.run.mjs';

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const fail = (reason) => {
  throw new Error(`Refusing rehearsal database creation: ${reason}.`);
};
const quoteIdent = (value) => `"${String(value).replaceAll('"', '""')}"`;
const quoteLit = (value) => `'${String(value).replaceAll("'", "''")}'`;
const shellQuote = (value) => `'${String(value).replaceAll("'", `'"'"'`)}'`;

const POST_3F_CAPABILITY_DIGEST =
  'cac75e98ca517aee59f5526481737fde14b002ea04161fa7d3e7d138db6181b8';

export function rehearsalCreationApprovalScope(sourceManifestSha256) {
  const sourceBinding = rehearsalCreationSourceBinding();
  return {
    gateCategory: 'REHEARSAL_DATABASE_CREATE',
    executionAssignment: 'LUNA-SPRINT4B-REHEARSAL-DATABASE-CREATION',
    targetDatabase: SPRINT4B_DATABASE,
    targetOid: null,
    targetIdentityFingerprint: targetIdentityFingerprint({
      containerId: APPROVED_SPRINT4_TARGET.containerId,
      imageId: APPROVED_SPRINT4_TARGET.imageId,
      systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
      sourceDatabase: APPROVED_SPRINT4_TARGET.database,
      sourceOid: APPROVED_SPRINT4_TARGET.databaseOid,
      targetDatabase: SPRINT4B_DATABASE,
    }),
    sourceHashes: approvalSourceHashMap(sourceBinding, { sourceManifestSha256 }),
    migrationSha256: sourceBinding.migrationSha256,
    renderedFixtureSqlSha256: sourceBinding.renderedFixtureSetupSha256,
  };
}

export function buildRehearsalCreationRecordDraft(sourceManifestSha256) {
  const sourceBinding = rehearsalCreationSourceBinding();
  const approvalScope = rehearsalCreationApprovalScope(sourceManifestSha256);
  return {
    draftStatus: 'INCOMPLETE_NOT_AUTHORIZED',
    executionPolicy: LOCAL_REHEARSAL_APPROVAL_POLICY.executionPolicy,
    kind: REHEARSAL_CREATE_APPROVAL_KIND,
    assignmentIdentifier: approvalScope.executionAssignment,
    gateCategory: approvalScope.gateCategory,
    executiveScopeDirection: REQUIRED_EXECUTIVE_SCOPE_DIRECTION,
    target: {
      containerId: APPROVED_SPRINT4_TARGET.containerId,
      systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
      database: SPRINT4B_DATABASE,
      databaseOid: null,
      identityFingerprint: approvalScope.targetIdentityFingerprint,
    },
    sourceManifestSha256,
    migrationSha256: approvalScope.migrationSha256,
    sourceHashes: approvalScope.sourceHashes,
    approvalScope,
    permittedExecutionStages: ['REHEARSAL_DATABASE_CREATE'],
    stopConditions: [...LOCAL_REHEARSAL_APPROVAL_POLICY.requiredStopConditions],
    evidenceDirectory: null,
    sourceBinding,
    sourceDatabase: APPROVED_SPRINT4_TARGET.database,
    sourceOid: APPROVED_SPRINT4_TARGET.databaseOid,
    database: SPRINT4B_DATABASE,
    containerId: APPROVED_SPRINT4_TARGET.containerId,
    systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
    templateClone: true,
    executorRole: 'luna_s4_test_executor',
    operatorConfirmation: localExecutionConfirmation({
      gateCategory: approvalScope.gateCategory,
      targetDatabase: approvalScope.targetDatabase,
      targetOid: approvalScope.targetOid,
    }),
    humanFieldsToComplete: [
      'independentReviewerVerdict',
      'reviewerIdentity',
      'approvalId',
      'approver',
      'approvedAt (UTC)',
    ],
    cryptographicIndependentApprovalProof: false,
  };
}

export function rehearsalCreationSourceBinding() {
  const sha = (url) =>
    createHash('sha256')
      .update(readFileSync(new URL(url, import.meta.url)))
      .digest('hex');
  return {
    assignmentId: 'LUNA-SPRINT4B-REHEARSAL-DATABASE-CREATION',
    creatorSha256: sha('./sprint4b-rehearsal-create.run.mjs'),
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

export const REHEARSAL_CREATE_APPROVAL_KIND = 'sprint4b-rehearsal-database-creation';

export function validateCreateApproval(approval) {
  if (
    !approval ||
    approval.kind !== REHEARSAL_CREATE_APPROVAL_KIND ||
    !approval.approvalId ||
    !approval.approver ||
    !approval.approvedAt
  )
    fail('named independent database-creation approval record is required');
  if (
    approval.containerId !== APPROVED_SPRINT4_TARGET.containerId ||
    approval.systemIdentifier !== APPROVED_SPRINT4_TARGET.systemIdentifier
  )
    fail('approval is not pinned to the independent PostgreSQL cluster');
  if (
    approval.sourceDatabase !== APPROVED_SPRINT4_TARGET.database ||
    approval.sourceOid !== APPROVED_SPRINT4_TARGET.databaseOid ||
    approval.database !== SPRINT4B_DATABASE
  )
    fail('approval must name the exact ledger-185 template and the one rehearsal database');
  if (
    approval.database === APPROVED_SPRINT4_TARGET.database ||
    approval.database === APPROVED_SPRINT4_CLUSTER.sourceDatabase ||
    approval.database === APPROVED_SPRINT4_CLUSTER.sharedClusterClone
  )
    fail('protected source or baseline cannot be the rehearsal target');
  if (approval.templateClone !== true || approval.executorRole !== 'luna_s4_test_executor')
    fail('approval must authorize template clone and the existing restricted executor');
  if (JSON.stringify(approval.sourceBinding) !== JSON.stringify(rehearsalCreationSourceBinding()))
    fail(
      'creation approval is not bound to the exact clone script, migration, golden contract, fixture setup, and assignment',
    );
  if (!/^[a-f0-9]{64}$/u.test(approval.sourceManifestSha256 ?? ''))
    fail('creation approval must pin the exact trusted ledger-185 source manifest hash');
  return approval;
}

export function buildClonePreflightSql() {
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT jsonb_build_object(
  'systemIdentifier',(pg_control_system()).system_identifier::text,
  'sourceDatabase',current_database(),
  'sourceOid',(SELECT oid FROM pg_database WHERE datname=current_database()),
  'sourceComment',shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database'),
  'rehearsalTargetExists',EXISTS(SELECT 1 FROM pg_database WHERE datname=${quoteLit(SPRINT4B_DATABASE)}),
  'serverReady',NOT pg_is_in_recovery(),
  'ledgerCount',(SELECT count(*) FROM supabase_migrations.schema_migrations),
  'ledgerHead',(SELECT max(version)::text FROM supabase_migrations.schema_migrations),
  'databaseIsTemplate',(SELECT datistemplate FROM pg_database WHERE datname=current_database()),
  'databaseSizeBytes',pg_database_size(current_database()),
  'activeConnections',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()),
  'preparedTransactions',(SELECT count(*) FROM pg_prepared_xacts WHERE database=current_database()),
  'financialCapabilityDigest',(SELECT encode(extensions.digest(pg_catalog.pg_get_functiondef('private.assert_sprint13_2a_capabilities()'::regprocedure),'sha256'),'hex')),
  'databaseSettings',(SELECT coalesce(jsonb_agg(jsonb_build_object('role',CASE WHEN s.setrole=0 THEN NULL ELSE r.rolname END,'name',split_part(x.setting,'=',1),'value',substr(x.setting,position('=' in x.setting)+1)) ORDER BY s.setrole,x.setting),'[]'::jsonb) FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid=s.setrole CROSS JOIN LATERAL unnest(s.setconfig) x(setting) WHERE s.setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database())),
  'executorExists',EXISTS(SELECT 1 FROM pg_roles WHERE rolname='luna_s4_test_executor'),
  'executorCanConnect',has_database_privilege('luna_s4_test_executor',current_database(),'CONNECT'),
  'extensions',(SELECT coalesce(jsonb_agg(extname ORDER BY extname),'[]'::jsonb) FROM pg_extension)
);
ROLLBACK;`;
}

export function validateDockerMemoryHeadroom({ memAvailableBytes, databaseSizeBytes }) {
  // Reserve one source-database footprint for template-copy/cache pressure,
  // plus 512 MiB so the existing PostgreSQL service retains operating room.
  const requiredBytes = Math.ceil(Number(databaseSizeBytes)) + 536870912;
  if (
    !Number.isSafeInteger(Number(memAvailableBytes)) ||
    !Number.isSafeInteger(Number(databaseSizeBytes)) ||
    Number(memAvailableBytes) < requiredBytes
  )
    fail('Docker VM MemAvailable is unavailable or below the justified clone threshold');
  return { availableBytes: Number(memAvailableBytes), requiredBytes };
}

export function parseDockerMemAvailable(meminfo) {
  const match = /^MemAvailable:\s+(\d+)\s+kB\s*$/mu.exec(meminfo ?? '');
  if (!match) fail('Docker VM /proc/meminfo does not expose MemAvailable');
  const bytes = Number(match[1]) * 1024;
  if (!Number.isSafeInteger(bytes))
    fail('Docker VM MemAvailable value is outside safe integer bounds');
  return bytes;
}

export function assertBaselineInvariant(before, after) {
  const fields = [
    'systemIdentifier',
    'sourceDatabase',
    'sourceOid',
    'sourceComment',
    'ledgerCount',
    'ledgerHead',
    'financialCapabilityDigest',
    'executorCanConnect',
  ];
  for (const field of fields) {
    const sameValue =
      field === 'sourceOid'
        ? Number.isSafeInteger(Number(after[field])) &&
          Number.isSafeInteger(Number(before[field])) &&
          Number(after[field]) === Number(before[field])
        : after[field] === before[field];
    if (!sameValue) fail(`protected baseline invariant ${field} changed during clone creation`);
  }
  const delta = Math.abs(Number(after.databaseSizeBytes) - Number(before.databaseSizeBytes));
  const materialThreshold = Math.max(67108864, Math.ceil(Number(before.databaseSizeBytes) * 0.05));
  if (delta > materialThreshold)
    fail('protected baseline database size changed materially; manual investigation is required');
  return {
    sizeBeforeBytes: Number(before.databaseSizeBytes),
    sizeAfterBytes: Number(after.databaseSizeBytes),
    sizeDeltaBytes: delta,
    sizeChangeMaterial: false,
  };
}

export function partialCreationState({
  database = SPRINT4B_DATABASE,
  oid = null,
  marker = null,
  completedSteps,
  failedStep,
  baselineAfter = null,
}) {
  return {
    status: 'REHEARSAL_DATABASE_PARTIALLY_CREATED',
    database,
    observedOid:
      oid !== null && oid !== undefined && Number.isSafeInteger(Number(oid)) && Number(oid) > 0
        ? Number(oid)
        : null,
    marker,
    completedSteps: [...completedSteps],
    failedStep,
    baselineAfter,
    recoveryRecommendation:
      'Stop. Do not retry CREATE DATABASE or drop the partial target. Independently inspect the target and baseline, then obtain manual recovery adjudication.',
  };
}

export function validateClonePreflight(observed, { targetExists = false } = {}) {
  if (
    observed.systemIdentifier !== APPROVED_SPRINT4_TARGET.systemIdentifier ||
    observed.sourceDatabase !== APPROVED_SPRINT4_TARGET.database ||
    Number(observed.sourceOid) !== APPROVED_SPRINT4_TARGET.databaseOid
  )
    fail('live source database identity differs from the protected accepted baseline');
  if (
    Number(observed.ledgerCount) !== APPROVED_SPRINT4_CLUSTER.ledgerCount ||
    observed.ledgerHead !== APPROVED_SPRINT4_CLUSTER.ledgerHead
  )
    fail('template does not have the accepted ledger-185 predecessor');
  if (
    observed.databaseIsTemplate !== false ||
    Number(observed.activeConnections) !== 0 ||
    Number(observed.preparedTransactions) !== 0
  )
    fail(
      'template clone preconditions require a non-template database with no active connections or prepared transactions',
    );
  if (
    !Number.isSafeInteger(Number(observed.databaseSizeBytes)) ||
    Number(observed.databaseSizeBytes) <= 0
  )
    fail('template database size could not be bounded');
  if (
    observed.rehearsalTargetExists !== targetExists ||
    observed.serverReady !== true ||
    observed.executorExists !== true ||
    observed.financialCapabilityDigest !== POST_3F_CAPABILITY_DIGEST ||
    observed.extensions === undefined ||
    !Array.isArray(observed.databaseSettings)
  )
    fail(
      targetExists
        ? 'post-clone baseline observation lost its target or source invariants'
        : 'executor, extension inventory, settings, or target-absence precondition cannot be verified',
    );
  const allowedSettings = new Set([
    'search_path',
    'statement_timeout',
    'lock_timeout',
    'idle_in_transaction_session_timeout',
    'timezone',
    'default_transaction_read_only',
  ]);
  if (
    observed.databaseSettings.some(
      (setting) => !allowedSettings.has(setting.name) || typeof setting.value !== 'string',
    )
  )
    fail('template has database settings outside the reviewed restoration allowlist');
  return observed;
}

export function validateTrustedCloneAuthentication(authentication) {
  if (!authentication || typeof authentication !== 'object')
    fail('trusted identity observer did not return authenticated HBA/ident evidence');
  if (
    authentication.hbaSha256 !== APPROVED_SPRINT4_TARGET.hbaSha256 ||
    authentication.identSha256 !== APPROVED_SPRINT4_TARGET.identSha256
  )
    fail('trusted observer HBA or ident file hash differs from the approved source manifest');
  if (
    authentication.peerMappingVerified !== true ||
    authentication.networkConnectionsRejected !== true ||
    !Array.isArray(authentication.localPeerDatabaseApplicability) ||
    !authentication.localPeerDatabaseApplicability.includes(SPRINT4B_DATABASE)
  )
    fail(
      'trusted observer did not prove rehearsal database peer/HBA applicability and route rejection',
    );
  return authentication;
}

export function cloneCommandPlan() {
  return [
    `docker exec --user postgres ${APPROVED_SPRINT4_TARGET.containerId} createdb --template=${APPROVED_SPRINT4_TARGET.database} ${SPRINT4B_DATABASE}`,
    `docker exec --user postgres ${APPROVED_SPRINT4_TARGET.containerId} psql --no-psqlrc --set ON_ERROR_STOP=1 --username postgres --dbname postgres --command ${shellQuote(`COMMENT ON DATABASE ${quoteIdent(SPRINT4B_DATABASE)} IS ${quoteLit(SPRINT4B_MARKER)}`)}`,
    `docker exec --user postgres ${APPROVED_SPRINT4_TARGET.containerId} psql --no-psqlrc --set ON_ERROR_STOP=1 --username postgres --dbname postgres --command ${shellQuote(`REVOKE ALL PRIVILEGES ON DATABASE ${quoteIdent(SPRINT4B_DATABASE)} FROM PUBLIC, anon, authenticated, service_role, supabase_admin, luna_s4_test_executor; GRANT CONNECT ON DATABASE ${quoteIdent(SPRINT4B_DATABASE)} TO luna_s4_test_executor`)}`,
  ];
}

function psql(exec, database, sql, role = 'postgres') {
  return exec(
    'docker',
    [
      'exec',
      '--user',
      role,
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
      role,
      '--dbname',
      database,
    ],
    { input: sql, encoding: 'utf8', timeout: 15000, stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim();
}

export function createRehearsalDatabase({
  approval,
  sourceManifestPath,
  outputManifestPath,
  confirmation,
  exec = execFileSync,
}) {
  validateCreateApproval(approval);
  if (
    confirmation?.database !== SPRINT4B_DATABASE ||
    confirmation?.sourceDatabase !== APPROVED_SPRINT4_TARGET.database ||
    confirmation?.sourceOid !== APPROVED_SPRINT4_TARGET.databaseOid
  )
    fail(
      'separate operator confirmation must repeat the exact rehearsal and ledger-185 source identities',
    );
  const approvalScope = rehearsalCreationApprovalScope(approval.sourceManifestSha256);
  verifySprint4BExecutionApproval(approval, approvalScope, {
    sourceManifestSha256: approval.sourceManifestSha256,
    evidenceDirectory: dirname(resolve(outputManifestPath)),
    operatorConfirmation: confirmation?.localExecutionConfirmation,
  });
  for (const [label, path] of [
    ['trusted source manifest', sourceManifestPath],
    ['external output manifest', outputManifestPath],
  ]) {
    if (!path || !isAbsolute(path)) fail(`${label} must use an absolute path`);
    const fromRepo = relative(REPOSITORY_ROOT, resolve(path));
    if (fromRepo === '' || (!fromRepo.startsWith(`..${sep}`) && fromRepo !== '..'))
      fail(`${label} must be outside the repository`);
  }
  const sourceManifestSha256 = createHash('sha256')
    .update(readFileSync(sourceManifestPath))
    .digest('hex');
  if (approval.sourceManifestSha256 !== sourceManifestSha256)
    fail('creation approval source-manifest SHA-256 differs from the supplied trusted manifest');
  const trustedObservation = observeSprint4TargetInContainer(sourceManifestPath, {
    execFile: exec,
    category: APPROVED_TEST_CATEGORY,
    additionalDatabaseNames: [SPRINT4B_DATABASE],
  });
  const trusted = trustedObservation.manifest;
  validateTrustedCloneAuthentication(trustedObservation.observed.authentication);
  for (const key of [
    'containerId',
    'imageId',
    'systemIdentifier',
    'database',
    'databaseOid',
    'ledgerCount',
    'ledgerHead',
  ])
    if (
      trusted[key] !== APPROVED_SPRINT4_TARGET[key] &&
      key !== 'ledgerCount' &&
      key !== 'ledgerHead'
    )
      fail(`trusted source ${key} differs from the protected baseline`);
  if (trusted.ledgerCount !== 185 || trusted.ledgerHead !== '20261106220000')
    fail('trusted source ledger is not 185 at the accepted head');
  const before = JSON.parse(psql(exec, APPROVED_SPRINT4_TARGET.database, buildClonePreflightSql()));
  validateClonePreflight(before);
  const containerInfo = JSON.parse(
    exec('docker', ['inspect', '--format', '{{json .}}', APPROVED_SPRINT4_TARGET.containerId], {
      encoding: 'utf8',
      timeout: 15000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );
  if (
    containerInfo.Id !== APPROVED_SPRINT4_TARGET.containerId ||
    containerInfo.Image !== APPROVED_SPRINT4_TARGET.imageId ||
    containerInfo.State?.Running !== true ||
    (containerInfo.State?.Health?.Status && containerInfo.State.Health.Status !== 'healthy')
  )
    fail('full container/image identity or PostgreSQL container health changed before clone');
  const volume = containerInfo.Mounts?.find(
    (mount) => mount.Name === APPROVED_SPRINT4_TARGET.volumeName,
  );
  if (!volume?.Destination)
    fail('approved database volume is not mounted at its observed destination');
  const disk = exec(
    'docker',
    [
      'exec',
      '--user',
      'postgres',
      APPROVED_SPRINT4_TARGET.containerId,
      'df',
      '-Pk',
      volume.Destination,
    ],
    { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] },
  )
    .trim()
    .split(/\r?\n/u)
    .at(-1)
    .trim()
    .split(/\s+/u);
  const availableBytes = Number(disk[3]) * 1024;
  const requiredBytes = Math.ceil(Number(before.databaseSizeBytes) * 1.25 + 268435456);
  if (!Number.isSafeInteger(availableBytes) || availableBytes < requiredBytes)
    fail('isolated database volume lacks the approved clone headroom');
  const meminfo = exec(
    'docker',
    ['exec', '--user', 'postgres', APPROVED_SPRINT4_TARGET.containerId, 'cat', '/proc/meminfo'],
    { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const availableMemoryBytes = parseDockerMemAvailable(meminfo);
  const { requiredBytes: requiredMemoryBytes } = validateDockerMemoryHeadroom({
    memAvailableBytes: availableMemoryBytes,
    databaseSizeBytes: Number(before.databaseSizeBytes),
  });
  const [createdbCommand, markerCommand, grantCommand] = cloneCommandPlan();
  const completedSteps = [];
  let failedStep = 'create-database';
  let createAttempted = false;
  try {
    // Commands are tokenized to preserve the fixed target; no shell, URL, or fallback mode.
    createAttempted = true;
    exec(
      'docker',
      [
        'exec',
        '--user',
        'postgres',
        APPROVED_SPRINT4_TARGET.containerId,
        'createdb',
        `--template=${APPROVED_SPRINT4_TARGET.database}`,
        SPRINT4B_DATABASE,
      ],
      { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    completedSteps.push('create-database');
    failedStep = 'set-disposable-marker';
    exec(
      'docker',
      [
        'exec',
        '--user',
        'postgres',
        APPROVED_SPRINT4_TARGET.containerId,
        'psql',
        '--no-psqlrc',
        '--set',
        'ON_ERROR_STOP=1',
        '--username',
        'postgres',
        '--dbname',
        'postgres',
        '--command',
        `COMMENT ON DATABASE ${quoteIdent(SPRINT4B_DATABASE)} IS ${quoteLit(SPRINT4B_MARKER)}`,
      ],
      { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    completedSteps.push('set-disposable-marker');
    failedStep = 'restore-database-acl';
    exec(
      'docker',
      [
        'exec',
        '--user',
        'postgres',
        APPROVED_SPRINT4_TARGET.containerId,
        'psql',
        '--no-psqlrc',
        '--set',
        'ON_ERROR_STOP=1',
        '--username',
        'postgres',
        '--dbname',
        'postgres',
        '--command',
        `REVOKE ALL PRIVILEGES ON DATABASE ${quoteIdent(SPRINT4B_DATABASE)} FROM PUBLIC, anon, authenticated, service_role, supabase_admin, luna_s4_test_executor; GRANT CONNECT ON DATABASE ${quoteIdent(SPRINT4B_DATABASE)} TO luna_s4_test_executor`,
      ],
      { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    completedSteps.push('restore-database-acl');
    for (const setting of before.databaseSettings) {
      failedStep = `restore-setting:${setting.name}`;
      if (setting.role !== null && typeof setting.role !== 'string')
        fail('database role setting has no resolvable role identity');
      const statement =
        setting.role === null
          ? `ALTER DATABASE ${quoteIdent(SPRINT4B_DATABASE)} SET ${quoteIdent(setting.name)} TO ${quoteLit(setting.value)}`
          : `ALTER ROLE ${quoteIdent(setting.role)} IN DATABASE ${quoteIdent(SPRINT4B_DATABASE)} SET ${quoteIdent(setting.name)} TO ${quoteLit(setting.value)}`;
      exec(
        'docker',
        [
          'exec',
          '--user',
          'postgres',
          APPROVED_SPRINT4_TARGET.containerId,
          'psql',
          '--no-psqlrc',
          '--set',
          'ON_ERROR_STOP=1',
          '--username',
          'postgres',
          '--dbname',
          'postgres',
          '--command',
          statement,
        ],
        { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    }
    completedSteps.push('restore-database-settings');
    failedStep = 'observe-new-database-oid';
    const oid = Number(
      psql(
        exec,
        'postgres',
        `SELECT oid FROM pg_database WHERE datname=${quoteLit(SPRINT4B_DATABASE)};`,
      ),
    );
    if (!Number.isSafeInteger(oid) || oid < 1 || oid === APPROVED_SPRINT4_TARGET.databaseOid)
      fail('new database OID was not uniquely observed');
    completedSteps.push('observe-new-database-oid');
    failedStep = 'verify-restricted-executor';
    const identity = JSON.parse(
      psql(
        exec,
        SPRINT4B_DATABASE,
        `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT jsonb_build_object('systemIdentifier',(pg_control_system()).system_identifier::text,'database',current_database(),'databaseOid',(SELECT oid FROM pg_database WHERE datname=current_database()),'marker',shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database'),'ledgerCount',(SELECT count(*) FROM supabase_migrations.schema_migrations),'ledgerHead',(SELECT max(version)::text FROM supabase_migrations.schema_migrations),'sessionUser',session_user,'executorCanConnect',has_database_privilege('luna_s4_test_executor',current_database(),'CONNECT'),'deniedRoleConnect',NOT EXISTS(SELECT 1 FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='CONNECT') AND NOT has_database_privilege('anon',current_database(),'CONNECT') AND NOT has_database_privilege('authenticated',current_database(),'CONNECT') AND NOT has_database_privilege('service_role',current_database(),'CONNECT'),'extensions',(SELECT coalesce(jsonb_agg(extname ORDER BY extname),'[]'::jsonb) FROM pg_extension),'databaseSettings',(SELECT coalesce(jsonb_agg(jsonb_build_object('role',CASE WHEN s.setrole=0 THEN NULL ELSE r.rolname END,'name',split_part(x.setting,'=',1),'value',substr(x.setting,position('=' in x.setting)+1)) ORDER BY s.setrole,x.setting),'[]'::jsonb) FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid=s.setrole CROSS JOIN LATERAL unnest(s.setconfig) x(setting) WHERE s.setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database()))); ROLLBACK;`,
        'luna_s4_test_executor',
      ),
    );
    completedSteps.push('verify-restricted-executor');
    failedStep = 'reverify-protected-baseline';
    const afterSource = JSON.parse(
      psql(exec, APPROVED_SPRINT4_TARGET.database, buildClonePreflightSql()),
    );
    validateClonePreflight(afterSource, { targetExists: true });
    const baselineSizeEvidence = assertBaselineInvariant(before, afterSource);
    completedSteps.push('reverify-protected-baseline');
    if (
      identity.database !== SPRINT4B_DATABASE ||
      Number(identity.databaseOid) !== oid ||
      identity.marker !== SPRINT4B_MARKER ||
      Number(identity.ledgerCount) !== 185 ||
      identity.ledgerHead !== APPROVED_SPRINT4_CLUSTER.ledgerHead ||
      identity.sessionUser !== 'luna_s4_test_executor' ||
      identity.executorCanConnect !== true ||
      identity.deniedRoleConnect !== true ||
      JSON.stringify(identity.extensions) !== JSON.stringify(before.extensions) ||
      JSON.stringify(identity.databaseSettings) !== JSON.stringify(before.databaseSettings)
    )
      fail(
        'cloned database fails restricted executor peer/HBA connection or identity postconditions',
      );
    const manifest = {
      schemaVersion: 3,
      approval: 'approved',
      profile: APPROVED_SPRINT4_TARGET.profile,
      ...APPROVED_SPRINT4_TARGET,
      database: SPRINT4B_DATABASE,
      databaseOid: oid,
      ledgerCount: 185,
      ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
      disposableMarker: SPRINT4B_MARKER,
      allowedTestCategories: [APPROVED_TEST_CATEGORY],
      prohibitedTestCategories: trusted.prohibitedTestCategories,
      manifestState: 'pre-4b-migration',
      creationApprovalId: approval.approvalId,
      executionAuthorizationMethod:
        approval.executionPolicy === 'LOCAL_REHEARSAL_APPROVED'
          ? 'NONCRYPTOGRAPHIC_WRITTEN_LOCAL_RECORD'
          : 'ED25519_SIGNED_ENVELOPE',
      executionRecordSha256: localExecutionRecordSha256(approval),
      localExecutionConfirmation: confirmation.localExecutionConfirmation,
      administrativeExecutor: APPROVED_ADMINISTRATIVE_EXECUTOR,
    };
    writeFileSync(outputManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
    completedSteps.push('write-identity-manifest');
    return {
      before,
      identity,
      storage: {
        volumeName: APPROVED_SPRINT4_TARGET.volumeName,
        destination: volume.Destination,
        availableBytes,
        requiredBytes,
        availableMemoryBytes,
        requiredMemoryBytes,
        baselineSizeEvidence,
      },
      manifestPath: outputManifestPath,
      commands: [createdbCommand, markerCommand, grantCommand],
    };
  } catch (error) {
    let observed = null;
    let baselineAfter;
    try {
      observed = JSON.parse(
        psql(
          exec,
          'postgres',
          `SELECT jsonb_build_object('oid',(SELECT oid FROM pg_database WHERE datname=${quoteLit(SPRINT4B_DATABASE)}),'marker',shobj_description((SELECT oid FROM pg_database WHERE datname=${quoteLit(SPRINT4B_DATABASE)}),'pg_database'))::text;`,
        ),
      );
    } catch {
      /* database catalog observation itself may be unavailable */
    }
    if (createAttempted) {
      try {
        baselineAfter = JSON.parse(
          psql(exec, APPROVED_SPRINT4_TARGET.database, buildClonePreflightSql()),
        );
      } catch {
        baselineAfter = { status: 'UNAVAILABLE' };
      }
      const state = partialCreationState({
        database: SPRINT4B_DATABASE,
        oid: observed?.oid == null ? null : Number(observed.oid),
        marker: observed?.marker ?? null,
        completedSteps,
        failedStep,
        baselineAfter,
      });
      state.executionAuthorizationMethod =
        approval.executionPolicy === 'LOCAL_REHEARSAL_APPROVED'
          ? 'NONCRYPTOGRAPHIC_WRITTEN_LOCAL_RECORD'
          : 'ED25519_SIGNED_ENVELOPE';
      state.executionRecordSha256 = localExecutionRecordSha256(approval);
      state.localExecutionConfirmation = confirmation?.localExecutionConfirmation ?? null;
      try {
        writeFileSync(outputManifestPath, `${JSON.stringify(state, null, 2)}\n`, {
          flag: 'wx',
          mode: 0o600,
        });
      } catch {
        /* preserve existing evidence; never overwrite */
      }
      throw Object.assign(
        new Error(
          'Rehearsal database is partially created; no automatic cleanup or retry was attempted.',
        ),
        { code: state.status, state, cause: error },
      );
    }
    throw error;
  }
}

function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--review') {
    process.stdout.write(
      JSON.stringify(
        {
          mode: 'review-only',
          source: APPROVED_SPRINT4_TARGET.database,
          target: SPRINT4B_DATABASE,
          commands: cloneCommandPlan(),
          localApprovalPolicy: LOCAL_REHEARSAL_APPROVAL_POLICY,
          sourceBinding: rehearsalCreationSourceBinding(),
          cryptographicReviewerProof: false,
          creationExecuted: false,
        },
        null,
        2,
      ) + '\n',
    );
    return;
  }
  if (args[0] !== '--create' || args.length !== 8)
    fail(
      'only --review or separately approved --create <execution-record.json> <trusted-source-manifest> <external-output-manifest> <target-name-confirmation> <source-name-confirmation> <source-OID-confirmation> <exact-local-execution-confirmation> is supported',
    );
  const approvalPath = assertExternalLocalExecutionRecordPath(args[1]);
  const approval = JSON.parse(readFileSync(approvalPath, 'utf8'));
  const result = createRehearsalDatabase({
    approval,
    sourceManifestPath: args[2],
    outputManifestPath: args[3],
    confirmation: {
      database: args[4],
      sourceDatabase: args[5],
      sourceOid: Number(args[6]),
      localExecutionConfirmation: args[7],
    },
  });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (error) {
    if (error?.state?.status === 'REHEARSAL_DATABASE_PARTIALLY_CREATED')
      process.stderr.write(`${JSON.stringify(error.state, null, 2)}\n`);
    throw error;
  }
}
