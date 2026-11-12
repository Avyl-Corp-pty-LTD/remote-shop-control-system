import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// Deliberately pinned to the disposable certification cluster. Never redirect
// this test to an arbitrary local, shared, hosted, or production database.
const container = 'luna-s3a-c1c7-clean-20261101';
const database = 'luna_s3a_c1c7_clean_s3b_20261101';
const clusterId = '7703143300956938276';
const timeoutMs = 90_000;
const lockWaitMs = 20_000;
let runNumber = 0;
const activeClients = new Set();
process.on('exit', () => {
  for (const child of activeClients) child.kill('SIGTERM');
});

function client(applicationName) {
  const child = spawn(
    'docker',
    [
      'exec',
      '-i',
      '-e',
      `PGAPPNAME=${applicationName}`,
      container,
      'psql',
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      database,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  activeClients.add(child);
  child.once('close', () => activeClients.delete(child));
  let stdout = '';
  let stderr = '';
  const done = new Promise((resolve) =>
    child.once('close', (code, signal) => resolve({ code, signal })),
  );
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk;
  });
  return {
    child,
    done,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
  };
}

function writeSql(connection, sql) {
  connection.child.stdin.write(`${sql}\n`);
}

async function run(sql, app = `s3b-concurrency-${++runNumber}`) {
  const c = client(app);
  writeSql(c, sql);
  c.child.stdin.end();
  const exit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      c.child.kill('SIGKILL');
      reject(new Error(`psql timed out: ${app}`));
    }, timeoutMs);
    c.child.on('error', reject);
    c.done.then(({ code }) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  assert.equal(exit, 0, `${app}: ${c.stderr}\n${c.stdout}`);
  return c.stdout.trim();
}

const preflight = await run(`
select current_database() || '|' || (select system_identifier::text from pg_catalog.pg_control_system())
  || '|' || current_setting('server_version_num') || '|' ||
  rcss_resolution.writer_membership_shape('rcss_resolution_writer'::regrole::oid)::text || '|' ||
  rcss_resolution.resolution_boundary_intact()::text;
`);
assert.equal(
  preflight,
  `${database}|${clusterId}|170011|true|true`,
  'isolated target and capability identity',
);
console.log('preflight PASS');

const owner = randomUUID();
const worker = randomUUID();
const fixtures = [0, 1].map(() => ({
  shop: randomUUID(),
  session: randomUUID(),
  deviceOwner: randomUUID(),
  deviceWorker: randomUUID(),
}));
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;

let setup = `
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 (${q(owner)},'authenticated','authenticated',${q(`s3b-owner-${owner}@example.test`)},'',now(),'{}','{}'),
 (${q(worker)},'authenticated','authenticated',${q(`s3b-worker-${worker}@example.test`)},'',now(),'{}','{}');
`;
for (const [index, f] of fixtures.entries()) {
  setup += `
insert into public.shops(id,name) values (${q(f.shop)},${q(`S3B lock proof ${index} ${f.shop}`)});
insert into public.shop_memberships(id,shop_id,user_id,role) values
 (${q(randomUUID())},${q(f.shop)},${q(owner)},'owner'),
 (${q(randomUUID())},${q(f.shop)},${q(worker)},'worker');
insert into public.devices(shop_id,id,first_seen_by) values
 (${q(f.shop)},${q(f.deviceOwner)},${q(owner)}),
 (${q(f.shop)},${q(f.deviceWorker)},${q(worker)});
`;
}
await run(setup);
console.log('synthetic fixture rows created');

const firstMembership = await run(
  `select id from public.shop_memberships where shop_id=${q(fixtures[0].shop)} and user_id=${q(owner)} and revoked_at is null;`,
);
const firstWorkerMembership = await run(
  `select id from public.shop_memberships where shop_id=${q(fixtures[0].shop)} and user_id=${q(worker)} and revoked_at is null;`,
);
const secondMembership = await run(
  `select id from public.shop_memberships where shop_id=${q(fixtures[1].shop)} and user_id=${q(owner)} and revoked_at is null;`,
);
const secondWorkerMembership = await run(
  `select id from public.shop_memberships where shop_id=${q(fixtures[1].shop)} and user_id=${q(worker)} and revoked_at is null;`,
);

async function activateFixture(f, index) {
  const roleSetup = `
set role authenticated;
select set_config('request.jwt.claim.sub',${q(owner)},false);
select set_config('request.jwt.claims',${q(JSON.stringify({ sub: owner, role: 'authenticated', aud: 'authenticated' }))},false);
select public.open_shop_session(${q(f.session)},${q(f.shop)});
select public.record_opening_cash_float(${q(f.shop)},${q(randomUUID())},${q(f.session)},'10000');
select public.activate_shop_session(${q(f.session)});
reset role;
set role service_role;
select set_config('request.jwt.claims','{"role":"service_role","iss":"supabase"}',false);
select public.enable_closing_regime_activation('s3b-owner-expense-close-concurrency',${q(owner)});
select public.activate_stock_count_regime(${q(f.shop)},${q(owner)});
reset role;
`;
  await run(roleSetup, `s3b-fixture-activate-${index}`);
}
await activateFixture(fixtures[0], 0);
await activateFixture(fixtures[1], 1);
console.log('canonical sessions active with stock regime');

function ownerExpenseSql(f, membership, opId, device, seq) {
  const envelope = {
    envelopeVersion: 1,
    operationId: opId,
    operationType: 'expense.record',
    payloadVersion: 1,
    shopId: f.shop,
    actorId: owner,
    actorMembershipId: membership,
    deviceId: device,
    localSequence: seq,
    shopSessionId: f.session,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      expenseId: randomUUID(),
      categoryCode: 'rent',
      description: 'Concurrency proof rent',
      amountCents: '2500',
      paymentSource: 'non_till',
    },
  };
  return `set role authenticated;
select set_config('request.jwt.claim.sub',${q(owner)},false);
select set_config('request.jwt.claims',${q(JSON.stringify({ sub: owner, role: 'authenticated', aud: 'authenticated' }))},false);
select public.owner_record_operating_expense_v1(${q(JSON.stringify(envelope))}::jsonb);`;
}

function startHeld(app, sql, marker) {
  const c = client(app);
  writeSql(c, `begin;\n${sql}\nselect ${q(marker)};`);
  return c;
}

async function waitForMarker(c, marker) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (c.stdout.includes(marker)) return;
    if (c.child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`did not reach ${marker}: ${c.stderr}\n${c.stdout}`);
}

async function waitForLock(app) {
  const state =
    await run(`create function pg_temp.wait_for_test_lock(target_app text, bound_ms integer)
returns text language plpgsql as $function$
declare until_at timestamptz := clock_timestamp() + make_interval(secs => bound_ms::numeric / 1000); observed text;
begin
  loop
    select coalesce(wait_event_type,'') || '|' || coalesce(wait_event,'') into observed
      from pg_stat_activity where application_name=target_app;
    if observed like 'Lock|%' then return observed; end if;
    if clock_timestamp() >= until_at then raise exception 'test_lock_wait_timeout:%',target_app; end if;
    perform pg_sleep(0.1);
  end loop;
end
$function$;
select pg_temp.wait_for_test_lock(${q(app)},${lockWaitMs});`);
  return state.trim();
}

function finishHeld(c) {
  c.child.stdin.write('commit;\\q\n');
  c.child.stdin.end();
}

// A. Close owns the session row lock. A concurrent expense blocks, then rejects
// once the completed canonical close commits.
const a = fixtures[0];
const attempt = randomUUID();
const aCashCountId = randomUUID();
const closeFirst = startHeld(
  's3b-close-first',
  `
set local role authenticated;
select set_config('request.jwt.claim.sub',${q(owner)},true);
select set_config('request.jwt.claims',${q(JSON.stringify({ sub: owner, role: 'authenticated', aud: 'authenticated' }))},true);
select public.begin_shop_closing_v2(${q(a.session)},3);
select set_config('request.jwt.claim.sub',${q(worker)},true);
select set_config('request.jwt.claims',${q(JSON.stringify({ sub: worker, role: 'authenticated', aud: 'authenticated' }))},true);
select public.stock_count_submit(jsonb_build_object('envelopeVersion',1,'operationId',${q(randomUUID())}::uuid,
 'operationType','stock.count_submit','payloadVersion',1,'shopId',${q(a.shop)}::uuid,'actorId',${q(worker)}::uuid,
 'actorMembershipId',${q(firstWorkerMembership)}::uuid,'deviceId',${q(a.deviceWorker)}::uuid,'localSequence',1,
 'shopSessionId',${q(a.session)}::uuid,'clientCreatedAt',clock_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
 'payload',jsonb_build_object('countId',${q(randomUUID())}::uuid,'closingAttemptSeq',(public.list_count_scope(${q(a.shop)}::uuid,${q(a.session)}::uuid)->'blindContext'->>'closingAttemptSeq')::integer,
 'blindContext',public.list_count_scope(${q(a.shop)}::uuid,${q(a.session)}::uuid)->'blindContext','localUnsyncedPhysicalCount',0,'lines','[]'::jsonb)));
select public.cash_count(jsonb_build_object('envelopeVersion',1,'operationId',${q(randomUUID())}::uuid,
 'operationType','cash.count','payloadVersion',2,'shopId',${q(a.shop)}::uuid,'actorId',${q(worker)}::uuid,
 'actorMembershipId',${q(firstWorkerMembership)}::uuid,'deviceId',${q(a.deviceWorker)}::uuid,'localSequence',2,
 'shopSessionId',${q(a.session)}::uuid,'clientCreatedAt',clock_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
 'payload',jsonb_build_object('countId',${q(aCashCountId)}::uuid,'countedCents','10000','blindContext',public.get_cash_count_context(${q(a.shop)}::uuid,${q(a.session)}::uuid),
 'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))));
select set_config('request.jwt.claim.sub',${q(owner)},true);
select set_config('request.jwt.claims',${q(JSON.stringify({ sub: owner, role: 'authenticated', aud: 'authenticated' }))},true);
select public.close_shop_session_v2(${q(a.session)}::uuid,(select max(seq)::integer from public.shop_session_state_history where session_id=${q(a.session)}::uuid and to_state='closing'),${q(attempt)}::uuid,
 jsonb_build_object('countId',${q(aCashCountId)}::uuid));
`,
  'A_CLOSED_HELD',
);
await waitForMarker(closeFirst, 'A_CLOSED_HELD');
console.log('close-first normal close held');

const expenseAApp = 's3b-expense-after-close';
const expenseA = client(expenseAApp);
writeSql(expenseA, ownerExpenseSql(a, firstMembership, randomUUID(), a.deviceOwner, 4));
const expenseAWait = waitForLock(expenseAApp);
const closeFirstWait = await expenseAWait;
console.log(`expense-after-close lock observed: ${closeFirstWait}`);
finishHeld(closeFirst);
expenseA.child.stdin.end();
const expenseAExit = (await expenseA.done).code;
assert.equal(expenseAExit, 0, `post-close expense RPC transport failed: ${expenseA.stderr}`);
assert.match(
  expenseA.stdout,
  /session_not_active|session_closed|session_not_open/,
  'closed session rejects expense',
);
assert.match(closeFirstWait, /^Lock\|/, 'expense waited on session serialization lock');
const closeFirstCounts = await run(
  `select (select count(*) from public.expenses where shop_id=${q(a.shop)}),(select count(*) from public.shop_session_closes where session_id=${q(a.session)});`,
);
assert.equal(closeFirstCounts, '0|1', 'close-first produced no expense fact');

// B. Expense owns the session row lock. Closing blocks until the accepted
// non-till expense commits, then closes with unchanged physical cash evidence.
const b = fixtures[1];
const expenseId = randomUUID();
const bCashCountId = randomUUID();
const expenseFirst = startHeld(
  's3b-expense-first',
  ownerExpenseSql(b, secondMembership, expenseId, b.deviceOwner, 8),
  'B_EXPENSE_HELD',
);
await waitForMarker(expenseFirst, 'B_EXPENSE_HELD');
assert.match(
  expenseFirst.stdout,
  /expense_recorded/,
  'canonical Owner expense accepted before close',
);
console.log('expense-first operation accepted and held');
const closeBApp = 's3b-close-after-expense';
const closeB = client(closeBApp);
writeSql(
  closeB,
  `begin;\nset local role authenticated;\nselect set_config('request.jwt.claim.sub',${q(owner)},true);\nselect set_config('request.jwt.claims',${q(JSON.stringify({ sub: owner, role: 'authenticated', aud: 'authenticated' }))},true);\nselect public.begin_shop_closing_v2(${q(b.session)},3);\nselect 'B_CLOSING_BEGUN';`,
);
const closeBWait = await waitForLock(closeBApp);
assert.match(closeBWait, /^Lock\|/, 'closing waited on the Owner expense session lock');
console.log(`close-after-expense lock observed: ${closeBWait}`);
finishHeld(expenseFirst);
await waitForMarker(closeB, 'B_CLOSING_BEGUN');
writeSql(
  closeB,
  `
select set_config('request.jwt.claim.sub',${q(worker)},true);
select set_config('request.jwt.claims',${q(JSON.stringify({ sub: worker, role: 'authenticated', aud: 'authenticated' }))},true);
select public.stock_count_submit(jsonb_build_object('envelopeVersion',1,'operationId',${q(randomUUID())}::uuid,
 'operationType','stock.count_submit','payloadVersion',1,'shopId',${q(b.shop)}::uuid,'actorId',${q(worker)}::uuid,
 'actorMembershipId',${q(secondWorkerMembership)}::uuid,'deviceId',${q(b.deviceWorker)}::uuid,'localSequence',1,
 'shopSessionId',${q(b.session)}::uuid,'clientCreatedAt',clock_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
 'payload',jsonb_build_object('countId',${q(randomUUID())}::uuid,'closingAttemptSeq',(public.list_count_scope(${q(b.shop)}::uuid,${q(b.session)}::uuid)->'blindContext'->>'closingAttemptSeq')::integer,
 'blindContext',public.list_count_scope(${q(b.shop)}::uuid,${q(b.session)}::uuid)->'blindContext','localUnsyncedPhysicalCount',0,'lines','[]'::jsonb)));
select public.cash_count(jsonb_build_object('envelopeVersion',1,'operationId',${q(randomUUID())}::uuid,
 'operationType','cash.count','payloadVersion',2,'shopId',${q(b.shop)}::uuid,'actorId',${q(worker)}::uuid,
 'actorMembershipId',${q(secondWorkerMembership)}::uuid,'deviceId',${q(b.deviceWorker)}::uuid,'localSequence',2,
 'shopSessionId',${q(b.session)}::uuid,'clientCreatedAt',clock_timestamp(),'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
 'payload',jsonb_build_object('countId',${q(bCashCountId)}::uuid,'countedCents','10000','blindContext',public.get_cash_count_context(${q(b.shop)}::uuid,${q(b.session)}::uuid),
 'localPhysicalOperationAttestation',jsonb_build_object('queued',0,'leased',0,'awaitingDependencies',0,'needsAttention',0,'rejected',0,'localRecovery',0))));
select set_config('request.jwt.claim.sub',${q(owner)},true);
select set_config('request.jwt.claims',${q(JSON.stringify({ sub: owner, role: 'authenticated', aud: 'authenticated' }))},true);
select public.close_shop_session_v2(${q(b.session)}::uuid,(select max(seq)::integer from public.shop_session_state_history where session_id=${q(b.session)}::uuid and to_state='closing'),${q(randomUUID())}::uuid,
 jsonb_build_object('countId',${q(bCashCountId)}::uuid));
commit;
select 'B_CLOSED';
`,
);
closeB.child.stdin.end();
await waitForMarker(closeB, 'B_CLOSED');
const closeBExit = (await closeB.done).code;
assert.equal(closeBExit, 0, `close after expense failed: ${closeB.stderr}\n${closeB.stdout}`);
const final = await run(
  `select s.state||'|'||c.mode||'|'||c.cash_status||'|'||e.shop_session_id::text||'|'||cc.counted_cents::text||'|'||cc.variance_cents::text||'|'||(select count(*) from public.cash_movements where shop_id=${q(b.shop)})::text from public.shop_sessions s join public.shop_session_closes c on c.session_id=s.id join public.expenses e on e.shop_id=s.shop_id join public.cash_counts cc on cc.shop_id=s.shop_id and cc.shop_session_id=s.id where s.id=${q(b.session)}::uuid and e.operation_id=${q(expenseId)}::uuid and cc.id=${q(bCashCountId)}::uuid;`,
);
assert.equal(
  final,
  `closed|normal|satisfied|${b.session}|10000|0|0`,
  'expense-first closes cleanly; count/variance/movements stay unchanged',
);
console.log(
  JSON.stringify(
    {
      status: 'PASS',
      preflight,
      closeFirstWait,
      closeFirstCounts,
      closeFirstResult: expenseA.stdout.trim(),
      expenseFirstLockWait: closeBWait,
      expenseFirstResult: expenseFirst.stdout.trim(),
      closeAfterExpense: final,
    },
    null,
    2,
  ),
);
