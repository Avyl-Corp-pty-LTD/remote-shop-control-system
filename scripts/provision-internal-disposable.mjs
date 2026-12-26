import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { mkdtempSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import {
  loadInternalProfile,
  migrationVersionsSha256,
  verifyInternalTarget,
} from './internal-disposable-target.mjs';
import { createDisposableDockerProxy } from './internal-disposable-docker-proxy.mjs';
import { assertNoSymlinkWorkdirAncestors } from './internal-disposable-workdir.mjs';
import { runBoundedProcess as runAsync } from './internal-disposable-process.mjs';
import {
  assertExactMigrationLedger,
  assertProjectVolume,
  assertPublishedEndpoint,
  assertRequiredExtensions,
  assertStableProvisionedIdentity,
  containersCreatedForProject,
  inspectStableDockerContainers,
  internalDisposableExcludedServices,
  prepareInternalDisposableConfig,
  platformRoleTimeoutSql,
  redactProvisioningOutput,
  selectMigrationVersions,
  selectUnusedNetworkSubnet,
  sanitizeProvisioningFailure,
  setSectionBoolean,
  setSectionPort,
  volumesCreatedForProject,
} from './internal-disposable-provisioning-contract.mjs';

const [
  projectId,
  requestedWorkdir,
  apiPortArg,
  dbPortArg,
  repoRoot = process.cwd(),
  migrationModeArg,
] = process.argv.slice(2);
const allowedRoot = '/private/tmp/rcss-s14-internal';
const pgImage = 'public.ecr.aws/supabase/postgres:17.11.0.003';
const cliPgImage = 'public.ecr.aws/supabase/postgres:17.6.1.158';
const disabledOptionalSections = ['realtime', 'studio', 'local_smtp', 'edge_runtime', 'analytics'];

if (!projectId || !requestedWorkdir || !apiPortArg || !dbPortArg)
  throw new Error(
    'Usage: node scripts/provision-internal-disposable.mjs <unique-project-id> <new-workdir> <api-port> <db-port> [repo-root] [--prefix-104|--prefix-245]',
  );
if (migrationModeArg !== undefined && !['--prefix-104', '--prefix-245'].includes(migrationModeArg))
  throw new Error('Refusing provisioning: unknown migration mode.');
const prefix104 = migrationModeArg === '--prefix-104';
const prefixMode = migrationModeArg !== undefined;
const prefixLength = prefix104 ? 104 : migrationModeArg === '--prefix-245' ? 245 : null;
if (!/^rcss-s14-internal-[a-z0-9-]{8,}$/u.test(projectId) || projectId.length > 40)
  throw new Error(
    'Refusing provisioning: project ID must use the RCSS internal prefix and be at most 40 characters.',
  );
const workdir = resolve(requestedWorkdir);
const apiPort = parsePort(apiPortArg, 'API');
const dbPort = parsePort(dbPortArg, 'database');
if (apiPort === dbPort)
  throw new Error('Refusing provisioning: API and database ports must differ.');
if (!workdir.startsWith(`${allowedRoot}${sep}`) || existsSync(workdir))
  throw new Error(`Refusing provisioning: workdir must be a new child of ${allowedRoot}.`);
assertNoSymlinkWorkdirAncestors(workdir, allowedRoot);
const networkName = `${projectId}-net`;
const dbContainerName = `supabase_db_${projectId}`;
const apiContainerName = `supabase_kong_${projectId}`;
const authContainerName = `supabase_auth_${projectId}`;
const authMigrationContainerName = `supabase_auth_migrate_${projectId}`;
const storageMigrationContainerName = `supabase_storage_migrate_${projectId}`;
const restContainerName = `supabase_rest_${projectId}`;
const authMigrationImage = 'public.ecr.aws/supabase/gotrue:v2.195.0';
const storageMigrationImage = 'public.ecr.aws/supabase/storage-api:v1.69.0';
const networkOptions = {
  'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1',
  'com.docker.network.enable_ipv4': 'true',
  'com.docker.network.enable_ipv6': 'false',
};
const profilePath = resolve(workdir, 'internal-target.json');
const lockPath = resolve(allowedRoot, `.${projectId}.provision.lock`);
let createdNetworkId;
let workdirCreated = false;
let provisioningStarted = false;
let projectLockFd;
let preexistingContainerIds = new Set();
let preexistingVolumeNames = new Set();
let preexistingNetworkNames = new Set();
let dockerProxy;
let dockerConfig;
let dockerEnv;
let cliContext;
let directDockerEnv;

function parsePort(value, label) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error(
      `Refusing provisioning: ${label} port must be an unused unprivileged TCP port.`,
    );
  return port;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    ...options,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const safeDetail =
      (command === 'docker' && args[0] === 'network' && args[1] === 'create') ||
      (command === 'pnpm' && args.includes('start'))
        ? ` ${sanitizeProvisioningFailure(`${result.stdout}\n${result.stderr}`)}`
        : '';
    throw new Error(
      `${command} ${args.join(' ')} failed (${result.status ?? 'signal'}).${safeDetail}`,
    );
  }
  return result.stdout.trim();
}

function docker(args) {
  if (!cliContext || !directDockerEnv)
    throw new Error('Refusing Docker access before verifying a local Docker context.');
  return run('docker', ['--context', cliContext, ...args], { env: directDockerEnv });
}

async function directDocker(args, timeoutMs = 5_000) {
  return runAsync('docker', ['--context', cliContext, ...args], {
    env: directDockerEnv,
    timeoutMs,
  });
}

async function capturePostgresActivity() {
  const query = `select coalesce(json_agg(row_to_json(activity)), '[]'::json)::text
    from (select pid,leader_pid,application_name,client_addr::text,state,wait_event_type,wait_event,
      backend_xid::text,extract(epoch from clock_timestamp()-xact_start)::bigint as transaction_age_seconds,
      extract(epoch from clock_timestamp()-query_start)::bigint as query_age_seconds,
      pg_blocking_pids(pid) as blocking_pids,left(query,1200) as query
      from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()
      order by query_start nulls last limit 30) activity`;
  const [activity, lifecycle] = await Promise.all([
    directDocker(
      [
        'exec',
        dbContainerName,
        'psql',
        '-X',
        '-U',
        'supabase_admin',
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
        '-Atc',
        query,
      ],
      4_000,
    ).catch((error) => `activity-unavailable: ${error.message}`),
    directDocker(
      [
        'inspect',
        '--format',
        '{{.Id}}|{{.State.Status}}|{{.State.ExitCode}}|{{.State.OOMKilled}}|{{.State.Error}}|{{.RestartCount}}',
        dbContainerName,
        apiContainerName,
      ],
      4_000,
    ).catch((error) => `lifecycle-unavailable: ${error.message}`),
  ]);
  return {
    at: new Date().toISOString(),
    activity: redactProvisioningOutput(activity),
    lifecycle: redactProvisioningOutput(lifecycle),
  };
}

async function capturePostgresLogs(since) {
  return directDocker(['logs', '--since', since, '--tail', '250', dbContainerName], 5_000)
    .then((output) => redactProvisioningOutput(output))
    .catch((error) => `postgres-logs-unavailable: ${error.message}`);
}

function sleep(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

function verifiedDockerRunner(command, args, options = {}) {
  if (command !== 'docker' || !cliContext || !directDockerEnv)
    throw new Error('Refusing target guard access before verifying a local Docker context.');
  const result = spawnSync(command, ['--context', cliContext, ...args], {
    ...options,
    timeout: 10_000,
    env: directDockerEnv,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`Verified local Docker command failed (${result.status ?? 'signal'}).`);
  return result.stdout;
}

function verifyLocalDockerContext() {
  directDockerEnv = { ...process.env };
  delete directDockerEnv.DOCKER_HOST;
  delete directDockerEnv.DOCKER_CONTEXT;
  delete directDockerEnv.DOCKER_TLS_VERIFY;
  delete directDockerEnv.DOCKER_CERT_PATH;
  cliContext = run('docker', ['context', 'show'], { env: directDockerEnv });
  const endpoint = run(
    'docker',
    ['context', 'inspect', cliContext, '--format', '{{.Endpoints.docker.Host}}'],
    { env: directDockerEnv },
  );
  if (!endpoint.startsWith('unix://'))
    throw new Error('Refusing provisioning: Docker context must use a local Unix socket.');
}

function releaseProjectLock() {
  if (projectLockFd === undefined) return;
  closeSync(projectLockFd);
  projectLockFd = undefined;
  unlinkSync(lockPath);
}

async function assertPortFree(port) {
  await new Promise((resolvePromise, rejectPromise) => {
    const server = net.createServer();
    server.once('error', () =>
      rejectPromise(new Error(`Refusing provisioning: port ${port} is in use.`)),
    );
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () =>
      server.close((error) => (error ? rejectPromise(error) : resolvePromise())),
    );
  });
}

function sourceMigrationVersions(root) {
  const files = readdirSync(resolve(root, 'supabase/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const versions = files.map((name) => name.slice(0, 14));
  if (
    files.length < 200 ||
    versions.some((version) => !/^\d{14}$/u.test(version)) ||
    new Set(versions).size !== versions.length
  )
    throw new Error('Refusing provisioning: source migration chain is incomplete or ambiguous.');
  return versions;
}

function rollbackNewResources() {
  if (provisioningStarted) {
    const listNewContainerIds = () =>
      docker([
        'ps',
        '-aq',
        '--filter',
        `label=com.supabase.cli.project=${projectId}`,
        '--filter',
        `label=com.supabase.cli.workdir=${workdir}`,
      ])
        .split(/\r?\n/u)
        .filter((id) => id && !preexistingContainerIds.has(id));
    const containers = inspectStableDockerContainers(
      listNewContainerIds,
      (id) => JSON.parse(docker(['inspect', id]))[0],
    );
    const createdContainers = containersCreatedForProject(
      containers,
      projectId,
      workdir,
      preexistingContainerIds,
    );
    for (const container of createdContainers) docker(['rm', '-f', container.Id]);
    const volumeNames = docker([
      'volume',
      'ls',
      '-q',
      '--filter',
      `label=com.docker.compose.project=${projectId}`,
    ])
      .split(/\r?\n/u)
      .filter((name) => name && !preexistingVolumeNames.has(name));
    const inspectedVolumes = volumeNames.flatMap((name) =>
      JSON.parse(docker(['volume', 'inspect', name])),
    );
    const ownedVolumes = volumesCreatedForProject(
      inspectedVolumes,
      projectId,
      workdir,
      preexistingVolumeNames,
    );
    for (const volume of ownedVolumes) {
      docker(['volume', 'rm', volume.Name]);
    }
    let networkIdToRemove = createdNetworkId;
    if (!networkIdToRemove && !preexistingNetworkNames.has(networkName)) {
      try {
        networkIdToRemove = JSON.parse(docker(['network', 'inspect', networkName]))[0].Id;
      } catch {
        networkIdToRemove = null;
      }
    }
    if (networkIdToRemove) {
      const network = JSON.parse(docker(['network', 'inspect', networkIdToRemove]))[0];
      if (
        network.Id !== networkIdToRemove ||
        network.Labels?.['rcss.internal.project'] !== projectId ||
        resolve(network.Labels?.['rcss.internal.workdir'] ?? '') !== workdir
      )
        throw new Error('Refusing cleanup: created network ownership identity changed.');
      docker(['network', 'rm', networkIdToRemove]);
    }
  }
  if (workdirCreated && workdir.startsWith(`${allowedRoot}/`))
    rmSync(workdir, { recursive: true, force: true });
}

try {
  verifyLocalDockerContext();
  await Promise.all([assertPortFree(apiPort), assertPortFree(dbPort)]);

  mkdirSync(allowedRoot, { recursive: true, mode: 0o700 });
  try {
    projectLockFd = openSync(lockPath, 'wx', 0o600);
  } catch (cause) {
    if (cause.code === 'EEXIST')
      throw new Error(
        'Refusing provisioning: another invocation owns this project identity lock.',
        {
          cause,
        },
      );
    throw cause;
  }
  writeSync(projectLockFd, `${JSON.stringify({ projectId, workdir, pid: process.pid })}\n`);

  const existingContainers = docker(['ps', '-a', '--format', '{{.Names}}']).split(/\r?\n/u);
  const existingNetworks = docker(['network', 'ls', '--format', '{{.Name}}']).split(/\r?\n/u);
  const existingVolumes = docker(['volume', 'ls', '--format', '{{.Name}}']).split(/\r?\n/u);
  if (
    existingContainers.some((name) => name.includes(projectId)) ||
    existingNetworks.includes(networkName) ||
    existingVolumes.some((name) => name.includes(projectId))
  )
    throw new Error('Refusing provisioning: project-owned Docker resources already exist.');
  preexistingContainerIds = new Set(docker(['ps', '-aq']).split(/\r?\n/u).filter(Boolean));
  preexistingNetworkNames = new Set(existingNetworks.filter(Boolean));
  preexistingVolumeNames = new Set(existingVolumes.filter(Boolean));
  const existingNetworkIds = docker(['network', 'ls', '-q']).split(/\r?\n/u).filter(Boolean);
  const networkSubnet = selectUnusedNetworkSubnet(
    JSON.parse(docker(['network', 'inspect', ...existingNetworkIds])),
  );
  provisioningStarted = true;

  const configSourcePath = resolve(repoRoot, 'supabase/config.toml');
  const configText = readFileSync(configSourcePath, 'utf8');
  if (!/^major_version\s*=\s*17\s*$/mu.test(configText))
    throw new Error(
      'Refusing provisioning: repository config does not pin PostgreSQL major version 17.',
    );

  mkdirSync(workdir, { recursive: false, mode: 0o700 });
  workdirCreated = true;
  mkdirSync(resolve(workdir, 'supabase'), { recursive: true, mode: 0o700 });
  mkdirSync(resolve(workdir, 'supabase/migrations'), { recursive: true, mode: 0o700 });
  mkdirSync(resolve(workdir, 'supabase/templates'), { recursive: true, mode: 0o700 });
  for (const entry of ['config.toml']) {
    const source = resolve(repoRoot, 'supabase', entry);
    const destination = resolve(workdir, 'supabase', entry);
    if (existsSync(source)) {
      writeFileSync(destination, readFileSync(source), { mode: 0o600 });
    }
  }
  run('cp', [
    '-R',
    `${resolve(repoRoot, 'supabase/templates')}/.`,
    resolve(workdir, 'supabase/templates'),
  ]);

  let config = readFileSync(resolve(workdir, 'supabase/config.toml'), 'utf8');
  const projectLine = config.match(/^project_id\s*=\s*"[^"]+"\s*$/mu);
  if (!projectLine) throw new Error('Repository Supabase config has no project_id to rebind.');
  config = config.replace(projectLine[0], `project_id = "${projectId}"`);
  config = setSectionPort(config, 'api', apiPort);
  config = setSectionPort(config, 'db', dbPort);
  // Supabase start normally applies local migrations and seeds. Keep both disabled until the
  // complete database/API identity has passed the unchanged target guard. Storage remains enabled
  // for its one-shot schema helper, while its persistent service is excluded by CLI image alias.
  config = prepareInternalDisposableConfig(config, disabledOptionalSections);
  writeFileSync(resolve(workdir, 'supabase/config.toml'), config, { mode: 0o600 });
  const platformBaseline = readFileSync(
    resolve(repoRoot, 'supabase/local/sprint-13-3-platform-baseline.sql'),
    'utf8',
  );
  writeFileSync(resolve(workdir, 'supabase/roles.sql'), platformRoleTimeoutSql(platformBaseline), {
    mode: 0o600,
  });
  const canonicalVersions = sourceMigrationVersions(repoRoot);
  const sourceVersions = selectMigrationVersions(canonicalVersions, prefixLength);

  createdNetworkId = docker([
    'network',
    'create',
    '--driver',
    'bridge',
    '--subnet',
    networkSubnet,
    ...Object.entries(networkOptions).flatMap(([key, value]) => ['--opt', `${key}=${value}`]),
    '--label',
    `rcss.internal.project=${projectId}`,
    '--label',
    `rcss.internal.workdir=${workdir}`,
    networkName,
  ]);
  const networkId = createdNetworkId;

  // Supabase CLI owns service creation, project labels, its compose-labeled database volume,
  // credentials and API wiring. The local Docker proxy applies the approved loopback bindings
  // and pins the repository's required PostgreSQL image before any container is created.
  const dockerSocket = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!dockerSocket.startsWith('unix://'))
    throw new Error('Refusing provisioning: Docker must use its local Unix socket.');
  dockerConfig = mkdtempSync(join(tmpdir(), 'rcss-internal-disposable-docker-'));
  const resourcePolicy = new Map([
    [dbContainerName, { memoryBytes: 1024 * 1024 * 1024, nanoCpus: 1_000_000_000, pidsLimit: 512 }],
    [apiContainerName, { memoryBytes: 512 * 1024 * 1024, nanoCpus: 500_000_000, pidsLimit: 128 }],
    [authContainerName, { memoryBytes: 384 * 1024 * 1024, nanoCpus: 250_000_000, pidsLimit: 128 }],
    [restContainerName, { memoryBytes: 384 * 1024 * 1024, nanoCpus: 250_000_000, pidsLimit: 128 }],
  ]);
  const internalCliContext = `rcss-internal-disposable-${process.pid}`;
  dockerEnv = {
    ...process.env,
    DOCKER_CONFIG: dockerConfig,
    DOCKER_CONTEXT: internalCliContext,
  };
  delete dockerEnv.DOCKER_HOST;
  delete dockerEnv.DOCKER_TLS_VERIFY;
  delete dockerEnv.DOCKER_CERT_PATH;
  // This optional pg-delta cache uses host networking and a worktree mount.
  // The disposable config disables it; also remove a possible CLI env override.
  delete dockerEnv.EXPERIMENTAL_PG_DELTA;
  const dockerProxySocket = join(dockerConfig, 'docker.sock');
  dockerProxy = await createDisposableDockerProxy(
    dockerProxySocket,
    dockerSocket.replace(/^unix:\/\//u, ''),
    {
      projectId,
      workdir,
      networkId,
      networkName,
      cliDatabaseImage: cliPgImage,
      databaseImage: pgImage,
      databaseContainer: dbContainerName,
      images: new Map([
        [dbContainerName, cliPgImage],
        [apiContainerName, 'public.ecr.aws/supabase/kong:2.8.1'],
        [authContainerName, authMigrationImage],
        [authMigrationContainerName, authMigrationImage],
        [storageMigrationContainerName, storageMigrationImage],
        [restContainerName, 'public.ecr.aws/supabase/postgrest:v16.1'],
      ]),
      helpers: new Map([
        [authMigrationContainerName, { image: authMigrationImage, command: ['gotrue', 'migrate'] }],
        [
          storageMigrationContainerName,
          { image: storageMigrationImage, command: ['node', 'dist/scripts/migrate-call.js'] },
        ],
      ]),
      serviceNames: new Map([
        ['db', dbContainerName],
        ['kong', apiContainerName],
        ['auth', authContainerName],
        ['rest', restContainerName],
      ]),
      services: new Map([
        [dbContainerName, { containerPort: '5432/tcp', hostPort: String(dbPort) }],
        [apiContainerName, { containerPort: '8000/tcp', hostPort: String(apiPort) }],
      ]),
      servicePolicies: new Map([
        [
          dbContainerName,
          {
            ...resourcePolicy.get(dbContainerName),
            binds: [`${dbContainerName}:/var/lib/postgresql/data`],
          },
        ],
        [
          apiContainerName,
          {
            ...resourcePolicy.get(apiContainerName),
            binds: [
              `${resolve(workdir, 'supabase/templates/confirm-account.html')}:/home/kong/templates/email/invite.html:rw`,
              `${resolve(workdir, 'supabase/templates/sign-in-link.html')}:/home/kong/templates/email/magic_link.html:rw`,
            ],
          },
        ],
        [authContainerName, resourcePolicy.get(authContainerName)],
        [
          authMigrationContainerName,
          { memoryBytes: 384 * 1024 * 1024, nanoCpus: 250_000_000, pidsLimit: 128 },
        ],
        [
          storageMigrationContainerName,
          { memoryBytes: 384 * 1024 * 1024, nanoCpus: 250_000_000, pidsLimit: 128 },
        ],
        [restContainerName, resourcePolicy.get(restContainerName)],
      ]),
      allowedImages: new Set([
        ...[
          'public.ecr.aws/supabase/kong:2.8.1',
          authMigrationImage,
          storageMigrationImage,
          'public.ecr.aws/supabase/postgrest:v16.1',
        ],
        pgImage,
      ]),
    },
  );
  run(
    'docker',
    ['context', 'create', internalCliContext, '--docker', `host=${dockerProxy.endpoint}`],
    {
      env: dockerEnv,
    },
  );
  try {
    await runAsync(
      'pnpm',
      [
        'exec',
        'supabase',
        '--workdir',
        workdir,
        'start',
        '--network-id',
        networkName,
        '--exclude',
        internalDisposableExcludedServices.join(','),
        '--yes',
        '--debug',
      ],
      { cwd: repoRoot, env: dockerEnv },
    );
  } catch (cause) {
    const helperStates = [authMigrationContainerName, storageMigrationContainerName].map((name) => {
      try {
        return docker([
          'inspect',
          '--format',
          '{{.State.Status}}|{{.State.Error}}|{{.State.ExitCode}}',
          name,
        ]);
      } catch {
        return `${name}=unavailable`;
      }
    });
    const daemonErrors = [
      ...dockerProxy.errors,
      `Docker migration helper states=${helperStates.join(';')}`,
    ].join('\n');
    throw new Error(
      `${cause.message}${daemonErrors ? `\nDocker daemon details:\n${daemonErrors}` : ''}`,
      { cause },
    );
  }
  if (
    dockerProxy.bindings.length !== 2 ||
    !dockerProxy.bindings.some(
      (binding) =>
        binding.name === dbContainerName &&
        binding.containerPort === '5432/tcp' &&
        binding.hostIp === '127.0.0.1' &&
        binding.hostPort === String(dbPort),
    ) ||
    !dockerProxy.bindings.some(
      (binding) =>
        binding.name === apiContainerName &&
        binding.containerPort === '8000/tcp' &&
        binding.hostIp === '127.0.0.1' &&
        binding.hostPort === String(apiPort),
    )
  )
    throw new Error(
      'Refusing provisioning: Docker proxy did not verify both exact loopback bindings.',
    );

  const statusOutput = await runAsync(
    'pnpm',
    ['exec', 'supabase', '--workdir', workdir, 'status', '-o', 'env'],
    {
      cwd: repoRoot,
      env: dockerEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const status = Object.fromEntries(
    statusOutput.split(/\r?\n/u).flatMap((line) => {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/u);
      return match ? [[match[1], match[2].replace(/^['"]|['"]$/gu, '')]] : [];
    }),
  );
  const apiUrl = new URL(status.API_URL ?? '');
  const dbUrl = new URL(status.DB_URL ?? '');
  if (
    apiUrl.origin !== `http://127.0.0.1:${apiPort}` ||
    dbUrl.protocol !== 'postgresql:' ||
    dbUrl.hostname !== '127.0.0.1' ||
    dbUrl.port !== String(dbPort) ||
    dbUrl.pathname !== '/postgres'
  )
    throw new Error(
      'Refusing provisioning: Supabase API/database endpoints differ from the unique port plan.',
    );

  const network = JSON.parse(docker(['network', 'inspect', networkName]))[0];
  const actualNetworkSubnets = (network.IPAM?.Config ?? [])
    .map((entry) => entry.Subnet)
    .filter(Boolean);
  if (
    network.Id !== networkId ||
    network.Internal !== false ||
    JSON.stringify(actualNetworkSubnets) !== JSON.stringify([networkSubnet])
  )
    throw new Error(
      'Refusing provisioning: created network identity/isolation/subnet does not match its plan.',
    );
  const projectContainerNames = docker([
    'ps',
    '-aq',
    '--filter',
    `label=com.supabase.cli.project=${projectId}`,
  ])
    .split(/\r?\n/u)
    .filter(Boolean);
  if (!projectContainerNames.length)
    throw new Error('Refusing provisioning: Supabase CLI created no labeled project containers.');
  const containers = JSON.parse(docker(['inspect', ...projectContainerNames]));
  const database = containers.find((container) => container.Name === `/${dbContainerName}`);
  const api = containers.find((container) => container.Name === `/${apiContainerName}`);
  const expectedContainerNames = new Set([
    dbContainerName,
    apiContainerName,
    authContainerName,
    restContainerName,
  ]);
  const unexpectedContainers = containers.filter(
    (container) => !expectedContainerNames.has(container.Name.slice(1)),
  );
  if (unexpectedContainers.length)
    throw new Error(
      `Refusing provisioning: unexpected project containers remain after startup: ${unexpectedContainers.map((container) => container.Name.slice(1)).join(', ')}.`,
    );
  if (containers.length !== expectedContainerNames.size)
    throw new Error('Refusing provisioning: an expected Supabase database/API service is missing.');
  if (!database || !api)
    throw new Error('Refusing provisioning: database or API container is missing.');
  if (database.Config?.Image !== pgImage)
    throw new Error(`Refusing provisioning: expected ${pgImage}, got ${database.Config?.Image}.`);
  function publishedPorts(container) {
    return Object.entries(container.HostConfig?.PortBindings ?? {}).flatMap(
      ([containerPort, bindings]) =>
        (bindings ?? []).map((binding) => ({
          containerPort,
          hostIp: binding.HostIp ?? '',
          hostPort: binding.HostPort,
        })),
    );
  }
  const expectedBindings = new Map([
    [dbContainerName, { containerPort: '5432/tcp', hostPort: String(dbPort) }],
    [apiContainerName, { containerPort: '8000/tcp', hostPort: String(apiPort) }],
  ]);
  for (const container of [database, api]) {
    const expected = expectedBindings.get(container.Name.slice(1));
    assertPublishedEndpoint(container, expected);
  }

  const dbMount = (database.Mounts ?? []).filter(
    (mount) => mount.Destination === '/var/lib/postgresql/data' && mount.Type === 'volume',
  );
  if (dbMount.length !== 1)
    throw new Error('Refusing provisioning: database volume is missing or ambiguous.');
  const databaseVolume = JSON.parse(docker(['volume', 'inspect', dbMount[0].Name]))[0];
  assertProjectVolume(databaseVolume, projectId, workdir);

  const psql = (query) =>
    docker([
      'exec',
      dbContainerName,
      'psql',
      '-U',
      'supabase_admin',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-Atc',
      query,
    ]);
  const identity = psql(
    `select system_identifier::text || '|' || current_setting('server_version_num') from pg_control_system()`,
  ).split('|');
  if (identity.length !== 2 || !/^\d{10,20}$/u.test(identity[0]) || Number(identity[1]) !== 170011)
    throw new Error(
      'Refusing provisioning: database does not report the approved PostgreSQL 17.11 version.',
    );
  const migrationLedgerExists =
    psql("select to_regclass('supabase_migrations.schema_migrations') is not null") === 't';
  if (migrationLedgerExists)
    throw new Error(
      'Refusing provisioning: migrations were applied before target identity approval.',
    );

  const profile = {
    projectId,
    workdir,
    networkName,
    networkId,
    networkSubnet,
    networkOptions,
    networkInternal: false,
    platformLabelMode: 'supabase',
    requireLoopbackBindings: true,
    requireHostLoopbackBindings: true,
    resourceLimits: {
      memoryBytes: [...resourcePolicy.values()].reduce((sum, value) => sum + value.memoryBytes, 0),
      nanoCpus: [...resourcePolicy.values()].reduce((sum, value) => sum + value.nanoCpus, 0),
    },
    database: 'postgres',
    systemIdentifier: identity[0],
    serverVersionNum: Number(identity[1]),
    migrationCount: 0,
    latestMigration: 'none',
    migrationVersions: [],
    migrationVersionsSha256: migrationVersionsSha256([]),
    dbContainer: dbContainerName,
    dbHostname: 'db',
    databaseVolume: databaseVolume.Name,
    apiContainer: apiContainerName,
    containers: containers.map((container) => ({
      name: container.Name.slice(1),
      id: container.Id,
      image: container.Config.Image,
      imageId: container.Image,
      memoryBytes: container.HostConfig.Memory,
      nanoCpus: container.HostConfig.NanoCpus,
      memorySwapBytes: container.HostConfig.MemorySwap,
      pidsLimit: container.HostConfig.PidsLimit,
      publishedPorts: publishedPorts(container),
    })),
    sourceMigrationCount: sourceVersions.length,
    sourceLatestMigration: sourceVersions.at(-1),
  };
  writeFileSync(profilePath, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 });
  const loadedProfile = loadInternalProfile(profilePath, workdir);
  const identityEvidence = verifyInternalTarget(loadedProfile, {
    run: verifiedDockerRunner,
    expectedWorkdir: workdir,
  });
  if (
    identityEvidence.projectId !== projectId ||
    identityEvidence.networkId !== networkId ||
    identityEvidence.databaseIdentity !== `postgres|${identity[0]}|${identity[1]}|0|none`
  )
    throw new Error(
      'Refusing provisioning: unchanged internal target guard returned mismatched identity.',
    );

  // Initial guard approval is now complete. Install the exact source chain and synthetic local seed,
  // then use the documented local reset path to apply them to this verified new project only.
  const sourceMigrationDir = resolve(repoRoot, 'supabase/migrations');
  const sourceMigrationFiles = readdirSync(sourceMigrationDir)
    .filter((name) => /^\d{14}_.+\.sql$/u.test(name))
    .sort();
  for (const name of sourceMigrationFiles.slice(0, sourceVersions.length))
    writeFileSync(
      resolve(workdir, 'supabase/migrations', name),
      readFileSync(resolve(sourceMigrationDir, name)),
      { mode: 0o600 },
    );
  const seedSource = resolve(repoRoot, 'supabase/seed.sql');
  if (!prefixMode && existsSync(seedSource))
    writeFileSync(resolve(workdir, 'supabase/seed.sql'), readFileSync(seedSource), { mode: 0o600 });
  config = setSectionBoolean(config, 'db.migrations', 'enabled', true);
  config = setSectionBoolean(config, 'db.seed', 'enabled', !prefixMode);
  writeFileSync(resolve(workdir, 'supabase/config.toml'), config, { mode: 0o600 });
  const supabaseCliVersion = await runAsync('pnpm', ['exec', 'supabase', '--version'], {
    cwd: repoRoot,
    env: dockerEnv,
    timeoutMs: 10_000,
  });
  const readinessStartedAt = new Date().toISOString();
  const databaseReadiness = await directDocker(
    [
      'exec',
      dbContainerName,
      'psql',
      '-X',
      '-U',
      'supabase_admin',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-Atc',
      "select 'ready|'||current_setting('server_version_num')||'|'||current_database()",
    ],
    5_000,
  );
  const apiReadinessResponse = await fetch(`${apiUrl.origin}/auth/v1/health`, {
    signal: AbortSignal.timeout(5_000),
  });
  const preResetReadiness = {
    capturedAt: readinessStartedAt,
    database: databaseReadiness,
    apiHealthStatus: apiReadinessResponse.status,
    apiHealthOk: apiReadinessResponse.ok,
    databaseContainer: dbContainerName,
    apiContainer: apiContainerName,
    apiOrigin: apiUrl.origin,
    databaseEndpoint: `${dbUrl.protocol}//${dbUrl.hostname}:${dbUrl.port}${dbUrl.pathname}`,
    supabaseCliVersion,
  };
  if (!databaseReadiness.startsWith('ready|') || !apiReadinessResponse.ok)
    throw new Error(
      `Refusing migration reset: database/API readiness check failed: ${JSON.stringify(preResetReadiness)}`,
    );
  // PostgREST performs expensive schema-cache queries after every DDL
  // notification while the ordered migration chain is replayed. Pause only
  // this project's already-verified REST container during reset, then restore
  // it before the final API and schema checks.
  docker(['stop', restContainerName]);
  const resetInvocation = [
    'pnpm',
    'exec',
    'supabase',
    '--workdir',
    workdir,
    'db',
    'reset',
    '--local',
    '--yes',
    '--network-id',
    networkName,
  ];
  const resetStartedAt = new Date().toISOString();
  const activitySamples = [];
  let resetFinished = false;
  let migrationOutputPending = '';
  let lastPrintedMigration;
  const trackMigrationOutput = (chunk) => {
    migrationOutputPending += chunk;
    const lines = migrationOutputPending.split(/\r?\n/u);
    migrationOutputPending = lines.pop() ?? '';
    for (const line of lines) {
      const match = line.match(/Applying migration\s+([0-9]{14}(?:_[A-Za-z0-9-]+)?\.sql)/u);
      if (match) lastPrintedMigration = match[1];
    }
  };
  const resetObserver = (async () => {
    while (!resetFinished && activitySamples.length < 365) {
      activitySamples.push(await capturePostgresActivity());
      if (!resetFinished && activitySamples.length < 365) await sleep(5_000);
    }
  })();
  const resetError = await runAsync('pnpm', resetInvocation.slice(1), {
    cwd: repoRoot,
    env: dockerEnv,
    onStdout: trackMigrationOutput,
    onStderr: trackMigrationOutput,
    // The full migration replay performs several expensive capability
    // assertions on the bounded one-CPU disposable database. PostgREST is
    // paused during DDL to avoid repeated catalog-lock contention. Allow a
    // bounded 30 minutes while exact manifest and ledger checks remain
    // mandatory acceptance checks.
    timeoutMs: 1_800_000,
  })
    .then(
      () => null,
      (error) => error,
    )
    .finally(() => {
      resetFinished = true;
    });
  await resetObserver;
  if (resetError) {
    const migrationIndex = lastPrintedMigration
      ? sourceVersions.findIndex((version) => version === lastPrintedMigration.slice(0, 14))
      : -1;
    const precedingMigration =
      migrationIndex > 0 ? `${sourceVersions[migrationIndex - 1]}.sql` : null;
    const postResetContainerState = (() => {
      try {
        return docker([
          'inspect',
          '--format',
          '{{.Id}}|{{.State.Status}}|{{.State.ExitCode}}|{{.State.OOMKilled}}|{{.State.Error}}|{{.RestartCount}}',
          dbContainerName,
          apiContainerName,
        ]);
      } catch (error) {
        return `unavailable: ${sanitizeProvisioningFailure(error.message)}`;
      }
    })();
    const databaseState = (() => {
      try {
        return sanitizeProvisioningFailure(
          docker([
            'inspect',
            '--format',
            '{{.State.Status}}|{{.State.ExitCode}}|{{.State.OOMKilled}}|{{.State.Error}}',
            dbContainerName,
          ]),
        );
      } catch {
        return 'unavailable';
      }
    })();
    const databaseLogs = (() => {
      try {
        return sanitizeProvisioningFailure(docker(['logs', '--tail', '100', dbContainerName]));
      } catch {
        return 'unavailable';
      }
    })();
    const postgresLogs = await capturePostgresLogs(resetStartedAt);
    const proxyDiagnostics = redactProvisioningOutput(dockerProxy.errors.slice(-80).join('\n'));
    throw new Error(
      `${resetError.message}\nSubprocess details: ${JSON.stringify(resetError.subprocess)}\nReset observation: ${JSON.stringify(
        {
          invocation: resetInvocation,
          supabaseCliVersion,
          timeoutMs: 1_800_000,
          readiness: preResetReadiness,
          resetStartedAt,
          migrationImmediatelyBeforeFailure: precedingMigration,
          migrationAtFailure: lastPrintedMigration,
          postResetContainerState,
          databaseState,
        },
      )}\nPostgreSQL activity samples:\n${JSON.stringify(activitySamples)}\nPostgreSQL logs:\n${postgresLogs}\nContainer logs:\n${databaseLogs || 'none'}${proxyDiagnostics ? `\nDocker proxy events:\n${proxyDiagnostics}` : ''}`,
      { cause: resetError },
    );
  }
  docker(['start', restContainerName]);

  const currentContainerIds = docker([
    'ps',
    '-aq',
    '--filter',
    `label=com.supabase.cli.project=${projectId}`,
  ])
    .split(/\r?\n/u)
    .filter(Boolean);
  const currentContainers = JSON.parse(docker(['inspect', ...currentContainerIds]));
  const currentDatabase = currentContainers.find(
    (container) => container.Name === `/${dbContainerName}`,
  );
  const currentApi = currentContainers.find(
    (container) => container.Name === `/${apiContainerName}`,
  );
  if (!currentDatabase || !currentApi)
    throw new Error(
      'Refusing provisioning: database/API container identity changed after migration reset.',
    );
  const currentPsql = (query) =>
    docker([
      'exec',
      dbContainerName,
      'psql',
      '-U',
      'supabase_admin',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-Atc',
      query,
    ]);
  const finalIdentity = currentPsql(
    `select system_identifier::text || '|' || current_setting('server_version_num') from pg_control_system()`,
  ).split('|');
  if (
    finalIdentity.length !== 2 ||
    !/^\d{10,20}$/u.test(finalIdentity[0]) ||
    Number(finalIdentity[1]) !== 170011
  )
    throw new Error('Refusing provisioning: database identity changed during migration reset.');
  assertStableProvisionedIdentity(
    {
      systemIdentifier: identity[0],
      containers: containers.map((container) => ({
        name: container.Name.slice(1),
        id: container.Id,
        image: container.Config.Image,
        imageId: container.Image,
        memoryBytes: container.HostConfig.Memory,
        nanoCpus: container.HostConfig.NanoCpus,
        memorySwapBytes: container.HostConfig.MemorySwap,
        pidsLimit: container.HostConfig.PidsLimit,
      })),
    },
    {
      systemIdentifier: finalIdentity[0],
      containers: currentContainers.map((container) => ({
        name: container.Name.slice(1),
        id: container.Id,
        image: container.Config.Image,
        imageId: container.Image,
        memoryBytes: container.HostConfig.Memory,
        nanoCpus: container.HostConfig.NanoCpus,
        memorySwapBytes: container.HostConfig.MemorySwap,
        pidsLimit: container.HostConfig.PidsLimit,
      })),
    },
    { recreatedContainerName: dbContainerName },
  );
  assertPublishedEndpoint(currentDatabase, {
    containerPort: '5432/tcp',
    hostPort: dbPort,
  });
  assertPublishedEndpoint(currentApi, {
    containerPort: '8000/tcp',
    hostPort: apiPort,
  });
  const appliedVersions = currentPsql(
    'select version from supabase_migrations.schema_migrations order by version',
  ).split(/\r?\n/u);
  assertExactMigrationLedger(sourceVersions, appliedVersions);
  const requiredExtensions = ['pgcrypto', 'pgtap'];
  const installedExtensions = currentPsql(
    `select extname from pg_extension where extname in (${requiredExtensions.map((name) => `'${name}'`).join(',')}) order by extname`,
  ).split(/\r?\n/u);
  assertRequiredExtensions(installedExtensions, requiredExtensions);
  if (Number(finalIdentity[1]) !== 170011)
    throw new Error('Refusing provisioning: database version changed during migration reset.');
  const currentDbMount = (currentDatabase.Mounts ?? []).find(
    (mount) => mount.Destination === '/var/lib/postgresql/data' && mount.Type === 'volume',
  );
  if (currentDbMount?.Name !== profile.databaseVolume)
    throw new Error('Refusing provisioning: migration reset changed the verified database volume.');
  const currentDatabaseVolume = JSON.parse(docker(['volume', 'inspect', currentDbMount.Name]))[0];
  assertProjectVolume(currentDatabaseVolume, projectId, workdir);
  profile.systemIdentifier = finalIdentity[0];
  profile.serverVersionNum = Number(finalIdentity[1]);
  profile.migrationCount = appliedVersions.length;
  profile.latestMigration = appliedVersions.at(-1);
  profile.migrationVersions = sourceVersions;
  profile.migrationVersionsSha256 = migrationVersionsSha256(sourceVersions);
  profile.containers = currentContainers.map((container) => ({
    name: container.Name.slice(1),
    id: container.Id,
    image: container.Config.Image,
    imageId: container.Image,
    memoryBytes: container.HostConfig.Memory,
    nanoCpus: container.HostConfig.NanoCpus,
    memorySwapBytes: container.HostConfig.MemorySwap,
    pidsLimit: container.HostConfig.PidsLimit,
    publishedPorts: publishedPorts(container),
  }));
  const finalStatusOutput = await runAsync(
    'pnpm',
    ['exec', 'supabase', '--workdir', workdir, 'status', '-o', 'env'],
    { cwd: repoRoot, env: dockerEnv, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const finalStatus = Object.fromEntries(
    finalStatusOutput.split(/\r?\n/u).flatMap((line) => {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/u);
      return match ? [[match[1], match[2].replace(/^['"]|['"]$/gu, '')]] : [];
    }),
  );
  const finalApiUrl = new URL(finalStatus.API_URL ?? '');
  const finalDbUrl = new URL(finalStatus.DB_URL ?? '');
  if (
    finalApiUrl.origin !== apiUrl.origin ||
    finalDbUrl.protocol !== 'postgresql:' ||
    finalDbUrl.hostname !== '127.0.0.1' ||
    finalDbUrl.port !== String(dbPort) ||
    finalDbUrl.pathname !== '/postgres' ||
    finalDbUrl.username !== 'postgres' ||
    !finalStatus.ANON_KEY
  )
    throw new Error(
      'Refusing provisioning: final Supabase API status differs from the verified endpoint.',
    );
  for (const path of ['/auth/v1/health', '/rest/v1/']) {
    const response = await fetch(`${apiUrl.origin}${path}`, {
      headers: path.startsWith('/rest/') ? { apikey: finalStatus.ANON_KEY } : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok)
      throw new Error(
        `Refusing provisioning: verified API health endpoint ${path} returned HTTP ${response.status}.`,
      );
  }
  writeFileSync(profilePath, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 });
  const finalEvidence = verifyInternalTarget(loadInternalProfile(profilePath, workdir), {
    run: verifiedDockerRunner,
    expectedWorkdir: workdir,
  });
  if (
    finalEvidence.projectId !== projectId ||
    finalEvidence.networkId !== networkId ||
    finalEvidence.databaseIdentity !==
      `postgres|${finalIdentity[0]}|${finalIdentity[1]}|${sourceVersions.length}|${sourceVersions.at(-1)}`
  )
    throw new Error(
      'Refusing provisioning: final target guard returned mismatched migration identity.',
    );

  // Secrets remain available only in `supabase status` and the private project workdir; never echo them.
  console.log(
    JSON.stringify({
      projectId,
      workdir,
      networkName,
      networkId,
      databaseVolume: databaseVolume.Name,
      apiUrl: apiUrl.origin,
      databasePort: dbPort,
      databaseImage: currentDatabase.Config.Image,
      serverVersionNum: Number(finalIdentity[1]),
      systemIdentifier: finalIdentity[0],
      initialGuardPassedBeforeMigration: true,
      migrationCount: sourceVersions.length,
      sourceMigrationCount: canonicalVersions.length,
      sourceLatestMigration: canonicalVersions.at(-1),
      provisionedMigrationCount: sourceVersions.length,
      provisionedLatestMigration: sourceVersions.at(-1),
      profilePath,
      identityVerified: true,
    }),
  );
  dockerProxy.server.close();
  dockerProxy = undefined;
  rmSync(dockerConfig, { recursive: true, force: true });
  dockerConfig = undefined;
  releaseProjectLock();
} catch (cause) {
  dockerProxy?.server.close();
  if (dockerConfig) rmSync(dockerConfig, { recursive: true, force: true });
  try {
    rollbackNewResources();
  } catch (cleanupCause) {
    process.stderr.write(`Scoped cleanup warning: ${cleanupCause.message}\n`);
  }
  try {
    releaseProjectLock();
  } catch (lockCause) {
    process.stderr.write(`Project lock cleanup warning: ${lockCause.message}\n`);
  }
  throw cause;
}
