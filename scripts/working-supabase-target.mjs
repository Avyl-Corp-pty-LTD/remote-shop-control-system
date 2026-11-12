import { execFileSync, spawnSync } from 'node:child_process';
import { createConnection } from 'node:net';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';

export const APPROVED_WORKING_TARGET = Object.freeze({
  projectId: 'remote-shop-control-system',
  workdir: '/Users/siyazingcaqithi/Documents/remote-shop-control-system',
  database: 'postgres',
  dbContainer: 'supabase_db_remote-shop-control-system',
  containerId: 'f2c3ee89657a2a0fae0119caa567fa76cd55eab0aa44e80cca81f2c251758c1e',
  image: 'public.ecr.aws/supabase/postgres:17.11.0.003',
  imageId: 'sha256:7374d196da7e301512cc5329e18040e0f7bb856287b323777cdadecccbc6c7e4',
  systemIdentifier: '7699070262237757477',
  serverVersionNum: 170011,
  host: '127.0.0.1',
  hostPort: 54332,
  containerPort: 5432,
  migrationCount: 154,
  latestMigration: '20261103420000',
  supabaseCliVersion: '2.113.0',
});

const selectionToken = 'working-rcss';
const executionToken = 'EXECUTE-WORKING-RCSS-MIGRATIONS';
const evidenceRoot = '/private/tmp/rcss-working-upgrade-logs';

function refuse(reason) {
  throw new Error(`Refusing working RCSS migration: ${reason}.`);
}

function docker(args, run = execFileSync) {
  try {
    return run('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (cause) {
    refuse(`Docker identity inspection failed (${cause.message})`);
  }
}

function probeLocalEndpoint(host, port, connect = createConnection) {
  return new Promise((resolveProbe) => {
    const socket = connect({ host, port });
    const timer = setTimeout(() => socket.destroy(), 1500);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolveProbe(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      resolveProbe(false);
    });
    socket.once('close', () => clearTimeout(timer));
  });
}

function validateSelection({ targetSelection, projectConfirmation, databaseConfirmation }) {
  if (
    targetSelection !== selectionToken ||
    projectConfirmation !== APPROVED_WORKING_TARGET.projectId ||
    databaseConfirmation !== APPROVED_WORKING_TARGET.database
  )
    refuse(
      'explicit selection must be --target working-rcss with matching project and database confirmations',
    );
}

function checkPortBinding(container) {
  const bindings = container.HostConfig?.PortBindings ?? {};
  const keys = Object.keys(bindings).filter((key) => (bindings[key] ?? []).length > 0);
  const expectedKey = `${APPROVED_WORKING_TARGET.containerPort}/tcp`;
  const entries = bindings[expectedKey] ?? [];
  if (
    keys.length !== 1 ||
    keys[0] !== expectedKey ||
    entries.length !== 1 ||
    !['', '0.0.0.0'].includes(entries[0].HostIp ?? '') ||
    entries[0].HostPort !== String(APPROVED_WORKING_TARGET.hostPort)
  )
    refuse('published port does not match the reviewed 5432/tcp to host 54332 binding');

  const networkPorts = container.NetworkSettings?.Ports ?? {};
  const published = Object.entries(networkPorts).flatMap(([port, values]) =>
    (values ?? []).map((value) => ({ port, ...value })),
  );
  if (
    published.length !== 2 ||
    published.some(
      (entry) =>
        entry.port !== expectedKey ||
        entry.HostPort !== String(APPROVED_WORKING_TARGET.hostPort) ||
        !['0.0.0.0', '::'].includes(entry.HostIp),
    ) ||
    !published.some((entry) => entry.HostIp === '0.0.0.0') ||
    !published.some((entry) => entry.HostIp === '::')
  )
    refuse('published endpoint mappings differ from the reviewed IPv4/IPv6 mappings');
}

/** Reads supabase/config.toml from the pinned workdir. Tests inject a reader; real runs never do. */
function readPinnedConfig(workdir) {
  return readFileSync(resolve(workdir, 'supabase/config.toml'), 'utf8');
}

export async function verifyWorkingTarget({
  targetSelection,
  projectConfirmation,
  databaseConfirmation,
  run = execFileSync,
  probeEndpoint = probeLocalEndpoint,
  readConfig = readPinnedConfig,
} = {}) {
  validateSelection({ targetSelection, projectConfirmation, databaseConfirmation });
  const expected = APPROVED_WORKING_TARGET;
  const workdir = resolve(expected.workdir);
  if (workdir !== expected.workdir) refuse('pinned workdir is not canonical');

  const config = readConfig(workdir);
  const projectMatch = config.match(/^project_id\s*=\s*"([^"]+)"/mu);
  if (projectMatch?.[1] !== expected.projectId)
    refuse('Supabase project configuration does not match the pinned RCSS project');

  const container = JSON.parse(docker(['inspect', expected.containerId], run))[0];
  if (
    container.Id !== expected.containerId ||
    container.Name !== `/${expected.dbContainer}` ||
    container.Config?.Image !== expected.image ||
    container.Image !== expected.imageId
  )
    refuse('full Docker container identity differs from the pinned working database');

  const labels = container.Config?.Labels ?? {};
  if (
    labels['com.docker.compose.project'] !== expected.projectId ||
    labels['com.supabase.cli.project'] !== expected.projectId ||
    labels['com.supabase.cli.workdir'] !== workdir
  )
    refuse('Docker project labels or workdir do not match the pinned RCSS project');
  if (container.State?.Status !== 'running') refuse('pinned working database is not running');
  checkPortBinding(container);

  if (!(await probeEndpoint(expected.host, expected.hostPort)))
    refuse('expected localhost PostgreSQL endpoint 127.0.0.1:54332 is not reachable');

  const psql = (query) =>
    docker(
      [
        'exec',
        expected.containerId,
        'psql',
        '-X',
        '-U',
        'postgres',
        '-d',
        expected.database,
        '-At',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        query,
      ],
      run,
    );
  const liveIdentity = psql(
    "select current_database() || '|' || (select system_identifier::text from pg_control_system()) || '|' || current_setting('server_version_num')",
  );
  const expectedIdentity = `${expected.database}|${expected.systemIdentifier}|${expected.serverVersionNum}`;
  if (liveIdentity !== expectedIdentity)
    refuse(
      `database name/system identifier/version mismatch (expected ${expectedIdentity}, got ${liveIdentity})`,
    );
  const migrationState = psql(
    "select count(*)::text || '|' || coalesce(max(version)::text, 'none') from supabase_migrations.schema_migrations",
  );
  const expectedMigrations = `${expected.migrationCount}|${expected.latestMigration}`;
  if (migrationState !== expectedMigrations)
    refuse(`migration baseline mismatch (expected ${expectedMigrations}, got ${migrationState})`);

  return Object.freeze({
    projectId: expected.projectId,
    workdir,
    containerId: container.Id,
    endpoint: `${expected.host}:${expected.hostPort}/${expected.database}`,
    databaseIdentity: `${liveIdentity}|${migrationState}`,
  });
}

function assertEvidencePath(logFile) {
  const path = resolve(logFile ?? '');
  if (dirname(path) !== evidenceRoot || !path.startsWith(`${evidenceRoot}${sep}`))
    refuse(`evidence log must be a direct child of ${evidenceRoot}`);
  return path;
}

function ensurePrivateEvidenceDirectory() {
  mkdirSync(evidenceRoot, { recursive: true, mode: 0o700 });
  const directory = lstatSync(evidenceRoot);
  if (!directory.isDirectory() || directory.isSymbolicLink() || (directory.mode & 0o077) !== 0)
    refuse('evidence directory must be a private, nonsymlink directory with mode 0700');
}

function writePrivateEvidence(path, evidence) {
  ensurePrivateEvidenceDirectory();
  writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'w',
  });
}

function reserveEvidence(path, evidence) {
  ensurePrivateEvidenceDirectory();
  writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  });
}

export async function runGuardedWorkingUpgrade({
  targetSelection,
  projectConfirmation,
  databaseConfirmation,
  executionConfirmation,
  run = execFileSync,
  probeEndpoint = probeLocalEndpoint,
  spawn = spawnSync,
  logFile,
  writeEvidence = writePrivateEvidence,
  reserveLog = reserveEvidence,
  readConfig,
} = {}) {
  validateSelection({ targetSelection, projectConfirmation, databaseConfirmation });
  if (executionConfirmation !== executionToken)
    refuse(`execution requires explicit --execute ${executionToken}`);
  const evidencePath = assertEvidencePath(logFile);
  const identity = await verifyWorkingTarget({
    targetSelection,
    projectConfirmation,
    databaseConfirmation,
    run,
    probeEndpoint,
    ...(readConfig ? { readConfig } : {}),
  });

  const version = spawn('pnpm', ['exec', 'supabase', '--version'], {
    cwd: APPROVED_WORKING_TARGET.workdir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const cliVersion = `${version.stdout ?? ''}`.trim();
  if (
    version.error ||
    version.status !== 0 ||
    cliVersion !== APPROVED_WORKING_TARGET.supabaseCliVersion
  )
    refuse(`pinned Supabase CLI ${APPROVED_WORKING_TARGET.supabaseCliVersion} verification failed`);

  reserveLog(evidencePath, {
    stage: 'validated-before-migration-command',
    cliVersion,
    target: identity,
    command: [
      'pnpm',
      'exec',
      'supabase',
      '--workdir',
      APPROVED_WORKING_TARGET.workdir,
      'db',
      'push',
      '--local',
      '--yes',
    ],
  });

  const args = [
    'exec',
    'supabase',
    '--workdir',
    APPROVED_WORKING_TARGET.workdir,
    'db',
    'push',
    '--local',
    '--yes',
  ];
  const result = spawn('pnpm', args, {
    cwd: APPROVED_WORKING_TARGET.workdir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const evidence = {
    command: ['pnpm', ...args],
    cliVersion,
    target: identity,
    exitCode: Number.isInteger(result.status) ? result.status : 127,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? result.error?.message ?? '',
    recordedAt: new Date().toISOString(),
  };
  writeEvidence(evidencePath, evidence);
  return Object.freeze({ exitCode: evidence.exitCode, evidencePath, target: identity });
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith('--') || values.has(key)) refuse(`invalid or duplicate argument ${key}`);
    values.set(key, argv[index + 1]);
    index += 1;
  }
  return {
    targetSelection: values.get('--target'),
    projectConfirmation: values.get('--confirm-project'),
    databaseConfirmation: values.get('--confirm-database'),
    executionConfirmation: values.get('--execute'),
    logFile: values.get('--log-file'),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  try {
    const result = await runGuardedWorkingUpgrade(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.exitCode;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
