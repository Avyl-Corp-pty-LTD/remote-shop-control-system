import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';
import { isResumeRpc, withCurrentClosingAttempt } from './resume-shop-trading.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
assert.equal(dbUrl.protocol, 'postgresql:');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(dbUrl.hostname));
assert.equal(dbUrl.port, env.E2E_TARGET_KIND === 'internal' ? env.E2E_DB_PORT : '54442');
assert.equal(dbUrl.pathname, '/postgres');
const anonKey = env.ANON_KEY;
const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey);

async function request(path, { token = anonKey, key = anonKey, method = 'GET', body } = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(method !== 'GET' ? { Prefer: 'return=representation' } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  return { response, body: await response.json().catch(() => null) };
}
const admin = (path, method = 'GET', body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
const rpc = async (token, name, args) => {
  if (isResumeRpc(name)) args = withCurrentClosingAttempt(args, dbScalar);
  return request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
};
const trustedRpc = async (name, args) => {
  const response = await request(`/rest/v1/rpc/${name}`, {
    token: serviceKey,
    key: serviceKey,
    method: 'POST',
    body: args,
  });
  assert.equal(response.response.status, 200, `${name}: ${JSON.stringify(response.body)}`);
  return value(response.body);
};
function value(body) {
  return Array.isArray(body) ? body[0] : body;
}
async function call(token, name, args) {
  const response = await rpc(token, name, args);
  assert.equal(response.response.status, 200, `${name}: ${JSON.stringify(response.body)}`);
  return value(response.body);
}
async function rows(view, query) {
  const response = await admin(`/rest/v1/${view}?${query}`);
  assert.equal(response.response.status, 200, JSON.stringify(response.body));
  return response.body;
}
async function newUser(prefix) {
  const email = `cash-race-${prefix}-${randomUUID()}@example.test`;
  const password = `Race-${randomUUID()}-Aa9!`;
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

const owner = await newUser('owner');
const worker = await newUser('worker');
const businessDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Johannesburg',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
function syntheticSaId() {
  const digits = `800101${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}0${Math.floor(Math.random() * 10)}`;
  let sum = 0;
  for (let index = 0; index < 12; index += 1) {
    let digit = Number(digits[index]);
    if ((index + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

let activationGateEnabled = false;
async function fixture(
  label,
  {
    openingCents = '100000',
    cashControl = true,
    activated = false,
    salePriceCents,
    emergencyProduct = false,
  } = {},
) {
  const shopId = randomUUID();
  const sessionId = randomUUID();
  const created = await admin('/rest/v1/shops', 'POST', {
    id: shopId,
    name: `Cash transition race ${label} ${randomUUID()}`,
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  let ownerMembershipId;
  let workerMembershipId;
  for (const [member, role] of [
    [owner, 'owner'],
    [worker, 'worker'],
  ]) {
    const membership = await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: shopId,
      user_id: member.id,
      role,
    });
    assert.equal(membership.response.status, 201, JSON.stringify(membership.body));
    const membershipRow = Array.isArray(membership.body) ? membership.body[0] : membership.body;
    if (member === worker) workerMembershipId = membershipRow.id;
    if (member === owner) ownerMembershipId = membershipRow.id;
  }
  const f = {
    shopId,
    sessionId,
    productId: null,
    productPriceId: null,
    saleStocked: false,
    physicalProductId: null,
    physicalProductStocked: false,
    ownerMembershipId,
    workerMembershipId,
  };
  if (salePriceCents !== undefined) await createCashSaleProduct(f, salePriceCents);
  if (emergencyProduct) await createEmergencyProduct(f);
  await call(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
  if (cashControl) {
    await call(owner.token, 'set_cash_policy', {
      p_shop_id: shopId,
      p_policy_id: randomUUID(),
      p_petty_cash_target_cents: '0',
      p_banking_weekdays: [3, 6],
    });
    await call(owner.token, 'record_opening_cash_float', {
      p_shop_id: shopId,
      p_float_id: randomUUID(),
      p_shop_session_id: sessionId,
      p_amount_cents: openingCents,
    });
  }
  await call(owner.token, 'activate_shop_session', { p_session_id: sessionId });
  if (f.productId) {
    await seedInitialInventory(f, [{ productId: f.productId, quantity: '5000' }]);
    f.saleStocked = true;
  }
  if (f.physicalProductId) {
    await seedInitialInventory(f, [{ productId: f.physicalProductId, quantity: '0' }]);
    f.physicalProductStocked = true;
  }
  if (activated) {
    if (!activationGateEnabled) {
      await trustedRpc('enable_closing_regime_activation', {
        p_capability_version: 'cash-concurrency-11.5-v1',
        p_enabled_by: owner.id,
      });
      activationGateEnabled = true;
    }
    await trustedRpc('activate_stock_count_regime', {
      p_shop_id: shopId,
      p_activated_by: owner.id,
    });
  }
  return f;
}

async function createCashSaleProduct(f, priceCents) {
  if (f.productId) {
    assert.equal(f.productPriceCents, priceCents, 'sale fixture price is stable per shop');
    return;
  }
  f.productId = randomUUID();
  f.productPriceId = randomUUID();
  f.productPriceCents = priceCents;
  await call(owner.token, 'create_product', {
    p_product_id: f.productId,
    p_shop_id: f.shopId,
    p_name: `Cash lock sale ${randomUUID()}`,
    p_kind: 'physical',
    p_unit_code: 'each',
    p_pricing_mode: 'fixed',
    p_price_id: f.productPriceId,
    p_price_cents: priceCents,
  });
}

async function createEmergencyProduct(f) {
  if (f.physicalProductId) return;
  f.physicalProductId = randomUUID();
  await call(owner.token, 'create_product', {
    p_product_id: f.physicalProductId,
    p_shop_id: f.shopId,
    p_name: `Cash lock emergency item ${randomUUID()}`,
    p_kind: 'physical',
    p_unit_code: 'each',
    p_pricing_mode: 'not_for_sale',
    p_price_id: null,
    p_price_cents: null,
  });
}

async function seedInitialInventory(f, lines) {
  const opening = envelope(f, 'inventory.opening_balance', {
    openingId: randomUUID(),
    lines: lines.map(({ productId, quantity }) => ({
      lineId: randomUUID(),
      productId,
      quantityThousandths: quantity,
    })),
  });
  opening.actorId = owner.id;
  opening.actorMembershipId = f.ownerMembershipId;
  const opened = await call(owner.token, 'inventory_opening_balance', { p_envelope: opening });
  assert.deepEqual([opened.state, opened.code], ['accepted', 'opening_recorded']);
}

async function seedRepaymentCustomer(f, label) {
  let customerId;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    customerId = randomUUID();
    const registration = await call(owner.token, 'register_customer', {
      p_shop_id: f.shopId,
      p_customer_id: customerId,
      p_name: 'Concurrency',
      p_surname: label,
      p_phone: '0821234567',
      p_id_number: syntheticSaId(),
      p_identity_inspected: true,
    });
    if (registration.code === 'registered') break;
    assert.equal(registration.code, 'customer_already_registered');
  }
  const obligation = await call(owner.token, 'record_legacy_credit_balance', {
    p_shop_id: f.shopId,
    p_legacy_balance_id: randomUUID(),
    p_customer_id: customerId,
    p_amount_cents: '5000',
    p_known_issued_on: null,
    p_cutover_due_on: businessDate,
  });
  assert.equal(obligation.code, 'legacy_credit_recorded');
  return customerId;
}

const tokenFor = (operation) =>
  operation.operationType === 'expense.record' ||
  operation.operationType === 'purchase.record_emergency'
    ? owner.token
    : worker.token;

function envelope(
  f,
  type,
  payload,
  { deviceId = randomUUID(), localSequence = 1, payloadVersion = 1 } = {},
) {
  return {
    envelopeVersion: 1,
    operationId: randomUUID(),
    operationType: type,
    payloadVersion,
    shopId: f.shopId,
    // Sprint 11.3: Worker expense v1 is denied, so v1 expense locking is exercised as Owner v1.
    actorId:
      type === 'expense.record' ||
      type === 'purchase.record_emergency' ||
      type === 'cash_deposit.decision'
        ? owner.id
        : worker.id,
    actorMembershipId:
      type === 'expense.record' ||
      type === 'purchase.record_emergency' ||
      type === 'cash_deposit.decision'
        ? f.ownerMembershipId
        : f.workerMembershipId,
    deviceId,
    localSequence,
    shopSessionId: f.sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
    ...(type === 'purchase.record_emergency' ? { actorMembershipId: f.ownerMembershipId } : {}),
  };
}
const expenseEnvelope = (f, amountCents = '1000', paymentSource = 'till_cash') =>
  envelope(f, 'expense.record', {
    expenseId: randomUUID(),
    categoryCode: 'utilities',
    description: 'Session transition race expense',
    amountCents,
    paymentSource,
  });
async function approvedCustodyDepositEnvelope(f) {
  const requestId = randomUUID();
  const amountCents = '1000';
  await call(worker.token, 'cash_deposit_command', {
    p_envelope: envelope(f, 'cash_deposit.request', { requestId, amountCents }),
  });
  await call(owner.token, 'cash_deposit_command', {
    p_envelope: envelope(f, 'cash_deposit.decision', {
      requestId,
      decision: 'approve',
      amountCents,
      custodianUserId: owner.id,
    }),
  });
  return envelope(
    f,
    'bank_deposit.record',
    { depositId: randomUUID(), requestId, custodianUserId: owner.id, amountCents },
    { payloadVersion: 2 },
  );
}
const repaymentEnvelope = (f, customerId) =>
  envelope(f, 'credit.repayment.record', {
    repaymentId: randomUUID(),
    customerId,
    method: 'cash',
    amountCents: '1000',
  });
const countEnvelope = (f, supersedesCountId) =>
  envelope(f, 'cash.count', {
    countId: randomUUID(),
    countedCents: '100000',
    ...(supersedesCountId ? { supersedesCountId } : {}),
  });
function activatedCountEnvelope(f, blindContext) {
  const operation = envelope(f, 'cash.count', {
    countId: randomUUID(),
    countedCents: '0',
    blindContext,
    localPhysicalOperationAttestation: {
      queued: 0,
      leased: 0,
      awaitingDependencies: 0,
      needsAttention: 0,
      rejected: 0,
      localRecovery: 0,
    },
  });
  operation.payloadVersion = 2;
  return operation;
}
async function closeBlindAndReadExpected(f) {
  const context = await call(worker.token, 'get_cash_count_context', {
    p_shop_id: f.shopId,
    p_session_id: f.sessionId,
  });
  const operation = activatedCountEnvelope(f, context);
  const counted = await call(worker.token, 'cash_count', { p_envelope: operation });
  assert.deepEqual([counted.state, counted.code], ['accepted', 'cash_counted']);
  const result = await call(worker.token, 'get_cash_count_result', {
    p_shop_id: f.shopId,
    p_session_id: f.sessionId,
  });
  return { operation, result };
}
async function saleEnvelope(f, amountCents) {
  await createCashSaleProduct(f, amountCents);
  if (!f.saleStocked) {
    await seedInitialInventory(f, [{ productId: f.productId, quantity: '5000' }]);
    f.saleStocked = true;
  }
  const operation = envelope(f, 'sale.create', {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: f.productId,
        pricingMode: 'fixed',
        quantityThousandths: '1000',
        priceId: f.productPriceId,
        expectedLineTotalCents: amountCents,
      },
    ],
    payments: [{ paymentId: randomUUID(), method: 'cash', amountCents }],
  });
  operation.payloadVersion = 2;
  return operation;
}
async function mixedSaleEnvelope(f) {
  const totalCents = '2000';
  await createCashSaleProduct(f, totalCents);
  if (!f.saleStocked) {
    await seedInitialInventory(f, [{ productId: f.productId, quantity: '5000' }]);
    f.saleStocked = true;
  }
  const operation = envelope(f, 'sale.create', {
    saleId: randomUUID(),
    lines: [
      {
        lineId: randomUUID(),
        productId: f.productId,
        pricingMode: 'fixed',
        quantityThousandths: '1000',
        priceId: f.productPriceId,
        expectedLineTotalCents: totalCents,
      },
    ],
    payments: [
      { paymentId: randomUUID(), method: 'cash', amountCents: '1000' },
      { paymentId: randomUUID(), method: 'card', amountCents: '1000', terminalApproved: true },
    ],
  });
  operation.payloadVersion = 2;
  return operation;
}
async function emergencyPurchaseEnvelope(f, clientCreatedAt = new Date().toISOString()) {
  await createEmergencyProduct(f);
  if (!f.physicalProductStocked) {
    await seedInitialInventory(f, [{ productId: f.physicalProductId, quantity: '0' }]);
    f.physicalProductStocked = true;
  }
  const op = envelope(f, 'purchase.record_emergency', {
    purchaseId: randomUUID(),
    receiptId: randomUUID(),
    supplierName: 'Local emergency supplier',
    reason: 'urgent_restock',
    paymentSource: 'till_cash',
    paymentAmountCents: '1000',
    lines: [
      {
        purchaseLineId: randomUUID(),
        receiptLineId: randomUUID(),
        productId: f.physicalProductId,
        quantityThousandths: '1000',
        lineCostCents: '1000',
      },
    ],
  });
  op.payloadVersion = 2;
  op.clientCreatedAt = clientCreatedAt;
  return op;
}

function startAdvisoryController() {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (errors += chunk));
  child.stdin.write("select pg_advisory_lock(82183201,1); select 'CASH_HOLD_READY';\n");
  return {
    child,
    output: () => output,
    errors: () => errors,
    send: (sql) => child.stdin.write(`${sql}\n`),
    close: () => {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}
function startShopRowBlocker(shopId) {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (errors += chunk));
  child.stdin.write(
    `begin; select id from public.shops where id='${shopId}' for update; select 'REVIEW_SHOP_LOCK_HELD';\n`,
  );
  return {
    child,
    output: () => output,
    errors: () => errors,
    send: (sql) => child.stdin.write(`${sql}\n`),
    close: () => {
      child.stdin.end();
      child.kill('SIGTERM');
    },
  };
}
function dbScalar(sql) {
  return execFileSync(
    'psql',
    [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', sql],
    {
      encoding: 'utf8',
    },
  ).trim();
}
async function waitFor(predicate, label, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function waitForDbWait(fragment, event, label) {
  const escaped = fragment.replaceAll("'", "''");
  await waitFor(
    () =>
      dbScalar(
        `select count(*) from pg_stat_activity where wait_event_type='Lock' and query ilike '%${escaped}%' and (${
          event === 'advisory' ? "wait_event='advisory'" : 'true'
        })`,
      ) !== '0',
    label,
  );
}
async function waitingBackendPid(fragment, event, label) {
  const escaped = fragment.replaceAll("'", "''");
  let pid = '';
  await waitFor(() => {
    pid = dbScalar(
      `select pid::text from pg_stat_activity where wait_event_type='Lock' and query ilike '%${escaped}%' and ${
        event === 'advisory' ? "wait_event='advisory'" : "wait_event<>'advisory'"
      } order by query_start desc limit 1`,
    );
    return pid !== '';
  }, label);
  return Number(pid);
}
function probeSessionShareNowait(sessionId) {
  const probe = `DO $probe$ DECLARE caught_state text; BEGIN
    BEGIN
      PERFORM s.id FROM public.shop_sessions s WHERE s.id='${sessionId}'::uuid FOR SHARE NOWAIT;
      RAISE NOTICE 'SESSION_SHARE_NOWAIT=ACQUIRED';
    EXCEPTION WHEN lock_not_available THEN
      GET STACKED DIAGNOSTICS caught_state = RETURNED_SQLSTATE;
      RAISE NOTICE 'SESSION_SHARE_NOWAIT=BLOCKED:%', caught_state;
    END;
  END $probe$;`;
  const result = spawnSync(
    'psql',
    [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', probe],
    {
      encoding: 'utf8',
    },
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  assert.equal(result.status, 0, `session lock probe failed: ${output}`);
  if (output.includes('SESSION_SHARE_NOWAIT=BLOCKED:55P03')) {
    return { state: 'blocked', sqlstate: '55P03' };
  }
  assert.ok(output.includes('SESSION_SHARE_NOWAIT=ACQUIRED'), output);
  return { state: 'acquired', sqlstate: null };
}
function assertBlockedBySessionWriter(firstPid, secondPid, sessionId) {
  const blocking = JSON.parse(
    dbScalar(`select array_to_json(pg_blocking_pids(${secondPid}))::text`),
  );
  assert.ok(
    blocking.includes(firstPid),
    `contender PID ${secondPid} blockers ${JSON.stringify(blocking)} include held writer PID ${firstPid}`,
  );
  const ungrantedLocks = Number(
    dbScalar(`select count(*) from pg_locks where pid=${secondPid} and not granted`),
  );
  assert.ok(ungrantedLocks > 0, `contender PID ${secondPid} has an ungranted PostgreSQL lock`);
  const sessionRelationLocks = Number(
    dbScalar(
      `select count(*) from pg_locks where pid in (${firstPid},${secondPid}) and relation='public.shop_sessions'::regclass and mode='RowShareLock' and granted`,
    ),
  );
  assert.equal(
    sessionRelationLocks,
    2,
    'both transactions have the shop_sessions row-lock table mode while the waiter is blocked',
  );
  const waiter = dbScalar(
    `select wait_event_type||':'||wait_event from pg_stat_activity where pid=${secondPid}`,
  );
  assert.match(waiter, /^Lock:/, 'contender backend remains in a PostgreSQL lock wait');
  assert.ok(sessionId, 'the direct NOWAIT probe separately verified this exact session row');
  return { firstPid, secondPid, blockingPids: blocking, ungrantedLocks, waiter };
}
async function heldOperationFirst(f, kind, operation, transitionName, transitionArgs) {
  const controller = startAdvisoryController();
  try {
    await waitFor(
      () => controller.output().includes('CASH_HOLD_READY'),
      'advisory barrier acquisition',
    );
    const heldPromise = rpc(tokenFor(operation), 'cash_with_session_hold_local', {
      p_envelope: operation,
      p_hold_kind: kind,
    });
    const holdReached = waitForDbWait(
      'cash_with_session_hold_local',
      'advisory',
      `${kind} RPC to reach fixture hold`,
    );
    const early = await Promise.race([
      heldPromise.then((response) => ({ response })),
      holdReached.then(() => null),
    ]);
    if (early) {
      assert.fail(
        `${kind} RPC completed before the fixture hold (${early.response.response.status}): ${JSON.stringify(early.response.body)}`,
      );
    }
    const transitionPromise = rpc(owner.token, transitionName, transitionArgs);
    const transitionWait = waitForDbWait(
      transitionName,
      'lock',
      `${transitionName} to wait for the held session row`,
    );
    const earlyTransition = await Promise.race([
      transitionPromise.then((response) => ({ response })),
      transitionWait.then(() => null),
    ]);
    if (earlyTransition) {
      assert.fail(
        `${transitionName} completed before the held writer released the session (${earlyTransition.response.response.status}): ${JSON.stringify(earlyTransition.response.body)}`,
      );
    }
    controller.send("select pg_advisory_unlock(82183201,1); select 'CASH_HOLD_RELEASED';");
    const [heldResponse, transitionResponse] = await Promise.all([heldPromise, transitionPromise]);
    assert.equal(
      heldResponse.response.status,
      200,
      `${kind}: ${JSON.stringify(heldResponse.body)}`,
    );
    assert.equal(
      transitionResponse.response.status,
      200,
      `${transitionName}: ${JSON.stringify(transitionResponse.body)}`,
    );
    return {
      operation: value(heldResponse.body),
      transition: value(transitionResponse.body),
      waited: true,
    };
  } finally {
    controller.send('select pg_advisory_unlock(82183201,1);');
    controller.close();
  }
}
async function heldSessionTransitionFirst(
  f,
  wrapperName,
  wrapperArgs,
  contenderName,
  contenderArgs,
) {
  const controller = startAdvisoryController();
  try {
    await waitFor(() => controller.output().includes('CASH_HOLD_READY'), 'session race barrier');
    const heldPromise = rpc(owner.token, wrapperName, wrapperArgs);
    await waitForDbWait(wrapperName, 'advisory', `${wrapperName} to reach held transition`);
    const contenderPromise = rpc(owner.token, contenderName, contenderArgs);
    await waitForDbWait(contenderName, 'lock', `${contenderName} to wait on the session row`);
    controller.send("select pg_advisory_unlock(82183201,1); select 'CASH_HOLD_RELEASED';");
    const [held, contender] = await Promise.all([heldPromise, contenderPromise]);
    return { held, contender };
  } finally {
    controller.send('select pg_advisory_unlock(82183201,1);');
    controller.close();
  }
}
async function heldCashWriterFirst(
  f,
  kind,
  firstOperation,
  secondOperation,
  { expectedSessionLock = 'exclusive', expectContenderWait = true } = {},
) {
  const rpcName = {
    'sale.create': 'create_sale',
    'expense.record': 'expense_record',
    'bank_deposit.record': 'bank_deposit_record',
  };
  const controller = startAdvisoryController();
  try {
    assert.notEqual(
      firstOperation.deviceId,
      secondOperation.deviceId,
      'concurrent contenders must use distinct devices so device creation cannot serialize them',
    );
    await waitFor(
      () => controller.output().includes('CASH_HOLD_READY'),
      'advisory barrier acquisition',
    );
    const firstPromise = rpc(tokenFor(firstOperation), 'cash_with_session_hold_local', {
      p_envelope: firstOperation,
      p_hold_kind: kind,
    });
    const holdReached = waitForDbWait(
      'cash_with_session_hold_local',
      'advisory',
      `${kind} writer reaches fixture hold`,
    );
    const early = await Promise.race([
      firstPromise.then((response) => ({ response })),
      holdReached.then(() => null),
    ]);
    if (early) {
      assert.fail(
        `${kind} writer completed before the fixture hold (${early.response.response.status}): ${JSON.stringify(early.response.body)}`,
      );
    }
    const firstPid = await waitingBackendPid(
      'cash_with_session_hold_local',
      'advisory',
      'held writer backend PID',
    );
    const lockProbe = probeSessionShareNowait(f.sessionId);
    assert.equal(
      lockProbe.state,
      expectedSessionLock === 'exclusive' ? 'blocked' : 'acquired',
      `held writer has ${expectedSessionLock} session-row lock; FOR SHARE NOWAIT observed ${JSON.stringify(lockProbe)}`,
    );
    const secondPromise = rpc(tokenFor(secondOperation), rpcName[secondOperation.operationType], {
      p_envelope: secondOperation,
    });
    let lockEvidence = null;
    let secondResponse;
    if (expectContenderWait) {
      const secondPid = await waitingBackendPid(
        rpcName[secondOperation.operationType],
        'lock',
        `${secondOperation.operationType} waits on the production session row`,
      );
      lockEvidence = assertBlockedBySessionWriter(firstPid, secondPid, f.sessionId);
    } else {
      secondResponse = await Promise.race([
        secondPromise,
        new Promise((_, reject) =>
          setTimeout(
            () =>
              reject(new Error('share-only contender did not complete while first remained held')),
            5000,
          ),
        ),
      ]);
      assert.equal(secondResponse.response.status, 200, JSON.stringify(secondResponse.body));
      assert.equal(
        dbScalar(
          `select count(*) from pg_stat_activity where pid=${firstPid} and wait_event_type='Lock' and wait_event='advisory'`,
        ),
        '1',
        'first share-only transaction remains held while its compatible contender completes',
      );
    }
    controller.send("select pg_advisory_unlock(82183201,1); select 'CASH_HOLD_RELEASED';");
    const [firstResponse, finalSecondResponse] = await Promise.all([
      firstPromise,
      secondResponse ? Promise.resolve(secondResponse) : secondPromise,
    ]);
    assert.equal(firstResponse.response.status, 200, JSON.stringify(firstResponse.body));
    assert.equal(
      finalSecondResponse.response.status,
      200,
      JSON.stringify(finalSecondResponse.body),
    );
    return {
      first: value(firstResponse.body),
      second: value(finalSecondResponse.body),
      waited: expectContenderWait,
      firstPid,
      lockProbe,
      lockEvidence,
    };
  } finally {
    controller.send('select pg_advisory_unlock(82183201,1);');
    controller.close();
  }
}
async function movementCount(f) {
  return rows(
    'cash_movement_view',
    `shop_id=eq.${f.shopId}&shop_session_id=eq.${f.sessionId}&select=id,movement_type,signed_delta_cents`,
  );
}
async function expenseCount(f, expenseId) {
  return rows('expense_view', `shop_id=eq.${f.shopId}&id=eq.${expenseId}&select=id,amount_cents`);
}
function depositFact(f, depositId) {
  return JSON.parse(
    dbScalar(`select coalesce((
      select jsonb_build_object(
        'amount_cents',amount_cents::text,
        'expected_deposit_cents',expected_deposit_cents::text,
        'banked_on',banked_on
      )
      from public.bank_deposits
      where shop_id='${f.shopId}' and id='${depositId}'
    ),'null'::jsonb)::text`),
  );
}
async function counts(f, countId) {
  return rows(
    'cash_count_view',
    `shop_id=eq.${f.shopId}&id=eq.${countId}&select=id,supersedes_count_id,closing_attempt_seq,is_effective_tip`,
  );
}
async function sessionState(f) {
  const result = await admin(
    `/rest/v1/shop_sessions?id=eq.${f.sessionId}&select=id,state,closed_at`,
  );
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body[0];
}
async function operationState(f, operationId) {
  const result = await admin(
    `/rest/v1/operations?shop_id=eq.${f.shopId}&operation_id=eq.${operationId}&select=state,result_code`,
  );
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.length, 1);
  return result.body[0];
}
async function recordRootCount(f) {
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const operation = countEnvelope(f);
  const result = await call(worker.token, 'cash_count', { p_envelope: operation });
  assert.deepEqual([result.state, result.code], ['accepted', 'cash_counted']);
  return { operation, countId: operation.payload.countId };
}

const coverage = [];
const cashWriterCoverage = [];
const repetitions = 5;

for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`expense-first-${i}`);
  const op = expenseEnvelope(f);
  const raced = await heldOperationFirst(f, 'expense', op, 'begin_shop_closing', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual([raced.operation.state, raced.operation.code], ['accepted', 'expense_recorded']);
  assert.equal(raced.transition.state, 'closing');
  assert.equal((await expenseCount(f, op.payload.expenseId)).length, 1);
  assert.equal((await movementCount(f)).length, 1);
  assert.equal((await sessionState(f)).state, 'closing');
  coverage.push([
    'expense → closing',
    'expense first',
    true,
    'accepted/expense_recorded',
    'closing',
    '1 expense + 1 movement',
  ]);
}
for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`closing-first-expense-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const op = expenseEnvelope(f);
  const result = await call(owner.token, 'expense_record', { p_envelope: op });
  assert.deepEqual([result.state, result.code], ['accepted', 'expense_recorded']);
  assert.equal((await expenseCount(f, op.payload.expenseId)).length, 1);
  assert.equal((await movementCount(f)).length, 1);
  assert.equal((await sessionState(f)).state, 'closing');
  coverage.push([
    'closing → expense',
    'closing first',
    false,
    'closing succeeded; accepted/expense_recorded',
    'closing',
    '1 expense + 1 movement',
  ]);
}

for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`deposit-first-${i}`);
  const op = await approvedCustodyDepositEnvelope(f);
  const raced = await heldOperationFirst(f, 'deposit', op, 'begin_shop_closing', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual([raced.operation.state, raced.operation.code], ['accepted', 'cash_handed_over']);
  assert.equal(raced.transition.state, 'closing');
  const deposit = depositFact(f, op.payload.depositId);
  assert.ok(deposit);
  assert.equal(deposit.amount_cents, '1000');
  assert.equal(deposit.expected_deposit_cents, '100000');
  assert.equal(deposit.banked_on, null, 'handover is not a bank-confirmed deposit');
  assert.equal((await movementCount(f)).length, 1);
  assert.equal((await sessionState(f)).state, 'closing');
  coverage.push([
    'deposit → closing',
    'deposit first',
    true,
    'accepted/cash_handed_over',
    'closing',
    '1 deposit + 1 movement',
  ]);
}
for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`closing-first-deposit-${i}`);
  const op = await approvedCustodyDepositEnvelope(f);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const result = await call(worker.token, 'bank_deposit_record', { p_envelope: op });
  assert.deepEqual([result.state, result.code], ['accepted', 'cash_handed_over']);
  const deposit = depositFact(f, op.payload.depositId);
  assert.ok(deposit);
  assert.equal(deposit.expected_deposit_cents, '100000');
  assert.equal(deposit.banked_on, null, 'handover is not a bank-confirmed deposit');
  assert.equal((await movementCount(f)).length, 1);
  assert.equal((await sessionState(f)).state, 'closing');
  coverage.push([
    'closing → deposit',
    'closing first',
    false,
    'closing succeeded; accepted/cash_handed_over',
    'closing',
    '1 deposit + 1 movement',
  ]);
}

for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`count-first-resume-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const op = countEnvelope(f);
  op.payload.countedCents = '95000';
  const raced = await heldOperationFirst(f, 'count', op, 'resume_shop_trading', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual([raced.operation.state, raced.operation.code], ['accepted', 'cash_counted']);
  assert.equal(raced.transition.state, 'active');
  assert.equal((await counts(f, op.payload.countId)).length, 1);
  assert.equal((await movementCount(f)).length, 0);
  assert.equal((await operationState(f, op.operationId)).result_code, 'cash_counted');
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const blockedClose = await rpc(owner.token, 'close_shop_session', { p_session_id: f.sessionId });
  assert.notEqual(
    blockedClose.response.status,
    200,
    'old attempt count cannot close a new attempt',
  );
  assert.match(blockedClose.body.message, /close_blocked/);
  await call(owner.token, 'resume_shop_trading', { p_session_id: f.sessionId });
  const staleSubject = dbScalar(
    `select closing_attempt_seq||':'||variance_cents from public.cash_counts where shop_id='${f.shopId}' and id='${op.payload.countId}'`,
  ).split(':');
  assert.notEqual(
    staleSubject[1],
    '0',
    'stale-attempt fixture has a canonical non-zero discrepancy',
  );
  const staleReview = await call(owner.token, 'review_cash_variance', {
    p_shop_id: f.shopId,
    p_session_id: f.sessionId,
    p_closing_attempt_seq: Number(staleSubject[0]),
    p_cash_count_id: op.payload.countId,
    p_disposition: 'REVIEWED',
    p_note: null,
    p_expected_revision: 0,
    p_review_command_id: randomUUID(),
  });
  assert.deepEqual(
    [staleReview.outcome, staleReview.code],
    ['ACCEPTED', 'accepted'],
    'a non-zero count from a resumed/aborted attempt stays reviewable so its discrepancy can close',
  );
  assert.equal(
    dbScalar(
      `select count(*) from public.owner_cash_variance_reviews where shop_id='${f.shopId}' and cash_count_id='${op.payload.countId}' and disposition='REVIEWED'`,
    ),
    '1',
    'aborted-attempt discrepancy closes on its Owner REVIEWED disposition',
  );
  coverage.push([
    'count → resume',
    'count first',
    true,
    'accepted/cash_counted; resume succeeded',
    'active',
    '1 old-attempt count; 0 movement; new close blocked',
  ]);
}
for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`resume-first-count-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  await call(owner.token, 'resume_shop_trading', { p_session_id: f.sessionId });
  const op = countEnvelope(f);
  const result = await call(worker.token, 'cash_count', { p_envelope: op });
  assert.deepEqual([result.state, result.code], ['needs_attention', 'session_not_closing']);
  assert.equal((await counts(f, op.payload.countId)).length, 0);
  assert.equal((await movementCount(f)).length, 0);
  assert.equal((await sessionState(f)).state, 'active');
  const replay = await call(worker.token, 'cash_count', { p_envelope: op });
  assert.deepEqual([replay.state, replay.code], ['needs_attention', 'session_not_closing']);
  coverage.push([
    'resume → count',
    'resume first',
    false,
    'resume succeeded; needs_attention/session_not_closing',
    'active',
    '0 count + 0 movement; deterministic replay',
  ]);
}

for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`recount-first-resume-${i}`);
  const root = await recordRootCount(f);
  const recount = countEnvelope(f, root.countId);
  const raced = await heldOperationFirst(f, 'count', recount, 'resume_shop_trading', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual([raced.operation.state, raced.operation.code], ['accepted', 'cash_counted']);
  assert.equal(raced.transition.state, 'active');
  const chain = await rows(
    'cash_count_view',
    `shop_id=eq.${f.shopId}&shop_session_id=eq.${f.sessionId}&select=id,supersedes_count_id,closing_attempt_seq,is_effective_tip&order=recorded_at.asc`,
  );
  assert.equal(chain.length, 2);
  assert.equal(chain.find((row) => row.id === root.countId).is_effective_tip, false);
  assert.equal(chain.find((row) => row.id === recount.payload.countId).is_effective_tip, true);
  assert.equal(chain[1].supersedes_count_id, root.countId);
  assert.equal((await movementCount(f)).length, 0);
  coverage.push([
    'recount → resume',
    'recount first',
    true,
    'accepted/cash_counted; resume succeeded',
    'active',
    'root unchanged + exactly 1 successor; 0 movement',
  ]);
}
for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`resume-first-recount-${i}`);
  const root = await recordRootCount(f);
  await call(owner.token, 'resume_shop_trading', { p_session_id: f.sessionId });
  const recount = countEnvelope(f, root.countId);
  const result = await call(worker.token, 'cash_count', { p_envelope: recount });
  assert.deepEqual([result.state, result.code], ['needs_attention', 'session_not_closing']);
  assert.equal((await counts(f, root.countId)).length, 1);
  assert.equal((await counts(f, recount.payload.countId)).length, 0);
  assert.equal((await movementCount(f)).length, 0);
  assert.equal((await sessionState(f)).state, 'active');
  coverage.push([
    'resume → recount',
    'resume first',
    false,
    'resume succeeded; needs_attention/session_not_closing',
    'active',
    'root unchanged; no successor or movement',
  ]);
}

for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`count-first-close-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const op = countEnvelope(f);
  const raced = await heldOperationFirst(f, 'count', op, 'close_shop_session', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual([raced.operation.state, raced.operation.code], ['accepted', 'cash_counted']);
  assert.equal(raced.transition.state, 'closed');
  assert.equal((await counts(f, op.payload.countId)).length, 1);
  assert.equal((await movementCount(f)).length, 0);
  assert.equal((await sessionState(f)).state, 'closed');
  coverage.push([
    'count → close',
    'count first',
    true,
    'accepted/cash_counted; close succeeded',
    'closed',
    '1 effective count; 0 movement',
  ]);
}
for (let i = 0; i < repetitions; i += 1) {
  const f = await fixture(`close-eval-first-count-${i}`);
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const close = await rpc(owner.token, 'close_shop_session', { p_session_id: f.sessionId });
  assert.notEqual(
    close.response.status,
    200,
    'close evaluation must be blocked without a current-attempt count',
  );
  assert.match(close.body.message, /close_blocked/);
  assert.equal((await sessionState(f)).state, 'closing');
  const op = countEnvelope(f);
  const counted = await call(worker.token, 'cash_count', { p_envelope: op });
  assert.deepEqual([counted.state, counted.code], ['accepted', 'cash_counted']);
  await call(owner.token, 'close_shop_session', { p_session_id: f.sessionId });
  assert.equal((await sessionState(f)).state, 'closed');
  assert.equal((await counts(f, op.payload.countId)).length, 1);
  assert.equal((await movementCount(f)).length, 0);
  coverage.push([
    'close evaluation → count',
    'close evaluated first',
    false,
    'close_blocked; count accepted; later close succeeded',
    'closed',
    '1 effective count; 0 movement',
  ]);
}

const shareOnlyExpensePair = await fixture('share-only-non-till-pair');
const shareOnlyExpenseA = expenseEnvelope(shareOnlyExpensePair, '1000', 'non_till');
const shareOnlyExpenseB = expenseEnvelope(shareOnlyExpensePair, '2000', 'non_till');
const shareOnlyRace = await heldCashWriterFirst(
  shareOnlyExpensePair,
  'expense',
  shareOnlyExpenseA,
  shareOnlyExpenseB,
  { expectedSessionLock: 'share', expectContenderWait: false },
);
assert.deepEqual([shareOnlyRace.first.state, shareOnlyRace.second.state], ['accepted', 'accepted']);
assert.deepEqual(shareOnlyRace.lockProbe, { state: 'acquired', sqlstate: null });
assert.equal(shareOnlyRace.waited, false);
assert.equal(
  (await expenseCount(shareOnlyExpensePair, shareOnlyExpenseA.payload.expenseId)).length,
  1,
);
assert.equal(
  (await expenseCount(shareOnlyExpensePair, shareOnlyExpenseB.payload.expenseId)).length,
  1,
);
assert.equal((await movementCount(shareOnlyExpensePair)).length, 0);
cashWriterCoverage.push(
  'negative control non_till expense: FOR SHARE NOWAIT succeeds, contender completes while first remains held, 0 movements',
);

for (const winner of ['expense-a', 'expense-b']) {
  const f = await fixture(`expense-overflow-${winner}`, { openingCents: '0' });
  const expenseA = expenseEnvelope(f, '5000000000000000000');
  const expenseB = expenseEnvelope(f, '5000000000000000000');
  const first = winner === 'expense-a' ? expenseA : expenseB;
  const second = winner === 'expense-a' ? expenseB : expenseA;
  const result = await heldCashWriterFirst(f, 'expense', first, second);
  assert.deepEqual([result.first.state, result.first.code], ['accepted', 'expense_recorded']);
  assert.deepEqual([result.second.state, result.second.code], ['rejected', 'amount_out_of_range']);
  assert.equal((await expenseCount(f, first.payload.expenseId)).length, 1);
  assert.equal((await expenseCount(f, second.payload.expenseId)).length, 0);
  assert.equal((await movementCount(f)).length, 1);
  const position = (
    await rows(
      'cash_position_view',
      `shop_id=eq.${f.shopId}&shop_session_id=eq.${f.sessionId}&select=basis_cents,basis_source,movement_net_cents,expected_cash_cents`,
    )
  )[0];
  assert.deepEqual(position, {
    basis_cents: '0',
    basis_source: 'opening_float',
    movement_net_cents: '-5000000000000000000',
    expected_cash_cents: '-5000000000000000000',
  });
  cashWriterCoverage.push(
    `expense overflow ${winner}: one accepted, one rejected, lock wait observed`,
  );
}

for (const winner of ['sale', 'expense']) {
  // The sale-first direction reaches bigint max exactly; the opposite signed
  // movement returns the ledger to its safe starting point. Keep the line
  // amount inside the sale RPC's current numeric-rounding range so this race
  // tests cash concurrency rather than line-total rounding at extreme prices.
  const saleAndExpenseCents = '9000000000000000';
  const startingCents = (9223372036854775807n - BigInt(saleAndExpenseCents)).toString();
  assert.equal(
    (BigInt(startingCents) + BigInt(saleAndExpenseCents)).toString(),
    '9223372036854775807',
  );
  const f = await fixture(`sale-expense-near-boundary-${winner}`, {
    openingCents: startingCents,
  });
  const sale = await saleEnvelope(f, saleAndExpenseCents);
  const expense = expenseEnvelope(f, saleAndExpenseCents);
  const first = winner === 'sale' ? sale : expense;
  const second = winner === 'sale' ? expense : sale;
  const result = await heldCashWriterFirst(f, winner, first, second);
  assert.deepEqual(
    [result.first.state, result.first.code],
    ['accepted', winner === 'sale' ? 'sale_recorded' : 'expense_recorded'],
  );
  assert.deepEqual(
    [result.second.state, result.second.code],
    ['accepted', winner === 'sale' ? 'expense_recorded' : 'sale_recorded'],
  );
  assert.equal((await movementCount(f)).length, 2);
  const expected = (
    await rows(
      'cash_position_view',
      `shop_id=eq.${f.shopId}&shop_session_id=eq.${f.sessionId}&select=expected_cash_cents`,
    )
  )[0].expected_cash_cents;
  assert.equal(expected, startingCents);
  cashWriterCoverage.push(
    `sale/expense near-boundary ${winner} first: both accepted, final cash remains exact, lock wait observed`,
  );
}

const normalExpensePair = await fixture('normal-expense-pair');
const normalExpenseA = expenseEnvelope(normalExpensePair, '1000');
const normalExpenseB = expenseEnvelope(normalExpensePair, '2000');
const normalExpenseRace = await heldCashWriterFirst(
  normalExpensePair,
  'expense',
  normalExpenseA,
  normalExpenseB,
);
assert.deepEqual(
  [normalExpenseRace.first.state, normalExpenseRace.second.state],
  ['accepted', 'accepted'],
);
assert.equal((await movementCount(normalExpensePair)).length, 2);
cashWriterCoverage.push('ordinary expense/expense: both accepted, lock wait observed');

const normalDepositExpense = await fixture('normal-deposit-expense');
const normalDeposit = await approvedCustodyDepositEnvelope(normalDepositExpense);
const normalExpense = expenseEnvelope(normalDepositExpense, '2000');
const depositExpenseRace = await heldCashWriterFirst(
  normalDepositExpense,
  'deposit',
  normalDeposit,
  normalExpense,
);
assert.deepEqual(
  [depositExpenseRace.first.state, depositExpenseRace.second.state],
  ['accepted', 'accepted'],
);
assert.equal((await movementCount(normalDepositExpense)).length, 2);
cashWriterCoverage.push('ordinary deposit/expense: both accepted, lock wait observed');

const noBasis = await fixture('no-basis-overflow', { cashControl: false });
const noBasisExpenseA = expenseEnvelope(noBasis, '5000000000000000000');
const noBasisExpenseB = expenseEnvelope(noBasis, '5000000000000000000');
const noBasisA = await call(owner.token, 'expense_record', { p_envelope: noBasisExpenseA });
const noBasisB = await call(owner.token, 'expense_record', { p_envelope: noBasisExpenseB });
assert.deepEqual([noBasisA.state, noBasisA.code], ['accepted', 'expense_recorded']);
assert.deepEqual([noBasisB.state, noBasisB.code], ['rejected', 'amount_out_of_range']);
const noBasisPosition = (
  await rows(
    'cash_position_view',
    `shop_id=eq.${noBasis.shopId}&shop_session_id=eq.${noBasis.sessionId}&select=basis_cents,basis_source,movement_net_cents`,
  )
)[0];
assert.deepEqual(noBasisPosition, {
  basis_cents: null,
  basis_source: 'no_basis',
  movement_net_cents: '-5000000000000000000',
});
assert.equal((await movementCount(noBasis)).length, 1);
cashWriterCoverage.push(
  'no-basis sequential overflow: first accepted, second rejected, basis remains absent',
);

assert.equal(coverage.length, 50);
assert.ok(coverage.every((row) => row[2] === true || row[2] === false));

// Two authenticated Owner RPCs compete for the same canonical discrepancy.
// A local insert trigger deliberately holds the winner after it owns the
// subject advisory lock, so the second independent API transaction is proven
// waiting on that exact lock before the winner is released.
{
  const f = await fixture('sprint12-review-race');
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const countOperation = envelope(f, 'cash.count', {
    countId: randomUUID(),
    countedCents: '95000',
  });
  const acceptedCount = await call(worker.token, 'cash_count', { p_envelope: countOperation });
  assert.deepEqual([acceptedCount.state, acceptedCount.code], ['accepted', 'cash_counted']);
  const attempt = Number(
    dbScalar(
      `select closing_attempt_seq from public.cash_counts where shop_id='${f.shopId}' and id='${countOperation.payload.countId}'`,
    ),
  );
  const accountingBefore = dbScalar(`select jsonb_build_object(
    'count',(select to_jsonb(c) from public.cash_counts c where c.shop_id='${f.shopId}' and c.id='${countOperation.payload.countId}'),
    'movements',(select count(*) from public.cash_movements where shop_id='${f.shopId}'),
    'deposits',(select count(*) from public.bank_deposits where shop_id='${f.shopId}'),
    'closes',(select count(*) from public.shop_session_closes where shop_id='${f.shopId}')
  )::text`);
  dbScalar(`create function public.sprint12_review_race_delay() returns trigger language plpgsql set search_path='' as $body$
    begin if new.shop_id='${f.shopId}'::uuid then perform pg_sleep(2); end if; return new; end
  $body$;
  create trigger sprint12_review_race_delay before insert on public.owner_cash_variance_reviews
  for each row when (new.shop_id='${f.shopId}'::uuid) execute function public.sprint12_review_race_delay()`);
  const subject = {
    p_shop_id: f.shopId,
    p_session_id: f.sessionId,
    p_closing_attempt_seq: attempt,
    p_cash_count_id: countOperation.payload.countId,
    p_disposition: 'REVIEWED',
    p_note: null,
    p_expected_revision: 0,
  };
  const firstPromise = rpc(owner.token, 'review_cash_variance', {
    ...subject,
    p_review_command_id: randomUUID(),
  });
  try {
    await waitFor(
      () =>
        dbScalar(
          `select count(*) from pg_stat_activity where query ilike '%review_cash_variance%' and wait_event='PgSleep'`,
        ) !== '0',
      'first Owner review reaches the held insert trigger',
    );
    const secondPromise = rpc(owner.token, 'review_cash_variance', {
      ...subject,
      p_review_command_id: randomUUID(),
    });
    await waitForDbWait(
      'review_cash_variance',
      'advisory',
      'second Owner review waits on canonical subject lock',
    );
    const [firstResponse, secondResponse] = await Promise.all([firstPromise, secondPromise]);
    assert.equal(firstResponse.response.status, 200, JSON.stringify(firstResponse.body));
    assert.equal(secondResponse.response.status, 200, JSON.stringify(secondResponse.body));
    const firstResult = value(firstResponse.body);
    const secondResult = value(secondResponse.body);
    assert.deepEqual(
      [firstResult.outcome, secondResult.outcome].sort(),
      ['ACCEPTED', 'REJECTED'],
      'exactly one competing Owner review commits',
    );
    const loser = firstResult.code === 'disposition_stale' ? firstResult : secondResult;
    assert.equal(loser.code, 'disposition_stale', 'losing Owner receives canonical stale result');
  } finally {
    dbScalar(
      'drop trigger if exists sprint12_review_race_delay on public.owner_cash_variance_reviews; drop function if exists public.sprint12_review_race_delay()',
    );
  }
  assert.equal(
    dbScalar(
      `select count(*) from public.owner_cash_variance_reviews where shop_id='${f.shopId}' and cash_count_id='${countOperation.payload.countId}'`,
    ),
    '1',
  );
  assert.equal(
    dbScalar(
      `select count(*) from public.owner_cash_variance_reviews where shop_id='${f.shopId}' and cash_count_id='${countOperation.payload.countId}' and disposition='REVIEWED'`,
    ),
    '1',
  );
  assert.equal(
    dbScalar(`select jsonb_build_object(
      'count',(select to_jsonb(c) from public.cash_counts c where c.shop_id='${f.shopId}' and c.id='${countOperation.payload.countId}'),
      'movements',(select count(*) from public.cash_movements where shop_id='${f.shopId}'),
      'deposits',(select count(*) from public.bank_deposits where shop_id='${f.shopId}'),
      'closes',(select count(*) from public.shop_session_closes where shop_id='${f.shopId}')
    )::text`),
    accountingBefore,
    'review race changes no canonical accounting facts',
  );
  cashWriterCoverage.push(
    'two independent Owner review transactions: one current disposition, one stale result, accounting unchanged',
  );
}

// CR-01b: the initial Owner lookup is an unlocked snapshot. Force the review
// to block on its shop KEY SHARE lock after that check, revoke the membership,
// then release it. Only the locked membership re-check can deny this call.
{
  const f = await fixture('sprint12-review-revocation-race');
  await call(owner.token, 'begin_shop_closing', { p_session_id: f.sessionId });
  const countOperation = countEnvelope(f, undefined);
  countOperation.payload.countedCents = '95000';
  const acceptedCount = await call(worker.token, 'cash_count', { p_envelope: countOperation });
  assert.deepEqual([acceptedCount.state, acceptedCount.code], ['accepted', 'cash_counted']);
  const attempt = Number(
    dbScalar(
      `select closing_attempt_seq from public.cash_counts where shop_id='${f.shopId}' and id='${countOperation.payload.countId}'`,
    ),
  );
  const accountingBefore = dbScalar(`select jsonb_build_object(
    'count',(select to_jsonb(c) from public.cash_counts c where c.shop_id='${f.shopId}' and c.id='${countOperation.payload.countId}'),
    'movements',(select count(*) from public.cash_movements where shop_id='${f.shopId}'),
    'deposits',(select count(*) from public.bank_deposits where shop_id='${f.shopId}'),
    'closes',(select count(*) from public.shop_session_closes where shop_id='${f.shopId}')
  )::text`);
  const commandId = randomUUID();
  const blocker = startShopRowBlocker(f.shopId);
  try {
    await waitFor(() => blocker.output().includes('REVIEW_SHOP_LOCK_HELD'), 'shop row lock held');
    const reviewPromise = rpc(owner.token, 'review_cash_variance', {
      p_shop_id: f.shopId,
      p_session_id: f.sessionId,
      p_closing_attempt_seq: attempt,
      p_cash_count_id: countOperation.payload.countId,
      p_disposition: 'REVIEWED',
      p_note: null,
      p_expected_revision: 0,
      p_review_command_id: commandId,
    });
    await waitForDbWait(
      'review_cash_variance',
      'lock',
      'review passes snapshot Owner check and blocks before locked re-check',
    );
    const revoked = await admin(`/rest/v1/shop_memberships?id=eq.${f.ownerMembershipId}`, 'PATCH', {
      revoked_at: new Date().toISOString(),
    });
    assert.equal(revoked.response.status, 200, JSON.stringify(revoked.body));
    blocker.send("commit; select 'REVIEW_SHOP_LOCK_RELEASED';");
    await waitFor(
      () => blocker.output().includes('REVIEW_SHOP_LOCK_RELEASED'),
      'shop row lock released',
    );
    const deniedReview = await reviewPromise;
    assert.equal(deniedReview.response.status, 403, JSON.stringify(deniedReview.body));
    assert.equal(deniedReview.body.message, 'not_authorized');
  } finally {
    blocker.close();
  }
  assert.equal(
    dbScalar(
      `select count(*) from public.owner_cash_variance_reviews where shop_id='${f.shopId}' and cash_count_id='${countOperation.payload.countId}'`,
    ),
    '0',
    'revoked between checks Owner creates no review row',
  );
  assert.equal(
    dbScalar(
      `select count(*) from public.owner_cash_variance_review_commands where shop_id='${f.shopId}' and review_command_id='${commandId}'`,
    ),
    '0',
    'revoked between checks Owner creates no command result',
  );
  assert.equal(
    dbScalar(`select jsonb_build_object(
      'count',(select to_jsonb(c) from public.cash_counts c where c.shop_id='${f.shopId}' and c.id='${countOperation.payload.countId}'),
      'movements',(select count(*) from public.cash_movements where shop_id='${f.shopId}'),
      'deposits',(select count(*) from public.bank_deposits where shop_id='${f.shopId}'),
      'closes',(select count(*) from public.shop_session_closes where shop_id='${f.shopId}')
    )::text`),
    accountingBefore,
    'revocation race leaves canonical accounting unchanged',
  );
  cashWriterCoverage.push(
    'CR-01b Owner revocation between snapshot and locked check is denied without side effects',
  );
}

{
  const f = await fixture('activated-count-first-resume', { activated: true });
  await call(owner.token, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  const context = await call(worker.token, 'get_cash_count_context', {
    p_shop_id: f.shopId,
    p_session_id: f.sessionId,
  });
  const operation = activatedCountEnvelope(f, context);
  const raced = await heldOperationFirst(f, 'count', operation, 'resume_shop_trading', {
    p_session_id: f.sessionId,
  });
  assert.deepEqual([raced.operation.state, raced.operation.code], ['accepted', 'cash_counted']);
  assert.equal(raced.transition.state, 'active');
  const persisted = await rows(
    'cash_count_view',
    `shop_id=eq.${f.shopId}&shop_session_id=eq.${f.sessionId}&select=id,closing_attempt_seq,is_effective_tip`,
  );
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].closing_attempt_seq, context.closingAttemptSeq);
  assert.equal(
    persisted[0].is_effective_tip,
    true,
    'the immutable count remains historical chain tip',
  );
  cashWriterCoverage.push(
    'activated count-first/resume-second: immutable count remains bound to aborted attempt',
  );
}

{
  const f = await fixture('activated-resume-first-count', { activated: true });
  await call(owner.token, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  const oldContext = await call(worker.token, 'get_cash_count_context', {
    p_shop_id: f.shopId,
    p_session_id: f.sessionId,
  });
  const staleOperation = activatedCountEnvelope(f, oldContext);
  await call(owner.token, 'resume_shop_trading', { p_session_id: f.sessionId });
  await call(owner.token, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  const newContext = await call(worker.token, 'get_cash_count_context', {
    p_shop_id: f.shopId,
    p_session_id: f.sessionId,
  });
  assert.notEqual(newContext.closingAttemptSeq, oldContext.closingAttemptSeq);
  const stale = await call(worker.token, 'cash_count', { p_envelope: staleOperation });
  assert.notEqual(stale.state, 'accepted');
  assert.equal(
    (
      await rows(
        'cash_count_view',
        `shop_id=eq.${f.shopId}&shop_session_id=eq.${f.sessionId}&select=id`,
      )
    ).length,
    0,
  );
  cashWriterCoverage.push(
    'activated resume-first/count-second: stale attempt refused and no count attaches to next attempt',
  );
}

// Activated-regime boundary races use the production CLOSING RPC. The test-only
// wrapper pauses only after the canonical writer has acquired the session lock
// and inserted its movement, so the lock winner is deterministic and observable.
for (const writer of ['sale', 'mixed_sale', 'expense', 'deposit']) {
  const f = await fixture(`activated-${writer}-writer-first`, {
    activated: true,
    ...(writer === 'sale' ? { salePriceCents: '1000' } : {}),
    ...(writer === 'mixed_sale' ? { salePriceCents: '2000' } : {}),
  });
  let operation;
  if (writer === 'sale') operation = await saleEnvelope(f, '1000');
  else if (writer === 'mixed_sale') operation = await mixedSaleEnvelope(f);
  else if (writer === 'expense') operation = expenseEnvelope(f, '1000');
  else operation = await approvedCustodyDepositEnvelope(f);
  operation.clientCreatedAt = '2099-01-01T00:00:00.000Z';
  const held = await heldOperationFirst(
    f,
    writer === 'mixed_sale' ? 'sale' : writer,
    operation,
    'begin_shop_closing_v2',
    {
      p_session_id: f.sessionId,
      p_blind_contract: 3,
    },
  );
  assert.equal(held.operation.state, 'accepted');
  assert.equal(held.transition.state, 'closing');
  const counted = await closeBlindAndReadExpected(f);
  const signedDelta = writer === 'sale' || writer === 'mixed_sale' ? 1000 : -1000;
  assert.equal(counted.result.expectedCents, String(100000 + signedDelta));
  assert.equal((await movementCount(f)).length, 1);
  cashWriterCoverage.push(
    `activated ${writer} writer-first: future device timestamp is ignored, CLOSING waits, count Expected includes movement`,
  );
}

for (const writer of ['sale', 'mixed_sale', 'expense', 'deposit']) {
  const f = await fixture(`activated-${writer}-closing-first`, {
    activated: true,
    ...(writer === 'sale' ? { salePriceCents: '1000' } : {}),
    ...(writer === 'mixed_sale' ? { salePriceCents: '2000' } : {}),
  });
  const approvedDeposit =
    writer === 'deposit' ? await approvedCustodyDepositEnvelope(f) : undefined;
  await call(owner.token, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  let operation;
  let rpcName;
  let targetId;
  if (writer === 'sale' || writer === 'mixed_sale') {
    operation =
      writer === 'mixed_sale' ? await mixedSaleEnvelope(f) : await saleEnvelope(f, '1000');
    rpcName = 'create_sale';
    targetId = operation.payload.saleId;
  } else if (writer === 'expense') {
    operation = expenseEnvelope(f, '1000');
    rpcName = 'expense_record';
    targetId = operation.payload.expenseId;
  } else {
    operation = approvedDeposit;
    rpcName = 'bank_deposit_record';
    targetId = operation.payload.depositId;
  }
  operation.clientCreatedAt = '2000-01-01T00:00:00.000Z';
  const refused = await rpc(tokenFor(operation), rpcName, { p_envelope: operation });
  if (writer === 'deposit') {
    // The custody contract explicitly permits an approved handover while CLOSING,
    // until the current attempt has an accepted cash count.
    assert.equal(refused.response.status, 200, JSON.stringify(refused.body));
    assert.deepEqual(
      [value(refused.body).state, value(refused.body).code],
      ['accepted', 'cash_handed_over'],
    );
    assert.equal((await movementCount(f)).length, 1);
    assert.ok(depositFact(f, targetId));
  } else {
    if (refused.response.status === 200) {
      assert.notEqual(
        value(refused.body).state,
        'accepted',
        `activated ${writer} must refuse after CLOSING`,
      );
    } else {
      assert.match(refused.body.message, /session_not_active/);
    }
    assert.equal((await movementCount(f)).length, 0);
    if (writer === 'expense') assert.equal((await expenseCount(f, targetId)).length, 0);
  }
  assert.equal((await sessionState(f)).state, 'closing');
  cashWriterCoverage.push(
    writer === 'deposit'
      ? 'activated deposit CLOSING-first: approved custody handover remains permitted before cash count'
      : `activated ${writer} CLOSING-first: backdated device timestamp is ignored, refused with zero cash movement`,
  );
}

{
  const f = await fixture('activated-emergency-writer-first', {
    activated: true,
    emergencyProduct: true,
  });
  const operation = await emergencyPurchaseEnvelope(f, '2099-01-01T00:00:00.000Z');
  const held = await heldOperationFirst(f, 'emergency', operation, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  assert.deepEqual(
    [held.operation.state, held.operation.code],
    ['accepted', 'emergency_purchase_recorded'],
  );
  assert.equal(held.transition.state, 'closing');
  const counted = await closeBlindAndReadExpected(f);
  assert.equal(counted.result.expectedCents, '99000');
  const cashCount = dbScalar(
    `select count(*) from public.cash_movements where shop_id='${f.shopId}' and operation_id='${operation.operationId}'`,
  );
  const stockCount = dbScalar(
    `select count(*) from public.inventory_movements where shop_id='${f.shopId}' and operation_id='${operation.operationId}'`,
  );
  assert.equal(cashCount, '1');
  assert.equal(stockCount, '1');
  cashWriterCoverage.push(
    'activated emergency writer-first: future device time commits before CLOSING and Expected includes cash outflow',
  );
}

{
  const f = await fixture('activated-emergency-closing-first', {
    activated: true,
    emergencyProduct: true,
  });
  const operation = await emergencyPurchaseEnvelope(f, '2000-01-01T00:00:00.000Z');
  await call(owner.token, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  const refused = await rpc(tokenFor(operation), 'purchase_record_emergency', {
    p_envelope: operation,
  });
  assert.equal(refused.response.status, 200, JSON.stringify(refused.body));
  assert.notEqual(value(refused.body).state, 'accepted');
  for (const relation of ['cash_movements', 'inventory_movements', 'purchases', 'receipts']) {
    const count = dbScalar(
      `select count(*) from public.${relation} where shop_id='${f.shopId}' and operation_id='${operation.operationId}'`,
    );
    assert.equal(count, '0', `CLOSING-first emergency refusal leaves no ${relation} row`);
  }
  assert.equal((await sessionState(f)).state, 'closing');
  cashWriterCoverage.push(
    'activated emergency CLOSING-first: backdated refusal leaves zero cash, stock, purchase or receipt facts',
  );
}

{
  const f = await fixture('activated-repayment-writer-first', { activated: true });
  const customerId = await seedRepaymentCustomer(f, 'repayment writer first');
  const operation = repaymentEnvelope(f, customerId);
  operation.clientCreatedAt = '2099-01-01T00:00:00.000Z';
  const held = await heldOperationFirst(f, 'repayment', operation, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  assert.deepEqual([held.operation.state, held.operation.code], ['accepted', 'repayment_recorded']);
  assert.equal(held.transition.state, 'closing');
  const counted = await closeBlindAndReadExpected(f);
  assert.equal(counted.result.expectedCents, '101000');
  assert.equal(
    dbScalar(
      `select count(*) from public.credit_repayments where shop_id='${f.shopId}' and operation_id='${operation.operationId}'`,
    ),
    '1',
  );
  assert.equal(
    dbScalar(
      `select count(*) from public.cash_movements where shop_id='${f.shopId}' and operation_id='${operation.operationId}'`,
    ),
    '1',
  );
  cashWriterCoverage.push(
    'activated cash repayment writer-first: future device time commits before CLOSING and Expected includes inflow',
  );
}

{
  const f = await fixture('activated-repayment-closing-first', { activated: true });
  const customerId = await seedRepaymentCustomer(f, 'repayment closing first');
  const operation = repaymentEnvelope(f, customerId);
  operation.clientCreatedAt = '2000-01-01T00:00:00.000Z';
  await call(owner.token, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  const refused = await call(worker.token, 'record_credit_repayment', { p_envelope: operation });
  assert.notEqual(refused.state, 'accepted');
  assert.equal(
    dbScalar(
      `select count(*) from public.credit_repayments where shop_id='${f.shopId}' and operation_id='${operation.operationId}'`,
    ),
    '0',
  );
  assert.equal(
    dbScalar(
      `select count(*) from public.cash_movements where shop_id='${f.shopId}' and operation_id='${operation.operationId}'`,
    ),
    '0',
  );
  assert.equal((await sessionState(f)).state, 'closing');
  cashWriterCoverage.push(
    'activated cash repayment CLOSING-first: backdated request refuses with zero repayment/cash effect',
  );
}

{
  const f = await fixture('activated-close-first-resume', { activated: true });
  await call(owner.token, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  const attempt = Number(
    dbScalar(
      `select max(seq) from public.shop_session_state_history where session_id='${f.sessionId}' and to_state='closing'`,
    ),
  );
  const race = await heldSessionTransitionFirst(
    f,
    'close_with_session_hold_local',
    {
      p_session_id: f.sessionId,
      p_attempt: attempt,
      p_close_id: randomUUID(),
      p_reason: 'device_or_system_failure',
      p_acknowledged: ['cash_count_missing', 'stock_count_missing'],
    },
    'resume_shop_trading',
    { p_session_id: f.sessionId },
  );
  assert.equal(race.held.response.status, 200, JSON.stringify(race.held.body));
  assert.ok(race.contender.response.status >= 400, JSON.stringify(race.contender.body));
  assert.match(race.contender.body.message, /illegal_transition|session_not_active/);
  assert.equal((await sessionState(f)).state, 'closed');
  assert.equal(
    dbScalar(
      `select count(*) from public.shop_session_closes where shop_id='${f.shopId}' and session_id='${f.sessionId}'`,
    ),
    '1',
  );
  assert.equal(
    dbScalar(
      `select count(*) from public.shop_session_state_history where shop_id='${f.shopId}' and session_id='${f.sessionId}' and to_state='closed'`,
    ),
    '1',
  );
  cashWriterCoverage.push(
    'activated close-first/resume-second: exception close wins; one close row/event; resume refuses',
  );
}

{
  const f = await fixture('activated-resume-first-close', { activated: true });
  await call(owner.token, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  const attempt = Number(
    dbScalar(
      `select max(seq) from public.shop_session_state_history where session_id='${f.sessionId}' and to_state='closing'`,
    ),
  );
  const race = await heldSessionTransitionFirst(
    f,
    'resume_with_session_hold_local',
    { p_session_id: f.sessionId },
    'close_shop_session_with_exception',
    {
      p_session_id: f.sessionId,
      p_closing_attempt_seq: attempt,
      p_close_id: randomUUID(),
      p_reason_code: 'device_or_system_failure',
      p_note: null,
      p_acknowledged_items: ['cash_count_missing', 'stock_count_missing'],
    },
  );
  assert.equal(race.held.response.status, 200, JSON.stringify(race.held.body));
  assert.ok(race.contender.response.status >= 400, JSON.stringify(race.contender.body));
  assert.match(race.contender.body.message, /illegal_transition|attempt_stale/);
  assert.equal((await sessionState(f)).state, 'active');
  assert.equal(
    dbScalar(
      `select count(*) from public.shop_session_closes where shop_id='${f.shopId}' and session_id='${f.sessionId}'`,
    ),
    '0',
  );
  assert.equal(
    dbScalar(
      `select count(*) from public.shop_session_state_history where shop_id='${f.shopId}' and session_id='${f.sessionId}' and to_state='closed'`,
    ),
    '0',
  );
  cashWriterCoverage.push(
    'activated resume-first/close-second: resume wins; stale exception close leaves no close result/event',
  );
}

{
  const f = await fixture('activated-two-close-ids', { activated: true });
  await call(owner.token, 'begin_shop_closing_v2', {
    p_session_id: f.sessionId,
    p_blind_contract: 3,
  });
  const attempt = Number(
    dbScalar(
      `select max(seq) from public.shop_session_state_history where session_id='${f.sessionId}' and to_state='closing'`,
    ),
  );
  const firstArgs = {
    p_session_id: f.sessionId,
    p_attempt: attempt,
    p_close_id: randomUUID(),
    p_reason: 'device_or_system_failure',
    p_acknowledged: ['cash_count_missing', 'stock_count_missing'],
  };
  const controller = startAdvisoryController();
  try {
    await waitFor(() => controller.output().includes('CASH_HOLD_READY'), 'close ID race barrier');
    const firstPromise = rpc(owner.token, 'close_with_session_hold_local', firstArgs);
    await waitForDbWait(
      'close_with_session_hold_local',
      'advisory',
      'first close to reach barrier',
    );
    const secondPromise = rpc(owner.token, 'close_shop_session_with_exception', {
      p_session_id: f.sessionId,
      p_closing_attempt_seq: attempt,
      p_close_id: randomUUID(),
      p_reason_code: 'device_or_system_failure',
      p_note: null,
      p_acknowledged_items: ['cash_count_missing', 'stock_count_missing'],
    });
    await waitForDbWait(
      'close_shop_session_with_exception',
      'lock',
      'second close to wait on session',
    );
    controller.send("select pg_advisory_unlock(82183201,1); select 'CASH_HOLD_RELEASED';");
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    assert.equal(first.response.status, 200, JSON.stringify(first.body));
    assert.ok(second.response.status >= 400, JSON.stringify(second.body));
    assert.match(second.body.message, /session_already_closed/);
  } finally {
    controller.send('select pg_advisory_unlock(82183201,1);');
    controller.close();
  }
  assert.equal(
    dbScalar(
      `select count(*) from public.shop_session_closes where shop_id='${f.shopId}' and session_id='${f.sessionId}'`,
    ),
    '1',
  );
  assert.equal(
    dbScalar(
      `select count(*) from public.shop_session_state_history where shop_id='${f.shopId}' and session_id='${f.sessionId}' and to_state='closed'`,
    ),
    '1',
  );
  cashWriterCoverage.push(
    'activated different close IDs race: one canonical close result and one CLOSED event',
  );
}

console.log(
  `Cash writer serialization passed: ${cashWriterCoverage.length} deterministic scenarios.`,
);
for (const result of cashWriterCoverage) console.log(result);
console.log(
  `Cash transition concurrency passed: ${coverage.length} forced orderings, ${repetitions} repetitions each; every held contender was observed waiting in pg_stat_activity; no deadlocks.`,
);
for (const row of coverage) console.log(row.join(' | '));
