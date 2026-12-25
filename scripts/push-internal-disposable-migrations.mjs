import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  loadInternalProfile,
  migrationVersionsSha256,
  verifyInternalTarget,
} from './internal-disposable-target.mjs';
import { stagePendingMigrations } from './internal-disposable-migration-stage.mjs';

const [
  profilePath,
  expectedWorkdir,
  expectedDatabase,
  expectedCount,
  expectedLatest,
  expectedFinalCount,
  expectedFinalLatest,
  cliPath,
  expectedCliSha256,
  sourceRepoRoot,
] = process.argv.slice(2);
if (
  !expectedFinalCount ||
  !expectedFinalLatest ||
  !cliPath ||
  !expectedCliSha256 ||
  !sourceRepoRoot
)
  throw new Error(
    'Usage: node scripts/push-internal-disposable-migrations.mjs <profile> <expected-workdir> <db> <count> <latest> <final-count> <final-latest> <pinned-local-supabase-cli> <cli-sha256> <canonical-repo-root>',
  );
if (!/^\d+$/u.test(expectedCount) || !/^\d+$/u.test(expectedFinalCount))
  throw new Error('Refusing migration push: expected migration counts must be explicit integers.');
if (
  (Number(expectedCount) === 0 ? expectedLatest !== 'none' : !/^\d{14}$/u.test(expectedLatest)) ||
  !/^\d{14}$/u.test(expectedFinalLatest)
)
  throw new Error(
    'Refusing migration push: expected migration versions must be explicit 14-digit values.',
  );
if (!/^[a-f0-9]{64}$/u.test(expectedCliSha256))
  throw new Error('Refusing migration push: expected CLI SHA-256 is malformed.');

const profile = loadInternalProfile(profilePath, expectedWorkdir);
if (
  profile.database !== expectedDatabase ||
  profile.migrationCount !== Number(expectedCount) ||
  profile.latestMigration !== expectedLatest
)
  throw new Error(
    'Refusing migration push: the restored baseline differs from the explicit operator expectations.',
  );

const migrationDir = resolve(profile.workdir, 'supabase/migrations');
const cli = resolve(cliPath);
const cliDigest = createHash('sha256').update(readFileSync(cli)).digest('hex');
if (cliDigest !== expectedCliSha256)
  throw new Error(
    'Refusing migration push: Supabase CLI checksum does not match the operator expectation.',
  );
const version = spawnSync(cli, ['--version'], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
if (version.error || version.status !== 0 || version.stdout.trim() !== '2.114.0')
  throw new Error(
    'Refusing migration push: installed Supabase CLI is not the repository-pinned 2.114.0 release.',
  );

const dbContainer = profile.containers.find((entry) => entry.name === profile.dbContainer);
verifyInternalTarget(profile, { expectedWorkdir });
const staging = stagePendingMigrations({
  sourceDirectory: resolve(sourceRepoRoot, 'supabase/migrations'),
  targetDirectory: migrationDir,
  expectedCount: Number(expectedCount),
  expectedLatest,
  finalCount: Number(expectedFinalCount),
  finalLatest: expectedFinalLatest,
  expectedVersions: profile.migrationVersions,
});
const migrations = readdirSync(migrationDir)
  .filter((name) => /^\d{14}_.+\.sql$/u.test(name))
  .sort();
if (
  staging.migrationCount !== Number(expectedFinalCount) ||
  staging.latestMigration !== expectedFinalLatest
)
  throw new Error(
    'Refusing migration push: staged candidate differs from explicit final expectations.',
  );

const dbEndpoint = dbContainer?.publishedPorts?.filter(
  (entry) => entry.containerPort === '5432/tcp' && entry.hostIp === '127.0.0.1',
);
if (dbEndpoint?.length !== 1 || !/^\d+$/u.test(dbEndpoint[0].hostPort))
  throw new Error(
    'Refusing migration push: target does not have one exact loopback-only database endpoint.',
  );

// The profile guard checks the full project/container identity and loopback-only
// binding before this CLI is allowed to connect. PGPASSWORD is supplied only in
// the child process environment, never in argv or output.
const container = spawnSync('docker', ['inspect', dbContainer.id], {
  encoding: 'utf8',
  maxBuffer: 1024 * 1024,
});
if (container.error || container.status !== 0)
  throw new Error(
    'Refusing migration push: verified disposable database credentials are unavailable.',
  );
let inspectedContainer;
try {
  inspectedContainer = JSON.parse(container.stdout)[0];
} catch {
  throw new Error(
    'Refusing migration push: disposable database container inspection is malformed.',
  );
}
if (
  inspectedContainer?.Id !== dbContainer.id ||
  inspectedContainer?.Name !== `/${dbContainer.name}`
)
  throw new Error(
    'Refusing migration push: database credential source differs from the guarded container.',
  );
const password = (inspectedContainer.Config?.Env ?? [])
  .find((entry) => entry.startsWith('POSTGRES_PASSWORD='))
  ?.slice('POSTGRES_PASSWORD='.length);
if (!password)
  throw new Error('Refusing migration push: disposable database credential is missing.');
const databaseUrl = `postgresql://postgres@127.0.0.1:${dbEndpoint[0].hostPort}/${expectedDatabase}`;
const migration = spawnSync(
  cli,
  ['--workdir', profile.workdir, 'db', 'push', '--db-url', databaseUrl, '--skip-vault', '--yes'],
  {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PGPASSWORD: password, PGSSLMODE: 'disable', PGCONNECT_TIMEOUT: '60' },
  },
);
const rawLog = `${migration.stdout ?? ''}${migration.stderr ?? ''}`;
const safeLog = rawLog
  .replace(/postgres(?:ql)?:\/\/\S+/giu, '[redacted local database URL]')
  .replace(/\b(?:PGPASSWORD|POSTGRES_PASSWORD|PASSWORD|SECRET|TOKEN|API_KEY)=\S+/giu, '[redacted]');
const logPath = resolve(profile.workdir, `${expectedDatabase}-migration-rehearsal.log`);
writeFileSync(logPath, safeLog, { mode: 0o600 });
if (migration.error || migration.status !== 0)
  throw new Error(
    `Supabase migration push failed (exit ${migration.status}): see preserved log ${logPath}`,
  );

const completed = {
  ...profile,
  migrationCount: Number(expectedFinalCount),
  latestMigration: expectedFinalLatest,
  migrationVersions: migrations.map((name) => name.slice(0, 14)),
  migrationVersionsSha256: migrationVersionsSha256(migrations.map((name) => name.slice(0, 14))),
};
const finalEvidence = verifyInternalTarget(completed, { expectedWorkdir });
const finalProfile = resolve(profile.workdir, 'internal-target-migrated.json');
writeFileSync(finalProfile, `${JSON.stringify(completed, null, 2)}\n`, { mode: 0o600 });
console.log(
  JSON.stringify(
    {
      result: 'all-pending-migrations-applied-and-verified',
      from: `${expectedCount}/${expectedLatest}`,
      to: `${expectedFinalCount}/${expectedFinalLatest}`,
      databaseIdentity: finalEvidence.databaseIdentity,
      cliVersion: version.stdout.trim(),
      cliSha256: cliDigest,
      contentManifestSha256: staging.contentManifestSha256,
      prefixContentManifestSha256: staging.prefixContentManifestSha256,
      logPath,
      profilePath: finalProfile,
    },
    null,
    2,
  ),
);
