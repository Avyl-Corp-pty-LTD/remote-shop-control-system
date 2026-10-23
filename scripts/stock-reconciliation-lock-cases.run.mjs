import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

const { dbUrl: databaseUrl } = requireDisposableSupabase(disposableConfigFromEnvironment());
const mode = process.env.RCSS_LOCK_CASE ?? 'A';
assert.ok(['A', 'B_BLOCKED', 'B_FIRST'].includes(mode));
const shopId = '13331000-0000-4000-8000-000000000005';
const ownerId = '13330000-0000-4000-8000-000000000005';
const membershipId = '13332000-0000-4000-8000-000000000005';
const deviceA = '13333000-0000-4000-8000-000000000005';
const deviceB = '13333000-0000-4000-8000-000000000006';
const countSessionId = '13336000-0000-4000-8000-000000000005';
const activeSessionId = '13336000-0000-4000-8000-000000000006';
const countId = '13338000-0000-4000-8000-000000000007';
const productId = '13334000-0000-4000-8000-000000000005';
const claims = JSON.stringify({ sub: ownerId, role: 'authenticated', aud: 'authenticated' });
const key = `RCSS133-${mode}-${process.pid}-${Date.now()}`;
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
  throw new Error(`Concurrency barrier not reached: ${name}`);
}
function blockedBy(pid, blockerPid) {
  return (
    psql(
      `select wait_event_type='Lock' and ${blockerPid}=any(pg_blocking_pids(pid)) from pg_stat_activity where pid=${pid}`,
    ) === 't'
  );
}
function envelope(
  operationId,
  operationType,
  sessionId,
  localSequence,
  payload,
  payloadVersion = 1,
  actorDevice = deviceA,
) {
  return JSON.stringify({
    envelopeVersion: 1,
    operationId,
    operationType,
    payloadVersion,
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
function decisionEnvelope(opId, decisionId, lineId, sequence, actorDevice) {
  const difference = psql(
    `select (difference*1000)::bigint from public.stock_count_lines where shop_id='${shopId}' and count_id='${countId}' and product_id='${productId}'`,
  );
  return envelope(
    opId,
    'stock.reconciliation_decide',
    countSessionId,
    sequence,
    {
      decisionId,
      countId,
      lines: [
        {
          decisionLineId: lineId,
          countLineProductId: productId,
          decision: 'approve',
          seenDifferenceThousandths: difference,
          reasonCode: 'count_confirmed',
        },
      ],
    },
    1,
    actorDevice,
  );
}
function saleEnvelope(opId, saleId, lineId, paymentId, sequence) {
  return envelope(
    opId,
    'sale.create',
    activeSessionId,
    sequence,
    {
      saleId,
      payments: [{ paymentId, method: 'card', amountCents: '100', terminalApproved: true }],
      lines: [
        {
          lineId,
          productId,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId: '13335000-0000-4000-8000-000000000005',
          expectedLineTotalCents: '100',
        },
      ],
    },
    2,
    deviceA,
  );
}
async function awaitExit(client, expectedCode = 0) {
  if (client.child.exitCode !== null) {
    assert.equal(
      client.child.exitCode,
      expectedCode,
      `psql exit; stdout=${client.stdout()} stderr=${client.stderr()}`,
    );
    return;
  }
  await new Promise((resolve, reject) =>
    client.child.once('exit', (code) =>
      code === expectedCode
        ? resolve()
        : reject(
            new Error(`psql exit ${code}; stdout=${client.stdout()} stderr=${client.stderr()}`),
          ),
    ),
  );
}

const baseline = psql(`select current_setting('server_version_num')::int/10000=17
  and (select count(*) from supabase_migrations.schema_migrations)=111
  and rcss_resolution.resolution_boundary_intact()
  and exists(select 1 from public.stock_counts where shop_id='${shopId}' and id='${countId}')`);
assert.equal(baseline, 't', 'verified disposable RCSS and actual canonical count fixture');
assertions++;
assert.equal(
  psql(`select position('for update' in lower(pg_get_functiondef('public.stock_reconciliation_decide(jsonb)'::regprocedure)))>0
  and position('for no key update' in lower(pg_get_functiondef('public.stock_reconciliation_decide(jsonb)'::regprocedure)))=0`),
  't',
  'installed writer preserves Sprint 11 FOR UPDATE',
);
assertions++;

psql(`create or replace function public.sprint_13_3_test_reconciliation_barrier() returns trigger
language plpgsql security invoker set search_path='' as $f$
begin
 if current_setting('avyl.test_reconciliation_barrier',true)='hold' then
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(current_setting('avyl.test_reconciliation_barrier_key',true),0));
 end if;
 return new;
end $f$;
revoke all on function public.sprint_13_3_test_reconciliation_barrier() from public,anon,authenticated,service_role;
drop trigger if exists zz_sprint_13_3_test_reconciliation_barrier on public.stock_reconciliation_decisions;
create trigger zz_sprint_13_3_test_reconciliation_barrier after insert on public.stock_reconciliation_decisions
for each row execute function public.sprint_13_3_test_reconciliation_barrier();`);

async function heldDecision(opId, decisionId, lineId, seq, deviceId) {
  const gate = start(`RCSS133-GATE-${key}`);
  gate.send(
    `select 'GATE_PID='||pg_backend_pid(); select pg_advisory_lock(hashtextextended('${key}',0)); select 'GATE_READY';`,
  );
  await waitFor('gate acquired', () => gate.stdout().includes('GATE_READY'));
  const gatePid = Number(gate.stdout().match(/GATE_PID=(\d+)/u)?.[1]);
  const tx = start(`RCSS133-DECISION-${key}`);
  const env = decisionEnvelope(opId, decisionId, lineId, seq, deviceId);
  tx.send(
    `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); select set_config('avyl.test_reconciliation_barrier','hold',true); select set_config('avyl.test_reconciliation_barrier_key','${key}',true); select 'DECISION_PID='||pg_backend_pid(); select public.stock_reconciliation_decide($$${env}$$::jsonb); commit;`,
  );
  await waitFor('decision command reached transaction', () =>
    tx.stdout().includes('DECISION_PID='),
  );
  const pid = Number(tx.stdout().match(/DECISION_PID=(\d+)/u)?.[1]);
  await waitFor('decision inserted uncommitted header while locks are held', () =>
    blockedBy(pid, gatePid),
  );
  return { gate, gatePid, tx, pid, envelope: env };
}
async function releaseGate(gate) {
  gate.send(`select pg_advisory_unlock(hashtextextended('${key}',0));`);
  gate.close();
}

if (mode === 'A') {
  const opA = randomUUID();
  const decisionA = randomUUID();
  const lineA = randomUUID();
  const first = await heldDecision(opA, decisionA, lineA, 20, deviceA);
  const opB = randomUUID();
  const decisionB = randomUUID();
  const lineB = randomUUID();
  const envB = decisionEnvelope(opB, decisionB, lineB, 21, deviceB);
  const txB = start(`RCSS133-OVERLAP-${key}`);
  txB.send(
    `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); select 'OVERLAP_PID='||pg_backend_pid(); select public.stock_reconciliation_decide($$${envB}$$::jsonb); commit;`,
  );
  await waitFor('overlapping legitimate command started', () =>
    txB.stdout().includes('OVERLAP_PID='),
  );
  const pidB = Number(txB.stdout().match(/OVERLAP_PID=(\d+)/u)?.[1]);
  await waitFor('second reconciliation waits on the same session row held by first', () =>
    blockedBy(pidB, first.pid),
  );
  assert.equal(
    blockedBy(pidB, first.pid),
    true,
    'overlapping decision has observed PostgreSQL row-lock wait',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.stock_reconciliation_decisions where shop_id='${shopId}' and id='${decisionA}'`,
    ),
    '0',
    'uncommitted first decision remains invisible',
  );
  assertions++;
  assert.equal(
    psql(`select pg_cancel_backend(${first.pid})`),
    't',
    'cancel first decision while it is blocked at explicit test barrier',
  );
  assertions++;
  await waitFor(
    'first transaction canceled and rolled back',
    () => first.tx.child.exitCode !== null || first.tx.stderr().includes('canceling statement'),
  );
  assert.match(
    first.tx.stderr(),
    /canceling statement due to user request/u,
    'first command reports query cancellation, not a committed partial decision',
  );
  assertions++;
  first.tx.close();
  await awaitExit(first.tx, 3);
  await waitFor(
    'second transaction retries after rollback and commits',
    () => txB.stdout().includes('reconciliation_decided'),
    10000,
  );
  txB.close();
  await awaitExit(txB);
  assert.equal(
    psql(
      `select count(*) from public.stock_reconciliation_decisions where shop_id='${shopId}' and count_id='${countId}'`,
    ),
    '1',
    'exactly one decision commits after retry',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.stock_reconciliation_decision_lines where shop_id='${shopId}' and count_id='${countId}' and product_id='${productId}' and decision='approve' and approved_delta=1`,
    ),
    '1',
    'one approved count outcome for overlapping line',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.inventory_movements where shop_id='${shopId}' and product_id='${productId}' and movement_type='count_adjustment'`,
    ),
    '1',
    'one and only one canonical count adjustment',
  );
  assertions++;
  assert.equal(
    psql(
      `select (sum(quantity_delta)*1000)::bigint from public.inventory_movements where shop_id='${shopId}' and product_id='${productId}'`,
    ),
    '5000',
    'opening stock, prior sale and adjustment conserve the counted quantity',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.operations where shop_id='${shopId}' and operation_id in ('${opA}','${opB}') and state='accepted'`,
    ),
    '1',
    'only one overlapping decision is accepted after the first transaction rolls back',
  );
  assertions++;
  const retryA = psql(
    `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); select public.stock_reconciliation_decide($$${first.envelope}$$::jsonb); commit;`,
  );
  assert.match(
    retryA,
    /line_already_decided/u,
    'same-envelope retry after a competing decision fails with the canonical already-decided outcome',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.inventory_movements where shop_id='${shopId}' and product_id='${productId}' and movement_type='count_adjustment'`,
    ),
    '1',
    'retry does not duplicate the accepted adjustment',
  );
  assertions++;
  await releaseGate(first.gate);
  console.log(
    `Case A overlapping reconciliation passed (${assertions} assertions); one observed row-lock wait, one rollback, one accepted decision, and a same-envelope retry rejected without duplicate adjustment.`,
  );
} else if (mode === 'B_BLOCKED') {
  const opId = randomUUID();
  const decisionId = randomUUID();
  const decisionLineId = randomUUID();
  const held = await heldDecision(opId, decisionId, decisionLineId, 30, deviceB);
  const saleOp = randomUUID();
  const saleId = randomUUID();
  const saleLine = randomUUID();
  const paymentId = randomUUID();
  const sale = saleEnvelope(saleOp, saleId, saleLine, paymentId, 30);
  const saleTx = start(`RCSS133-LATE-SALE-${key}`);
  saleTx.send(
    `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); set local role authenticated; select 'SALE_PID='||pg_backend_pid(); select public.create_sale($$${sale}$$::jsonb); commit;`,
  );
  await waitFor('real v2 sale command started', () => saleTx.stdout().includes('SALE_PID='));
  const salePid = Number(saleTx.stdout().match(/SALE_PID=(\d+)/u)?.[1]);
  await waitFor('sale is blocked on overlapping product held FOR UPDATE', () =>
    blockedBy(salePid, held.pid),
  );
  assert.equal(
    blockedBy(salePid, held.pid),
    true,
    'valid sale reaches and waits on reconciliation product row lock',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.sales where shop_id='${shopId}' and operation_id='${saleOp}'`,
    ),
    '0',
    'sale facts are not visible before lock release',
  );
  assertions++;
  assert.equal(
    psql(`select pg_cancel_backend(${salePid})`),
    't',
    'cancel the sale waiter at the observed lock barrier',
  );
  assertions++;
  await waitFor(
    'canceled sale transaction has rolled back',
    () =>
      saleTx.stderr().includes('canceling statement due to user request') ||
      saleTx.child.exitCode !== null,
  );
  assert.match(
    saleTx.stderr(),
    /canceling statement due to user request/u,
    'canceled sale exits through query cancellation',
  );
  assertions++;
  saleTx.close();
  await awaitExit(saleTx, 3);
  assert.equal(
    psql(
      `select count(*) from public.operations where shop_id='${shopId}' and operation_id='${saleOp}'`,
    ),
    '0',
    'sale command reservation rolls back with its canceled transaction',
  );
  assertions++;
  await releaseGate(held.gate);
  await waitFor('reconciliation commits before sale can continue', () =>
    held.tx.stdout().includes('reconciliation_decided'),
  );
  held.tx.close();
  await awaitExit(held.tx);
  const retryResult = psql(
    `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); set local role authenticated; select public.create_sale($$${sale}$$::jsonb); commit;`,
  );
  assert.match(
    retryResult,
    /"state"\s*:\s*"accepted"/u,
    'same sale envelope retries successfully against committed count state',
  );
  assertions++;
  assert.match(
    retryResult,
    /"state"\s*:\s*"accepted"/u,
    'business-valid card sale posts after wait and same-envelope retry',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.sales where shop_id='${shopId}' and id='${saleId}' and operation_id='${saleOp}'`,
    ),
    '1',
    'one canonical sale was actually created',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.sale_payments where shop_id='${shopId}' and id='${paymentId}' and method='card' and amount_cents=100 and terminal_approved`,
    ),
    '1',
    'sale has its required approved card allocation',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.inventory_movements where shop_id='${shopId}' and operation_id='${saleOp}' and movement_type='sale' and quantity_delta=-1`,
    ),
    '1',
    'sale creates exactly one inventory deduction',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.inventory_movements where shop_id='${shopId}' and product_id='${productId}' and movement_type='count_adjustment'`,
    ),
    '1',
    'reconciliation creates exactly one adjustment',
  );
  assertions++;
  assert.equal(
    psql(
      `select (sum(quantity_delta)*1000)::bigint from public.inventory_movements where shop_id='${shopId}' and product_id='${productId}'`,
    ),
    '4000',
    'count adjustment and later sale movements conserve resulting inventory',
  );
  assertions++;
  assert.equal(
    psql(
      `select (select session_ordinal from public.shop_sessions where shop_id='${shopId}' and id='${activeSessionId}')>(select session_ordinal from public.shop_sessions where shop_id='${shopId}' and id='${countSessionId}')`,
    ),
    't',
    'sale belongs to a later canonical shop session than the count',
  );
  assertions++;
  assert.equal(
    psql(
      `select client_created_at<received_at from public.operations where shop_id='${shopId}' and operation_id='${saleOp}'`,
    ),
    't',
    'sale was submitted late relative to its offline client-created timestamp',
  );
  assertions++;
  assert.equal(
    psql(
      `select code from rcss_resolution.resolution_goods_count_disposition('${shopId}','${saleOp}','${productId}')`,
    ),
    'no_later_count',
    'earlier count is not accepted as proof or resolution of the later-session sale',
  );
  assertions++;
  console.log(
    `Case B blocked-sale branch passed (${assertions} assertions); canceled sale rolled back, then the same valid card sale envelope posted exactly once after the reconciliation lock released.`,
  );
} else {
  const saleOp = randomUUID();
  const saleId = randomUUID();
  const saleLine = randomUUID();
  const paymentId = randomUUID();
  const sale = saleEnvelope(saleOp, saleId, saleLine, paymentId, 40);
  const posted = psql(
    `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); set local role authenticated; select public.create_sale($$${sale}$$::jsonb); commit;`,
  );
  assert.match(
    posted,
    /"state"\s*:\s*"accepted"/u,
    'late sale first reaches canonical accepted state',
  );
  assertions++;
  const opId = randomUUID();
  const decisionId = randomUUID();
  const decisionLineId = randomUUID();
  const dec = decisionEnvelope(opId, decisionId, decisionLineId, 41, deviceB);
  const decided = psql(
    `begin; select set_config('request.jwt.claim.sub','${ownerId}',true); select set_config('request.jwt.claims','${claims}',true); select public.stock_reconciliation_decide($$${dec}$$::jsonb); commit;`,
  );
  assert.match(
    decided,
    /reconciliation_decided/u,
    'count decision proceeds against its earlier session after later-session sale',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.sales where shop_id='${shopId}' and id='${saleId}' and operation_id='${saleOp}'`,
    ),
    '1',
    'sale-first ordering has one canonical sale',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.inventory_movements where shop_id='${shopId}' and operation_id='${saleOp}' and movement_type='sale' and quantity_delta=-1`,
    ),
    '1',
    'sale-first ordering has one stock deduction',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.inventory_movements where shop_id='${shopId}' and operation_id='${opId}' and movement_type='count_adjustment' and quantity_delta=1`,
    ),
    '1',
    'earlier count adjustment remains tied only to its canonical count decision',
  );
  assertions++;
  assert.equal(
    psql(
      `select (sum(quantity_delta)*1000)::bigint from public.inventory_movements where shop_id='${shopId}' and product_id='${productId}'`,
    ),
    '4000',
    'sale-first and count-first inventory net effects agree',
  );
  assertions++;
  assert.equal(
    psql(
      `select count(*) from public.stock_reconciliation_decision_lines dl join public.stock_counts c on c.shop_id=dl.shop_id and c.id=dl.count_id where dl.shop_id='${shopId}' and dl.count_id='${countId}' and c.shop_count_ordinal<(select session_ordinal from public.shop_sessions where shop_id='${shopId}' and id='${activeSessionId}')`,
    ),
    '1',
    'the older count does not claim to prove the later-session sale',
  );
  assertions++;
  assert.equal(
    psql(
      `select client_created_at<received_at from public.operations where shop_id='${shopId}' and operation_id='${saleOp}'`,
    ),
    't',
    'sale-first operation is late relative to its offline timestamp',
  );
  assertions++;
  assert.equal(
    psql(
      `select code from rcss_resolution.resolution_goods_count_disposition('${shopId}','${saleOp}','${productId}')`,
    ),
    'no_later_count',
    'older count cannot close or prove the later-session sale',
  );
  assertions++;
  console.log(
    `Case B sale-first ordering passed (${assertions} assertions); accepted sale and earlier count remain distinct canonical facts.`,
  );
}

psql(
  'drop trigger if exists zz_sprint_13_3_test_reconciliation_barrier on public.stock_reconciliation_decisions; drop function if exists public.sprint_13_3_test_reconciliation_barrier();',
);
