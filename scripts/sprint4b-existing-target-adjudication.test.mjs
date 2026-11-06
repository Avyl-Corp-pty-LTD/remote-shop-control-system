import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSprint4BPreMigrationTargetObservationSql,
  parseSprint4BPreMigrationTargetObservation,
  SPRINT4B_PREMIGRATION_OBSERVATION_MARKER,
} from './sprint4-test-target-identity.mjs';
import { validateExistingTargetAdjudication } from './sprint4b-existing-target-adjudication.run.mjs';
import { validateClonePreflight, partialCreationState } from './sprint4b-rehearsal-create.run.mjs';
import {
  APPROVED_SPRINT4_TARGET,
  APPROVED_SPRINT4_CLUSTER,
} from './sprint4-test-target-identity.mjs';
import { SPRINT4B_MARKER, SPRINT4B_DATABASE } from './sprint4b-migration-rehearsal.run.mjs';

const observedTarget = () => ({
  systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
  database: SPRINT4B_DATABASE,
  databaseOid: 24123,
  disposableMarker: SPRINT4B_MARKER,
  ledgerCount: 185,
  ledgerHead: '20261106220000',
  serverReady: true,
  sessionUser: 'luna_s4_test_executor',
  currentUser: 'luna_s4_test_executor',
  databaseOwner: 'postgres',
  executorCanConnect: true,
  deniedRoleConnect: true,
  databaseAcl: [{ grantee: 'luna_s4_test_executor', privilege: 'CONNECT', grantable: false }],
  databaseSettings: [],
  extensions: ['plpgsql', 'pgcrypto'],
  sprint4bMigrationRows: 0,
  financialReaderInstalled: false,
});

const sourceBaseline = () => ({
  systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
  sourceDatabase: APPROVED_SPRINT4_TARGET.database,
  sourceOid: 16675,
  sourceComment: APPROVED_SPRINT4_TARGET.disposableMarker,
  rehearsalTargetExists: true,
  serverReady: true,
  ledgerCount: 185,
  ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
  databaseIsTemplate: false,
  databaseSizeBytes: 1000000000,
  activeConnections: 0,
  preparedTransactions: 0,
  financialCapabilityDigest: 'cac75e98ca517aee59f5526481737fde14b002ea04161fa7d3e7d138db6181b8',
  executorExists: true,
  executorCanConnect: true,
  extensions: ['plpgsql', 'pgcrypto'],
  databaseSettings: [],
});

const partialReceipt = () => ({
  status: 'REHEARSAL_DATABASE_PARTIALLY_CREATED',
  database: SPRINT4B_DATABASE,
  observedOid: 24123,
  marker: SPRINT4B_MARKER,
  completedSteps: ['create-database', 'verify-restricted-executor'],
  failedStep: 'reverify-protected-baseline',
  baselineAfter: { ...sourceBaseline(), sourceOid: '16675' },
});

test('pre-creation target absence and post-creation target presence are distinct lifecycle states', () => {
  assert.doesNotThrow(() =>
    validateClonePreflight({ ...sourceBaseline(), rehearsalTargetExists: false }),
  );
  assert.throws(() => validateClonePreflight(sourceBaseline()), /target-absence precondition/u);
  assert.doesNotThrow(() => validateClonePreflight(sourceBaseline(), { targetExists: true }));
  assert.throws(
    () =>
      validateClonePreflight(
        { ...sourceBaseline(), rehearsalTargetExists: false },
        { targetExists: true },
      ),
    /post-clone baseline observation/u,
  );
});

test('read-only target identity assertion pins OID, marker, ledger, and read-only transaction', () => {
  const sql = buildSprint4BPreMigrationTargetObservationSql();
  assert.match(sql, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(sql, /LOCK TABLE supabase_migrations\.schema_migrations IN ACCESS SHARE MODE/u);
  assert.match(sql, /luna_s4_independent_ledger185_4b_rehearsal1/u);
  assert.match(sql, /'24123'/u);
  assert.match(sql, /20261106220000/u);
  assert.match(sql, /'serverReady',NOT pg_is_in_recovery\(\)/u);
  assert.doesNotMatch(sql, /has_database_privilege\('supabase_admin'/u);
  assert.match(sql, /\)::text;\s*ROLLBACK;\s*$/u);
  assert.match(sql, /ROLLBACK;\s*$/u);
  assert.doesNotMatch(sql, /\b(insert|update|delete|create|alter|drop|grant|revoke|truncate)\b/iu);
  assert.doesNotMatch(sql, /pg_hba_file_rules|pg_ident_file_mappings/u);
});

test('target parser accepts only the exact observed rehearsal identity and pre-migration state', () => {
  const valid = observedTarget();
  const line = `${SPRINT4B_PREMIGRATION_OBSERVATION_MARKER}${JSON.stringify(valid)}`;
  assert.deepEqual(parseSprint4BPreMigrationTargetObservation(line), valid);
  const mutations = [
    (value) => (value.databaseOid = 16675),
    (value) => (value.disposableMarker = 'wrong'),
    (value) => (value.ledgerCount = 186),
    (value) => (value.ledgerHead = 'wrong'),
    (value) => (value.systemIdentifier = 'wrong'),
    (value) => (value.sessionUser = 'postgres'),
    (value) => (value.executorCanConnect = false),
    (value) => (value.deniedRoleConnect = false),
    (value) => (value.sprint4bMigrationRows = 1),
    (value) => (value.financialReaderInstalled = true),
    (value) => (value.databaseAcl = []),
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(valid);
    mutate(changed);
    assert.throws(() =>
      parseSprint4BPreMigrationTargetObservation(
        `${SPRINT4B_PREMIGRATION_OBSERVATION_MARKER}${JSON.stringify(changed)}`,
      ),
    );
  }
  assert.throws(() => parseSprint4BPreMigrationTargetObservation(''), /returned 0 result rows/u);
  assert.throws(
    () =>
      parseSprint4BPreMigrationTargetObservation(
        `${SPRINT4B_PREMIGRATION_OBSERVATION_MARKER}${JSON.stringify({ ...valid, deniedRoleConnect: false })}`,
      ),
    /database-acl/u,
  );
  assert.throws(
    () =>
      parseSprint4BPreMigrationTargetObservation(
        `${SPRINT4B_PREMIGRATION_OBSERVATION_MARKER}${JSON.stringify({ ...valid, financialReaderInstalled: true })}`,
      ),
    /pre-migration-state/u,
  );
  assert.throws(
    () =>
      parseSprint4BPreMigrationTargetObservation(
        `${SPRINT4B_PREMIGRATION_OBSERVATION_MARKER}${JSON.stringify({ ...valid, serverReady: false })}`,
      ),
    /pre-migration-state/u,
  );
  assert.throws(
    () =>
      parseSprint4BPreMigrationTargetObservation(`${SPRINT4B_PREMIGRATION_OBSERVATION_MARKER}{`),
    /invalid JSON/u,
  );
});

test('adjudication requires current baseline and target/template consistency', () => {
  const valid = {
    partial: partialReceipt(),
    target: observedTarget(),
    baseline: sourceBaseline(),
    capability: {
      fingerprint: 'cac75e98ca517aee59f5526481737fde14b002ea04161fa7d3e7d138db6181b8',
      target: { database: APPROVED_SPRINT4_TARGET.database, databaseOid: 16675 },
    },
  };
  assert.equal(validateExistingTargetAdjudication(valid).baselineInvariant, 'MATCH');
  assert.throws(
    () =>
      validateExistingTargetAdjudication({
        ...valid,
        target: { ...valid.target, databaseOid: 24124 },
      }),
    /historical partial receipt/u,
  );
  assert.throws(
    () =>
      validateExistingTargetAdjudication({
        ...valid,
        baseline: { ...valid.baseline, sourceOid: 16676 },
      }),
    /protected source baseline differs/u,
  );
  assert.throws(
    () =>
      validateExistingTargetAdjudication({
        ...valid,
        capability: { ...valid.capability, fingerprint: 'f'.repeat(64) },
      }),
    /capability observation/u,
  );
  assert.throws(
    () =>
      validateExistingTargetAdjudication({
        ...valid,
        target: { ...valid.target, extensions: ['other'] },
      }),
    /extensions or settings/u,
  );
  assert.throws(
    () =>
      validateExistingTargetAdjudication({
        ...valid,
        target: { ...valid.target, databaseSettings: [{ name: 'search_path' }] },
      }),
    /extensions or settings/u,
  );
  assert.throws(
    () =>
      validateExistingTargetAdjudication({
        ...valid,
        target: {
          ...valid.target,
          databaseAcl: [{ grantee: 'luna_s4_test_executor', privilege: 'ALL', grantable: true }],
        },
      }),
    /ACL/u,
  );
});

test('partial creation remains a stop state and cannot be reinterpreted as successful creation', () => {
  const partial = partialCreationState({
    database: SPRINT4B_DATABASE,
    oid: 24123,
    marker: SPRINT4B_MARKER,
    completedSteps: ['create-database'],
    failedStep: 'reverify-protected-baseline',
  });
  assert.equal(partial.status, 'REHEARSAL_DATABASE_PARTIALLY_CREATED');
  assert.match(partial.recoveryRecommendation, /Do not retry CREATE DATABASE or drop/u);
});
