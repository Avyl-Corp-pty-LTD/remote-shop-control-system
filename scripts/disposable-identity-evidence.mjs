import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  APPROVED_DISPOSABLE,
  disposableAnalyticsEnabled,
  disposableIdentityFor,
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

const requestedSystemIdentifier = process.env.RCSS_TEST_DB_SYSTEM_IDENTIFIER;
if (!requestedSystemIdentifier)
  throw new Error(
    'The live disposable PostgreSQL system identifier must be explicitly configured.',
  );
const expected = disposableIdentityFor(requestedSystemIdentifier);
const target = requireDisposableSupabase(disposableConfigFromEnvironment());
const config = readFileSync(resolve(target.workdir, 'supabase/config.toml'), 'utf8');
const actualProject = config.match(/^project_id\s*=\s*"([^"]+)"/mu)?.[1];
const actualApiPort = config.match(/^\[api\][\s\S]*?^port\s*=\s*(\d+)/mu)?.[1];
const actualDbPort = config.match(/^\[db\][\s\S]*?^port\s*=\s*(\d+)/mu)?.[1];
const inspect = (name, servicePort) => {
  const labels = JSON.parse(
    execFileSync('docker', ['inspect', name, '--format', '{{json .Config.Labels}}'], {
      encoding: 'utf8',
    }).trim(),
  );
  const ports = JSON.parse(
    execFileSync('docker', ['inspect', name, '--format', '{{json .NetworkSettings.Ports}}'], {
      encoding: 'utf8',
    }).trim(),
  );
  return {
    container: name,
    projectLabel: labels['com.supabase.cli.project'],
    workdirLabel: labels['com.supabase.cli.workdir'],
    publishedHostPorts: ports[servicePort]?.map((item) => item.HostPort) ?? [],
  };
};
const databaseIdentity = execFileSync(
  'psql',
  [
    target.dbUrl,
    '-X',
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    "select current_database()||'|'||(select system_identifier::text from pg_control_system())||'|'||current_setting('server_version')",
  ],
  { encoding: 'utf8' },
).trim();

console.log(
  JSON.stringify(
    {
      expected: {
        projectId: APPROVED_DISPOSABLE.projectId,
        workdir: APPROVED_DISPOSABLE.workdir,
        apiUrl: APPROVED_DISPOSABLE.apiUrl,
        dbHost: APPROVED_DISPOSABLE.dbHost,
        dbPort: APPROVED_DISPOSABLE.dbPort,
        database: APPROVED_DISPOSABLE.database,
        systemIdentifier: expected.systemIdentifier,
        marker: expected.marker,
      },
      actual: {
        projectId: actualProject,
        configuredApiPort: actualApiPort,
        configuredDbPort: actualDbPort,
        configuredAnalyticsEnabled: disposableAnalyticsEnabled(config),
        apiContainer: inspect(APPROVED_DISPOSABLE.apiContainer, '8000/tcp'),
        dbContainer: inspect(APPROVED_DISPOSABLE.dbContainer, '5432/tcp'),
        databaseIdentity,
      },
    },
    null,
    2,
  ),
);
