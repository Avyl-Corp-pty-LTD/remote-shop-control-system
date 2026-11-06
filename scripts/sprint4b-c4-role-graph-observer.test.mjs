import assert from 'node:assert/strict';
import test from 'node:test';
import {
  APPROVED_SPRINT4B_C4_OBSERVATION,
  buildSprint4BC4RoleGraphObservationSql,
  buildSprint4BC4PreconditionDiagnosticSql,
  executeSprint4BC4PreconditionDiagnostic,
  parseSprint4BC4PreconditionDiagnostic,
  SPRINT4B_C4_PREFLIGHT_DIAGNOSTIC_MARKER,
  executeSprint4BC4RoleGraphObservation,
  parseSprint4BC4RoleGraphObservation,
  validateSprint4BC4TargetManifest,
} from './sprint4-test-target-identity.mjs';

const baseObservation = () => ({
  systemIdentifier: APPROVED_SPRINT4B_C4_OBSERVATION.systemIdentifier,
  database: APPROVED_SPRINT4B_C4_OBSERVATION.database,
  databaseOid: APPROVED_SPRINT4B_C4_OBSERVATION.databaseOid,
  disposableMarker: APPROVED_SPRINT4B_C4_OBSERVATION.disposableMarker,
  ledgerCount: 185,
  ledgerHead: '20261106220000',
  sessionUser: 'postgres',
  currentUser: 'postgres',
  writerRole: {
    name: 'rcss_resolution_writer',
    login: false,
    superuser: false,
    createDb: false,
    createRole: false,
    replication: false,
    bypassRls: false,
    inherit: true,
  },
  grantorRoles: [
    {
      oid: 10,
      name: 'postgres',
      login: true,
      inherit: true,
      superuser: true,
      createDb: true,
      createRole: true,
      replication: true,
      bypassRls: true,
    },
    {
      oid: 16384,
      name: 'supabase_admin',
      login: true,
      inherit: true,
      superuser: true,
      createDb: true,
      createRole: true,
      replication: true,
      bypassRls: true,
    },
  ],
  bootstrapSuperuser: 'postgres',
  grantorAuthority: {
    postgresHasSupabaseAdminUsage: false,
    postgresCanSetSupabaseAdmin: false,
    directMemberships: [],
  },
  memberships: [
    {
      grantedRole: 'rcss_resolution_writer',
      member: 'postgres',
      grantor: 'postgres',
      admin: true,
      inherit: false,
      set: true,
    },
  ],
  effectiveRoles: {
    postgresCanSetWriter: true,
    postgresHasWriterUsage: false,
    rolesWithWriter: [{ role: 'postgres', set: true, usage: false }],
    writerReachable: [],
  },
  c4MembershipPredicate: false,
  c1EffectivePrivilegeBoundary: false,
  capabilityFunctions: [],
  finiteTimeoutSettings: [
    ['postgres', 5],
    ['luna_s4_independent_ledger185_20261104', 16675],
    ['luna_s4_independent_ledger185_4b_rehearsal1', 24123],
  ].flatMap(([database, databaseOid]) => [
    {
      database,
      databaseOid,
      role: 'authenticator',
      setting: 'statement_timeout',
      roleConfig: null,
      applicableCandidates: [],
      resolvedValue: null,
    },
    {
      database,
      databaseOid,
      role: 'authenticator',
      setting: 'lock_timeout',
      roleConfig: null,
      applicableCandidates: [],
      resolvedValue: null,
    },
    {
      database,
      databaseOid,
      role: 'authenticated',
      setting: 'statement_timeout',
      roleConfig: null,
      applicableCandidates: [],
      resolvedValue: null,
    },
    {
      database,
      databaseOid,
      role: 'service_role',
      setting: 'statement_timeout',
      roleConfig: null,
      applicableCandidates: [],
      resolvedValue: null,
    },
  ]),
  sharedDependencies: [],
  databases: [
    { name: 'luna_s4_independent_ledger185_20261104', databaseOid: 16675, dependencyCount: 3 },
    { name: 'luna_s4_independent_ledger185_4b_rehearsal1', databaseOid: 24123, dependencyCount: 3 },
  ],
  sessions: [],
});

const validTargetManifest = () => ({
  schemaVersion: 3,
  manifestState: 'pre-4b-adjudicated-target',
  adjudicationStatus: 'EXISTING_REHEARSAL_TARGET_INDEPENDENTLY_ADJUDICATED',
  reviewerVerdict: 'EXISTING REHEARSAL TARGET ACCEPTED',
  containerId: APPROVED_SPRINT4B_C4_OBSERVATION.containerId,
  imageId: APPROVED_SPRINT4B_C4_OBSERVATION.imageId,
  systemIdentifier: APPROVED_SPRINT4B_C4_OBSERVATION.systemIdentifier,
  database: APPROVED_SPRINT4B_C4_OBSERVATION.database,
  databaseOid: APPROVED_SPRINT4B_C4_OBSERVATION.databaseOid,
  disposableMarker: APPROVED_SPRINT4B_C4_OBSERVATION.disposableMarker,
  ledgerCount: 185,
  ledgerHead: '20261106220000',
  executorRole: 'luna_s4_test_executor',
  administrativeExecutor: 'postgres',
  networkName: APPROVED_SPRINT4B_C4_OBSERVATION.networkName,
  networkId: APPROVED_SPRINT4B_C4_OBSERVATION.networkId,
  volumeName: APPROVED_SPRINT4B_C4_OBSERVATION.volumeName,
  hbaSha256: APPROVED_SPRINT4B_C4_OBSERVATION.hbaSha256,
  identSha256: APPROVED_SPRINT4B_C4_OBSERVATION.identSha256,
  sourceManifestSha256: APPROVED_SPRINT4B_C4_OBSERVATION.sourceManifestSha256,
});

const preconditionDiagnostic = () => {
  const checks = [
    'execution_identity',
    'supabase_admin_superuser',
    'system_identifier',
    'target_database',
    'target_oid',
    'protected_source_database_identity',
    'disposable_marker',
    'ledger_count',
    'ledger_head',
    '4b_migration_absent',
    'writer_role_attributes',
    'writer_membership_row_count',
    'writer_membership_expected_row',
    'service_role_rolconfig_timeout_absent',
    'service_role_applicable_timeout_absent',
  ].map((predicate) => ({ predicate, expected: true, actual: true, pass: true }));
  return {
    systemIdentifier: APPROVED_SPRINT4B_C4_OBSERVATION.systemIdentifier,
    database: APPROVED_SPRINT4B_C4_OBSERVATION.database,
    databaseOid: APPROVED_SPRINT4B_C4_OBSERVATION.databaseOid,
    sessionUser: 'supabase_admin',
    currentUser: 'supabase_admin',
    checks,
    failedPredicates: [],
  };
};

test('fixed C4 query reads role attributes, every grantor row, effective paths, sessions, and dependencies', () => {
  const sql = buildSprint4BC4RoleGraphObservationSql();
  assert.match(sql, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(sql, /pg_catalog\.pg_auth_members/u);
  assert.match(sql, /'grantor',grantor\.rolname/u);
  assert.match(sql, /m\.grantor=\(SELECT oid FROM pg_catalog\.pg_roles WHERE rolname=/u);
  assert.match(sql, /'grantorRoles'/u);
  assert.match(sql, /'bootstrapSuperuser'/u);
  assert.match(sql, /'grantorAuthority'/u);
  assert.match(sql, /postgresHasSupabaseAdminUsage/u);
  assert.match(sql, /directMemberships/u);
  assert.match(sql, /admin_option/u);
  assert.match(sql, /inherit_option/u);
  assert.match(sql, /set_option/u);
  assert.match(sql, /pg_catalog\.pg_has_role/u);
  assert.match(sql, /'rolesWithWriter'/u);
  assert.match(sql, /'writerReachable'/u);
  assert.match(sql, /pg_catalog\.pg_shdepend/u);
  assert.match(sql, /pg_catalog\.pg_stat_activity/u);
  assert.match(sql, /rcss_resolution\.writer_membership_shape/u);
  assert.match(sql, /rcss_resolution\.resolution_boundary_intact/u);
  assert.match(sql, /'finiteTimeoutSettings'/u);
  assert.match(sql, /'authenticator','statement_timeout'/u);
  assert.match(sql, /'authenticator','lock_timeout'/u);
  assert.match(sql, /'authenticated','statement_timeout'/u);
  assert.match(sql, /'service_role','statement_timeout'/u);
  assert.match(sql, /drs\.setrole IN \(0,role_row\.oid\)/u);
  assert.match(sql, /drs\.setdatabase IN \(0,db\.oid\)/u);
  assert.match(sql, /WHEN drs\.setrole<>0 AND drs\.setdatabase<>0 THEN 4/u);
  assert.match(sql, /ROLLBACK;\s*$/u);
  assert.doesNotMatch(
    sql,
    /\b(?:insert|update|delete|merge|truncate|create|alter|drop|grant|revoke|vacuum|execute)\b/iu,
  );
});

test('precondition diagnostic mirrors every failed transaction guard in a pinned read-only transaction', () => {
  const sql = buildSprint4BC4PreconditionDiagnosticSql();
  assert.match(sql, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.equal((sql.match(/jsonb_build_object\('predicate'/gu) ?? []).length, 15);
  for (const predicate of [
    'execution_identity',
    'supabase_admin_superuser',
    'target_oid',
    'protected_source_database_identity',
    'writer_role_attributes',
    'writer_membership_row_count',
    'service_role_rolconfig_timeout_absent',
    'service_role_applicable_timeout_absent',
  ])
    assert.ok(sql.includes(`'${predicate}'`));
  assert.match(sql, /'postgres','luna_s4_independent_ledger185_20261104'/u);
  assert.match(sql, /ROLLBACK;\s*$/u);
  assert.equal((sql.match(/\$sprint4b_c4_precondition_identity\$/gu) ?? []).length, 4);
  assert.doesNotMatch(
    sql,
    /\b(?:insert|update|delete|merge|truncate|create|alter|drop|grant|revoke|vacuum)\b/iu,
  );
});

test('precondition diagnostic reports the exact failed guard and rejects incomplete schemas', () => {
  const observation = preconditionDiagnostic();
  const render = (value) => `${SPRINT4B_C4_PREFLIGHT_DIAGNOSTIC_MARKER}${JSON.stringify(value)}`;
  assert.deepEqual(parseSprint4BC4PreconditionDiagnostic(render(observation)).failedPredicates, []);
  const failed = preconditionDiagnostic();
  failed.checks.find((check) => check.predicate === 'execution_identity').pass = false;
  failed.checks.find((check) => check.predicate === 'execution_identity').actual = {
    session_user: 'postgres',
    current_user: 'postgres',
  };
  failed.failedPredicates = ['execution_identity'];
  assert.equal(
    parseSprint4BC4PreconditionDiagnostic(render(failed)).failedPredicates[0],
    'execution_identity',
  );
  assert.throws(() =>
    parseSprint4BC4PreconditionDiagnostic(
      render({ ...observation, checks: observation.checks.slice(1) }),
    ),
  );
  assert.throws(() =>
    parseSprint4BC4PreconditionDiagnostic(render({ ...observation, failedPredicates: ['wrong'] })),
  );
});

test('diagnostic executes only through the pinned supabase_admin read-only path and rejects wrong identity before spawn', () => {
  const manifest = validTargetManifest();
  const raw = `${SPRINT4B_C4_PREFLIGHT_DIAGNOSTIC_MARKER}${JSON.stringify(preconditionDiagnostic())}`;
  const calls = [];
  const observed = executeSprint4BC4PreconditionDiagnostic(manifest, {
    execFile: (file, args, options) => {
      calls.push({ file, args, options });
      return raw;
    },
  });
  assert.equal(observed.sessionUser, 'supabase_admin');
  assert.equal(calls[0].file, 'docker');
  assert.deepEqual(calls[0].args.slice(0, 5), [
    'exec',
    '--user',
    'postgres',
    '-i',
    APPROVED_SPRINT4B_C4_OBSERVATION.containerId,
  ]);
  assert.equal(calls[0].args.at(-3), 'supabase_admin');
  assert.match(calls[0].options.input, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(calls[0].options.input, /ROLLBACK;\s*$/u);
  const wrongTarget = validTargetManifest();
  wrongTarget.databaseOid = 16675;
  let wrongTargetSpawns = 0;
  assert.throws(() =>
    executeSprint4BC4PreconditionDiagnostic(wrongTarget, {
      execFile: () => (wrongTargetSpawns += 1),
    }),
  );
  assert.equal(wrongTargetSpawns, 0);
});

test('timeout observation schema covers both protected and rehearsal database settings', () => {
  const observation = baseObservation();
  assert.equal(observation.finiteTimeoutSettings.length, 12);
  assert.equal(
    observation.finiteTimeoutSettings.find(
      (row) =>
        row.database === APPROVED_SPRINT4B_C4_OBSERVATION.database && row.role === 'service_role',
    ).resolvedValue,
    null,
  );
  assert.doesNotThrow(() => parseSprint4BC4RoleGraphObservation(observation));
  assert.throws(() =>
    parseSprint4BC4RoleGraphObservation({ ...observation, finiteTimeoutSettings: [] }),
  );
  assert.throws(() =>
    parseSprint4BC4RoleGraphObservation({
      ...observation,
      finiteTimeoutSettings: [
        ...observation.finiteTimeoutSettings.slice(0, -1),
        observation.finiteTimeoutSettings[0],
      ],
    }),
  );
  assert.throws(() =>
    parseSprint4BC4RoleGraphObservation({
      ...observation,
      finiteTimeoutSettings: observation.finiteTimeoutSettings.map((row, index) =>
        index === 0 ? { ...row, database: 'unexpected_database' } : row,
      ),
    }),
  );
});

test('target manifest validator requires exact adjudicated rehearsal and administrative executor', () => {
  assert.doesNotThrow(() => validateSprint4BC4TargetManifest(validTargetManifest()));
  for (const mutate of [
    (manifest) => (manifest.containerId = 'wrong'),
    (manifest) => (manifest.systemIdentifier = 'wrong'),
    (manifest) => (manifest.database = 'other'),
    (manifest) => (manifest.databaseOid = 16675),
    (manifest) => (manifest.disposableMarker = 'wrong'),
    (manifest) => (manifest.ledgerCount = 186),
    (manifest) => (manifest.administrativeExecutor = 'supabase_admin'),
    (manifest) => (manifest.reviewerVerdict = 'PENDING'),
    (manifest) => (manifest.sourceManifestSha256 = '0'.repeat(64)),
  ]) {
    const manifest = validTargetManifest();
    mutate(manifest);
    assert.throws(() => validateSprint4BC4TargetManifest(manifest));
  }
});

test('parser retains exact grantors/options and represents missing or extra rows as predicate failure', () => {
  const observation = baseObservation();
  const parsed = parseSprint4BC4RoleGraphObservation(observation);
  assert.equal(parsed.memberships[0].grantor, 'postgres');
  assert.equal(parsed.memberships[0].admin, true);
  assert.equal(parsed.memberships[0].inherit, false);
  assert.equal(parsed.memberships[0].set, true);
  assert.equal(parsed.c4MembershipPredicate, false);
  assert.equal(parsed.grantorRoles.find((role) => role.name === 'supabase_admin').superuser, true);
  assert.equal(parsed.bootstrapSuperuser, 'postgres');
  assert.equal(parsed.grantorAuthority.postgresHasSupabaseAdminUsage, false);
  assert.deepEqual(parsed.grantorAuthority.directMemberships, []);

  const missing = { ...observation, memberships: [] };
  assert.equal(parseSprint4BC4RoleGraphObservation(missing).c4MembershipPredicate, false);
  const extra = {
    ...observation,
    memberships: [
      ...observation.memberships,
      { ...observation.memberships[0], grantor: 'supabase_admin' },
    ],
  };
  assert.equal(parseSprint4BC4RoleGraphObservation(extra).memberships.length, 2);
  assert.throws(() => parseSprint4BC4RoleGraphObservation({ ...observation, memberships: null }));
});

test('parser rejects a wrong live system/database identity and malformed role result', () => {
  for (const patch of [
    { systemIdentifier: 'wrong' },
    { database: 'luna_s4_independent_ledger185_20261104' },
    { databaseOid: 16675 },
    { disposableMarker: 'wrong' },
    { ledgerHead: '20261107010000' },
    { sessionUser: 'luna_s4_test_executor' },
    { writerRole: null },
  ])
    assert.throws(() => parseSprint4BC4RoleGraphObservation({ ...baseObservation(), ...patch }));
});

test('administrative observer rejects a wrong container or system before spawning Docker', () => {
  for (const mutate of [
    (manifest) => (manifest.containerId = 'wrong'),
    (manifest) => (manifest.systemIdentifier = 'wrong'),
  ]) {
    const manifest = validTargetManifest();
    mutate(manifest);
    let calls = 0;
    assert.throws(() =>
      executeSprint4BC4RoleGraphObservation(manifest, { execFile: () => (calls += 1) }),
    );
    assert.equal(calls, 0);
  }
});

test('administrative observer uses only the pinned Docker command and fails closed on query errors', () => {
  const manifest = validTargetManifest();
  const raw = `${'RCSS_S4B_C4_ROLE_GRAPH:'}${JSON.stringify(baseObservation())}`;
  const calls = [];
  const observed = executeSprint4BC4RoleGraphObservation(manifest, {
    execFile: (file, args, options) => {
      calls.push({ file, args, options });
      return raw;
    },
  });
  assert.equal(observed.c4MembershipPredicate, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'docker');
  assert.deepEqual(calls[0].args.slice(0, 5), [
    'exec',
    '--user',
    'postgres',
    '-i',
    APPROVED_SPRINT4B_C4_OBSERVATION.containerId,
  ]);
  assert.equal(calls[0].args.at(-1), APPROVED_SPRINT4B_C4_OBSERVATION.database);
  assert.match(calls[0].options.input, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/u);
  assert.match(calls[0].options.input, /ROLLBACK;\s*$/u);
  assert.throws(
    () =>
      executeSprint4BC4RoleGraphObservation(manifest, {
        execFile: () => {
          throw new Error('permission denied');
        },
      }),
    /fixed administrative C4 read-only query failed/u,
  );
});
