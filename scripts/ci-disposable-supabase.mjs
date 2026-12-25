import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  APPROVED_DISPOSABLE,
  disposableIdentityFor,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

// CI-only bridge to the pinned disposable profile. A fresh GitHub runner has no
// pre-provisioned scratch stack, and PostgreSQL's system identifier is created
// when the cluster is initialised, so it cannot be pinned ahead of time. This
// script never relaxes the guard: it builds the pinned workdir/project/ports on
// the ephemeral runner, then records the live identifier of that exact pinned
// container so the unchanged guard (labels, workdir, ports, project, marker,
// live identity) validates every later command.
const action = process.argv[2];
if (!['provision', 'adopt-identity', 'platform-baseline'].includes(action))
  throw new Error(
    'Usage: node scripts/ci-disposable-supabase.mjs <provision|adopt-identity|platform-baseline>',
  );
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.CI !== 'true')
  throw new Error('Refusing: this bridge only runs on an ephemeral GitHub Actions runner.');

const PORTS = {
  api: '54441',
  db: '54442',
  shadow: '54440',
  pooler: '54449',
  studio: '54443',
  inbucket: '54444',
  inspector: '54483',
  analytics: '54447',
};

function setInSection(text, section, key, value) {
  const header = `[${section}]`;
  const start = text.indexOf(`\n${header}\n`);
  if (start < 0) throw new Error(`Supabase config section ${header} not found.`);
  const bodyStart = start + header.length + 2;
  const next = text.indexOf('\n[', bodyStart);
  const end = next < 0 ? text.length : next;
  const body = text.slice(bodyStart, end);
  const pattern = new RegExp(`^${key}\\s*=.*$`, 'mu');
  if (!pattern.test(body)) throw new Error(`Supabase config ${header} has no ${key}.`);
  return text.slice(0, bodyStart) + body.replace(pattern, `${key} = ${value}`) + text.slice(end);
}

if (action === 'provision') {
  const target = join(APPROVED_DISPOSABLE.workdir, 'supabase');
  if (existsSync(APPROVED_DISPOSABLE.workdir))
    throw new Error('Refusing to provision: the pinned disposable workdir already exists.');
  mkdirSync(APPROVED_DISPOSABLE.workdir, { recursive: true });
  cpSync('supabase', target, { recursive: true });
  const configPath = join(target, 'config.toml');
  let config = `\n${readFileSync(configPath, 'utf8')}`;
  config = config.replace(
    /^project_id\s*=.*$/mu,
    `project_id = "${APPROVED_DISPOSABLE.projectId}"`,
  );
  config = setInSection(config, 'api', 'port', PORTS.api);
  config = setInSection(config, 'db', 'port', PORTS.db);
  config = setInSection(config, 'db', 'shadow_port', PORTS.shadow);
  config = setInSection(config, 'db.pooler', 'port', PORTS.pooler);
  config = setInSection(config, 'studio', 'port', PORTS.studio);
  config = setInSection(config, 'local_smtp', 'port', PORTS.inbucket);
  config = setInSection(config, 'edge_runtime', 'inspector_port', PORTS.inspector);
  config = setInSection(config, 'analytics', 'enabled', 'false');
  config = setInSection(config, 'analytics', 'port', PORTS.analytics);
  writeFileSync(configPath, config.slice(1));
  // Migration 20261107010000 asserts the finite role timeouts while `supabase start` applies the
  // migrations, before the post-start platform baseline can run. The CLI applies roles.sql from the
  // workdir first, so provide the same four reviewed `alter role` statements the baseline holds.
  // They are taken from that file so the two cannot drift, and the repository's own supabase/
  // directory (used by every other stack) is not changed.
  const roleTimeouts = readFileSync('supabase/local/sprint-13-3-platform-baseline.sql', 'utf8')
    .split(/\r?\n/u)
    .filter((line) =>
      /^alter role (authenticator|authenticated|service_role) set \w+_timeout='8s';$/u.test(line),
    );
  if (roleTimeouts.length !== 4)
    throw new Error(
      'The platform baseline no longer holds exactly the four reviewed role timeouts.',
    );
  writeFileSync(
    join(target, 'roles.sql'),
    `-- CI disposable platform role timeouts, copied from supabase/local/sprint-13-3-platform-baseline.sql.\n${roleTimeouts.join('\n')}\n`,
  );
  console.log(`Provisioned ${APPROVED_DISPOSABLE.workdir} for ${APPROVED_DISPOSABLE.projectId}.`);
} else if (action === 'platform-baseline') {
  // The finite role timeouts and pg_net shape are platform configuration that the
  // migrations deliberately do not own. Apply the reviewed baseline only after the
  // guard has verified the pinned stack against the adopted live identity.
  const identity = disposableIdentityFor(process.env.RCSS_TEST_DB_SYSTEM_IDENTIFIER);
  const status = execFileSync(
    'pnpm',
    ['exec', 'supabase', '--workdir', APPROVED_DISPOSABLE.workdir, 'status', '-o', 'env'],
    { encoding: 'utf8' },
  );
  const values = Object.fromEntries(
    status.split(/\r?\n/u).flatMap((line) => {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/u);
      return match ? [[match[1], match[2].replace(/^['"]|['"]$/gu, '')]] : [];
    }),
  );
  requireDisposableSupabase({
    workdir: APPROVED_DISPOSABLE.workdir,
    projectId: APPROVED_DISPOSABLE.projectId,
    disposableMarker: identity.marker,
    apiUrl: values.API_URL,
    dbUrl: values.DB_URL,
    expectedSystemIdentifier: identity.systemIdentifier,
    expectedApiPort: PORTS.api,
    expectedDbPort: PORTS.db,
  });
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      APPROVED_DISPOSABLE.dbContainer,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-q',
    ],
    {
      input: readFileSync('supabase/local/sprint-13-3-platform-baseline.sql'),
      stdio: ['pipe', 'inherit', 'inherit'],
    },
  );
  // Suite 453 models the hosted pg_net grantor with SET ROLE. Supabase reserves
  // this membership for its admin executor, so only that superuser can grant
  // postgres the test-only SET option. The disposable identity guard above has
  // already pinned this exact CI database; no application role gains the grant.
  execFileSync(
    'docker',
    [
      'exec',
      APPROVED_DISPOSABLE.dbContainer,
      'psql',
      '-U',
      'supabase_admin',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-q',
      '-c',
      'grant supabase_admin to postgres with admin false, inherit false, set true',
    ],
    { encoding: 'utf8' },
  );
  const setRoleAvailable = execFileSync(
    'docker',
    [
      'exec',
      APPROVED_DISPOSABLE.dbContainer,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      "select pg_catalog.pg_has_role('postgres','supabase_admin','SET')",
    ],
    { encoding: 'utf8' },
  ).trim();
  if (setRoleAvailable !== 't')
    throw new Error('Refusing: guarded CI postgres executor cannot SET ROLE supabase_admin.');
  console.log('Applied the reviewed platform baseline to the verified pinned CI stack.');
} else {
  // Read the identifier from the pinned container only, then let the normal guard
  // verify project/workdir labels, published ports and the live identifier.
  const query = 'select (select system_identifier::text from pg_control_system())';
  const identifier = execFileSync(
    'docker',
    [
      'exec',
      APPROVED_DISPOSABLE.dbContainer,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-At',
      '-c',
      query,
    ],
    { encoding: 'utf8' },
  ).trim();
  const identity = disposableIdentityFor(identifier);
  const status = execFileSync(
    'pnpm',
    ['exec', 'supabase', '--workdir', APPROVED_DISPOSABLE.workdir, 'status', '-o', 'env'],
    { encoding: 'utf8' },
  );
  const values = Object.fromEntries(
    status.split(/\r?\n/u).flatMap((line) => {
      const match = line.match(/^([A-Z0-9_]+)=(.*)$/u);
      return match ? [[match[1], match[2].replace(/^['"]|['"]$/gu, '')]] : [];
    }),
  );
  requireDisposableSupabase({
    workdir: APPROVED_DISPOSABLE.workdir,
    projectId: APPROVED_DISPOSABLE.projectId,
    disposableMarker: identity.marker,
    apiUrl: values.API_URL,
    dbUrl: values.DB_URL,
    expectedSystemIdentifier: identity.systemIdentifier,
    expectedApiPort: PORTS.api,
    expectedDbPort: PORTS.db,
  });
  appendFileSync(process.env.GITHUB_ENV, `RCSS_TEST_DB_SYSTEM_IDENTIFIER=${identifier}\n`);
  console.log('Adopted the verified live identity of the pinned CI disposable stack.');
}
