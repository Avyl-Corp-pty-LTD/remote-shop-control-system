import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { loadInternalProfile, verifyInternalTarget } from './internal-disposable-target.mjs';

const [
  profilePath,
  expectedWorkdir,
  backupPath,
  expectedSha256,
  targetDatabase,
  expectedCount,
  expectedLatest,
] = process.argv.slice(2);
if (!expectedSha256 || !targetDatabase || !expectedCount || !expectedLatest)
  throw new Error(
    'Usage: node scripts/restore-internal-disposable-backup.mjs <profile> <expected-workdir> <backup> <expected-sha256> <target-db> <expected-count> <expected-latest>',
  );
if (!/^[a-f0-9]{64}$/u.test(expectedSha256) || !/^[a-z][a-z0-9_]{2,62}$/u.test(targetDatabase))
  throw new Error('Refusing restore: backup hash or target database name is malformed.');
if (!/^[1-9]\d*$/u.test(expectedCount) || !/^\d{14}$/u.test(expectedLatest))
  throw new Error('Refusing restore: expected migration baseline is malformed.');

function docker(args) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const profile = loadInternalProfile(profilePath, expectedWorkdir);
verifyInternalTarget(profile, { expectedWorkdir });
if (profile.migrationCount !== 0 || profile.latestMigration !== 'none')
  throw new Error('Refusing restore: profile is not the explicitly verified empty target state.');
const backup = resolve(backupPath);
if (statSync(backup).size === 0) throw new Error('Refusing restore: backup file is empty.');
const digest = createHash('sha256').update(readFileSync(backup)).digest('hex');
if (digest !== expectedSha256)
  throw new Error('Refusing restore: backup SHA-256 does not match the explicit expected value.');
const archive = execFileSync('pg_restore', ['--list', backup], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
});
if (!archive.split(/\r?\n/u).some((line) => /\sACL\s/u.test(line)))
  throw new Error(
    'Refusing restore: archive has no ACL entries; restoring it would not preserve the source permission state required for migration rehearsal.',
  );
const archiveLines = archive.split(/\r?\n/u);
if (
  !archiveLines.some((line) =>
    /ACL private FUNCTION assert_evidence_capabilities\(\) postgres/u.test(line),
  ) ||
  !archiveLines.some((line) =>
    /DEFAULT ACL public DEFAULT PRIVILEGES FOR FUNCTIONS postgres/u.test(line),
  )
)
  throw new Error(
    'Refusing restore: archive is missing the verified evidence-helper ACL or postgres function default ACL entry.',
  );

const dbContainer = profile.containers.find((entry) => entry.name === profile.dbContainer);
const exists = docker([
  'exec',
  dbContainer.id,
  'psql',
  '-X',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-At',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  `select exists (select 1 from pg_database where datname = '${targetDatabase}')`,
]);
if (exists !== 'f')
  throw new Error('Refusing restore: target database already exists; no overwrite is allowed.');
const restoreRoleIsSuperuser = docker([
  'exec',
  dbContainer.id,
  'psql',
  '-X',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-At',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  "select rolsuper::text from pg_roles where rolname = 'supabase_admin'",
]);
if (restoreRoleIsSuperuser !== 'true')
  throw new Error(
    'Refusing restore: canonical Supabase restore role is missing or not a superuser.',
  );
const realtimeAdminExists = docker([
  'exec',
  dbContainer.id,
  'psql',
  '-X',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-At',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  "select exists (select 1 from pg_roles where rolname = 'supabase_realtime_admin')",
]);
if (realtimeAdminExists === 'f')
  docker([
    'exec',
    dbContainer.id,
    'psql',
    '-X',
    '-U',
    'supabase_admin',
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    'create role supabase_realtime_admin NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  ]);
else if (realtimeAdminExists !== 't')
  throw new Error('Refusing restore: unable to establish the canonical realtime role baseline.');
docker([
  'exec',
  dbContainer.id,
  'psql',
  '-X',
  '-U',
  'supabase_admin',
  '-d',
  'postgres',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  'alter role supabase_realtime_admin NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; alter role supabase_realtime_admin set search_path = public, extensions, realtime; revoke supabase_realtime_admin from anon, authenticated, service_role; grant anon, authenticated, service_role to supabase_realtime_admin with inherit false, set true',
]);
const writerRoleExists = docker([
  'exec',
  dbContainer.id,
  'psql',
  '-X',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-At',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  "select exists (select 1 from pg_roles where rolname = 'rcss_resolution_writer')",
]);
if (writerRoleExists === 'f')
  docker([
    'exec',
    dbContainer.id,
    'psql',
    '-X',
    '-U',
    'supabase_admin',
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    'create role rcss_resolution_writer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  ]);
else if (writerRoleExists !== 't')
  throw new Error(
    'Refusing restore: unable to establish the expected RCSS resolution role baseline.',
  );
docker([
  'exec',
  dbContainer.id,
  'psql',
  '-X',
  '-U',
  'supabase_admin',
  '-d',
  'postgres',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  'alter role rcss_resolution_writer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; grant rcss_resolution_writer to postgres with admin option, inherit false, set false',
]);
docker([
  'exec',
  dbContainer.id,
  'psql',
  '-X',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  'grant rcss_resolution_writer to postgres with inherit false, set true',
]);

const roleMemberships = docker([
  'exec',
  dbContainer.id,
  'psql',
  '-X',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-At',
  '-F',
  '|',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  "select r.rolname||'|'||m.rolname||'|'||g.rolname||'|'||am.admin_option||'|'||am.inherit_option||'|'||am.set_option from pg_auth_members am join pg_roles r on r.oid=am.roleid join pg_roles m on m.oid=am.member join pg_roles g on g.oid=am.grantor where r.rolname in ('rcss_resolution_writer','supabase_realtime_admin') or m.rolname in ('rcss_resolution_writer','supabase_realtime_admin') order by 1",
]);
const expectedMemberships = [
  'anon|supabase_realtime_admin|supabase_admin|false|false|true',
  'authenticated|supabase_realtime_admin|supabase_admin|false|false|true',
  'rcss_resolution_writer|postgres|postgres|false|false|true',
  'rcss_resolution_writer|postgres|supabase_admin|true|false|false',
  'service_role|supabase_realtime_admin|supabase_admin|false|false|true',
].join('\n');
if (roleMemberships !== expectedMemberships)
  throw new Error(
    'Refusing restore: isolated cluster role memberships do not match the read-only RCSS source snapshot.',
  );
const roleProperties = docker([
  'exec',
  dbContainer.id,
  'psql',
  '-X',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-At',
  '-F',
  '|',
  '-v',
  'ON_ERROR_STOP=1',
  '-c',
  "select rolname||'|'||rolsuper||'|'||rolinherit||'|'||rolcreaterole||'|'||rolcreatedb||'|'||rolcanlogin||'|'||rolreplication||'|'||rolbypassrls||'|'||coalesce(array_to_string(rolconfig,','),'') from pg_roles where rolname in ('rcss_resolution_writer','supabase_realtime_admin') order by 1",
]);
const expectedRoleProperties = [
  'rcss_resolution_writer|false|false|false|false|false|false|false|',
  'supabase_realtime_admin|false|false|false|false|false|false|false|search_path=public, extensions, realtime',
].join('\n');
if (roleProperties !== expectedRoleProperties)
  throw new Error(
    'Refusing restore: isolated cluster role properties do not match the read-only RCSS source snapshot.',
  );

const inContainer = `/tmp/${targetDatabase}-working-backup.dump`;
docker(['cp', backup, `${dbContainer.id}:${inContainer}`]);
docker([
  'exec',
  dbContainer.id,
  'createdb',
  '-U',
  'postgres',
  '--template=template0',
  targetDatabase,
]);
try {
  docker([
    'exec',
    dbContainer.id,
    'pg_restore',
    '-U',
    'supabase_admin',
    '-d',
    targetDatabase,
    '--exit-on-error',
    '--single-transaction',
    inContainer,
  ]);
} catch (cause) {
  const { writeFileSync } = await import('node:fs');
  const restoreLogPath = resolve(profile.workdir, `${targetDatabase}-restore-failure.log`);
  writeFileSync(restoreLogPath, `${cause.stdout ?? ''}${cause.stderr ?? cause.message}\n`, {
    mode: 0o600,
  });
  throw new Error(
    `Backup restore failed; database and evidence were preserved at ${restoreLogPath}.`,
    { cause },
  );
}

const baseline = {
  ...profile,
  database: targetDatabase,
  migrationCount: Number(expectedCount),
  latestMigration: expectedLatest,
};
const evidence = verifyInternalTarget(baseline, { expectedWorkdir });
const restoredProfilePath = resolve(
  profile.workdir,
  `internal-target-restored-${targetDatabase}.json`,
);
const { writeFileSync } = await import('node:fs');
writeFileSync(restoredProfilePath, `${JSON.stringify(baseline, null, 2)}\n`, { mode: 0o600 });
console.log(
  JSON.stringify(
    {
      result: 'restored-and-baseline-verified',
      backupSha256: digest,
      targetDatabase,
      migrationCount: Number(expectedCount),
      latestMigration: expectedLatest,
      databaseIdentity: evidence.databaseIdentity,
      profilePath: restoredProfilePath,
    },
    null,
    2,
  ),
);
