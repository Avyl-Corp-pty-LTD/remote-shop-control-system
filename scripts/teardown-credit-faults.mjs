import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const environment = localSupabaseEnvironment();
const databaseUrl = environment.DB_URL;
const parsed = new URL(databaseUrl);
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
  !['postgresql:', 'postgres:'].includes(parsed.protocol) ||
  parsed.port !==
    (environment.E2E_TARGET_KIND === 'internal' ? environment.E2E_DB_PORT : '54442') ||
  parsed.pathname !== '/postgres'
)
  throw new Error('Refusing credit fault teardown outside this project local database.');
execFileSync(
  'psql',
  [
    databaseUrl,
    '-v',
    'ON_ERROR_STOP=1',
    '-f',
    resolve('supabase/local/credit-faults.teardown.sql'),
  ],
  { stdio: 'inherit' },
);
