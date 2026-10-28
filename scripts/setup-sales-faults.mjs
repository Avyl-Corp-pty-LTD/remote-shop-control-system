import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const databaseUrl = localSupabaseEnvironment().DB_URL;
let parsed;
try {
  parsed = new URL(databaseUrl);
} catch {
  throw new Error('Sales fault setup requires the isolated local Supabase database URL.');
}
const guardedInternalProfile = Boolean(process.env.RCSS_INTERNAL_TEST_PROFILE);
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
  !['postgresql:', 'postgres:'].includes(parsed.protocol) ||
  (!guardedInternalProfile && parsed.port !== '54442') ||
  parsed.pathname !== '/postgres'
) {
  throw new Error('Refusing sales fault setup outside this project’s local database port 54442.');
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
    "select (to_regprocedure('public.create_sale(jsonb)') is not null)::text || '|' || (to_regprocedure('public.create_sale_with_local_fault(jsonb,text,uuid)') is not null)::text",
  ],
  { encoding: 'utf8' },
).trim();
if (!['true|false', 'true|true'].includes(installed))
  throw new Error(`Production sales RPC missing or invalid local fixture state: ${installed}`);

execFileSync(
  'psql',
  [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-f', resolve('supabase/local/sales-faults.setup.sql')],
  { stdio: 'inherit' },
);
