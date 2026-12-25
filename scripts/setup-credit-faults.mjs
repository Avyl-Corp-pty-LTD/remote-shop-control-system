import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const environment = localSupabaseEnvironment();
const databaseUrl = environment.DB_URL;
let parsed;
try {
  parsed = new URL(databaseUrl);
} catch {
  throw new Error('Credit fault setup requires the isolated local Supabase database URL.');
}
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
  !['postgresql:', 'postgres:'].includes(parsed.protocol) ||
  parsed.port !==
    (environment.E2E_TARGET_KIND === 'internal' ? environment.E2E_DB_PORT : '54442') ||
  parsed.pathname !== '/postgres'
) {
  throw new Error('Refusing credit fault setup outside this project local database port 54442.');
}
const installed = execFileSync(
  'psql',
  [
    databaseUrl,
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    "select (to_regprocedure('public.create_sale(jsonb)') is not null)::text||'|'||(to_regprocedure('public.record_credit_repayment(jsonb)') is not null)::text",
  ],
  { encoding: 'utf8' },
).trim();
if (installed !== 'true|true') throw new Error(`Production credit RPC missing: ${installed}`);
execFileSync(
  'psql',
  [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-f', resolve('supabase/local/credit-faults.setup.sql')],
  { stdio: 'inherit' },
);
