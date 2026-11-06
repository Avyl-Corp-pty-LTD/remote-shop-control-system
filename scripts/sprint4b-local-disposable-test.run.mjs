import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  assertFixturePhaseSqlStructure,
  buildFixtureFactsSql,
  expectedFixtureRowEffects,
  financialFixtureIdentity,
  renderAuthorizationIdentitySql,
  renderCanonicalEventsSql,
  renderIdentityProvisionSql,
  validateFixtureBeforeFacts,
  AUTHORIZATION_FIXTURE_SCENARIO_ID,
  FINANCIAL_AUTH_FIXTURE_IDENTITIES,
} from './sprint4b-fixture-setup.run.mjs';
import { ownerFinancialPerformanceGoldenScenarios } from '../packages/sync-contracts/src/owner-financial-performance-golden.ts';
import { LOCAL_DISPOSABLE_TEST_TARGET as TARGET } from './sprint4-test-target-identity.mjs';
import {
  buildFinancialReaderAclProofSql,
  buildFinancialOracleAclProofSql,
  buildFinancialSourceOracleSql,
  buildFinancialReaderSql,
  buildFinancialReaderDeniedSql,
  assertFinancialGoldenThreeWay,
  parseFinancialReaderAclProof,
  parseFinancialReaderDenialProof,
  parseFinancialReaderResult,
  parseFinancialSourceOracle,
} from './sprint4-financial-reader.run.mjs';
import {
  buildLocalDisposableOracleIdentityAssertion,
  buildLocalDisposableSprint4IdentityAssertion,
} from './sprint4-test-target-identity.mjs';

const EXECUTOR = TARGET.executorRole;
const TARGET_FINGERPRINT = createHash('sha256').update(JSON.stringify(TARGET)).digest('hex');
const EVIDENCE_DIR = join(
  homedir(),
  'Library/Application Support/AvylDigitalLabs/maintenance/luna-s4b-clean-20261106-a1',
);
const RECEIPTS = join(EVIDENCE_DIR, 'local-disposable-financial-tests.jsonl');
const SECRET_FILE = join(EVIDENCE_DIR, 'financial-reader-executor.secret');

function refuse(message) {
  throw new Error(`LOCAL_DISPOSABLE_TEST refused: ${message}`);
}

function quote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function ensureEvidenceDirectory() {
  mkdirSync(EVIDENCE_DIR, { recursive: true, mode: 0o700 });
  chmodSync(EVIDENCE_DIR, 0o700);
}

export function assertLocalDisposableContainer(observed) {
  const network = observed?.NetworkSettings?.Networks?.[TARGET.networkName];
  const volume = observed?.Mounts?.filter(
    (mount) => mount.Type === 'volume' && mount.Destination === '/var/lib/postgresql/data',
  );
  if (
    observed?.Id !== TARGET.containerId ||
    observed?.Image !== TARGET.imageId ||
    observed?.Name !== `/${TARGET.containerName}` ||
    observed?.State?.Running !== true ||
    observed?.Config?.Labels?.['com.docker.compose.project'] !== TARGET.projectId ||
    observed?.Config?.Labels?.['com.supabase.cli.project'] !== TARGET.projectId ||
    network?.NetworkID !== TARGET.networkId ||
    !Array.isArray(volume) ||
    volume.length !== 1 ||
    volume[0].Name !== TARGET.volumeName
  ) {
    refuse(
      'container, image, project labels, dedicated network, or volume differs from the exact allowlist',
    );
  }
  return {
    containerId: observed.Id,
    imageId: observed.Image,
    networkId: network.NetworkID,
    volumeName: volume[0].Name,
  };
}

export function buildLocalDatabaseIdentitySql({ category, executor = 'postgres' }) {
  const allowed = new Map([
    ['identity', 'sprint4b-fixture-identity'],
    ['events', 'sprint4b-fixture-events'],
    ['authorizationIdentity', 'sprint4b-fixture-authorization-identities'],
    ['reader', 'sprint4b-financial-reader'],
  ]);
  const expectedCategory = allowed.get(category);
  if (!expectedCategory || !['postgres', EXECUTOR].includes(executor))
    refuse('unknown fixed execution category or database identity');
  return `SET LOCAL luna.fixture.execution_category=${quote(expectedCategory)};
DO $fixture_database_identity$ BEGIN
  IF (pg_control_system()).system_identifier::text IS DISTINCT FROM ${quote(TARGET.systemIdentifier)}
     OR current_database() IS DISTINCT FROM ${quote(TARGET.database)}
     OR (SELECT oid FROM pg_database WHERE datname=current_database()) IS DISTINCT FROM ${TARGET.databaseOid}::oid
     OR shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database') IS DISTINCT FROM ${quote(TARGET.disposableMarker)}
     OR current_setting('luna.fixture.execution_category',true) IS DISTINCT FROM ${quote(expectedCategory)}
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations) <> ${TARGET.ledgerCount}
     OR (SELECT max(version)::text FROM supabase_migrations.schema_migrations) IS DISTINCT FROM ${quote(TARGET.ledgerHead)}
     OR session_user IS DISTINCT FROM ${quote(executor)} OR current_user IS DISTINCT FROM ${quote(executor)} THEN
    RAISE EXCEPTION 'local_disposable_database_identity_mismatch';
  END IF;
END $fixture_database_identity$;`;
}

function inspectContainer() {
  const result = execFileSync('docker', ['inspect', TARGET.containerName], { encoding: 'utf8' });
  const rows = JSON.parse(result);
  if (rows.length !== 1) refuse('exact container name did not resolve to one target');
  return assertLocalDisposableContainer(rows[0]);
}

function psql(sql, { executor = 'postgres', password = null } = {}) {
  inspectContainer();
  const args = ['exec', '--user', 'postgres'];
  if (password !== null) args.push('-e', `PGPASSWORD=${password}`);
  args.push(
    '-i',
    TARGET.containerId,
    'psql',
    '--no-psqlrc',
    '--quiet',
    '--tuples-only',
    '--no-align',
    '--set',
    'ON_ERROR_STOP=1',
  );
  if (executor !== 'postgres') args.push('-h', '127.0.0.1');
  args.push('--username', executor, '--dbname', TARGET.database);
  return execFileSync('docker', args, {
    encoding: 'utf8',
    input: sql,
    timeout: 20_000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function observeIdentity() {
  const row = psql(`SELECT jsonb_build_object(
  'systemIdentifier',(pg_catalog.pg_control_system()).system_identifier::text,
  'database',current_database(),
  'databaseOid',(SELECT oid::int FROM pg_catalog.pg_database WHERE datname=current_database()),
  'marker',pg_catalog.shobj_description((SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()),'pg_database'),
  'ledgerCount',(SELECT count(*)::int FROM supabase_migrations.schema_migrations),
  'ledgerHead',(SELECT max(version)::text FROM supabase_migrations.schema_migrations),
  'readerInstalled',to_regprocedure('public.owner_financial_performance_v1(uuid,date,date)') IS NOT NULL
)::text;`).trim();
  const identity = JSON.parse(row);
  if (
    identity.systemIdentifier !== TARGET.systemIdentifier ||
    identity.database !== TARGET.database ||
    identity.databaseOid !== TARGET.databaseOid ||
    identity.marker !== TARGET.disposableMarker ||
    identity.ledgerCount !== TARGET.ledgerCount ||
    identity.ledgerHead !== TARGET.ledgerHead ||
    identity.readerInstalled !== true
  )
    refuse('live PostgreSQL identity differs from the exact migrated disposable target');
  return identity;
}

function appendReceipt(record) {
  ensureEvidenceDirectory();
  if (existsSync(RECEIPTS)) {
    const stat = lstatSync(RECEIPTS);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
      refuse('receipt path must be an owner-only regular file');
  }
  appendFileSync(RECEIPTS, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'a' });
}

function existingReceipts() {
  if (!existsSync(RECEIPTS)) return [];
  return readFileSync(RECEIPTS, 'utf8')
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function phaseAlreadyCommitted(scenarioId, phase) {
  return existingReceipts().some(
    (receipt) =>
      receipt.kind === 'LOCAL_DISPOSABLE_TEST_PHASE' &&
      receipt.scenarioId === scenarioId &&
      receipt.phase === phase &&
      receipt.transactionStatus === 'COMMITTED',
  );
}

function phaseWasReconciled(scenarioId, phase, sqlSha256) {
  return existingReceipts().some(
    (receipt) =>
      receipt.kind === 'LOCAL_DISPOSABLE_TEST_RECONCILIATION' &&
      receipt.scenarioId === scenarioId &&
      receipt.phase === phase &&
      receipt.priorSqlSha256 === sqlSha256 &&
      receipt.outcome === 'NO_EFFECT_CONFIRMED',
  );
}

function facts(scenarioId) {
  return JSON.parse(psql(buildFixtureFactsSql(scenarioId)).trim());
}

function expectEffects(actual, expected, label) {
  for (const [key, count] of Object.entries(expected))
    if (Number(actual[key]) !== count)
      refuse(`${label} ${key} expected ${count}, observed ${actual[key]}`);
}

function makeIdentitySql(scenarioId, phase) {
  if (phase === 'authorizationIdentity') {
    const sql = renderAuthorizationIdentitySql({
      databaseIdentitySql: buildLocalDatabaseIdentitySql({ category: 'authorizationIdentity' }),
    });
    assertFixturePhaseSqlStructure(sql, 'identity', 'authorizationIdentity');
    return sql;
  }
  const sql = renderIdentityProvisionSql(scenarioId, {
    databaseIdentitySql: buildLocalDatabaseIdentitySql({ category: 'identity' }),
  });
  assertFixturePhaseSqlStructure(sql, 'identity', 'identity');
  return sql;
}

function makeEventSql(scenarioId) {
  const identitySql = buildLocalDatabaseIdentitySql({ category: 'events', executor: EXECUTOR });
  const sql = renderCanonicalEventsSql(scenarioId, { databaseIdentitySql: identitySql });
  assertFixturePhaseSqlStructure(sql, 'events', 'events');
  return sql;
}

function applyPhase(scenarioId, phase, sql, executor, password = null) {
  const priorAttempt = existingReceipts().findLast(
    (receipt) =>
      receipt.kind === 'LOCAL_DISPOSABLE_TEST_PHASE' &&
      receipt.scenarioId === scenarioId &&
      receipt.phase === phase,
  );
  if (priorAttempt && priorAttempt.transactionStatus !== 'COMMITTED') {
    if (!phaseWasReconciled(scenarioId, phase, priorAttempt.sqlSha256))
      refuse(`${scenarioId}/${phase} has an unresolved prior attempt; reconcile it before retry`);
  }
  observeIdentity();
  const beforeFacts = facts(scenarioId);
  validateFixtureBeforeFacts(beforeFacts, phase, scenarioId);
  const startedAt = new Date().toISOString();
  let stdout;
  try {
    stdout = psql(sql, { executor, password });
  } catch (error) {
    appendReceipt({
      kind: 'LOCAL_DISPOSABLE_TEST_PHASE',
      targetFingerprint: TARGET_FINGERPRINT,
      scenarioId,
      phase,
      executor,
      sqlSha256: hash(sql),
      startedAt,
      finishedAt: new Date().toISOString(),
      transactionStatus: 'COMMIT_OUTCOME_UNKNOWN',
      errorClass: error?.status === 0 ? 'POSTCHECK_FAILURE' : 'DATABASE_CLIENT_FAILURE',
      stdoutSha256: hash(String(error?.stdout ?? '')),
      stderrSha256: hash(String(error?.stderr ?? '')),
    });
    throw new Error(`${scenarioId}/${phase} stopped; reconcile operation IDs before any retry.`, {
      cause: error,
    });
  }
  let afterFacts;
  let expectedEffects;
  let rowEffects;
  try {
    afterFacts = facts(scenarioId);
    expectedEffects = expectedFixtureRowEffects(scenarioId, phase);
    rowEffects = Object.fromEntries(
      Object.keys(expectedEffects).map((key) => [
        key,
        Number(afterFacts[key]) - Number(beforeFacts[key]),
      ]),
    );
    expectEffects(rowEffects, expectedEffects, `${scenarioId}/${phase} row effect`);
  } catch (error) {
    appendReceipt({
      kind: 'LOCAL_DISPOSABLE_TEST_PHASE',
      targetFingerprint: TARGET_FINGERPRINT,
      scenarioId,
      phase,
      executor,
      sqlSha256: hash(sql),
      startedAt,
      finishedAt: new Date().toISOString(),
      transactionStatus: 'COMMITTED_POSTCHECK_FAILURE',
      beforeFacts,
      errorClass: 'POST_COMMIT_FACT_OBSERVATION_FAILURE',
      message: String(error?.message ?? error),
    });
    throw new Error(`${scenarioId}/${phase} committed but post-check failed; do not retry.`, {
      cause: error,
    });
  }
  appendReceipt({
    kind: 'LOCAL_DISPOSABLE_TEST_PHASE',
    targetFingerprint: TARGET_FINGERPRINT,
    scenarioId,
    phase,
    executor,
    sqlSha256: hash(sql),
    startedAt,
    finishedAt: new Date().toISOString(),
    transactionStatus: 'COMMITTED',
    beforeFacts,
    afterFacts,
    expectedRowEffects: expectedEffects,
    rowEffects,
    stdoutSha256: hash(stdout),
  });
}

function readSecret() {
  if (!existsSync(SECRET_FILE)) refuse('reader executor secret is missing; run --setup first');
  const secret = readFileSync(SECRET_FILE, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/u.test(secret)) refuse('reader executor secret file is malformed');
  return secret;
}

function setup() {
  inspectContainer();
  const pre = JSON.parse(
    psql(`SELECT jsonb_build_object(
    'systemIdentifier',(pg_catalog.pg_control_system()).system_identifier::text,
    'database',current_database(),
    'databaseOid',(SELECT oid::int FROM pg_catalog.pg_database WHERE datname=current_database()),
    'marker',pg_catalog.shobj_description((SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()),'pg_database'),
    'ledgerCount',(SELECT count(*)::int FROM supabase_migrations.schema_migrations),
    'ledgerHead',(SELECT max(version)::text FROM supabase_migrations.schema_migrations),
    'executorExists',EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=${quote(EXECUTOR)}),
    'schemaUsage',coalesce(has_schema_privilege(${quote(EXECUTOR)},'supabase_migrations','USAGE'),false),
    'ledgerSelect',coalesce(has_table_privilege(${quote(EXECUTOR)},'supabase_migrations.schema_migrations','SELECT'),false),
    'roleIsRestricted',EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname=${quote(EXECUTOR)} AND r.rolcanlogin AND NOT r.rolinherit AND NOT r.rolsuper AND NOT r.rolcreatedb AND NOT r.rolcreaterole AND NOT r.rolreplication AND NOT r.rolbypassrls),
    'membershipCount',(SELECT count(*) FROM pg_auth_members am JOIN pg_roles m ON m.oid=am.member WHERE m.rolname=${quote(EXECUTOR)})
  )::text;`).trim(),
  );
  if (
    pre.systemIdentifier !== TARGET.systemIdentifier ||
    pre.database !== TARGET.database ||
    pre.databaseOid !== TARGET.databaseOid ||
    pre.ledgerCount !== 186 ||
    pre.ledgerHead !== '20261107010000'
  )
    refuse('setup target/pre-migration state does not match the pinned local rehearsal');
  if (
    !['', 'default administrative connection database', TARGET.disposableMarker].includes(
      pre.marker,
    )
  )
    refuse('database already has an unexpected comment marker');
  if (
    pre.executorExists &&
    (!pre.roleIsRestricted || pre.membershipCount !== 1 || !existsSync(SECRET_FILE))
  )
    refuse('existing executor does not match the recoverable restricted role contract');
  if (!pre.executorExists && existsSync(SECRET_FILE))
    refuse('secret file exists without its database role; manual reconciliation is required');
  if (pre.schemaUsage !== pre.ledgerSelect)
    refuse('executor has a partial migration-ledger permission state');
  ensureEvidenceDirectory();
  const password = pre.executorExists ? readSecret() : randomBytes(32).toString('hex');
  const setupSql = `BEGIN;
DO $local_disposable_preflight$ BEGIN
  IF (pg_catalog.pg_control_system()).system_identifier::text IS DISTINCT FROM ${quote(TARGET.systemIdentifier)}
     OR current_database() IS DISTINCT FROM ${quote(TARGET.database)}
     OR (SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()) IS DISTINCT FROM ${TARGET.databaseOid}::oid
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations) <> 186
     OR (SELECT max(version)::text FROM supabase_migrations.schema_migrations) IS DISTINCT FROM '20261107010000'
     OR coalesce(pg_catalog.shobj_description((SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()),'pg_database'),'') NOT IN ('','default administrative connection database',${quote(TARGET.disposableMarker)})
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=${quote(EXECUTOR)}) <> ${pre.executorExists ? 'true' : 'false'} THEN
    RAISE EXCEPTION 'local_disposable_setup_precondition_failed';
  END IF;
END $local_disposable_preflight$;
${pre.marker === TARGET.disposableMarker ? '' : `COMMENT ON DATABASE postgres IS ${quote(TARGET.disposableMarker)};`}
${
  pre.executorExists
    ? ''
    : `CREATE ROLE ${EXECUTOR} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${quote(password)};
GRANT CONNECT ON DATABASE postgres TO ${EXECUTOR};
GRANT authenticated TO ${EXECUTOR} WITH INHERIT FALSE, SET TRUE;
ALTER ROLE ${EXECUTOR} SET statement_timeout='8s';`
}
GRANT USAGE ON SCHEMA supabase_migrations TO ${EXECUTOR};
GRANT SELECT ON TABLE supabase_migrations.schema_migrations TO ${EXECUTOR};
COMMIT;
`;
  psql(setupSql);
  if (!existsSync(SECRET_FILE)) {
    writeFileSync(SECRET_FILE, `${password}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(SECRET_FILE, 0o600);
  }
  const verify = psql(`SELECT jsonb_build_object(
    'marker',pg_catalog.shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database'),
    'role',r.rolname,'login',r.rolcanlogin,'inherit',r.rolinherit,'superuser',r.rolsuper,
    'createDb',r.rolcreatedb,'createRole',r.rolcreaterole,'replication',r.rolreplication,
    'bypassRls',r.rolbypassrls,'roleConfig',r.rolconfig,
    'schemaUsage',has_schema_privilege(r.rolname,'supabase_migrations','USAGE'),
    'ledgerSelect',has_table_privilege(r.rolname,'supabase_migrations.schema_migrations','SELECT'),
    'membership',(SELECT jsonb_agg(jsonb_build_object('member',m.rolname,'role',a.rolname,'admin',am.admin_option,'inherit',am.inherit_option,'set',am.set_option)) FROM pg_auth_members am JOIN pg_roles m ON m.oid=am.member JOIN pg_roles a ON a.oid=am.roleid WHERE m.rolname=${quote(EXECUTOR)})
  )::text FROM pg_roles r WHERE r.rolname=${quote(EXECUTOR)};`).trim();
  const role = JSON.parse(verify);
  if (
    role.marker !== TARGET.disposableMarker ||
    role.role !== EXECUTOR ||
    role.login !== true ||
    role.inherit !== false ||
    role.superuser !== false ||
    role.createDb !== false ||
    role.createRole !== false ||
    role.replication !== false ||
    role.bypassRls !== false ||
    role.schemaUsage !== true ||
    role.ledgerSelect !== true ||
    JSON.stringify(role.roleConfig) !== JSON.stringify(['statement_timeout=8s']) ||
    !Array.isArray(role.membership) ||
    role.membership.length !== 1 ||
    role.membership[0].member !== EXECUTOR ||
    role.membership[0].role !== 'authenticated' ||
    role.membership[0].admin !== false ||
    role.membership[0].inherit !== false ||
    role.membership[0].set !== true
  )
    refuse('created reader executor did not satisfy the fixed least-privilege contract');
  appendReceipt({
    kind: 'LOCAL_DISPOSABLE_TEST_SETUP',
    targetFingerprint: TARGET_FINGERPRINT,
    finishedAt: new Date().toISOString(),
    state: 'READY',
    identity: observeIdentity(),
    executor: EXECUTOR,
  });
  process.stdout.write(`LOCAL_DISPOSABLE_TEST ready; receipt: ${RECEIPTS}\n`);
}

function seed() {
  observeIdentity();
  const password = readSecret();
  const ids = [
    AUTHORIZATION_FIXTURE_SCENARIO_ID,
    ...ownerFinancialPerformanceGoldenScenarios
      .filter((x) => x.executionClass === 'CANONICAL_FIXTURE')
      .map((x) => x.id),
  ];
  for (const scenarioId of ids) {
    const phase =
      scenarioId === AUTHORIZATION_FIXTURE_SCENARIO_ID ? 'authorizationIdentity' : 'identity';
    const sql = makeIdentitySql(scenarioId, phase);
    if (!phaseAlreadyCommitted(scenarioId, 'identity'))
      applyPhase(scenarioId, 'identity', sql, 'postgres');
    if (scenarioId !== AUTHORIZATION_FIXTURE_SCENARIO_ID) {
      const eventSql = makeEventSql(scenarioId);
      if (!phaseAlreadyCommitted(scenarioId, 'events'))
        applyPhase(scenarioId, 'events', eventSql, EXECUTOR, password);
    }
  }
  appendReceipt({
    kind: 'LOCAL_DISPOSABLE_TEST_SEED_COMPLETE',
    targetFingerprint: TARGET_FINGERPRINT,
    finishedAt: new Date().toISOString(),
    authorizationFixture: AUTHORIZATION_FIXTURE_SCENARIO_ID,
    financialFixtures: ids.slice(1),
  });
  process.stdout.write(
    `Seeded ${ids.length - 1} canonical financial fixtures and authorization identities.\n`,
  );
}

function reconcile() {
  observeIdentity();
  const receipts = existingReceipts();
  const unknown = receipts.filter(
    (receipt) =>
      receipt.kind === 'LOCAL_DISPOSABLE_TEST_PHASE' &&
      receipt.transactionStatus === 'COMMIT_OUTCOME_UNKNOWN' &&
      ['events', 'identity'].includes(receipt.phase),
  );
  for (const prior of unknown) {
    if (phaseWasReconciled(prior.scenarioId, prior.phase, prior.sqlSha256)) continue;
    const sourceFacts = facts(prior.scenarioId);
    validateFixtureBeforeFacts(
      sourceFacts,
      prior.phase === 'identity' ? 'identity' : 'events',
      prior.scenarioId,
    );
    appendReceipt({
      kind: 'LOCAL_DISPOSABLE_TEST_RECONCILIATION',
      targetFingerprint: TARGET_FINGERPRINT,
      scenarioId: prior.scenarioId,
      phase: prior.phase,
      priorSqlSha256: prior.sqlSha256,
      finishedAt: new Date().toISOString(),
      currentSourceFacts: sourceFacts,
      outcome: 'NO_EFFECT_CONFIRMED',
    });
  }
  process.stdout.write(
    `Reconciled ${unknown.length} uncertain fixture phase(s); retry is limited to phases whose exact source facts show no effect.\n`,
  );
}

function localDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function nextDate(date) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

function reportFixture(scenarioId, password, identityAssertion) {
  const ids = financialFixtureIdentity(scenarioId);
  const period = { fromDate: localDate(), toDateExclusive: nextDate(localDate()) };
  const fixture = { ...ids, shopId: ids.shop, ownerUserId: ids.owner, ...period };
  const golden = ownerFinancialPerformanceGoldenScenarios.find((x) => x.id === scenarioId);
  const oracleOutput = psql(
    buildFinancialSourceOracleSql(fixture, buildLocalDisposableOracleIdentityAssertion(), {
      localDisposableAdminOracle: true,
    }),
  );
  const oracle = parseFinancialSourceOracle(oracleOutput);
  const readerOutput = psql(buildFinancialReaderSql(fixture, { identityAssertion }), {
    executor: EXECUTOR,
    password,
  });
  const reader = parseFinancialReaderResult(readerOutput, ids.shop, period);
  assertFinancialGoldenThreeWay(golden, reader, oracle);
  appendReceipt({
    kind: 'LOCAL_DISPOSABLE_TEST_FINANCIAL_RESULT',
    targetFingerprint: TARGET_FINGERPRINT,
    scenarioId,
    finishedAt: new Date().toISOString(),
    goldenHash: hash(JSON.stringify(golden)),
    oracleHash: hash(JSON.stringify(oracle)),
    readerHash: hash(JSON.stringify(reader)),
    comparison: 'PASS',
    amountCents: {
      physicalSales: reader.revenue.physicalNetRecognizedSalesCents,
      physicalCogs: reader.physicalCogs.amountCents,
      physicalGrossProfit: reader.physicalCogs.grossProfitCents,
      operatingExpenses: reader.operatingExpenses.totalCents,
      digitalTransactionValue: reader.revenue.digitalTransactionValueCents,
    },
  });
}

function verify() {
  observeIdentity();
  const password = readSecret();
  const identityAssertion = buildLocalDisposableSprint4IdentityAssertion();
  const acl = parseFinancialReaderAclProof(
    psql(buildFinancialReaderAclProofSql(identityAssertion), { executor: EXECUTOR, password }),
  );
  const oracleAclText = psql(buildFinancialOracleAclProofSql(identityAssertion), {
    executor: EXECUTOR,
    password,
  });
  const oracleAclRows = oracleAclText
    .split(/\r?\n/u)
    .filter((line) => line.startsWith('LUNA_S4_FINANCIAL_ORACLE_ACL:'));
  if (oracleAclRows.length !== 1) refuse('base oracle ACL proof returned an unexpected row count');
  const oracleAcl = JSON.parse(oracleAclRows[0].slice('LUNA_S4_FINANCIAL_ORACLE_ACL:'.length));
  const expectedOracleRelations = [
    'public.expense_categories',
    'public.expenses',
    'public.operations',
    'public.sale_amendment_lines',
    'public.sale_amendments',
    'public.sale_lines',
    'public.sale_payments',
    'public.sales',
    'public.shop_sessions',
  ].sort();
  if (
    oracleAcl.role !== 'authenticated' ||
    oracleAcl.refundOracleAllowed !== false ||
    JSON.stringify(Object.keys(oracleAcl.relations).sort()) !==
      JSON.stringify(expectedOracleRelations) ||
    Object.values(oracleAcl.relations).some((allowed) => typeof allowed !== 'boolean')
  )
    refuse('base oracle ACL catalog proof is malformed or references an unapproved relation');
  for (const scenario of ownerFinancialPerformanceGoldenScenarios.filter(
    (x) => x.executionClass === 'CANONICAL_FIXTURE',
  ))
    reportFixture(scenario.id, password, identityAssertion);
  const auth = FINANCIAL_AUTH_FIXTURE_IDENTITIES;
  const period = { fromDate: localDate(), toDateExclusive: nextDate(localDate()) };
  const authFixture = {
    shopId: auth.shopId,
    ownerUserId: auth.ownerUserId,
    otherShopId: auth.otherShopId,
    ...period,
  };
  const ownerOutput = psql(buildFinancialReaderSql(authFixture, { identityAssertion }), {
    executor: EXECUTOR,
    password,
  });
  parseFinancialReaderResult(ownerOutput, auth.shopId, period);
  for (const [actor, kind] of [
    [auth.workerUserId, 'WORKER'],
    [auth.revokedOwnerUserId, 'REVOKED_OWNER'],
    [auth.otherShopOwnerUserId, 'OTHER_SHOP_OWNER'],
  ]) {
    const denialSql = buildFinancialReaderDeniedSql(authFixture, actor, kind, identityAssertion);
    parseFinancialReaderDenialProof(
      psql(denialSql, { executor: EXECUTOR, password }),
      actor,
      auth.shopId,
      kind,
    );
  }
  appendReceipt({
    kind: 'LOCAL_DISPOSABLE_TEST_AUTHORIZATION_RESULT',
    targetFingerprint: TARGET_FINGERPRINT,
    finishedAt: new Date().toISOString(),
    ownerPositiveControl: 'PASS',
    workerDenied: 'PASS',
    revokedOwnerDenied: 'PASS',
    otherShopOwnerDenied: 'PASS',
    readerAcl: acl,
    sourceOracleAcl: oracleAcl,
  });
  appendReceipt({
    kind: 'LOCAL_DISPOSABLE_TEST_SUITE_COMPLETE',
    targetFingerprint: TARGET_FINGERPRINT,
    finishedAt: new Date().toISOString(),
    status: 'PASS',
    financialScenarioCount: 8,
    authorizationScenarioCount: 4,
  });
  process.stdout.write(
    `Verified 8 numeric financial scenarios, reader ACL, and 4 authorization controls. Evidence: ${RECEIPTS}\n`,
  );
}

function main(args) {
  const command = args[0];
  if (command === '--setup' && args.length === 1) return setup();
  if (command === '--seed' && args.length === 1) return seed();
  if (command === '--reconcile' && args.length === 1) return reconcile();
  if (command === '--verify' && args.length === 1) return verify();
  refuse(
    'use --setup, --seed, or --verify; no arbitrary SQL, target, or fixture arguments are accepted',
  );
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));
