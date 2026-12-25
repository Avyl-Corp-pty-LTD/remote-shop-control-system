import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = env.DB_URL;
const service = env.SERVICE_ROLE_KEY;
const anon = env.ANON_KEY;
const request = async (path, { token = anon, key = anon, method = 'GET', body } = {}) => {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  const raw = await response.text();
  return {
    response,
    raw,
    body: (() => {
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    })(),
  };
};
const admin = (path, method, body) => request(path, { token: service, key: service, method, body });
const reservationRequestIds = new WeakMap();
const rpc = async (token, name, args) => {
  if (
    ['create_sale', 'record_digital_sale'].includes(name) &&
    args?.p_envelope?.payloadVersion === 3
  ) {
    const envelope = args.p_envelope;
    const actorId = (() => {
      try {
        return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
      } catch {
        return null;
      }
    })();
    if (actorId === envelope.actorId) {
      let reservationRequestId = reservationRequestIds.get(envelope);
      if (!reservationRequestId) {
        reservationRequestId = randomUUID();
        reservationRequestIds.set(envelope, reservationRequestId);
      }
      const reserved = await request('/rest/v1/rpc/reserve_credit_sale_operation', {
        token,
        method: 'POST',
        body: {
          p_shop_id: envelope.shopId,
          p_reservation_request_id: reservationRequestId,
          p_operation_type: envelope.operationType,
          p_payload_version: envelope.payloadVersion,
        },
      });
      assert.equal(reserved.response.status, 200, `reservation: ${reserved.raw}`);
      envelope.operationId = reserved.body.operationId;
    }
  }
  const result = await request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
  assert.equal(result.response.status, 200, `${name}: ${result.raw}`);
  return Array.isArray(result.body) ? result.body[0] : result.body;
};
const sql = (query) =>
  execFileSync('psql', [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', query], {
    encoding: 'utf8',
  }).trim();
const q = (id) => `'${id}'::uuid`;
const deadlocks = () =>
  Number(sql('select deadlocks from pg_stat_database where datname=current_database()'));
async function waitFor(test, label) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (test()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
}
async function user(label) {
  const email = `hard-race-${label}-${randomUUID()}@example.test`;
  const password = `HardRace-${randomUUID()}-Aa9!`;
  const created = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.response.status, 200, created.raw);
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, login.raw);
  return { id: created.body.id, token: login.body.access_token };
}
function idNumber(seed) {
  const digits = `800101${String(seed).padStart(4, '0').slice(-4)}01`;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    let d = Number(digits[i]);
    if ((i + 1) % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}
function psqlGate(statement, readyText, releaseSql, releasedText) {
  const child = spawn('psql', [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  child.stdin.write(`${statement}; select pg_backend_pid(); select '${readyText}';\n`);
  return {
    async ready() {
      await waitFor(() => output.includes(readyText), `${readyText}: ${errors}`);
      return Number(output.split(/\r?\n/).find((line) => /^\d+$/.test(line)));
    },
    async release() {
      child.stdin.write(`${releaseSql}; select '${releasedText}';\n`);
      await waitFor(() => output.includes(releasedText), releasedText);
    },
    close() {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}
const customerGate = (shop, customer) =>
  psqlGate(
    `begin; select private.customer_credit_lock(${q(shop)},${q(customer)})`,
    'CUSTOMER_GATE_READY',
    'commit',
    'CUSTOMER_GATE_RELEASED',
  );
const productGate = (shop, product) =>
  psqlGate(
    `begin; select pg_backend_pid() from public.products where shop_id=${q(shop)} and id=${q(product)} for update`,
    'PRODUCT_GATE_READY',
    'commit',
    'PRODUCT_GATE_RELEASED',
  );
function waiters(pattern) {
  return JSON.parse(
    sql(
      `select coalesce(json_agg(json_build_object('pid',a.pid,'blockers',pg_blocking_pids(a.pid),'query',a.query,'locks',(select coalesce(json_agg(json_build_object('locktype',l.locktype,'relation',c.relname,'mode',l.mode,'granted',l.granted)),'[]'::json) from pg_locks l left join pg_class c on c.oid=l.relation where l.pid=a.pid and not l.granted))),'[]'::json)::text from pg_stat_activity a where a.wait_event_type='Lock' and a.query ilike '%${pattern}%' and a.pid<>pg_backend_pid()`,
    ),
  );
}
let sequence = 0;
function envelope(f, type, payload, actor = f.worker) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: type,
    payloadVersion: type === 'sale.create' ? 3 : 1,
    shopId: f.shopId,
    actorId: actor.id,
    deviceId: f.deviceId,
    localSequence: sequence,
    shopSessionId: f.sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}
function sale(f, customer, actor = f.worker, amount = '1000') {
  const product = f.product;
  return envelope(
    f,
    'sale.create',
    {
      saleId: randomUUID(),
      customerId: customer,
      lines: [
        {
          lineId: randomUUID(),
          productId: product.id,
          pricingMode: 'entered_at_sale',
          quantityThousandths: '1000',
          unitPriceCents: amount,
        },
      ],
      payments: [{ paymentId: randomUUID(), method: 'credit', amountCents: amount }],
    },
    actor,
  );
}
function repayment(f, customer, actor = f.worker, amount = '1000') {
  return envelope(
    f,
    'credit.repayment.record',
    { repaymentId: randomUUID(), customerId: customer, method: 'cash', amountCents: amount },
    actor,
  );
}
async function fixture(label) {
  const owner = await user(`${label}-owner`);
  const worker = await user(`${label}-worker`);
  const secondWorker = await user(`${label}-worker2`);
  const shopId = randomUUID();
  const sessionId = randomUUID();
  const deviceId = randomUUID();
  const deviceIds = {
    [owner.id]: randomUUID(),
    [worker.id]: randomUUID(),
    [secondWorker.id]: randomUUID(),
  };
  assert.equal(
    (await admin('/rest/v1/shops', 'POST', { id: shopId, name: `Hardening ${label}` })).response
      .status,
    201,
  );
  assert.equal(
    (
      await admin('/rest/v1/shop_memberships', 'POST', [
        { shop_id: shopId, user_id: owner.id, role: 'owner' },
        { shop_id: shopId, user_id: worker.id, role: 'worker' },
        { shop_id: shopId, user_id: secondWorker.id, role: 'worker' },
      ])
    ).response.status,
    201,
  );
  await rpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
  await rpc(owner.token, 'set_cash_policy', {
    p_shop_id: shopId,
    p_policy_id: randomUUID(),
    p_petty_cash_target_cents: '0',
    p_banking_weekdays: [3, 6],
  });
  await rpc(owner.token, 'record_opening_cash_float', {
    p_shop_id: shopId,
    p_float_id: randomUUID(),
    p_shop_session_id: sessionId,
    p_amount_cents: '100000',
  });
  await rpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
  const productId = randomUUID();
  const priceId = randomUUID();
  await rpc(owner.token, 'create_product', {
    p_product_id: productId,
    p_shop_id: shopId,
    p_name: `Race ${label}`,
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
  assert.equal(digitalPolicy.code, 'policy_recorded', JSON.stringify(digitalPolicy));
  const f = {
    owner,
    worker,
    secondWorker,
    shopId,
    sessionId,
    deviceId,
    deviceIds,
    product: { id: productId, priceId },
  };
  f.membership = (userId) =>
    sql(
      `select id from public.shop_memberships where shop_id=${q(shopId)} and user_id=${q(userId)} and revoked_at is null`,
    );
  for (const member of [owner, worker, secondWorker]) {
    await rpc(member.token, 'register_device_actor', {
      p_shop_id: shopId,
      p_device_id: deviceIds[member.id],
    });
  }
  f.customer = async (seed, legacy = 0) => {
    const customerId = randomUUID();
    const registered = await rpc(owner.token, 'register_customer', {
      p_shop_id: shopId,
      p_customer_id: customerId,
      p_name: 'Race',
      p_surname: label,
      p_phone: '0821234567',
      p_id_number: idNumber(seed),
      p_identity_inspected: true,
    });
    assert.equal(registered.code, 'registered', JSON.stringify(registered));
    const access = await rpc(owner.token, 'set_customer_credit_access', {
      p_shop_id: shopId,
      p_customer_id: customerId,
      p_request_id: randomUUID(),
      p_credit_enabled: true,
      p_limit_cents: '20000',
      p_expected_version: 1,
    });
    assert.equal(access.code, 'credit_access_recorded', JSON.stringify(access));
    if (legacy) {
      const today = sql('select current_date::text');
      const imported = await rpc(owner.token, 'record_legacy_credit_balance', {
        p_shop_id: shopId,
        p_legacy_balance_id: randomUUID(),
        p_customer_id: customerId,
        p_amount_cents: String(legacy),
        p_known_issued_on: today,
        p_cutover_due_on: null,
      });
      assert.equal(imported.code, 'legacy_credit_recorded', JSON.stringify(imported));
    }
    return customerId;
  };
  return f;
}
function custodyEnvelope(f, actor, type, payload, payloadVersion = 1) {
  const value = envelope(f, type, payload, actor);
  value.actorMembershipId = f.membership(actor.id);
  value.deviceId = f.deviceIds[actor.id];
  value.payloadVersion = payloadVersion;
  return value;
}
async function observeWait(pattern, blockerPid, label) {
  let rows = [];
  try {
    await waitFor(() => {
      rows = waiters(pattern);
      return rows.some((row) => row.blockers.includes(blockerPid));
    }, label);
  } catch (error) {
    const blocked = sql(
      `select coalesce(json_agg(json_build_object('pid',a.pid,'query',a.query,'wait',a.wait_event,'blockers',pg_blocking_pids(a.pid))),'[]'::json)::text from pg_stat_activity a where ${blockerPid}=any(pg_blocking_pids(a.pid)) and a.pid<>pg_backend_pid()`,
    );
    throw new Error(`${error.message}; database waiters=${blocked}`, { cause: error });
  }
  return rows.find((row) => row.blockers.includes(blockerPid));
}
async function finishScenario(before, label) {
  const delta = deadlocks() - before;
  assert.equal(delta, 0, `${label}: no deadlock`);
  return delta;
}

const deadlocksAtStart = deadlocks();
const f = await fixture('forced');
const identityCustomer = await f.customer(1122);
const policyCustomerA = await f.customer(1333);
const policyCustomerB = await f.customer(1444);
const saleRevokeCustomer = await f.customer(1555);
const repayRevokeCustomer = await f.customer(1666, 8000);
const differentCustomerA = await f.customer(1777, 8000);
const differentCustomerB = await f.customer(1888);
const cashRaceCustomer = await f.customer(1999, 8000);

// Sale has acquired the customer advisory lock, then waits on the explicit
// product row gate. Revision must then block behind the sale's customer lock.
{
  const before = deadlocks();
  const lock = productGate(f.shopId, f.product.id);
  let salePid;
  let sell;
  let settledSale;
  try {
    const gatePid = await lock.ready();
    const op = sale(f, identityCustomer);
    sell = rpc(f.worker.token, 'record_digital_sale', { p_envelope: op }).then(
      (result) => ((settledSale = { result }), settledSale),
      (error) => ((settledSale = { error: error.message }), settledSale),
    );
    let waiter;
    try {
      waiter = await observeWait(
        'record_digital_sale',
        gatePid,
        'sale blocked by product gate after customer lock',
      );
    } catch (error) {
      throw new Error(`${error.message}; sale outcome=${JSON.stringify(settledSale)}`, {
        cause: error,
      });
    }
    salePid = waiter.pid;
    assert.ok(!waiter.blockers.includes(gatePid) || waiter.pid !== gatePid);
    const revise = rpc(f.owner.token, 'revise_customer', {
      p_shop_id: f.shopId,
      p_customer_id: identityCustomer,
      p_name: 'Revision after sale lock',
      p_surname: 'Forced',
      p_phone: '0821234567',
      p_id_number: idNumber(1222),
      p_identity_inspected: true,
    });
    const revisionWaiter = await observeWait(
      'revise_customer',
      salePid,
      'identity revision blocked by sale customer advisory lock',
    );
    assert.ok(revisionWaiter.blockers.includes(salePid));
    await lock.release();
    const saleOutcome = await sell;
    if (saleOutcome.error) throw saleOutcome.error;
    const result = saleOutcome.result;
    const revised = await revise;
    assert.equal(result.code, 'sale_recorded', JSON.stringify(result));
    assert.equal(revised.code, 'revised', JSON.stringify(revised));
    assert.equal(
      Number(
        sql(
          `select count(*) from public.sales where shop_id=${q(f.shopId)} and operation_id=${q(op.operationId)} and credit_customer_id=${q(identityCustomer)}`,
        ),
      ),
      1,
    );
    assert.equal(
      Number(
        sql(
          `select count(*) from public.credit_obligations o join public.shop_memberships m on m.id=o.recorded_membership_id and m.shop_id=o.shop_id where o.shop_id=${q(f.shopId)} and o.operation_id=${q(op.operationId)} and o.customer_id=${q(identityCustomer)} and o.recorded_by=${q(f.worker.id)} and m.user_id=${q(f.worker.id)} and m.role='worker'`,
        ),
      ),
      1,
      'sale obligation provenance remains bound to authorized worker/customer',
    );
    assert.ok(
      !JSON.stringify(result).includes(idNumber(1222)),
      'sale result contains no identity data',
    );
    assert.equal(await finishScenario(before, 'sale vs identity'), 0);
    console.log(
      `sale-vs-identity PASS sale_pid=${salePid} revision_blocker=${salePid} locks=${JSON.stringify(revisionWaiter.locks)}`,
    );
  } finally {
    await lock.release().catch(() => {});
    lock.close();
  }
}

// The sale first takes the customer lock and reaches the product gate. The
// Owner's versioned access update waits behind that sale, which records the
// pre-update limit. Then prove the access-first serialization order.
{
  const cA = policyCustomerA;
  const b = deadlocks();
  const lock = productGate(f.shopId, f.product.id);
  try {
    const gatePid = await lock.ready();
    const op = sale(f, cA);
    const pendingSale = rpc(f.worker.token, 'record_digital_sale', { p_envelope: op });
    const saleWaiter = await observeWait('record_digital_sale', gatePid, 'sale product gate');
    const accessUpdate = rpc(f.owner.token, 'set_customer_credit_access', {
      p_shop_id: f.shopId,
      p_customer_id: cA,
      p_request_id: randomUUID(),
      p_credit_enabled: true,
      p_limit_cents: '123456',
      p_expected_version: 2,
    });
    const accessWaiter = await observeWait(
      'set_customer_credit_access',
      saleWaiter.pid,
      'customer access waits on customer lock held by sale',
    );
    assert.ok(accessWaiter.blockers.includes(saleWaiter.pid));
    await lock.release();
    const saleResult = await pendingSale;
    const accessResult = await accessUpdate;
    assert.equal(saleResult.code, 'sale_recorded');
    assert.equal(accessResult.code, 'credit_access_recorded');
    assert.equal(
      sql(
        `select effective_limit_cents_applied::text from public.credit_obligations where shop_id=${q(f.shopId)} and operation_id=${q(op.operationId)}`,
      ),
      '20000',
    );
    const cB = policyCustomerB;
    const accessFirst = await rpc(f.owner.token, 'set_customer_credit_access', {
      p_shop_id: f.shopId,
      p_customer_id: cB,
      p_request_id: randomUUID(),
      p_credit_enabled: true,
      p_limit_cents: '234567',
      p_expected_version: 2,
    });
    assert.equal(accessFirst.code, 'credit_access_recorded');
    const nextSale = await rpc(f.worker.token, 'record_digital_sale', { p_envelope: sale(f, cB) });
    assert.equal(nextSale.code, 'sale_recorded');
    assert.equal(
      sql(
        `select effective_limit_cents_applied::text from public.credit_obligations where shop_id=${q(f.shopId)} and operation_id=${q(nextSale.operationId)}`,
      ),
      '234567',
    );
    assert.equal(await finishScenario(b, 'customer access vs sale'), 0);
    console.log(
      `customer-access-vs-sale PASS orderA_blocker=${saleWaiter.pid} lock=${JSON.stringify(accessWaiter.locks)} orderB=access-committed-first`,
    );
  } finally {
    await lock.release().catch(() => {});
    lock.close();
  }
}

// Revoke after the operation's live membership share lock; both sale and
// repayment must finish before the membership update can commit.
async function revokeAfterAuthorizedOperation(kind, actor, customerId) {
  const before = deadlocks();
  const gate = customerGate(f.shopId, customerId);
  let pending;
  try {
    const gatePid = await gate.ready();
    const op = kind === 'sale' ? sale(f, customerId, actor) : repayment(f, customerId, actor);
    pending = rpc(actor.token, kind === 'sale' ? 'record_digital_sale' : 'record_credit_repayment', {
      p_envelope: op,
    });
    const opWaiter = await observeWait(
      kind === 'sale' ? 'record_digital_sale' : 'record_credit_repayment',
      gatePid,
      `${kind} waits after membership authorization`,
    );
    const patch = admin(`/rest/v1/shop_memberships?id=eq.${f.membership(actor.id)}`, 'PATCH', {
      revoked_at: new Date().toISOString(),
    });
    const revokeWaiter = await observeWait(
      'shop_memberships',
      opWaiter.pid,
      `revoke waits behind in-flight ${kind}`,
    );
    assert.ok(revokeWaiter.blockers.includes(opWaiter.pid));
    await gate.release();
    const result = await pending;
    const revoked = await patch;
    assert.equal(result.state, 'accepted', JSON.stringify(result));
    assert.ok([200, 204].includes(revoked.response.status), revoked.raw);
    assert.equal(await finishScenario(before, `revoke vs ${kind} order A`), 0);
    console.log(
      `revoke-vs-${kind}-A PASS operation_pid=${opWaiter.pid} revoke_blocker=${opWaiter.pid} lock=${JSON.stringify(revokeWaiter.locks)}`,
    );
    return op;
  } finally {
    await gate.release().catch(() => {});
    gate.close();
  }
}
await revokeAfterAuthorizedOperation('sale', f.worker, saleRevokeCustomer);
const saleDeniedBefore = Number(
  sql(`select count(*) from public.sales where shop_id=${q(f.shopId)}`),
);
const saleDenied = await request('/rest/v1/rpc/create_sale', {
  token: f.worker.token,
  method: 'POST',
  body: { p_envelope: sale(f, saleRevokeCustomer) },
});
assert.equal(saleDenied.response.status, 403, JSON.stringify(saleDenied.body));
assert.match(saleDenied.body.message, /not_authorized/);
assert.equal(
  Number(sql(`select count(*) from public.sales where shop_id=${q(f.shopId)}`)),
  saleDeniedBefore,
);
console.log('revoke-vs-sale-B PASS stale JWT denied with zero sale effects');

await revokeAfterAuthorizedOperation('repayment', f.secondWorker, repayRevokeCustomer);
const repBefore = Number(
  sql(`select count(*) from public.credit_repayments where shop_id=${q(f.shopId)}`),
);
const allocBefore = Number(
  sql(`select count(*) from public.credit_repayment_allocations where shop_id=${q(f.shopId)}`),
);
const cashBefore = Number(
  sql(`select count(*) from public.cash_movements where shop_id=${q(f.shopId)}`),
);
const repDenied = await request('/rest/v1/rpc/record_credit_repayment', {
  token: f.secondWorker.token,
  method: 'POST',
  body: { p_envelope: repayment(f, repayRevokeCustomer, f.secondWorker) },
});
assert.equal(repDenied.response.status, 403, JSON.stringify(repDenied.body));
assert.match(repDenied.body.message, /not_authorized/);
assert.equal(
  Number(sql(`select count(*) from public.credit_repayments where shop_id=${q(f.shopId)}`)),
  repBefore,
);
assert.equal(
  Number(
    sql(`select count(*) from public.credit_repayment_allocations where shop_id=${q(f.shopId)}`),
  ),
  allocBefore,
);
assert.equal(
  Number(sql(`select count(*) from public.cash_movements where shop_id=${q(f.shopId)}`)),
  cashBefore,
);
console.log('revoke-vs-repayment-B PASS stale JWT denied with zero repayment effects');

const activeWorkerAfterRevocations = await user('active-worker-after-revocations');
const activeWorkerMembership = await admin('/rest/v1/shop_memberships', 'POST', {
  shop_id: f.shopId,
  user_id: activeWorkerAfterRevocations.id,
  role: 'worker',
});
assert.equal(activeWorkerMembership.response.status, 201, activeWorkerMembership.raw);
f.deviceIds[activeWorkerAfterRevocations.id] = randomUUID();
await rpc(activeWorkerAfterRevocations.token, 'register_device_actor', {
  p_shop_id: f.shopId,
  p_device_id: f.deviceIds[activeWorkerAfterRevocations.id],
});

// Explicit two-customer/two-shop advisory key separation using real blocked
// writers and PostgreSQL blocker lists.
{
  const before = deadlocks();
  const cA = differentCustomerA;
  const cB = differentCustomerB;
  const gate = customerGate(f.shopId, cA);
  try {
    const gatePid = await gate.ready();
    const repayOp = repayment(f, cA, f.owner); // owner remains active
    const pendingRep = rpc(f.owner.token, 'record_credit_repayment', { p_envelope: repayOp });
    const repWaiter = await observeWait(
      'record_credit_repayment',
      gatePid,
      'repayment A waits on its customer gate',
    );
    const saleOp = sale(f, cB, activeWorkerAfterRevocations);
    const pendingSale = rpc(activeWorkerAfterRevocations.token, 'record_digital_sale', {
      p_envelope: saleOp,
    });
    const saleWaiter = await observeWait(
      'record_digital_sale',
      repWaiter.pid,
      'customer B sale waits only on shared session lock',
    );
    assert.ok(
      saleWaiter.blockers.includes(repWaiter.pid),
      'shared session row is the observed blocker',
    );
    assert.ok(
      Number(
        sql(
          `select count(*) from pg_locks l join pg_class c on c.oid=l.relation where l.pid=${repWaiter.pid} and l.granted and c.relname='shop_sessions' and l.mode='RowShareLock'`,
        ),
      ) > 0,
      'repayment blocker holds the session row lock class',
    );
    assert.ok(
      !saleWaiter.blockers.includes(gatePid),
      'customer A advisory gate does not block customer B',
    );
    assert.equal(
      Number(
        sql(
          `select count(*) from pg_locks where pid=${saleWaiter.pid} and locktype='advisory' and not granted`,
        ),
      ),
      0,
      'no customer advisory lock wait for customer B',
    );
    await gate.release();
    const [r, s] = await Promise.all([pendingRep, pendingSale]);
    assert.equal(r.state, 'accepted');
    assert.equal(s.state, 'accepted');
    assert.equal(await finishScenario(before, 'different customers'), 0);
    console.log(
      `different-customer PASS session_row_blocker=${repWaiter.pid} customer_advisory_blockers=0`,
    );
  } finally {
    await gate.release().catch(() => {});
    gate.close();
  }
}

// Distinct shops have distinct customer advisory keys and session rows. Prove
// both transactions wait only on their own deliberately held customer gate.
{
  const before = deadlocks();
  const other = await fixture('other-shop');
  const otherCustomer = await other.customer(2111);
  const sameIdA = await rpc(f.owner.token, 'register_customer', {
    p_shop_id: f.shopId,
    p_customer_id: randomUUID(),
    p_name: 'Scoped',
    p_surname: 'Identity',
    p_phone: '0821234567',
    p_id_number: idNumber(2222),
    p_identity_inspected: true,
  });
  const sameIdB = await rpc(other.owner.token, 'register_customer', {
    p_shop_id: other.shopId,
    p_customer_id: randomUUID(),
    p_name: 'Scoped',
    p_surname: 'Identity',
    p_phone: '0821234567',
    p_id_number: idNumber(2222),
    p_identity_inspected: true,
  });
  assert.equal(sameIdA.code, 'registered');
  assert.equal(sameIdB.code, 'registered', 'identity blind reservation is shop scoped');
  const gateA = customerGate(f.shopId, policyCustomerB);
  const gateB = customerGate(other.shopId, otherCustomer);
  try {
    const [pidA, pidB] = await Promise.all([gateA.ready(), gateB.ready()]);
    const opA = sale(f, policyCustomerB, activeWorkerAfterRevocations);
    const opB = sale(other, otherCustomer, other.worker);
    const pendingA = rpc(activeWorkerAfterRevocations.token, 'record_digital_sale', { p_envelope: opA });
    const pendingB = rpc(other.worker.token, 'record_digital_sale', { p_envelope: opB });
    const waiterA = await observeWait('record_digital_sale', pidA, 'shop A sale gate');
    const waiterB = await observeWait('record_digital_sale', pidB, 'shop B sale gate');
    assert.ok(!waiterA.blockers.includes(pidB));
    assert.ok(!waiterB.blockers.includes(pidA));
    await Promise.all([gateA.release(), gateB.release()]);
    assert.equal((await pendingA).code, 'sale_recorded');
    assert.equal((await pendingB).code, 'sale_recorded');
    assert.equal(
      (
        await rpc(f.owner.token, 'get_customer_credit_position', {
          p_shop_id: other.shopId,
          p_customer_id: otherCustomer,
        })
      ).code,
      'customer_unavailable',
    );
    assert.equal(
      Number(
        sql(
          `select count(*) from public.credit_obligations where shop_id=${q(f.shopId)} and customer_id=${q(otherCustomer)}`,
        ),
      ),
      0,
    );
    assert.equal(
      Number(
        sql(
          `select count(*) from public.credit_obligations where shop_id=${q(other.shopId)} and customer_id=${q(policyCustomerB)}`,
        ),
      ),
      0,
    );
    assert.equal(await finishScenario(before, 'different shops'), 0);
    console.log(
      `different-shop PASS gateA=${pidA} gateB=${pidB} locksA=${JSON.stringify(waiterA.locks)} locksB=${JSON.stringify(waiterB.locks)} cross-shop-blockers=0 foreign-reader=unavailable`,
    );
  } finally {
    await gateA.release().catch(() => {});
    await gateB.release().catch(() => {});
    gateA.close();
    gateB.close();
  }
}

// Cash repayment obtains the session FOR UPDATE lock while waiting on the
// customer gate; the deposit then waits on that same session and sees the
// committed repayment in its expected-cash calculation.
{
  const before = deadlocks();
  const expectedDeposit = sql(
    `select (100000 + coalesce(sum(delta_cents::numeric),0) + 1000)::text from public.cash_movements where shop_id=${q(f.shopId)} and shop_session_id=${q(f.sessionId)}`,
  );
  const requestId = randomUUID();
  const depositRequest = await rpc(activeWorkerAfterRevocations.token, 'cash_deposit_command', {
    p_envelope: custodyEnvelope(
      f,
      activeWorkerAfterRevocations,
      'cash_deposit.request',
      { requestId, amountCents: expectedDeposit },
    ),
  });
  assert.equal(depositRequest.state, 'accepted', JSON.stringify(depositRequest));
  const depositApproval = await rpc(f.owner.token, 'cash_deposit_command', {
    p_envelope: custodyEnvelope(
      f,
      f.owner,
      'cash_deposit.decision',
      {
        requestId,
        decision: 'approve',
        amountCents: expectedDeposit,
        custodianUserId: activeWorkerAfterRevocations.id,
      },
    ),
  });
  assert.equal(depositApproval.state, 'accepted', JSON.stringify(depositApproval));
  const gate = customerGate(f.shopId, cashRaceCustomer);
  try {
    const gatePid = await gate.ready();
    const repaymentOp = repayment(f, cashRaceCustomer, f.owner);
    const pendingRepayment = rpc(f.owner.token, 'record_credit_repayment', {
      p_envelope: repaymentOp,
    });
    const repaymentWaiter = await observeWait(
      'record_credit_repayment',
      gatePid,
      'cash repayment customer gate',
    );
    const depositOp = custodyEnvelope(
      f,
      activeWorkerAfterRevocations,
      'bank_deposit.record',
      {
        depositId: randomUUID(),
        requestId,
        custodianUserId: activeWorkerAfterRevocations.id,
        amountCents: expectedDeposit,
      },
      2,
    );
    const pendingDeposit = rpc(activeWorkerAfterRevocations.token, 'bank_deposit_record', {
      p_envelope: depositOp,
    });
    const depositWaiter = await observeWait(
      'bank_deposit_record',
      repaymentWaiter.pid,
      'deposit waits on repayment session lock',
    );
    assert.ok(depositWaiter.blockers.includes(repaymentWaiter.pid));
    await gate.release();
    const [repResult, depositResult] = await Promise.all([pendingRepayment, pendingDeposit]);
    assert.equal(repResult.code, 'repayment_recorded', JSON.stringify(repResult));
    assert.equal(depositResult.code, 'cash_handed_over', JSON.stringify(depositResult));
    assert.equal(
      sql(
        `select expected_deposit_cents::text from public.bank_deposits where shop_id=${q(f.shopId)} and id=${q(depositOp.payload.depositId)}`,
      ),
      expectedDeposit,
    );
    assert.equal(
      sql(
        `select 100000 + coalesce(sum(delta_cents::numeric),0) from public.cash_movements where shop_id=${q(f.shopId)} and shop_session_id=${q(f.sessionId)}`,
      ),
      '0',
      'opening float plus all repayments less deposit ends at zero',
    );
    assert.equal(await finishScenario(before, 'cash repayment vs deposit'), 0);
    console.log(
      `cash-repayment-vs-deposit PASS blocker=${repaymentWaiter.pid} lock=${JSON.stringify(depositWaiter.locks)} expected-deposit=${expectedDeposit} deadlock-delta=0`,
    );
  } finally {
    await gate.release().catch(() => {});
    gate.close();
  }
}

assert.equal(
  deadlocks() - deadlocksAtStart,
  0,
  'entire new hardening race suite adds zero deadlocks',
);
console.log('New Sprint 9.7 hardening race scenarios passed.');
