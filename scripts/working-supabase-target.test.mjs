import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  APPROVED_WORKING_TARGET,
  runGuardedWorkingUpgrade as guardedUpgrade,
  verifyWorkingTarget as verifyTarget,
} from './working-supabase-target.mjs';

// The guard pins an absolute workdir on the operator's Mac, which does not exist on CI. These
// tests read this repository's own supabase/config.toml instead; the guard itself is unchanged
// and still reads the pinned workdir when it runs for real.
const readConfig = () => readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8');
const verifyWorkingTarget = (options) => verifyTarget({ readConfig, ...options });
const runGuardedWorkingUpgrade = (options) => guardedUpgrade({ readConfig, ...options });

function fixture(overrides = {}) {
  const target = { ...APPROVED_WORKING_TARGET, ...overrides };
  const container = {
    Id: target.containerId,
    Name: `/${target.dbContainer}`,
    Image: target.imageId,
    Config: {
      Image: target.image,
      Labels: {
        'com.docker.compose.project': target.projectId,
        'com.supabase.cli.project': target.projectId,
        'com.supabase.cli.workdir': target.workdir,
      },
    },
    State: { Status: 'running' },
    HostConfig: {
      PortBindings: { '5432/tcp': [{ HostIp: '', HostPort: String(target.hostPort) }] },
    },
    NetworkSettings: {
      Ports: {
        '5432/tcp': [
          { HostIp: '0.0.0.0', HostPort: String(target.hostPort) },
          { HostIp: '::', HostPort: String(target.hostPort) },
        ],
      },
    },
  };
  let migrationCommandCalls = 0;
  const run = (_command, args) => {
    if (args[0] === 'inspect' && args[1] === target.containerId) return JSON.stringify([container]);
    if (args[0] === 'exec' && args[1] === target.containerId) {
      const query = args.at(-1);
      if (query.includes('pg_control_system'))
        return `${target.database}|${target.systemIdentifier}|${target.serverVersionNum}`;
      if (query.includes('schema_migrations'))
        return `${target.migrationCount}|${target.latestMigration}`;
    }
    if (args.includes('db') && args.includes('push')) migrationCommandCalls += 1;
    throw new Error(`unexpected docker invocation: ${args.join(' ')}`);
  };
  return {
    target,
    container,
    run,
    get migrationCommandCalls() {
      return migrationCommandCalls;
    },
  };
}

test('working-target guard accepts only an explicitly selected post-upgrade RCSS baseline', async () => {
  const { target, run } = fixture();
  const evidence = await verifyWorkingTarget({
    targetSelection: 'working-rcss',
    projectConfirmation: target.projectId,
    databaseConfirmation: target.database,
    run,
    probeEndpoint: () => true,
  });
  assert.equal(evidence.databaseIdentity, 'postgres|7699070262237757477|170011|154|20261103420000');
});

test('working-target guard rejects missing or wrong explicit selection before probing Docker', async () => {
  let calls = 0;
  const run = () => {
    calls += 1;
    throw new Error('must not inspect or execute');
  };
  await assert.rejects(verifyWorkingTarget({ run }), /explicit.*working-rcss/u);
  await assert.rejects(
    verifyWorkingTarget({ targetSelection: 'avyl', run }),
    /explicit.*working-rcss/u,
  );
  assert.equal(calls, 0);
});

test('working-target guard rejects AVYL and disposable project labels', async () => {
  for (const projectId of ['avyl-local-demo', 'rcss-s14-internal-a1b2c3d4']) {
    const { target, container, run } = fixture();
    container.Config.Labels['com.supabase.cli.project'] = projectId;
    await assert.rejects(
      verifyWorkingTarget({
        targetSelection: 'working-rcss',
        projectConfirmation: target.projectId,
        databaseConfirmation: target.database,
        run,
        probeEndpoint: () => true,
      }),
      /Docker project labels/u,
    );
  }
});

test('working-target guard rejects unexpected host port and endpoint before migration', async () => {
  const { target, container, run } = fixture();
  container.HostConfig.PortBindings['5432/tcp'][0].HostPort = '54331';
  await assert.rejects(
    verifyWorkingTarget({
      targetSelection: 'working-rcss',
      projectConfirmation: target.projectId,
      databaseConfirmation: target.database,
      executionConfirmation: 'EXECUTE-WORKING-RCSS-MIGRATIONS',
      run,
      probeEndpoint: () => true,
    }),
    /published port/u,
  );
  container.HostConfig.PortBindings['5432/tcp'][0].HostPort = String(target.hostPort);
  await assert.rejects(
    verifyWorkingTarget({
      targetSelection: 'working-rcss',
      projectConfirmation: target.projectId,
      databaseConfirmation: target.database,
      run,
      probeEndpoint: () => false,
    }),
    /endpoint/u,
  );
});

test('working-target guard rejects changed full container and PostgreSQL identities', async () => {
  const { target, container, run } = fixture();
  container.Id = 'c'.repeat(64);
  await assert.rejects(
    verifyWorkingTarget({
      targetSelection: 'working-rcss',
      projectConfirmation: target.projectId,
      databaseConfirmation: target.database,
      run,
      probeEndpoint: () => true,
    }),
    /container identity/u,
  );

  const changedSystem = fixture();
  const wrongSystemRun = (_command, args) => {
    if (args[0] === 'inspect') return changedSystem.run(_command, args);
    if (args[0] === 'exec' && args.at(-1).includes('pg_control_system'))
      return 'postgres|9999999999999999999|170011';
    return changedSystem.run(_command, args);
  };
  await assert.rejects(
    verifyWorkingTarget({
      targetSelection: 'working-rcss',
      projectConfirmation: target.projectId,
      databaseConfirmation: target.database,
      run: wrongSystemRun,
      probeEndpoint: () => true,
    }),
    /system identifier/u,
  );
});

test('working-target guard rejects changed PostgreSQL version and migration baseline', async () => {
  const { target, run } = fixture();
  const changedVersion = (_command, args) =>
    args[0] === 'exec' && args.at(-1).includes('pg_control_system')
      ? 'postgres|7699070262237757477|160011'
      : run(_command, args);
  await assert.rejects(
    verifyWorkingTarget({
      targetSelection: 'working-rcss',
      projectConfirmation: target.projectId,
      databaseConfirmation: target.database,
      run: changedVersion,
      probeEndpoint: () => true,
    }),
    /name\/system identifier\/version mismatch/u,
  );
  const changedBaseline = (_command, args) =>
    args[0] === 'exec' && args.at(-1).includes('schema_migrations')
      ? '112|20261102230000'
      : run(_command, args);
  const preUpgradeBaseline = (_command, args) =>
    args[0] === 'exec' && args.at(-1).includes('schema_migrations')
      ? '111|20261102220000'
      : run(_command, args);
  await assert.rejects(
    verifyWorkingTarget({
      targetSelection: 'working-rcss',
      projectConfirmation: target.projectId,
      databaseConfirmation: target.database,
      run: changedBaseline,
      probeEndpoint: () => true,
    }),
    /migration baseline mismatch/u,
  );
  await assert.rejects(
    verifyWorkingTarget({
      targetSelection: 'working-rcss',
      projectConfirmation: target.projectId,
      databaseConfirmation: target.database,
      run: preUpgradeBaseline,
      probeEndpoint: () => true,
    }),
    /migration baseline mismatch/u,
  );
});

test('guarded runner blocks AVYL, disposable, changed port, and changed system ID before db push', async () => {
  const cases = [
    {
      name: 'AVYL project label',
      setup: ({ container }) => {
        container.Config.Labels['com.supabase.cli.project'] = 'avyl-local-demo';
      },
    },
    {
      name: 'disposable project label',
      setup: ({ container }) => {
        container.Config.Labels['com.supabase.cli.project'] =
          'rcss-s14-internal-rehearsal-a1b2c3d4';
      },
    },
    {
      name: 'unexpected host port',
      setup: ({ container }) => {
        container.HostConfig.PortBindings['5432/tcp'][0].HostPort = '54331';
      },
    },
    {
      name: 'changed PostgreSQL system identifier',
      setup: (fixture) => {
        const originalRun = fixture.run;
        fixture.run = (_command, args) =>
          args[0] === 'exec' && args.at(-1).includes('pg_control_system')
            ? 'postgres|1111111111111111111|170011'
            : originalRun(_command, args);
      },
    },
  ];

  for (const [index, testCase] of cases.entries()) {
    const fixtureState = fixture();
    testCase.setup(fixtureState);
    let dbPushCalls = 0;
    await assert.rejects(
      runGuardedWorkingUpgrade({
        targetSelection: 'working-rcss',
        projectConfirmation: fixtureState.target.projectId,
        databaseConfirmation: fixtureState.target.database,
        executionConfirmation: 'EXECUTE-WORKING-RCSS-MIGRATIONS',
        run: fixtureState.run,
        probeEndpoint: () => true,
        spawn: (_command, args) => {
          if (args.includes('db') && args.includes('push')) dbPushCalls += 1;
          return { status: 0, stdout: '2.113.0', stderr: '' };
        },
        logFile: `/private/tmp/rcss-working-upgrade-logs/negative-${index}.json`,
        reserveLog: () =>
          assert.fail(`${testCase.name}: log must not be reserved before identity passes`),
        writeEvidence: () => assert.fail(`${testCase.name}: no migration result should be written`),
      }),
    );
    assert.equal(dbPushCalls, 0, `${testCase.name} must fail before migration command`);
  }
});

test('guarded runner never invokes migration command when identity validation fails', async () => {
  const { target, container, run } = fixture();
  container.Config.Labels['com.supabase.cli.workdir'] = '/tmp/not-rcss';
  let spawned = 0;
  const writeEvidence = () => assert.fail('must not write migration result evidence');
  await assert.rejects(
    runGuardedWorkingUpgrade({
      targetSelection: 'working-rcss',
      projectConfirmation: target.projectId,
      databaseConfirmation: target.database,
      executionConfirmation: 'EXECUTE-WORKING-RCSS-MIGRATIONS',
      run,
      probeEndpoint: () => true,
      spawn: () => {
        spawned += 1;
        return { status: 0, stdout: '', stderr: '' };
      },
      logFile: '/private/tmp/rcss-working-upgrade-logs/test.log',
      reserveLog: () => {},
      writeEvidence,
    }),
    /Docker project labels/u,
  );
  assert.equal(spawned, 0);
});

test('guarded runner requires a separate explicit execution token', async () => {
  let inspected = 0;
  let spawned = 0;
  await assert.rejects(
    runGuardedWorkingUpgrade({
      targetSelection: 'working-rcss',
      projectConfirmation: APPROVED_WORKING_TARGET.projectId,
      databaseConfirmation: APPROVED_WORKING_TARGET.database,
      run: () => {
        inspected += 1;
        throw new Error('identity should not be inspected without execution confirmation');
      },
      spawn: () => {
        spawned += 1;
        return { status: 0, stdout: '2.113.0', stderr: '' };
      },
      logFile: '/private/tmp/rcss-working-upgrade-logs/no-execute.json',
    }),
    /explicit --execute/u,
  );
  assert.equal(inspected, 0);
  assert.equal(spawned, 0);
});

test('guarded runner refuses a different CLI version before db push', async () => {
  const { target, run } = fixture();
  let dbPushCalls = 0;
  await assert.rejects(
    runGuardedWorkingUpgrade({
      targetSelection: 'working-rcss',
      projectConfirmation: target.projectId,
      databaseConfirmation: target.database,
      executionConfirmation: 'EXECUTE-WORKING-RCSS-MIGRATIONS',
      run,
      probeEndpoint: () => true,
      spawn: (_command, args) => {
        if (args.includes('db') && args.includes('push')) dbPushCalls += 1;
        return { status: 0, stdout: '2.121.0', stderr: '' };
      },
      logFile: '/private/tmp/rcss-working-upgrade-logs/wrong-cli.json',
      reserveLog: () => assert.fail('log should not reserve before CLI pin passes'),
    }),
    /CLI 2\.113\.0 verification failed/u,
  );
  assert.equal(dbPushCalls, 0);
});

test('guarded runner calls only the approved command after validation and records its exit result', async () => {
  const { target, run } = fixture();
  const actual = [];
  const expectedLog = `/private/tmp/rcss-working-upgrade-logs/test-${process.pid}.json`;
  const spawnResults = [
    { status: 0, stdout: '2.113.0', stderr: '' },
    { status: 7, stdout: 'migration output', stderr: 'migration failure' },
  ];
  const result = await runGuardedWorkingUpgrade({
    targetSelection: 'working-rcss',
    projectConfirmation: target.projectId,
    databaseConfirmation: target.database,
    executionConfirmation: 'EXECUTE-WORKING-RCSS-MIGRATIONS',
    run,
    probeEndpoint: () => true,
    spawn: (command, args) => {
      actual.push([command, args]);
      return spawnResults.shift();
    },
    logFile: expectedLog,
    reserveLog: (_path, payload) => actual.push(['reserved', payload]),
    writeEvidence: (_path, payload) => actual.push(['evidence', payload]),
  });
  assert.equal(actual[0][0], 'pnpm');
  assert.deepEqual(actual[0][1], ['exec', 'supabase', '--version']);
  assert.equal(actual[1][0], 'reserved');
  assert.equal(actual[2][0], 'pnpm');
  assert.deepEqual(actual[2][1], [
    'exec',
    'supabase',
    '--workdir',
    target.workdir,
    'db',
    'push',
    '--local',
    '--yes',
  ]);
  assert.equal(result.exitCode, 7);
  assert.equal(actual.at(-1)[1].exitCode, 7);
  assert.match(actual.at(-1)[1].stdout, /migration output/u);
  assert.match(actual.at(-1)[1].stderr, /migration failure/u);
});
