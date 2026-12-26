import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  assertExactMigrationLedger,
  assertProjectVolume,
  assertPublishedEndpoint,
  assertRequiredExtensions,
  assertStableProvisionedIdentity,
  containersCreatedForProject,
  internalDisposableExcludedServices,
  inspectStableDockerContainers,
  prepareInternalDisposableConfig,
  platformRoleTimeoutSql,
  projectOwnedVolumes,
  redactProvisioningOutput,
  setSectionBoolean,
  setSectionPort,
  selectUnusedNetworkSubnet,
  selectMigrationVersions,
  sanitizeProvisioningFailure,
  volumesCreatedForProject,
} from './internal-disposable-provisioning-contract.mjs';

const script = readFileSync(
  fileURLToPath(new URL('./provision-internal-disposable.mjs', import.meta.url)),
  'utf8',
);
const projectId = 'rcss-s14-internal-stocksimpl-20261121';
const workdir = `/private/tmp/rcss-s14-internal/${projectId}`;
const configPath = fileURLToPath(new URL('../supabase/config.toml', import.meta.url));

test('failed-reset cleanup tolerates only one-shot containers proven removed by a fresh listing', () => {
  let listings = 0;
  const snapshots = inspectStableDockerContainers(
    () => (++listings === 1 ? ['helper-gone', 'database'] : ['database']),
    (id) => {
      if (id === 'helper-gone') throw new Error('No such container');
      return { Id: id, Name: '/database' };
    },
  );
  assert.deepEqual(snapshots, [{ Id: 'database', Name: '/database' }]);
});

test('failed-reset cleanup stays fail-closed for inspect errors on existing containers', () => {
  assert.throws(
    () =>
      inspectStableDockerContainers(
        () => ['database'],
        () => {
          throw new Error('daemon unavailable');
        },
      ),
    /daemon unavailable/u,
  );
});

test('failed-reset cleanup has a bounded retry budget when project containers keep changing', () => {
  let nextId = 0;
  assert.throws(
    () =>
      inspectStableDockerContainers(
        () => [`helper-${nextId++}`],
        (id) => ({ Id: id }),
        2,
      ),
    /stable bounded snapshot/u,
  );
});

test('initial identity guard runs before the provisioning migration reset', () => {
  const initialGuard = script.indexOf('verifyInternalTarget(loadedProfile');
  const migrationReset = script.search(/'db',\s*'reset',[\s\S]*?'--network-id',\s*networkName/u);
  const restStoppedForReset = script.indexOf("docker(['stop', restContainerName]);");
  const restRestartedAfterReset = script.indexOf("docker(['start', restContainerName]);");
  const startCommand = script.indexOf("'start',");
  const lockAcquired = script.indexOf("openSync(lockPath, 'wx'");
  const dockerSnapshot = script.indexOf("docker(['ps', '-a', '--format', '{{.Names}}'])");
  const localContextVerification = script.indexOf('verifyLocalDockerContext();');
  const networkCreate = script.indexOf("'network',\n    'create'");
  const postResetIdentity = script.indexOf('const finalIdentity = currentPsql(');
  const stableIdentityCheck = script.indexOf('assertStableProvisionedIdentity(');
  assert.ok(initialGuard >= 0 && migrationReset > initialGuard);
  assert.ok(restStoppedForReset > initialGuard && restStoppedForReset < migrationReset);
  assert.ok(restRestartedAfterReset > migrationReset);
  assert.match(script, /'db',\s*'reset',[\s\S]*?'--network-id',\s*networkName/u);
  assert.ok(startCommand > script.indexOf("'db.migrations', 'enabled', false"));
  assert.ok(startCommand > script.indexOf("'db.seed', 'enabled', false"));
  assert.match(script, /'start',\s*'--network-id',\s*networkName/u);
  assert.match(script, /delete dockerEnv\.DOCKER_HOST/u);
  assert.match(script, /delete dockerEnv\.DOCKER_TLS_VERIFY/u);
  assert.equal([...script.matchAll(/run: verifiedDockerRunner/gu)].length, 2);
  assert.match(
    script,
    /function verifiedDockerRunner\(command, args, options = \{\}\)[\s\S]*?\['--context', cliContext, \.\.\.args\][\s\S]*?env: directDockerEnv/u,
  );
  const statusCalls = [
    ...script.matchAll(
      /\['exec', 'supabase', '--workdir', workdir, 'status', '-o', 'env'\],[\s\S]{0,180}?env: dockerEnv/gu,
    ),
  ];
  assert.equal(statusCalls.length, 2, 'both status probes must use the private Docker context');
  assert.match(script, /host=\$\{dockerProxy\.endpoint\}/u);
  assert.match(
    script,
    /createDisposableDockerProxy\(\s*dockerProxySocket,\s*dockerSocket\.replace\(\/\^unix/u,
  );
  assert.match(script, /`\$\{resolve\(repoRoot, 'supabase\/templates'\)\}\/\.`/u);
  assert.ok(script.indexOf("'/auth/v1/health'") < script.lastIndexOf('writeFileSync(profilePath'));
  assert.match(script, /selectMigrationVersions\(canonicalVersions, prefixLength\)/u);
  assert.match(script, /sourceMigrationFiles\.slice\(0, sourceVersions\.length\)/u);
  assert.match(script, /'db\.seed', 'enabled', !prefixMode/u);
  assert.ok(lockAcquired >= 0 && dockerSnapshot > lockAcquired);
  assert.ok(localContextVerification >= 0 && networkCreate > localContextVerification);
  assert.ok(postResetIdentity >= 0 && stableIdentityCheck > postResetIdentity);
  assert.match(script, /releaseProjectLock\(\);[\s\S]*?\} catch \(cause\)/u);
});

test('Supabase 2.114 private config keeps the Storage migration helper and excludes unsafe optional setup', () => {
  const prepared = prepareInternalDisposableConfig(readFileSync(configPath, 'utf8'), [
    'realtime',
    'studio',
    'local_smtp',
    'edge_runtime',
    'analytics',
  ]);
  const storage = prepared.match(/^\[storage\][^\n]*\n([\s\S]*?)(?=^\[|(?![\s\S]))/mu)?.[1];
  const pgdelta = prepared.match(
    /^\[experimental\.pgdelta\][^\n]*\n([\s\S]*?)(?=^\[|(?![\s\S]))/mu,
  )?.[1];
  assert.match(storage ?? '', /^enabled\s*=\s*true\s*$/mu);
  assert.match(pgdelta ?? '', /^enabled\s*=\s*false\s*$/mu);
  assert.deepEqual(internalDisposableExcludedServices, [
    'realtime',
    'storage-api',
    'imgproxy',
    'mailpit',
    'postgres-meta',
    'studio',
    'edge-runtime',
    'logflare',
    'vector',
    'supavisor',
  ]);
  assert.doesNotMatch(internalDisposableExcludedServices.join(','), /(^|,)storage(,|$)/u);
  assert.match(script, /delete dockerEnv\.EXPERIMENTAL_PG_DELTA/u);
  assert.match(script, /internalDisposableExcludedServices\.join\(','\)/u);
});

test('disposable migration roles are copied only from the four reviewed platform timeouts', () => {
  const baseline = readFileSync(
    fileURLToPath(new URL('../supabase/local/sprint-13-3-platform-baseline.sql', import.meta.url)),
    'utf8',
  );
  const rolesSql = platformRoleTimeoutSql(baseline);
  assert.match(rolesSql, /alter role authenticator set statement_timeout='8s';/u);
  assert.match(rolesSql, /alter role authenticator set lock_timeout='8s';/u);
  assert.match(rolesSql, /alter role authenticated set statement_timeout='8s';/u);
  assert.match(rolesSql, /alter role service_role set statement_timeout='8s';/u);
  assert.equal((rolesSql.match(/^alter role /gmu) ?? []).length, 4);
  assert.doesNotMatch(rolesSql, /pg_net|password|secret|token/iu);
  assert.throws(
    () =>
      platformRoleTimeoutSql(baseline.replace("statement_timeout='8s'", "statement_timeout='0'")),
    /four reviewed role timeouts/u,
  );
  assert.throws(
    () => platformRoleTimeoutSql(`${baseline}\n${rolesSql.split('\n')[1]}`),
    /four reviewed role timeouts/u,
  );
});

test('database volume must carry both unchanged guard ownership labels', () => {
  const volume = {
    Name: `${projectId}_db`,
    Labels: {
      'com.docker.compose.project': projectId,
      'com.supabase.cli.project': projectId,
      'com.supabase.cli.workdir': workdir,
    },
  };
  assert.equal(assertProjectVolume(volume, projectId, workdir), volume.Name);
  assert.throws(
    () =>
      assertProjectVolume(
        { ...volume, Labels: { ...volume.Labels, 'com.supabase.cli.project': 'other' } },
        projectId,
        workdir,
      ),
    /ownership labels/u,
  );
  assert.throws(
    () =>
      assertProjectVolume(
        { ...volume, Labels: { ...volume.Labels, 'com.supabase.cli.workdir': `${workdir}-other` } },
        projectId,
        workdir,
      ),
    /ownership labels/u,
  );
  assert.deepEqual(
    projectOwnedVolumes(
      [
        volume,
        { ...volume, Name: 'foreign_db' },
        {
          ...volume,
          Labels: { ...volume.Labels, 'com.supabase.cli.workdir': `${workdir}-foreign` },
        },
      ],
      projectId,
      workdir,
    ),
    [volume],
  );
  assert.deepEqual(
    volumesCreatedForProject([volume], projectId, workdir, new Set([volume.Name])),
    [],
  );
});

test('config rewriting changes only exact API/database ports and migration gates', () => {
  const original = readFileSync(configPath, 'utf8');
  let next = setSectionPort(original, 'api', 57843);
  next = setSectionPort(next, 'db', 57844);
  next = setSectionBoolean(next, 'db.migrations', 'enabled', false);
  next = setSectionBoolean(next, 'db.seed', 'enabled', false);
  for (const section of [
    'realtime',
    'studio',
    'local_smtp',
    'storage',
    'edge_runtime',
    'analytics',
  ])
    next = setSectionBoolean(next, section, 'enabled', false);
  assert.match(next, /\[api\]\n(?:[^\n]*\n)*?port = 57843\n/u);
  assert.match(next, /\[db\]\n(?:[^\n]*\n)*?port = 57844\n/u);
  assert.match(next, /\[db\.migrations\][\s\S]*?enabled = false\n/u);
  assert.match(next, /\[db\.seed\][\s\S]*?enabled = false\n/u);
  for (const section of [
    'realtime',
    'studio',
    'local_smtp',
    'storage',
    'edge_runtime',
    'analytics',
  ])
    assert.match(next, new RegExp(`\\[${section}\\][\\s\\S]*?enabled = false\\n`, 'u'));
  assert.match(next, /\[db\.pooler\][\s\S]*?port = 54339\n/u);
});

test('network subnet selection skips overlapping existing IPAM blocks', () => {
  assert.equal(
    selectUnusedNetworkSubnet([
      { IPAM: { Config: [{ Subnet: '192.0.2.0/29' }] } },
      { IPAM: { Config: [{ Subnet: '192.0.2.16/28' }] } },
      { IPAM: { Config: [{ Subnet: '192.0.2.32/28' }] } },
      { IPAM: { Config: [{ Subnet: '192.0.2.48/28' }] } },
    ]),
    '192.0.2.64/28',
  );
  const occupied = Array.from({ length: 16 }, (_, index) => ({
    IPAM: { Config: [{ Subnet: `192.0.2.${index * 16}/28` }] },
  }));
  const allReservedRanges = [
    ...occupied,
    ...Array.from({ length: 16 }, (_, index) => ({
      IPAM: { Config: [{ Subnet: `203.0.113.${index * 16}/28` }] },
    })),
  ];
  assert.throws(() => selectUnusedNetworkSubnet(allReservedRanges), /no unused \/28/u);
  assert.equal(
    selectUnusedNetworkSubnet([...occupied, { IPAM: { Config: [{ Subnet: '203.0.113.0/28' }] } }]),
    '203.0.113.16/28',
  );
});

test('approved 104- and 245-migration rehearsals require exact release prefixes', () => {
  const versions = Array.from({ length: 246 }, (_, index) => String(20261005000000 + index));
  versions[103] = '20261102150000';
  versions[244] = '20261125100000';
  assert.equal(selectMigrationVersions(versions).length, 246);
  assert.deepEqual(selectMigrationVersions(versions, 104), versions.slice(0, 104));
  assert.deepEqual(selectMigrationVersions(versions, 245), versions.slice(0, 245));
  assert.throws(() => selectMigrationVersions(versions.slice(0, 104), 104), /canonical 246/u);
  const wrongBoundary = [...versions];
  wrongBoundary[103] = '20261102140000';
  assert.throws(() => selectMigrationVersions(wrongBoundary, 104), /approved ledger boundary/u);
  const wrong245Boundary = [...versions];
  wrong245Boundary[244] = '20261124120000';
  assert.throws(() => selectMigrationVersions(wrong245Boundary, 245), /approved ledger boundary/u);
});

test('rollback selects only new containers with this invocation project and workdir labels', () => {
  const own = {
    Id: 'new-id',
    Config: {
      Labels: {
        'com.supabase.cli.project': projectId,
        'com.supabase.cli.workdir': `/private/tmp/rcss-s14-internal/${projectId}`,
      },
    },
  };
  const foreign = {
    Id: 'other-id',
    Config: { Labels: { 'com.supabase.cli.project': 'another-project' } },
  };
  const existingOwn = { ...own, Id: 'existing-id' };
  assert.deepEqual(
    containersCreatedForProject(
      [own, foreign, existingOwn],
      projectId,
      `/private/tmp/rcss-s14-internal/${projectId}`,
      new Set(['existing-id']),
    ),
    [own],
  );
});

test('published endpoints require one exact IPv4 loopback binding', () => {
  const expected = { containerPort: '5432/tcp', hostPort: 57844 };
  const database = {
    Name: `/supabase_db_${projectId}`,
    HostConfig: {
      PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '57844' }] },
    },
  };
  assert.equal(assertPublishedEndpoint(database, expected), undefined);
  assert.throws(
    () =>
      assertPublishedEndpoint(
        {
          ...database,
          HostConfig: { PortBindings: { '5432/tcp': [{ HostIp: '', HostPort: '57844' }] } },
        },
        expected,
      ),
    /unexpected endpoint/u,
  );
  assert.throws(
    () =>
      assertPublishedEndpoint(
        {
          ...database,
          HostConfig: {
            PortBindings: {
              '5432/tcp': [
                { HostIp: '127.0.0.1', HostPort: '57845' },
                { HostIp: '127.0.0.1', HostPort: '57846' },
              ],
            },
          },
        },
        expected,
      ),
    /unexpected endpoint/u,
  );
});

test('migration verification requires the complete ordered source ledger', () => {
  const versions = ['20261122100000', '20261123100000'];
  assert.equal(assertExactMigrationLedger(versions, versions), undefined);
  assert.throws(() => assertExactMigrationLedger(versions, versions.slice(0, 1)), /exactly match/u);
  assert.throws(
    () => assertExactMigrationLedger(versions, [...versions].reverse()),
    /exactly match/u,
  );
});

test('required test and application extensions must be installed', () => {
  assert.equal(assertRequiredExtensions(['pgcrypto', 'pgtap'], ['pgcrypto', 'pgtap']), undefined);
  assert.throws(() => assertRequiredExtensions(['pgcrypto'], ['pgcrypto', 'pgtap']), /pgtap/u);
});

test('post-reset identity must preserve the approved database and all service containers', () => {
  const initial = {
    systemIdentifier: '7701645791062482982',
    containers: [
      {
        name: 'supabase_db_project',
        id: 'db-id',
        image: 'postgres:17.11',
        imageId: 'sha256:db',
        memoryBytes: 1024,
        nanoCpus: 1_000_000_000,
        memorySwapBytes: 1024,
        pidsLimit: 512,
      },
      {
        name: 'supabase_kong_project',
        id: 'api-id',
        image: 'kong:3',
        imageId: 'sha256:api',
        memoryBytes: 512,
        nanoCpus: 500_000_000,
        memorySwapBytes: 512,
        pidsLimit: 128,
      },
    ],
  };
  assert.equal(assertStableProvisionedIdentity(initial, structuredClone(initial)), undefined);
  assert.throws(
    () =>
      assertStableProvisionedIdentity(initial, {
        ...initial,
        systemIdentifier: '7701645791062482999',
      }),
    /database or service container identity changed/u,
  );
  assert.throws(
    () =>
      assertStableProvisionedIdentity(initial, {
        ...initial,
        containers: initial.containers.map((container) =>
          container.name === 'supabase_kong_project'
            ? { ...container, id: 'replacement-api-id' }
            : container,
        ),
      }),
    /database or service container identity changed/u,
  );
  assert.throws(
    () =>
      assertStableProvisionedIdentity(initial, {
        ...initial,
        containers: initial.containers.map((container) =>
          container.name === 'supabase_db_project'
            ? { ...container, image: 'postgres:17.11-patched' }
            : container,
        ),
      }),
    /database or service container identity changed/u,
  );
  for (const changedContainers of [
    initial.containers.map((container) =>
      container.name === 'supabase_db_project'
        ? { ...container, imageId: 'sha256:changed' }
        : container,
    ),
    initial.containers.map((container) =>
      container.name === 'supabase_db_project' ? { ...container, pidsLimit: 16_384 } : container,
    ),
    initial.containers.map((container) =>
      container.name === 'supabase_db_project'
        ? { ...container, memorySwapBytes: 4_294_967_296 }
        : container,
    ),
    initial.containers.map((container) =>
      container.name === 'supabase_db_project'
        ? { ...container, name: 'supabase_db_replaced' }
        : container,
    ),
    initial.containers.slice(0, 1),
    [
      ...initial.containers,
      { name: 'unexpected', id: 'extra-id', image: 'x', imageId: 'sha256:x' },
    ],
  ])
    assert.throws(
      () => assertStableProvisionedIdentity(initial, { ...initial, containers: changedContainers }),
      /database or service container identity changed/u,
    );
});

test('planned PostgreSQL 15+ reset may replace only the tracked database container and identity', () => {
  const db = {
    name: 'supabase_db_project',
    id: 'db-before-reset',
    image: 'postgres:17.11',
    imageId: 'sha256:db',
    memoryBytes: 1024,
    nanoCpus: 1_000_000_000,
    memorySwapBytes: 1024,
    pidsLimit: 512,
  };
  const api = {
    name: 'supabase_kong_project',
    id: 'api-id',
    image: 'kong:3',
    imageId: 'sha256:api',
    memoryBytes: 512,
    nanoCpus: 500_000_000,
    memorySwapBytes: 512,
    pidsLimit: 128,
  };
  const initial = { systemIdentifier: 'system-before-reset', containers: [db, api] };
  const reset = {
    systemIdentifier: 'system-after-reset',
    containers: [{ ...db, id: 'db-after-reset' }, api],
  };
  assert.equal(
    assertStableProvisionedIdentity(initial, reset, {
      recreatedContainerName: 'supabase_db_project',
    }),
    undefined,
  );
  assert.throws(
    () =>
      assertStableProvisionedIdentity(
        initial,
        { ...reset, containers: [{ ...reset.containers[0], image: 'postgres:18' }, api] },
        { recreatedContainerName: 'supabase_db_project' },
      ),
    /database or service container identity changed/u,
  );
  assert.throws(
    () =>
      assertStableProvisionedIdentity(
        initial,
        { ...reset, containers: [reset.containers[0], { ...api, id: 'api-replaced' }] },
        { recreatedContainerName: 'supabase_db_project' },
      ),
    /database or service container identity changed/u,
  );
  assert.throws(
    () =>
      assertStableProvisionedIdentity(
        initial,
        { ...reset, containers: [{ ...db, id: 'db-before-reset' }, api] },
        { recreatedContainerName: 'supabase_db_project' },
      ),
    /database or service container identity changed/u,
  );
});

test('provisioning failure details redact local credentials and connection strings', () => {
  const raw = [
    'ANON_KEY=demo-secret',
    'anon key: demo-secret',
    '{"ANON_KEY":"demo-secret","POSTGRES_PASSWORD":"other-secret"}',
    "{'JWT_SECRET':'jwt-secret'}",
    'postgresql://postgres:demo-secret@127.0.0.1:54321/postgres',
    'eyJabcdefghijklmno.abcdefghi.abcdefghi',
  ].join('\n');
  const safe = sanitizeProvisioningFailure(raw);
  assert.ok(!safe.includes('demo-secret'));
  assert.ok(!safe.includes('other-secret'));
  assert.ok(!safe.includes('jwt-secret'));
  assert.ok(!safe.includes('postgresql://'));
  assert.ok(!safe.includes('eyJabcdefghijklmno'));
});

test('complete provisioning output redaction preserves diagnostic lines without leaking credentials', () => {
  const raw = [
    'first diagnostic line',
    'SERVICE_ROLE_KEY=do-not-leak',
    JSON.stringify({ query: "select 'postgresql://postgres:do-not-leak@127.0.0.1/db'" }),
    'last diagnostic line',
  ].join('\n');
  const safe = redactProvisioningOutput(raw);
  assert.match(safe, /first diagnostic line/u);
  assert.match(safe, /last diagnostic line/u);
  assert.match(safe, /SERVICE_ROLE_KEY=\[redacted\]/u);
  assert.ok(!safe.includes('do-not-leak'));
});
