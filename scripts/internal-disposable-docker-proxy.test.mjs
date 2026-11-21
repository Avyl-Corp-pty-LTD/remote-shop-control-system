import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  authorizeDockerMutation,
  authorizeDisposableUpgrade,
  assertDisposableRename,
  createDisposableDockerProxy,
  redactDockerRequestPath,
  rejectDisposableUpgrade,
  rewriteDisposableCreateRequest,
} from './internal-disposable-docker-proxy.mjs';

const projectId = 'rcss-s14-internal-stock-simpl-20261121';
const workdir = '/private/tmp/rcss-s14-internal/luna-stock-simpl-20261121';
const authMigrationName = `supabase_auth_migrate_${projectId}`;
const authMigrationImage = 'public.ecr.aws/supabase/gotrue:v2.195.0';
const storageMigrationName = `supabase_storage_migrate_${projectId}`;
const storageMigrationImage = 'public.ecr.aws/supabase/storage-api:v1.69.0';

test('Docker diagnostics omit query credentials and redact full resource IDs', () => {
  assert.equal(
    redactDockerRequestPath(`/v1.55/containers/${'a'.repeat(64)}/start?token=secret`),
    '/v1.55/containers/[id]/start',
  );
  assert.equal(redactDockerRequestPath(undefined), '[invalid path]');
});
const expected = {
  projectId,
  workdir,
  networkId: 'net-id',
  networkName: `${projectId}-net`,
  cliDatabaseImage: 'public.ecr.aws/supabase/postgres:17.6.1.158',
  databaseImage: 'public.ecr.aws/supabase/postgres:17.11.0.003',
  databaseContainer: `supabase_db_${projectId}`,
  images: new Map([
    [`supabase_db_${projectId}`, 'public.ecr.aws/supabase/postgres:17.6.1.158'],
    [`supabase_kong_${projectId}`, 'public.ecr.aws/supabase/kong:2.8.1'],
    [`supabase_auth_${projectId}`, authMigrationImage],
    [authMigrationName, authMigrationImage],
    [storageMigrationName, storageMigrationImage],
    [`supabase_rest_${projectId}`, 'public.ecr.aws/supabase/postgrest:v16.1'],
  ]),
  helpers: new Map([
    [authMigrationName, { image: authMigrationImage, command: ['gotrue', 'migrate'] }],
    [
      storageMigrationName,
      { image: storageMigrationImage, command: ['node', 'dist/scripts/migrate-call.js'] },
    ],
  ]),
  serviceNames: new Map([
    ['db', `supabase_db_${projectId}`],
    ['kong', `supabase_kong_${projectId}`],
    ['auth', `supabase_auth_${projectId}`],
    ['rest', `supabase_rest_${projectId}`],
  ]),
  services: new Map([
    [`supabase_db_${projectId}`, { containerPort: '5432/tcp', hostPort: '57844' }],
    [`supabase_kong_${projectId}`, { containerPort: '8000/tcp', hostPort: '57843' }],
  ]),
  servicePolicies: new Map([
    [
      `supabase_db_${projectId}`,
      {
        memoryBytes: 1024,
        nanoCpus: 1_000_000_000,
        pidsLimit: 512,
        binds: [`supabase_db_${projectId}:/var/lib/postgresql/data`],
      },
    ],
    [
      `supabase_kong_${projectId}`,
      {
        memoryBytes: 512,
        nanoCpus: 500_000_000,
        pidsLimit: 128,
        binds: [
          `${workdir}/supabase/templates/confirm-account.html:/home/kong/templates/email/invite.html:rw`,
          `${workdir}/supabase/templates/sign-in-link.html:/home/kong/templates/email/magic_link.html:rw`,
        ],
      },
    ],
    [`supabase_auth_${projectId}`, { memoryBytes: 384, nanoCpus: 250_000_000, pidsLimit: 128 }],
    [authMigrationName, { memoryBytes: 384, nanoCpus: 250_000_000, pidsLimit: 128 }],
    [storageMigrationName, { memoryBytes: 384, nanoCpus: 250_000_000, pidsLimit: 128 }],
    [`supabase_rest_${projectId}`, { memoryBytes: 384, nanoCpus: 250_000_000, pidsLimit: 128 }],
  ]),
  allowedImages: new Set([
    'public.ecr.aws/supabase/kong:2.8.1',
    authMigrationImage,
    storageMigrationImage,
    'public.ecr.aws/supabase/postgrest:v16.1',
    'public.ecr.aws/supabase/postgres:17.11.0.003',
  ]),
};

function createRequest(name, image, containerPort, hostPort) {
  return {
    Config: {
      Image: image,
      Labels: {
        'com.docker.compose.project': projectId,
        'com.docker.compose.service': name.split('_')[1],
        'com.supabase.cli.project': projectId,
        'com.supabase.cli.workdir': workdir,
      },
    },
    HostConfig: {
      NetworkMode: expected.networkName,
      Binds: [...(expected.servicePolicies.get(name)?.binds ?? [])],
      PortBindings: {
        [containerPort]: [{ HostIp: '', HostPort: hostPort }],
      },
    },
    name,
  };
}

test('proxy rewrites only the pinned PostgreSQL image and exact loopback endpoints', () => {
  const databaseName = `supabase_db_${projectId}`;
  const database = createRequest(
    databaseName,
    expected.images.get(databaseName),
    '5432/tcp',
    '57844',
  );
  const result = rewriteDisposableCreateRequest(
    `/v1.44/containers/create?name=${databaseName}`,
    Buffer.from(JSON.stringify(database)),
    expected,
  );
  const rewritten = JSON.parse(result.body.toString('utf8'));
  assert.equal(rewritten.Config.Image, expected.databaseImage);
  assert.equal(rewritten.HostConfig.Memory, 1024);
  assert.equal(rewritten.HostConfig.MemorySwap, 1024);
  assert.equal(rewritten.HostConfig.PidsLimit, 512);
  assert.equal(rewritten.HostConfig.PortBindings['5432/tcp'][0].HostIp, '127.0.0.1');
  assert.deepEqual(result.bindings, [
    { name: databaseName, containerPort: '5432/tcp', hostIp: '127.0.0.1', hostPort: '57844' },
  ]);
});

test('proxy rewrites the exact CLI image input to target PostgreSQL 17.11', () => {
  const name = `supabase_db_${projectId}`;
  const request = createRequest(name, expected.databaseImage, '5432/tcp', '57844');
  const result = rewriteDisposableCreateRequest(
    `/v1.44/containers/create?name=${name}`,
    Buffer.from(JSON.stringify(request)),
    expected,
  );
  assert.equal(JSON.parse(result.body.toString('utf8')).Config.Image, expected.databaseImage);
});

test('proxy assigns a canonical name when Supabase CLI omits the create name', () => {
  const name = `supabase_db_${projectId}`;
  const request = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
  delete request.name;
  const result = rewriteDisposableCreateRequest(
    '/v1.44/containers/create',
    Buffer.from(JSON.stringify(request)),
    expected,
  );
  assert.equal(new URL(result.requestPath, 'http://docker.local').searchParams.get('name'), name);
  assert.equal(result.createdContainerName, name);
  assert.equal(
    JSON.parse(result.body.toString('utf8')).Config.Labels['com.supabase.cli.workdir'],
    workdir,
  );
});

test('proxy recognizes only canonical owned names when the legacy CLI omits Compose service labels', () => {
  const name = `supabase_db_${projectId}`;
  const request = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
  delete request.Config.Labels['com.docker.compose.service'];
  const result = rewriteDisposableCreateRequest(
    `/v1.44/containers/create?name=${name}`,
    Buffer.from(JSON.stringify(request)),
    expected,
  );
  assert.equal(result.createdContainerName, name);
  const created = JSON.parse(result.body.toString('utf8'));
  assert.equal(created.Config.Labels['com.supabase.cli.project'], projectId);
  assert.equal(created.Config.Labels['com.supabase.cli.workdir'], workdir);
});

test('proxy permits only the exact temporary GoTrue migration helper', () => {
  const helper = createRequest(authMigrationName, authMigrationImage, '', '');
  helper.Config.Cmd = ['gotrue', 'migrate'];
  delete helper.Config.Labels['com.docker.compose.service'];
  helper.HostConfig.Binds = [];
  helper.HostConfig.PortBindings = {};
  delete helper.name;
  const accepted = rewriteDisposableCreateRequest(
    '/v1.44/containers/create',
    Buffer.from(JSON.stringify(helper)),
    expected,
  );
  assert.equal(
    new URL(accepted.requestPath, 'http://docker.local').searchParams.get('name'),
    authMigrationName,
  );
  const rewritten = JSON.parse(accepted.body.toString('utf8'));
  assert.equal(rewritten.Config.Image, authMigrationImage);
  assert.deepEqual(rewritten.Config.Labels['com.supabase.cli.project'], projectId);
  assert.equal(rewritten.HostConfig.Memory, 384);
  assert.equal(rewritten.HostConfig.PidsLimit, 128);
  assert.deepEqual(rewritten.HostConfig.PortBindings, {});

  for (const invalid of [
    { ...helper, Config: { ...helper.Config, Cmd: ['gotrue', 'serve'] } },
    { ...helper, Config: { ...helper.Config, Image: 'public.ecr.aws/supabase/gotrue:v2.197.0' } },
    {
      ...helper,
      Config: { ...helper.Config, Volumes: { '/anonymous-volume': {} } },
    },
    { ...helper, HostConfig: { ...helper.HostConfig, NetworkMode: 'protected' } },
    { ...helper, HostConfig: { ...helper.HostConfig, Binds: ['/etc:/host:rw'] } },
  ])
    assert.throws(
      () =>
        rewriteDisposableCreateRequest(
          '/v1.44/containers/create',
          Buffer.from(JSON.stringify(invalid)),
          expected,
        ),
      /Refusing/u,
    );
  assert.throws(
    () =>
      rewriteDisposableCreateRequest(
        `/v1.44/containers/create?name=${authMigrationName}`,
        Buffer.from(JSON.stringify(helper)),
        expected,
      ),
    /named one-off helper/u,
  );
});

test('proxy permits only the exact temporary Storage schema migration helper', () => {
  const helper = createRequest(storageMigrationName, storageMigrationImage, '', '');
  helper.Config.Cmd = ['node', 'dist/scripts/migrate-call.js'];
  delete helper.Config.Labels['com.docker.compose.service'];
  helper.HostConfig.Binds = [];
  helper.HostConfig.PortBindings = {};
  delete helper.name;
  const accepted = rewriteDisposableCreateRequest(
    '/v1.44/containers/create',
    Buffer.from(JSON.stringify(helper)),
    expected,
  );
  assert.equal(
    new URL(accepted.requestPath, 'http://docker.local').searchParams.get('name'),
    storageMigrationName,
  );
  const rewritten = JSON.parse(accepted.body.toString('utf8'));
  assert.equal(rewritten.Config.Image, storageMigrationImage);
  assert.deepEqual(rewritten.Config.Labels['com.supabase.cli.project'], projectId);
  assert.equal(rewritten.HostConfig.Memory, 384);
  assert.equal(rewritten.HostConfig.PidsLimit, 128);
  assert.deepEqual(rewritten.HostConfig.PortBindings, {});

  for (const invalid of [
    { ...helper, Config: { ...helper.Config, Cmd: ['node', 'anything.js'] } },
    {
      ...helper,
      Config: { ...helper.Config, Image: 'public.ecr.aws/supabase/storage-api:v1.69.1' },
    },
    { ...helper, HostConfig: { ...helper.HostConfig, NetworkMode: 'protected' } },
    { ...helper, HostConfig: { ...helper.HostConfig, Binds: ['/etc:/host:rw'] } },
    { ...helper, HostConfig: { ...helper.HostConfig, Privileged: true } },
    { ...helper, HostConfig: { ...helper.HostConfig, Memory: 1024 * 1024 * 1024 } },
    {
      ...helper,
      HostConfig: {
        ...helper.HostConfig,
        Mounts: [{ Type: 'volume', Source: `supabase_db_other`, Target: '/data' }],
      },
    },
  ])
    assert.throws(
      () =>
        rewriteDisposableCreateRequest(
          '/v1.44/containers/create',
          Buffer.from(JSON.stringify(invalid)),
          expected,
        ),
      /Refusing/u,
    );
  assert.throws(
    () =>
      rewriteDisposableCreateRequest(
        `/v1.44/containers/create?name=${storageMigrationName}`,
        Buffer.from(JSON.stringify(helper)),
        expected,
      ),
    /named one-off helper/u,
  );
});

test('CLI schema startup accepts pinned one-shot migrations but rejects persistent Storage and host-network pg-delta', () => {
  const migrationHelper = createRequest(storageMigrationName, storageMigrationImage, '', '');
  migrationHelper.Config.Cmd = ['node', 'dist/scripts/migrate-call.js'];
  delete migrationHelper.Config.Labels['com.docker.compose.service'];
  migrationHelper.HostConfig.Binds = [];
  migrationHelper.HostConfig.PortBindings = {};
  const helperResult = authorizeDockerMutation(
    'POST',
    '/v1.44/containers/create',
    Buffer.from(JSON.stringify(migrationHelper)),
    expected,
    { containers: new Map(), execs: new Map() },
  );
  assert.equal(
    new URL(helperResult.requestPath, 'http://docker.local').searchParams.get('name'),
    storageMigrationName,
  );

  const persistentStorageName = `supabase_storage_${projectId}`;
  const persistentStorage = createRequest(
    persistentStorageName,
    storageMigrationImage,
    '5000/tcp',
    '',
  );
  persistentStorage.HostConfig.PortBindings = {};
  assert.throws(
    () =>
      authorizeDockerMutation(
        'POST',
        `/v1.44/containers/create?name=${persistentStorageName}`,
        Buffer.from(JSON.stringify(persistentStorage)),
        expected,
        { containers: new Map(), execs: new Map() },
      ),
    /unrecognized Compose service|unrecognized disposable service/u,
  );

  const pgDelta = {
    Config: {
      Image: 'public.ecr.aws/supabase/edge-runtime:v1.68.4',
      Entrypoint: ['sh', '-c'],
      Cmd: ['edge-runtime start --main-service=.'],
      Labels: {},
    },
    HostConfig: {
      NetworkMode: 'host',
      Binds: [`supabase_edge_runtime_${projectId}:/root/.cache/deno:rw`, `${workdir}:/workspace`],
    },
  };
  assert.throws(
    () =>
      authorizeDockerMutation(
        'POST',
        '/v1.44/containers/create',
        Buffer.from(JSON.stringify(pgDelta)),
        expected,
        { containers: new Map(), execs: new Map() },
      ),
    /outside the disposable project/u,
  );
});

test('proxy permits only the GoTrue service image requested by the pinned Supabase CLI', () => {
  const authName = `supabase_auth_${projectId}`;
  const auth = createRequest(authName, expected.images.get(authName), '', '');
  auth.HostConfig.PortBindings = {};
  const rewritten = rewriteDisposableCreateRequest(
    `/v1.44/containers/create?name=${authName}`,
    Buffer.from(JSON.stringify(auth)),
    expected,
  );
  assert.equal(JSON.parse(rewritten.body.toString('utf8')).Config.Image, authMigrationImage);

  auth.Config.Image = 'public.ecr.aws/supabase/gotrue:v2.195.1';
  assert.throws(
    () =>
      rewriteDisposableCreateRequest(
        `/v1.44/containers/create?name=${authName}`,
        Buffer.from(JSON.stringify(auth)),
        expected,
      ),
    /Refusing unexpected image/u,
  );
});

test('proxy rejects unknown or mismatched project service identities', () => {
  const name = `supabase_db_${projectId}`;
  const unknown = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
  unknown.Config.Labels['com.docker.compose.service'] = 'unknown';
  assert.throws(
    () =>
      rewriteDisposableCreateRequest(
        `/v1.44/containers/create?name=${name}`,
        Buffer.from(JSON.stringify(unknown)),
        expected,
      ),
    /unrecognized Compose service/u,
  );
  const mismatch = createRequest(
    `supabase_kong_${projectId}`,
    expected.images.get(name),
    '5432/tcp',
    '57844',
  );
  mismatch.Config.Labels['com.docker.compose.service'] = 'db';
  assert.throws(
    () =>
      rewriteDisposableCreateRequest(
        `/v1.44/containers/create?name=${mismatch.name}`,
        Buffer.from(JSON.stringify(mismatch)),
        expected,
      ),
    /mismatched Compose service identity/u,
  );
  const missingOwnership = createRequest(
    `supabase_db_${projectId}`,
    expected.images.get(`supabase_db_${projectId}`),
    '5432/tcp',
    '57844',
  );
  delete missingOwnership.Config.Labels['com.supabase.cli.project'];
  delete missingOwnership.Config.Labels['com.docker.compose.project'];
  assert.throws(
    () =>
      rewriteDisposableCreateRequest(
        `/v1.44/containers/create?name=${missingOwnership.name}`,
        Buffer.from(JSON.stringify(missingOwnership)),
        expected,
      ),
    /without project ownership labels/u,
  );
});

test('proxy permits only renaming a created container to its assigned canonical name', () => {
  const id = 'a'.repeat(64);
  const name = `supabase_db_${projectId}`;
  const created = new Map([[id, name]]);
  assert.equal(
    assertDisposableRename(`/v1.44/containers/${id}/rename?name=${name}`, expected, created),
    true,
  );
  assert.throws(
    () =>
      assertDisposableRename(`/v1.44/containers/${id}/rename?name=protected`, expected, created),
    /unexpected name/u,
  );
  assert.equal(
    assertDisposableRename(
      `/v1.44/containers/${'b'.repeat(64)}/rename?name=${name}`,
      expected,
      created,
    ),
    false,
  );
  assert.equal(
    assertDisposableRename(
      `/unexpected-prefix/v1.44/containers/${id}/rename?name=${name}`,
      expected,
      created,
    ),
    false,
  );
});

test('proxy blocks mutations to unrelated Docker resources and permits invocation-owned services', () => {
  const state = { containers: new Map(), volumes: new Set(), execs: new Map() };
  assert.throws(
    () =>
      authorizeDockerMutation(
        'DELETE',
        `/v1.44/containers/${'d'.repeat(64)}`,
        Buffer.alloc(0),
        expected,
        state,
      ),
    /outside this invocation/u,
  );
  assert.throws(
    () =>
      authorizeDockerMutation(
        'DELETE',
        `/v1.44/containers/supabase_db_${projectId}`,
        Buffer.alloc(0),
        expected,
        state,
      ),
    /outside this invocation/u,
  );
  assert.throws(
    () =>
      authorizeDockerMutation(
        'DELETE',
        `/v1.44/volumes/supabase_db_${projectId}`,
        Buffer.alloc(0),
        expected,
        state,
      ),
    /outside this invocation/u,
  );
  assert.throws(
    () =>
      authorizeDockerMutation(
        'DELETE',
        '/v1.44/volumes/protected-volume',
        Buffer.alloc(0),
        expected,
        state,
      ),
    /volume removal outside this invocation/u,
  );
  assert.throws(
    () =>
      authorizeDockerMutation('POST', '/v1.44/networks/create', Buffer.alloc(0), expected, state),
    /unapproved Docker API mutation/u,
  );
  const dbId = 'c'.repeat(64);
  const dbName = `supabase_db_${projectId}`;
  state.containers.set(dbId, dbName);
  state.volumes.add(dbName);
  assert.throws(
    () =>
      authorizeDockerMutation(
        'POST',
        `/v1.44/containers/${dbId.slice(0, 11)}/restart`,
        Buffer.alloc(0),
        expected,
        state,
      ),
    /outside this invocation/u,
  );
  assert.equal(
    authorizeDockerMutation(
      'POST',
      `/v1.44/containers/${dbId}/start`,
      Buffer.alloc(0),
      expected,
      state,
    ).requestPath,
    `/v1.44/containers/${dbId}/start`,
  );
  assert.equal(
    authorizeDockerMutation(
      'DELETE',
      `/v1.44/containers/${dbName}?force=true&v=true`,
      Buffer.alloc(0),
      expected,
      state,
    ).requestPath,
    `/v1.44/containers/${dbName}?force=true&v=true`,
  );
  assert.equal(
    authorizeDockerMutation(
      'POST',
      `/v1.44/containers/${dbName}/restart`,
      Buffer.alloc(0),
      expected,
      state,
    ).requestPath,
    `/v1.44/containers/${dbName}/restart`,
  );
  assert.equal(
    authorizeDockerMutation(
      'DELETE',
      `/v1.44/volumes/${dbName}?force=true`,
      Buffer.alloc(0),
      expected,
      state,
    ).requestPath,
    `/v1.44/volumes/${dbName}?force=true`,
  );
  assert.equal(
    authorizeDockerMutation(
      'POST',
      `/v1.44/networks/${expected.networkId}/connect`,
      Buffer.from(JSON.stringify({ Container: dbId })),
      expected,
      state,
    ).requestPath,
    `/v1.44/networks/${expected.networkId}/connect`,
  );
  const canonicalAttachment = authorizeDockerMutation(
    'POST',
    `/v1.44/networks/${expected.networkId}/connect`,
    Buffer.from(` { "Container" : "${dbId}" } `),
    expected,
    state,
  );
  assert.equal(canonicalAttachment.body.toString('utf8'), `{"Container":"${dbId}"}`);

  const trackedVolume = `${projectId}_db-data`;
  state.volumes.add(trackedVolume);
  const validCreate = createRequest(
    `supabase_db_${projectId}`,
    expected.images.get(`supabase_db_${projectId}`),
    '5432/tcp',
    '57844',
  );
  const prefix = '/unexpected-prefix/v1.44';
  const dotSegmentPrefix = '/unexpected-prefix/../v1.44';
  for (const [method, path, body] of [
    ['POST', `${prefix}/containers/${dbId}/start`, Buffer.alloc(0)],
    ['POST', `${prefix}/containers/${dbId}/rename?name=supabase_db_${projectId}`, Buffer.alloc(0)],
    [
      'POST',
      `${prefix}/networks/${expected.networkId}/connect`,
      Buffer.from(JSON.stringify({ Container: dbId })),
    ],
    ['POST', `${prefix}/volumes/create`, Buffer.from('{}')],
    [
      'POST',
      `${prefix}/images/create?fromImage=public.ecr.aws%2Fsupabase%2Fkong&tag=2.8.1`,
      Buffer.alloc(0),
    ],
    ['POST', `${prefix}/exec/${'e'.repeat(64)}/start`, Buffer.alloc(0)],
    [
      'POST',
      `${prefix}/containers/create?name=supabase_db_${projectId}`,
      Buffer.from(JSON.stringify(validCreate)),
    ],
    ['POST', `${dotSegmentPrefix}/containers/${dbId}/start`, Buffer.alloc(0)],
    ['POST', `${dotSegmentPrefix}/volumes/create`, Buffer.from('{}')],
  ])
    assert.throws(
      () => authorizeDockerMutation(method, path, body, expected, state),
      /unapproved Docker API mutation|noncanonical Docker API request path/u,
      `${method} ${path} must be rejected before forwarding`,
    );

  for (const ambiguous of [
    `{"Container":"${dbId}","Container":"${'d'.repeat(64)}"}`,
    `{"Container":"${dbId}","container":"${'d'.repeat(64)}"}`,
    `{"Container":"${dbId}","c\\u006fntainer":"${'d'.repeat(64)}"}`,
    `{"container":"${dbId}"}`,
    `{"Container":"${dbId}","EndpointConfig":{"Aliases":[],"aliases":[]}}`,
  ])
    assert.throws(
      () =>
        authorizeDockerMutation(
          'POST',
          `/v1.44/networks/${expected.networkId}/connect`,
          Buffer.from(ambiguous),
          expected,
          state,
        ),
      /ambiguous|unknown/u,
    );
});

test('reset treats only absent canonical optional satellites as Docker not-found without forwarding a restart', () => {
  const state = { containers: new Map(), volumes: new Set(), execs: new Map() };
  for (const service of ['storage', 'realtime', 'pooler']) {
    const name = `supabase_${service}_${projectId}`;
    const result = authorizeDockerMutation(
      'POST',
      `/v1.44/containers/${name}/restart?t=10`,
      Buffer.alloc(0),
      expected,
      state,
    );
    assert.equal(result.requestPath, undefined);
    assert.equal(result.dockerErrorResponse.status, 404);
    assert.deepEqual(JSON.parse(result.dockerErrorResponse.body.toString('utf8')), {
      message: `No such container: ${name}`,
    });
  }
  for (const [method, name, action] of [
    ['POST', `supabase_db_${projectId}`, 'restart'],
    ['POST', `supabase_storage_other-project`, 'restart'],
    ['POST', `supabase_${projectId}`, 'restart'],
    ['DELETE', `supabase_storage_${projectId}`, undefined],
  ]) {
    assert.throws(
      () =>
        authorizeDockerMutation(
          method,
          `/v1.44/containers/${name}${action ? `/${action}` : ''}`,
          Buffer.alloc(0),
          expected,
          state,
        ),
      /outside this invocation/u,
    );
  }
});

test('proxy permits only uniquely project-labeled volumes and allowlisted image pulls', () => {
  const state = { containers: new Map(), volumes: new Set(), execs: new Map() };
  const volume = authorizeDockerMutation(
    'POST',
    '/v1.44/volumes/create',
    Buffer.from(
      JSON.stringify({
        Name: `${projectId}_db-data`,
        Labels: { 'com.docker.compose.project': projectId },
      }),
    ),
    expected,
    state,
  );
  assert.equal(
    JSON.parse(volume.body.toString('utf8')).Labels['com.supabase.cli.project'],
    projectId,
  );
  assert.throws(
    () =>
      authorizeDockerMutation(
        'POST',
        '/v1.44/volumes/create',
        Buffer.from(
          JSON.stringify({
            Name: 'protected-volume',
            Labels: { 'com.docker.compose.project': projectId },
          }),
        ),
        expected,
        state,
      ),
    /outside the disposable project/u,
  );
  assert.throws(
    () =>
      authorizeDockerMutation(
        'POST',
        '/v1.44/volumes/create',
        Buffer.from(
          JSON.stringify({
            Name: `${projectId}_external`,
            Driver: 'local',
            DriverOpts: { type: 'nfs', device: ':/protected' },
            Labels: { 'com.docker.compose.project': projectId },
          }),
        ),
        expected,
        state,
      ),
    /outside the disposable project/u,
  );
  assert.equal(
    authorizeDockerMutation(
      'POST',
      '/v1.44/images/create?fromImage=public.ecr.aws%2Fsupabase%2Fpostgres&tag=17.6.1.158',
      Buffer.alloc(0),
      expected,
      state,
    ).requestPath,
    '/v1.44/images/create?fromImage=public.ecr.aws%2Fsupabase%2Fpostgres&tag=17.11.0.003',
    'the old CLI request must never be passed to Docker',
  );
  assert.throws(
    () =>
      authorizeDockerMutation(
        'POST',
        '/v1.44/images/create?fromImage=protected%2Fimage&tag=latest',
        Buffer.alloc(0),
        expected,
        state,
      ),
    /image pull outside/u,
  );
});

test('proxy rejects Docker API upgrades instead of bypassing mutation authorization', () => {
  let written = '';
  let destroyed = false;
  rejectDisposableUpgrade({
    write: (value) => (written += value),
    destroy: () => (destroyed = true),
  });
  assert.match(written, /^HTTP\/1\.1 403 Forbidden/u);
  assert.equal(destroyed, true);
});

test('proxy authorizes only POST start upgrades for tracked exec IDs', () => {
  const trackedExecId = 'e'.repeat(64);
  const state = {
    containers: new Map(),
    volumes: new Set(),
    execs: new Map([[trackedExecId, 'c'.repeat(64)]]),
  };
  assert.doesNotThrow(() =>
    authorizeDisposableUpgrade('POST', `/v1.44/exec/${trackedExecId}/start`, state),
  );
  for (const [method, path] of [
    ['GET', `/v1.44/exec/${trackedExecId}/start`],
    ['POST', `/v1.44/exec/${'f'.repeat(64)}/start`],
    ['POST', `/v1.44/exec/${trackedExecId}/resize`],
    ['POST', `/v1.44/containers/${'c'.repeat(64)}/start`],
    ['POST', `/unexpected-prefix/v1.44/exec/${trackedExecId}/start`],
    ['POST', `/unexpected-prefix/../v1.44/exec/${trackedExecId}/start`],
  ])
    assert.throws(
      () => authorizeDisposableUpgrade(method, path, state),
      /tracked exec or migration-helper attach|noncanonical request path/u,
    );
});

test('proxy authorizes attach upgrades only for the tracked migration helper with exact streams', () => {
  const helperId = 'a'.repeat(64);
  const ordinaryId = 'c'.repeat(64);
  const state = {
    containers: new Map([
      [helperId, authMigrationName],
      [ordinaryId, `supabase_auth_${projectId}`],
    ]),
    volumes: new Set(),
    execs: new Map(),
  };
  assert.equal(
    authorizeDisposableUpgrade(
      'POST',
      `/v1.44/containers/${helperId}/attach?stderr=1&stdout=1&stream=1`,
      state,
      expected,
    ),
    'helper-attach',
  );
  for (const [method, path] of [
    ['POST', `/v1.44/containers/${ordinaryId}/attach?stderr=1&stdout=1&stream=1`],
    ['POST', `/v1.44/containers/${'f'.repeat(64)}/attach?stderr=1&stdout=1&stream=1`],
    ['POST', `/unexpected-prefix/v1.44/containers/${helperId}/attach?stderr=1&stdout=1&stream=1`],
    [
      'POST',
      `/unexpected-prefix/../v1.44/containers/${helperId}/attach?stderr=1&stdout=1&stream=1`,
    ],
    ['POST', `/v1.44/containers/${helperId}/attach?stderr=1&stdout=1&stream=1&stdin=1`],
    ['GET', `/v1.44/containers/${helperId}/attach?stderr=1&stdout=1&stream=1`],
  ])
    assert.throws(
      () => authorizeDisposableUpgrade(method, path, state, expected),
      /tracked exec or migration-helper attach|noncanonical request path/u,
    );
});

test('proxy pins Kong to its distinct exact loopback API port', () => {
  const name = `supabase_kong_${projectId}`;
  const result = rewriteDisposableCreateRequest(
    `/v1.44/containers/create?name=${name}`,
    Buffer.from(
      JSON.stringify(createRequest(name, expected.images.get(name), '8000/tcp', '57843')),
    ),
    expected,
  );
  assert.equal(
    JSON.parse(result.body.toString('utf8')).HostConfig.PortBindings['8000/tcp'][0].HostIp,
    '127.0.0.1',
  );
  assert.equal(result.bindings[0]?.hostPort, '57843');
});

test('proxy rejects unexpected database image, endpoints and exposed services', () => {
  const databaseName = `supabase_db_${projectId}`;
  const authName = `supabase_auth_${projectId}`;
  const kongName = `supabase_kong_${projectId}`;
  const publishAll = createRequest(kongName, expected.images.get(kongName), '8000/tcp', '57843');
  publishAll.HostConfig.PublishAllPorts = true;
  for (const request of [
    createRequest(databaseName, 'public.ecr.aws/supabase/postgres:17.6.1.167', '5432/tcp', '57844'),
    createRequest(databaseName, expected.images.get(databaseName), '5432/tcp', '57845'),
    createRequest(`supabase_studio_${projectId}`, 'studio:latest', '3000/tcp', '57845'),
    createRequest(authName, 'public.ecr.aws/supabase/gotrue:v2.195.1', '', ''),
    publishAll,
  ])
    assert.throws(
      () =>
        rewriteDisposableCreateRequest(
          `/v1.44/containers/create?name=${request.name}`,
          Buffer.from(JSON.stringify(request)),
          expected,
        ),
      /Refusing/u,
    );
});

test('proxy refuses privileged host access, extra mounts, and excessive resource allocation', () => {
  const name = `supabase_db_${projectId}`;
  const unsafeRequests = [
    (() => {
      const value = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
      value.HostConfig.Privileged = true;
      return value;
    })(),
    (() => {
      const value = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
      value.HostConfig.Binds.push('/:/host:rw');
      return value;
    })(),
    (() => {
      const value = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
      value.HostConfig.PidMode = 'host';
      return value;
    })(),
    (() => {
      const value = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
      value.NetworkingConfig = { EndpointsConfig: { protected: {} } };
      return value;
    })(),
    (() => {
      const value = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
      value.HostConfig.Memory = 2_147_483_648;
      return value;
    })(),
    (() => {
      const value = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
      value.HostConfig.MemorySwap = 4_294_967_296;
      return value;
    })(),
    (() => {
      const value = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
      value.HostConfig.PidsLimit = 16_384;
      return value;
    })(),
  ];
  for (const [index, request] of unsafeRequests.entries())
    assert.throws(
      () =>
        rewriteDisposableCreateRequest(
          `/v1.44/containers/create?name=${request.name}`,
          Buffer.from(JSON.stringify(request)),
          expected,
        ),
      /Refusing/u,
      `unsafe request ${index + 1} must be rejected`,
    );
});

test('proxy refuses mismatched ownership and leaves unrelated creates unchanged', () => {
  const name = `supabase_db_${projectId}`;
  const mismatched = createRequest(name, expected.images.get(name), '5432/tcp', '57844');
  mismatched.Config.Labels['com.supabase.cli.workdir'] = `${workdir}-other`;
  assert.throws(
    () =>
      rewriteDisposableCreateRequest(
        `/v1.44/containers/create?name=${name}`,
        Buffer.from(JSON.stringify(mismatched)),
        expected,
      ),
    /different ownership labels/u,
  );
  const foreignBody = Buffer.from(JSON.stringify({ Config: { Image: 'unrelated' } }));
  assert.deepEqual(
    rewriteDisposableCreateRequest(
      '/v1.44/containers/create?name=unrelated',
      foreignBody,
      expected,
    ),
    { body: foreignBody, bindings: [] },
  );
});

test('proxy forwards reads to the verified upstream Docker socket', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rcss-docker-proxy-test-'));
  const upstreamSocket = join(directory, 'upstream.sock');
  const proxySocket = join(directory, 'proxy.sock');
  const upstream = createServer((incoming, outgoing) => {
    outgoing.writeHead(200, { 'content-type': 'application/json' });
    outgoing.end(JSON.stringify({ path: incoming.url }));
  });
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(upstreamSocket, resolve);
  });
  let proxy;
  try {
    proxy = await createDisposableDockerProxy(proxySocket, upstreamSocket, expected);
    const responseBody = await new Promise((resolve, reject) => {
      const outgoing = request({ socketPath: proxySocket, path: '/_ping' }, (incoming) => {
        const chunks = [];
        incoming.on('data', (chunk) => chunks.push(chunk));
        incoming.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
      outgoing.once('error', reject);
      outgoing.end();
    });
    assert.deepEqual(JSON.parse(responseBody), { path: '/_ping' });
  } finally {
    proxy?.server.close();
    upstream.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('proxy returns Docker not-found for excluded satellite restart without contacting the Engine', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rcss-docker-proxy-test-'));
  const upstreamSocket = join(directory, 'upstream.sock');
  const proxySocket = join(directory, 'proxy.sock');
  let upstreamRequests = 0;
  const upstream = createServer(() => {
    upstreamRequests += 1;
  });
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(upstreamSocket, resolve);
  });
  let proxy;
  try {
    proxy = await createDisposableDockerProxy(proxySocket, upstreamSocket, expected);
    const result = await new Promise((resolve, reject) => {
      const outgoing = request(
        {
          socketPath: proxySocket,
          method: 'POST',
          path: `/v1.44/containers/supabase_storage_${projectId}/restart?t=10`,
        },
        (incoming) => {
          const chunks = [];
          incoming.on('data', (chunk) => chunks.push(chunk));
          incoming.on('end', () =>
            resolve({ status: incoming.statusCode, body: Buffer.concat(chunks).toString('utf8') }),
          );
        },
      );
      outgoing.once('error', reject);
      outgoing.end();
    });
    assert.equal(result.status, 404);
    assert.deepEqual(JSON.parse(result.body), {
      message: `No such container: supabase_storage_${projectId}`,
    });
    assert.equal(upstreamRequests, 0);
  } finally {
    proxy?.server.close();
    await new Promise((resolve) => upstream.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('proxy forwards only an invocation-tracked Docker exec stream to the verified socket', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rcss-docker-exec-proxy-test-'));
  const upstreamSocket = join(directory, 'upstream.sock');
  const proxySocket = join(directory, 'proxy.sock');
  const containerId = 'a'.repeat(64);
  const helperContainerId = 'c'.repeat(64);
  const execId = 'b'.repeat(64);
  const helperName = authMigrationName;
  let upstreamUpgradeCount = 0;
  let upstreamUnexpectedMutationCount = 0;
  let helperAttachContentType;
  const upstreamTunnels = new Set();
  const upstream = createServer((incoming, outgoing) => {
    const path = new URL(incoming.url ?? '/', 'http://docker.local').pathname;
    if (incoming.method === 'POST' && path.endsWith('/containers/create')) {
      const requestedName = new URL(incoming.url ?? '/', 'http://docker.local').searchParams.get(
        'name',
      );
      outgoing.writeHead(201, { 'content-type': 'application/json' });
      outgoing.end(
        JSON.stringify({ Id: requestedName === helperName ? helperContainerId : containerId }),
      );
      return;
    }
    if (incoming.method === 'POST' && path.endsWith('/exec')) {
      outgoing.writeHead(201, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({ Id: execId }));
      return;
    }
    if (incoming.method !== 'GET' && incoming.method !== 'HEAD')
      upstreamUnexpectedMutationCount += 1;
    outgoing.writeHead(404);
    outgoing.end();
  });
  upstream.on('upgrade', (_incoming, socket, head) => {
    upstreamUpgradeCount += 1;
    if (_incoming.url?.includes('/containers/'))
      helperAttachContentType = _incoming.headers['content-type'];
    upstreamTunnels.add(socket);
    socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
    if (head.length && _incoming.url?.includes('/containers/')) socket.write(head);
    socket.on('data', (chunk) => socket.write(chunk));
  });
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(upstreamSocket, resolve);
  });
  let proxy;
  let client;
  let helperTunnelClient;
  try {
    proxy = await createDisposableDockerProxy(proxySocket, upstreamSocket, expected);
    const containerName = `supabase_auth_${projectId}`;
    await new Promise((resolve, reject) => {
      const createBody = createRequest(containerName, expected.images.get(containerName), '', '');
      createBody.HostConfig.PortBindings = {};
      const outgoing = request(
        {
          socketPath: proxySocket,
          method: 'POST',
          path: `/v1.44/containers/create?name=${containerName}`,
          headers: { 'content-type': 'application/json' },
        },
        (incoming) => {
          if (incoming.statusCode !== 201) {
            incoming.resume();
            reject(new Error(`Container create returned ${incoming.statusCode}.`));
            return;
          }
          incoming.resume();
          incoming.on('end', resolve);
        },
      );
      outgoing.once('error', reject);
      outgoing.end(JSON.stringify(createBody));
    });
    await new Promise((resolve, reject) => {
      const helperBody = createRequest(helperName, authMigrationImage, '', '');
      delete helperBody.Config.Labels['com.docker.compose.service'];
      helperBody.Config.Cmd = ['gotrue', 'migrate'];
      helperBody.HostConfig.PortBindings = {};
      const outgoing = request(
        {
          socketPath: proxySocket,
          method: 'POST',
          path: '/v1.44/containers/create',
          headers: { 'content-type': 'application/json' },
        },
        (incoming) => {
          if (incoming.statusCode !== 201) {
            incoming.resume();
            reject(new Error(`Migration helper create returned ${incoming.statusCode}.`));
            return;
          }
          incoming.resume();
          incoming.on('end', resolve);
        },
      );
      outgoing.once('error', reject);
      outgoing.end(JSON.stringify(helperBody));
    });
    await new Promise((resolve, reject) => {
      const outgoing = request(
        {
          socketPath: proxySocket,
          method: 'POST',
          path: `/v1.44/containers/${containerId}/exec`,
          headers: { 'content-type': 'application/json' },
        },
        (incoming) => {
          if (incoming.statusCode !== 201) {
            incoming.resume();
            reject(new Error(`Exec create returned ${incoming.statusCode}.`));
            return;
          }
          incoming.resume();
          incoming.on('end', resolve);
        },
      );
      outgoing.once('error', reject);
      outgoing.end(JSON.stringify({ Cmd: ['true'] }));
    });
    const prefixedMutationStatus = await new Promise((resolve, reject) => {
      const outgoing = request(
        {
          socketPath: proxySocket,
          method: 'POST',
          path: `/unexpected-prefix/v1.44/containers/${containerId}/start`,
        },
        (incoming) => {
          incoming.resume();
          incoming.on('end', () => resolve(incoming.statusCode));
        },
      );
      outgoing.once('error', reject);
      outgoing.end();
    });
    assert.equal(prefixedMutationStatus, 400);
    assert.equal(upstreamUnexpectedMutationCount, 0);
    const normalizedMutationStatus = await new Promise((resolve, reject) => {
      const outgoing = request(
        {
          socketPath: proxySocket,
          method: 'POST',
          path: `/unexpected-prefix/../v1.44/containers/${containerId}/start`,
        },
        (incoming) => {
          incoming.resume();
          incoming.on('end', () => resolve(incoming.statusCode));
        },
      );
      outgoing.once('error', reject);
      outgoing.end();
    });
    assert.equal(normalizedMutationStatus, 400);
    assert.equal(upstreamUnexpectedMutationCount, 0);
    assert.ok(
      proxy.errors.some(
        (entry) =>
          entry.includes('Docker API request rejected method=POST') &&
          entry.includes('path=/unexpected-prefix/v1.44/containers/[id]/start') &&
          entry.includes('reason=Refusing unapproved Docker API mutation.'),
      ),
      'a rejected start request records its safe reason and redacted path',
    );
    const roundTrip = await new Promise((resolve, reject) => {
      client = connect(proxySocket);
      let received = '';
      let upgraded = false;
      const timeout = setTimeout(() => reject(new Error('Docker exec upgrade timed out.')), 3000);
      client.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      client.on('data', (chunk) => {
        received += chunk.toString('utf8');
        if (!upgraded && received.includes('\r\n\r\n')) {
          upgraded = true;
          if (received.startsWith('HTTP/1.1 101 ')) client.write('stream-check');
          else {
            clearTimeout(timeout);
            resolve(received);
          }
        } else if (upgraded && received.endsWith('stream-check')) {
          clearTimeout(timeout);
          resolve(received);
        }
      });
      const body = JSON.stringify({ Detach: false, Tty: false });
      client.write(
        `POST /v1.44/exec/${execId}/start HTTP/1.1\r\nHost: docker.local\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      );
    });
    assert.match(roundTrip, /^HTTP\/1\.1 101 UPGRADED/u);
    assert.ok(roundTrip.endsWith('stream-check'));

    const helperRoundTrip = await new Promise((resolve, reject) => {
      const helperClient = connect(proxySocket);
      helperTunnelClient = helperClient;
      let received = '';
      let upgraded = false;
      const timeout = setTimeout(
        () => reject(new Error('Migration helper attach timed out.')),
        3000,
      );
      helperClient.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      helperClient.on('data', (chunk) => {
        received += chunk.toString('utf8');
        if (!upgraded && received.includes('\r\n\r\n')) {
          upgraded = true;
          if (received.startsWith('HTTP/1.1 101 ')) helperClient.write('helper-stream-check');
          else {
            clearTimeout(timeout);
            resolve(received);
          }
        } else if (upgraded && received.endsWith('helper-stream-check')) {
          clearTimeout(timeout);
          resolve(received);
        }
      });
      helperClient.write(
        `POST /v1.44/containers/${helperContainerId}/attach?stderr=1&stdout=1&stream=1 HTTP/1.1\r\nHost: docker.local\r\nContent-Type: text/plain\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\ninitial-helper-stream`,
      );
      setTimeout(() => helperClient.destroy(), 3100).unref();
    });
    assert.match(helperRoundTrip, /^HTTP\/1\.1 101 UPGRADED/u);
    assert.ok(helperRoundTrip.includes('initial-helper-stream'));
    assert.ok(helperRoundTrip.endsWith('helper-stream-check'));
    assert.equal(helperAttachContentType, 'text/plain');

    const denied = await new Promise((resolve, reject) => {
      const socket = connect(proxySocket);
      let response = '';
      const timeout = setTimeout(
        () => reject(new Error('Rejected Docker upgrade timed out.')),
        3000,
      );
      socket.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      socket.on('data', (chunk) => (response += chunk.toString('utf8')));
      socket.on('close', () => {
        clearTimeout(timeout);
        resolve(response);
      });
      socket.write(
        `POST /v1.44/exec/${'f'.repeat(64)}/start HTTP/1.1\r\nHost: docker.local\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n`,
      );
    });
    assert.match(denied, /^HTTP\/1\.1 403 Forbidden/u);
    assert.ok(
      proxy.errors.some(
        (entry) =>
          entry.includes('Docker upgrade rejected method=POST') &&
          entry.includes('path=/v1.44/exec/[id]/start') &&
          entry.includes('reason=Refusing Docker upgrade outside this invocation'),
      ),
      'a rejected hijack records its safe reason and redacted path',
    );
    const deniedExecOption = await new Promise((resolve, reject) => {
      const socket = connect(proxySocket);
      let response = '';
      const timeout = setTimeout(() => reject(new Error('Rejected exec option timed out.')), 3000);
      socket.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      socket.on('data', (chunk) => (response += chunk.toString('utf8')));
      socket.on('close', () => {
        clearTimeout(timeout);
        resolve(response);
      });
      socket.write(
        `POST /v1.44/exec/${execId}/start?detach=1 HTTP/1.1\r\nHost: docker.local\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n`,
      );
    });
    assert.match(deniedExecOption, /^HTTP\/1\.1 403 Forbidden/u);
    const malformedExecBody = await new Promise((resolve, reject) => {
      const socket = connect(proxySocket);
      let response = '';
      const timeout = setTimeout(() => reject(new Error('Rejected exec body timed out.')), 3000);
      socket.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      socket.on('data', (chunk) => (response += chunk.toString('utf8')));
      socket.on('close', () => {
        clearTimeout(timeout);
        resolve(response);
      });
      socket.write(
        `POST /v1.44/exec/${execId}/start HTTP/1.1\r\nHost: docker.local\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 2\r\n\r\n{}`,
      );
    });
    assert.match(malformedExecBody, /^HTTP\/1\.1 403 Forbidden/u);
    const duplicateExecBody = await new Promise((resolve, reject) => {
      const socket = connect(proxySocket);
      let response = '';
      const timeout = setTimeout(
        () => reject(new Error('Duplicate exec body rejection timed out.')),
        3000,
      );
      socket.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      socket.on('data', (chunk) => (response += chunk.toString('utf8')));
      socket.on('close', () => {
        clearTimeout(timeout);
        resolve(response);
      });
      const body = '{"Detach":false,"Detach":true,"Tty":false}';
      socket.write(
        `POST /v1.44/exec/${execId}/start HTTP/1.1\r\nHost: docker.local\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      );
    });
    assert.match(duplicateExecBody, /^HTTP\/1\.1 403 Forbidden/u);
    const deniedPrefixedExec = await new Promise((resolve, reject) => {
      const socket = connect(proxySocket);
      let response = '';
      const timeout = setTimeout(
        () => reject(new Error('Rejected prefixed exec route timed out.')),
        3000,
      );
      socket.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      socket.on('data', (chunk) => (response += chunk.toString('utf8')));
      socket.on('close', () => {
        clearTimeout(timeout);
        resolve(response);
      });
      socket.write(
        `POST /unexpected-prefix/v1.44/exec/${execId}/start HTTP/1.1\r\nHost: docker.local\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n`,
      );
    });
    assert.match(deniedPrefixedExec, /^HTTP\/1\.1 403 Forbidden/u);
    const truncatedExecBody = await new Promise((resolve, reject) => {
      const socket = connect(proxySocket);
      let response = '';
      const timeout = setTimeout(
        () => reject(new Error('Truncated exec body rejection timed out.')),
        3000,
      );
      socket.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      socket.on('data', (chunk) => (response += chunk.toString('utf8')));
      socket.on('close', () => {
        clearTimeout(timeout);
        resolve(response);
      });
      socket.end(
        `POST /v1.44/exec/${execId}/start HTTP/1.1\r\nHost: docker.local\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 4\r\n\r\n{}`,
      );
    });
    assert.match(truncatedExecBody, /^HTTP\/1\.1 403 Forbidden/u);
    const excessExecBody = await new Promise((resolve, reject) => {
      const socket = connect(proxySocket);
      let response = '';
      const timeout = setTimeout(
        () => reject(new Error('Excess exec body rejection timed out.')),
        3000,
      );
      socket.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      socket.on('data', (chunk) => (response += chunk.toString('utf8')));
      socket.on('close', () => {
        clearTimeout(timeout);
        resolve(response);
      });
      socket.write(
        `POST /v1.44/exec/${execId}/start HTTP/1.1\r\nHost: docker.local\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 2\r\n\r\n{}x`,
      );
    });
    assert.match(excessExecBody, /^HTTP\/1\.1 403 Forbidden/u);
    assert.equal(
      upstreamUpgradeCount,
      2,
      'only the tracked exec and migration helper streams reach Docker',
    );
  } finally {
    client?.destroy();
    helperTunnelClient?.destroy();
    for (const tunnel of upstreamTunnels) tunnel.destroy();
    proxy?.server.closeAllConnections();
    proxy?.server.close();
    upstream.closeAllConnections();
    upstream.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('migration-helper attach survives start and closes when the helper exits', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rcss-docker-helper-lifecycle-test-'));
  const upstreamSocket = join(directory, 'upstream.sock');
  const proxySocket = join(directory, 'proxy.sock');
  const helperName = authMigrationName;
  const helperId = 'd'.repeat(64);
  let helperTunnel;
  let upstreamStartCount = 0;
  const upstream = createServer((incoming, outgoing) => {
    const pathname = new URL(incoming.url ?? '/', 'http://docker.local').pathname;
    if (incoming.method === 'POST' && pathname.endsWith('/containers/create')) {
      outgoing.writeHead(201, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({ Id: helperId }));
      return;
    }
    if (incoming.method === 'POST' && pathname === `/v1.44/containers/${helperId}/start`) {
      upstreamStartCount += 1;
      incoming.resume();
      incoming.on('end', () => {
        outgoing.writeHead(204);
        outgoing.end();
        helperTunnel?.end('migration-complete');
      });
      return;
    }
    outgoing.writeHead(404);
    outgoing.end();
  });
  upstream.on('upgrade', (_incoming, socket) => {
    helperTunnel = socket;
    socket.write(
      'HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.multiplexed-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n',
    );
  });
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(upstreamSocket, resolve);
  });
  let proxy;
  let attachClient;
  try {
    proxy = await createDisposableDockerProxy(proxySocket, upstreamSocket, expected);
    const helperBody = createRequest(helperName, authMigrationImage, '', '');
    delete helperBody.Config.Labels['com.docker.compose.service'];
    helperBody.Config.Cmd = ['gotrue', 'migrate'];
    helperBody.HostConfig.PortBindings = {};
    await new Promise((resolve, reject) => {
      const outgoing = request(
        {
          socketPath: proxySocket,
          method: 'POST',
          path: '/v1.44/containers/create',
          headers: { 'content-type': 'application/json' },
        },
        (incoming) => {
          if (incoming.statusCode !== 201) {
            incoming.resume();
            reject(new Error(`Migration helper create returned ${incoming.statusCode}.`));
            return;
          }
          incoming.resume();
          incoming.on('end', resolve);
        },
      );
      outgoing.once('error', reject);
      outgoing.end(JSON.stringify(helperBody));
    });

    let resolveAttachReady;
    const attachReady = new Promise((resolve) => {
      resolveAttachReady = resolve;
    });
    const attachEnded = new Promise((resolve, reject) => {
      attachClient = connect(proxySocket);
      let received = Buffer.alloc(0);
      let upgraded = false;
      const timeout = setTimeout(
        () => reject(new Error('Migration helper stream did not close.')),
        3000,
      );
      attachClient.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      attachClient.on('data', (chunk) => {
        received = Buffer.concat([received, chunk]);
        if (!upgraded && received.includes('\r\n\r\n')) {
          upgraded = true;
          resolveAttachReady();
        }
      });
      attachClient.on('end', () => {
        clearTimeout(timeout);
        resolve(received.toString('utf8'));
      });
      attachClient.write(
        `POST /v1.44/containers/${helperId}/attach?stderr=1&stdout=1&stream=1 HTTP/1.1\r\nHost: docker.local\r\nContent-Type: text/plain\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n`,
      );
    });

    await attachReady;
    const startStatus = await new Promise((resolve, reject) => {
      const outgoing = request(
        {
          socketPath: proxySocket,
          method: 'POST',
          path: `/v1.44/containers/${helperId}/start`,
        },
        (incoming) => {
          incoming.resume();
          incoming.on('end', () => resolve(incoming.statusCode));
        },
      );
      outgoing.once('error', reject);
      outgoing.end();
    });
    const attachResult = await attachEnded;
    assert.equal(startStatus, 204);
    assert.equal(upstreamStartCount, 1);
    assert.match(attachResult, /^HTTP\/1\.1 101 UPGRADED/u);
    assert.ok(attachResult.endsWith('migration-complete'));
    assert.ok(
      proxy.errors.some(
        (entry) =>
          entry.includes('daemon response: HTTP/1.1 101 UPGRADED header-complete=true') &&
          entry.includes('content-type=application/vnd.docker.multiplexed-stream') &&
          Number(entry.match(/client-bytes-written=(\d+)/u)?.[1] ?? 0) >= 117,
      ),
      'the helper handshake diagnostic distinguishes a complete 101 header',
    );
  } finally {
    attachClient?.destroy();
    if (helperTunnel && !helperTunnel.destroyed) helperTunnel.destroy();
    proxy?.server.close();
    upstream.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('migration-helper diagnostics mark an incomplete 101 header', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rcss-docker-helper-incomplete-test-'));
  const upstreamSocket = join(directory, 'upstream.sock');
  const proxySocket = join(directory, 'proxy.sock');
  const helperId = 'e'.repeat(64);
  let helperTunnel;
  const upstream = createServer((incoming, outgoing) => {
    if (
      incoming.method === 'POST' &&
      new URL(incoming.url ?? '/', 'http://docker.local').pathname === '/v1.44/containers/create'
    ) {
      outgoing.writeHead(201, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({ Id: helperId }));
      return;
    }
    outgoing.writeHead(404);
    outgoing.end();
  });
  upstream.on('upgrade', (_incoming, socket) => {
    helperTunnel = socket;
    socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\n');
  });
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(upstreamSocket, resolve);
  });
  let proxy;
  let client;
  try {
    proxy = await createDisposableDockerProxy(proxySocket, upstreamSocket, expected);
    const helperBody = createRequest(authMigrationName, authMigrationImage, '', '');
    delete helperBody.Config.Labels['com.docker.compose.service'];
    helperBody.Config.Cmd = ['gotrue', 'migrate'];
    helperBody.HostConfig.PortBindings = {};
    await new Promise((resolve, reject) => {
      const outgoing = request(
        {
          socketPath: proxySocket,
          method: 'POST',
          path: '/v1.44/containers/create',
          headers: { 'content-type': 'application/json' },
        },
        (incoming) => {
          incoming.resume();
          incoming.on('end', () =>
            incoming.statusCode === 201 ? resolve() : reject(new Error('Helper create failed.')),
          );
        },
      );
      outgoing.once('error', reject);
      outgoing.end(JSON.stringify(helperBody));
    });
    client = connect(proxySocket);
    client.write(
      `POST /v1.44/containers/${helperId}/attach?stderr=1&stdout=1&stream=1 HTTP/1.1\r\nHost: docker.local\r\nContent-Type: text/plain\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    assert.ok(
      proxy.errors.some(
        (entry) =>
          entry.includes('daemon response: HTTP/1.1 101 UPGRADED header-complete=false') &&
          entry.includes('buffered-bytes=') &&
          !entry.includes('buffered-bytes=0'),
      ),
      'fallback diagnostics distinguish a 101 line without its header terminator',
    );
  } finally {
    client?.destroy();
    helperTunnel?.destroy();
    proxy?.server.closeAllConnections();
    proxy?.server.close();
    upstream.closeAllConnections();
    upstream.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('proxy caps ordinary Docker mutation bodies before forwarding', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rcss-docker-body-proxy-test-'));
  const upstreamSocket = join(directory, 'upstream.sock');
  const proxySocket = join(directory, 'proxy.sock');
  let upstreamMutationCount = 0;
  const upstream = createServer((incoming, outgoing) => {
    if (incoming.method !== 'GET') upstreamMutationCount += 1;
    outgoing.writeHead(200);
    outgoing.end('{}');
  });
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(upstreamSocket, resolve);
  });
  let proxy;
  try {
    proxy = await createDisposableDockerProxy(proxySocket, upstreamSocket, expected);
    const response = await new Promise((resolve, reject) => {
      const outgoing = request(
        { socketPath: proxySocket, method: 'POST', path: '/v1.44/containers/create' },
        (incoming) => {
          incoming.resume();
          incoming.on('end', () => resolve(incoming.statusCode));
        },
      );
      outgoing.once('error', reject);
      outgoing.end('x'.repeat(1024 * 1024 + 1));
    });
    assert.equal(response, 413);
    assert.equal(upstreamMutationCount, 0);
  } finally {
    proxy?.server.closeAllConnections();
    proxy?.server.close();
    upstream.closeAllConnections();
    upstream.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('proxy rejects oversized Docker API headers before forwarding', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rcss-docker-header-proxy-test-'));
  const upstreamSocket = join(directory, 'upstream.sock');
  const proxySocket = join(directory, 'proxy.sock');
  let upstreamRequestCount = 0;
  const upstream = createServer((_incoming, outgoing) => {
    upstreamRequestCount += 1;
    outgoing.writeHead(200);
    outgoing.end();
  });
  await new Promise((resolve, reject) => {
    upstream.once('error', reject);
    upstream.listen(upstreamSocket, resolve);
  });
  let proxy;
  try {
    proxy = await createDisposableDockerProxy(proxySocket, upstreamSocket, expected);
    const response = await new Promise((resolve, reject) => {
      const socket = connect(proxySocket);
      let text = '';
      const timeout = setTimeout(
        () => reject(new Error('Oversized header rejection timed out.')),
        3000,
      );
      socket.on('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      socket.on('data', (chunk) => (text += chunk.toString('utf8')));
      socket.on('close', () => {
        clearTimeout(timeout);
        resolve(text);
      });
      socket.write(
        `GET /_ping HTTP/1.1\r\nHost: docker\r\nX-Large: ${'x'.repeat(20 * 1024)}\r\n\r\n`,
      );
    });
    assert.match(response, /^HTTP\/1\.1 431 /u);
    assert.equal(upstreamRequestCount, 0);
  } finally {
    proxy?.server.closeAllConnections();
    proxy?.server.close();
    upstream.closeAllConnections();
    upstream.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
