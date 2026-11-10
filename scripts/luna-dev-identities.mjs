import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workdir = '/Users/siyazingcaqithi/Documents/luna-pre-sprint6-dev-backend';
const profilePath = join(workdir, 'dev-identity-profile.json');
const credentialsPath = join(workdir, 'dev-identities.json');
const env = {
  ...process.env,
  RCSS_INTERNAL_TEST_PROFILE: profilePath,
  RCSS_TEST_WORKDIR: workdir,
};
process.env.RCSS_INTERNAL_TEST_PROFILE = profilePath;
process.env.RCSS_TEST_WORKDIR = workdir;

// Verify Docker, network, mounted volume, system ID, migration ledger, and loopback
// bindings before any Auth or membership write.
const local = localSupabaseEnvironment.call(null);
if (local.API_URL !== 'http://127.0.0.1:57331')
  throw new Error('Refusing local identity provisioning for a noncanonical API URL.');
requireLocalUrl(local.API_URL);

let credentials;
if (existsSync(credentialsPath)) {
  credentials = JSON.parse(readFileSync(credentialsPath, 'utf8'));
  const mode = statSync(credentialsPath).mode & 0o777;
  if (mode !== 0o600) throw new Error('Refusing credentials file that is not mode 0600.');
} else {
  credentials = {
    ownerPassword: randomBytes(36).toString('base64url'),
    workerPassword: randomBytes(36).toString('base64url'),
  };
  writeFileSync(credentialsPath, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  chmodSync(credentialsPath, 0o600);
}
if (
  !/^[A-Za-z0-9_-]{48,}$/u.test(credentials.ownerPassword ?? '') ||
  !/^[A-Za-z0-9_-]{48,}$/u.test(credentials.workerPassword ?? '')
)
  throw new Error('Refusing malformed local development credential file.');

env.DEV_OWNER_PASSWORD = credentials.ownerPassword;
env.DEV_WORKER_PASSWORD = credentials.workerPassword;
const provision = spawnSync(
  process.execPath,
  [join(sourceRoot, 'scripts/provision-local-identities.mjs')],
  { cwd: sourceRoot, env, stdio: 'inherit' },
);
if (provision.error) throw provision.error;
if (provision.status !== 0) process.exitCode = provision.status ?? 1;
else console.log(`Local credentials are stored outside Git at ${credentialsPath} (mode 0600).`);
