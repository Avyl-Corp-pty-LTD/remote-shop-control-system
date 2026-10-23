import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

const { dbUrl: databaseUrl } = requireDisposableSupabase(disposableConfigFromEnvironment());

function psql(sql) {
  return execFileSync('psql', [databaseUrl, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
  }).trim();
}

assert.equal(
  psql(
    "select current_setting('server_version_num')::int / 10000 = 17 and (select count(*) from supabase_migrations.schema_migrations)=111 and rcss_resolution.resolution_boundary_intact()",
  ),
  't',
);
if (
  psql(
    "select exists(select 1 from public.shops where id='13331000-0000-4000-8000-000000000001')",
  ) !== 't'
) {
  execFileSync(
    'psql',
    [
      databaseUrl,
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-f',
      'supabase/local/operation-resolution-concurrency.setup.sql',
    ],
    { encoding: 'utf8', stdio: 'inherit' },
  );
}
if (
  psql(
    "select revoked_at is not null from public.shop_memberships where id='13332000-0000-4000-8000-000000000001'",
  ) !== 'f'
) {
  throw new Error(
    'RC-5 requires a fresh disposable concurrency fixture; do not reopen revoked membership history.',
  );
}
execFileSync(
  'psql',
  [
    databaseUrl,
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-f',
    'supabase/local/operation-resolution-barriers.setup.sql',
  ],
  { encoding: 'utf8', stdio: 'inherit' },
);

let assertions = 1;
const key = `RCSS133-${process.pid}-${Date.now()}`;
const barrierKey = `RCSS133-${process.pid}-${Date.now()}`;
const ownerId = '13330000-0000-4000-8000-000000000001';
const shopId = '13331000-0000-4000-8000-000000000001';
const membershipId = '13332000-0000-4000-8000-000000000001';
const subjectId = '13337000-0000-4000-8000-000000000001';
const claims = JSON.stringify({ sub: ownerId, role: 'authenticated', aud: 'authenticated' });
const runSequence = Date.now();
function readOwnerSnapshot() {
  const sql = `begin;
select set_config('request.jwt.claim.sub','${ownerId}',true);
select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true);
select public.owner_resolution_subject('${shopId}','operation','${subjectId}')::text;
commit;`;
  const output = execFileSync(
    'psql',
    [databaseUrl, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', sql],
    { encoding: 'utf8', timeout: 5000 },
  );
  const json = output
    .split(/\r?\n/)
    .find((line) => line.startsWith('{') && line.includes('"resolutionSeq"'));
  if (!json) throw new Error('Owner resolution reader returned no JSON row.');
  return JSON.parse(json);
}
const currentSubject = JSON.parse(
  psql(
    `select jsonb_build_object('resolutionSeq',coalesce(max(seq),0),'ackActive',coalesce((array_agg(ack_active order by seq desc))[1],false))::text from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}'`,
  ),
);
const expectedSequence = currentSubject.resolutionSeq;
const aKind = currentSubject.ackActive ? 'withdraw' : 'acknowledge';
const aType = `resolution.${aKind}`;
const aPayload =
  aKind === 'withdraw'
    ? {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: expectedSequence,
        reasonCode: 'new_information',
        note: null,
      }
    : {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: expectedSequence,
        reasonCode: 'awaiting_external_information',
        note: null,
        linkedOperationIds: [],
      };
const bKind = aKind;
const bType = aType;
const bPayload = { ...aPayload };

function envelope(operationId, operationType, deviceId, localSequence, payload) {
  return JSON.stringify({
    envelopeVersion: 1,
    operationId,
    operationType,
    payloadVersion: 1,
    shopId,
    actorId: ownerId,
    actorMembershipId: membershipId,
    deviceId,
    localSequence,
    shopSessionId: '13336000-0000-4000-8000-000000000001',
    clientCreatedAt: '2026-10-21T10:00:00+02:00',
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  });
}

function launchInteractive(appName) {
  const child = spawn('psql', [databaseUrl, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    env: { ...process.env, PGAPPNAME: appName },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let error = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (part) => {
    output += part;
  });
  child.stderr.on('data', (part) => {
    error += part;
  });
  return {
    child,
    output: () => output,
    error: () => error,
    send: (value) => child.stdin.write(`${value}\n`),
  };
}

async function waitFor(description, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Barrier precondition not met: ${description}`);
}

function blockedBy(pid, blockerPid) {
  const value = psql(
    `select pg_stat_activity.wait_event_type='Lock' and array_length(pg_blocking_pids(pid),1)=1 and ${blockerPid}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${pid}`,
  );
  return value === 't';
}

const gateApp = `RCSS133-G-${key}`;
const gate = launchInteractive(gateApp);
gate.send(
  `select 'GATE_PID='||pg_backend_pid(); select pg_advisory_lock(hashtextextended('rcss-test-barrier:${barrierKey}',0)); select 'GATE_READY';`,
);
await waitFor('gate acquired its session advisory lock', () =>
  gate.output().includes('GATE_READY'),
);
const gatePid = Number(gate.output().match(/GATE_PID=(\d+)/)?.[1]);
assert.ok(gatePid > 0);
assertions += 1;

const commandA = envelope(
  randomUUID(),
  aType,
  '13333000-0000-4000-8000-000000000001',
  runSequence,
  aPayload,
);
const verifySql = `begin;
select set_config('request.jwt.claim.sub','${ownerId}',true);
select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true);
select set_config('avyl.test_resolution_barrier','B1',true);
select set_config('avyl.test_resolution_barrier_key','${barrierKey}',true);
select 'A_PID='||pg_backend_pid();
select public.${aKind === 'withdraw' ? 'resolution_withdraw' : 'resolution_acknowledge'}($$${commandA}$$::jsonb);
commit;`;
const a = launchInteractive(`RCSS133-A-${key}`);
a.send(verifySql);
await waitFor('verify is blocked at B1 by the test gate', () => a.output().includes('A_PID='));
const aPid = Number(a.output().match(/A_PID=(\d+)/)?.[1]);
await waitFor('A is the sole B1 waiter', () => blockedBy(aPid, gatePid));
assertions += 1;

const commandB = envelope(
  randomUUID(),
  bType,
  '13333000-0000-4000-8000-000000000002',
  runSequence + 1,
  bPayload,
);
const acknowledgeSql = `begin;
select set_config('request.jwt.claim.sub','${ownerId}',true);
select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true);
select 'B_PID='||pg_backend_pid();
select public.${bKind === 'withdraw' ? 'resolution_withdraw' : 'resolution_acknowledge'}($$${commandB}$$::jsonb);
commit;`;
const b = launchInteractive(`RCSS133-B-${key}`);
b.send(acknowledgeSql);
await waitFor('B has started', () => b.output().includes('B_PID='));
const bPid = Number(b.output().match(/B_PID=(\d+)/)?.[1]);
await waitFor('B is blocked on A after A acquired the subject lock', () => blockedBy(bPid, aPid));
assertions += 1;

gate.send(`select pg_advisory_unlock(hashtextextended('rcss-test-barrier:${barrierKey}',0));`);
gate.send('\\q');
await waitFor(
  'A committed after gate release',
  () => a.output().includes('"state": "accepted"') || a.output().includes('"state":"accepted"'),
);
await waitFor('B resumed after A committed', () => b.output().includes('"resolution_seq_stale"'));
a.send('\\q');
b.send('\\q');
await Promise.all(
  [a.child, b.child].map(
    (child) =>
      new Promise((resolve, reject) => {
        if (child.exitCode !== null)
          return child.exitCode === 0
            ? resolve()
            : reject(new Error(`psql exited ${child.exitCode}`));
        child.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`psql exited ${code}`)),
        );
      }),
  ),
);
assertions += 2;
assert.equal(
  psql(
    `select count(*) from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}' and seq=${expectedSequence + 1}`,
  ),
  '1',
);
assertions += 1;

const beforePartialWrite = readOwnerSnapshot();
const afterRaceState = JSON.parse(
  psql(
    `select jsonb_build_object('resolutionSeq',coalesce(max(seq),0),'ackActive',coalesce((array_agg(ack_active order by seq desc))[1],false))::text from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}'`,
  ),
);
const b2Kind = afterRaceState.ackActive ? 'withdraw' : 'acknowledge';
const b2Payload =
  b2Kind === 'withdraw'
    ? {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: afterRaceState.resolutionSeq,
        reasonCode: 'new_information',
        note: null,
      }
    : {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: afterRaceState.resolutionSeq,
        reasonCode: 'awaiting_external_information',
        note: null,
        linkedOperationIds: [],
      };
const b2Command = envelope(
  randomUUID(),
  `resolution.${b2Kind}`,
  '13333000-0000-4000-8000-000000000001',
  runSequence + 4,
  b2Payload,
);
const b2BarrierKey = `${barrierKey}-partial`;
const b2Gate = launchInteractive(`RCSS133-G2-${key}`);
b2Gate.send(
  `select 'GATE2_PID='||pg_backend_pid(); select pg_advisory_lock(hashtextextended('rcss-test-barrier:${b2BarrierKey}',0)); select 'GATE2_READY';`,
);
await waitFor('partial-chain gate acquired its session advisory lock', () =>
  b2Gate.output().includes('GATE2_READY'),
);
const b2GatePid = Number(b2Gate.output().match(/GATE2_PID=(\d+)/)?.[1]);
assert.ok(b2GatePid > 0);
assertions += 1;
const b2Sql = `begin;
select set_config('request.jwt.claim.sub','${ownerId}',true);
select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true);
select set_config('avyl.test_resolution_barrier','B2',true);
select set_config('avyl.test_resolution_barrier_key','${b2BarrierKey}',true);
select 'B2_PID='||pg_backend_pid();
select public.${b2Kind === 'withdraw' ? 'resolution_withdraw' : 'resolution_acknowledge'}($$${b2Command}$$::jsonb);
commit;`;
const b2 = launchInteractive(`RCSS133-B2-${key}`);
b2.send(b2Sql);
await waitFor('resolution write is blocked at B2 after its record insert', () =>
  b2.output().includes('B2_PID='),
);
const b2Pid = Number(b2.output().match(/B2_PID=(\d+)/)?.[1]);
await waitFor('B2 writer is the sole waiter on the B2 gate', () => blockedBy(b2Pid, b2GatePid));
assertions += 1;
assert.deepEqual(
  readOwnerSnapshot(),
  beforePartialWrite,
  'READ COMMITTED Owner reader must see the exact pre-write snapshot while a partial chain is uncommitted',
);
assertions += 1;
b2Gate.send(`select pg_advisory_unlock(hashtextextended('rcss-test-barrier:${b2BarrierKey}',0));`);
b2Gate.send('\\q');
await waitFor(
  'B2 resolution committed after release',
  () => b2.output().includes('"state": "accepted"') || b2.output().includes('"state":"accepted"'),
);
b2.send('\\q');
await new Promise((resolve, reject) => {
  if (b2.child.exitCode !== null)
    return b2.child.exitCode === 0
      ? resolve()
      : reject(new Error(`psql exited ${b2.child.exitCode}`));
  b2.child.once('exit', (code) =>
    code === 0 ? resolve() : reject(new Error(`psql exited ${code}`)),
  );
});
const afterPartialWrite = readOwnerSnapshot();
assert.equal(afterPartialWrite.resolutionSeq, afterRaceState.resolutionSeq + 1);
assert.ok(
  afterPartialWrite.dispositions.length > 0,
  'committed chain exposes all disposition rows with its record',
);
assertions += 2;

const claimBarrierKey = `${barrierKey}-claim`;
const claimedEnvelope = {
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType: 'unknown.operation',
  payloadVersion: 1,
  shopId,
  actorId: ownerId,
  actorMembershipId: membershipId,
  deviceId: '13333000-0000-4000-8000-000000000001',
  localSequence: runSequence + 10,
  shopSessionId: '13336000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-21T10:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {},
};
const claimPayload = { claimEnvelope: claimedEnvelope, deviceRecoveryCode: 'ABCD-EFGH' };
const submitA = envelope(
  randomUUID(),
  'recovery.claim_submit',
  '13333000-0000-4000-8000-000000000001',
  runSequence + 2,
  claimPayload,
);
const submitB = envelope(
  randomUUID(),
  'recovery.claim_submit',
  '13333000-0000-4000-8000-000000000001',
  runSequence + 3,
  claimPayload,
);
const claimGateApp = `RCSS133-G3-${key}`;
const claimGate = launchInteractive(claimGateApp);
claimGate.send(
  `select 'GATE3_PID='||pg_backend_pid(); select pg_advisory_lock(hashtextextended('rcss-test-barrier:${claimBarrierKey}',0)); select 'GATE3_READY';`,
);
await waitFor('claim gate acquired its session advisory lock', () =>
  claimGate.output().includes('GATE3_READY'),
);
const claimGatePid = Number(claimGate.output().match(/GATE3_PID=(\d+)/)?.[1]);
assert.ok(claimGatePid > 0);
assertions += 1;
const claimASql = `begin;
select set_config('request.jwt.claim.sub','${ownerId}',true);
select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true);
select set_config('avyl.test_resolution_barrier','B3',true);
select set_config('avyl.test_resolution_barrier_key','${claimBarrierKey}',true);
select 'CA_PID='||pg_backend_pid();
select public.recovery_claim_submit($$${submitA}$$::jsonb);
commit;`;
const ca = launchInteractive(`RCSS133-CA-${key}`);
ca.send(claimASql);
await waitFor('claim submission is blocked at B3 by the test gate', () =>
  ca.output().includes('CA_PID='),
);
const caPid = Number(ca.output().match(/CA_PID=(\d+)/)?.[1]);
await waitFor('claim A is the sole B3 waiter', () => blockedBy(caPid, claimGatePid));
assertions += 1;
const claimBSql = `begin;
select set_config('request.jwt.claim.sub','${ownerId}',true);
select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true);
select 'CB_PID='||pg_backend_pid();
select public.recovery_claim_submit($$${submitB}$$::jsonb);
commit;`;
const cb = launchInteractive(`RCSS133-CB-${key}`);
cb.send(claimBSql);
await waitFor('claim B has started', () => cb.output().includes('CB_PID='));
const cbPid = Number(cb.output().match(/CB_PID=(\d+)/)?.[1]);
await waitFor('claim B is blocked on claim A device lock', () => blockedBy(cbPid, caPid));
assertions += 1;
claimGate.send(
  `select pg_advisory_unlock(hashtextextended('rcss-test-barrier:${claimBarrierKey}',0));`,
);
claimGate.send('\\q');
await waitFor(
  'claim A accepted after B3 release',
  () => ca.output().includes('"state": "accepted"') || ca.output().includes('"state":"accepted"'),
);
await waitFor('claim B returns the duplicate fence result', () =>
  cb.output().includes('claim_already_registered'),
);
ca.send('\\q');
cb.send('\\q');
await Promise.all(
  [ca.child, cb.child].map(
    (child) =>
      new Promise((resolve, reject) => {
        if (child.exitCode !== null)
          return child.exitCode === 0
            ? resolve()
            : reject(new Error(`psql exited ${child.exitCode}`));
        child.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`psql exited ${code}`)),
        );
      }),
  ),
);
assertions += 2;
assert.equal(
  psql(
    `select count(*) from rcss_resolution.local_recovery_claims where shop_id='${shopId}' and original_operation_id='${claimedEnvelope.operationId}'`,
  ),
  '1',
);
assertions += 1;

// RC-6: a target-operation replay/row lock may block the FK KEY SHARE check,
// but the resolution command must then proceed without a deadlock.
const rc6State = JSON.parse(
  psql(`select jsonb_build_object('resolutionSeq',coalesce(max(seq),0),
 'ackActive',coalesce((array_agg(ack_active order by seq desc))[1],false))::text
 from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}'`),
);
const rc6Kind = rc6State.ackActive ? 'withdraw' : 'acknowledge';
const rc6Type = `resolution.${rc6Kind}`;
const rc6Payload =
  rc6Kind === 'withdraw'
    ? {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: rc6State.resolutionSeq,
        reasonCode: 'new_information',
        note: null,
      }
    : {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: rc6State.resolutionSeq,
        reasonCode: 'awaiting_external_information',
        note: null,
        linkedOperationIds: [],
      };
const rc6CommandId = randomUUID();
const rc6Command = JSON.stringify({
  envelopeVersion: 1,
  operationId: rc6CommandId,
  operationType: rc6Type,
  payloadVersion: 1,
  shopId,
  actorId: ownerId,
  actorMembershipId: membershipId,
  deviceId: '13333000-0000-4000-8000-000000000001',
  localSequence: runSequence + 40,
  shopSessionId: '13336000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-21T10:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: rc6Payload,
});
const targetGate = launchInteractive(`RCSS133-R6G-${key}`);
targetGate.send(
  `begin; select 'R6G_PID='||pg_backend_pid(); select operation_id from public.operations where shop_id='${shopId}' and operation_id='${subjectId}' for update; select 'R6G_LOCKED';`,
);
await waitFor('RC-6 target replay gate holds the canonical operation row', () =>
  targetGate.output().includes('R6G_LOCKED'),
);
const targetGatePid = Number(targetGate.output().match(/R6G_PID=(\d+)/)?.[1]);
assert.ok(targetGatePid > 0);
assertions += 1;
const rc6Claims = JSON.stringify({ sub: ownerId, role: 'authenticated', aud: 'authenticated' });
const rc6Sql = `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${rc6Claims}',true); select 'R6V_PID='||pg_backend_pid(); select public.${rc6Kind === 'withdraw' ? 'resolution_withdraw' : 'resolution_acknowledge'}($$${rc6Command}$$::jsonb); commit;`;
const rc6 = launchInteractive(`RCSS133-R6V-${key}`);
rc6.send(rc6Sql);
await waitFor('RC-6 resolution entered its FK check', () => rc6.output().includes('R6V_PID='));
const rc6Pid = Number(rc6.output().match(/R6V_PID=(\d+)/)?.[1]);
await waitFor('RC-6 resolution is blocked by the target-row replay lock', () =>
  blockedBy(rc6Pid, targetGatePid),
);
assertions += 1;
targetGate.send('commit; \\q');
await waitFor(
  'RC-6 command completes after target-row release',
  () => rc6.output().includes('"state": "accepted"') || rc6.output().includes('"state":"accepted"'),
);
rc6.send('\\q');
await Promise.all(
  [targetGate.child, rc6.child].map(
    (child) =>
      new Promise((resolve, reject) => {
        if (child.exitCode !== null)
          return child.exitCode === 0
            ? resolve()
            : reject(new Error(`psql exited ${child.exitCode}`));
        child.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`psql exited ${code}`)),
        );
      }),
  ),
);
assert.equal(
  psql(
    `select count(*) from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}' and seq=${rc6State.resolutionSeq + 1}`,
  ),
  '1',
);
assertions += 1;

// RC-7A: the command's K3 shop SHARE waits behind a shop transition's
// NO KEY UPDATE lock, then proceeds with the active session unchanged.
const rc7State = JSON.parse(
  psql(`select jsonb_build_object('resolutionSeq',coalesce(max(seq),0),
 'ackActive',coalesce((array_agg(ack_active order by seq desc))[1],false))::text
 from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}'`),
);
const rc7Kind = rc7State.ackActive ? 'withdraw' : 'acknowledge';
const rc7Payload =
  rc7Kind === 'withdraw'
    ? {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: rc7State.resolutionSeq,
        reasonCode: 'new_information',
        note: null,
      }
    : {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: rc7State.resolutionSeq,
        reasonCode: 'awaiting_external_information',
        note: null,
        linkedOperationIds: [],
      };
const rc7CommandId = randomUUID();
const rc7Command = JSON.stringify({
  envelopeVersion: 1,
  operationId: rc7CommandId,
  operationType: `resolution.${rc7Kind}`,
  payloadVersion: 1,
  shopId,
  actorId: ownerId,
  actorMembershipId: membershipId,
  deviceId: '13333000-0000-4000-8000-000000000001',
  localSequence: runSequence + 50,
  shopSessionId: '13336000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-21T10:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: rc7Payload,
});
const shopGate = launchInteractive(`RCSS133-R7G-${key}`);
shopGate.send(
  `begin; select 'R7G_PID='||pg_backend_pid(); select id from public.shops where id='${shopId}' for no key update; select 'R7G_LOCKED';`,
);
await waitFor('RC-7A shop-transition gate holds NO KEY UPDATE', () =>
  shopGate.output().includes('R7G_LOCKED'),
);
const shopGatePid = Number(shopGate.output().match(/R7G_PID=(\d+)/)?.[1]);
const rc7Sql = `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true); select 'R7V_PID='||pg_backend_pid(); select public.${rc7Kind === 'withdraw' ? 'resolution_withdraw' : 'resolution_acknowledge'}($$${rc7Command}$$::jsonb); commit;`;
const rc7 = launchInteractive(`RCSS133-R7V-${key}`);
rc7.send(rc7Sql);
await waitFor('RC-7A resolution starts behind shop transition', () =>
  rc7.output().includes('R7V_PID='),
);
const rc7Pid = Number(rc7.output().match(/R7V_PID=(\d+)/)?.[1]);
await waitFor('RC-7A K3 waiter is blocked by the shop transition', () =>
  blockedBy(rc7Pid, shopGatePid),
);
assertions += 1;
shopGate.send('commit; \\q');
await waitFor(
  'RC-7A command completes after the shop lock releases',
  () => rc7.output().includes('"state": "accepted"') || rc7.output().includes('"state":"accepted"'),
);
rc7.send('\\q');
await Promise.all(
  [shopGate.child, rc7.child].map(
    (child) =>
      new Promise((resolve, reject) => {
        if (child.exitCode !== null)
          return child.exitCode === 0
            ? resolve()
            : reject(new Error(`psql exited ${child.exitCode}`));
        child.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`psql exited ${code}`)),
        );
      }),
  ),
);
assert.equal(
  psql(
    `select count(*) from rcss_resolution.resolution_records where shop_id='${shopId}' and operation_id='${rc7CommandId}'`,
  ),
  '1',
);
assert.equal(
  psql(
    `select state from public.shop_sessions where shop_id='${shopId}' and id='13336000-0000-4000-8000-000000000001'`,
  ),
  'active',
);
assertions += 2;

// RC-8: an attempt-start on a different canonical operation completes while
// verify is held at B1. The two commands hold compatible shop SHARE locks and
// resolution takes no shop-session row lock.
const refundAuthorizationId = psql(
  `select id from private.sale_refund_authorizations where shop_id='${shopId}' and sale_id='13338000-0000-4000-8000-000000000002'`,
);
assert.match(refundAuthorizationId, /^[0-9a-f-]{36}$/u);
const rc8State = JSON.parse(
  psql(`select jsonb_build_object('resolutionSeq',coalesce(max(seq),0),
 'ackActive',coalesce((array_agg(ack_active order by seq desc))[1],false))::text
 from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}'`),
);
const rc8Kind = rc8State.ackActive ? 'withdraw' : 'acknowledge';
const rc8Payload =
  rc8Kind === 'withdraw'
    ? {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: rc8State.resolutionSeq,
        reasonCode: 'new_information',
        note: null,
      }
    : {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: rc8State.resolutionSeq,
        reasonCode: 'awaiting_external_information',
        note: null,
        linkedOperationIds: [],
      };
const rc8CommandId = randomUUID();
const rc8Envelope = JSON.stringify({
  envelopeVersion: 1,
  operationId: rc8CommandId,
  operationType: `resolution.${rc8Kind}`,
  payloadVersion: 1,
  shopId,
  actorId: ownerId,
  actorMembershipId: membershipId,
  deviceId: '13333000-0000-4000-8000-000000000001',
  localSequence: runSequence + 60,
  shopSessionId: '13336000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-21T10:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: rc8Payload,
});
const rc8BarrierKey = `${barrierKey}-refund`;
const rc8Gate = launchInteractive(`RCSS133-R8G-${key}`);
rc8Gate.send(
  `select 'R8G_PID='||pg_backend_pid(); select pg_advisory_lock(hashtextextended('rcss-test-barrier:${rc8BarrierKey}',0)); select 'R8G_READY';`,
);
await waitFor('RC-8 gate acquired the advisory lock', () => rc8Gate.output().includes('R8G_READY'));
const rc8GatePid = Number(rc8Gate.output().match(/R8G_PID=(\d+)/)?.[1]);
const rc8VerifierSql = `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true); select set_config('avyl.test_resolution_barrier','B1',true); select set_config('avyl.test_resolution_barrier_key','${rc8BarrierKey}',true); select 'R8V_PID='||pg_backend_pid(); select public.${rc8Kind === 'withdraw' ? 'resolution_withdraw' : 'resolution_acknowledge'}($$${rc8Envelope}$$::jsonb); commit;`;
const rc8Verify = launchInteractive(`RCSS133-R8V-${key}`);
rc8Verify.send(rc8VerifierSql);
await waitFor('RC-8 resolution is held at B1', () => rc8Verify.output().includes('R8V_PID='));
const rc8VerifyPid = Number(rc8Verify.output().match(/R8V_PID=(\d+)/)?.[1]);
await waitFor('RC-8 verifier is waiting on the B1 gate', () => blockedBy(rc8VerifyPid, rc8GatePid));
assertions += 1;
const refundOperationId = randomUUID();
const refundEnvelope = JSON.stringify({
  envelopeVersion: 1,
  operationId: refundOperationId,
  operationType: 'sale.refund.attempt_start',
  payloadVersion: 1,
  shopId,
  actorId: ownerId,
  actorMembershipId: membershipId,
  deviceId: '13333000-0000-4000-8000-000000000001',
  localSequence: runSequence + 61,
  shopSessionId: '13336000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-21T10:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: { authorizationId: refundAuthorizationId, method: 'card', expectedAmountCents: '100' },
});
const refundSql = `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true); select 'R8R_PID='||pg_backend_pid(); select public.sale_refund_attempt_start($$${refundEnvelope}$$::jsonb); select 'R8R_DONE';`;
const refund = launchInteractive(`RCSS133-R8R-${key}`);
refund.send(refundSql);
await waitFor('refund attempt-start completes while verifier remains held', () =>
  refund.output().includes('R8R_DONE'),
);
const refundPid = Number(refund.output().match(/R8R_PID=(\d+)/)?.[1]);
assert.ok(refund.output().includes('refund_attempt_started'));
assert.equal(
  psql(
    `select coalesce(array_length(pg_blocking_pids(pid),1),0)=0 from pg_stat_activity where pid=${refundPid}`,
  ),
  't',
);
assertions += 2;
refund.send('commit; \\q');
rc8Gate.send(
  `select pg_advisory_unlock(hashtextextended('rcss-test-barrier:${rc8BarrierKey}',0));`,
);
rc8Gate.send('\\q');
await waitFor(
  'RC-8 verifier commits after gate release',
  () =>
    rc8Verify.output().includes('"state": "accepted"') ||
    rc8Verify.output().includes('"state":"accepted"'),
);
rc8Verify.send('\\q');
await Promise.all(
  [refund.child, rc8Gate.child, rc8Verify.child].map(
    (child) =>
      new Promise((resolve, reject) => {
        if (child.exitCode !== null)
          return child.exitCode === 0
            ? resolve()
            : reject(new Error(`psql exited ${child.exitCode}`));
        child.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`psql exited ${code}`)),
        );
      }),
  ),
);
assert.equal(
  psql(
    `select count(*) from private.sale_refund_attempts where shop_id='${shopId}' and start_operation_id='${refundOperationId}'`,
  ),
  '1',
);
assert.equal(
  psql(
    `select count(*) from rcss_resolution.resolution_records where shop_id='${shopId}' and operation_id='${rc8CommandId}'`,
  ),
  '1',
);
assertions += 2;

// RC-5B: resolution obtains the active membership FOR SHARE before B1;
// revocation must be the sole waiter until the command commits.
const revokeSnapshot = JSON.parse(
  psql(`select jsonb_build_object('resolutionSeq',coalesce(max(seq),0),
 'ackActive',coalesce((array_agg(ack_active order by seq desc))[1],false))::text
 from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}'`),
);
const revokeKind = revokeSnapshot.ackActive ? 'withdraw' : 'acknowledge';
const revokeType = `resolution.${revokeKind}`;
const revokePayload =
  revokeKind === 'withdraw'
    ? {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: revokeSnapshot.resolutionSeq,
        reasonCode: 'new_information',
        note: null,
      }
    : {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: revokeSnapshot.resolutionSeq,
        reasonCode: 'awaiting_external_information',
        note: null,
        linkedOperationIds: [],
      };
const revokeCommandId = randomUUID();
const revokeEnvelope = JSON.stringify({
  envelopeVersion: 1,
  operationId: revokeCommandId,
  operationType: revokeType,
  payloadVersion: 1,
  shopId,
  actorId: ownerId,
  actorMembershipId: membershipId,
  deviceId: '13333000-0000-4000-8000-000000000001',
  localSequence: runSequence + 30,
  shopSessionId: '13336000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-21T10:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: revokePayload,
});
const revokeBarrierKey = `${barrierKey}-revocation`;
const revokeGate = launchInteractive(`RCSS133-G4-${key}`);
revokeGate.send(
  `select 'GATE4_PID='||pg_backend_pid(); select pg_advisory_lock(hashtextextended('rcss-test-barrier:${revokeBarrierKey}',0)); select 'GATE4_READY';`,
);
await waitFor('revocation race gate acquired its session advisory lock', () =>
  revokeGate.output().includes('GATE4_READY'),
);
const revokeGatePid = Number(revokeGate.output().match(/GATE4_PID=(\d+)/)?.[1]);
assert.ok(revokeGatePid > 0);
assertions += 1;
const resolutionAtRevokeSql = `begin;
select set_config('request.jwt.claim.sub','${ownerId}',true);
select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true);
select set_config('avyl.test_resolution_barrier','B1',true);
select set_config('avyl.test_resolution_barrier_key','${revokeBarrierKey}',true);
select 'VR_PID='||pg_backend_pid();
select public.${revokeKind === 'withdraw' ? 'resolution_withdraw' : 'resolution_acknowledge'}($$${revokeEnvelope}$$::jsonb);
commit;`;
const verifier = launchInteractive(`RCSS133-VR-${key}`);
verifier.send(resolutionAtRevokeSql);
await waitFor('resolution command reached the membership-locked B1 gate', () =>
  verifier.output().includes('VR_PID='),
);
const verifierPid = Number(verifier.output().match(/VR_PID=(\d+)/)?.[1]);
await waitFor('resolution command is held at B1', () => blockedBy(verifierPid, revokeGatePid));
assertions += 1;
const revoker = launchInteractive(`RCSS133-RV-${key}`);
revoker.send(
  `begin; select 'RV_PID='||pg_backend_pid(); update public.shop_memberships set revoked_at=clock_timestamp() where id='${membershipId}'; select 'REVOKED'; commit;`,
);
await waitFor('revocation transaction started', () => revoker.output().includes('RV_PID='));
const revokerPid = Number(revoker.output().match(/RV_PID=(\d+)/)?.[1]);
await waitFor('membership revocation is blocked behind the resolution FOR SHARE lock', () =>
  blockedBy(revokerPid, verifierPid),
);
assertions += 1;
revokeGate.send(
  `select pg_advisory_unlock(hashtextextended('rcss-test-barrier:${revokeBarrierKey}',0));`,
);
revokeGate.send('\\q');
await waitFor(
  'the resolution committed before revocation proceeded',
  () =>
    verifier.output().includes('"state": "accepted"') ||
    verifier.output().includes('"state":"accepted"'),
);
await waitFor('revocation committed after the resolution released membership', () =>
  revoker.output().includes('REVOKED'),
);
verifier.send('\\q');
revoker.send('\\q');
await Promise.all(
  [verifier.child, revoker.child].map(
    (child) =>
      new Promise((resolve, reject) => {
        if (child.exitCode !== null)
          return child.exitCode === 0
            ? resolve()
            : reject(new Error(`psql exited ${child.exitCode}`));
        child.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`psql exited ${code}`)),
        );
      }),
  ),
);
assertions += 1;
assert.equal(
  psql(
    `select count(*) from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}' and seq=${revokeSnapshot.resolutionSeq + 1}`,
  ),
  '1',
);
assert.equal(
  psql(`select revoked_at is not null from public.shop_memberships where id='${membershipId}'`),
  't',
);
assertions += 2;
const postRevocationCommand = JSON.stringify({
  envelopeVersion: 1,
  operationId: randomUUID(),
  operationType: revokeType,
  payloadVersion: 1,
  shopId,
  actorId: ownerId,
  actorMembershipId: membershipId,
  deviceId: '13333000-0000-4000-8000-000000000001',
  localSequence: runSequence + 31,
  shopSessionId: '13336000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-21T10:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: { ...revokePayload, expectedResolutionSeq: revokeSnapshot.resolutionSeq + 1 },
});
let deniedAfterRevoke;
try {
  execFileSync(
    'psql',
    [
      databaseUrl,
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims.replaceAll("'", "''")}',true); select public.${revokeKind === 'withdraw' ? 'resolution_withdraw' : 'resolution_acknowledge'}($$${postRevocationCommand}$$::jsonb)->>'code'; rollback;`,
    ],
    { encoding: 'utf8' },
  );
  throw new Error('revoked Owner command unexpectedly succeeded');
} catch (error) {
  if (error.message === 'revoked Owner command unexpectedly succeeded') throw error;
  deniedAfterRevoke = error.stderr;
}
assert.match(
  deniedAfterRevoke,
  /not_authorized/u,
  'the next resolution command is denied after revocation',
);
assert.equal(
  psql(
    `select count(*) from public.operations where shop_id='${shopId}' and operation_id='${JSON.parse(postRevocationCommand).operationId}'`,
  ),
  '0',
  'revoked command leaves no canonical operation row',
);
assertions += 2;
// RC-5A: the revocation transaction obtains the membership row first. The
// resolution must wait, then fail authority after revocation commits, without
// creating an operation or resolution record.
const owner2 = '13330000-0000-4000-8000-000000000002';
const membership2 = '13332000-0000-4000-8000-000000000002';
const device2 = '13333000-0000-4000-8000-000000000003';
const rc5aSetup = `begin;
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('${owner2}','authenticated','authenticated','resolution-race-owner-2@example.test','',now(),'{}','{}');
insert into public.shop_memberships(id,shop_id,user_id,role) values ('${membership2}','${shopId}','${owner2}','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('${shopId}','${device2}','${owner2}');
select set_config('request.jwt.claim.sub','${owner2}',true);
select set_config('request.jwt.claims','${JSON.stringify({ sub: owner2, role: 'authenticated', aud: 'authenticated' })}',true);
select public.register_device_actor('${shopId}','${device2}');
commit;`;
psql(rc5aSetup);
const rc5aId = randomUUID();
const rc5aCommand = JSON.stringify({
  envelopeVersion: 1,
  operationId: rc5aId,
  operationType: 'resolution.verify',
  payloadVersion: 1,
  shopId,
  actorId: owner2,
  actorMembershipId: membership2,
  deviceId: device2,
  localSequence: 1,
  shopSessionId: '13336000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-21T10:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: {
    subjectKind: 'operation',
    subjectId,
    expectedResolutionSeq: rc6State.resolutionSeq + 1,
    reasonCode: 'recheck_after_new_operation',
  },
});
const rc5aClaims = JSON.stringify({ sub: owner2, role: 'authenticated', aud: 'authenticated' });
const revocationWins = launchInteractive(`RCSS133-R5A-R-${key}`);
revocationWins.send(
  `begin; select 'R5AR_PID='||pg_backend_pid(); update public.shop_memberships set revoked_at=clock_timestamp() where id='${membership2}'; select 'R5AR_UNCOMMITTED';`,
);
await waitFor('RC-5A revocation transaction owns and changes the membership row', () =>
  revocationWins.output().includes('R5AR_UNCOMMITTED'),
);
const r5aRevokerPid = Number(revocationWins.output().match(/R5AR_PID=(\d+)/)?.[1]);
const verifyAfterRevocation = launchInteractive(`RCSS133-R5A-V-${key}`);
verifyAfterRevocation.send(
  `begin; select set_config('request.jwt.claim.sub','${owner2}',true); select set_config('request.jwt.claims','${rc5aClaims}',true); select 'R5AV_PID='||pg_backend_pid(); select public.resolution_verify($$${rc5aCommand}$$::jsonb); commit;`,
);
await waitFor('RC-5A verify starts behind the revocation row lock', () =>
  verifyAfterRevocation.output().includes('R5AV_PID='),
);
const r5aVerifierPid = Number(verifyAfterRevocation.output().match(/R5AV_PID=(\d+)/)?.[1]);
await waitFor('RC-5A verify is a sole waiter on the revocation transaction', () =>
  blockedBy(r5aVerifierPid, r5aRevokerPid),
);
assertions += 1;
revocationWins.send('commit; \\q');
await waitFor('RC-5A verify rejects after committed revocation', () =>
  /not_authorized/u.test(verifyAfterRevocation.error()),
);
revocationWins.send('\\q');
await Promise.all(
  [revocationWins.child, verifyAfterRevocation.child].map(
    (child) =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once('exit', () => resolve());
      }),
  ),
);
assert.match(verifyAfterRevocation.error(), /not_authorized/u);
assert.equal(
  psql(
    `select count(*) from public.operations where shop_id='${shopId}' and operation_id='${rc5aId}'`,
  ),
  '0',
);
assert.equal(
  psql(
    `select count(*) from rcss_resolution.resolution_records where shop_id='${shopId}' and operation_id='${rc5aId}'`,
  ),
  '0',
);
assertions += 2;

// RC-7B: while resolution holds shop SHARE at B1, a closing transition is
// observed waiting on that verifier. Both complete after the barrier release.
const owner3 = '13330000-0000-4000-8000-000000000003';
const membership3 = '13332000-0000-4000-8000-000000000003';
const device3 = '13333000-0000-4000-8000-000000000004';
const rc7bSetup = `begin;
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('${owner3}','authenticated','authenticated','resolution-race-owner-3@example.test','',now(),'{}','{}');
insert into public.shop_memberships(id,shop_id,user_id,role) values ('${membership3}','${shopId}','${owner3}','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('${shopId}','${device3}','${owner3}');
select set_config('request.jwt.claim.sub','${owner3}',true);
select set_config('request.jwt.claims','${JSON.stringify({ sub: owner3, role: 'authenticated', aud: 'authenticated' })}',true);
select public.register_device_actor('${shopId}','${device3}');
commit;`;
psql(rc7bSetup);
const rc7bState = JSON.parse(
  psql(`select jsonb_build_object('resolutionSeq',coalesce(max(seq),0),
 'ackActive',coalesce((array_agg(ack_active order by seq desc))[1],false))::text
 from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}'`),
);
const rc7bKind = rc7bState.ackActive ? 'withdraw' : 'acknowledge';
const rc7bPayload =
  rc7bKind === 'withdraw'
    ? {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: rc7bState.resolutionSeq,
        reasonCode: 'new_information',
        note: null,
      }
    : {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: rc7bState.resolutionSeq,
        reasonCode: 'awaiting_external_information',
        note: null,
        linkedOperationIds: [],
      };
const rc7bId = randomUUID();
const rc7bEnvelope = JSON.stringify({
  envelopeVersion: 1,
  operationId: rc7bId,
  operationType: `resolution.${rc7bKind}`,
  payloadVersion: 1,
  shopId,
  actorId: owner3,
  actorMembershipId: membership3,
  deviceId: device3,
  localSequence: 1,
  shopSessionId: '13336000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-21T10:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: rc7bPayload,
});
const rc7bGateKey = `${barrierKey}-closing`;
const rc7bGate = launchInteractive(`RCSS133-R7BG-${key}`);
rc7bGate.send(
  `select 'R7BG_PID='||pg_backend_pid(); select pg_advisory_lock(hashtextextended('rcss-test-barrier:${rc7bGateKey}',0)); select 'R7BG_READY';`,
);
await waitFor('RC-7B gate is ready', () => rc7bGate.output().includes('R7BG_READY'));
const rc7bGatePid = Number(rc7bGate.output().match(/R7BG_PID=(\d+)/)?.[1]);
const rc7bClaims = JSON.stringify({ sub: owner3, role: 'authenticated', aud: 'authenticated' });
const rc7bSql = `begin; select set_config('request.jwt.claim.sub','${owner3}',true); select set_config('request.jwt.claims','${rc7bClaims}',true); select set_config('avyl.test_resolution_barrier','B1',true); select set_config('avyl.test_resolution_barrier_key','${rc7bGateKey}',true); select 'R7BV_PID='||pg_backend_pid(); select public.${rc7bKind === 'withdraw' ? 'resolution_withdraw' : 'resolution_acknowledge'}($$${rc7bEnvelope}$$::jsonb); commit;`;
const rc7bVerify = launchInteractive(`RCSS133-R7BV-${key}`);
rc7bVerify.send(rc7bSql);
await waitFor('RC-7B verify is waiting at B1', () => rc7bVerify.output().includes('R7BV_PID='));
const rc7bVerifyPid = Number(rc7bVerify.output().match(/R7BV_PID=(\d+)/)?.[1]);
await waitFor('RC-7B verifier holds shop SHARE at B1', () => blockedBy(rc7bVerifyPid, rc7bGatePid));
const closing = launchInteractive(`RCSS133-R7BC-${key}`);
closing.send(
  `begin; select set_config('request.jwt.claim.sub','${owner3}',true); select set_config('request.jwt.claims','${rc7bClaims}',true); select 'R7BC_PID='||pg_backend_pid(); select public.begin_shop_closing_v2('13336000-0000-4000-8000-000000000001',3); commit;`,
);
await waitFor('RC-7B closing transaction starts', () => closing.output().includes('R7BC_PID='));
const closingPid = Number(closing.output().match(/R7BC_PID=(\d+)/)?.[1]);
await waitFor('shop closing waits behind the verify shop SHARE lock', () =>
  blockedBy(closingPid, rc7bVerifyPid),
);
assertions += 1;
rc7bGate.send(`select pg_advisory_unlock(hashtextextended('rcss-test-barrier:${rc7bGateKey}',0));`);
rc7bGate.send('\\q');
await waitFor(
  'RC-7B verify commits before the closing transition',
  () =>
    rc7bVerify.output().includes('"state": "accepted"') ||
    rc7bVerify.output().includes('"state":"accepted"'),
);
await waitFor('RC-7B closing transition completes after verify', () =>
  closing.output().includes('closing'),
);
rc7bVerify.send('\\q');
closing.send('\\q');
await Promise.all(
  [rc7bGate.child, rc7bVerify.child, closing.child].map(
    (child) =>
      new Promise((resolve, reject) => {
        if (child.exitCode !== null)
          return child.exitCode === 0
            ? resolve()
            : reject(new Error(`psql exited ${child.exitCode}`));
        child.once('exit', (code) =>
          code === 0 ? resolve() : reject(new Error(`psql exited ${code}`)),
        );
      }),
  ),
);
assert.equal(
  psql(
    `select state from public.shop_sessions where shop_id='${shopId}' and id='13336000-0000-4000-8000-000000000001'`,
  ),
  'closing',
);
assert.equal(
  psql(
    `select count(*) from rcss_resolution.resolution_records where shop_id='${shopId}' and operation_id='${rc7bId}'`,
  ),
  '1',
);
assertions += 2;

console.log(
  `Operation-resolution concurrency passed (${assertions} assertions; RC-1, RC-2, RC-3, RC-5A, RC-5B, RC-6, RC-7A, RC-7B, RC-8).`,
);
