import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const databaseUrl = localSupabaseEnvironment().DB_URL;
let parsed;
try {
  parsed = new URL(databaseUrl);
} catch {
  throw new Error('Test probe setup requires the isolated local Supabase database URL.');
}
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
  !['postgresql:', 'postgres:'].includes(parsed.protocol) ||
  parsed.port !== '54442' ||
  parsed.pathname !== '/postgres'
) {
  throw new Error('Refusing test probe setup outside this project’s local database port 54442.');
}

const probeState = execFileSync(
  'psql',
  [
    databaseUrl,
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    "select (to_regprocedure('public.submit_system_probe(jsonb)') is not null)::text || '|' || exists(select 1 from public.operation_types where code='system.probe')::text",
  ],
  { encoding: 'utf8' },
).trim();
if (!['false|false', 'true|true'].includes(probeState)) {
  throw new Error(`Local probe endpoint/type mismatch before setup: ${probeState}`);
}

execFileSync(
  'psql',
  [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-f', resolve('supabase/local/operation-probe.setup.sql')],
  {
    stdio: 'inherit',
  },
);
