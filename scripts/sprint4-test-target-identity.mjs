import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SPRINT4_OPERATION_RESULT_MARKER = 'RCSS_S4_OPERATION_RESULT:';

export const APPROVED_SPRINT4_CLUSTER = Object.freeze({
  postgresVersion: '17.11',
  protectedSystemIdentifier: '7703966084372582439',
  sourceDatabase: 'luna_s3a_c1c7_clean_s3f_refund_20261103',
  sharedClusterClone: 'luna_s4_test_20261104',
  ledgerCount: 185,
  ledgerHead: '20261106220000',
});

export const APPROVED_SPRINT4_TARGET = Object.freeze({
  profile: 'independent-postgresql-17.11',
  containerId: '298647f492fd4e63a918e741a83434894b12ed42fe3072bcbfa00ff7e4cc387b',
  imageId: 'sha256:7374d196da7e301512cc5329e18040e0f7bb856287b323777cdadecccbc6c7e4',
  imageDigest:
    'public.ecr.aws/supabase/postgres@sha256:7374d196da7e301512cc5329e18040e0f7bb856287b323777cdadecccbc6c7e4',
  systemIdentifier: '7704190557767204898',
  database: 'luna_s4_independent_ledger185_20261104',
  databaseOid: 16675,
  executorRole: 'luna_s4_test_executor',
  disposableMarker:
    'RCSS-DISPOSABLE:LUNA-SPRINT4-INDEPENDENT:luna_s4_independent_ledger185_20261104',
  networkName: 'avyl-luna-s4-pg1711-isolated-20261104',
  networkId: '36b33958e3f2a4ff0f069d302e989aa9842e6cf456ff756edb695663c1aaf0b5',
  networkSubnet: '192.0.2.0/29',
  volumeName: 'avyl-luna-s4-pg1711-data-20261104',
  hbaFile: '/etc/postgresql/pg_hba.conf',
  identFile: '/etc/postgresql/pg_ident.conf',
  peerMap: 'supabase_map',
  hbaSha256: 'c9cc577d41a513738b8fb6a960f13192057630d14d7f0fdd2c916f2ac17e87d2',
  identSha256: 'de3e2f52e4c9ff5df801e4a6b90562d86e62346640e19e4fc86869ffe6dcf931',
});

export const APPROVED_TEST_CATEGORY = 'database-scoped-expense-concurrency';
export const APPROVED_FINANCIAL_READER_CATEGORY = 'database-scoped-financial-reader';
export const APPROVED_SPRINT4B_REHEARSAL_DATABASE = 'luna_s4_independent_ledger185_4b_rehearsal1';
export const APPROVED_SPRINT4B_REHEARSAL_OID = 24123;
export const APPROVED_SPRINT4B_REHEARSAL_MARKER = `RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:${APPROVED_SPRINT4B_REHEARSAL_DATABASE}`;
export const SPRINT4B_PREMIGRATION_OBSERVATION_MARKER = 'RCSS_S4B_PREMIGRATION_TARGET:';
export const SPRINT4B_SOURCE_OBSERVATION_MARKER = 'RCSS_S4B_SOURCE_STATE:';
export const SPRINT4B_C4_ROLE_GRAPH_MARKER = 'RCSS_S4B_C4_ROLE_GRAPH:';
export const SPRINT4B_C4_PREFLIGHT_DIAGNOSTIC_MARKER = 'RCSS_S4B_C4_PREFLIGHT_DIAGNOSTIC:';
export const APPROVED_SPRINT4B_C4_OBSERVATION = Object.freeze({
  sourceManifestSha256: '8bf7b213ed00e9d1d18373b7ba14a11327b464947533f0f4e8d3452f14b8af52',
  targetManifestSha256: '52120cbac46df286a5c57fc21a44d7546e96c6e89a9357b996b75bca9e17ef56',
  containerId: '298647f492fd4e63a918e741a83434894b12ed42fe3072bcbfa00ff7e4cc387b',
  imageId: 'sha256:7374d196da7e301512cc5329e18040e0f7bb856287b323777cdadecccbc6c7e4',
  systemIdentifier: '7704190557767204898',
  sourceDatabase: 'luna_s4_independent_ledger185_20261104',
  sourceDatabaseOid: 16675,
  database: 'luna_s4_independent_ledger185_4b_rehearsal1',
  databaseOid: 24123,
  disposableMarker:
    'RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:luna_s4_independent_ledger185_4b_rehearsal1',
  ledgerCount: 185,
  ledgerHead: '20261106220000',
  executorRole: 'luna_s4_test_executor',
  administrativeExecutor: 'postgres',
  networkName: 'avyl-luna-s4-pg1711-isolated-20261104',
  networkId: '36b33958e3f2a4ff0f069d302e989aa9842e6cf456ff756edb695663c1aaf0b5',
  volumeName: 'avyl-luna-s4-pg1711-data-20261104',
  hbaSha256: 'c9cc577d41a513738b8fb6a960f13192057630d14d7f0fdd2c916f2ac17e87d2',
  identSha256: 'de3e2f52e4c9ff5df801e4a6b90562d86e62346640e19e4fc86869ffe6dcf931',
});

// One explicitly designated LOCAL_DISPOSABLE_TEST cluster. This allowlist is
// intentionally disjoint from the accepted ledger-185 target above. Recreating
// the cluster changes its container identity and requires a new reviewed pin.
export const LOCAL_DISPOSABLE_TEST_TARGET = Object.freeze({
  projectId: 'luna-s4b-clean-20261106-a1',
  containerName: 'supabase_db_luna-s4b-clean-20261106-a1',
  containerId: 'c31e3df4c41547f9237af42a9bfd259c2f25bb5a3e55325d92452bba8e2bfad9',
  imageId: 'sha256:99b1729aeb0bac314445024fc149fbd39306170b61dd50800ccf180327ab3459',
  systemIdentifier: '7704975762870624293',
  database: 'postgres',
  databaseOid: 5,
  disposableMarker: 'RCSS-DISPOSABLE:LOCAL-DISPOSABLE-TEST:luna-s4b-clean-20261106-a1',
  networkName: 'supabase_network_luna-s4b-clean-20261106-a1',
  networkId: '8ff4ae4a40d64a1d895636546559ffac3da62b91e86db9454c45c7ff501d81b4',
  volumeName: 'supabase_db_luna-s4b-clean-20261106-a1',
  ledgerCount: 186,
  ledgerHead: '20261107010000',
  executorRole: 'luna_s4_test_executor',
});
export const PROHIBITED_TEST_CATEGORIES = Object.freeze([
  'cluster-wide-role-changes',
  'alter-system',
  'cluster-global-mutations',
  'external-database-resets',
  'independent-cluster-suites',
  'suite-490',
  'role-mutating-negative-proofs',
  'privileged-role-proofs',
]);

const REQUIRED_MANIFEST_FIELDS = [
  'containerId',
  'imageId',
  'imageDigest',
  'postgresVersion',
  'systemIdentifier',
  'database',
  'databaseOid',
  'ledgerCount',
  'ledgerHead',
  'disposableMarker',
  'executorRole',
  'networkName',
  'networkId',
  'networkSubnet',
  'volumeName',
  'hbaFile',
  'identFile',
  'peerMap',
  'hbaSha256',
  'identSha256',
  'allowedTestCategories',
  'prohibitedTestCategories',
];

function refuse(message) {
  throw new Error(`Refusing Sprint 4 test target: ${message}.`);
}

function requirePinnedManifest(manifest) {
  if (!manifest || manifest.schemaVersion !== 3 || manifest.approval !== 'approved')
    refuse('an approved version 3 independent-cluster manifest is required');
  if (manifest.profile !== APPROVED_SPRINT4_TARGET.profile)
    refuse('shared-cluster or unknown database profiles are not approved');
  const missing = REQUIRED_MANIFEST_FIELDS.filter(
    (field) => manifest[field] === undefined || manifest[field] === '',
  );
  if (missing.length) refuse(`identity manifest is missing ${missing.join(', ')}`);
  for (const field of [
    'containerId',
    'imageId',
    'imageDigest',
    'systemIdentifier',
    'executorRole',
    'networkName',
    'networkId',
    'networkSubnet',
    'volumeName',
    'hbaFile',
    'identFile',
    'peerMap',
    'hbaSha256',
    'identSha256',
  ]) {
    if (manifest[field] !== APPROVED_SPRINT4_TARGET[field])
      refuse(`${field} is not the approved independent target identity`);
  }
  if (
    manifest.database === APPROVED_SPRINT4_CLUSTER.sourceDatabase ||
    manifest.database === APPROVED_SPRINT4_CLUSTER.sharedClusterClone
  )
    refuse('protected shared-cluster database cannot be used');
  if (manifest.systemIdentifier === APPROVED_SPRINT4_CLUSTER.protectedSystemIdentifier)
    refuse('shared protected system identifier cannot be used');
  if (manifest.postgresVersion !== APPROVED_SPRINT4_CLUSTER.postgresVersion)
    refuse('PostgreSQL version is not 17.11');
  if (
    !Array.isArray(manifest.allowedTestCategories) ||
    !Array.isArray(manifest.prohibitedTestCategories)
  )
    refuse('allowed and prohibited categories must be explicit arrays');
  if (
    manifest.allowedTestCategories.length !== 1 ||
    ![APPROVED_TEST_CATEGORY, APPROVED_FINANCIAL_READER_CATEGORY].includes(
      manifest.allowedTestCategories[0],
    )
  )
    refuse('manifest must authorize exactly one reviewed Sprint 4 category');
  if (!Number.isSafeInteger(manifest.databaseOid) || manifest.databaseOid < 1)
    refuse('database OID must be a positive pinned identity');
  if (manifest.allowedTestCategories[0] === APPROVED_TEST_CATEGORY) {
    for (const field of ['database', 'databaseOid', 'disposableMarker'])
      if (manifest[field] !== APPROVED_SPRINT4_TARGET[field])
        refuse(`${field} is not the pinned expense-concurrency target identity`);
    if (
      manifest.ledgerCount !== APPROVED_SPRINT4_CLUSTER.ledgerCount ||
      manifest.ledgerHead !== APPROVED_SPRINT4_CLUSTER.ledgerHead
    )
      refuse('ledger count/head is not the approved ledger-185 expense target');
  } else {
    if (manifest.database !== APPROVED_SPRINT4B_REHEARSAL_DATABASE)
      refuse('database name is not the exact approved Sprint 4B rehearsal target');
    if (manifest.databaseOid === APPROVED_SPRINT4_TARGET.databaseOid)
      refuse('financial rehearsal must have its own database OID');
    if (manifest.disposableMarker !== `RCSS-DISPOSABLE:LUNA-SPRINT4-REHEARSAL:${manifest.database}`)
      refuse('financial rehearsal marker must be unique to its database');
    if (
      manifest.ledgerCount !== APPROVED_SPRINT4_CLUSTER.ledgerCount + 1 ||
      manifest.ledgerHead !== '20261107010000'
    )
      refuse('financial rehearsal ledger must include only the approved 4B migration');
  }
  if (
    PROHIBITED_TEST_CATEGORIES.some(
      (category) => !manifest.prohibitedTestCategories.includes(category),
    )
  )
    refuse('manifest omits a trusted prohibited category');
}

function quoteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function identityAssertionSql(manifest) {
  const values = {
    system_id: manifest.systemIdentifier,
    database: manifest.database,
    database_oid: manifest.databaseOid,
    ledger_count: manifest.ledgerCount,
    ledger_head: manifest.ledgerHead,
    marker: manifest.disposableMarker,
    executor: manifest.executorRole,
  };
  const sql = `DO $sprint4_identity$
DECLARE observed_marker text; observed_count bigint; observed_head text; bad_membership boolean; ledger_mismatch boolean;
BEGIN
  SELECT coalesce(shobj_description(d.oid,'pg_database'),'')
    INTO observed_marker FROM pg_database d WHERE d.datname=current_database();
  IF current_user = 'authenticated' THEN
    ledger_mismatch := false;
  ELSE
    SELECT count(m.version), max(m.version)::text INTO observed_count, observed_head
      FROM pg_database d LEFT JOIN supabase_migrations.schema_migrations m ON true
     WHERE d.datname=current_database() GROUP BY d.oid;
    ledger_mismatch := observed_count <> :'expected_ledger_count'
      OR observed_head <> :'expected_ledger_head';
  END IF;
  IF (pg_control_system()).system_identifier::text <> :'expected_system_id'
     OR current_database() <> :'expected_database'
     OR (SELECT oid::text FROM pg_database WHERE datname=current_database()) <> :'expected_database_oid'
     OR observed_marker <> :'expected_marker'
     OR ledger_mismatch THEN
    RAISE EXCEPTION 'Sprint 4 target identity assertion failed';
  END IF;
  IF session_user <> :'expected_executor'
     OR current_user NOT IN (session_user, 'authenticated') THEN
    RAISE EXCEPTION 'Sprint 4 executor or role context mismatch';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin
      AND NOT r.rolsuper AND NOT r.rolcreaterole AND NOT r.rolcreatedb
      AND NOT r.rolbypassrls AND NOT r.rolreplication AND NOT r.rolinherit
  ) THEN
    RAISE EXCEPTION 'Sprint 4 executor has privileged role attributes';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_auth_members m
      JOIN pg_roles member_role ON member_role.oid=m.member
      JOIN pg_roles granted_role ON granted_role.oid=m.roleid
     WHERE member_role.rolname=session_user AND granted_role.rolname='authenticated'
       AND m.set_option AND NOT m.admin_option
  ) THEN
    RAISE EXCEPTION 'Sprint 4 executor lacks only the approved authenticated SET path';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles r WHERE r.rolname='authenticated'
      AND NOT r.rolsuper AND NOT r.rolcreaterole AND NOT r.rolcreatedb
      AND NOT r.rolbypassrls AND NOT r.rolreplication
  ) THEN
    RAISE EXCEPTION 'authenticated role has a cluster-privileged attribute';
  END IF;
  WITH RECURSIVE reachable(roleid) AS (
    SELECT oid FROM pg_roles WHERE rolname=session_user
    UNION
    SELECT m.roleid FROM pg_auth_members m JOIN reachable r ON r.roleid=m.member
     WHERE m.set_option OR m.inherit_option OR m.admin_option
  )
  SELECT EXISTS (
    SELECT 1 FROM reachable x JOIN pg_roles r ON r.oid=x.roleid
     WHERE r.rolname NOT IN (session_user,'authenticated')
        OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member=x.roleid AND m.admin_option)
  ) INTO bad_membership;
  IF bad_membership THEN RAISE EXCEPTION 'Sprint 4 executor can reach an unapproved role'; END IF;
END
$sprint4_identity$;`;
  return Object.entries(values).reduce(
    (source, [name, value]) => source.replaceAll(`:'expected_${name}'`, quoteLiteral(value)),
    sql,
  );
}

const trustedIdentityAssertions = new WeakSet();
const localDisposableOracleIdentityAssertions = new WeakSet();

/** Fixed catalog identity assertion for embedding in an approved same-session read-only batch. */
export function buildSprint4IdentityAssertion(manifest) {
  requirePinnedManifest(manifest);
  const assertion = Object.freeze({ sql: identityAssertionSql(manifest) });
  trustedIdentityAssertions.add(assertion);
  return assertion;
}

/** Fixed identity assertion for the separately provisioned LOCAL_DISPOSABLE_TEST cluster. */
export function buildLocalDisposableSprint4IdentityAssertion() {
  const target = LOCAL_DISPOSABLE_TEST_TARGET;
  const assertion = Object.freeze({
    sql: identityAssertionSql({
      systemIdentifier: target.systemIdentifier,
      database: target.database,
      databaseOid: target.databaseOid,
      ledgerCount: target.ledgerCount,
      ledgerHead: target.ledgerHead,
      disposableMarker: target.disposableMarker,
      executorRole: target.executorRole,
    }),
  });
  trustedIdentityAssertions.add(assertion);
  return assertion;
}

/** Fixed identity proof for the read-only source-table oracle only. */
export function buildLocalDisposableOracleIdentityAssertion() {
  const target = LOCAL_DISPOSABLE_TEST_TARGET;
  const assertion = Object.freeze({
    sql: `DO $local_oracle_database_identity$
BEGIN
  IF (pg_control_system()).system_identifier::text IS DISTINCT FROM '${target.systemIdentifier}'
     OR current_database() IS DISTINCT FROM '${target.database}'
     OR (SELECT oid FROM pg_database WHERE datname=current_database()) IS DISTINCT FROM ${target.databaseOid}::oid
     OR shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database') IS DISTINCT FROM '${target.disposableMarker}'
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations) <> ${target.ledgerCount}
     OR (SELECT max(version)::text FROM supabase_migrations.schema_migrations) IS DISTINCT FROM '${target.ledgerHead}'
     OR session_user IS DISTINCT FROM 'postgres' OR current_user IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'local_disposable_oracle_identity_mismatch';
  END IF;
END $local_oracle_database_identity$;`,
  });
  trustedIdentityAssertions.add(assertion);
  localDisposableOracleIdentityAssertions.add(assertion);
  return assertion;
}

export function isLocalDisposableOracleIdentityAssertion(assertion) {
  return Boolean(assertion && localDisposableOracleIdentityAssertions.has(assertion));
}

export function renderSprint4IdentityAssertion(assertion) {
  if (!assertion || !trustedIdentityAssertions.has(assertion))
    refuse('SQL batch requires an identity assertion created by the trusted module');
  return assertion.sql;
}

function parseManifest(path, readFile = readFileSync) {
  if (!path) refuse('target identity manifest path is required');
  try {
    return JSON.parse(readFile(path, 'utf8'));
  } catch (error) {
    refuse(`target identity manifest cannot be read (${error.message})`);
  }
}

export function roleValidationQuery() {
  return `WITH RECURSIVE reachable(roleid) AS (
    SELECT oid FROM pg_roles WHERE rolname=session_user
    UNION SELECT m.roleid FROM pg_auth_members m JOIN reachable r ON r.roleid=m.member
      WHERE m.set_option OR m.inherit_option OR m.admin_option
  ) SELECT current_setting('server_version'),(pg_control_system()).system_identifier::text,
      current_database(),(SELECT oid::text FROM pg_database WHERE datname=current_database()),
      (SELECT count(*)::text FROM supabase_migrations.schema_migrations),
      (SELECT max(version)::text FROM supabase_migrations.schema_migrations),
      coalesce(shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database'),''),
      session_user,current_user,
      (SELECT rolname FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolsuper
        AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolbypassrls AND NOT rolreplication AND NOT rolinherit),
      (SELECT string_agg(r.rolname,',' ORDER BY r.rolname) FROM reachable x JOIN pg_roles r ON r.oid=x.roleid),
      EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles a ON a.oid=m.roleid
        WHERE m.member=(SELECT oid FROM pg_roles WHERE rolname=session_user)
          AND a.rolname='authenticated' AND m.set_option AND NOT m.admin_option),
      EXISTS(SELECT 1 FROM pg_roles a WHERE a.rolname='authenticated' AND NOT a.rolsuper
        AND NOT a.rolcreaterole AND NOT a.rolcreatedb AND NOT a.rolbypassrls AND NOT a.rolreplication),
      NOT EXISTS(SELECT 1 FROM reachable x JOIN pg_roles r ON r.oid=x.roleid
        WHERE r.rolname NOT IN (session_user,'authenticated')
          OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=x.roleid AND m.admin_option));`;
}

function inspectContainer(manifest, execFile) {
  const rows = JSON.parse(
    execFile('docker', ['inspect', '--type', 'container', manifest.containerId], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );
  const c = rows[0];
  if (!c || c.Id !== manifest.containerId || c.Image !== manifest.imageId || !c.State?.Running)
    refuse('container ID, image, or running state differs from the manifest');
  if (
    c.Config?.Labels?.['avyl.disposable'] !== 'true' ||
    c.Config?.Labels?.['avyl.profile'] !== APPROVED_SPRINT4_TARGET.profile
  )
    refuse('container disposable labels do not match the approved profile');
  if (Object.values(c.HostConfig?.PortBindings ?? {}).some((bindings) => bindings?.length))
    refuse('container publishes a host port');
  if (
    c.HostConfig?.Privileged ||
    (c.HostConfig?.Binds ?? []).some((path) => path.includes('/var/run/docker.sock'))
  )
    refuse('container has privileged mode or a Docker socket mount');
  const mounts = c.Mounts ?? [];
  if (
    mounts.length !== 1 ||
    mounts[0].Type !== 'volume' ||
    mounts[0].Name !== manifest.volumeName ||
    mounts[0].Destination !== '/var/lib/postgresql/data'
  )
    refuse('container storage is not the dedicated Sprint 4 volume');
  if (
    mounts.some((mount) =>
      [manifest.hbaFile, manifest.identFile].some(
        (path) => path === mount.Destination || path.startsWith(`${mount.Destination}/`),
      ),
    )
  )
    refuse('PostgreSQL authentication controls are not in the container writable layer');
  const networkNames = Object.keys(c.NetworkSettings?.Networks ?? {});
  if (networkNames.length !== 1 || networkNames[0] !== manifest.networkName)
    refuse('container is attached to a network outside the isolated test network');
  return { containerId: c.Id, imageId: c.Image, imageDigest: manifest.imageDigest };
}

function inspectNetwork(manifest, execFile) {
  const rows = JSON.parse(
    execFile('docker', ['network', 'inspect', manifest.networkName], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );
  const network = rows[0];
  const subnets = (network?.IPAM?.Config ?? []).map((config) => config.Subnet);
  if (
    network?.Id !== manifest.networkId ||
    !network?.Internal ||
    subnets.length !== 1 ||
    subnets[0] !== manifest.networkSubnet ||
    Object.keys(network.Containers ?? {}).length !== 1 ||
    !network.Containers?.[manifest.containerId]
  )
    refuse('isolated network is not internal or has an unexpected endpoint');
}

function verifyAuthenticationRules(manifest, observed, fileHashes, additionalDatabaseNames = []) {
  if (
    observed.hbaFile !== manifest.hbaFile ||
    observed.identFile !== manifest.identFile ||
    fileHashes.get(manifest.hbaFile) !== manifest.hbaSha256 ||
    fileHashes.get(manifest.identFile) !== manifest.identSha256
  )
    refuse('PostgreSQL authentication files changed from the approved writable-layer controls');
  if (
    !Array.isArray(observed.hbaRules) ||
    !observed.hbaRules.length ||
    observed.hbaRules.some((rule) => rule.error || rule.auth === 'trust')
  )
    refuse('PostgreSQL HBA rules contain errors or trust authentication');
  const localRules = observed.hbaRules.filter((rule) => rule.type === 'local');
  const hostRules = observed.hbaRules.filter((rule) => rule.type !== 'local');
  const hasGeneralPeerMap = localRules.some(
    (rule) =>
      rule.auth === 'peer' &&
      rule.database?.includes('all') &&
      rule.user?.includes('all') &&
      rule.options?.includes(`map=${manifest.peerMap}`),
  );
  if (
    !localRules.length ||
    localRules.some(
      (rule) => rule.auth !== 'peer' || !rule.options?.includes(`map=${manifest.peerMap}`),
    ) ||
    !hasGeneralPeerMap
  )
    refuse('local PostgreSQL connections are not restricted to the approved peer map');
  if (!hostRules.length || hostRules.some((rule) => rule.auth !== 'reject'))
    refuse('network PostgreSQL connections are not all rejected by HBA');
  if (
    !Array.isArray(observed.identMappings) ||
    observed.identMappings.some((mapping) => mapping.error)
  )
    refuse('PostgreSQL peer map has parse errors');
  const executorMappings = observed.identMappings.filter(
    (mapping) => mapping.map === manifest.peerMap && mapping.systemUser === manifest.executorRole,
  );
  if (executorMappings.length !== 1 || executorMappings[0].databaseUser !== manifest.executorRole)
    refuse('executor OS identity does not map uniquely to the manifest-pinned database role');
  if (
    !observed.identMappings.some(
      (mapping) =>
        mapping.map === manifest.peerMap &&
        mapping.systemUser === 'postgres' &&
        mapping.databaseUser === 'supabase_admin',
    )
  )
    refuse(
      'read-only authentication-control inspection cannot use the pinned local admin peer mapping',
    );
  const requiredDatabases = [...new Set([manifest.database, ...additionalDatabaseNames])];
  const inapplicable = requiredDatabases.filter(
    (database) =>
      !localRules.some(
        (rule) =>
          (rule.database?.includes('all') || rule.database?.includes(database)) &&
          (rule.user?.includes('all') || rule.user?.includes(manifest.executorRole)) &&
          rule.auth === 'peer' &&
          rule.options?.includes(`map=${manifest.peerMap}`),
      ),
  );
  if (inapplicable.length)
    refuse(`approved peer HBA rules do not apply to ${inapplicable.join(', ')}`);
  return {
    localPeerDatabaseApplicability: requiredDatabases,
    peerMappingVerified: true,
    networkConnectionsRejected: true,
  };
}

function inspectAuthentication(manifest, execFile, additionalDatabaseNames = []) {
  const hashOutput = execFile(
    'docker',
    ['exec', manifest.containerId, 'sha256sum', manifest.hbaFile, manifest.identFile],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const fileHashes = new Map();
  for (const line of hashOutput.trim().split('\n')) {
    const match = line.match(/^([0-9a-f]{64})\s+(.+)$/u);
    if (!match) refuse('authentication-file hash output is malformed');
    fileHashes.set(match[2], match[1]);
  }
  const sql = `BEGIN READ ONLY;
SELECT jsonb_build_object('hbaFile',current_setting('hba_file'),'identFile',current_setting('ident_file'),
  'hbaRules',(SELECT jsonb_agg(jsonb_build_object('type',type,'database',database,'user',user_name,
    'address',address,'auth',auth_method,'options',options,'error',error) ORDER BY line_number) FROM pg_hba_file_rules),
  'identMappings',(SELECT jsonb_agg(jsonb_build_object('map',map_name,'systemUser',sys_name,
    'databaseUser',pg_username,'error',error) ORDER BY line_number) FROM pg_ident_file_mappings));
ROLLBACK;`;
  const output = execFile(
    'docker',
    [
      'exec',
      '--user',
      'postgres',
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
      'supabase_admin',
      '--dbname',
      manifest.database,
    ],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  );
  let observed;
  try {
    observed = JSON.parse(output.trim());
  } catch (error) {
    refuse(`authentication-control query output is invalid (${error.message})`);
  }
  const ruleProof = verifyAuthenticationRules(
    manifest,
    observed,
    fileHashes,
    additionalDatabaseNames,
  );
  return {
    hbaSha256: fileHashes.get(manifest.hbaFile),
    identSha256: fileHashes.get(manifest.identFile),
    ...ruleProof,
  };
}

function inspectImage(manifest, execFile) {
  const imageInfo = JSON.parse(
    execFile('docker', ['image', 'inspect', manifest.imageId], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  )[0];
  if (
    imageInfo?.Id !== manifest.imageId ||
    !(imageInfo?.RepoDigests ?? []).includes(manifest.imageDigest)
  )
    refuse('container image digest does not match the pinned image');
}

export function parseDatabaseObservation(output) {
  const fields = String(output ?? '')
    .trim()
    .split('|');
  if (fields.length !== 14)
    refuse(`live identity observation has ${fields.length} fields; exactly 14 are required`);
  const [
    postgresVersion,
    systemIdentifier,
    database,
    databaseOid,
    ledgerCount,
    ledgerHead,
    disposableMarker,
    sessionUser,
    currentUser,
    restrictedRole,
    reachableRoles,
    canSetAuthenticated,
    authenticatedRoleSafe,
    roleGraphSafe,
  ] = fields;
  return {
    postgresVersion,
    systemIdentifier,
    database,
    databaseOid: Number(databaseOid),
    ledgerCount: Number(ledgerCount),
    ledgerHead,
    disposableMarker,
    sessionUser,
    currentUser,
    restrictedRole,
    reachableRoles,
    canSetAuthenticated: canSetAuthenticated === 't',
    authenticatedRoleSafe: authenticatedRoleSafe === 't',
    roleGraphSafe: roleGraphSafe === 't',
  };
}

export function verifySprint4TargetIdentity(manifest, observed, category = APPROVED_TEST_CATEGORY) {
  requirePinnedManifest(manifest);
  if (
    ![APPROVED_TEST_CATEGORY, APPROVED_FINANCIAL_READER_CATEGORY].includes(category) ||
    !manifest.allowedTestCategories.includes(category) ||
    PROHIBITED_TEST_CATEGORIES.includes(category)
  )
    refuse(`test category ${category} is not approved`);
  const fields = [
    'postgresVersion',
    'systemIdentifier',
    'database',
    'databaseOid',
    'ledgerCount',
    'ledgerHead',
    'disposableMarker',
  ];
  for (const field of fields)
    if (observed?.[field] !== manifest[field])
      refuse(`${field} does not match the pinned independent target`);
  if (
    observed?.sessionUser !== manifest.executorRole ||
    ![manifest.executorRole, 'authenticated'].includes(observed?.currentUser)
  )
    refuse('connected executor identity or authenticated role context is not approved');
  if (
    observed?.classification !== 'disposable' ||
    observed?.restrictedRole !== manifest.executorRole ||
    !observed?.canSetAuthenticated ||
    !observed?.authenticatedRoleSafe ||
    !observed?.roleGraphSafe
  )
    refuse('live executor role or disposable classification is not approved');
  const reachable = new Set((observed.reachableRoles ?? '').split(',').filter(Boolean));
  if ([...reachable].some((name) => ![manifest.executorRole, 'authenticated'].includes(name)))
    refuse('executor membership reaches an unapproved role');
  return observed;
}

export function observeSprint4TargetInContainer(
  manifestPath,
  {
    readFile = readFileSync,
    execFile = execFileSync,
    category = APPROVED_TEST_CATEGORY,
    additionalDatabaseNames = [],
  } = {},
) {
  const manifest = parseManifest(manifestPath, readFile);
  requirePinnedManifest(manifest);
  if (
    !Array.isArray(additionalDatabaseNames) ||
    additionalDatabaseNames.some((database) => database !== APPROVED_SPRINT4B_REHEARSAL_DATABASE) ||
    (additionalDatabaseNames.length > 0 && category !== APPROVED_TEST_CATEGORY)
  )
    refuse('additional HBA database checks are restricted to the one pre-migration rehearsal name');
  const container = inspectContainer(manifest, execFile);
  inspectNetwork(manifest, execFile);
  const authentication = inspectAuthentication(manifest, execFile, additionalDatabaseNames);
  inspectImage(manifest, execFile);
  const sql = `BEGIN READ ONLY;\n${identityAssertionSql(manifest)}\n${roleValidationQuery()}\nROLLBACK;`;
  const output = execFile(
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
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const identityRows = output.trim().split(/\r?\n/u).filter(Boolean);
  if (identityRows.length !== 1)
    refuse('live identity query did not return exactly one observation row');
  const observed = parseDatabaseObservation(identityRows[0]);
  observed.classification =
    observed.disposableMarker === manifest.disposableMarker ? 'disposable' : 'unclassified';
  const completeObservation = { ...observed, ...container, authentication };
  verifySprint4TargetIdentity(manifest, completeObservation, category);
  return { manifest, observed: completeObservation };
}

/** Fixed read-only SQL for adjudicating only the recorded pre-migration rehearsal database. */
export function buildSprint4BPreMigrationTargetObservationSql() {
  const expected = {
    systemIdentifier: APPROVED_SPRINT4_TARGET.systemIdentifier,
    database: APPROVED_SPRINT4B_REHEARSAL_DATABASE,
    databaseOid: APPROVED_SPRINT4B_REHEARSAL_OID,
    ledgerCount: APPROVED_SPRINT4_CLUSTER.ledgerCount,
    ledgerHead: APPROVED_SPRINT4_CLUSTER.ledgerHead,
    disposableMarker: APPROVED_SPRINT4B_REHEARSAL_MARKER,
    executorRole: APPROVED_SPRINT4_TARGET.executorRole,
  };
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='10s';
SET LOCAL lock_timeout='1s';
LOCK TABLE supabase_migrations.schema_migrations IN ACCESS SHARE MODE;
${identityAssertionSql(expected)}
SELECT '${SPRINT4B_PREMIGRATION_OBSERVATION_MARKER}' || jsonb_build_object(
  'systemIdentifier',(pg_control_system()).system_identifier::text,
  'database',current_database(),
  'databaseOid',(SELECT oid FROM pg_database WHERE datname=current_database()),
  'serverReady',NOT pg_is_in_recovery(),
  'databaseOwner',(SELECT r.rolname FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname=current_database()),
  'disposableMarker',shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database'),
  'ledgerCount',(SELECT count(*) FROM supabase_migrations.schema_migrations),
  'ledgerHead',(SELECT max(version)::text FROM supabase_migrations.schema_migrations),
  'sessionUser',session_user,
  'currentUser',current_user,
  'executorCanConnect',has_database_privilege('luna_s4_test_executor',current_database(),'CONNECT'),
  'deniedRoleConnect',NOT EXISTS(SELECT 1 FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE d.datname=current_database() AND a.grantee=0 AND a.privilege_type='CONNECT')
    AND NOT has_database_privilege('anon',current_database(),'CONNECT')
    AND NOT has_database_privilege('authenticated',current_database(),'CONNECT')
    AND NOT has_database_privilege('service_role',current_database(),'CONNECT'),
  'databaseAcl',(SELECT coalesce(jsonb_agg(jsonb_build_object('grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE gr.rolname END,'grantor',go.rolname,'privilege',a.privilege_type,'grantable',a.is_grantable) ORDER BY a.grantee,a.privilege_type),'[]'::jsonb) FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a LEFT JOIN pg_roles gr ON gr.oid=a.grantee LEFT JOIN pg_roles go ON go.oid=a.grantor WHERE d.datname=current_database()),
  'databaseSettings',(SELECT coalesce(jsonb_agg(jsonb_build_object('role',CASE WHEN s.setrole=0 THEN NULL ELSE r.rolname END,'name',split_part(x.setting,'=',1),'value',substr(x.setting,position('=' in x.setting)+1)) ORDER BY s.setrole,x.setting),'[]'::jsonb) FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid=s.setrole CROSS JOIN LATERAL unnest(s.setconfig) x(setting) WHERE s.setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database())),
  'extensions',(SELECT coalesce(jsonb_agg(extname ORDER BY extname),'[]'::jsonb) FROM pg_extension),
  'sprint4bMigrationRows',(SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version='20261107010000'),
  'financialReaderInstalled',EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='owner_financial_performance_v1')
)::text;
ROLLBACK;`;
}

export function parseSprint4BPreMigrationTargetObservation(output) {
  const rows = String(output ?? '')
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(SPRINT4B_PREMIGRATION_OBSERVATION_MARKER));
  if (rows.length !== 1)
    refuse(`pre-migration target observation returned ${rows.length} result rows`);
  let observed;
  try {
    observed = JSON.parse(rows[0].slice(SPRINT4B_PREMIGRATION_OBSERVATION_MARKER.length));
  } catch {
    refuse('pre-migration target observation returned invalid JSON');
  }
  const mismatches = [];
  if (
    observed.systemIdentifier !== APPROVED_SPRINT4_TARGET.systemIdentifier ||
    observed.database !== APPROVED_SPRINT4B_REHEARSAL_DATABASE ||
    Number(observed.databaseOid) !== APPROVED_SPRINT4B_REHEARSAL_OID ||
    observed.disposableMarker !== APPROVED_SPRINT4B_REHEARSAL_MARKER
  )
    mismatches.push('target-identity');
  if (
    Number(observed.ledgerCount) !== APPROVED_SPRINT4_CLUSTER.ledgerCount ||
    observed.ledgerHead !== APPROVED_SPRINT4_CLUSTER.ledgerHead
  )
    mismatches.push('ledger');
  if (
    observed.sessionUser !== APPROVED_SPRINT4_TARGET.executorRole ||
    observed.currentUser !== APPROVED_SPRINT4_TARGET.executorRole ||
    observed.databaseOwner !== 'postgres' ||
    observed.executorCanConnect !== true
  )
    mismatches.push('owner-or-executor');
  const aclValid =
    observed.deniedRoleConnect === true &&
    Array.isArray(observed.databaseAcl) &&
    observed.databaseAcl.some(
      (grant) =>
        grant.grantee === APPROVED_SPRINT4_TARGET.executorRole &&
        grant.privilege === 'CONNECT' &&
        grant.grantable === false,
    ) &&
    !observed.databaseAcl.some(
      (grant) =>
        ['PUBLIC', 'anon', 'authenticated', 'service_role', 'supabase_admin'].includes(
          grant.grantee,
        ) && grant.privilege === 'CONNECT',
    );
  if (!aclValid) mismatches.push('database-acl');
  if (!Array.isArray(observed.databaseSettings) || !Array.isArray(observed.extensions))
    mismatches.push('settings-or-extensions');
  if (
    observed.serverReady !== true ||
    Number(observed.sprint4bMigrationRows) !== 0 ||
    observed.financialReaderInstalled !== false
  )
    mismatches.push('pre-migration-state');
  if (mismatches.length)
    refuse(`live pre-migration target failed pinned checks: ${mismatches.join(', ')}`);
  return observed;
}

export function validateSprint4BC4TargetManifest(manifest) {
  const expected = APPROVED_SPRINT4B_C4_OBSERVATION;
  const checks = [
    manifest?.schemaVersion === 3,
    manifest?.manifestState === 'pre-4b-adjudicated-target',
    manifest?.adjudicationStatus === 'EXISTING_REHEARSAL_TARGET_INDEPENDENTLY_ADJUDICATED',
    manifest?.reviewerVerdict === 'EXISTING REHEARSAL TARGET ACCEPTED',
    manifest?.containerId === expected.containerId,
    manifest?.imageId === expected.imageId,
    manifest?.systemIdentifier === expected.systemIdentifier,
    manifest?.database === expected.database,
    Number(manifest?.databaseOid) === expected.databaseOid,
    manifest?.disposableMarker === expected.disposableMarker,
    Number(manifest?.ledgerCount) === expected.ledgerCount,
    manifest?.ledgerHead === expected.ledgerHead,
    manifest?.executorRole === expected.executorRole,
    manifest?.administrativeExecutor === expected.administrativeExecutor,
    manifest?.networkName === expected.networkName,
    manifest?.networkId === expected.networkId,
    manifest?.volumeName === expected.volumeName,
    manifest?.hbaSha256 === expected.hbaSha256,
    manifest?.identSha256 === expected.identSha256,
    manifest?.sourceManifestSha256 === expected.sourceManifestSha256,
  ];
  if (checks.some((valid) => !valid))
    refuse('C4 diagnostic target manifest is not the accepted exact rehearsal identity');
  return manifest;
}

/** Fixed read-only C4 catalog query. It has no caller-controlled SQL or target parameters. */
export function buildSprint4BC4RoleGraphObservationSql() {
  const expected = APPROVED_SPRINT4B_C4_OBSERVATION;
  const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
  const writerRole = q('rcss_resolution_writer');
  const identityGuard = `DO $sprint4b_c4_identity$
BEGIN
  IF (pg_catalog.pg_control_system()).system_identifier::text <> ${q(expected.systemIdentifier)}
     OR current_database() <> ${q(expected.database)}
     OR (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname=current_database()) <> ${expected.databaseOid}
     OR coalesce(pg_catalog.shobj_description((SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname=current_database()),'pg_database'),'') <> ${q(expected.disposableMarker)}
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations) <> ${expected.ledgerCount}
     OR (SELECT max(version)::text FROM supabase_migrations.schema_migrations) <> ${q(expected.ledgerHead)}
     OR session_user <> ${q(expected.administrativeExecutor)}
     OR current_user <> ${q(expected.administrativeExecutor)} THEN
    RAISE EXCEPTION 'sprint4b_c4_diagnostic_identity_mismatch';
  END IF;
END
$sprint4b_c4_identity$;`;
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='10s';
SET LOCAL lock_timeout='1s';
${identityGuard}
SELECT ${q(SPRINT4B_C4_ROLE_GRAPH_MARKER)}||jsonb_build_object(
  'systemIdentifier',(pg_catalog.pg_control_system()).system_identifier::text,
  'database',current_database(),
  'databaseOid',(SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname=current_database()),
  'disposableMarker',pg_catalog.shobj_description((SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname=current_database()),'pg_database'),
  'ledgerCount',(SELECT count(*) FROM supabase_migrations.schema_migrations),
  'ledgerHead',(SELECT max(version)::text FROM supabase_migrations.schema_migrations),
  'sessionUser',session_user,
  'currentUser',current_user,
  'writerRole',(SELECT jsonb_build_object('name',r.rolname,'login',r.rolcanlogin,'inherit',r.rolinherit,
    'superuser',r.rolsuper,'createDb',r.rolcreatedb,'createRole',r.rolcreaterole,
    'replication',r.rolreplication,'bypassRls',r.rolbypassrls)
    FROM pg_catalog.pg_roles r WHERE r.rolname=${writerRole}),
  'grantorRoles',(SELECT coalesce(jsonb_agg(jsonb_build_object('oid',r.oid,'name',r.rolname,'login',r.rolcanlogin,
    'inherit',r.rolinherit,'superuser',r.rolsuper,'createDb',r.rolcreatedb,
    'createRole',r.rolcreaterole,'replication',r.rolreplication,'bypassRls',r.rolbypassrls)
    ORDER BY r.rolname),'[]'::jsonb)
    FROM pg_catalog.pg_roles r WHERE r.rolname IN ('postgres','supabase_admin')),
  'bootstrapSuperuser',(SELECT r.rolname FROM pg_catalog.pg_roles r WHERE r.oid=10),
  'grantorAuthority',jsonb_build_object(
    'postgresHasSupabaseAdminUsage',pg_catalog.pg_has_role('postgres','supabase_admin','USAGE'),
    'postgresCanSetSupabaseAdmin',pg_catalog.pg_has_role('postgres','supabase_admin','SET'),
    'directMemberships',(SELECT coalesce(jsonb_agg(jsonb_build_object(
      'grantedRole',granted.rolname,'member',member_role.rolname,'grantor',grantor.rolname,
      'admin',m.admin_option,'inherit',m.inherit_option,'set',m.set_option)
      ORDER BY granted.rolname,member_role.rolname,grantor.rolname),'[]'::jsonb)
      FROM pg_catalog.pg_auth_members m
      JOIN pg_catalog.pg_roles granted ON granted.oid=m.roleid
      JOIN pg_catalog.pg_roles member_role ON member_role.oid=m.member
      JOIN pg_catalog.pg_roles grantor ON grantor.oid=m.grantor
      WHERE (granted.rolname='supabase_admin' AND member_role.rolname='postgres')
         OR (granted.rolname='postgres' AND member_role.rolname='supabase_admin'))),
  'memberships',(SELECT coalesce(jsonb_agg(jsonb_build_object(
      'grantedRole',granted.rolname,'member',member_role.rolname,'grantor',grantor.rolname,
      'admin',m.admin_option,'inherit',m.inherit_option,'set',m.set_option)
      ORDER BY granted.rolname,member_role.rolname,grantor.rolname,m.admin_option,m.inherit_option,m.set_option),'[]'::jsonb)
    FROM pg_catalog.pg_auth_members m
    JOIN pg_catalog.pg_roles granted ON granted.oid=m.roleid
    JOIN pg_catalog.pg_roles member_role ON member_role.oid=m.member
    JOIN pg_catalog.pg_roles grantor ON grantor.oid=m.grantor
    WHERE m.roleid=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=${writerRole})
       OR m.member=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=${writerRole})
       OR m.grantor=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=${writerRole})),
  'effectiveRoles',jsonb_build_object(
    'postgresCanSetWriter',pg_catalog.pg_has_role('postgres',${writerRole},'SET'),
    'postgresHasWriterUsage',pg_catalog.pg_has_role('postgres',${writerRole},'USAGE'),
    'rolesWithWriter',(SELECT coalesce(jsonb_agg(jsonb_build_object('role',r.rolname,
      'set',pg_catalog.pg_has_role(r.oid,${writerRole},'SET'),
      'usage',pg_catalog.pg_has_role(r.oid,${writerRole},'USAGE')) ORDER BY r.rolname),'[]'::jsonb)
      FROM pg_catalog.pg_roles r
      WHERE pg_catalog.pg_has_role(r.oid,${writerRole},'SET')
         OR pg_catalog.pg_has_role(r.oid,${writerRole},'USAGE')),
    'writerReachable',(SELECT coalesce(jsonb_agg(jsonb_build_object('role',r.rolname,
      'set',pg_catalog.pg_has_role(${writerRole},r.oid,'SET'),
      'usage',pg_catalog.pg_has_role(${writerRole},r.oid,'USAGE')) ORDER BY r.rolname),'[]'::jsonb)
      FROM pg_catalog.pg_roles r
      WHERE r.oid<>(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=${writerRole})
        AND (pg_catalog.pg_has_role(${writerRole},r.oid,'SET')
          OR pg_catalog.pg_has_role(${writerRole},r.oid,'USAGE')))),
  'c4MembershipPredicate',rcss_resolution.writer_membership_shape(
    (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=${writerRole})),
  'c1EffectivePrivilegeBoundary',rcss_resolution.resolution_boundary_intact(),
  'capabilityFunctions',(SELECT coalesce(jsonb_agg(jsonb_build_object(
      'signature',n.nspname||'.'||p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')',
      'owner',owner_role.rolname,'securityDefiner',p.prosecdef,'volatility',p.provolatile,
      'config',p.proconfig,'acl',p.proacl::text)
      ORDER BY n.nspname,p.proname),'[]'::jsonb)
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_catalog.pg_roles owner_role ON owner_role.oid=p.proowner
    WHERE (n.nspname='rcss_resolution' AND p.proname IN
      ('writer_membership_shape','resolution_boundary_intact','assert_writer_privilege_graph'))
      OR (n.nspname='private' AND p.proname IN
      ('assert_sprint13_3_capabilities','assert_closing_regime_capabilities'))),
  'finiteTimeoutSettings',(WITH requirements(role_name,setting_name) AS (VALUES
      ('authenticator','statement_timeout'),('authenticator','lock_timeout'),
      ('authenticated','statement_timeout'),('service_role','statement_timeout')),
    databases AS (SELECT oid,datname FROM pg_catalog.pg_database
      WHERE datallowconn AND NOT datistemplate)
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'database',db.datname,'databaseOid',db.oid,
      'role',req.role_name,'setting',req.setting_name,
      'roleConfig',role_row.rolconfig,
      'applicableCandidates',(SELECT coalesce(jsonb_agg(jsonb_build_object(
        'setting',candidate.cfg,'precedence',candidate.precedence)
        ORDER BY candidate.precedence,candidate.cfg),'[]'::jsonb)
        FROM (
          SELECT unnest(role_row.rolconfig) cfg,1 precedence
          UNION ALL
          SELECT unnest(drs.setconfig) cfg,
            CASE WHEN drs.setrole<>0 AND drs.setdatabase<>0 THEN 4
              WHEN drs.setrole<>0 THEN 3 WHEN drs.setdatabase<>0 THEN 2 ELSE 1 END precedence
          FROM pg_catalog.pg_db_role_setting drs
          WHERE drs.setrole IN (0,role_row.oid) AND drs.setdatabase IN (0,db.oid)
        ) candidate
        WHERE split_part(candidate.cfg,'=',1)=req.setting_name),
      'resolvedValue',(SELECT split_part(candidate.cfg,'=',2)
        FROM (
          SELECT unnest(role_row.rolconfig) cfg,1 precedence
          UNION ALL
          SELECT unnest(drs.setconfig) cfg,
            CASE WHEN drs.setrole<>0 AND drs.setdatabase<>0 THEN 4
              WHEN drs.setrole<>0 THEN 3 WHEN drs.setdatabase<>0 THEN 2 ELSE 1 END precedence
          FROM pg_catalog.pg_db_role_setting drs
          WHERE drs.setrole IN (0,role_row.oid) AND drs.setdatabase IN (0,db.oid)
        ) candidate
        WHERE split_part(candidate.cfg,'=',1)=req.setting_name
        ORDER BY candidate.precedence DESC LIMIT 1))
      ORDER BY db.datname,req.role_name,req.setting_name),'[]'::jsonb)
    FROM databases db CROSS JOIN requirements req
    JOIN pg_catalog.pg_roles role_row ON role_row.rolname=req.role_name),
  'sharedDependencies',(SELECT coalesce(jsonb_agg(jsonb_build_object(
      'database',db.datname,'databaseOid',dep.dbid,'classId',dep.classid,
      'objectId',dep.objid,'subId',dep.objsubid,'dependencyType',dep.deptype)
      ORDER BY db.datname,dep.classid,dep.objid,dep.objsubid),'[]'::jsonb)
    FROM pg_catalog.pg_shdepend dep
    LEFT JOIN pg_catalog.pg_database db ON db.oid=dep.dbid
    WHERE dep.refclassid='pg_catalog.pg_authid'::regclass
      AND dep.refobjid=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=${writerRole})),
  'databases',(SELECT coalesce(jsonb_agg(jsonb_build_object('name',db.datname,'databaseOid',db.oid,
      'allowConnections',db.datallowconn,'template',db.datistemplate,
      'writerDependencyCount',(SELECT count(*) FROM pg_catalog.pg_shdepend dep
        WHERE dep.dbid=db.oid AND dep.refclassid='pg_catalog.pg_authid'::regclass
          AND dep.refobjid=(SELECT oid FROM pg_catalog.pg_roles WHERE rolname=${writerRole})))
      ORDER BY db.datname),'[]'::jsonb) FROM pg_catalog.pg_database db),
  'sessions',(SELECT coalesce(jsonb_agg(jsonb_build_object('database',s.datname,'user',s.usename,
      'state',s.state,'backendType',s.backend_type,'applicationName',s.application_name,'count',s.session_count)
      ORDER BY s.datname,s.usename,s.backend_type,s.application_name),'[]'::jsonb)
    FROM (SELECT datname,usename,state,backend_type,application_name,count(*) AS session_count
      FROM pg_catalog.pg_stat_activity GROUP BY datname,usename,state,backend_type,application_name) s)
)::text;
${identityGuard}
ROLLBACK;`;
}

export function parseSprint4BC4RoleGraphObservation(output) {
  let observed = output;
  if (typeof output === 'string') {
    const rows = output
      .trim()
      .split(/\r?\n/u)
      .filter((line) => line.startsWith(SPRINT4B_C4_ROLE_GRAPH_MARKER));
    if (rows.length !== 1) refuse(`C4 role graph observation returned ${rows.length} result rows`);
    try {
      observed = JSON.parse(rows[0].slice(SPRINT4B_C4_ROLE_GRAPH_MARKER.length));
    } catch {
      refuse('C4 role graph observation returned malformed JSON');
    }
  }
  const expected = APPROVED_SPRINT4B_C4_OBSERVATION;
  const expectedTimeoutKeys = ['postgres', expected.sourceDatabase, expected.database]
    .flatMap((database) => [
      `${database}|authenticator|statement_timeout`,
      `${database}|authenticator|lock_timeout`,
      `${database}|authenticated|statement_timeout`,
      `${database}|service_role|statement_timeout`,
    ])
    .sort();
  const actualTimeoutKeys = Array.isArray(observed?.finiteTimeoutSettings)
    ? observed.finiteTimeoutSettings
        .map((setting) => `${setting.database}|${setting.role}|${setting.setting}`)
        .sort()
    : [];
  if (
    !observed ||
    typeof observed !== 'object' ||
    observed.systemIdentifier !== expected.systemIdentifier ||
    observed.database !== expected.database ||
    Number(observed.databaseOid) !== expected.databaseOid ||
    observed.disposableMarker !== expected.disposableMarker ||
    Number(observed.ledgerCount) !== expected.ledgerCount ||
    observed.ledgerHead !== expected.ledgerHead ||
    observed.sessionUser !== expected.administrativeExecutor ||
    observed.currentUser !== expected.administrativeExecutor
  )
    refuse('C4 observation identity/session schema is invalid');
  const role = observed.writerRole;
  if (
    !role ||
    role.name !== 'rcss_resolution_writer' ||
    ['login', 'inherit', 'superuser', 'createDb', 'createRole', 'replication', 'bypassRls'].some(
      (key) => typeof role[key] !== 'boolean',
    ) ||
    !Array.isArray(observed.grantorRoles) ||
    observed.grantorRoles.some(
      (grantor) =>
        !Number.isSafeInteger(Number(grantor.oid)) ||
        typeof grantor.name !== 'string' ||
        [
          'login',
          'inherit',
          'superuser',
          'createDb',
          'createRole',
          'replication',
          'bypassRls',
        ].some((key) => typeof grantor[key] !== 'boolean'),
    ) ||
    typeof observed.bootstrapSuperuser !== 'string' ||
    !observed.grantorAuthority ||
    typeof observed.grantorAuthority.postgresHasSupabaseAdminUsage !== 'boolean' ||
    typeof observed.grantorAuthority.postgresCanSetSupabaseAdmin !== 'boolean' ||
    !Array.isArray(observed.grantorAuthority.directMemberships) ||
    observed.grantorAuthority.directMemberships.some(
      (membership) =>
        typeof membership.grantedRole !== 'string' ||
        typeof membership.member !== 'string' ||
        typeof membership.grantor !== 'string' ||
        ['admin', 'inherit', 'set'].some((key) => typeof membership[key] !== 'boolean'),
    ) ||
    !Array.isArray(observed.memberships) ||
    observed.memberships.some(
      (row) =>
        typeof row.grantedRole !== 'string' ||
        typeof row.member !== 'string' ||
        typeof row.grantor !== 'string' ||
        ['admin', 'inherit', 'set'].some((key) => typeof row[key] !== 'boolean'),
    ) ||
    !observed.effectiveRoles ||
    typeof observed.effectiveRoles.postgresCanSetWriter !== 'boolean' ||
    typeof observed.effectiveRoles.postgresHasWriterUsage !== 'boolean' ||
    !Array.isArray(observed.effectiveRoles.rolesWithWriter) ||
    !Array.isArray(observed.effectiveRoles.writerReachable) ||
    typeof observed.c4MembershipPredicate !== 'boolean' ||
    typeof observed.c1EffectivePrivilegeBoundary !== 'boolean' ||
    !Array.isArray(observed.capabilityFunctions) ||
    !Array.isArray(observed.finiteTimeoutSettings) ||
    JSON.stringify(actualTimeoutKeys) !== JSON.stringify(expectedTimeoutKeys) ||
    observed.finiteTimeoutSettings.some(
      (setting) =>
        !['postgres', expected.sourceDatabase, expected.database].includes(setting.database) ||
        Number(setting.databaseOid) !==
          {
            postgres: 5,
            [expected.sourceDatabase]: expected.sourceDatabaseOid,
            [expected.database]: expected.databaseOid,
          }[setting.database] ||
        !['authenticator', 'authenticated', 'service_role'].includes(setting.role) ||
        !['statement_timeout', 'lock_timeout'].includes(setting.setting) ||
        (setting.roleConfig !== null && !Array.isArray(setting.roleConfig)) ||
        (setting.resolvedValue !== null && typeof setting.resolvedValue !== 'string') ||
        !Array.isArray(setting.applicableCandidates),
    ) ||
    !Array.isArray(observed.sharedDependencies) ||
    !Array.isArray(observed.databases) ||
    !Array.isArray(observed.sessions)
  )
    refuse('C4 observation result schema is invalid');
  return observed;
}

export function executeSprint4BC4RoleGraphObservation(manifest, { execFile = execFileSync } = {}) {
  validateSprint4BC4TargetManifest(manifest);
  const expected = APPROVED_SPRINT4B_C4_OBSERVATION;
  const sql = buildSprint4BC4RoleGraphObservationSql();
  let rawOutput;
  try {
    rawOutput = execFile(
      'docker',
      [
        'exec',
        '--user',
        expected.administrativeExecutor,
        '-i',
        expected.containerId,
        'psql',
        '--no-psqlrc',
        '--quiet',
        '--tuples-only',
        '--no-align',
        '--set',
        'ON_ERROR_STOP=1',
        '--username',
        expected.administrativeExecutor,
        '--dbname',
        expected.database,
      ],
      { input: sql, encoding: 'utf8', timeout: 15_000, stdio: ['pipe', 'pipe', 'pipe'] },
    );
  } catch (error) {
    refuse(`fixed administrative C4 read-only query failed (${error.message})`);
  }
  return parseSprint4BC4RoleGraphObservation(rawOutput);
}

/** Fixed read-only evaluation of each guard in the reviewed C4/timeout preflight. */
export function buildSprint4BC4PreconditionDiagnosticSql() {
  const expected = APPROVED_SPRINT4B_C4_OBSERVATION;
  const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
  const identityGuard = `DO $sprint4b_c4_precondition_identity$
BEGIN
  IF (pg_catalog.pg_control_system()).system_identifier::text <> ${q(expected.systemIdentifier)}
     OR current_database() <> ${q(expected.database)}
     OR (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname=current_database()) <> ${expected.databaseOid}
     OR coalesce(pg_catalog.shobj_description(${expected.databaseOid},'pg_database'),'') <> ${q(expected.disposableMarker)}
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations) <> ${expected.ledgerCount}
     OR (SELECT max(version)::text FROM supabase_migrations.schema_migrations) <> ${q(expected.ledgerHead)}
     OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261107010000') THEN
    RAISE EXCEPTION 'sprint4b_c4_precondition_diagnostic_identity_mismatch';
  END IF;
END
$sprint4b_c4_precondition_identity$;`;
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='10s';
SET LOCAL lock_timeout='1s';
${identityGuard}
WITH ids AS (
  SELECT (SELECT oid FROM pg_catalog.pg_roles WHERE rolname='rcss_resolution_writer') writer_oid,
         (SELECT oid FROM pg_catalog.pg_roles WHERE rolname='service_role') service_oid
), role_rows AS (
  SELECT r.rolname,r.rolcanlogin,r.rolinherit,r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolreplication,r.rolbypassrls
  FROM pg_catalog.pg_roles r CROSS JOIN ids WHERE r.oid=ids.writer_oid
), membership_rows AS (
  SELECT granted.rolname granted_role,member_role.rolname member,grantor.rolname grantor,
         m.admin_option,m.inherit_option,m.set_option
  FROM pg_catalog.pg_auth_members m
  JOIN pg_catalog.pg_roles granted ON granted.oid=m.roleid
  JOIN pg_catalog.pg_roles member_role ON member_role.oid=m.member
  JOIN pg_catalog.pg_roles grantor ON grantor.oid=m.grantor
  CROSS JOIN ids
  WHERE m.roleid=ids.writer_oid OR m.member=ids.writer_oid OR m.grantor=ids.writer_oid
), service_role_config AS (
  SELECT coalesce(r.rolconfig,ARRAY[]::text[]) role_config
  FROM pg_catalog.pg_roles r CROSS JOIN ids WHERE r.oid=ids.service_oid
), database_timeout_configs AS (
  SELECT drs.setrole,drs.setdatabase,db.datname,unnest(drs.setconfig) config
  FROM pg_catalog.pg_db_role_setting drs
  LEFT JOIN pg_catalog.pg_database db ON db.oid=drs.setdatabase
  CROSS JOIN ids
  WHERE drs.setrole IN (0,ids.service_oid)
    AND (drs.setdatabase=0 OR drs.setdatabase IN (SELECT oid FROM pg_catalog.pg_database
      WHERE datname IN ('postgres',${q(expected.sourceDatabase)},${q(expected.database)})))
), check_rows AS (
  SELECT jsonb_build_array(
    jsonb_build_object('predicate','execution_identity','expected',jsonb_build_object('session_user','supabase_admin','current_user','supabase_admin'),
      'actual',jsonb_build_object('session_user',session_user,'current_user',current_user),
      'pass',session_user='supabase_admin' AND current_user='supabase_admin'),
    jsonb_build_object('predicate','supabase_admin_superuser','expected',true,
      'actual',(SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname='supabase_admin'),
      'pass',coalesce((SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname='supabase_admin'),false)),
    jsonb_build_object('predicate','system_identifier','expected',${q(expected.systemIdentifier)},
      'actual',(pg_catalog.pg_control_system()).system_identifier::text,
      'pass',(pg_catalog.pg_control_system()).system_identifier::text=${q(expected.systemIdentifier)}),
    jsonb_build_object('predicate','target_database','expected',${q(expected.database)},'actual',current_database(),
      'pass',current_database()=${q(expected.database)}),
    jsonb_build_object('predicate','target_oid','expected',${expected.databaseOid},
      'actual',(SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname=current_database()),
      'pass',(SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname=current_database())=${expected.databaseOid}),
    jsonb_build_object('predicate','protected_source_database_identity','expected',jsonb_build_object('database',${q(expected.sourceDatabase)},'oid',${expected.sourceDatabaseOid}),
      'actual',(SELECT jsonb_build_object('database',d.datname,'oid',d.oid) FROM pg_catalog.pg_database d WHERE d.oid=${expected.sourceDatabaseOid}),
      'pass',EXISTS(SELECT 1 FROM pg_catalog.pg_database d WHERE d.oid=${expected.sourceDatabaseOid} AND d.datname=${q(expected.sourceDatabase)})),
    jsonb_build_object('predicate','disposable_marker','expected',${q(expected.disposableMarker)},
      'actual',pg_catalog.shobj_description(${expected.databaseOid},'pg_database'),
      'pass',pg_catalog.shobj_description(${expected.databaseOid},'pg_database')=${q(expected.disposableMarker)}),
    jsonb_build_object('predicate','ledger_count','expected',${expected.ledgerCount},'actual',(SELECT count(*) FROM supabase_migrations.schema_migrations),
      'pass',(SELECT count(*) FROM supabase_migrations.schema_migrations)=${expected.ledgerCount}),
    jsonb_build_object('predicate','ledger_head','expected',${q(expected.ledgerHead)},'actual',(SELECT max(version)::text FROM supabase_migrations.schema_migrations),
      'pass',(SELECT max(version)::text FROM supabase_migrations.schema_migrations)=${q(expected.ledgerHead)}),
    jsonb_build_object('predicate','4b_migration_absent','expected',true,
      'actual',NOT EXISTS(SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261107010000'),
      'pass',NOT EXISTS(SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261107010000')),
    jsonb_build_object('predicate','writer_role_attributes','expected',jsonb_build_object('login',false,'inherit',true,'superuser',false,'createdb',false,'createrole',false,'replication',false,'bypassrls',false),
      'actual',(SELECT to_jsonb(role_rows) FROM role_rows),
      'pass',EXISTS(SELECT 1 FROM role_rows WHERE NOT rolcanlogin AND rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)),
    jsonb_build_object('predicate','writer_membership_row_count','expected',1,
      'actual',(SELECT count(*) FROM membership_rows),'pass',(SELECT count(*) FROM membership_rows)=1),
    jsonb_build_object('predicate','writer_membership_expected_row','expected',jsonb_build_object('granted_role','rcss_resolution_writer','member','postgres','grantor','supabase_admin','admin',true,'inherit',false,'set',true),
      'actual',(SELECT to_jsonb(membership_rows) FROM membership_rows WHERE granted_role='rcss_resolution_writer' AND member='postgres' AND grantor='supabase_admin' AND admin_option AND NOT inherit_option AND set_option),
      'pass',EXISTS(SELECT 1 FROM membership_rows WHERE granted_role='rcss_resolution_writer' AND member='postgres' AND grantor='supabase_admin' AND admin_option AND NOT inherit_option AND set_option)),
    jsonb_build_object('predicate','service_role_rolconfig_timeout_absent','expected',true,
      'actual',(SELECT role_config FROM service_role_config),
      'pass',NOT EXISTS(SELECT 1 FROM service_role_config sc CROSS JOIN LATERAL unnest(sc.role_config) cfg WHERE split_part(cfg,'=',1)='statement_timeout'),
      'matching',(SELECT coalesce(jsonb_agg(cfg),'[]'::jsonb) FROM service_role_config sc CROSS JOIN LATERAL unnest(sc.role_config) cfg WHERE split_part(cfg,'=',1)='statement_timeout')),
    jsonb_build_object('predicate','service_role_applicable_timeout_absent','expected',true,
      'actual',(SELECT coalesce(jsonb_agg(jsonb_build_object('database',datname,'setting',config,'setrole',setrole,'setdatabase',setdatabase) ORDER BY datname,setdatabase),'[]'::jsonb) FROM database_timeout_configs WHERE split_part(config,'=',1)='statement_timeout'),
      'pass',NOT EXISTS(SELECT 1 FROM database_timeout_configs WHERE split_part(config,'=',1)='statement_timeout'))
  ) checks
)
SELECT ${q(SPRINT4B_C4_PREFLIGHT_DIAGNOSTIC_MARKER)}||jsonb_build_object(
  'systemIdentifier',(pg_catalog.pg_control_system()).system_identifier::text,
  'database',current_database(),
  'databaseOid',(SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname=current_database()),
  'sessionUser',session_user,'currentUser',current_user,
  'checks',check_rows.checks,
  'failedPredicates',(SELECT coalesce(jsonb_agg(x->>'predicate' ORDER BY x->>'predicate'),'[]'::jsonb) FROM jsonb_array_elements(check_rows.checks) x WHERE x->>'pass'<>'true')
)::text FROM check_rows;
${identityGuard}
ROLLBACK;`;
}

const SPRINT4B_C4_PREFLIGHT_PREDICATES = Object.freeze([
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
]);

export function parseSprint4BC4PreconditionDiagnostic(output) {
  const rows = String(output ?? '')
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(SPRINT4B_C4_PREFLIGHT_DIAGNOSTIC_MARKER));
  if (rows.length !== 1) refuse(`C4 precondition diagnostic returned ${rows.length} result rows`);
  let observed;
  try {
    observed = JSON.parse(rows[0].slice(SPRINT4B_C4_PREFLIGHT_DIAGNOSTIC_MARKER.length));
  } catch {
    refuse('C4 precondition diagnostic returned malformed JSON');
  }
  const expected = APPROVED_SPRINT4B_C4_OBSERVATION;
  const checks = observed?.checks;
  if (
    observed?.systemIdentifier !== expected.systemIdentifier ||
    observed?.database !== expected.database ||
    Number(observed?.databaseOid) !== expected.databaseOid ||
    !Array.isArray(checks) ||
    JSON.stringify(checks.map((check) => check.predicate).sort()) !==
      JSON.stringify([...SPRINT4B_C4_PREFLIGHT_PREDICATES].sort()) ||
    checks.some(
      (check) => typeof check.pass !== 'boolean' || typeof check.predicate !== 'string',
    ) ||
    !Array.isArray(observed.failedPredicates) ||
    JSON.stringify([...observed.failedPredicates].sort()) !==
      JSON.stringify(
        checks
          .filter((check) => !check.pass)
          .map((check) => check.predicate)
          .sort(),
      )
  )
    refuse('C4 precondition diagnostic result schema or identity is invalid');
  return observed;
}

export function executeSprint4BC4PreconditionDiagnostic(
  manifest,
  { execFile = execFileSync } = {},
) {
  validateSprint4BC4TargetManifest(manifest);
  const expected = APPROVED_SPRINT4B_C4_OBSERVATION;
  try {
    const raw = execFile(
      'docker',
      [
        'exec',
        '--user',
        'postgres',
        '-i',
        expected.containerId,
        'psql',
        '--no-psqlrc',
        '--quiet',
        '--tuples-only',
        '--no-align',
        '--set',
        'ON_ERROR_STOP=1',
        '--username',
        'supabase_admin',
        '--dbname',
        expected.database,
      ],
      {
        input: buildSprint4BC4PreconditionDiagnosticSql(),
        encoding: 'utf8',
        timeout: 15_000,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    return parseSprint4BC4PreconditionDiagnostic(raw);
  } catch (error) {
    refuse(`fixed C4 precondition diagnostic failed (${error.message})`);
  }
}

function readApprovedExternalManifest(path, expectedSha256, label) {
  if (!isAbsolute(path) || !existsSync(path)) refuse(`${label} path is absent or not absolute`);
  const canonicalPath = resolve(path);
  const stat = lstatSync(canonicalPath);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    realpathSync(canonicalPath) !== canonicalPath
  )
    refuse(`${label} must be an owner-only regular file without symlinks`);
  const bytes = readFileSync(canonicalPath);
  if (createHash('sha256').update(bytes).digest('hex') !== expectedSha256)
    refuse(`${label} SHA-256 differs from the accepted evidence`);
  return {
    path: canonicalPath,
    sha256: expectedSha256,
    bytes,
    value: JSON.parse(bytes.toString('utf8')),
  };
}

function validateOwnerOnlyExternalOutput(path) {
  if (!isAbsolute(path)) refuse('C4 evidence output path must be absolute');
  const canonicalPath = resolve(path);
  const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const relativePath = relative(repositoryRoot, canonicalPath);
  if (relativePath === '' || (!relativePath.startsWith(`..${sep}`) && relativePath !== '..'))
    refuse('C4 evidence must be stored outside the repository');
  if (existsSync(canonicalPath)) refuse('C4 evidence output already exists');
  const directory = dirname(canonicalPath);
  if (realpathSync(directory) !== directory || (statSync(directory).mode & 0o077) !== 0)
    refuse('C4 evidence directory must be canonical and owner-only');
  return canonicalPath;
}

export function observeSprint4BC4RoleGraph({
  sourceManifestPath,
  targetManifestPath,
  evidenceOutputPath,
  execFile = execFileSync,
  preflight = observeSprint4BPreMigrationTarget,
} = {}) {
  const expected = APPROVED_SPRINT4B_C4_OBSERVATION;
  const sourceManifest = readApprovedExternalManifest(
    sourceManifestPath,
    expected.sourceManifestSha256,
    'accepted source identity manifest',
  );
  const targetManifest = readApprovedExternalManifest(
    targetManifestPath,
    expected.targetManifestSha256,
    'accepted adjudicated rehearsal manifest',
  );
  validateSprint4BC4TargetManifest(targetManifest.value);
  const destination = validateOwnerOnlyExternalOutput(evidenceOutputPath);
  const liveIdentity = preflight(sourceManifest.path);
  if (
    liveIdentity.source.observed.database !== expected.sourceDatabase ||
    Number(liveIdentity.source.observed.databaseOid) !== expected.sourceDatabaseOid ||
    liveIdentity.observed.database !== expected.database ||
    Number(liveIdentity.observed.databaseOid) !== expected.databaseOid ||
    liveIdentity.observed.disposableMarker !== expected.disposableMarker ||
    Number(liveIdentity.observed.ledgerCount) !== expected.ledgerCount ||
    liveIdentity.observed.ledgerHead !== expected.ledgerHead ||
    liveIdentity.observed.sprint4bMigrationRows !== 0 ||
    liveIdentity.observed.financialReaderInstalled !== false
  )
    refuse('trusted read-only preflight did not confirm the approved source and rehearsal state');

  const sql = buildSprint4BC4RoleGraphObservationSql();
  const observation = executeSprint4BC4RoleGraphObservation(targetManifest.value, { execFile });
  const record = {
    kind: 'sprint4b-c4-role-graph-readonly-observation-v1',
    observedAt: new Date().toISOString(),
    sourceManifestSha256: sourceManifest.sha256,
    targetManifestSha256: targetManifest.sha256,
    targetIdentityPreflight: {
      containerId: expected.containerId,
      imageId: expected.imageId,
      systemIdentifier: expected.systemIdentifier,
      sourceDatabase: expected.sourceDatabase,
      sourceDatabaseOid: expected.sourceDatabaseOid,
      database: expected.database,
      databaseOid: expected.databaseOid,
      disposableMarker: expected.disposableMarker,
      ledgerCount: expected.ledgerCount,
      ledgerHead: expected.ledgerHead,
    },
    querySha256: createHash('sha256').update(sql, 'utf8').digest('hex'),
    observation,
    databaseMutationsExecuted: false,
  };
  const bytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`, 'utf8');
  writeFileSync(destination, bytes, { flag: 'wx', mode: 0o600 });
  return {
    evidencePath: destination,
    evidenceSha256: createHash('sha256').update(bytes).digest('hex'),
    record,
  };
}

export function observeSprint4BC4Preconditions({
  sourceManifestPath,
  targetManifestPath,
  evidenceOutputPath,
  execFile = execFileSync,
  preflight = observeSprint4BPreMigrationTarget,
} = {}) {
  const expected = APPROVED_SPRINT4B_C4_OBSERVATION;
  const sourceManifest = readApprovedExternalManifest(
    sourceManifestPath,
    expected.sourceManifestSha256,
    'accepted source identity manifest',
  );
  const targetManifest = readApprovedExternalManifest(
    targetManifestPath,
    expected.targetManifestSha256,
    'accepted adjudicated rehearsal manifest',
  );
  validateSprint4BC4TargetManifest(targetManifest.value);
  const destination = validateOwnerOnlyExternalOutput(evidenceOutputPath);
  const live = preflight(sourceManifest.path);
  if (
    live.source.observed.database !== expected.sourceDatabase ||
    Number(live.source.observed.databaseOid) !== expected.sourceDatabaseOid ||
    live.observed.database !== expected.database ||
    Number(live.observed.databaseOid) !== expected.databaseOid ||
    live.observed.disposableMarker !== expected.disposableMarker ||
    Number(live.observed.ledgerCount) !== expected.ledgerCount ||
    live.observed.ledgerHead !== expected.ledgerHead ||
    live.observed.sprint4bMigrationRows !== 0 ||
    live.observed.financialReaderInstalled !== false
  )
    refuse('trusted observer did not confirm both database identities and the unmigrated target');
  const sql = buildSprint4BC4PreconditionDiagnosticSql();
  const observation = executeSprint4BC4PreconditionDiagnostic(targetManifest.value, { execFile });
  const record = {
    kind: 'sprint4b-c4-precondition-readonly-diagnostic-v1',
    observedAt: new Date().toISOString(),
    sourceManifestSha256: sourceManifest.sha256,
    targetManifestSha256: targetManifest.sha256,
    querySha256: createHash('sha256').update(sql, 'utf8').digest('hex'),
    targetIdentityPreflight: {
      containerId: expected.containerId,
      imageId: expected.imageId,
      systemIdentifier: expected.systemIdentifier,
      sourceDatabase: expected.sourceDatabase,
      sourceDatabaseOid: expected.sourceDatabaseOid,
      sourceLedgerCount: live.source.observed.ledgerCount,
      sourceLedgerHead: live.source.observed.ledgerHead,
      database: expected.database,
      databaseOid: expected.databaseOid,
      disposableMarker: expected.disposableMarker,
      ledgerCount: expected.ledgerCount,
      ledgerHead: expected.ledgerHead,
      migrationRows: live.observed.sprint4bMigrationRows,
      financialReaderInstalled: live.observed.financialReaderInstalled,
    },
    observation,
    databaseMutationsExecuted: false,
  };
  const bytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`, 'utf8');
  writeFileSync(destination, bytes, { flag: 'wx', mode: 0o600 });
  return {
    evidencePath: destination,
    evidenceSha256: createHash('sha256').update(bytes).digest('hex'),
    record,
  };
}

/** Observe the recorded target through the trusted baseline observer and a pinned read-only executor session. */
export function observeSprint4BPreMigrationTarget(
  sourceManifestPath,
  { readFile = readFileSync, execFile = execFileSync } = {},
) {
  const source = observeSprint4TargetInContainer(sourceManifestPath, {
    readFile,
    execFile,
    category: APPROVED_TEST_CATEGORY,
    additionalDatabaseNames: [APPROVED_SPRINT4B_REHEARSAL_DATABASE],
  });
  const sql = buildSprint4BPreMigrationTargetObservationSql();
  const output = execFile(
    'docker',
    [
      'exec',
      '--user',
      source.manifest.executorRole,
      '-i',
      source.manifest.containerId,
      'psql',
      '--no-psqlrc',
      '--quiet',
      '--tuples-only',
      '--no-align',
      '--set',
      'ON_ERROR_STOP=1',
      '--username',
      source.manifest.executorRole,
      '--dbname',
      APPROVED_SPRINT4B_REHEARSAL_DATABASE,
    ],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 15_000 },
  );
  const observed = parseSprint4BPreMigrationTargetObservation(output);
  return { source, observed, sql };
}

export function buildSprint4BSourceStateObservationSql(manifest) {
  requirePinnedManifest(manifest);
  if (manifest.allowedTestCategories[0] !== APPROVED_TEST_CATEGORY)
    refuse('source template observation requires the pinned ledger-185 observer category');
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='10s';
SET LOCAL lock_timeout='1s';
LOCK TABLE supabase_migrations.schema_migrations IN ACCESS SHARE MODE;
${identityAssertionSql(manifest)}
SELECT '${SPRINT4B_SOURCE_OBSERVATION_MARKER}' || jsonb_build_object(
  'systemIdentifier',(pg_control_system()).system_identifier::text,
  'sourceDatabase',current_database(),
  'sourceOid',(SELECT oid FROM pg_database WHERE datname=current_database()),
  'sourceComment',shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database'),
  'rehearsalTargetExists',EXISTS(SELECT 1 FROM pg_database WHERE datname='luna_s4_independent_ledger185_4b_rehearsal1'),
  'serverReady',NOT pg_is_in_recovery(),
  'ledgerCount',(SELECT count(*) FROM supabase_migrations.schema_migrations),
  'ledgerHead',(SELECT max(version)::text FROM supabase_migrations.schema_migrations),
  'databaseIsTemplate',(SELECT datistemplate FROM pg_database WHERE datname=current_database()),
  'databaseSizeBytes',pg_database_size(current_database()),
  'executorExists',EXISTS(SELECT 1 FROM pg_roles WHERE rolname='luna_s4_test_executor'),
  'executorCanConnect',has_database_privilege('luna_s4_test_executor',current_database(),'CONNECT'),
  'financialCapabilityDefinition',(SELECT pg_catalog.pg_get_functiondef(p.oid)
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='private' AND p.proname='assert_sprint13_2a_capabilities'
     AND pg_catalog.pg_get_function_identity_arguments(p.oid)=''),
  'databaseSettings',(SELECT coalesce(jsonb_agg(jsonb_build_object('role',CASE WHEN s.setrole=0 THEN NULL ELSE r.rolname END,'name',split_part(x.setting,'=',1),'value',substr(x.setting,position('=' in x.setting)+1)) ORDER BY s.setrole,x.setting),'[]'::jsonb) FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid=s.setrole CROSS JOIN LATERAL unnest(s.setconfig) x(setting) WHERE s.setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database())),
  'extensions',(SELECT coalesce(jsonb_agg(extname ORDER BY extname),'[]'::jsonb) FROM pg_extension)
)::text;
${identityAssertionSql(manifest)}
ROLLBACK;`;
}

export function parseSprint4BSourceStateObservation(output, manifest) {
  requirePinnedManifest(manifest);
  const rows = String(output ?? '')
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(SPRINT4B_SOURCE_OBSERVATION_MARKER));
  if (rows.length !== 1) refuse(`source state observation returned ${rows.length} result rows`);
  let observed;
  try {
    observed = JSON.parse(rows[0].slice(SPRINT4B_SOURCE_OBSERVATION_MARKER.length));
  } catch {
    refuse('source state observation returned invalid JSON');
  }
  if (
    observed.systemIdentifier !== manifest.systemIdentifier ||
    observed.sourceDatabase !== manifest.database ||
    Number(observed.sourceOid) !== manifest.databaseOid ||
    observed.sourceComment !== manifest.disposableMarker ||
    observed.rehearsalTargetExists !== true ||
    observed.serverReady !== true ||
    Number(observed.ledgerCount) !== manifest.ledgerCount ||
    observed.ledgerHead !== manifest.ledgerHead ||
    observed.databaseIsTemplate !== false ||
    !Number.isSafeInteger(Number(observed.databaseSizeBytes)) ||
    Number(observed.databaseSizeBytes) <= 0 ||
    observed.executorExists !== true ||
    observed.executorCanConnect !== true ||
    typeof observed.financialCapabilityDefinition !== 'string' ||
    !Array.isArray(observed.databaseSettings) ||
    !Array.isArray(observed.extensions)
  )
    refuse('read-only source state differs from the pinned ledger-185 baseline');
  const capabilityDigest = createHash('sha256')
    .update(observed.financialCapabilityDefinition, 'utf8')
    .digest('hex');
  return {
    ...observed,
    sourceOid: Number(observed.sourceOid),
    databaseSizeBytes: Number(observed.databaseSizeBytes),
    financialCapabilityDigest: capabilityDigest,
  };
}

export function observeSprint4BSourceState(
  manifestPath,
  { readFile = readFileSync, execFile = execFileSync } = {},
) {
  const { manifest, observed: trusted } = observeSprint4TargetInContainer(manifestPath, {
    readFile,
    execFile,
    category: APPROVED_TEST_CATEGORY,
  });
  const sql = buildSprint4BSourceStateObservationSql(manifest);
  const output = execFile(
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
  const observed = parseSprint4BSourceStateObservation(output, manifest);
  if (
    observed.systemIdentifier !== trusted.systemIdentifier ||
    observed.sourceDatabase !== trusted.database ||
    Number(observed.sourceOid) !== Number(trusted.databaseOid) ||
    observed.sourceComment !== trusted.disposableMarker ||
    Number(observed.ledgerCount) !== Number(trusted.ledgerCount) ||
    observed.ledgerHead !== trusted.ledgerHead
  )
    refuse('same-session source state differs from the accepted trusted identity observer');
  return { manifest, trusted, observed, sql };
}

export function observeSprint4CapabilityDigest(
  manifestPath,
  { readFile = readFileSync, execFile = execFileSync } = {},
) {
  const manifest = parseManifest(manifestPath, readFile);
  requirePinnedManifest(manifest);
  inspectContainer(manifest, execFile);
  inspectNetwork(manifest, execFile);
  inspectAuthentication(manifest, execFile);
  inspectImage(manifest, execFile);
  const marker = 'RCSS_S4_CAPABILITY_DIGEST:';
  const sql = `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='5s';
SET LOCAL lock_timeout='1s';
LOCK TABLE supabase_migrations.schema_migrations IN ACCESS SHARE MODE;
${identityAssertionSql(manifest)}
SELECT '${marker}' || jsonb_build_object(
  'signature','private.assert_sprint13_2a_capabilities()',
  'definition',pg_catalog.pg_get_functiondef(p.oid)
)::text
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='private'
  AND p.proname='assert_sprint13_2a_capabilities'
  AND pg_catalog.pg_get_function_identity_arguments(p.oid)='';
${identityAssertionSql(manifest)}
ROLLBACK;`;
  const output = execFile(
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
    {
      input: sql,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 15_000,
    },
  );
  const rows = output
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(marker));
  if (rows.length !== 1) refuse(`capability digest query returned ${rows.length} result rows`);
  let proof;
  try {
    proof = JSON.parse(rows[0].slice(marker.length));
  } catch {
    refuse('capability digest query returned invalid JSON');
  }
  if (
    proof?.signature !== 'private.assert_sprint13_2a_capabilities()' ||
    typeof proof.definition !== 'string' ||
    !proof.definition.startsWith(
      'CREATE OR REPLACE FUNCTION private.assert_sprint13_2a_capabilities()',
    )
  )
    refuse('capability definition result does not match the accepted function signature');
  const fingerprint = createHash('sha256').update(proof.definition, 'utf8').digest('hex');
  return {
    signature: proof.signature,
    fingerprint,
    target: {
      containerId: manifest.containerId,
      imageId: manifest.imageId,
      imageDigest: manifest.imageDigest,
      systemIdentifier: manifest.systemIdentifier,
      database: manifest.database,
      databaseOid: manifest.databaseOid,
      ledgerCount: manifest.ledgerCount,
      ledgerHead: manifest.ledgerHead,
      executorRole: manifest.executorRole,
      disposableMarker: manifest.disposableMarker,
    },
    isolation: 'repeatable-read-read-only',
    identityChecks: 'before-and-after-query-in-same-session',
    digestConvention:
      'SHA-256 of UTF-8 pg_get_functiondef text (equivalent to extensions.digest(text, sha256))',
  };
}

export function requireSprint4TargetInContainer(containerId, manifestPath, category, dependencies) {
  if (containerId !== APPROVED_SPRINT4_TARGET.containerId)
    refuse('runner container ID is not the pinned full ID');
  const { manifest, observed } = observeSprint4TargetInContainer(manifestPath, dependencies);
  if (containerId !== manifest.containerId) refuse('runner container ID is not the pinned full ID');
  return {
    ...verifySprint4TargetIdentity(manifest, observed, category),
    manifest,
    transport: 'docker-exec',
  };
}

const trustedBatches = new WeakSet();
function createBatch(sql, kind) {
  const batch = Object.freeze({ kind, sql });
  trustedBatches.add(batch);
  return batch;
}

function uuid(value, field) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value ?? '')
  )
    refuse(`${field} is not a UUID`);
  return value;
}

export function buildOffSessionConcurrencyBatch(envelope) {
  const expectedEnvelopeKeys = [
    'envelopeVersion',
    'operationId',
    'operationType',
    'payloadVersion',
    'shopId',
    'actorId',
    'actorMembershipId',
    'deviceId',
    'localSequence',
    'shopSessionId',
    'clientCreatedAt',
    'timezone',
    'dependencyIds',
    'payload',
  ].sort();
  const expectedPayloadKeys = [
    'expenseId',
    'categoryCode',
    'description',
    'amountCents',
    'paymentSource',
  ].sort();
  if (
    JSON.stringify(Object.keys(envelope ?? {}).sort()) !== JSON.stringify(expectedEnvelopeKeys) ||
    JSON.stringify(Object.keys(envelope?.payload ?? {}).sort()) !==
      JSON.stringify(expectedPayloadKeys) ||
    envelope?.operationType !== 'owner.expense.record_off_session' ||
    envelope?.envelopeVersion !== 1 ||
    envelope?.payloadVersion !== 1 ||
    envelope?.shopSessionId !== null ||
    envelope?.dependencyIds?.length !== 0 ||
    envelope?.payload?.paymentSource !== 'non_till' ||
    envelope?.payload?.categoryCode !== 'utilities' ||
    envelope?.payload?.description !== 'Concurrent duplicate fixture' ||
    envelope?.payload?.amountCents !== '76543' ||
    envelope?.timezone !== 'Africa/Johannesburg' ||
    !Number.isSafeInteger(envelope?.localSequence) ||
    envelope.localSequence <= 0 ||
    !Number.isFinite(Date.parse(envelope?.clientCreatedAt ?? ''))
  )
    refuse('concurrency request is outside the approved off-session operation template');
  const actor = uuid(envelope.actorId, 'actor ID');
  uuid(envelope.shopId, 'shop ID');
  uuid(envelope.actorMembershipId, 'membership ID');
  uuid(envelope.deviceId, 'device ID');
  uuid(envelope.payload.expenseId, 'expense ID');
  uuid(envelope.operationId, 'operation ID');
  const encoded = JSON.stringify(envelope);
  const claims = JSON.stringify({ sub: actor, role: 'authenticated', aud: 'authenticated' });
  const sql = `SET ROLE authenticated;\nSELECT set_config('request.jwt.claim.sub',${quoteLiteral(actor)},true);\nSELECT set_config('request.jwt.claims',${quoteLiteral(claims)},true);\nSELECT '${SPRINT4_OPERATION_RESULT_MARKER}' || jsonb_build_object('state',r->>'state','replayed',(r->>'replayed')::boolean,'operationId',r->>'operationId','businessDate',r->>'businessDate','recordedAt',r->>'recordedAt')::text FROM (SELECT public.owner_record_off_session_expense_v1(${quoteLiteral(encoded)}::jsonb) r) result;\nRESET ROLE;`;
  return createBatch(sql, 'off-session-expense-concurrency');
}

export function assertSprint4SqlSafety(sql) {
  const normalized = sql
    .replace(/--[^\n]*/gu, ' ')
    .replace(/\/\*[\s\S]*?\*\//gu, ' ')
    .toLowerCase();
  const functionCalls = [...normalized.matchAll(/\b([a-z_][a-z0-9_.]*)\s*\(/gu)].map(
    (match) => match[1],
  );
  const approvedFunctions = new Set([
    'from',
    'set_config',
    'jsonb_build_object',
    'public.owner_record_off_session_expense_v1',
  ]);
  if (functionCalls.some((name) => !approvedFunctions.has(name)))
    refuse('SQL invokes a function outside the approved Sprint 4 operation template');
  const bad = [
    /(?:^|\n)\s*\\[a-z]/iu,
    /^\s*do\b/imu,
    /\b(?:create|alter|drop)\b/u,
    /\b(?:grant|revoke)\b/u,
    /\bexecute\b/u,
    /\bset\s+session\s+authorization\b/u,
    /\bset\s+role\s+(?!authenticated\b)/u,
    /\bset_config\s*\(\s*['"](?:role|session_authorization|search_path)['"]/u,
    /\b(?:insert|update|delete|merge|truncate)\b/u,
    /\bnet\.http_[a-z0-9_]*\s*\(/u,
    /\b(?:pg_reload_conf|pg_terminate_backend|pg_read_file|pg_write_file|pg_read_binary_file)\s*\(/u,
    /\bcopy\b[\s\S]*?\bprogram\b/u,
    /\b(?:dblink(?:_[a-z0-9]+)?|postgres_fdw|oracle_fdw|mysql_fdw|pg_terminate_backend)\b/u,
    /\b(?:reset\s+(?!role\b)|restore|dropdb|createdb)\b/u,
    /\b(?:pg_catalog\.)?set_config\s*\(\s*['"](?:role|session_authorization)['"]/u,
  ];
  if (bad.some((pattern) => pattern.test(normalized)))
    refuse('SQL failed the defense-in-depth safety scan');
}

export function guardSprint4Sql(target, batch, transactionPolicy = 'commit') {
  verifySprint4TargetIdentity(target.manifest, target, APPROVED_TEST_CATEGORY);
  if (!trustedBatches.has(batch) || batch.kind !== 'off-session-expense-concurrency')
    refuse('SQL must come from an approved Sprint 4 operation template');
  assertSprint4SqlSafety(batch.sql);
  if (transactionPolicy !== 'commit' && transactionPolicy !== 'rollback')
    refuse('transaction policy is invalid');
  const first = identityAssertionSql(target.manifest);
  const last = identityAssertionSql(target.manifest);
  return `BEGIN ISOLATION LEVEL READ COMMITTED;\nSET LOCAL lock_timeout = '10s';\nSET LOCAL statement_timeout = '60s';\nLOCK TABLE supabase_migrations.schema_migrations IN ACCESS SHARE MODE;\n${first}\n${batch.sql}\n${last}\n${transactionPolicy === 'rollback' ? 'ROLLBACK;' : 'COMMIT;'}\n`;
}

function main(args = process.argv.slice(2)) {
  if (args.length === 4 && args[0] === '--c4-precondition-diagnostic') {
    const result = observeSprint4BC4Preconditions({
      sourceManifestPath: args[1],
      targetManifestPath: args[2],
      evidenceOutputPath: args[3],
    });
    process.stdout.write(
      `${JSON.stringify({ evidencePath: result.evidencePath, evidenceSha256: result.evidenceSha256, observation: result.record.observation }, null, 2)}\n`,
    );
    return;
  }
  if (args.length !== 4 || args[0] !== '--c4-role-graph')
    refuse(
      'only --c4-role-graph or --c4-precondition-diagnostic with accepted manifest paths and a new owner-only evidence path is supported',
    );
  const result = observeSprint4BC4RoleGraph({
    sourceManifestPath: args[1],
    targetManifestPath: args[2],
    evidenceOutputPath: args[3],
  });
  process.stdout.write(
    `${JSON.stringify({ evidencePath: result.evidencePath, evidenceSha256: result.evidenceSha256, observation: result.record.observation }, null, 2)}\n`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) main();
