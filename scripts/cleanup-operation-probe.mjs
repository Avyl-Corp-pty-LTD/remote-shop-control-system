import { execFileSync } from 'node:child_process';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const databaseUrl = localSupabaseEnvironment().DB_URL;
let parsed;
try {
  parsed = new URL(databaseUrl);
} catch {
  throw new Error('Refusing operation-probe cleanup without a valid local database URL.');
}
const guardedInternalProfile = Boolean(process.env.RCSS_INTERNAL_TEST_PROFILE);
if (
  !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
  !['postgresql:', 'postgres:'].includes(parsed.protocol) ||
  (!guardedInternalProfile && parsed.port !== '54442') ||
  parsed.pathname !== '/postgres'
) {
  throw new Error(
    'Refusing operation-probe cleanup outside this RCSS local database on port 54442.',
  );
}

const psql = (...args) =>
  execFileSync('psql', [databaseUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', ...args], {
    encoding: 'utf8',
  });
const activeProbeUsers = psql(
  '-c',
  `select count(*)::text from pg_catalog.pg_stat_activity
  where datname=current_database() and pid<>pg_backend_pid() and state<>'idle'
    and (query ilike '%submit_system_probe%' or query ilike '%system.probe%')`,
).trim();
if (activeProbeUsers !== '0') {
  throw new Error(
    `Refusing probe cleanup while ${activeProbeUsers} local backend(s) are using the probe.`,
  );
}

if (psql('-c', 'select current_database()').trim() !== 'postgres') {
  throw new Error('Refusing operation-probe cleanup outside the local RCSS postgres database.');
}

// Operation types are immutable reference data. Remove only the temporary
// endpoint; a verified local migration reset is the only safe way to remove
// its registry row and any related operation history.
psql('-c', 'drop function if exists public.submit_system_probe(jsonb)');
const result = psql(
  '-c',
  `select exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname='submit_system_probe' and pg_get_function_identity_arguments(p.oid)='p_envelope jsonb')::text
  ||'|'||exists(select 1 from public.operation_types where code='system.probe')::text;`,
).trim();
const state = result.split('\n').at(-1);
if (!['false|false', 'false|true'].includes(state)) {
  throw new Error(`Unexpected operation-probe cleanup result: ${state}`);
}
if (state === 'false|true') {
  process.stdout.write(
    'Probe function removed. Immutable operation type remains by registry policy; use a verified local RCSS migration reset to remove the fixture type and any operation history safely.\n',
  );
} else {
  process.stdout.write('Local RCSS operation-probe function and type removed.\n');
}
