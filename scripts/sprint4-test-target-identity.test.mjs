import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  APPROVED_SPRINT4_CLUSTER,
  APPROVED_FINANCIAL_READER_CATEGORY,
  APPROVED_SPRINT4_TARGET,
  APPROVED_TEST_CATEGORY,
  PROHIBITED_TEST_CATEGORIES,
  assertSprint4SqlSafety,
  buildOffSessionConcurrencyBatch,
  buildSprint4IdentityAssertion,
  renderSprint4IdentityAssertion,
  guardSprint4Sql,
  observeSprint4CapabilityDigest,
  observeSprint4BSourceState,
  buildSprint4BSourceStateObservationSql,
  parseSprint4BSourceStateObservation,
  SPRINT4B_SOURCE_OBSERVATION_MARKER,
  observeSprint4TargetInContainer,
  parseDatabaseObservation,
  roleValidationQuery,
  SPRINT4_OPERATION_RESULT_MARKER,
  verifySprint4TargetIdentity,
} from './sprint4-test-target-identity.mjs';
import { executePsqlBatch, OUTCOME_MARKER } from './off-session-expense-concurrency.test.mjs';

const root = resolve(import.meta.dirname, '..');
const T = APPROVED_SPRINT4_TARGET;
const manifest = {
  schemaVersion: 3,
  approval: 'approved',
  profile: T.profile,
  containerId: T.containerId,
  imageId: T.imageId,
  imageDigest: T.imageDigest,
  postgresVersion: '17.11',
  systemIdentifier: T.systemIdentifier,
  database: T.database,
  databaseOid: T.databaseOid,
  ledgerCount: 185,
  ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
  disposableMarker: T.disposableMarker,
  executorRole: T.executorRole,
  networkName: T.networkName,
  networkId: T.networkId,
  networkSubnet: T.networkSubnet,
  volumeName: T.volumeName,
  hbaFile: T.hbaFile,
  identFile: T.identFile,
  peerMap: T.peerMap,
  hbaSha256: T.hbaSha256,
  identSha256: T.identSha256,
  allowedTestCategories: [APPROVED_TEST_CATEGORY],
  prohibitedTestCategories: [...PROHIBITED_TEST_CATEGORIES],
};
const observation = {
  postgresVersion: '17.11',
  systemIdentifier: T.systemIdentifier,
  database: T.database,
  databaseOid: T.databaseOid,
  ledgerCount: 185,
  ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
  disposableMarker: T.disposableMarker,
  sessionUser: T.executorRole,
  currentUser: T.executorRole,
  restrictedRole: T.executorRole,
  reachableRoles: `authenticated,${T.executorRole}`,
  canSetAuthenticated: true,
  authenticatedRoleSafe: true,
  roleGraphSafe: true,
  classification: 'disposable',
};
const envelope = {
  envelopeVersion: 1,
  operationId: '10000000-0000-4000-8000-000000000001',
  operationType: 'owner.expense.record_off_session',
  payloadVersion: 1,
  shopId: '10000000-0000-4000-8000-000000000002',
  actorId: '10000000-0000-4000-8000-000000000003',
  actorMembershipId: '10000000-0000-4000-8000-000000000004',
  deviceId: '10000000-0000-4000-8000-000000000005',
  localSequence: 1,
  shopSessionId: null,
  clientCreatedAt: '2026-11-04T06:00:00.000Z',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    expenseId: '10000000-0000-4000-8000-000000000006',
    categoryCode: 'utilities',
    description: 'Concurrent duplicate fixture',
    amountCents: '76543',
    paymentSource: 'non_till',
  },
};
const trustedBatch = () => buildOffSessionConcurrencyBatch(envelope);

test('accepts only the independent PG17.11 target with its exact ledger count and head', () => {
  assert.equal(
    verifySprint4TargetIdentity(manifest, observation, APPROVED_TEST_CATEGORY),
    observation,
  );
});

test('financial-reader identity is a separate post-migration rehearsal target, never the baseline', () => {
  const readerManifest = {
    ...manifest,
    database: 'luna_s4_independent_ledger185_4b_rehearsal1',
    databaseOid: 17701,
    ledgerCount: 186,
    ledgerHead: '20261107010000',
    disposableMarker:
      'RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:luna_s4_independent_ledger185_4b_rehearsal1',
    allowedTestCategories: [APPROVED_FINANCIAL_READER_CATEGORY],
  };
  const readerObservation = {
    ...observation,
    database: readerManifest.database,
    databaseOid: readerManifest.databaseOid,
    ledgerCount: readerManifest.ledgerCount,
    ledgerHead: readerManifest.ledgerHead,
    disposableMarker: readerManifest.disposableMarker,
  };
  assert.equal(
    verifySprint4TargetIdentity(
      readerManifest,
      readerObservation,
      APPROVED_FINANCIAL_READER_CATEGORY,
    ),
    readerObservation,
  );
  const assertion = buildSprint4IdentityAssertion(readerManifest);
  const assertionSql = renderSprint4IdentityAssertion(assertion);
  assert.match(assertionSql, /luna_s4_independent_ledger185_4b_rehearsal1/u);
  assert.match(assertionSql, /'17701'/u);
  assert.throws(() => renderSprint4IdentityAssertion({ sql: 'select 1' }), /trusted module/u);
  assert.throws(
    () => verifySprint4TargetIdentity(manifest, observation, APPROVED_FINANCIAL_READER_CATEGORY),
    /not approved/u,
  );
  assert.throws(
    () =>
      verifySprint4TargetIdentity(
        { ...readerManifest, database: 'luna_s4_independent_ledger185_4b_rehearsal2' },
        { ...readerObservation, database: 'luna_s4_independent_ledger185_4b_rehearsal2' },
        APPROVED_FINANCIAL_READER_CATEGORY,
      ),
    /exact approved Sprint 4B rehearsal target/u,
  );
  assert.throws(
    () =>
      verifySprint4TargetIdentity(
        { ...readerManifest, database: manifest.database },
        observation,
        APPROVED_FINANCIAL_READER_CATEGORY,
      ),
    /exact approved Sprint 4B rehearsal target/u,
  );
});

test('live identity observation matches the independently reviewed 14-field golden result', () => {
  const golden =
    '17.11|7704190557767204898|luna_s4_independent_ledger185_20261104|16675|185|20261106220000|' +
    `${T.disposableMarker}|${T.executorRole}|${T.executorRole}|${T.executorRole}|authenticated,${T.executorRole}|t|t|t`;
  const query = roleValidationQuery();
  assert.equal(golden.split('|').length, 14);
  assert.doesNotMatch(query, new RegExp(`,\\s*'${T.executorRole}'\\s*;\\s*$`, 'u'));
  assert.deepEqual(parseDatabaseObservation(golden), {
    postgresVersion: '17.11',
    systemIdentifier: T.systemIdentifier,
    database: T.database,
    databaseOid: T.databaseOid,
    ledgerCount: 185,
    ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
    disposableMarker: T.disposableMarker,
    sessionUser: T.executorRole,
    currentUser: T.executorRole,
    restrictedRole: T.executorRole,
    reachableRoles: `authenticated,${T.executorRole}`,
    canSetAuthenticated: true,
    authenticatedRoleSafe: true,
    roleGraphSafe: true,
  });
});

test('trusted authentication observation proves the exact pre-migration rehearsal name applies', () => {
  const calls = [];
  const docker = fakeDocker();
  const result = observeSprint4TargetInContainer('manifest', {
    readFile: () => JSON.stringify(manifest),
    execFile: (file, args, options) => {
      calls.push({ args, options });
      return docker(file, args, options);
    },
    category: APPROVED_TEST_CATEGORY,
    additionalDatabaseNames: ['luna_s4_independent_ledger185_4b_rehearsal1'],
  });
  assert.deepEqual(result.observed.authentication.localPeerDatabaseApplicability, [
    T.database,
    'luna_s4_independent_ledger185_4b_rehearsal1',
  ]);
  assert.equal(result.observed.authentication.peerMappingVerified, true);
  assert.equal(result.observed.authentication.networkConnectionsRejected, true);
  assert.ok(calls.some(({ args }) => args.includes('sha256sum')));
  assert.ok(
    calls.some(
      ({ args, options }) =>
        args.includes('supabase_admin') && options.input.includes('pg_hba_file_rules'),
    ),
  );
  assert.throws(
    () =>
      observeSprint4TargetInContainer('manifest', {
        readFile: () => JSON.stringify(manifest),
        execFile: fakeDocker(),
        category: APPROVED_TEST_CATEGORY,
        additionalDatabaseNames: ['luna_s4_independent_ledger185_4b_rehearsal2'],
      }),
    /restricted to the one pre-migration rehearsal name/u,
  );
  assert.throws(
    () =>
      observeSprint4TargetInContainer('manifest', {
        readFile: () => JSON.stringify(manifest),
        execFile: fakeDocker(),
        category: APPROVED_FINANCIAL_READER_CATEGORY,
        additionalDatabaseNames: ['luna_s4_independent_ledger185_4b_rehearsal1'],
      }),
    /restricted to the one pre-migration rehearsal name/u,
  );
  for (const overrides of [
    { hashOutput: `${T.hbaSha256}  ${T.hbaFile}\n${'0'.repeat(64)}  ${T.identFile}\n` },
    {
      authentication: authObservation({
        identMappings: [
          { map: T.peerMap, systemUser: 'postgres', databaseUser: 'supabase_admin', error: null },
          {
            map: T.peerMap,
            systemUser: T.executorRole,
            databaseUser: 'wrong_executor',
            error: null,
          },
        ],
      }),
    },
    {
      authentication: authObservation({
        hbaRules: [
          {
            type: 'local',
            database: [T.database],
            user: ['all'],
            auth: 'peer',
            options: [`map=${T.peerMap}`],
            error: null,
          },
          {
            type: 'host',
            database: ['all'],
            user: ['all'],
            auth: 'reject',
            address: '0.0.0.0',
            options: null,
            error: null,
          },
        ],
      }),
    },
  ])
    assert.throws(() =>
      observeSprint4TargetInContainer('manifest', {
        readFile: () => JSON.stringify(manifest),
        execFile: fakeDocker(overrides),
        category: APPROVED_TEST_CATEGORY,
        additionalDatabaseNames: ['luna_s4_independent_ledger185_4b_rehearsal1'],
      }),
    );
});

test('live identity parser rejects missing, extra, malformed, absent and multiple observation rows', () => {
  const valid = dbRow();
  for (const invalid of [
    valid.split('|').slice(0, -1).join('|'),
    `${valid}|unexpected`,
    '',
    'malformed',
  ])
    assert.throws(() => parseDatabaseObservation(invalid));
  for (const output of ['', `${valid}\n${valid}`])
    assert.throws(() =>
      observeSprint4TargetInContainer('manifest', {
        readFile: () => JSON.stringify(manifest),
        execFile: fakeDocker({ databaseOutput: output }),
      }),
    );
});

test('live identity observation rejects wrong executor, membership and database identity', () => {
  for (const changed of [
    { sessionUser: 'postgres', currentUser: 'postgres', restrictedRole: 'postgres' },
    { reachableRoles: `${T.executorRole},authenticated,service_role` },
    { database: 'wrong_database' },
  ])
    assert.throws(() =>
      verifySprint4TargetIdentity(manifest, { ...observation, ...changed }, APPROVED_TEST_CATEGORY),
    );
  assert.equal(OUTCOME_MARKER, SPRINT4_OPERATION_RESULT_MARKER);
});

test('rejects protected source, old shared-cluster clone, wrong container/image/system/database/OID/ledger/marker', () => {
  const cases = [
    [{ database: APPROVED_SPRINT4_CLUSTER.sourceDatabase }, observation],
    [{ database: APPROVED_SPRINT4_CLUSTER.sharedClusterClone }, observation],
    [{}, { ...observation, systemIdentifier: APPROVED_SPRINT4_CLUSTER.protectedSystemIdentifier }],
    [{}, { ...observation, systemIdentifier: 'unknown' }],
    [{}, { ...observation, database: 'wrong_database' }],
    [{}, { ...observation, databaseOid: 25270 }],
    [{ ledgerCount: 184 }, observation],
    [{}, { ...observation, ledgerCount: 184 }],
    [{}, { ...observation, ledgerHead: '20261106210000' }],
    [{}, { ...observation, disposableMarker: '' }],
    [{ disposableMarker: '' }, observation],
    [{ containerId: 'c'.repeat(64) }, observation],
    [{ imageId: `sha256:${'c'.repeat(64)}` }, observation],
    [{ databaseOid: 41316 }, observation],
    [{ database: 'luna_s4_independent_ledger185_recreated' }, observation],
  ];
  for (const [manifestChanges, observed] of cases)
    assert.throws(() =>
      verifySprint4TargetIdentity(
        { ...manifest, ...manifestChanges },
        observed,
        APPROVED_TEST_CATEGORY,
      ),
    );
});

test('rejects missing or incomplete manifest, disallowed category and shared-cluster profile', () => {
  for (const candidate of [
    null,
    {},
    { ...manifest, schemaVersion: 2 },
    { ...manifest, approval: 'pending' },
    { ...manifest, profile: 'shared-postgresql-cluster' },
    { ...manifest, ledgerCount: undefined },
    { ...manifest, executorRole: 'postgres' },
    { ...manifest, prohibitedTestCategories: [] },
  ])
    assert.throws(() =>
      verifySprint4TargetIdentity(candidate, observation, APPROVED_TEST_CATEGORY),
    );
  for (const category of [
    'suite-490',
    'cluster-wide-role-changes',
    'alter-system',
    'independent-cluster-suites',
  ])
    assert.throws(() => verifySprint4TargetIdentity(manifest, observation, category));
});

test('rejects wrong or privileged executor and dangerous reachable role membership', () => {
  for (const changed of [
    { sessionUser: 'postgres' },
    { currentUser: 'supabase_admin' },
    { restrictedRole: 'postgres' },
    { canSetAuthenticated: false },
    { authenticatedRoleSafe: false },
    { roleGraphSafe: false },
    { reachableRoles: `${T.executorRole},authenticated,service_role` },
  ])
    assert.throws(() =>
      verifySprint4TargetIdentity(manifest, { ...observation, ...changed }, APPROVED_TEST_CATEGORY),
    );
});

test('builds a constrained operation template and same-session ACCESS SHARE identity transaction', () => {
  const batch = trustedBatch();
  const guarded = guardSprint4Sql({ ...observation, manifest }, batch);
  assert.match(guarded, /BEGIN ISOLATION LEVEL READ COMMITTED;/u);
  assert.match(
    guarded,
    /SET LOCAL lock_timeout = '10s';[\s\S]*?SET LOCAL statement_timeout = '60s';/u,
  );
  assert.match(guarded, /LOCK TABLE supabase_migrations\.schema_migrations IN ACCESS SHARE MODE;/u);
  assert.equal((guarded.match(/Sprint 4 target identity assertion failed/gu) ?? []).length, 2);
  assert.ok(
    guarded.indexOf('Sprint 4 target identity assertion failed') <
      guarded.indexOf('owner_record_off_session_expense_v1'),
  );
  assert.ok(
    guarded.lastIndexOf('Sprint 4 target identity assertion failed') <
      guarded.lastIndexOf('COMMIT;'),
  );
  assert.ok(batch.sql.includes(SPRINT4_OPERATION_RESULT_MARKER));
  assert.match(batch.sql, /'replayed',\(r->>'replayed'\)::boolean/u);
  assert.match(guardSprint4Sql({ ...observation, manifest }, batch, 'rollback'), /ROLLBACK;\s*$/u);
  assert.throws(() =>
    guardSprint4Sql({ ...observation, manifest }, { kind: batch.kind, sql: batch.sql }),
  );
  assert.throws(() => buildOffSessionConcurrencyBatch({ ...envelope, unexpected: true }));
  assert.throws(() =>
    buildOffSessionConcurrencyBatch({
      ...envelope,
      payload: { ...envelope.payload, amountCents: '1' },
    }),
  );
  assert.throws(() =>
    buildOffSessionConcurrencyBatch({
      ...envelope,
      payload: { ...envelope.payload, description: "x'; DROP ROLE postgres; --" },
    }),
  );
});

test('defense-in-depth rejects cluster/global, psql, dynamic, destructive and external SQL forms', () => {
  const bad = [
    '\\connect protected',
    '-- comment\n\\connect protected\nselect 1',
    "SELECT 'CREATE ROLE attacker'",
    'SELECT 1;\nDROP DATABASE luna_s4_independent_ledger185_20261104;',
    'DO $$ BEGIN PERFORM 1; END $$;',
    'CREATE ROLE x',
    'ALTER ROLE x LOGIN',
    'DROP ROLE x',
    'GRANT role_a TO role_b',
    'REVOKE role_a FROM role_b',
    'ALTER SYSTEM SET work_mem=1',
    'CREATE DATABASE x',
    'DROP DATABASE x',
    'SELECT pg_reload_conf()',
    "COPY t TO PROGRAM 'id'",
    'SET SESSION AUTHORIZATION postgres',
    'SET ROLE service_role',
    "SELECT set_config('role','service_role',true)",
    'DELETE FROM public.expenses',
    'INSERT INTO public.expenses VALUES (1)',
    "SELECT net.http_post('https://x')",
    'SELECT execute format($$DROP ROLE x$$)',
    "SELECT dblink_exec('host=other','select 1')",
    'SELECT pg_terminate_backend(123)',
    'DROP DATABASE luna_s4_independent_ledger185_20261104',
    'SELECT public.unreviewed_privileged_function()',
  ];
  for (const sql of bad) assert.throws(() => assertSprint4SqlSafety(sql), undefined, sql);
});

function containerJson(overrides = {}) {
  return [
    {
      Id: T.containerId,
      Image: T.imageId,
      State: { Running: true },
      Config: { Labels: { 'avyl.disposable': 'true', 'avyl.profile': T.profile } },
      HostConfig: { PortBindings: {}, Privileged: false, Binds: [] },
      Mounts: [{ Type: 'volume', Name: T.volumeName, Destination: '/var/lib/postgresql/data' }],
      NetworkSettings: { Networks: { [T.networkName]: { NetworkID: T.networkId } } },
      ...overrides,
    },
  ];
}
function fakeDocker(overrides = {}) {
  return (file, args) => {
    assert.equal(file, 'docker');
    if (args[0] === 'inspect') return JSON.stringify(overrides.container ?? containerJson());
    if (args[0] === 'network')
      return JSON.stringify(
        overrides.network ?? [
          {
            Id: T.networkId,
            Internal: true,
            IPAM: { Config: [{ Subnet: T.networkSubnet }] },
            Containers: { [T.containerId]: { Name: 'test' } },
          },
        ],
      );
    if (args[0] === 'image')
      return JSON.stringify(overrides.image ?? [{ Id: T.imageId, RepoDigests: [T.imageDigest] }]);
    if (args[0] === 'exec' && args.includes('sha256sum'))
      return (
        overrides.hashOutput ?? `${T.hbaSha256}  ${T.hbaFile}\n${T.identSha256}  ${T.identFile}\n`
      );
    if (args[0] === 'exec' && args.includes('supabase_admin'))
      return JSON.stringify(overrides.authentication ?? authObservation());
    if (args[0] === 'exec') return (overrides.databaseOutput ?? dbRow()).trim();
    throw new Error(`Unexpected docker command ${args[0]}`);
  };
}
function authObservation(changes = {}) {
  return {
    hbaFile: T.hbaFile,
    identFile: T.identFile,
    hbaRules: [
      {
        type: 'local',
        database: ['all'],
        user: ['supabase_admin'],
        auth: 'peer',
        options: [`map=${T.peerMap}`],
        error: null,
      },
      {
        type: 'local',
        database: ['all'],
        user: ['all'],
        auth: 'peer',
        options: [`map=${T.peerMap}`],
        error: null,
      },
      {
        type: 'host',
        database: ['all'],
        user: [T.executorRole],
        auth: 'reject',
        address: '0.0.0.0',
        options: null,
        error: null,
      },
      {
        type: 'host',
        database: ['all'],
        user: ['all'],
        auth: 'reject',
        address: '0.0.0.0',
        options: null,
        error: null,
      },
    ],
    identMappings: [
      { map: T.peerMap, systemUser: 'postgres', databaseUser: 'supabase_admin', error: null },
      { map: T.peerMap, systemUser: T.executorRole, databaseUser: T.executorRole, error: null },
    ],
    ...changes,
  };
}
function dbRow(changes = {}) {
  const values = { ...observation, ...changes };
  return [
    values.postgresVersion,
    values.systemIdentifier,
    values.database,
    values.databaseOid,
    values.ledgerCount,
    values.ledgerHead,
    values.disposableMarker,
    values.sessionUser,
    values.currentUser,
    values.restrictedRole,
    values.reachableRoles,
    values.canSetAuthenticated ? 't' : 'f',
    values.authenticatedRoleSafe ? 't' : 'f',
    values.roleGraphSafe ? 't' : 'f',
  ].join('|');
}

test('container and DB observation are injectable and pin container, image, network and executor', () => {
  const calls = [];
  const result = observeSprint4TargetInContainer('/restricted/manifest.json', {
    readFile: () => JSON.stringify(manifest),
    execFile: (...args) => {
      calls.push(args[1]);
      return fakeDocker()(...args);
    },
  });
  assert.equal(result.observed.databaseOid, T.databaseOid);
  assert.equal(result.observed.containerId, T.containerId);
  assert.equal(result.observed.sessionUser, T.executorRole);
  assert.deepEqual(
    calls.map((args) => args[0]),
    ['inspect', 'network', 'exec', 'exec', 'image', 'exec'],
  );
  assert.ok(calls[3].includes('--user') && calls[3].includes('postgres'));
  assert.ok(calls[5].includes('--user') && calls[5].includes(T.executorRole));
});

test('capability digest probe uses the pinned read-only identity transaction and the accepted digest convention', () => {
  const marker = 'RCSS_S4_CAPABILITY_DIGEST:';
  const definition =
    'CREATE OR REPLACE FUNCTION private.assert_sprint13_2a_capabilities() RETURNS void';
  const digest = createHash('sha256').update(definition, 'utf8').digest('hex');
  let query = '';
  const result = observeSprint4CapabilityDigest('/restricted/manifest.json', {
    readFile: () => JSON.stringify(manifest),
    execFile: (file, args, options = {}) => {
      const output = fakeDocker({
        databaseOutput: `${marker}${JSON.stringify({
          signature: 'private.assert_sprint13_2a_capabilities()',
          definition,
        })}`,
      })(file, args);
      if (args[0] === 'exec' && args.includes(T.executorRole)) query = options.input;
      return output;
    },
  });
  assert.equal(result.fingerprint, digest);
  assert.match(query, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(query, /pg_catalog\.pg_get_functiondef\(p\.oid\)/u);
  assert.match(query, /n\.nspname='private'[\s\S]*?p\.proname='assert_sprint13_2a_capabilities'/u);
  assert.match(query, /pg_catalog\.pg_get_functiondef\(p\.oid\)/u);
  assert.doesNotMatch(query, /extensions\.digest/u);
  assert.equal((query.match(/Sprint 4 target identity assertion failed/gu) ?? []).length, 2);
  assert.match(query, /ACCESS SHARE MODE/u);
  assert.doesNotMatch(query, /\b(insert|update|delete|create|alter|drop)\b/iu);
  assert.match(query, /ROLLBACK;\s*$/u);
});

test('supplemental source state uses the trusted executor in a fixed read-only transaction', () => {
  const definition =
    'CREATE OR REPLACE FUNCTION private.assert_sprint13_2a_capabilities() RETURNS void';
  const state = {
    systemIdentifier: T.systemIdentifier,
    sourceDatabase: T.database,
    sourceOid: String(T.databaseOid),
    sourceComment: T.disposableMarker,
    rehearsalTargetExists: true,
    serverReady: true,
    ledgerCount: 185,
    ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
    databaseIsTemplate: false,
    databaseSizeBytes: 26_580_659,
    executorExists: true,
    executorCanConnect: true,
    financialCapabilityDefinition: definition,
    databaseSettings: [],
    extensions: ['pgcrypto', 'plpgsql'],
  };
  const line = `${SPRINT4B_SOURCE_OBSERVATION_MARKER}${JSON.stringify(state)}`;
  assert.equal(
    parseSprint4BSourceStateObservation(line, manifest).financialCapabilityDigest,
    createHash('sha256').update(definition).digest('hex'),
  );
  const sql = buildSprint4BSourceStateObservationSql(manifest);
  assert.match(sql, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(sql, /Sprint 4 target identity assertion failed/u);
  assert.match(sql, /pg_database_size\(current_database\(\)\)/u);
  assert.match(sql, /pg_catalog\.pg_get_functiondef\(p\.oid\)/u);
  assert.match(sql, /n\.nspname='private'[\s\S]*?p\.proname='assert_sprint13_2a_capabilities'/u);
  assert.doesNotMatch(sql, /'private\.assert_sprint13_2a_capabilities\(\)'::regprocedure/u);
  assert.match(sql, /\)::text;\s*[\s\S]*?Sprint 4 target identity assertion failed/u);
  assert.match(sql, /ROLLBACK;\s*$/u);
  assert.doesNotMatch(sql, /\b(insert|update|delete|create|alter|drop|grant|revoke|truncate)\b/iu);
  let sourceCommand;
  let sourceSql;
  const result = observeSprint4BSourceState('/restricted/manifest.json', {
    readFile: () => JSON.stringify(manifest),
    execFile: (file, args, options = {}) => {
      if (options.input?.includes(SPRINT4B_SOURCE_OBSERVATION_MARKER)) {
        sourceCommand = args;
        sourceSql = options.input;
        return line;
      }
      return fakeDocker()(file, args);
    },
  });
  assert.equal(result.observed.sourceDatabase, T.database);
  assert.ok(sourceCommand.includes(T.executorRole));
  assert.ok(!sourceCommand.includes('postgres'));
  assert.match(sourceSql, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.throws(
    () =>
      parseSprint4BSourceStateObservation(
        `${SPRINT4B_SOURCE_OBSERVATION_MARKER}${JSON.stringify({ ...state, ledgerCount: 186 })}`,
        manifest,
      ),
    /ledger-185 baseline/u,
  );
});

test('rejects missing/unreadable manifests and all injected container, image, network, DB and role mismatches', () => {
  for (const readFile of [
    () => {
      throw new Error('EACCES');
    },
    () => '{',
  ])
    assert.throws(() =>
      observeSprint4TargetInContainer('manifest', { readFile, execFile: fakeDocker() }),
    );
  const cases = [
    { container: containerJson({ Id: 'c'.repeat(64) }) },
    { container: containerJson({ Image: `sha256:${'c'.repeat(64)}` }) },
    { container: containerJson({ Mounts: [] }) },
    { container: containerJson({ NetworkSettings: { Networks: { default: {} } } }) },
    {
      network: [
        {
          Id: T.networkId,
          Internal: false,
          IPAM: { Config: [{ Subnet: T.networkSubnet }] },
          Containers: { [T.containerId]: {} },
        },
      ],
    },
    {
      network: [
        {
          Id: T.networkId,
          Internal: true,
          IPAM: { Config: [{ Subnet: T.networkSubnet }] },
          Containers: { [T.containerId]: {}, other: {} },
        },
      ],
    },
    {
      network: [
        {
          Id: 'different',
          Internal: true,
          IPAM: { Config: [{ Subnet: T.networkSubnet }] },
          Containers: { [T.containerId]: {} },
        },
      ],
    },
    {
      network: [
        {
          Id: T.networkId,
          Internal: true,
          IPAM: { Config: [{ Subnet: '10.0.0.0/24' }] },
          Containers: { [T.containerId]: {} },
        },
      ],
    },
    { image: [{ Id: T.imageId, RepoDigests: [] }] },
    { hashOutput: `${'0'.repeat(64)}  ${T.hbaFile}\n${T.identSha256}  ${T.identFile}\n` },
    {
      authentication: authObservation({
        hbaRules: [
          {
            type: 'local',
            database: ['all'],
            user: ['all'],
            auth: 'trust',
            options: null,
            error: null,
          },
        ],
      }),
    },
    {
      authentication: authObservation({
        hbaRules: [
          {
            type: 'host',
            database: ['all'],
            user: ['all'],
            auth: 'scram-sha-256',
            options: null,
            error: null,
          },
        ],
      }),
    },
    { authentication: authObservation({ identMappings: [] }) },
    ...[
      { systemIdentifier: 'wrong' },
      { database: 'wrong' },
      { databaseOid: 25270 },
      { ledgerCount: 184 },
      { ledgerHead: 'wrong' },
      { disposableMarker: '' },
      { sessionUser: 'postgres' },
      { currentUser: 'supabase_admin' },
      { restrictedRole: 'postgres' },
      { canSetAuthenticated: false },
      { authenticatedRoleSafe: false },
      { roleGraphSafe: false },
      { reachableRoles: `${T.executorRole},authenticated,service_role` },
    ].map((changes) => ({ databaseOutput: dbRow(changes) })),
    { databaseOutput: dbRow().split('|').slice(0, -1).join('|') },
    { databaseOutput: `${dbRow()}|unexpected` },
    { databaseOutput: 'malformed' },
    { databaseOutput: '' },
    { databaseOutput: `${dbRow()}\n${dbRow()}` },
  ];
  for (const overrides of cases)
    assert.throws(() =>
      observeSprint4TargetInContainer('manifest', {
        readFile: () => JSON.stringify(manifest),
        execFile: fakeDocker(overrides),
      }),
    );
});

test('actual runner entry fails closed on URL mode, missing manifest, changed container, and Docker failure', () => {
  const temp = mkdtempSync(join(tmpdir(), 'sprint4-entry-'));
  try {
    const manifestPath = join(temp, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const bin = join(temp, 'bin');
    mkdirSync(bin);
    const log = join(temp, 'docker.log');
    const docker = join(bin, 'docker');
    writeFileSync(docker, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexit 73\n`);
    chmodSync(docker, 0o755);
    const run = (extra = {}) =>
      spawnSync(
        process.execPath,
        [resolve(root, 'scripts/off-session-expense-concurrency.test.mjs')],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            RCSS_S3C_TEST_DB_CONTAINER: T.containerId,
            RCSS_S3C_TEST_TARGET_MANIFEST: manifestPath,
            RCSS_S3C_TEST_FIXTURE_FILE: join(temp, 'fixture.json'),
            RCSS_S3C_TEST_DATABASE_URL: '',
            ...extra,
          },
        },
      );
    let result = run({ RCSS_S3C_TEST_DATABASE_URL: 'postgresql://unrelated/db' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /URL mode is prohibited/u);
    result = run({ RCSS_S3C_TEST_TARGET_MANIFEST: join(temp, 'missing.json') });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /cannot be read/u);
    result = run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /status: 73/u);
    assert.doesNotMatch(log, /psql/u);
    writeFileSync(log, '');
    result = run({
      RCSS_S3C_TEST_DB_CONTAINER:
        'e340bf7c9903a8088acbfab15ad05583534fff991a1e129040664ce66a1fdb8d',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not the pinned full ID/u);
    assert.equal(
      readFileSync(log, 'utf8'),
      '',
      'wrong runner container must be rejected before Docker access',
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('rejected financial result from the actual runner entry exits nonzero', () => {
  const temp = mkdtempSync(join(tmpdir(), 'sprint4-entry-rejected-'));
  try {
    const bin = join(temp, 'bin');
    mkdirSync(bin);
    const manifestPath = join(temp, 'manifest.json');
    const fixturePath = join(temp, 'fixture.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const fixture = {
      systemIdentifier: T.systemIdentifier,
      database: T.database,
      databaseOid: T.databaseOid,
      userId: envelope.actorId,
      shopId: envelope.shopId,
      membershipId: envelope.actorMembershipId,
      deviceId: envelope.deviceId,
      operationId: envelope.operationId,
      expenseId: envelope.payload.expenseId,
      localSequence: 99,
      clientCreatedAt: '2026-11-04T06:00:00.000Z',
    };
    writeFileSync(fixturePath, JSON.stringify(fixture));
    const files = {
      container: join(temp, 'container.json'),
      network: join(temp, 'network.json'),
      image: join(temp, 'image.json'),
      auth: join(temp, 'auth.json'),
      hashes: join(temp, 'hashes.txt'),
      observation: join(temp, 'observation.txt'),
    };
    writeFileSync(files.container, JSON.stringify(containerJson()));
    writeFileSync(
      files.network,
      JSON.stringify([
        {
          Id: T.networkId,
          Internal: true,
          IPAM: { Config: [{ Subnet: T.networkSubnet }] },
          Containers: { [T.containerId]: { Name: 'test' } },
        },
      ]),
    );
    writeFileSync(files.image, JSON.stringify([{ Id: T.imageId, RepoDigests: [T.imageDigest] }]));
    writeFileSync(files.auth, JSON.stringify(authObservation()));
    writeFileSync(files.hashes, `${T.hbaSha256}  ${T.hbaFile}\n${T.identSha256}  ${T.identFile}\n`);
    writeFileSync(files.observation, dbRow());
    const docker = join(bin, 'docker');
    writeFileSync(
      docker,
      `#!/bin/sh
if [ "$1" = inspect ]; then cat '${files.container}'; exit 0; fi
if [ "$1" = network ]; then cat '${files.network}'; exit 0; fi
if [ "$1" = image ]; then cat '${files.image}'; exit 0; fi
case "$*" in
  *sha256sum*) cat '${files.hashes}'; exit 0 ;;
  *supabase_admin*) cat '${files.auth}'; exit 0 ;;
esac
sql=$(cat)
case "$sql" in
  *owner_record_off_session_expense_v1*) printf '%s\\n' '${SPRINT4_OPERATION_RESULT_MARKER}{"state":"rejected","replayed":false,"operationId":"${fixture.operationId}","businessDate":"2026-11-04","recordedAt":"2026-11-04T06:00:00.000Z"}' ;;
  *) cat '${files.observation}' ;;
esac
`,
    );
    chmodSync(docker, 0o755);
    const result = spawnSync(
      process.execPath,
      [resolve(root, 'scripts/off-session-expense-concurrency.test.mjs')],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          RCSS_S3C_TEST_DB_CONTAINER: T.containerId,
          RCSS_S3C_TEST_TARGET_MANIFEST: manifestPath,
          RCSS_S3C_TEST_FIXTURE_FILE: fixturePath,
          RCSS_S3C_TEST_DATABASE_URL: '',
        },
      },
    );
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stdout, /"result":"OUTCOME_REJECTED"/u);
    assert.doesNotMatch(result.stdout, /"result":"PASS"/u);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('guard rejection occurs before any Docker child process is spawned', () => {
  let spawned = 0;
  assert.throws(
    () =>
      executePsqlBatch(
        { kind: 'untrusted', sql: 'DROP DATABASE protected' },
        { ...observation, manifest, containerId: T.containerId, database: T.database },
        envelope.operationId,
        {
          spawnProcess: () => {
            spawned += 1;
            throw new Error('must not spawn');
          },
        },
      ),
    /approved Sprint 4 operation template/u,
  );
  assert.equal(spawned, 0);
});

test('actual runner entry rejects live system, ledger and executor mismatches before its SQL batch', () => {
  const temp = mkdtempSync(join(tmpdir(), 'sprint4-live-entry-mismatch-'));
  try {
    const bin = join(temp, 'bin');
    mkdirSync(bin);
    const manifestPath = join(temp, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const fixturePath = join(temp, 'fixture.json');
    writeFileSync(fixturePath, '{}');
    const callLog = join(temp, 'docker.log');
    const c = JSON.stringify(containerJson());
    const n = JSON.stringify([
      {
        Id: T.networkId,
        Internal: true,
        IPAM: { Config: [{ Subnet: T.networkSubnet }] },
        Containers: { [T.containerId]: { Name: 'test' } },
      },
    ]);
    const i = JSON.stringify([{ Id: T.imageId, RepoDigests: [T.imageDigest] }]);
    const auth = JSON.stringify(authObservation());
    const hashes = `${T.hbaSha256}  ${T.hbaFile}\n${T.identSha256}  ${T.identFile}`;
    const rows = [
      dbRow({ systemIdentifier: 'wrong-system' }),
      dbRow({ ledgerCount: 184 }),
      dbRow({ sessionUser: 'postgres', currentUser: 'postgres', restrictedRole: 'postgres' }),
    ];
    for (const [index, row] of rows.entries()) {
      const docker = join(bin, `docker-${index}`);
      writeFileSync(
        docker,
        `#!/bin/sh\nprintf '%s\\n' "$*" >> '${callLog}'\nif [ "$1" = inspect ]; then printf '%s\\n' '${c}'; elif [ "$1" = network ]; then printf '%s\\n' '${n}'; elif [ "$1" = image ]; then printf '%s\\n' '${i}'; elif [ "$1" = exec ]; then case "$*" in *sha256sum*) printf '%s\\n' '${hashes.split('\n').join("' '")}';; *supabase_admin*) cat >/dev/null; printf '%s\\n' '${auth}';; *) cat >/dev/null; printf '%s\\n' '${row}';; esac; else exit 74; fi\n`,
      );
      chmodSync(docker, 0o755);
      const runnerBin = join(temp, `runner-${index}`);
      mkdirSync(runnerBin);
      const link = join(runnerBin, 'docker');
      writeFileSync(link, `#!/bin/sh\nexec '${docker}' "$@"\n`);
      chmodSync(link, 0o755);
      const result = spawnSync(
        process.execPath,
        [resolve(root, 'scripts/off-session-expense-concurrency.test.mjs')],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${runnerBin}:${process.env.PATH}`,
            RCSS_S3C_TEST_DATABASE_URL: '',
            RCSS_S3C_TEST_DB_CONTAINER: T.containerId,
            RCSS_S3C_TEST_TARGET_MANIFEST: manifestPath,
            RCSS_S3C_TEST_FIXTURE_FILE: fixturePath,
          },
        },
      );
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /systemIdentifier|ledgerCount|executor identity/u);
      const calls = readFileSync(callLog, 'utf8').trim().split('\n');
      assert.equal(calls.filter((line) => line.startsWith('exec ')).length, 3 * (index + 1));
      assert.equal(calls.filter((line) => line.includes('psql')).length, 2 * (index + 1));
      assert.doesNotMatch(readFileSync(callLog, 'utf8'), /owner_record_off_session/u);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
