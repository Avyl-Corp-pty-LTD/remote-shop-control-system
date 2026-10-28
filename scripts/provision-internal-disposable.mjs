import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const [projectId, requestedWorkdir, repoRoot = process.cwd()] = process.argv.slice(2);
const templateName = 'supabase_db_rcss-s14-internal-final-b3-drill-2026102';
const templateProject = 'rcss-s14-internal-final-b3-drill-2026102';
const templateWorkdir = '/private/tmp/rcss-s14-internal/final-b3-drill-20261028';
const templateSystemIdentifier = '7701645791062482982';
const templateLatestMigration = '20261103420002';
if (!projectId || !requestedWorkdir)
  throw new Error(
    'Usage: node scripts/provision-internal-disposable.mjs <unique-project-id> <new-workdir> [repo-root]',
  );
if (!/^rcss-s14-internal-[a-z0-9-]{8,}$/u.test(projectId))
  throw new Error(
    'Refusing provisioning: project ID must be unique and use the RCSS internal disposable prefix.',
  );
const workdir = resolve(requestedWorkdir);
const allowedRoot = '/private/tmp/rcss-s14-internal';
if (!workdir.startsWith(`${allowedRoot}/`))
  throw new Error(`Refusing provisioning: workdir must be a new child of ${allowedRoot}.`);

function docker(args) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function inspect(name) {
  return JSON.parse(docker(['inspect', name]))[0];
}

function randomSecret(bytes) {
  return randomBytes(bytes).toString('base64url');
}

const template = inspect(templateName);
const labels = template.Config?.Labels ?? {};
const sourceProfile = JSON.parse(
  readFileSync(resolve(templateWorkdir, 'internal-target.json'), 'utf8'),
);
const templateProfileContainer = sourceProfile.containers.find(
  (entry) => entry.name === templateName,
);
if (
  labels['com.supabase.cli.project'] !== templateProject ||
  resolve(labels['com.supabase.cli.workdir'] ?? '') !== resolve(templateWorkdir) ||
  template.Config?.Image !== 'public.ecr.aws/supabase/postgres:17.11.0.003' ||
  sourceProfile.projectId !== templateProject ||
  resolve(sourceProfile.workdir) !== resolve(templateWorkdir) ||
  sourceProfile.systemIdentifier !== templateSystemIdentifier ||
  sourceProfile.serverVersionNum !== 170011 ||
  sourceProfile.migrationCount !== 156 ||
  sourceProfile.latestMigration !== templateLatestMigration ||
  sourceProfile.dbContainer !== templateName ||
  templateProfileContainer?.id !== template.Id ||
  templateProfileContainer?.imageId !== template.Image ||
  JSON.stringify(templateProfileContainer?.publishedPorts ?? []) !==
    JSON.stringify([{ containerPort: '5432/tcp', hostIp: '', hostPort: '55732' }])
)
  throw new Error(
    'Refusing provisioning: PostgreSQL template does not match the verified RCSS PG17.11 disposable identity.',
  );
if (template.State?.Status !== 'running')
  throw new Error('Refusing provisioning: verified PG17.11 Postgres template is not running.');
if (workdir === resolve(labels['com.supabase.cli.workdir']))
  throw new Error('Refusing provisioning: new workdir resolves to the template project.');

mkdirSync(allowedRoot, { recursive: true, mode: 0o700 });
mkdirSync(workdir, { recursive: false, mode: 0o700 });
cpSync(resolve(repoRoot, 'supabase'), resolve(workdir, 'supabase'), { recursive: true });
const configPath = resolve(workdir, 'supabase/config.toml');
const config = readFileSync(configPath, 'utf8');
if (!/^project_id\s*=\s*"[^"]+"/mu.test(config))
  throw new Error('Repository Supabase config has no project_id to rebind.');
writeFileSync(
  configPath,
  config.replace(/^project_id\s*=\s*"[^"]+"/mu, `project_id = "${projectId}"`),
  { mode: 0o600 },
);

const networkName = `${projectId}-net`;
const volumeName = `${projectId}-data`;
const dbContainer = `${projectId}-db`;
const existingContainers = docker(['ps', '-a', '--format', '{{.Names}}']).split(/\r?\n/u);
const existingNetworks = docker(['network', 'ls', '--format', '{{.Name}}']).split(/\r?\n/u);
const existingVolumes = docker(['volume', 'ls', '--format', '{{.Name}}']).split(/\r?\n/u);
if (
  existingContainers.includes(dbContainer) ||
  existingNetworks.includes(networkName) ||
  existingVolumes.includes(volumeName)
)
  throw new Error('Refusing provisioning: target container, network, or volume already exists.');
const networkId = docker([
  'network',
  'create',
  '--driver',
  'bridge',
  '--internal',
  '--label',
  `rcss.internal.project=${projectId}`,
  '--label',
  `rcss.internal.workdir=${workdir}`,
  networkName,
]);
if (networkId === sourceProfile.networkId)
  throw new Error('Refusing provisioning: new target reused the verified source network.');
docker(['volume', 'create', '--label', `rcss.internal.project=${projectId}`, volumeName]);

const password = randomSecret(36);
const templatePgdata = (template.Config.Env ?? [])
  .find((item) => item.startsWith('PGDATA='))
  ?.slice(7);
const env = (template.Config.Env ?? []).filter((item) => {
  const key = item.split('=', 1)[0];
  return ![
    'POSTGRES_PASSWORD',
    'PGPASSWORD',
    'JWT_SECRET',
    'JWT_EXP',
    'POSTGRES_DB',
    'PGDATA',
  ].includes(key);
});
env.push(
  `POSTGRES_PASSWORD=${password}`,
  `PGPASSWORD=${password}`,
  `JWT_SECRET=${randomSecret(48)}`,
  'JWT_EXP=3600',
  'POSTGRES_DB=postgres',
  `PGDATA=${templatePgdata || '/var/lib/postgresql/data'}`,
);
const imageId = template.Image;
const createArgs = [
  'create',
  '--name',
  dbContainer,
  '--network',
  networkName,
  '--network-alias',
  'db',
  '--label',
  `rcss.internal.project=${projectId}`,
  '--label',
  `rcss.internal.workdir=${workdir}`,
  '--label',
  `com.supabase.cli.project=${projectId}`,
  '--label',
  `com.supabase.cli.workdir=${workdir}`,
  '--mount',
  `type=volume,source=${volumeName},target=/var/lib/postgresql/data`,
];
for (const entry of env) createArgs.push('--env', entry);
for (const argument of template.Config.Entrypoint ?? []) createArgs.push('--entrypoint', argument);
createArgs.push(imageId, ...(template.Config.Cmd ?? []));
const containerId = docker(createArgs);
docker(['start', containerId]);

const waitUntilReady = () => {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const status = inspect(containerId);
      if (status.State?.Status === 'running' && status.State?.Health?.Status === 'healthy')
        return status;
      if (status.State?.Status === 'exited')
        throw new Error('new Postgres container exited during startup');
    } catch (cause) {
      if (cause.message.includes('exited')) throw cause;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000);
  }
  throw new Error('new internal Postgres container did not become healthy within 120 seconds');
};
const liveContainer = waitUntilReady();
const query =
  "select (select system_identifier::text from pg_control_system()) || '|' || current_setting('server_version_num')";
const identity = docker([
  'exec',
  containerId,
  'psql',
  '-X',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-At',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  query,
]);
const match = identity.match(/^(\d{10,20})\|(\d+)$/u);
if (!match || Number(match[2]) < 170000 || Number(match[2]) >= 180000)
  throw new Error(
    'New target identity did not report PostgreSQL 17 and a valid system identifier. Target resources were preserved for investigation.',
  );
if (match[1] === templateSystemIdentifier)
  throw new Error(
    'New internal target unexpectedly shares the template PostgreSQL system identifier. Target resources were preserved for investigation.',
  );
if (Object.keys(liveContainer.HostConfig?.PortBindings ?? {}).length !== 0)
  throw new Error(
    'New internal target unexpectedly has published ports. Target resources were preserved for investigation.',
  );

const profile = {
  projectId,
  workdir,
  networkName,
  networkId,
  database: 'postgres',
  systemIdentifier: match[1],
  serverVersionNum: Number(match[2]),
  migrationCount: 0,
  latestMigration: 'none',
  dbContainer,
  dbHostname: 'db',
  containers: [
    {
      name: dbContainer,
      id: containerId,
      image: liveContainer.Config.Image,
      imageId: liveContainer.Image,
    },
  ],
};
const profilePath = resolve(workdir, 'internal-target.json');
writeFileSync(profilePath, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 });
const pgpassPath = resolve(workdir, '.pgpass');
writeFileSync(pgpassPath, `db:5432:*:postgres:${password}\n`, { mode: 0o600 });
console.log(
  JSON.stringify(
    {
      projectId,
      workdir,
      networkName,
      networkId,
      containerId,
      imageId: liveContainer.Image,
      databaseIdentity: identity,
      publishedPorts: liveContainer.HostConfig?.PortBindings ?? {},
      profilePath,
      pgpassPath,
    },
    null,
    2,
  ),
);
