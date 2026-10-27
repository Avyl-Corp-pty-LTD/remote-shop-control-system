import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { loadInternalProfile, verifyInternalTarget } from './internal-disposable-target.mjs';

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
] = process.argv.slice(2);
if (!expectedFinalCount || !expectedFinalLatest || !cliPath || !expectedCliSha256)
  throw new Error(
    'Usage: node scripts/push-internal-disposable-migrations.mjs <profile> <expected-workdir> <db> <count> <latest> <final-count> <final-latest> <linux-cli> <cli-sha256>',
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

function docker(args) {
  return spawnSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function runDocker(args, description) {
  const result = docker(args);
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${description} failed (exit ${result.status}): ${(result.stderr || result.stdout).slice(-1500)}`,
    );
  return result.stdout.trim();
}

const profile = loadInternalProfile(profilePath, expectedWorkdir);
if (
  profile.database !== expectedDatabase ||
  profile.migrationCount !== Number(expectedCount) ||
  profile.latestMigration !== expectedLatest
)
  throw new Error(
    'Refusing migration push: the restored baseline differs from the explicit operator expectations.',
  );
const runnerName = `${profile.projectId}-migrator`;

const migrationDir = resolve(profile.workdir, 'supabase/migrations');
const migrations = readdirSync(migrationDir)
  .filter((name) => /^\d{14}_.+\.sql$/u.test(name))
  .sort();
if (
  migrations.length !== Number(expectedFinalCount) ||
  migrations.at(-1)?.slice(0, 14) !== expectedFinalLatest
)
  throw new Error(
    'Refusing migration push: repository migration count or latest version differs from explicit expectations.',
  );

const cli = resolve(cliPath);
const cliDigest = createHash('sha256').update(readFileSync(cli)).digest('hex');
if (cliDigest !== expectedCliSha256)
  throw new Error(
    'Refusing migration push: Supabase CLI binary checksum does not match the operator expectation.',
  );
const pgpassPath = resolve(profile.workdir, '.pgpass');
const pgpassText = readFileSync(pgpassPath, 'utf8');
const password = pgpassText.trim().split(':').at(-1);
if (!password || pgpassText.split(/\r?\n/u).filter(Boolean).length !== 1)
  throw new Error('Refusing migration push: private pgpass file is missing or malformed.');
const dbContainer = profile.containers.find((entry) => entry.name === profile.dbContainer);
const runnerImage = 'node:24-bookworm-slim';
const runnerImageDetails = JSON.parse(
  runDocker(['image', 'inspect', runnerImage], 'inspecting pinned runner image'),
)[0];
const existingRunner = docker(['inspect', runnerName]);
let runner;
if (existingRunner.status === 0) {
  runner = JSON.parse(existingRunner.stdout)[0];
  if (runner.State?.Status !== 'running')
    throw new Error('Refusing migration push: existing migration runner is not running.');
} else {
  verifyInternalTarget(profile, { expectedWorkdir });
  const runnerId = runDocker(
    [
      'create',
      '--name',
      runnerName,
      '--network',
      profile.networkName,
      '--label',
      `rcss.internal.project=${profile.projectId}`,
      '--label',
      `rcss.internal.workdir=${resolve(profile.workdir)}`,
      '--label',
      `com.supabase.cli.project=${profile.projectId}`,
      '--label',
      `com.supabase.cli.workdir=${resolve(profile.workdir)}`,
      '--entrypoint',
      '/bin/sh',
      runnerImage,
      '-c',
      'sleep 3600',
    ],
    'creating a portless migration runner on the internal network',
  );
  runDocker(['start', runnerId], 'starting migration runner');
  runner = JSON.parse(runDocker(['inspect', runnerId], 'inspecting migration runner'))[0];
}
const runnerProfile = {
  ...profile,
  containers: (() => {
    const existing = profile.containers.find((entry) => entry.name === runnerName);
    if (
      existing &&
      (existing.id !== runner.Id ||
        existing.image !== runner.Config.Image ||
        existing.imageId !== runner.Image)
    )
      throw new Error(
        'Refusing migration push: explicitly profiled migration runner differs from the live container.',
      );
    return existing
      ? profile.containers
      : [
          ...profile.containers,
          { name: runnerName, id: runner.Id, image: runner.Config.Image, imageId: runner.Image },
        ];
  })(),
};
if (runner.Image !== runnerImageDetails.Id)
  throw new Error(
    'Refusing migration push: runner image digest differs from the live pinned image.',
  );
if (
  JSON.stringify(runner.Config.Entrypoint) !== JSON.stringify(['/bin/sh']) ||
  JSON.stringify(runner.Config.Cmd) !== JSON.stringify(['-c', 'sleep 3600'])
)
  throw new Error(
    'Refusing migration push: runner command does not match the approved idle migration profile.',
  );
verifyInternalTarget(runnerProfile, { expectedWorkdir });
runDocker(
  ['exec', runner.Id, 'mkdir', '-p', '/tmp/rcss-supabase-project'],
  'preparing migration workdir',
);
runDocker(
  ['cp', cli, `${runner.Id}:/tmp/supabase-cli`],
  'copying checksum-verified Supabase CLI into isolated runner',
);
runDocker(
  ['cp', resolve(profile.workdir, 'supabase'), `${runner.Id}:/tmp/rcss-supabase-project`],
  'copying migration project into isolated runner',
);
runDocker(
  ['cp', pgpassPath, `${runner.Id}:/tmp/rcss-internal.pgpass`],
  'copying private credentials into isolated runner',
);
runDocker(['exec', runner.Id, 'chmod', '700', '/tmp/supabase-cli'], 'setting CLI permissions');
runDocker(
  ['exec', runner.Id, 'chmod', '600', '/tmp/rcss-internal.pgpass'],
  'setting credential file permissions',
);
const resolveCheck = runDocker(
  [
    'exec',
    runner.Id,
    'node',
    '-e',
    `require('node:dns').lookup('${profile.dbHostname}', (error, address) => { if (error) process.exit(2); process.stdout.write(address); })`,
  ],
  'checking the database DNS alias from the isolated runner',
);
const expectedDbIp = JSON.parse(
  runDocker(['inspect', dbContainer.id], 'inspecting database address'),
)[0].NetworkSettings.Networks[profile.networkName].IPAddress;
if (resolveCheck !== expectedDbIp)
  throw new Error(
    'Refusing migration push: internal database hostname resolved to an unexpected address.',
  );

const migration = docker([
  'exec',
  '--env',
  `PGPASSWORD=${password}`,
  '--env',
  'PGSSLMODE=disable',
  runner.Id,
  '/tmp/supabase-cli',
  '--workdir',
  '/tmp/rcss-supabase-project',
  'db',
  'push',
  '--db-url',
  `postgresql://postgres@${profile.dbHostname}:5432/${expectedDatabase}`,
  '--yes',
]);
const logPath = resolve(profile.workdir, `${expectedDatabase}-migration-rehearsal.log`);
writeFileSync(logPath, `${migration.stdout ?? ''}${migration.stderr ?? ''}`, { mode: 0o600 });
if (migration.error || migration.status !== 0)
  throw new Error(
    `Supabase migration push failed (exit ${migration.status}): see preserved log ${logPath}`,
  );

const completed = {
  ...runnerProfile,
  migrationCount: Number(expectedFinalCount),
  latestMigration: expectedFinalLatest,
};
const evidence = verifyInternalTarget(completed, { expectedWorkdir });
const finalProfile = resolve(profile.workdir, 'internal-target-migrated.json');
writeFileSync(finalProfile, `${JSON.stringify(completed, null, 2)}\n`, { mode: 0o600 });
console.log(
  JSON.stringify(
    {
      result: 'all-pending-migrations-applied-and-verified',
      from: `${expectedCount}/${expectedLatest}`,
      to: `${expectedFinalCount}/${expectedFinalLatest}`,
      databaseIdentity: evidence.databaseIdentity,
      cliSha256: cliDigest,
      logPath,
      profilePath: finalProfile,
    },
    null,
    2,
  ),
);
