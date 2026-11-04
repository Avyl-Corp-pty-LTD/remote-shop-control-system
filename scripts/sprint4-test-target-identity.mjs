import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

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
    'database',
    'databaseOid',
    'executorRole',
    'disposableMarker',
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
  if (
    !Number.isSafeInteger(manifest.databaseOid) ||
    manifest.databaseOid !== APPROVED_SPRINT4_TARGET.databaseOid
  )
    refuse('database OID is not the pinned independent target OID');
  if (manifest.postgresVersion !== APPROVED_SPRINT4_CLUSTER.postgresVersion)
    refuse('PostgreSQL version is not 17.11');
  if (manifest.ledgerCount !== APPROVED_SPRINT4_CLUSTER.ledgerCount)
    refuse('ledger count is not 185');
  if (manifest.ledgerHead !== APPROVED_SPRINT4_CLUSTER.ledgerHead)
    refuse('ledger head is not the approved ledger-185 head');
  if (!/^luna_s4_independent_ledger185_[a-z0-9_]+$/u.test(manifest.database))
    refuse('database name is outside the independent Sprint 4 namespace');
  if (
    !Array.isArray(manifest.allowedTestCategories) ||
    !Array.isArray(manifest.prohibitedTestCategories)
  )
    refuse('allowed and prohibited categories must be explicit arrays');
  if (
    manifest.allowedTestCategories.length !== 1 ||
    manifest.allowedTestCategories[0] !== APPROVED_TEST_CATEGORY
  )
    refuse('manifest permits a category outside the trusted Sprint 4 contract');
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
DECLARE observed_marker text; observed_count bigint; observed_head text; bad_membership boolean;
BEGIN
  SELECT coalesce(shobj_description(d.oid,'pg_database'),''), count(m.version), max(m.version)::text
    INTO observed_marker, observed_count, observed_head
    FROM pg_database d LEFT JOIN supabase_migrations.schema_migrations m ON true
   WHERE d.datname=current_database() GROUP BY d.oid;
  IF (pg_control_system()).system_identifier::text <> :'expected_system_id'
     OR current_database() <> :'expected_database'
     OR (SELECT oid::text FROM pg_database WHERE datname=current_database()) <> :'expected_database_oid'
     OR observed_marker <> :'expected_marker'
     OR observed_count <> :'expected_ledger_count'
     OR observed_head <> :'expected_ledger_head' THEN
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

function verifyAuthenticationRules(manifest, observed, fileHashes) {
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
}

function inspectAuthentication(manifest, execFile) {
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
  verifyAuthenticationRules(manifest, observed, fileHashes);
  return {
    hbaSha256: fileHashes.get(manifest.hbaFile),
    identSha256: fileHashes.get(manifest.identFile),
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

export function verifySprint4TargetIdentity(manifest, observed, category) {
  requirePinnedManifest(manifest);
  if (
    category !== APPROVED_TEST_CATEGORY ||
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
  { readFile = readFileSync, execFile = execFileSync } = {},
) {
  const manifest = parseManifest(manifestPath, readFile);
  requirePinnedManifest(manifest);
  const container = inspectContainer(manifest, execFile);
  inspectNetwork(manifest, execFile);
  const authentication = inspectAuthentication(manifest, execFile);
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
  verifySprint4TargetIdentity(manifest, completeObservation, APPROVED_TEST_CATEGORY);
  return { manifest, observed: completeObservation };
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
