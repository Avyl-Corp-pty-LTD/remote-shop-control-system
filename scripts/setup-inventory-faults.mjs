import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
requireLocalUrl(env.API_URL);
const databaseUrl = env.DB_URL;
let parsed;
try {
  parsed = new URL(databaseUrl);
} catch {
  throw new Error('Inventory fault setup requires local Supabase.');
}
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
  parsed.protocol !== 'postgresql:' ||
  parsed.port !== '54442' ||
  parsed.pathname !== '/postgres'
)
  throw new Error('Refusing inventory fault setup outside this project local database port 54442.');

const state = execFileSync(
  'psql',
  [
    databaseUrl,
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    "select (to_regprocedure('public.inventory_opening_balance(jsonb)') is not null)::text || '|' || (to_regprocedure('public.submit_inventory_with_local_fault(jsonb,text)') is not null)::text",
  ],
  { encoding: 'utf8' },
).trim();
if (!['true|false', 'true|true'].includes(state))
  throw new Error(`Production inventory RPC missing or invalid fixture state: ${state}`);
execFileSync(
  'psql',
  [
    databaseUrl,
    '-v',
    'ON_ERROR_STOP=1',
    '-f',
    resolve('supabase/local/inventory-faults.setup.sql'),
  ],
  { stdio: 'inherit' },
);
