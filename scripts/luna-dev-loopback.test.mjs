import assert from 'node:assert/strict';
import test from 'node:test';
import { pinLunaPortBindings, redactPrivateOutput } from './luna-dev-loopback.mjs';

const projectId = 'rcss-s14-internal-luna-dev-persistent-20';
const workdir = '/Users/siyazingcaqithi/Documents/luna-pre-sprint6-dev-backend';
const password = 'test-only-private-db-password-0123456789';

function payload(name, env, portBindings = {}) {
  return Buffer.from(JSON.stringify({
    Config: {
      Labels: {
        'com.supabase.cli.project': projectId,
        'com.supabase.cli.workdir': workdir,
      },
      Env: env,
    },
    HostConfig: { PortBindings: portBindings },
  }));
}

test('pins the owned database host port to loopback and uses its reserved private address', () => {
  const result = pinLunaPortBindings(
    `/v1.55/containers/create?name=supabase_db_${projectId}`,
    payload(
      `supabase_db_${projectId}`,
      [],
      { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: '57332' }] },
    ),
    undefined,
    password,
  );
  const config = JSON.parse(result.body);
  assert.equal(config.HostConfig.PortBindings['5432/tcp'][0].HostIp, '127.0.0.1');
  assert.deepEqual(result.bindings, [{
    name: `supabase_db_${projectId}`,
    containerPort: '5432/tcp',
    hostIp: '127.0.0.1',
    hostPort: '57332',
  }]);
});

test('rewrites only owned Supabase database clients to the private address and password', () => {
  const result = pinLunaPortBindings(
    `/v1.55/containers/create?name=supabase_auth_${projectId}`,
    payload(`supabase_auth_${projectId}`, [
      `GOTRUE_DB_DATABASE_URL=postgresql://supabase_auth_admin:postgres@supabase_db_${projectId}:5432/postgres`,
      `DB_HOST=supabase_db_${projectId}`,
    ]),
    undefined,
    password,
  );
  const env = JSON.parse(result.body).Config.Env;
  assert.equal(
    env[0],
    `GOTRUE_DB_DATABASE_URL=postgresql://supabase_auth_admin:${password}@10.245.0.2:5432/postgres`,
  );
  assert.equal(env[1], 'DB_HOST=10.245.0.2');
});

test('rejects an unexpected public database publication', () => {
  assert.throws(() => pinLunaPortBindings(
    `/v1.55/containers/create?name=supabase_db_${projectId}`,
    payload(
      `supabase_db_${projectId}`,
      [],
      { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: '5432' }] },
    ),
    undefined,
    password,
  ), /unexpected host publication/u);
});

test('redacts Supabase credentials and database URLs from private diagnostics', () => {
  const input = [
    'SUPABASE_DB_PASSWORD=database-secret',
    'SERVICE_ROLE_KEY="service-secret"',
    'postgresql://postgres:database-secret@127.0.0.1:57332/postgres',
    'Authorization: Bearer eyJhbGci.signature.payload',
    'eyJhbGciABCDEF.eyJzdWIALSPROUT.signaturepayload123',
  ].join('\n');
  const redacted = redactPrivateOutput(input);
  for (const secret of ['database-secret', 'service-secret', 'postgres:'])
    assert.equal(redacted.includes(secret), false);
  assert.match(redacted, /\[REDACTED\]/u);
});
