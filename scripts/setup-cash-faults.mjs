import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
const status = execFileSync('supabase', ['status', '-o', 'env'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
});
const databaseUrl = status.match(/^DB_URL="?([^"\r\n]+)"?$/m)?.[1];
if (!databaseUrl)
  throw new Error('Cash fault setup requires the isolated local Supabase database URL.');
let parsed;
try {
  parsed = new URL(databaseUrl);
} catch {
  throw new Error('Cash fault setup requires the isolated local Supabase database URL.');
}
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
  !['postgresql:', 'postgres:'].includes(parsed.protocol) ||
  parsed.port !== '54332' ||
  parsed.pathname !== '/postgres'
)
  throw new Error('Refusing cash fault setup outside this project local database port 54332.');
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
