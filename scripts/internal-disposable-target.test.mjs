import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { validateInternalProfile, verifyInternalTarget } from './internal-disposable-target.mjs';

const projectId = 'rcss-s14-internal-rehearsal-20261026-a1b2c3d4';
const networkName = `${projectId}-net`;
const networkId = 'a'.repeat(64);
const dbId = 'b'.repeat(64);
const dbContainer = `${projectId}-db`;
const databaseVolume = `${projectId}-db-data`;
const image = 'public.ecr.aws/supabase/postgres:17.11.0.003';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'rcss-internal-guard-'));
  const projectDir = join(root, 'workdir');
  mkdirSync(join(projectDir, 'supabase'), { recursive: true });
  writeFileSync(join(projectDir, 'supabase', 'config.toml'), `project_id = "${projectId}"\n`);
  const profile = {
    projectId,
    workdir: projectDir,
    networkName,
    networkId,
    database: 'rcss_working_rehearsal',
    systemIdentifier: '7699522281859637286',
    serverVersionNum: 170011,
    migrationCount: 111,
    latestMigration: '20261102220000',
    dbContainer,
    dbHostname: 'db',
    databaseVolume,
    containers: [{ name: dbContainer, id: dbId, image }],
  };
  profile.containers[0].imageId = `sha256:${'d'.repeat(64)}`;
  const container = {
    Id: dbId,
    Name: `/${dbContainer}`,
    Config: {
      Image: image,
      Labels: {
        'rcss.internal.project': projectId,
        'rcss.internal.workdir': resolve(projectDir),
        'com.supabase.cli.project': projectId,
        'com.supabase.cli.workdir': resolve(projectDir),
      },
    },
    HostConfig: { PortBindings: {} },
    Mounts: [{ Type: 'volume', Name: databaseVolume, Destination: '/var/lib/postgresql/data' }],
    Image: profile.containers[0].imageId,
    NetworkSettings: {
      Ports: { '5432/tcp': null },
      Networks: { [networkName]: { Aliases: ['db', dbContainer] } },
    },
    State: { Status: 'running' },
  };
  const network = {
    Id: networkId,
    Driver: 'bridge',
    Internal: true,
    Labels: {
      'rcss.internal.project': projectId,
      'rcss.internal.workdir': resolve(projectDir),
    },
    Containers: { [dbId]: { Name: dbContainer } },
  };
  const run = (_command, args) => {
    if (args[0] === 'inspect' && args[1] === dbId) return JSON.stringify([container]);
    if (args[0] === 'network' && args[1] === 'inspect' && args[2] === networkName)
      return JSON.stringify([network]);
    if (args[0] === 'volume' && args[1] === 'inspect' && args[2] === databaseVolume)
      return JSON.stringify([
        {
          Name: databaseVolume,
          Labels: {
            'com.docker.compose.project': projectId,
            'com.supabase.cli.project': projectId,
          },
        },
      ]);
    if (args[0] === 'exec' && args[1] === dbId) {
      const query = args.at(-1);
      if (query.includes('current_database()'))
        return 'rcss_working_rehearsal|7699522281859637286|170011';
      if (query.includes('to_regclass')) return 'f';
      if (query.includes('to_regprocedure')) return 't';
      if (query.includes('select version::text')) return profile.migrationVersions.join('\n');
      return '111|20261102220000';
    }
    throw new Error(`unexpected docker invocation ${args.join(' ')}`);
  };
  return { root, projectDir, profile, container, network, run };
}

function applyPlatformManifest(profile, container) {
  profile.migrationVersions = [
    ...Array.from({ length: 110 }, (_, index) => String(20261005000000 + index)),
    '20261102220000',
  ];
  profile.migrationVersionsSha256 = createHash('sha256')
    .update(profile.migrationVersions.join('\n'))
    .digest('hex');
  profile.containers[0].imageId =
    'sha256:7374d196da7e301512cc5329e18040e0f7bb856287b323777cdadecccbc6c7e4';
  if (container) container.Image = profile.containers[0].imageId;
}

test('internal profile requires explicit, unique, complete operator facts', () => {
  const { root, profile } = fixture();
  try {
    assert.equal(validateInternalProfile(profile, profile.workdir), profile);
    assert.throws(
      () => validateInternalProfile({ ...profile, networkId: undefined }),
      /networkId/u,
    );
    assert.throws(() => validateInternalProfile(profile, '/some/other/workdir'), /workdir/u);
    assert.throws(
      () => validateInternalProfile({ ...profile, projectId: 'remote-shop-control-system' }),
      /project ID/u,
    );
    assert.throws(
      () =>
        validateInternalProfile({
          ...profile,
          containers: [{ ...profile.containers[0], id: 'short' }],
        }),
      /full ID/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('internal target accepts only exact internal network, containers and DB identity', () => {
  const { root, profile, run } = fixture();
  try {
    const evidence = verifyInternalTarget(profile, { run, expectedWorkdir: profile.workdir });
    assert.equal(evidence.networkId, networkId);
    assert.equal(
      evidence.databaseIdentity,
      'rcss_working_rehearsal|7699522281859637286|170011|111|20261102220000',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('internal target verifies the installed Sprint 4C financial position reader', () => {
  const { root, profile, run } = fixture();
  profile.readerSignature = 'public.owner_financial_position_v1(uuid,date)';
  try {
    const result = verifyInternalTarget(profile, { run, expectedWorkdir: profile.workdir });
    assert.equal(result.readerInstalled, true);
    assert.throws(
      () => validateInternalProfile({ ...profile, readerSignature: 'public.other_reader(uuid)' }),
      /accepted Sprint 4C reader/u,
    );
    assert.throws(
      () =>
        verifyInternalTarget(profile, {
          run: (_command, args) =>
            args[0] === 'exec' && args.at(-1).includes('to_regprocedure')
              ? 'f'
              : run(_command, args),
          expectedWorkdir: profile.workdir,
        }),
      /not installed/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('internal target verifies an explicit empty database before restore', () => {
  const { root, profile, run } = fixture();
  profile.migrationCount = 0;
  profile.latestMigration = 'none';
  const emptyRun = (_command, args) => {
    if (args[0] === 'exec' && args.at(-1).includes('current_database()'))
      return 'rcss_working_rehearsal|7699522281859637286|170011';
    if (args[0] === 'exec' && args.at(-1).includes('to_regclass')) return 'f';
    return run(_command, args);
  };
  try {
    assert.match(
      verifyInternalTarget(profile, { run: emptyRun, expectedWorkdir: profile.workdir })
        .databaseIdentity,
      /\|0\|none$/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('internal target fails closed on any published port', () => {
  const { root, profile, container, run } = fixture();
  container.HostConfig.PortBindings = { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: '54442' }] };
  try {
    assert.throws(
      () => verifyInternalTarget(profile, { run, expectedWorkdir: profile.workdir }),
      /published port bindings differ/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('internal target verifies exact database volume identity and project ownership labels', () => {
  const { root, profile, container, run } = fixture();
  try {
    assert.equal(
      verifyInternalTarget(profile, {
        run,
        expectedWorkdir: profile.workdir,
      }).databaseIdentity.startsWith(profile.database),
      true,
    );
    container.Mounts[0].Name = 'unrelated-volume';
    assert.throws(
      () => verifyInternalTarget(profile, { run, expectedWorkdir: profile.workdir }),
      /storage volume/u,
    );
    container.Mounts[0].Name = databaseVolume;
    assert.throws(
      () =>
        verifyInternalTarget(profile, {
          run: (_command, args) =>
            args[0] === 'volume'
              ? JSON.stringify([{ Name: databaseVolume, Labels: {} }])
              : run(_command, args),
          expectedWorkdir: profile.workdir,
        }),
      /volume ownership labels/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('internal target fails closed on an external network or unexpected membership', () => {
  const { root, profile, network, run } = fixture();
  network.Internal = false;
  try {
    assert.throws(
      () => verifyInternalTarget(profile, { run, expectedWorkdir: profile.workdir }),
      /driver\/isolation mode/u,
    );
    network.Internal = true;
    network.Containers['c'.repeat(64)] = { Name: 'unlisted' };
    assert.throws(
      () => verifyInternalTarget(profile, { run, expectedWorkdir: profile.workdir }),
      /membership/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('internal target fails closed when an unlisted runner joins the network', () => {
  const { root, profile, network, run } = fixture();
  network.Containers['c'.repeat(64)] = { Name: 'unverified-runner' };
  try {
    assert.throws(
      () => verifyInternalTarget(profile, { run, expectedWorkdir: profile.workdir }),
      /membership/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Supabase target verifies a distinct bridge and only explicitly profiled loopback services', () => {
  const { root, profile, container, network, run } = fixture();
  const apiId = 'c'.repeat(64);
  const apiName = `${projectId}-api`;
  const api = {
    Id: apiId,
    Name: `/${apiName}`,
    Config: {
      Image: 'public.ecr.aws/supabase/kong:2.8.1',
      Labels: {
        'com.supabase.cli.project': projectId,
        'com.supabase.cli.workdir': resolve(profile.workdir),
      },
    },
    HostConfig: {
      PortBindings: { '8000/tcp': [{ HostIp: '127.0.0.1', HostPort: '55441' }] },
      Memory: 268435456,
      NanoCpus: 500000000,
    },
    Image: `sha256:${'e'.repeat(64)}`,
    NetworkSettings: { Networks: { [networkName]: { Aliases: [apiName] } } },
    State: { Status: 'running' },
  };
  applyPlatformManifest(profile, container);
  profile.networkInternal = false;
  profile.platformLabelMode = 'supabase';
  profile.requireHostLoopbackBindings = true;
  profile.requireLoopbackBindings = true;
  profile.networkOptions = {
    'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1',
    'com.docker.network.enable_ipv4': 'true',
    'com.docker.network.enable_ipv6': 'false',
  };
  profile.resourceLimits = { memoryBytes: 536870912, nanoCpus: 1000000000 };
  network.Options = { ...profile.networkOptions };
  profile.apiContainer = apiName;
  profile.containers[0].memoryBytes = 268435456;
  profile.containers[0].nanoCpus = 500000000;
  profile.containers[0].publishedPorts = [
    { containerPort: '5432/tcp', hostIp: '127.0.0.1', hostPort: '55442' },
  ];
  profile.containers.push({
    name: apiName,
    id: apiId,
    image: api.Config.Image,
    imageId: api.Image,
    memoryBytes: 268435456,
    nanoCpus: 500000000,
    publishedPorts: [{ containerPort: '8000/tcp', hostIp: '127.0.0.1', hostPort: '55441' }],
  });
  container.Config.Labels = {
    'com.supabase.cli.project': projectId,
    'com.supabase.cli.workdir': resolve(profile.workdir),
  };
  container.HostConfig.PortBindings = {
    '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55442' }],
  };
  container.HostConfig.Memory = 268435456;
  container.HostConfig.NanoCpus = 500000000;
  network.Internal = false;
  network.Containers = {
    [dbId]: { Name: dbContainer },
    [apiId]: { Name: apiName },
  };
  const supabaseRun = (_command, args) => {
    if (args[0] === 'inspect' && args[1] === apiId) return JSON.stringify([api]);
    return run(_command, args);
  };
  try {
    const evidence = verifyInternalTarget(profile, {
      run: supabaseRun,
      expectedWorkdir: profile.workdir,
    });
    assert.equal(evidence.networkId, networkId);
    assert.equal(evidence.containers.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Supabase target pins PostgreSQL 17.11 image identity and complete ordered migrations', () => {
  const { root, profile, container, run } = fixture();
  applyPlatformManifest(profile, container);
  profile.platformLabelMode = 'supabase';
  try {
    assert.doesNotThrow(() => validateInternalProfile(profile, profile.workdir));
    assert.throws(
      () =>
        validateInternalProfile(
          {
            ...profile,
            serverVersionNum: 170006,
            containers: [
              {
                ...profile.containers[0],
                image: 'public.ecr.aws/supabase/postgres:17.6.1.158',
                imageId: `sha256:${'a'.repeat(64)}`,
              },
            ],
          },
          profile.workdir,
        ),
      /PostgreSQL 17\.11/u,
    );
    assert.throws(
      () => validateInternalProfile({ ...profile, migrationVersionsSha256: '0'.repeat(64) }),
      /migration manifest/u,
    );
    assert.throws(
      () =>
        verifyInternalTarget(profile, {
          run: (_command, args) =>
            args[0] === 'exec' && args.at(-1).includes('select version::text')
              ? [
                  profile.migrationVersions[1],
                  profile.migrationVersions[0],
                  ...profile.migrationVersions.slice(2),
                ].join('\n')
              : run(_command, args),
          expectedWorkdir: profile.workdir,
        }),
      /ordered migration ledger/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function supabaseAllInterfaceFixture({ hostIp, allow }) {
  const { root, profile, container, network, run } = fixture();
  const apiId = 'c'.repeat(64);
  const apiName = `${projectId}-api`;
  const api = {
    Id: apiId,
    Name: `/${apiName}`,
    Config: {
      Image: 'public.ecr.aws/supabase/kong:2.8.1',
      Labels: {
        'com.supabase.cli.project': projectId,
        'com.supabase.cli.workdir': resolve(profile.workdir),
      },
    },
    HostConfig: {
      PortBindings: { '8000/tcp': [{ HostIp: hostIp, HostPort: '55441' }] },
      Memory: 268435456,
      NanoCpus: 500000000,
    },
    Image: `sha256:${'e'.repeat(64)}`,
    NetworkSettings: { Networks: { [networkName]: { Aliases: [apiName] } } },
    State: { Status: 'running' },
  };
  applyPlatformManifest(profile, container);
  profile.networkInternal = false;
  profile.platformLabelMode = 'supabase';
  profile.requireHostLoopbackBindings = true;
  profile.requireLoopbackBindings = false;
  if (allow !== undefined) profile.allowDockerDesktopAllInterfaceBindings = allow;
  profile.networkOptions = {
    'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1',
    'com.docker.network.enable_ipv4': 'true',
    'com.docker.network.enable_ipv6': 'false',
  };
  network.Options = { ...profile.networkOptions };
  profile.apiContainer = apiName;
  profile.containers[0].publishedPorts = [
    { containerPort: '5432/tcp', hostIp: hostIp, hostPort: '55442' },
  ];
  profile.containers.push({
    name: apiName,
    id: apiId,
    image: api.Config.Image,
    imageId: api.Image,
    publishedPorts: [{ containerPort: '8000/tcp', hostIp: hostIp, hostPort: '55441' }],
  });
  container.Config.Labels = {
    'com.supabase.cli.project': projectId,
    'com.supabase.cli.workdir': resolve(profile.workdir),
  };
  container.HostConfig.PortBindings = {
    '5432/tcp': [{ HostIp: hostIp, HostPort: '55442' }],
  };
  container.HostConfig.Memory = 268435456;
  container.HostConfig.NanoCpus = 500000000;
  network.Internal = false;
  network.Containers = {
    [dbId]: { Name: dbContainer },
    [apiId]: { Name: apiName },
  };
  const supabaseRun = (_command, args) => {
    if (args[0] === 'inspect' && args[1] === apiId) return JSON.stringify([api]);
    return run(_command, args);
  };
  return { root, profile, supabaseRun };
}

test('Docker Desktop all-interface publishing is accepted only with an explicit profile acknowledgement', () => {
  const ok = supabaseAllInterfaceFixture({ hostIp: '', allow: true });
  try {
    const evidence = verifyInternalTarget(ok.profile, {
      run: ok.supabaseRun,
      expectedWorkdir: ok.profile.workdir,
    });
    assert.equal(evidence.containers.length, 2);
  } finally {
    rmSync(ok.root, { recursive: true, force: true });
  }
  for (const [hostIp, allow] of [
    ['', undefined],
    ['', false],
    ['0.0.0.0', true],
    ['::', true],
    ['192.168.1.20', true],
  ]) {
    const bad = supabaseAllInterfaceFixture({ hostIp, allow });
    try {
      assert.throws(
        () =>
          verifyInternalTarget(bad.profile, {
            run: bad.supabaseRun,
            expectedWorkdir: bad.profile.workdir,
          }),
        /public or non-loopback port binding/u,
        `host IP ${JSON.stringify(hostIp)} with allowance ${String(allow)} must be refused`,
      );
    } finally {
      rmSync(bad.root, { recursive: true, force: true });
    }
  }
});

test('the all-interface allowance cannot be combined with another platform profile or a non-boolean', () => {
  const a = supabaseAllInterfaceFixture({ hostIp: '', allow: true });
  try {
    a.profile.platformLabelMode = 'internal';
    assert.throws(
      () => validateInternalProfile(a.profile, a.profile.workdir),
      /requires the separately identified Supabase platform profile/u,
    );
    a.profile.platformLabelMode = 'supabase';
    a.profile.allowDockerDesktopAllInterfaceBindings = 'yes';
    assert.throws(() => validateInternalProfile(a.profile, a.profile.workdir), /explicit boolean/u);
  } finally {
    rmSync(a.root, { recursive: true, force: true });
  }
});

test('Supabase target rejects any port beyond its exact database and API profile', () => {
  const { root, profile, container, network, run } = fixture();
  const apiId = 'c'.repeat(64);
  const apiName = `${projectId}-api`;
  const api = {
    Id: apiId,
    Name: `/${apiName}`,
    Config: {
      Image: 'public.ecr.aws/supabase/kong:2.8.1',
      Labels: {
        'com.supabase.cli.project': projectId,
        'com.supabase.cli.workdir': resolve(profile.workdir),
      },
    },
    HostConfig: {
      PortBindings: { '8000/tcp': [{ HostIp: '127.0.0.1', HostPort: '55441' }] },
      Memory: 268435456,
      NanoCpus: 500000000,
    },
    Image: `sha256:${'e'.repeat(64)}`,
    NetworkSettings: { Networks: { [networkName]: { Aliases: [apiName] } } },
    State: { Status: 'running' },
  };
  applyPlatformManifest(profile, container);
  profile.networkInternal = false;
  profile.platformLabelMode = 'supabase';
  profile.requireHostLoopbackBindings = true;
  profile.requireLoopbackBindings = true;
  profile.networkOptions = {
    'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1',
    'com.docker.network.enable_ipv4': 'true',
    'com.docker.network.enable_ipv6': 'false',
  };
  profile.resourceLimits = { memoryBytes: 536870912, nanoCpus: 1000000000 };
  network.Options = { ...profile.networkOptions };
  profile.apiContainer = apiName;
  profile.containers[0].memoryBytes = 268435456;
  profile.containers[0].nanoCpus = 500000000;
  profile.containers[0].publishedPorts = [
    { containerPort: '5432/tcp', hostIp: '127.0.0.1', hostPort: '55442' },
  ];
  profile.containers.push({
    name: apiName,
    id: apiId,
    image: api.Config.Image,
    imageId: api.Image,
    memoryBytes: 268435456,
    nanoCpus: 500000000,
    publishedPorts: [{ containerPort: '8000/tcp', hostIp: '127.0.0.1', hostPort: '55441' }],
  });
  container.Config.Labels = {
    'com.supabase.cli.project': projectId,
    'com.supabase.cli.workdir': resolve(profile.workdir),
  };
  container.HostConfig.PortBindings = {
    '5432/tcp': [
      { HostIp: '127.0.0.1', HostPort: '55442' },
      { HostIp: '0.0.0.0', HostPort: '55443' },
    ],
  };
  network.Internal = false;
  network.Containers = {
    [dbId]: { Name: dbContainer },
    [apiId]: { Name: apiName },
  };
  const supabaseRun = (_command, args) => {
    if (args[0] === 'inspect' && args[1] === apiId) return JSON.stringify([api]);
    return run(_command, args);
  };
  try {
    assert.throws(
      () =>
        verifyInternalTarget(profile, {
          run: supabaseRun,
          expectedWorkdir: profile.workdir,
        }),
      /public or non-loopback port binding/u,
    );
    container.HostConfig.PortBindings = {
      '5432/tcp': [{ HostIp: '::', HostPort: '55442' }],
    };
    assert.throws(
      () =>
        verifyInternalTarget(profile, {
          run: supabaseRun,
          expectedWorkdir: profile.workdir,
        }),
      /public or non-loopback port binding/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('internal target fails closed on Docker labels and live database mismatch', () => {
  const { root, profile, container, run } = fixture();
  const original = container.Config.Labels['com.supabase.cli.workdir'];
  container.Config.Labels['com.supabase.cli.workdir'] = '/tmp/wrong';
  try {
    assert.throws(
      () => verifyInternalTarget(profile, { run, expectedWorkdir: profile.workdir }),
      /labels mismatch/u,
    );
    container.Config.Labels['com.supabase.cli.workdir'] = original;
    const wrongDbRun = (_command, args) =>
      args[0] === 'exec' && args.at(-1).includes('current_database()')
        ? 'postgres|1111111111111111111|170011'
        : run(_command, args);
    assert.throws(
      () => verifyInternalTarget(profile, { run: wrongDbRun, expectedWorkdir: profile.workdir }),
      /database identity/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
