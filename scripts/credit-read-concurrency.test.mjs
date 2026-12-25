import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey);

async function request(path, { token = anonKey, key = anonKey, method = 'GET', body } = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  return { response, body: await response.json().catch(() => null) };
}
const admin = (path, method, body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
async function rpc(token, name, args) {
  const result = await request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
  assert.equal(result.response.status, 200, `${name}: ${JSON.stringify(result.body)}`);
  return Array.isArray(result.body) ? result.body[0] : result.body;
}
const scalar = (sql) =>
  execFileSync('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
  }).trim();
const deadlocksBefore = Number(
  scalar('select deadlocks from pg_stat_database where datname=current_database();'),
);
const qid = (id) => `'${id}'::uuid`;
const today = scalar('select private.johannesburg_date(clock_timestamp())::text');
const legacyEligibilityToday = scalar('select current_date::text');
const addDays = (date, days) => {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
};
async function waitFor(predicate, label) {
  const until = Date.now() + 15000;
  while (Date.now() < until) {
    const result = predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function user(label) {
  const email = `credit-read-race-${label}-${randomUUID()}@example.test`;
  const password = `CreditRead-${randomUUID()}-Aa9!`;
  const made = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(made.response.status, 200, JSON.stringify(made.body));
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.body));
  return { id: made.body.id, token: login.body.access_token };
}
function syntheticSaId() {
  const digits = `800101${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}0${Math.floor(Math.random() * 10)}`;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    let digit = Number(digits[i]);
    if ((i + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

const owner = await user('owner');
const worker = await user('worker');
const shopId = randomUUID();
const sessionId = randomUUID();
const deviceId = randomUUID();
assert.equal(
  (await admin('/rest/v1/shops', 'POST', { id: shopId, name: 'Credit read concurrency fixture' }))
    .response.status,
  201,
);
assert.equal(
  (
    await admin('/rest/v1/shop_memberships', 'POST', [
      { shop_id: shopId, user_id: owner.id, role: 'owner' },
      { shop_id: shopId, user_id: worker.id, role: 'worker' },
    ])
  ).response.status,
  201,
);
await rpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await rpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
const productId = randomUUID();
await rpc(owner.token, 'create_product', {
  p_product_id: productId,
  p_shop_id: shopId,
  p_name: 'Credit read race service',
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'entered_at_sale',
  p_price_id: null,
  p_price_cents: null,
});
const digitalPolicy = await rpc(owner.token, 'set_digital_sale_policy', {
  p_shop_id: shopId,
  p_enabled: true,
  p_ceiling_cents: '9223372036854775807',
  p_expected_version: 0,
});
assert.equal(digitalPolicy.code, 'policy_recorded');
async function customer(label) {
  const customerId = randomUUID();
  assert.equal(
    (
      await rpc(owner.token, 'register_customer', {
        p_shop_id: shopId,
        p_customer_id: customerId,
        p_name: 'Snapshot',
        p_surname: label,
        p_phone: '0821234567',
        p_id_number: syntheticSaId(),
        p_identity_inspected: true,
      })
    ).code,
    'registered',
  );
  return customerId;
}
async function setLimit(customerId, amount = '20000', expectedVersion = 1) {
  return rpc(owner.token, 'set_customer_credit_access', {
    p_shop_id: shopId,
    p_customer_id: customerId,
    p_request_id: randomUUID(),
    p_credit_enabled: true,
    p_limit_cents: amount,
    p_expected_version: expectedVersion,
  });
}
async function legacy(customerId, amount, issuedOn = legacyEligibilityToday) {
  return rpc(owner.token, 'record_legacy_credit_balance', {
    p_shop_id: shopId,
    p_legacy_balance_id: randomUUID(),
    p_customer_id: customerId,
    p_amount_cents: String(amount),
    p_known_issued_on: issuedOn,
    p_cutover_due_on: null,
  });
}
async function position(customerId) {
  const value = await rpc(worker.token, 'get_customer_credit_position', {
    p_shop_id: shopId,
    p_customer_id: customerId,
  });
  assert.equal(value.ok, true, JSON.stringify(value));
  return value;
}
let sequence = 0;
let readerCreatedBlockers = 0;
function envelope(type, payload) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: type,
    payloadVersion: 1,
    shopId,
    actorId: worker.id,
    deviceId,
    localSequence: sequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}
async function sale(customerId) {
  const operation = {
    ...envelope('sale.create', {}),
    payloadVersion: 3,
    payload: {
      saleId: randomUUID(),
      customerId,
      lines: [
        {
          lineId: randomUUID(),
          productId,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: '1000',
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: '1000' }],
    },
  };
  const reservation = await rpc(worker.token, 'reserve_credit_sale_operation', {
    p_shop_id: shopId,
    p_reservation_request_id: randomUUID(),
    p_operation_type: operation.operationType,
    p_payload_version: operation.payloadVersion,
  });
  operation.operationId = reservation.operationId;
  return rpc(worker.token, 'record_digital_sale', { p_envelope: operation });
}
function repayment(customerId, amount) {
  return rpc(worker.token, 'record_credit_repayment', {
    p_envelope: envelope('credit.repayment.record', {
      repaymentId: randomUUID(),
      customerId,
      method: 'card',
      amountCents: String(amount),
      terminalApproved: true,
    }),
  });
}

const localSchema = 'credit_read_race_local';
const dropLocal = `drop schema if exists ${localSchema} cascade;`;
scalar(`${dropLocal}
create schema ${localSchema};
create table ${localSchema}.gates(target_table text not null,customer_id uuid not null,key_a integer not null,key_b integer not null,primary key(target_table,customer_id));
create function ${localSchema}.hold_writer_at_gate() returns trigger language plpgsql security definer set search_path='' as $body$
declare g record;
begin
 select * into g from ${localSchema}.gates where target_table=tg_table_name and customer_id=new.customer_id;
 if found then perform pg_advisory_xact_lock(g.key_a,g.key_b); end if;
 return new;
end $body$;
create trigger credit_read_gate_obligations after insert on public.credit_obligations for each row execute function ${localSchema}.hold_writer_at_gate();
create trigger credit_read_gate_allocations after insert on public.credit_repayment_allocations for each row execute function ${localSchema}.hold_writer_at_gate();
create trigger credit_read_gate_limits after insert on public.customer_credit_limits for each row execute function ${localSchema}.hold_writer_at_gate();
create trigger credit_read_gate_access_decisions after insert on private.customer_credit_access_decisions for each row execute function ${localSchema}.hold_writer_at_gate();`);

function lockGate(keyA, keyB) {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdin.write(
    `set application_name='credit-read-test-gate'; select pg_advisory_lock(${keyA},${keyB}); select pg_backend_pid(); select 'CREDIT_READ_GATE_HELD';\n`,
  );
  return {
    async ready() {
      await waitFor(() => stdout.includes('CREDIT_READ_GATE_HELD'), `gate ready: ${stderr}`);
      const pid = stdout.split(/\r?\n/).find((line) => /^\d+$/.test(line));
      assert.ok(pid, `gate backend PID missing: ${stdout} ${stderr}`);
      return Number(pid);
    },
    async release() {
      child.stdin.write(
        `select pg_advisory_unlock(${keyA},${keyB}); select 'CREDIT_READ_GATE_RELEASED';\n`,
      );
      await waitFor(() => stdout.includes('CREDIT_READ_GATE_RELEASED'), 'gate release');
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}
function holdAuthenticatedPositionRead(customerId) {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdin.write(
    `set application_name='credit-read-position-reader'; begin; set local role authenticated; select set_config('request.jwt.claim.sub','${worker.id}',true); select set_config('request.jwt.claims','{"sub":"${worker.id}","role":"authenticated","aud":"authenticated"}',true); select pg_backend_pid()||'|'||public.get_customer_credit_position(${qid(shopId)},${qid(customerId)})::text; select 'CREDIT_POSITION_READER_HELD';\n`,
  );
  return {
    async result() {
      try {
        await waitFor(
          () => stdout.includes('CREDIT_POSITION_READER_HELD'),
          'authenticated position reader',
        );
      } catch (error) {
        const activity = scalar(
          "select coalesce(pid::text||'|'||state||'|'||coalesce(wait_event_type,'')||'|'||coalesce(wait_event,'')||'|'||query,'missing') from pg_stat_activity where application_name='credit-read-position-reader' limit 1",
        );
        throw new Error(
          `${error.message}; reader stdout=${stdout}; stderr=${stderr}; activity=${activity}`,
          { cause: error },
        );
      }
      const line = stdout.split(/\r?\n/).find((part) => /^\d+\|\{/.test(part));
      assert.ok(line, `could not parse held reader result: ${stdout} ${stderr}`);
      const separator = line.indexOf('|');
      return {
        pid: Number(line.slice(0, separator)),
        value: JSON.parse(line.slice(separator + 1)),
      };
    },
    async release() {
      child.stdin.write("rollback; select 'CREDIT_POSITION_READER_RELEASED';\n");
      await waitFor(() => stdout.includes('CREDIT_POSITION_READER_RELEASED'), 'reader release');
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}
async function runScenario(label, customerId, table, write, expectedChanges) {
  const pre = await position(customerId);
  const keyA = 120000000 + Math.floor(Math.random() * 10000000);
  const keyB = 120000000 + Math.floor(Math.random() * 10000000);
  scalar(`insert into ${localSchema}.gates values('${table}',${qid(customerId)},${keyA},${keyB})`);
  const gate = lockGate(keyA, keyB);
  const gatePid = await gate.ready();
  let writer;
  let reader;
  try {
    writer = write();
    writer.catch(() => {});
    const waitSql = `select a.pid||'|'||array_to_string(pg_blocking_pids(a.pid),',') from pg_stat_activity a where ${gatePid}=any(pg_blocking_pids(a.pid)) and a.pid<>${gatePid} limit 1`;
    const pending = await waitFor(() => scalar(waitSql), `${label} writer at database gate`);
    const [writerPidText, blockersText] = pending.split('|');
    const writerPid = Number(writerPidText);
    assert.ok(writerPid > 0);
    assert.deepEqual(
      blockersText.split(',').map(Number),
      [gatePid],
      `${label}: only the test gate blocks the writer`,
    );

    reader = holdAuthenticatedPositionRead(customerId);
    const { pid: readerPid, value: during } = await reader.result();
    assert.deepEqual(
      during,
      pre,
      `${label}: while the writer is held uncommitted, the full reader object must equal PRE`,
    );
    assert.equal(
      during.asOfDate,
      scalar('select private.johannesburg_date(clock_timestamp())::text'),
      `${label}: asOfDate follows the authoritative Johannesburg date`,
    );
    const blockersDuringRead = scalar(
      `select coalesce(json_agg(jsonb_build_object('pid',b.pid,'application',b.application_name)),'[]'::json)::text from unnest(pg_blocking_pids(${writerPid})) blocked(pid) join pg_stat_activity b on b.pid=blocked.pid`,
    );
    const blockerDetails = JSON.parse(blockersDuringRead);
    assert.deepEqual(
      blockerDetails.map((blocker) => blocker.pid),
      [gatePid],
      `${label}: only the intentional test gate blocks the writer`,
    );
    assert.equal(blockerDetails[0].application, 'credit-read-test-gate');
    if (blockerDetails.some((blocker) => blocker.pid === readerPid)) readerCreatedBlockers += 1;
    assert.ok(!blockerDetails.some((blocker) => blocker.pid === readerPid));
    const customerLockKey = scalar(
      `select ((hashtextextended(${qid(shopId)}::text||':'||${qid(customerId)}::text,0)>>32)&4294967295)::oid::text||'|'||(hashtextextended(${qid(shopId)}::text||':'||${qid(customerId)}::text,0)&4294967295)::oid::text`,
    );
    const [customerLockClass, customerLockObject] = customerLockKey.split('|');
    assert.equal(
      Number(
        scalar(
          `select count(*) from pg_locks where pid=${writerPid} and locktype='advisory' and granted and objsubid=1 and classid=${customerLockClass}::oid and objid=${customerLockObject}::oid`,
        ),
      ),
      1,
      `${label}: existing customer serialization lock belongs to the writer`,
    );
    assert.equal(
      Number(
        scalar(
          `select count(*) from pg_locks where pid=${readerPid} and locktype='advisory' and granted`,
        ),
      ),
      0,
      `${label}: canonical reader holds no advisory lock`,
    );

    await reader.release();
    await gate.release();
    const result = await writer;
    assert.ok(
      [
        'sale_recorded',
        'repayment_recorded',
        'customer_credit_limit_set',
        'credit_access_recorded',
        'legacy_credit_recorded',
      ].includes(result.code),
      `${label}: writer failed: ${JSON.stringify(result)}`,
    );
    const post = await position(customerId);
    assert.deepEqual(
      post,
      { ...pre, ...expectedChanges(pre) },
      `${label}: post-commit read must equal the complete expected POST object`,
    );
    console.log(
      `${label}: PASS (uncommitted overlap=PRE; post-commit read=complete POST; reader blockers=0)`,
    );
  } finally {
    if (writer && typeof writer.then === 'function') {
      await reader?.release().catch(() => {});
      await gate.release().catch(() => {});
      await writer.catch(() => {});
    }
    reader?.close();
    gate.close();
    scalar(
      `delete from ${localSchema}.gates where target_table='${table}' and customer_id=${qid(customerId)}`,
    );
  }
}

try {
  const repaymentCustomer = await customer('Repayment');
  await setLimit(repaymentCustomer);
  const issued120DaysAgo = scalar(`select ('${today}'::date - 120)::text`);
  assert.equal(
    (await legacy(repaymentCustomer, 7000, issued120DaysAgo)).code,
    'legacy_credit_recorded',
  );
  const repaymentPre = await position(repaymentCustomer);
  assert.equal(repaymentPre.banActive, true);
  assert.equal(repaymentPre.overdueOutstandingCents, '7000');
  await runScenario(
    'read-vs-repayment',
    repaymentCustomer,
    'credit_repayment_allocations',
    () => repayment(repaymentCustomer, 7000),
    () => ({
      outstandingCents: '0',
      overdueOutstandingCents: '0',
      hasUnpaidOverdue: false,
      openObligationCount: 0,
      oldestOpenDueOn: null,
      availableHeadroomCents: '20000',
      banActive: true,
      eligible: false,
      eligibilityReason: 'credit_ban_active',
    }),
  );

  const saleCustomer = await customer('Sale');
  await setLimit(saleCustomer);
  await runScenario(
    'read-vs-credit-sale',
    saleCustomer,
    'credit_obligations',
    () => sale(saleCustomer),
    (pre) => ({
      outstandingCents: '1000',
      openObligationCount: 1,
      oldestOpenDueOn: addDays(pre.asOfDate, 90),
      availableHeadroomCents: '19000',
      eligible: true,
      eligibilityReason: 'eligible',
    }),
  );

  const limitCustomer = await customer('Limit');
  await setLimit(limitCustomer, '15000');
  await runScenario(
    'read-vs-limit-change',
    limitCustomer,
    'customer_credit_access_decisions',
    () => setLimit(limitCustomer, '24000', 2),
    () => ({
      effectiveLimitCents: '24000',
      outstandingCents: '0',
      availableHeadroomCents: '24000',
      eligible: true,
      eligibilityReason: 'eligible',
    }),
  );

  const legacyCustomer = await customer('Legacy');
  await setLimit(legacyCustomer);
  await runScenario(
    'read-vs-legacy-insert',
    legacyCustomer,
    'credit_obligations',
    () => legacy(legacyCustomer, 3500),
    () => ({
      outstandingCents: '3500',
      overdueOutstandingCents: '0',
      hasUnpaidOverdue: false,
      openObligationCount: 1,
      oldestOpenDueOn: addDays(legacyEligibilityToday, 90),
      availableHeadroomCents: '16500',
      eligible: true,
      eligibilityReason: 'eligible',
    }),
  );
} finally {
  scalar(dropLocal);
}
const deadlocksAfter = Number(
  scalar('select deadlocks from pg_stat_database where datname=current_database();'),
);
const deadlockDelta = deadlocksAfter - deadlocksBefore;
assert.equal(readerCreatedBlockers, 0, 'canonical readers create no writer blockers');
assert.equal(deadlockDelta, 0, 'read-concurrency scenarios create no deadlocks');
console.log(
  'Sprint 9.6 read concurrency: PASS (four deterministic gates; full PRE/POST objects; ' +
    `reader-created blockers=${readerCreatedBlockers}; deadlocks before=${deadlocksBefore}, after=${deadlocksAfter}, delta=${deadlockDelta})`,
);
