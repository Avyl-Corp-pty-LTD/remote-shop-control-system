import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';
import { loadInternalProfile, verifyInternalTarget } from './internal-disposable-target.mjs';

function verifiedInternalEnvironment(env) {
  const profilePath = env.RCSS_INTERNAL_TEST_PROFILE;
  if (!profilePath) return null;
  const workdir = resolve(env.RCSS_TEST_WORKDIR ?? '');
  if (!env.RCSS_TEST_WORKDIR || !workdir)
    throw new Error(
      'An explicit RCSS_TEST_WORKDIR is required with the internal disposable profile.',
    );
  const profile = loadInternalProfile(profilePath, workdir);
  const evidence = verifyInternalTarget(profile, { expectedWorkdir: workdir });
  if (
    env.RCSS_TEST_DB_SYSTEM_IDENTIFIER &&
    env.RCSS_TEST_DB_SYSTEM_IDENTIFIER !== profile.systemIdentifier
  )
    throw new Error(
      'Internal disposable system identifier differs from the supplied test identity.',
    );
  const status = execFileSync(
    'pnpm',
    ['exec', 'supabase', '--workdir', workdir, 'status', '-o', 'env'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const values = {};
  for (const line of status.split(/\r?\n/u)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/u);
    if (match) values[match[1]] = match[2].replace(/^['"]|['"]$/gu, '');
  }
  const apiPort = profile.containers
    .find((entry) => entry.name === profile.apiContainer)
    ?.publishedPorts?.find((entry) => entry.containerPort === '8000/tcp')?.hostPort;
  const dbPort = profile.containers
    .find((entry) => entry.name === profile.dbContainer)
    ?.publishedPorts?.find((entry) => entry.containerPort === '5432/tcp')?.hostPort;
  const apiBinding = profile.containers
    .find((entry) => entry.name === profile.apiContainer)
    ?.publishedPorts?.find((entry) => entry.containerPort === '8000/tcp');
  const dbBinding = profile.containers
    .find((entry) => entry.name === profile.dbContainer)
    ?.publishedPorts?.find((entry) => entry.containerPort === '5432/tcp');
  const api = new URL(values.API_URL ?? '');
  const db = new URL(values.DB_URL ?? '');
  if (
    api.origin !== `http://127.0.0.1:${apiPort}` ||
    db.protocol !== 'postgresql:' ||
    db.hostname !== '127.0.0.1' ||
    db.port !== dbPort ||
    db.pathname !== `/${profile.database}` ||
    db.username !== 'postgres' ||
    evidence.databaseIdentity.split('|')[1] !== profile.systemIdentifier
  )
    throw new Error('Supabase status URLs do not match the verified internal disposable profile.');
  if (!values.ANON_KEY || !values.SERVICE_ROLE_KEY || !values.JWT_SECRET)
    throw new Error('Verified internal disposable Supabase API credentials are unavailable.');
  return {
    PROJECT_ID: profile.projectId,
    API_URL: api.origin,
    DB_URL: values.DB_URL,
    ANON_KEY: values.ANON_KEY,
    SERVICE_ROLE_KEY: values.SERVICE_ROLE_KEY,
    JWT_SECRET: values.JWT_SECRET,
    FUNCTIONS_URL: `${api.origin}/functions/v1`,
    REST_URL: `${api.origin}/rest/v1`,
    E2E_TARGET_KIND: 'internal',
    E2E_API_PORT: String(apiPort),
    E2E_DB_PORT: String(dbPort),
    E2E_API_HOST_IP: String(apiBinding?.hostIp ?? ''),
    E2E_DB_HOST_IP: String(dbBinding?.hostIp ?? ''),
    E2E_ALL_INTERFACE_BINDINGS:
      profile.allowDockerDesktopAllInterfaceBindings === true ? 'true' : 'false',
    E2E_DATABASE: profile.database,
    E2E_PROJECT_ID: profile.projectId,
    E2E_WORKDIR: profile.workdir,
    E2E_SYSTEM_IDENTIFIER: profile.systemIdentifier,
  };
}

export function localSupabaseEnvironment() {
  const env = process.env;
  const internal = verifiedInternalEnvironment(env);
  if (internal) return internal;
  const approved = requireDisposableSupabase(disposableConfigFromEnvironment(env));
  const required = ['RCSS_TEST_ANON_KEY', 'RCSS_TEST_SERVICE_ROLE_KEY'];
  const missing = required.filter((key) => !env[key]);
  if (missing.length)
    throw new Error(`Disposable RCSS API credentials are required: ${missing.join(', ')}.`);
  return {
    PROJECT_ID: process.env.RCSS_TEST_PROJECT_ID,
    API_URL: approved.apiUrl,
    DB_URL: approved.dbUrl,
    ANON_KEY: env.RCSS_TEST_ANON_KEY,
    SERVICE_ROLE_KEY: env.RCSS_TEST_SERVICE_ROLE_KEY,
    JWT_SECRET: env.RCSS_TEST_JWT_SECRET,
    FUNCTIONS_URL: `${approved.apiUrl}/functions/v1`,
    REST_URL: `${approved.apiUrl}/rest/v1`,
    E2E_TARGET_KIND: 'shared',
    E2E_WORKDIR: approved.workdir,
  };
}

export function requireLocalUrl(url) {
  const internal = verifiedInternalEnvironment(process.env);
  if (internal) {
    if (url !== internal.API_URL)
      throw new Error(
        'Refusing provisioning: API target differs from the verified internal disposable endpoint.',
      );
    return internal.API_URL;
  }
  const config = disposableConfigFromEnvironment(process.env);
  if (url !== config.apiUrl)
    throw new Error(
      'Refusing provisioning: API target does not match the explicitly configured disposable RCSS endpoint.',
    );
  return requireDisposableSupabase(config).apiUrl;
}
