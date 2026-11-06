import assert from 'node:assert/strict';
import test from 'node:test';
import { pinS4ePortBindings } from './start-s4e-loopback.mjs';

const projectId = 'rcss-s14-internal-luna-s4e-20261106';
const workdir =
  '/Users/siyazingcaqithi/Documents/rcss-disposables/rcss-s14-internal-luna-s4e-20261106';

function createRequest(name, ports, labels = {}) {
  return pinS4ePortBindings(
    `/v1.45/containers/create?name=${name}`,
    Buffer.from(
      JSON.stringify({
        Config: {
          Labels: {
            'com.supabase.cli.project': projectId,
            'com.supabase.cli.workdir': workdir,
            ...labels,
          },
        },
        HostConfig: { PortBindings: ports },
      }),
    ),
  );
}

test('pins only the exact Sprint 4E database and API publications to loopback', () => {
  for (const [name, port, hostPort] of [
    [`supabase_db_${projectId}`, '5432/tcp', '56542'],
    [`supabase_kong_${projectId}`, '8000/tcp', '56541'],
  ]) {
    const result = createRequest(name, { [port]: [{ HostPort: hostPort }] });
    const bindings = JSON.parse(result.body.toString()).HostConfig.PortBindings;
    assert.equal(bindings[port][0].HostIp, '127.0.0.1');
    assert.deepEqual(result.bindings, [
      { name, containerPort: port, hostIp: '127.0.0.1', hostPort },
    ]);
  }
});

test('rejects unapproved 4E services, ports, and workdirs', () => {
  assert.throws(
    () => createRequest(`supabase_db_${projectId}`, { '5432/tcp': [{ HostPort: '54442' }] }),
    /unexpected 4E host port/u,
  );
  assert.throws(
    () => createRequest(`supabase_studio_${projectId}`, { '3000/tcp': [{ HostPort: '56543' }] }),
    /unexpected 4E host-published service/u,
  );
  assert.throws(
    () =>
      createRequest(
        `supabase_kong_${projectId}`,
        { '8000/tcp': [{ HostPort: '56541' }] },
        { 'com.supabase.cli.workdir': '/tmp/other' },
      ),
    /different workdir/u,
  );
});

test('does not alter any non-4E Docker create request', () => {
  const result = createRequest(
    `supabase_db_${projectId}`,
    { '5432/tcp': [{ HostPort: '56542' }] },
    { 'com.supabase.cli.project': 'another-project' },
  );
  assert.deepEqual(result.bindings, []);
  assert.equal(
    JSON.parse(result.body.toString()).HostConfig.PortBindings['5432/tcp'][0].HostIp,
    undefined,
  );
});

test('pins only the fixed 4E service names when CLI create metadata has no labels', () => {
  const body = Buffer.from(
    JSON.stringify({
      HostConfig: { PortBindings: { '5432/tcp': [{ HostPort: '56542' }] } },
    }),
  );
  const result = pinS4ePortBindings(`/v1.45/containers/create?name=supabase_db_${projectId}`, body);
  assert.equal(
    JSON.parse(result.body.toString()).HostConfig.PortBindings['5432/tcp'][0].HostIp,
    '127.0.0.1',
  );
  assert.deepEqual(result.bindings, [
    {
      name: `supabase_db_${projectId}`,
      containerPort: '5432/tcp',
      hostIp: '127.0.0.1',
      hostPort: '56542',
    },
  ]);
});
