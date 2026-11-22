import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  readFileSync,
  realpathSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';
import { migrationVersionsSha256, verifyInternalTarget } from './internal-disposable-target.mjs';

const projectId = 'rcss-s14-internal-luna-dev-persistent-20';
const workdir = '/Users/siyazingcaqithi/Documents/luna-pre-sprint6-dev-backend';
const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const profilePath = join(workdir, 'dev-identity-profile.json');
const dbName = `supabase_db_${projectId}`;
const apiName = `supabase_kong_${projectId}`;
const networkName = `${projectId}-net`;
const requiredNames = [
  dbName,
  apiName,
  `supabase_auth_${projectId}`,
  `supabase_realtime_${projectId}`,
  `supabase_rest_${projectId}`,
  `supabase_pg_meta_${projectId}`,
].sort();

function docker(args) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function fail(message) {
  throw new Error(`LUNA development verification failed: ${message}`);
}

if (docker(['context', 'show']) !== 'desktop-linux') fail('Docker context is not desktop-linux');
const resolvedWorkdir = realpathSync(workdir);
if (resolvedWorkdir !== workdir) fail('backend workdir resolved unexpectedly');
if (
  realpathSync(join(workdir, 'supabase/migrations')) !==
  realpathSync(join(sourceRoot, 'supabase/migrations'))
)
  fail('backend migrations are not the accepted source migration directory');

const network = JSON.parse(docker(['network', 'inspect', networkName]))[0];
const networkOptions = network.Options ?? {};
if (
  network.Driver !== 'bridge' ||
  network.Internal !== false ||
  network.Labels?.['rcss.internal.project'] !== projectId ||
  resolve(network.Labels?.['rcss.internal.workdir'] ?? '') !== workdir ||
  networkOptions['com.docker.network.bridge.host_binding_ipv4'] !== '127.0.0.1' ||
  networkOptions['com.docker.network.enable_ipv4'] !== 'true' ||
  networkOptions['com.docker.network.enable_ipv6'] !== 'false' ||
  !(network.IPAM?.Config ?? []).some((entry) => entry.Subnet === '10.245.0.0/24')
)
  fail('dedicated project network ownership, subnet, or loopback options differ');

const ids = docker(['ps', '-aq', '--filter', `label=com.supabase.cli.project=${projectId}`])
  .split(/\r?\n/u)
  .filter(Boolean);
if (!ids.length) fail('no containers are running for the owned project');
const containers = JSON.parse(docker(['inspect', ...ids]));
const names = containers.map((container) => container.Name.slice(1)).sort();
if (JSON.stringify(names) !== JSON.stringify(requiredNames))
  fail(`owned container inventory differs: ${names.join(', ')}`);
const expectedNetworkContainerIds = containers.map((container) => container.Id).sort();
const attachedNetworkContainerIds = Object.keys(network.Containers ?? {}).sort();
if (JSON.stringify(attachedNetworkContainerIds) !== JSON.stringify(expectedNetworkContainerIds))
  fail('dedicated network has an unexpected or missing container attachment');

const profileContainers = containers.map((container) => {
  const name = container.Name.slice(1);
  if (
    container.State?.Status !== 'running' ||
    container.Config?.Labels?.['com.supabase.cli.project'] !== projectId ||
    resolve(container.Config?.Labels?.['com.supabase.cli.workdir'] ?? '') !== workdir
  )
    fail(`container ownership or runtime state differs for ${name}`);
  if (
    [dbName, apiName, `supabase_auth_${projectId}`, `supabase_realtime_${projectId}`].includes(
      name,
    ) &&
    container.State?.Health?.Status !== 'healthy'
  )
    fail(`${name} is not healthy for authenticated app service`);
  const networks = Object.keys(container.NetworkSettings?.Networks ?? {});
  if (networks.length !== 1 || networks[0] !== networkName)
    fail(`${name} has an unexpected Docker network attachment`);
  const databaseAddress = container.NetworkSettings.Networks[networkName]?.IPAddress;
  const env = Object.fromEntries(
    (container.Config?.Env ?? []).map((entry) => {
      const separator = entry.indexOf('=');
      return [entry.slice(0, separator), entry.slice(separator + 1)];
    }),
  );
  if (name === dbName && databaseAddress !== '10.245.0.2')
    fail('database does not use its reserved address on the dedicated network');
  if (
    name.startsWith('supabase_auth_') &&
    new URL(env.GOTRUE_DB_DATABASE_URL ?? 'postgresql://invalid').hostname !== '10.245.0.2'
  )
    fail('Auth does not connect to the database through its reserved private address');
  if (
    name.startsWith('supabase_rest_') &&
    new URL(env.PGRST_DB_URI ?? 'postgresql://invalid').hostname !== '10.245.0.2'
  )
    fail('PostgREST does not connect to the database through its reserved private address');
  if (name.startsWith('supabase_realtime_') && env.DB_HOST !== '10.245.0.2')
    fail('Realtime does not connect to the database through its reserved private address');
  const publishedPorts = Object.entries(container.HostConfig?.PortBindings ?? {})
    .flatMap(([containerPort, bindings]) =>
      (bindings ?? []).map((binding) => ({
        containerPort,
        hostIp: binding.HostIp ?? '',
        hostPort: binding.HostPort,
      })),
    )
    .sort((a, b) => a.containerPort.localeCompare(b.containerPort));
  const expectedPorts =
    name === dbName
      ? [{ containerPort: '5432/tcp', hostIp: '127.0.0.1', hostPort: '57332' }]
      : name === apiName
        ? [{ containerPort: '8000/tcp', hostIp: '127.0.0.1', hostPort: '57331' }]
        : [];
  if (JSON.stringify(publishedPorts) !== JSON.stringify(expectedPorts))
    fail(`${name} has an unexpected host publication`);
  return {
    name,
    id: container.Id,
    image: container.Config.Image,
    imageId: container.Image,
    publishedPorts,
    memoryBytes: container.HostConfig.Memory,
    nanoCpus: container.HostConfig.NanoCpus,
    databaseAddress,
  };
});

const dbContainer = containers.find((container) => container.Name === `/${dbName}`);
const dbMount = (dbContainer.Mounts ?? []).filter(
  (mount) => mount.Destination === '/var/lib/postgresql/data',
);
if (dbMount.length !== 1 || dbMount[0].Type !== 'volume')
  fail('database volume mount is not persistent');
const databaseVolume = JSON.parse(docker(['volume', 'inspect', dbMount[0].Name]))[0];
if (
  databaseVolume.Labels?.['com.supabase.cli.project'] !== projectId ||
  databaseVolume.Labels?.['com.docker.compose.project'] !== projectId
)
  fail('database volume ownership labels differ');

const sourceMigrations = readdirSync(join(sourceRoot, 'supabase/migrations'))
  .filter((name) => name.endsWith('.sql'))
  .sort();
const sourceVersions = sourceMigrations.map((name) => name.slice(0, 14));
if (
  sourceVersions.length < 209 ||
  new Set(sourceVersions).size !== sourceVersions.length ||
  sourceMigrations.some((name, index) => index > 0 && sourceMigrations[index - 1] >= name)
)
  fail('source migration sequence is not a unique, ordered set with all accepted migrations');

const psql = (query) =>
  docker([
    'exec',
    dbName,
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
if (
  identity.length !== 2 ||
  !/^\d{10,20}$/u.test(identity[0]) ||
  Number(identity[1]) < 170000 ||
  Number(identity[1]) >= 180000
)
  fail('PostgreSQL system identifier or major version is invalid');
const ledger = psql('select version from supabase_migrations.schema_migrations order by version')
  .split(/\r?\n/u)
  .filter(Boolean);
if (
  ledger.length !== sourceVersions.length ||
  ledger.some((version, index) => version !== sourceVersions[index])
)
  fail(
    `database migration ledger does not exactly match the ${sourceVersions.length} source migrations`,
  );

const profile = {
  projectId,
  workdir,
  networkName,
  networkId: network.Id,
  networkInternal: false,
  networkOptions,
  platformLabelMode: 'supabase',
  requireHostLoopbackBindings: true,
  database: 'postgres',
  systemIdentifier: identity[0],
  serverVersionNum: Number(identity[1]),
  migrationCount: ledger.length,
  latestMigration: ledger.at(-1),
  migrationVersions: ledger,
  migrationVersionsSha256: migrationVersionsSha256(sourceVersions),
  dbContainer: dbName,
  dbHostname: 'db',
  databaseVolume: dbMount[0].Name,
  apiContainer: apiName,
  readerSignature: 'public.owner_financial_position_v1(uuid,date)',
  containers: profileContainers,
};
writeFileSync(profilePath, `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 });
chmodSync(profilePath, 0o600);
verifyInternalTarget(profile, { expectedWorkdir: workdir });

process.env.RCSS_INTERNAL_TEST_PROFILE = profilePath;
process.env.RCSS_TEST_WORKDIR = workdir;
process.env.RCSS_TEST_DB_SYSTEM_IDENTIFIER = profile.systemIdentifier;
const local = localSupabaseEnvironment();
if (local.API_URL !== 'http://127.0.0.1:57331')
  fail('Supabase API URL differs from the canonical loopback endpoint');
for (const path of ['/auth/v1/health', '/rest/v1/']) {
  const response = await fetch(`${local.API_URL}${path}`, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) fail(`${path} returned HTTP ${response.status}`);
}

const credentialsStat = statSync(join(workdir, 'dev-identities.json'));
if (!credentialsStat.isFile() || (credentialsStat.mode & 0o777) !== 0o600)
  fail('development identity credentials must be a private mode-0600 file');
const credentials = JSON.parse(readFileSync(join(workdir, 'dev-identities.json'), 'utf8'));
const shopId = '00000000-0000-4000-8000-000000000001';
const authenticatedSessions = new Map();
for (const identity of [
  { email: 'owner@example.test', password: credentials.ownerPassword, role: 'owner' },
  { email: 'worker@example.test', password: credentials.workerPassword, role: 'worker' },
]) {
  if (!/^[A-Za-z0-9_-]{48,}$/u.test(identity.password ?? ''))
    fail(`the local ${identity.role} credential is missing or malformed`);
  let session;
  let lastStatus = 0;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let response;
    try {
      response = await fetch(`${local.API_URL}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { apikey: local.ANON_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ email: identity.email, password: identity.password }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      lastStatus = 504;
      await new Promise((accept) => setTimeout(accept, 2_000));
      continue;
    }
    lastStatus = response.status;
    if (response.ok) {
      session = await response.json();
      break;
    }
    if (
      response.status !== 500 &&
      response.status !== 502 &&
      response.status !== 503 &&
      response.status !== 504
    )
      fail(`local ${identity.role} authentication returned HTTP ${response.status}`);
    await new Promise((accept) => setTimeout(accept, 2_000));
  }
  if (!session?.access_token || !session.user?.id)
    fail(`local ${identity.role} authentication did not become ready (last HTTP ${lastStatus})`);
  let membership;
  try {
    membership = await fetch(
      `${local.API_URL}/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${session.user.id}&revoked_at=is.null&select=role`,
      {
        headers: { apikey: local.ANON_KEY, Authorization: `Bearer ${session.access_token}` },
        signal: AbortSignal.timeout(30_000),
      },
    );
  } catch {
    fail(`authenticated local ${identity.role} membership read timed out`);
  }
  if (!membership.ok)
    fail(`authenticated local ${identity.role} membership read returned HTTP ${membership.status}`);
  const memberships = await membership.json();
  if (memberships.length !== 1 || memberships[0].role !== identity.role)
    fail(
      `local ${identity.role} identity does not have exactly one active matching shop membership`,
    );
  authenticatedSessions.set(identity.role, session.access_token);
}

async function rpc(role, name, args) {
  let response;
  try {
    response = await fetch(`${local.API_URL}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: local.ANON_KEY,
        Authorization: `Bearer ${authenticatedSessions.get(role)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    fail(`${role} authenticated RPC ${name} timed out or could not connect`);
  }
  if (!response.ok) fail(`${role} authenticated RPC ${name} returned HTTP ${response.status}`);
  const result = await response.json();
  if (result === null || result === undefined)
    fail(`${role} authenticated RPC ${name} returned no data`);
  return result;
}

const ownerPolicy = await rpc('owner', 'owner_refund_policy_v1', { p_shop_id: shopId });
await rpc('owner', 'owner_refund_approval_queue_v1', { p_shop_id: shopId });
const workerPolicy = await rpc('worker', 'worker_refund_policy_v1', { p_shop_id: shopId });
await rpc('worker', 'worker_refund_request_status_v1', { p_shop_id: shopId });
if (
  ownerPolicy.available !== true ||
  workerPolicy.available !== true ||
  workerPolicy.delegated !== true
)
  fail(
    'authenticated Owner/Worker refund policy readers do not agree with the local delegated policy',
  );

console.log(`Verified ${projectId} on Docker context desktop-linux.`);
console.log(
  `PostgreSQL system ID ${profile.systemIdentifier}; ${ledger.length} ordered source migrations.`,
);
console.log('API and database host ports are bound to 127.0.0.1 only.');
console.log('Owner/Worker login, membership, and delegated refund policy/readers succeeded.');
console.log(`Current container identity profile: ${profilePath}`);
