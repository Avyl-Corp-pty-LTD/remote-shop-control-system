import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  APPROVED_DISPOSABLE,
  disposableIdentityFor,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

const action = process.argv[2];
if (!['start', 'stop'].includes(action))
  throw new Error('Usage: node scripts/disposable-supabase-lifecycle.mjs <start|stop>');
const expectedIdentity = disposableIdentityFor(
  process.env.RCSS_TEST_DB_SYSTEM_IDENTIFIER ?? APPROVED_DISPOSABLE.systemIdentifier,
);

const configPath = resolve(APPROVED_DISPOSABLE.workdir, 'supabase/config.toml');
const configText = readFileSync(configPath, 'utf8');
const projectId = configText.match(/^project_id\s*=\s*"([^"]+)"/mu)?.[1];
const apiPort = configText.match(/^\[api\][\s\S]*?^port\s*=\s*(\d+)/mu)?.[1];
const dbPort = configText.match(/^\[db\][\s\S]*?^port\s*=\s*(\d+)/mu)?.[1];
if (
  projectId !== APPROVED_DISPOSABLE.projectId ||
  apiPort !== APPROVED_DISPOSABLE.apiUrl.split(':').at(-1) ||
  dbPort !== APPROVED_DISPOSABLE.dbPort
)
  throw new Error(
    'Refusing Supabase lifecycle operation: disposable project or ports do not match the pinned RCSS profile.',
  );

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  return result;
}

function inspectContainer(name) {
  const inspected = run('docker', ['inspect', name, '--format', '{{json .Config.Labels}}']);
  if (inspected.status !== 0) return false;
  const labels = JSON.parse(inspected.stdout.trim());
  if (
    labels['com.supabase.cli.project'] !== APPROVED_DISPOSABLE.projectId ||
    resolve(labels['com.supabase.cli.workdir']) !== APPROVED_DISPOSABLE.workdir
  )
    throw new Error(
      `Refusing Supabase lifecycle operation: ${name} has an unexpected project/workdir label.`,
    );
  return true;
}

const exists = [APPROVED_DISPOSABLE.dbContainer, APPROVED_DISPOSABLE.apiContainer].map(
  inspectContainer,
);
if (action === 'stop') {
  if (exists.some((value) => !value))
    throw new Error(
      'Refusing Supabase stop: the approved disposable stack is not fully identified and running.',
    );
  const status = run('pnpm', [
    'exec',
    'supabase',
    '--workdir',
    APPROVED_DISPOSABLE.workdir,
    'status',
    '-o',
    'env',
  ]);
  if (status.status !== 0)
    throw new Error(
      `Refusing Supabase stop: approved disposable status unavailable (${status.stderr.trim()}).`,
    );
  const values = Object.fromEntries(
    status.stdout.split(/\r?\n/u).flatMap((line) => {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/u);
      return match ? [[match[1], match[2].replace(/^['"]|['"]$/gu, '')]] : [];
    }),
  );
  requireDisposableSupabase({
    workdir: APPROVED_DISPOSABLE.workdir,
    projectId: APPROVED_DISPOSABLE.projectId,
    disposableMarker: expectedIdentity.marker,
    apiUrl: values.API_URL,
    dbUrl: values.DB_URL,
    expectedSystemIdentifier: expectedIdentity.systemIdentifier,
    expectedApiPort: APPROVED_DISPOSABLE.apiUrl.split(':').at(-1),
    expectedDbPort: APPROVED_DISPOSABLE.dbPort,
  });
} else if (exists.some(Boolean)) {
  // A partially running stack is only safe to start if every present container
  // already carries the pinned project/workdir labels.
  for (const name of [APPROVED_DISPOSABLE.dbContainer, APPROVED_DISPOSABLE.apiContainer])
    inspectContainer(name);
}

const result = run('pnpm', ['exec', 'supabase', '--workdir', APPROVED_DISPOSABLE.workdir, action], {
  stdio: 'inherit',
});
if (result.status !== 0) process.exitCode = result.status ?? 1;
else if (action === 'start') {
  const verify = run(process.execPath, ['scripts/with-disposable-supabase.mjs', 'true'], {
    stdio: 'inherit',
  });
  process.exitCode = verify.status ?? 1;
}
