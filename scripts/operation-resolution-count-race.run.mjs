import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

const { dbUrl: databaseUrl } = requireDisposableSupabase(disposableConfigFromEnvironment());
const shopId = '13331000-0000-4000-8000-000000000005';
const ownerId = '13330000-0000-4000-8000-000000000005';
const membershipId = '13332000-0000-4000-8000-000000000005';
const deviceId = '13333000-0000-4000-8000-000000000006';
const countSessionId = '13336000-0000-4000-8000-000000000005';
const activeSessionId = '13336000-0000-4000-8000-000000000006';
const subjectId = '13337000-0000-4000-8000-000000000008';
const claims = JSON.stringify({ sub: ownerId, role: 'authenticated', aud: 'authenticated' });
const key = `RCSS133-count-${process.pid}-${Date.now()}`;
// RC-4 is approved to wait behind FOR UPDATE reconciliation locks. The default
// scenario therefore observes the lock wait, allows the reconciliation to
// commit, and requires a fresh-state conflict before a same-envelope retry.
// Cancellation and timeout are explicit alternate scenarios; there is no
// non-waiting default branch.
const expectLockBlock = true;
const waitTimeout = process.env.RCSS_RC4_TIMEOUT === '1';
const cancelWait = process.env.RCSS_RC4_CANCEL === '1';
if (waitTimeout && cancelWait)
  throw new Error('RC-4 cancellation and timeout modes are mutually exclusive.');
const waitThroughCommit = !waitTimeout && !cancelWait;
let assertions = 0;

function psql(sql) {
  return execFileSync('psql', [databaseUrl, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
  }).trim();
}
function start(appName) {
  const child = spawn('psql', [databaseUrl, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    env: { ...process.env, PGAPPNAME: appName },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (value) => {
    stdout += value;
  });
  child.stderr.on('data', (value) => {
    stderr += value;
  });
  return {
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    send: (value) => child.stdin.write(`${value}\n`),
    close: () => child.stdin.end(),
  };
}
async function waitFor(name, predicate, timeout = 20000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`RC-4 barrier not reached: ${name}`);
}
function blockedBy(pid, blockerPid) {
  return (
    psql(
      `select pg_stat_activity.wait_event_type='Lock' and ${blockerPid}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${pid}`,
    ) === 't'
  );
}
async function waitExit(client) {
  if (client.child.exitCode !== null) return client.child.exitCode;
  return new Promise((resolve) => client.child.once('exit', (code) => resolve(code)));
}
function envelope(
  operationId,
  operationType,
  sessionId,
  localSequence,
  payload,
  actorDevice = deviceId,
) {
  return JSON.stringify({
    envelopeVersion: 1,
    operationId,
    operationType,
    payloadVersion: 1,
    shopId,
    actorId: ownerId,
    actorMembershipId: membershipId,
    deviceId: actorDevice,
    localSequence,
    shopSessionId: sessionId,
    clientCreatedAt: '2026-10-21T10:00:00+02:00',
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  });
}
function resolutionSnapshot() {
  const sql = `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); select public.owner_resolution_subject('${shopId}','operation','${subjectId}')::text; commit;`;
  const raw = execFileSync(
    'psql',
    [databaseUrl, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', sql],
    { encoding: 'utf8' },
  );
  return JSON.parse(
    raw.split(/\r?\n/u).find((line) => line.startsWith('{') && line.includes('resolutionSeq')),
  );
}

if (
  psql(
    "select exists(select 1 from public.stock_counts where shop_id='13331000-0000-4000-8000-000000000005' and id='13338000-0000-4000-8000-000000000007')",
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
      'supabase/local/operation-resolution-count-race.setup.sql',
    ],
    { encoding: 'utf8', stdio: 'inherit' },
  );
}
assert.equal(
  psql(
    `select current_setting('server_version_num')::int/10000=17 and (select count(*) from supabase_migrations.schema_migrations)=111 and rcss_resolution.resolution_boundary_intact() and exists(select 1 from public.stock_counts where shop_id='${shopId}' and id='13338000-0000-4000-8000-000000000007')`,
  ),
  't',
  'verified 111-migration disposable RCSS count fixture',
);
assertions++;

const decisionOperationId = randomUUID();
const decisionId = randomUUID();
const decisionLineId = randomUUID();
const decisionSequence = Date.now();
const productId = '13334000-0000-4000-8000-000000000005';
const difference = psql(
  `select (difference*1000)::bigint from public.stock_count_lines where shop_id='${shopId}' and count_id='13338000-0000-4000-8000-000000000007' and product_id='${productId}'`,
);
assert.equal(difference, '1000', 'fixture has a later count delta of exactly +1 unit');
assertions++;

psql(`
create or replace function public.sprint_13_3_test_count_decision_barrier() returns trigger
language plpgsql security invoker set search_path='' as $f$
begin
 if current_setting('avyl.test_count_decision_barrier',true)='hold' then
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(current_setting('avyl.test_count_decision_barrier_key',true),0));
 end if;
 return new;
end $f$;
revoke all on function public.sprint_13_3_test_count_decision_barrier() from public,anon,authenticated,service_role;
drop trigger if exists zz_sprint_13_3_test_count_decision_barrier on public.stock_reconciliation_decisions;
create trigger zz_sprint_13_3_test_count_decision_barrier after insert on public.stock_reconciliation_decisions
for each row execute function public.sprint_13_3_test_count_decision_barrier();`);

const gate = start(`RCSS133-R4G-${key}`);
gate.send(
  `select 'GATE_PID='||pg_backend_pid(); select pg_advisory_lock(hashtextextended('${key}',0)); select 'GATE_READY';`,
);
await waitFor('decision advisory gate acquired', () => gate.stdout().includes('GATE_READY'));
const gatePid = Number(gate.stdout().match(/GATE_PID=(\d+)/u)?.[1]);
assert.ok(gatePid > 0);
assertions++;

const decisionPayload = {
  decisionId,
  countId: '13338000-0000-4000-8000-000000000007',
  lines: [
    {
      decisionLineId,
      countLineProductId: productId,
      decision: 'approve',
      seenDifferenceThousandths: difference,
      reasonCode: 'count_confirmed',
    },
  ],
};
const decisionEnvelope = envelope(
  decisionOperationId,
  'stock.reconciliation_decide',
  countSessionId,
  decisionSequence,
  decisionPayload,
);
const decisionClaims = JSON.stringify({
  sub: ownerId,
  role: 'authenticated',
  aud: 'authenticated',
});
const txA = start(`RCSS133-R4A-${key}`);
txA.send(
  `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${decisionClaims}',true); select set_config('avyl.test_count_decision_barrier','hold',true); select set_config('avyl.test_count_decision_barrier_key','${key}',true); select 'DECISION_PID='||pg_backend_pid(); select public.stock_reconciliation_decide($$${decisionEnvelope}$$::jsonb); commit;`,
);
await waitFor('count decision command started', () => txA.stdout().includes('DECISION_PID='));
const decisionPid = Number(txA.stdout().match(/DECISION_PID=(\d+)/u)?.[1]);
await waitFor(
  'count decision reaches its deterministic advisory barrier or reports an error',
  () =>
    blockedBy(decisionPid, gatePid) ||
    /reconciliation_decided/u.test(txA.stdout()) ||
    txA.stderr().length > 0 ||
    txA.child.exitCode !== null,
);
assert.equal(
  blockedBy(decisionPid, gatePid),
  true,
  `count decision must reach the deterministic barrier; stdout=${txA.stdout()} stderr=${txA.stderr()}`,
);
assert.equal(
  psql(
    `select count(*) from public.stock_reconciliation_decisions where shop_id='${shopId}' and id='${decisionId}'`,
  ),
  '0',
  'held decision is invisible to another READ COMMITTED transaction',
);
assertions++;

const lateSaleEnvelope = envelope(subjectId, 'sale.create', countSessionId, 3, {
  saleId: '13338000-0000-4000-8000-000000000008',
  lines: [
    {
      lineId: '13339000-0000-4000-8000-000000000008',
      productId,
      pricingMode: 'fixed',
      quantityThousandths: '1000',
      priceId: '13335000-0000-4000-8000-000000000005',
      expectedLineTotalCents: '100',
    },
  ],
});
const lateSaleResult = psql(
  `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); set local role authenticated; select public.create_sale($$${lateSaleEnvelope}$$::jsonb); commit;`,
);
assert.match(
  lateSaleResult,
  /payment_allocation_required/u,
  'late sale is an unresolved canonical operation carrying the goods exposure',
);
assert.equal(
  psql(
    `select count(*) from public.sales where shop_id='${shopId}' and operation_id='${subjectId}'`,
  ),
  '0',
  'late sale fixture contains no fabricated sale fact',
);
assertions += 2;

const firstPayload = {
  subjectKind: 'operation',
  subjectId,
  expectedResolutionSeq: 0,
  reasonCode: 'initial_review',
};
const resolutionDeviceId = '13333000-0000-4000-8000-000000000008';
const firstEnvelope = envelope(
  randomUUID(),
  'resolution.verify',
  activeSessionId,
  decisionSequence + 1,
  firstPayload,
  resolutionDeviceId,
);
const verifySql =
  expectLockBlock && !waitThroughCommit && !waitTimeout
    ? `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); set local role authenticated; select 'VERIFY_PID='||pg_backend_pid(); do $lock_probe$ declare returned text; begin begin perform public.resolution_verify($$${firstEnvelope}$$::jsonb); raise exception 'expected resolution lock wait'; exception when query_canceled then get stacked diagnostics returned=returned_sqlstate; perform set_config('test.rcss_lock_sqlstate',returned,true); end; if returned is distinct from '57014' then raise exception 'unexpected cancellation state %',returned; end if; end $lock_probe$; select current_setting('test.rcss_lock_sqlstate'); commit;`
    : `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); set local role authenticated; ${waitTimeout ? "set local lock_timeout='8s'; set local statement_timeout='8s';" : "set local statement_timeout='15s';"} select 'VERIFY_PID='||pg_backend_pid(); select public.resolution_verify($$${firstEnvelope}$$::jsonb); commit;`;
const startedAt = Date.now();
const txB = start(`RCSS133-R4B-${key}`);
txB.send('\\set VERBOSITY verbose');
txB.send(verifySql);
const verifyPid = await waitFor(
  'late-sale verify started',
  () => txB.stdout().includes('VERIFY_PID='),
  5000,
).then(() => Number(txB.stdout().match(/VERIFY_PID=(\d+)/u)?.[1]));
assert.ok(verifyPid > 0, 'verify transaction exposes a backend PID at the barrier');
assertions++;
if (expectLockBlock) {
  await waitFor(
    'FOR UPDATE blocks resolution FK KEY SHARE while decision is held',
    () => blockedBy(verifyPid, decisionPid),
    3000,
  );
  assert.equal(
    blockedBy(verifyPid, decisionPid),
    true,
    'FOR UPDATE and resolution_dispositions product FK KEY SHARE are incompatible on the same products row',
  );
  assertions++;
  if (waitThroughCommit) {
    gate.send(`select pg_advisory_unlock(hashtextextended('${key}',0));`);
    gate.send('\\q');
    await waitFor('reconciliation commits and releases verifier', () =>
      /reconciliation_decided/u.test(txA.stdout()),
    );
    txA.send('\\q');
    assert.equal(await waitExit(txA), 0, `decision psql exit: ${txA.stderr()}`);
    await waitFor(
      'verify resumes and reports the exact retryable concurrent-state conflict',
      () =>
        txB.stderr().includes('resolution_concurrent_canonical_state_changed') ||
        txB.child.exitCode !== null,
      17000,
    );
    assert.match(
      txB.stderr(),
      /resolution_concurrent_canonical_state_changed/u,
      'changed canonical snapshot aborts the stale resolution attempt with its exact domain signal',
    );
    assertions++;
    assert.match(
      txB.stderr(),
      /40001/u,
      'only the fresh fingerprint mismatch is surfaced as a serialization conflict',
    );
    assertions++;
    console.log(
      `Observed RC-4 conflict: ${txB.stderr().match(/resolution_concurrent_canonical_state_changed[^\n]*/u)?.[0] ?? 'message missing'}; SQLSTATE 40001.`,
    );
    txB.close();
    assert.equal(await waitExit(txB), 3, `verify psql exit: ${txB.stderr()}`);
  } else if (waitTimeout) {
    await waitFor(
      'authenticated verifier reaches its configured finite statement timeout',
      () => txB.stderr().includes('57014') || txB.child.exitCode !== null,
      12000,
    );
    assert.match(
      txB.stderr(),
      /(57014|55P03)/u,
      'finite authenticated database deadline cancels the blocked resolution transaction',
    );
    assertions++;
    assert.match(
      txB.stderr(),
      /(statement|lock) timeout/u,
      'cancellation is the configured finite database deadline, not a deadlock',
    );
    assertions++;
    console.log(
      `Observed RC-4 timeout SQLSTATE ${txB.stderr().match(/\b(57014|55P03)\b/u)?.[1] ?? 'not reported'}; authenticated statement_timeout=8s, lock_timeout=8s.`,
    );
    txB.close();
    assert.equal(await waitExit(txB), 3, `timed-out verify psql exit: ${txB.stderr()}`);
    gate.send(`select pg_advisory_unlock(hashtextextended('${key}',0));`);
    gate.send('\\q');
    await waitFor('reconciliation commits after the verifier deadline', () =>
      /reconciliation_decided/u.test(txA.stdout()),
    );
    txA.send('\\q');
    assert.equal(await waitExit(txA), 0, `decision psql exit: ${txA.stderr()}`);
  } else {
    assert.equal(
      psql(`select pg_cancel_backend(${verifyPid})`),
      't',
      'cancel the observed lock waiter deterministically so rollback can be checked',
    );
    assertions++;
    await waitFor(
      'canceled verify captures SQLSTATE 57014',
      () => txB.stdout().includes('57014'),
      5000,
    );
    assert.match(
      txB.stdout(),
      /57014/u,
      'the lock wait is a query cancellation caught inside a rollback-safe subtransaction',
    );
    assertions++;
    console.log(
      'Observed RC-4 explicit cancellation SQLSTATE 57014; subtransaction rolled back before retry.',
    );
    txB.send('\\q');
    assert.equal(await waitExit(txB), 0, `verify psql exit: ${txB.stderr()}`);
  }
} else {
  await waitFor(
    'late-sale verify completed or reported the blocked statement',
    () => /"state"\s*:/u.test(txB.stdout()) || txB.stderr().length > 0,
    7000,
  );
  assert.match(
    txB.stdout(),
    /"state"\s*:\s*"accepted"/u,
    `resolution command should finish while decision is held; actual stdout=${txB.stdout()} stderr=${txB.stderr()}`,
  );
  assert.ok(
    Date.now() - startedAt < 5000,
    'verify completes without waiting for product/count decision locks',
  );
  assertions++;
  txB.send('\\q');
  assert.equal(await waitExit(txB), 0, `verify psql exit: ${txB.stderr()}`);
}
const beforeDecisionCommit = resolutionSnapshot();
assert.equal(beforeDecisionCommit.resolutionSeq, expectLockBlock ? 0 : 1);
if (expectLockBlock) {
  assert.equal(
    psql(
      `select count(*) from rcss_resolution.resolution_records where shop_id='${shopId}' and subject_operation_id='${subjectId}'`,
    ),
    '0',
    'failed wait leaves no partial append-only resolution record',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.operations where shop_id='${shopId}' and operation_id='${firstEnvelope ? JSON.parse(firstEnvelope).operationId : ''}'`,
    ),
    '0',
    'the aborted command reservation is rolled back for same-envelope retry',
  );
  assertions++;
} else if (!expectLockBlock) {
  assert.equal(
    beforeDecisionCommit.dispositions[0]?.code,
    'count_decision_pending',
    'uncommitted Owner count decision is never observed as proof',
  );
  assert.equal(
    beforeDecisionCommit.dispositions[0]?.tier,
    'unresolved',
    'pending decision cannot verify the physical exposure',
  );
  assertions += 2;
}
assertions++;

if (!(expectLockBlock && (waitThroughCommit || waitTimeout))) {
  gate.send(`select pg_advisory_unlock(hashtextextended('${key}',0));`);
  gate.send('\\q');
  await waitFor('count decision committed after gate release', () =>
    /reconciliation_decided/u.test(txA.stdout()),
  );
  txA.send('\\q');
  assert.equal(await waitExit(txA), 0, `decision psql exit: ${txA.stderr()}`);
}
assert.equal(
  psql(
    `select count(*) from public.stock_reconciliation_decision_lines where shop_id='${shopId}' and id='${decisionLineId}' and decision='approve'`,
  ),
  '1',
);
assertions++;

const expectedNextSequence = expectLockBlock ? 0 : 1;
const secondPayload = {
  subjectKind: 'operation',
  subjectId,
  expectedResolutionSeq: expectedNextSequence,
  reasonCode: 'recheck_after_count_decision',
};
const secondEnvelope = expectLockBlock
  ? firstEnvelope
  : envelope(
      randomUUID(),
      'resolution.verify',
      activeSessionId,
      expectLockBlock ? decisionSequence + 1 : decisionSequence + 2,
      secondPayload,
      resolutionDeviceId,
    );
const after = psql(
  `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); select public.resolution_verify($$${secondEnvelope}$$::jsonb); select public.owner_resolution_subject('${shopId}','operation','${subjectId}')::text; commit;`,
);
const resultLines = after.split(/\r?\n/u).filter((line) => line.startsWith('{'));
const afterSnapshot = JSON.parse(resultLines.at(-1));
assert.equal(afterSnapshot.resolutionSeq, expectedNextSequence + 1);
assert.equal(afterSnapshot.dispositions[0]?.code, 'represented_by_count_adjustment');
assert.equal(afterSnapshot.dispositions[0]?.tier, 'verified');
assert.equal(afterSnapshot.dispositions[0]?.proofDecisionLineId, decisionLineId);
assertions += 4;

psql(
  'drop trigger if exists zz_sprint_13_3_test_count_decision_barrier on public.stock_reconciliation_decisions; drop function if exists public.sprint_13_3_test_count_decision_barrier();',
);
console.log(`RC-4 count-decision/verify race passed (${assertions} assertions).`);
