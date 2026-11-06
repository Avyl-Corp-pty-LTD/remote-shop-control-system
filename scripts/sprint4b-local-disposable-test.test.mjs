import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertLocalDisposableContainer,
  buildLocalDatabaseIdentitySql,
} from './sprint4b-local-disposable-test.run.mjs';
import {
  renderIdentityProvisionSql,
  renderCanonicalEventsSql,
  renderAuthorizationIdentitySql,
  assertFixturePhaseSqlStructure,
} from './sprint4b-fixture-setup.run.mjs';
import { LOCAL_DISPOSABLE_TEST_TARGET as target } from './sprint4-test-target-identity.mjs';

const container = () => ({
  Id: target.containerId,
  Image: target.imageId,
  Name: `/${target.containerName}`,
  State: { Running: true },
  Config: {
    Labels: {
      'com.docker.compose.project': target.projectId,
      'com.supabase.cli.project': target.projectId,
    },
  },
  NetworkSettings: { Networks: { [target.networkName]: { NetworkID: target.networkId } } },
  Mounts: [{ Type: 'volume', Destination: '/var/lib/postgresql/data', Name: target.volumeName }],
});

test('LOCAL_DISPOSABLE_TEST pins the exact container, image, project, network and volume', () => {
  assert.deepEqual(assertLocalDisposableContainer(container()), {
    containerId: target.containerId,
    imageId: target.imageId,
    networkId: target.networkId,
    volumeName: target.volumeName,
  });
  for (const mutate of [
    (v) => (v.Id = 'wrong'),
    (v) => (v.Image = 'wrong'),
    (v) => (v.Config.Labels['com.supabase.cli.project'] = 'other'),
    (v) => (v.NetworkSettings.Networks[target.networkName].NetworkID = 'wrong'),
    (v) => (v.Mounts[0].Name = 'wrong'),
    (v) => (v.State.Running = false),
  ]) {
    const altered = container();
    mutate(altered);
    assert.throws(() => assertLocalDisposableContainer(altered), /LOCAL_DISPOSABLE_TEST refused/u);
  }
});

test('fixed database identity SQL refuses the protected baseline and arbitrary categories', () => {
  const identity = buildLocalDatabaseIdentitySql({ category: 'identity' });
  assert.match(identity, /system_identifier::text IS DISTINCT FROM/u);
  assert.match(identity, /current_database\(\) IS DISTINCT FROM 'postgres'/u);
  assert.match(identity, /20261107010000/u);
  assert.match(identity, /LOCAL-DISPOSABLE-TEST/u);
  assert.throws(
    () => buildLocalDatabaseIdentitySql({ category: 'migration' }),
    /LOCAL_DISPOSABLE_TEST refused/u,
  );
  assert.throws(
    () => buildLocalDatabaseIdentitySql({ category: 'identity', executor: 'supabase_admin' }),
    /LOCAL_DISPOSABLE_TEST refused/u,
  );
});

test('every fixture mutation template places the target assertion inside its transaction before writes', () => {
  const identityGuard = buildLocalDatabaseIdentitySql({ category: 'identity' });
  const identitySql = renderIdentityProvisionSql('cash-sale', {
    databaseIdentitySql: identityGuard,
  });
  assertFixturePhaseSqlStructure(identitySql, 'identity');
  const eventSql = renderCanonicalEventsSql('cash-sale', {
    databaseIdentitySql: buildLocalDatabaseIdentitySql({
      category: 'events',
      executor: target.executorRole,
    }),
  });
  assertFixturePhaseSqlStructure(eventSql, 'events');
  const authSql = renderAuthorizationIdentitySql({
    databaseIdentitySql: buildLocalDatabaseIdentitySql({ category: 'authorizationIdentity' }),
  });
  assertFixturePhaseSqlStructure(authSql, 'identity', 'authorizationIdentity');
  for (const sql of [identitySql, eventSql, authSql]) {
    assert.equal((sql.match(/\bBEGIN;/gu) ?? []).length, 1);
    assert.equal((sql.match(/\bCOMMIT;/gu) ?? []).length, 1);
    assert.ok(
      sql.indexOf('DO $fixture_database_identity$') <
        Math.max(sql.indexOf('INSERT INTO'), sql.indexOf('public.open_shop_session(')),
    );
  }
});
