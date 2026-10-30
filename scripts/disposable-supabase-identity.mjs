import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// This profile is intentionally pinned to the reviewed scratch stack. A caller
// cannot authorize its own target by setting a port or a disposable marker.
export const APPROVED_DISPOSABLE = Object.freeze({
  projectId: 'rcss-sprint133-replay-20261021',
  workdir: '/tmp/rcss-sprint133-replay-20261021-2',
  apiUrl: 'http://127.0.0.1:54441',
  dbHost: '127.0.0.1',
  dbPort: '54442',
  database: 'postgres',
  systemIdentifier: '7701326137001095207',
  marker: 'RCSS-DISPOSABLE:rcss-sprint133-replay-20261021:7701326137001095207',
  dbContainer: 'supabase_db_rcss-sprint133-replay-20261021',
  apiContainer: 'supabase_kong_rcss-sprint133-replay-20261021',
});

export function disposableIdentityFor(systemIdentifier) {
  if (!/^\d{10,20}$/u.test(String(systemIdentifier)))
    throw new Error('Refusing test target: expected PostgreSQL system identifier is malformed.');
  return Object.freeze({
    ...APPROVED_DISPOSABLE,
    systemIdentifier: String(systemIdentifier),
    marker: `RCSS-DISPOSABLE:${APPROVED_DISPOSABLE.projectId}:${systemIdentifier}`,
  });
}

export function validateDisposableConfig(config, expected = APPROVED_DISPOSABLE) {
  const missing = [
    'workdir',
    'projectId',
    'disposableMarker',
    'apiUrl',
    'dbUrl',
    'expectedSystemIdentifier',
    'expectedApiPort',
    'expectedDbPort',
  ].filter((key) => !config?.[key]);
  if (missing.length)
    throw new Error(`Disposable RCSS environment is not explicit; missing ${missing.join(', ')}.`);

  const workdir = resolve(config.workdir);
  if (workdir !== expected.workdir)
    throw new Error(
      'Refusing test target: Supabase workdir is not the approved disposable RCSS project.',
    );
  if (config.projectId !== expected.projectId)
    throw new Error(
      'Refusing test target: Supabase project identity is not the approved disposable RCSS project.',
    );
  if (config.disposableMarker !== expected.marker)
    throw new Error(
      'Refusing test target: explicit disposable marker does not match the approved project.',
    );
  if (config.expectedSystemIdentifier !== expected.systemIdentifier)
    throw new Error(
      'Refusing test target: expected database identity is not the approved disposable RCSS cluster.',
    );
  if (String(config.expectedApiPort) !== expected.apiUrl.split(':').at(-1))
    throw new Error('Refusing test target: API port is not the approved disposable port.');
  if (String(config.expectedDbPort) !== expected.dbPort)
    throw new Error('Refusing test target: database port is not the approved disposable port.');

  let api;
  let db;
  try {
    api = new URL(config.apiUrl);
    db = new URL(config.dbUrl);
  } catch {
    throw new Error('Refusing test target: API or database URL is malformed.');
  }
  if (
    api.origin !== expected.apiUrl ||
    api.pathname !== '/' ||
    api.username ||
    api.password ||
    api.search ||
    api.hash
  )
    throw new Error(
      'Refusing test target: API URL does not match the approved disposable Supabase endpoint.',
    );
  if (
    !['postgres:', 'postgresql:'].includes(db.protocol) ||
    db.hostname !== expected.dbHost ||
    db.port !== expected.dbPort ||
    db.pathname !== `/${expected.database}` ||
    db.username !== 'postgres' ||
    db.search ||
    db.hash
  )
    throw new Error(
      'Refusing test target: database URL does not match the approved disposable RCSS database.',
    );
  return { ...config, workdir, apiUrl: api.origin };
}

function exec(command, args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function verifySupabaseProject(expected) {
  let configText;
  try {
    configText = readFileSync(resolve(expected.workdir, 'supabase/config.toml'), 'utf8');
  } catch (error) {
    // The approved replay volume can outlive its temporary source checkout.
    // In that case, the exact project and workdir labels, mapped endpoints,
    // and live PostgreSQL system identifier below remain the identity proof.
    if (error?.code !== 'ENOENT' || expected.projectId !== APPROVED_DISPOSABLE.projectId)
      throw error;
  }
  if (configText) {
    const projectMatch = configText.match(/^project_id\s*=\s*"([^"]+)"/mu);
    if (projectMatch?.[1] !== expected.projectId)
      throw new Error(
        'Refusing test target: disposable workdir config has a different project_id.',
      );
  }
  for (const [name, expectedPort] of [
    [expected.dbContainer, expected.dbPort],
    [expected.apiContainer, expected.apiUrl.split(':').at(-1)],
  ]) {
    const labels = JSON.parse(
      exec('docker', ['inspect', name, '--format', '{{json .Config.Labels}}']),
    );
    if (
      labels['com.supabase.cli.project'] !== expected.projectId ||
      resolve(labels['com.supabase.cli.workdir']) !== expected.workdir
    )
      throw new Error(
        `Refusing test target: ${name} labels do not identify the approved disposable project.`,
      );
    const ports = JSON.parse(
      exec('docker', ['inspect', name, '--format', '{{json .NetworkSettings.Ports}}']),
    );
    const containerPort = name === expected.dbContainer ? '5432/tcp' : '8000/tcp';
    const published = ports[containerPort]?.some((entry) => entry.HostPort === expectedPort);
    if (!published)
      throw new Error(`Refusing test target: ${name} does not publish the approved host port.`);
  }
}

function verifyDatabaseIdentity(dbUrl, expected) {
  const query =
    "select current_database() || '|' || (select system_identifier::text from pg_control_system())";
  const actual = exec('psql', [dbUrl, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', query]);
  const wanted = `${expected.database}|${expected.systemIdentifier}`;
  if (actual !== wanted)
    throw new Error(
      `Refusing test target: live database identity mismatch (expected ${wanted}, received ${actual}).`,
    );
}

export function disposableAnalyticsEnabled(configText) {
  const section = configText.match(/^\[analytics\]\s*([\s\S]*?)(?=^\[|\s*$)/mu)?.[1];
  const configured = section?.match(/^\s*enabled\s*=\s*(true|false)\s*$/mu)?.[1];
  // Supabase's default is enabled. Missing or malformed config must not silently
  // make a required service disappear from the health check.
  return configured !== 'false';
}

// Supabase CLI may return from db reset while API-adjacent containers are
// still starting. Poll their reported health before launching the next child
// or issuing another destructive reset; this is a live readiness check, not a
// timing assumption.
export function waitForDisposableServices({ timeoutMs = 180_000, pollMs = 1_000 } = {}) {
  const configText = readFileSync(
    resolve(APPROVED_DISPOSABLE.workdir, 'supabase/config.toml'),
    'utf8',
  );
  const names = [
    APPROVED_DISPOSABLE.dbContainer,
    APPROVED_DISPOSABLE.apiContainer,
    `supabase_auth_${APPROVED_DISPOSABLE.projectId}`,
    `supabase_storage_${APPROVED_DISPOSABLE.projectId}`,
    `supabase_realtime_${APPROVED_DISPOSABLE.projectId}`,
    ...(disposableAnalyticsEnabled(configText)
      ? [`supabase_analytics_${APPROVED_DISPOSABLE.projectId}`]
      : []),
  ];
  const deadline = Date.now() + timeoutMs;
  let last = [];
  while (Date.now() < deadline) {
    last = names.map((name) => {
      try {
        const raw = exec('docker', [
          'inspect',
          name,
          '--format',
          '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}',
        ]);
        const [state, health] = raw.split('|');
        return { name, state, health };
      } catch {
        return { name, state: 'missing', health: 'missing' };
      }
    });
    if (
      last.every(
        (entry) =>
          entry.state === 'running' &&
          (entry.health === 'healthy' ||
            (entry.name === APPROVED_DISPOSABLE.apiContainer && entry.health === 'no-healthcheck')),
      )
    )
      return last;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pollMs);
  }
  throw new Error(
    `Disposable Supabase services did not become healthy within ${timeoutMs}ms: ${JSON.stringify(last)}.`,
  );
}

export function requireDisposableSupabase(config, { verify = true } = {}) {
  const expected = disposableIdentityFor(
    config?.expectedSystemIdentifier ?? APPROVED_DISPOSABLE.systemIdentifier,
  );
  const approved = validateDisposableConfig(config, expected);
  if (verify) {
    verifySupabaseProject(expected);
    verifyDatabaseIdentity(approved.dbUrl, expected);
  }
  return approved;
}

// Used only by the aggregate immediately after a manifest-declared database
// rebuild. The project/workdir labels and published endpoints remain pinned;
// the fresh PostgreSQL system identifier is then carried explicitly to every
// later child invocation and evidence record.
export function observeRebuiltDisposableIdentity(dbUrl) {
  verifySupabaseProject(APPROVED_DISPOSABLE);
  const query =
    "select current_database() || '|' || (select system_identifier::text from pg_control_system()) || '|' || current_setting('server_version_num')";
  const actual = exec('psql', [dbUrl, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', query]);
  const match = actual.match(/^([^|]+)\|(\d{10,20})\|(\d+)$/u);
  if (
    !match ||
    match[1] !== APPROVED_DISPOSABLE.database ||
    Number(match[3]) < 170000 ||
    Number(match[3]) >= 180000
  )
    throw new Error(
      `Refusing refreshed disposable identity: expected PostgreSQL 17 database ${APPROVED_DISPOSABLE.database}, received ${actual}.`,
    );
  return disposableIdentityFor(match[2]);
}

export function disposableConfigFromEnvironment(env = process.env) {
  return {
    workdir: env.RCSS_TEST_WORKDIR,
    projectId: env.RCSS_TEST_PROJECT_ID,
    disposableMarker: env.RCSS_TEST_DISPOSABLE_MARKER,
    apiUrl: env.RCSS_TEST_API_URL,
    dbUrl: env.RCSS_TEST_DB_URL,
    expectedSystemIdentifier: env.RCSS_TEST_DB_SYSTEM_IDENTIFIER,
    expectedApiPort: env.RCSS_TEST_API_PORT,
    expectedDbPort: env.RCSS_TEST_DB_PORT,
  };
}
