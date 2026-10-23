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
if (!['provision', 'adopt-identity'].includes(action))
  throw new Error('Usage: node scripts/ci-disposable-supabase.mjs <provision|adopt-identity>');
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
  console.log(`Provisioned ${APPROVED_DISPOSABLE.workdir} for ${APPROVED_DISPOSABLE.projectId}.`);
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
