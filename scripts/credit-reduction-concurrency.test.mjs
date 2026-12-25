// Commits synthetic local fixtures on purpose: independent connections must see the same
// canonical facts and contend on the real customer advisory lock, which a rollback-only
// fixture cannot provide. Each run rebinds fixture UUIDs from a fresh run ID, so committed
// rows from earlier runs never collide. The rows persist until the canonical local reset
// (`pnpm supabase:reset`). See docs/decisions/SPRINT_13_REFUNDS_CORRECTIONS_EVIDENCE_DECISIONS.md §28.15.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const root = resolve(import.meta.dirname, '..');
const env = localSupabaseEnvironment();
const dbUrl = env.DB_URL;
const parsed = new URL(dbUrl);
assert.ok(
  ['127.0.0.1', 'localhost'].includes(parsed.hostname) &&
    parsed.port === (env.E2E_TARGET_KIND === 'internal' ? env.E2E_DB_PORT : '54442'),
);
const fixtureIds = new Map();
const fixtureRunId = randomUUID();
function rebindFixtureIds(sql) {
  return sql.replace(/442[0-9a-f]{5}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => {
    if (!fixtureIds.has(id)) fixtureIds.set(id, randomUUID());
    return fixtureIds.get(id);
  });
}

const shop = rebindFixtureIds('44210000-0000-4000-8000-000000000001');
const customer = rebindFixtureIds('44240000-0000-4000-8000-000000000001');
const sale = rebindFixtureIds('44290000-0000-4000-8000-000000000001');
const reductionFunction = 'private.guard_credit_obligation_reduction()';
const query = (statement) =>
  execFileSync(
    'psql',
    [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', rebindFixtureIds(statement)],
    {
      encoding: 'utf8',
    },
  ).trim();

async function waitFor(predicate, label) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function connection() {
  const process = spawn('psql', [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  process.stdout.setEncoding('utf8');
  process.stderr.setEncoding('utf8');
  process.stdout.on('data', (part) => {
    output += part;
  });
  process.stderr.on('data', (part) => {
    errors += part;
  });
  return {
    send(statement) {
      process.stdin.write(`${rebindFixtureIds(statement)}\n`);
    },
    async marker(name) {
      await waitFor(() => output.includes(`${name}:`) || errors.length > 0, `${name}: ${errors}`);
      assert.equal(errors, '', errors);
      return output.match(new RegExp(`${name}:([^\\r\\n]+)`))?.[1];
    },
    get errors() {
      return errors;
    },
    get output() {
      return output;
    },
    close() {
      process.stdin.end();
      process.kill('SIGTERM');
    },
  };
}

function repaymentSql(suffix, amount = 1000) {
  const op = `44280000-0000-4000-8000-${suffix}`;
  const rep = `442c0000-0000-4000-8000-${suffix}`;
  return `
    select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000001',true);
    select public.record_credit_repayment(jsonb_build_object(
      'envelopeVersion',1,'operationId','${op}','operationType','credit.repayment.record','payloadVersion',1,
      'shopId','${shop}','actorId','44200000-0000-4000-8000-000000000001',
      'actorMembershipId',(select id from public.shop_memberships where shop_id='${shop}'
        and user_id='44200000-0000-4000-8000-000000000001'),
      'deviceId','44230000-0000-4000-8000-000000000001','localSequence',${Number(suffix)},
      'shopSessionId','44250000-0000-4000-8000-000000000001',
      'clientCreatedAt','2026-10-18T10:00:00+02:00','timezone','Africa/Johannesburg',
      'dependencyIds','[]'::jsonb,'payload',jsonb_build_object('repaymentId','${rep}',
        'customerId','${customer}','method','card','amountCents','${amount}','terminalApproved',true)));
    select 'MARKER:'||extract(epoch from recorded_at)::text from public.credit_repayments where id='${rep}';
    commit; select 'RELEASED:1';`;
}

function reductionSql(amount = 1500) {
  return `begin;
    select set_config('avyl.credit_reduction_write','${shop}:'||a.id::text||':'||a.operation_id::text||':'||
      pg_current_xact_id()::text,true) from public.sale_amendments a where a.sale_id='${sale}';
    insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,
      sale_amendment_id,amount_cents,recorded_at)
      select '442d0000-0000-4000-8000-000000000001',o.shop_id,o.customer_id,o.id,o.sale_id,a.id,${amount},
        '2000-01-01T00:00:00Z' from public.credit_obligations o
      join public.sale_amendments a on a.shop_id=o.shop_id and a.sale_id=o.sale_id
      where o.sale_id='${sale}';
    set constraints private.credit_settlement_conservation_guard immediate;
    select 'REDUCTION:'||extract(epoch from x.recorded_at)::text from private.credit_obligation_reductions x
      where x.id='442d0000-0000-4000-8000-000000000001';
    rollback; select 'ROLLED_BACK:1';`;
}

const blockers = (gatePid, relation = 'credit_obligation_reductions') =>
  Number(
    query(`select count(*) from pg_stat_activity a
  where a.wait_event_type='Lock' and a.query ilike '%${relation}%'
    and ${gatePid}=any(pg_blocking_pids(a.pid))`),
  );
const queryBlockers = (gatePid, queryText) =>
  Number(
    query(`select count(*) from pg_stat_activity a
    where a.wait_event_type='Lock' and a.query ilike '%${queryText}%'
      and ${gatePid}=any(pg_blocking_pids(a.pid))`),
  );

function saleSql(suffix) {
  const request = `44280000-0000-4000-8000-${suffix}`;
  const saleId = `44290000-0000-4000-8000-${suffix}`;
  return `begin;
    select set_config('request.jwt.claim.sub','44200000-0000-4000-8000-000000000002',true);
    select 'SALE_PID:'||pg_backend_pid();
    with reserved as (select public.reserve_credit_sale_operation('${shop}','${request}','sale.create',3) result),
    outcome as (select public.record_digital_sale(jsonb_build_object(
      'envelopeVersion',1,'operationId',(reserved.result->>'operationId')::uuid,
      'operationType','sale.create','payloadVersion',3,'shopId','${shop}',
      'actorId','44200000-0000-4000-8000-000000000002',
      'actorMembershipId','44220000-0000-4000-8000-000000000002',
      'deviceId','44230000-0000-4000-8000-000000000002','localSequence',${Number(suffix)},
      'shopSessionId','44250000-0000-4000-8000-000000000001',
      'clientCreatedAt','2026-10-18T10:00:00+02:00','timezone','Africa/Johannesburg',
      'dependencyIds','[]'::jsonb,'payload',jsonb_build_object(
        'saleId','${saleId}','customerId','${customer}',
        'payments',jsonb_build_array(
          jsonb_build_object('paymentId','442a0000-0000-4000-8000-${suffix}','method','cash','amountCents','4000'),
          jsonb_build_object('paymentId','442a0000-0001-4000-8000-${suffix}','method','credit','amountCents','1000')),
        'lines',jsonb_build_array(jsonb_build_object(
          'lineId','442b0000-0000-4000-8000-${suffix}','productId','44260000-0000-4000-8000-000000000001',
          'pricingMode','fixed','quantityThousandths','1000','priceId','44270000-0000-4000-8000-000000000001',
          'expectedLineTotalCents','5000'))))) result from reserved)
    select 'SALE:'||(result->>'code') from outcome;
    commit; select 'SALE_COMMITTED:1';`;
}

async function directAllocationRace(repaymentId) {
  const gate = connection();
  const writer = connection();
  try {
    gate.send(
      `begin; select private.customer_credit_lock('${shop}','${customer}'); select 'GATE:'||pg_backend_pid();`,
    );
    const gatePid = Number(await gate.marker('GATE'));
    writer.send(`begin;
      select set_config('avyl.repayment_allocation_write','${shop}:${repaymentId}',true);
      insert into public.credit_repayment_allocations(shop_id,repayment_id,customer_id,obligation_id,allocation_seq,amount_cents)
        select '${shop}','${repaymentId}','${customer}',o.id,99,1 from public.credit_obligations o
        where o.shop_id='${shop}' and o.sale_id='44290000-0000-4000-8000-000000000002';
      select 'ALLOCATED:1'; rollback; select 'ROLLED_BACK:1';`);
    await waitFor(
      () => blockers(gatePid, 'credit_repayment_allocations') === 1 || writer.errors.length > 0,
      'direct allocation guard advisory-lock WAITING trace',
    );
    assert.equal(writer.errors, '', writer.errors);
    assert.equal(blockers(gatePid, 'credit_repayment_allocations'), 1);
    gate.send(`commit; select 'RELEASED:1';`);
    await gate.marker('RELEASED');
    await writer.marker('ALLOCATED');
    await writer.marker('ROLLED_BACK');
  } finally {
    gate.close();
    writer.close();
  }
}

async function directAllocationMutationProbe(repaymentId) {
  const gate = connection();
  const writer = connection();
  try {
    gate.send(
      `begin; select private.customer_credit_lock('${shop}','${customer}'); select 'M13C_GATE:'||pg_backend_pid();`,
    );
    const gatePid = Number(await gate.marker('M13C_GATE'));
    writer.send(`begin;
      select set_config('avyl.repayment_allocation_write','${shop}:${repaymentId}',true);
      insert into public.credit_repayment_allocations(shop_id,repayment_id,customer_id,obligation_id,allocation_seq,amount_cents)
        select '${shop}','${repaymentId}','${customer}',o.id,99,1 from public.credit_obligations o
        where o.shop_id='${shop}' and o.sale_id='44290000-0000-4000-8000-000000000002';
      select 'M13C_ALLOCATED:1'; rollback; select 'M13C_ROLLED_BACK:1';`);
    await writer.marker('M13C_ALLOCATED');
    assert.equal(
      blockers(gatePid, 'credit_repayment_allocations'),
      0,
      'M13C mutation detector observed that the allocation row guard no longer blocks on the canonical customer lock',
    );
    gate.send("commit; select 'M13C_RELEASED:1';");
    await gate.marker('M13C_RELEASED');
    await writer.marker('M13C_ROLLED_BACK');
  } finally {
    gate.close();
    writer.close();
  }
}

async function reductionMutationProbe(expectedWait, marker) {
  const gate = connection();
  const writer = connection();
  try {
    gate.send(
      `begin; select private.customer_credit_lock('${shop}','${customer}'); select '${marker}_GATE:'||pg_backend_pid();`,
    );
    const gatePid = Number(await gate.marker(`${marker}_GATE`));
    writer.send(reductionSql());
    if (expectedWait) {
      await waitFor(() => blockers(gatePid) === 1, `${marker} reduction guard lock wait`);
      assert.equal(
        blockers(gatePid),
        1,
        `${marker} mutation detector saw the expected customer lock wait`,
      );
    } else {
      await writer.marker('REDUCTION');
      assert.equal(
        blockers(gatePid),
        0,
        `${marker} mutation detector observed that the reduction row guard no longer blocks on the canonical customer lock`,
      );
    }
    gate.send(`commit; select '${marker}_RELEASED:1';`);
    await gate.marker(`${marker}_RELEASED`);
    await writer.marker('REDUCTION');
    await writer.marker('ROLLED_BACK');
  } finally {
    gate.close();
    writer.close();
  }
}

function replaceFunctionBody(signature, oldText, newText, label) {
  const original = query(`select pg_get_functiondef('${signature}'::regprocedure)`);
  assert.ok(
    original.includes(oldText),
    `${label} mutation anchor exists in the live local function`,
  );
  const mutated = original.replace(oldText, newText);
  query(`begin; ${mutated}; commit;`);
  assert.notEqual(
    query(`select pg_get_functiondef('${signature}'::regprocedure)`),
    original,
    `${label} broken implementation was installed for the live harness`,
  );
  return () => query(`begin; ${original}; commit;`);
}

function reductionEventProbe(reductionId) {
  const output = query(`begin;
    select set_config('avyl.credit_reduction_write',
      '${shop}:'||a.id::text||':'||a.operation_id::text||':'||pg_current_xact_id()::text,true)
      from public.sale_amendments a where a.sale_id='${sale}';
    insert into private.credit_obligation_reductions(id,shop_id,customer_id,obligation_id,sale_id,
      sale_amendment_id,amount_cents,recorded_at)
      select '${reductionId}',o.shop_id,o.customer_id,o.id,o.sale_id,a.id,1,'2000-01-01T00:00:00Z'
      from public.credit_obligations o join public.sale_amendments a on a.shop_id=o.shop_id and a.sale_id=o.sale_id
      where o.sale_id='${sale}' limit 1;
    select json_build_object('eventAt',extract(epoch from d.event_at)::numeric,
      'reductionAt',extract(epoch from x.recorded_at)::numeric,
      'amendmentAt',extract(epoch from a.recorded_at)::numeric)::text
      from private.credit_decrement_events('${shop}','${customer}') d
      join private.credit_obligation_reductions x on x.id='${reductionId}'
      join public.sale_amendments a on a.shop_id=x.shop_id and a.id=x.sale_amendment_id
      where d.tiebreak_id='reduction:${reductionId}';
    rollback;`);
  return JSON.parse(output.split('\n').at(-1));
}

async function race(suffix, expectedWait) {
  const gate = connection();
  const writer = connection();
  try {
    gate.send(
      `begin; select private.customer_credit_lock('${shop}','${customer}'); select 'GATE:'||pg_backend_pid();`,
    );
    const gatePid = Number(await gate.marker('GATE'));
    writer.send(reductionSql());
    if (expectedWait) {
      await waitFor(() => blockers(gatePid) === 1, 'reduction guard advisory-lock WAITING trace');
      assert.equal(blockers(gatePid), 1);
    } else {
      await writer.marker('REDUCTION');
      assert.equal(blockers(gatePid), 0);
    }
    gate.send(repaymentSql(suffix));
    const marker = Number(await gate.marker('MARKER'));
    await gate.marker('RELEASED');
    const reductionAt = Number(await writer.marker('REDUCTION'));
    await writer.marker('ROLLED_BACK');
    assert.ok(Number.isFinite(marker) && Number.isFinite(reductionAt));
    return { marker, reductionAt };
  } finally {
    gate.close();
    writer.close();
  }
}

const originalGuard = query(`select pg_get_functiondef('${reductionFunction}'::regprocedure)`);
const firstSequence = randomInt(100000000000, 999999999996);
try {
  // This committed seed is visible to all independent race participants. A
  // rollback-only seed would be invisible outside its transaction and would
  // not test contention on shared canonical customer facts. Each invocation
  // rebinds every fixture UUID and email to fixtureRunId. The resulting local
  // RCSS rows intentionally persist; canonical local `supabase db reset`
  // removes them. Never delete by broad predicates or target another project.
  const fixtureSetup = readFileSync(
    resolve(root, 'supabase/local/credit-reduction-concurrency.setup.sql'),
    'utf8',
  )
    .replace('credit-probe@example.test', `credit-probe-${fixtureRunId}@example.test`)
    .replace(
      'credit-probe-worker@example.test',
      `credit-probe-worker-${fixtureRunId}@example.test`,
    );
  const setup = spawnSync('psql', [dbUrl, '-X', '-q', '-v', 'ON_ERROR_STOP=1'], {
    input: rebindFixtureIds(fixtureSetup),
    encoding: 'utf8',
  });
  assert.equal(setup.status, 0, setup.stderr || setup.stdout);
  assert.equal(
    query(`select count(*) from public.shops where id='${shop}'`),
    '1',
    'run the canonical reduction concurrency fixture setup first',
  );
  assert.equal(
    query(
      `select count(*) from supabase_migrations.schema_migrations where version='20261102080000'`,
    ),
    '1',
    'run only against the canonical local RCSS database with the 13.2B finalization guards applied',
  );
  assert.equal(
    query(
      `select remaining_cents::text from private.credit_obligation_ledger('${shop}','${customer}') where sale_id='${sale}'`,
    ),
    '10000',
    'each invocation provisions a fresh canonical obligation with full settlement headroom',
  );
  const canonical = await race(String(firstSequence), true);
  assert.ok(
    canonical.reductionAt >= canonical.marker,
    'guard-owned reduction time follows the settlement that held the customer lock',
  );
  await directAllocationRace(`442c0000-0000-4000-8000-${firstSequence}`);

  // Each mutation is installed against the live local function definition,
  // exercised by an independent-connection barrier, and restored in a
  // finally path before the harness continues.
  const restoreM13B = replaceFunctionBody(
    reductionFunction,
    'perform private.customer_credit_lock(new.shop_id,new.customer_id);',
    'null;',
    'M13B',
  );
  try {
    await reductionMutationProbe(false, 'M13B');
    console.log(
      'M13B PASS: removing the reduction guard lock removed the real pg_blocking_pids wait; detector rejected the mutant.',
    );
  } finally {
    restoreM13B();
  }

  const allocationGuard = 'private.guard_repayment_fact()';
  const restoreM13C = replaceFunctionBody(
    allocationGuard,
    'perform private.customer_credit_lock(new.shop_id,new.customer_id);',
    'null;',
    'M13C',
  );
  try {
    await directAllocationMutationProbe(`442c0000-0000-4000-8000-${firstSequence}`);
    console.log(
      'M13C PASS: removing the direct-allocation guard lock removed its real pg_blocking_pids wait; detector rejected the mutant.',
    );
  } finally {
    restoreM13C();
  }

  const restoreM17B = replaceFunctionBody(
    reductionFunction,
    'perform private.customer_credit_lock(new.shop_id,new.customer_id);\n  new.recorded_at := clock_timestamp();',
    'new.recorded_at := transaction_timestamp();\n  perform private.customer_credit_lock(new.shop_id,new.customer_id);',
    'M17B',
  );
  try {
    const mutatedTime = await race(String(firstSequence + 4), true);
    assert.ok(
      mutatedTime.reductionAt < mutatedTime.marker,
      'M17B mutation detector rejects a pre-lock transaction timestamp that predates the settlement it waited behind',
    );
    console.log(
      'M17B PASS: barrier still showed a real wait, and the post-lock timestamp chronology assertion rejected the mutant.',
    );
  } finally {
    restoreM17B();
  }

  const originalEvents = reductionEventProbe(randomUUID());
  assert.equal(
    originalEvents.eventAt,
    originalEvents.reductionAt,
    'canonical decrement event time is sourced from the immutable reduction fact',
  );
  const restoreM17A = replaceFunctionBody(
    'private.credit_decrement_events(uuid,uuid)',
    "'reduction'::text,\n    x.recorded_at,m.event_session_id",
    "'reduction'::text,\n    m.recorded_at,m.event_session_id",
    'M17A',
  );
  try {
    const mutatedEvents = reductionEventProbe(randomUUID());
    assert.equal(
      mutatedEvents.eventAt,
      mutatedEvents.amendmentAt,
      'M17A mutation installed an event time copied from the amendment',
    );
    assert.notEqual(
      mutatedEvents.eventAt,
      mutatedEvents.reductionAt,
      'M17A mutation detector rejects stream chronology sourced from the earlier amendment instead of the reduction',
    );
    console.log(
      'M17A PASS: the rollback-only economic event probe rejected amendment-sourced reduction chronology.',
    );
  } finally {
    restoreM17A();
  }

  // A real credit sale and a trusted reduction fixture queue on the same
  // customer lock. The sale is observed waiting first, so the reduction must
  // wait behind it and may proceed only after the sale commits.
  const saleGate = connection();
  const saleWriter = connection();
  const reductionWriter = connection();
  try {
    saleGate.send(
      `begin; select private.customer_credit_lock('${shop}','${customer}'); select 'SALE_GATE:'||pg_backend_pid();`,
    );
    const saleGatePid = Number(await saleGate.marker('SALE_GATE'));
    saleWriter.send(saleSql(String(firstSequence)));
    const salePid = Number(await saleWriter.marker('SALE_PID'));
    await waitFor(
      () =>
        query(`select count(*) from pg_stat_activity a where a.pid=${salePid}
        and a.wait_event_type='Lock' and ${saleGatePid}=any(pg_blocking_pids(a.pid))`) === '1' ||
        saleWriter.errors.length > 0 ||
        saleWriter.output.includes('SALE:'),
      'record_digital_sale customer-lock WAITING trace',
    );
    assert.equal(
      saleWriter.errors,
      '',
      `sale SQL failed before reaching customer lock: ${saleWriter.errors}`,
    );
    assert.equal(
      query(`select count(*) from pg_stat_activity a where a.pid=${salePid}
      and a.wait_event_type='Lock' and ${saleGatePid}=any(pg_blocking_pids(a.pid))`),
      '1',
      `sale did not wait: ${saleWriter.output}`,
    );
    reductionWriter.send(reductionSql());
    await waitFor(() => blockers(saleGatePid) === 1, 'reduction guard queued behind sale');
    assert.equal(queryBlockers(saleGatePid, 'record_digital_sale'), 1);
    assert.equal(blockers(saleGatePid), 1);
    saleGate.send("commit; select 'SALE_GATE_RELEASED:1';");
    await saleGate.marker('SALE_GATE_RELEASED');
    assert.equal(await saleWriter.marker('SALE'), 'sale_recorded');
    await saleWriter.marker('SALE_COMMITTED');
    const orderedReductionAt = Number(await reductionWriter.marker('REDUCTION'));
    await reductionWriter.marker('ROLLED_BACK');
    const committedSaleAt = Number(
      query(`select extract(epoch from recorded_at)::text
      from public.sales where id='44290000-0000-4000-8000-${firstSequence}'`),
    );
    assert.ok(
      committedSaleAt < orderedReductionAt,
      'the queued reduction records its fact after the sale that won the customer lock',
    );
  } finally {
    saleGate.close();
    saleWriter.close();
    reductionWriter.close();
  }

  // A competing settlement commits first; the waiting reduction then fails
  // the immediate locked headroom boundary against the updated ledger.
  const remainingBeforeCompetingRepayment = Number(
    query(`select remaining_cents::text
    from private.checked_credit_obligation_ledger('${shop}','${customer}')
    where sale_id='${sale}'`),
  );
  assert.ok(remainingBeforeCompetingRepayment > 0);
  const conservationGate = connection();
  const conservationWriter = connection();
  try {
    conservationGate.send(
      `begin; select private.customer_credit_lock('${shop}','${customer}'); select 'CONSERVATION_GATE:'||pg_backend_pid();`,
    );
    const conservationPid = Number(await conservationGate.marker('CONSERVATION_GATE'));
    conservationWriter.send(reductionSql(2000));
    await waitFor(
      () => blockers(conservationPid) === 1 || conservationWriter.errors.length > 0,
      'competing reduction conservation WAITING trace',
    );
    assert.equal(
      conservationWriter.errors,
      '',
      `competing reduction failed before waiting: ${conservationWriter.errors}`,
    );
    assert.equal(blockers(conservationPid), 1);
    conservationGate.send(
      repaymentSql(String(firstSequence + 3), remainingBeforeCompetingRepayment),
    );
    await conservationGate.marker('MARKER');
    await conservationGate.marker('RELEASED');
    await waitFor(
      () =>
        conservationWriter.errors.includes(
          'credit reduction exceeds available obligation headroom',
        ),
      'immediate post-lock headroom rejection',
    );
    assert.match(
      conservationWriter.errors,
      /credit reduction exceeds available obligation headroom/,
    );
    assert.equal(
      query(
        `select count(*) from private.credit_obligation_reductions where shop_id='${shop}' and customer_id='${customer}'`,
      ),
      '0',
      'the rejected post-settlement reduction persisted no reduction fact',
    );
    assert.equal(
      query(
        `select remaining_cents::text from private.checked_credit_obligation_ledger('${shop}','${customer}') where sale_id='${sale}'`,
      ),
      '0',
      'the competing canonical repayment committed before the queued reduction was rejected',
    );
    const finalLedger =
      query(`select repaid_cents||':'||reduced_cents||':'||remaining_cents||':'||ledger_valid
      from private.credit_obligation_ledger('${shop}','${customer}') where sale_id='${sale}'`);
    assert.equal(finalLedger, '10000:0:0:true');
  } finally {
    conservationGate.close();
    conservationWriter.close();
  }

  console.log(
    `Canonical reduction, allocation, and sale lock races plus M13B, M13C, M17A, and M17B mutation discriminators passed with inspected waits and post-lock chronology. Fixture run ${fixtureRunId} left isolated local RCSS rows for repeatability; cleanup is the canonical local database reset, never row deletion or cleanup in another project.`,
  );
} finally {
  assert.equal(
    query(`select pg_get_functiondef('${reductionFunction}'::regprocedure)`),
    originalGuard,
  );
}
