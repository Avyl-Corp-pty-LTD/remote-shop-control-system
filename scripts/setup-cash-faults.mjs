import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

// Validate the explicit disposable target and live database identity before DDL.
const { DB_URL: databaseUrl } = localSupabaseEnvironment();
let parsed;
try {
  parsed = new URL(databaseUrl);
} catch {
  throw new Error('Cash fault setup requires the isolated local Supabase database URL.');
}
const guardedInternalProfile = Boolean(process.env.RCSS_INTERNAL_TEST_PROFILE);
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
  !['postgresql:', 'postgres:'].includes(parsed.protocol) ||
  (!guardedInternalProfile && parsed.port !== '54442') ||
  parsed.pathname !== '/postgres'
)
  throw new Error('Refusing cash fault setup outside this project local database port 54442.');
const present = execFileSync(
  'psql',
  [
    databaseUrl,
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    "select (to_regprocedure('public.expense_record(jsonb)') is not null)::text || '|' || (to_regprocedure('public.cash_count(jsonb)') is not null)::text",
  ],
  { encoding: 'utf8' },
).trim();
if (present !== 'true|true')
  throw new Error(`Production cash RPC missing or invalid local fixture state: ${present}`);
execFileSync(
  'psql',
  [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-f', resolve('supabase/local/cash-faults.setup.sql')],
  { stdio: 'inherit' },
);
