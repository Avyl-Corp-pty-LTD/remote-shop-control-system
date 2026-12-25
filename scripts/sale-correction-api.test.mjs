import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(env.API_URL);
const dbUrl = new URL(env.DB_URL);
const { ANON_KEY: anonKey, SERVICE_ROLE_KEY: serviceKey } = env;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');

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
const admin = (path, method, body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
const sql = (statement) =>
  execFileSync(
    'psql',
    [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    {
      encoding: 'utf8',
    },
  ).trim();
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const uuid = () => randomUUID();

async function waitFor(predicate, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function databaseSession() {
  const child = spawn('psql', [dbUrl.href, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  return {
    write(statement) {
      child.stdin.write(`${statement}\n`);
    },
    async marker(value) {
      await waitFor(() => stdout.includes(value) || stderr.length > 0, value);
      assert.equal(stderr, '', stderr);
    },
    close() {
      child.stdin.end();
    },
    output() {
      return { stdout, stderr };
    },
  };
}

async function login(email, password) {
  const result = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body.access_token;
}

async function newUser(prefix) {
  const email = `${prefix}-${uuid()}@example.test`;
  const password = `Correction-${uuid()}-Aa9!`;
  const result = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return { id: result.body.id, token: await login(email, password) };
}

async function mustRpc(token, name, args) {
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 200, JSON.stringify({ name, body: result.body }));
  return Array.isArray(result.body) ? result.body[0] : result.body;
}

const owner = await newUser('sale-correction-owner');
const worker = await newUser('sale-correction-worker');
const otherWorker = await newUser('sale-correction-other-worker');
const shopId = uuid();
const sessionId = uuid();
const ownerDevice = uuid();
const workerDevice = uuid();
const otherDevice = uuid();
const nonce = uuid();
let sequence = 0;

const createdShop = await admin('/rest/v1/shops', 'POST', {
  id: shopId,
  name: `Correction API ${nonce}`,
});
assert.equal(createdShop.response.status, 201, JSON.stringify(createdShop.body));
for (const [user, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
  [otherWorker, 'worker'],
]) {
  const result = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: user.id,
    role,
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
}

await mustRpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await mustRpc(owner.token, 'record_opening_cash_float', {
  p_shop_id: shopId,
  p_float_id: uuid(),
  p_amount_cents: '10000',
  p_shop_session_id: sessionId,
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
for (const [user, device] of [
  [owner, ownerDevice],
  [worker, workerDevice],
  [otherWorker, otherDevice],
]) {
  await mustRpc(user.token, 'register_device_actor', { p_shop_id: shopId, p_device_id: device });
}

async function physicalProduct(name, priceCents = '1200') {
  const productId = uuid();
  const priceId = uuid();
  await mustRpc(owner.token, 'create_product', {
    p_product_id: productId,
    p_shop_id: shopId,
    p_name: name,
    p_kind: 'physical',
    p_unit_code: 'each',
    p_pricing_mode: 'fixed',
    p_price_id: priceId,
    p_price_cents: priceCents,
  });
  sequence += 1;
  const opened = await mustRpc(owner.token, 'inventory_opening_balance', {
    p_envelope: {
      envelopeVersion: 1,
      operationId: uuid(),
      operationType: 'inventory.opening_balance',
      payloadVersion: 1,
      shopId,
      actorId: owner.id,
      deviceId: ownerDevice,
      localSequence: sequence,
      shopSessionId: sessionId,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: {
        openingId: uuid(),
        lines: [{ lineId: uuid(), productId, quantityThousandths: '10000' }],
      },
    },
  });
  assert.equal(opened.code, 'opening_recorded', JSON.stringify(opened));
  return { productId, priceId };
}

const source = await physicalProduct('Correction API original');
const replacement = await physicalProduct('Correction API replacement');

function envelope(actor, device, operationType, payload, operationId = uuid(), payloadVersion = 1) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId,
    operationType,
    payloadVersion,
    shopId,
    actorId: actor.id,
    actorMembershipId: null,
    deviceId: device,
    localSequence: sequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}

for (const actor of [owner, worker, otherWorker]) {
  const membership = await request(
    `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${actor.id}&select=id`,
    { token: actor.token },
  );
  assert.equal(membership.response.status, 200, JSON.stringify(membership.body));
  assert.equal(membership.body.length, 1);
  actor.membershipId = membership.body[0].id;
}

function completeEnvelope(actor, device, type, payload, operationId, payloadVersion = 1) {
  const value = envelope(actor, device, type, payload, operationId, payloadVersion);
  value.actorMembershipId = actor.membershipId;
  return value;
}

async function createSale(actor, device, saleId, lineId, paymentId) {
  const saleEnvelope = completeEnvelope(
    actor,
    device,
    'sale.create',
    {
      saleId,
      payments: [{ paymentId, method: 'cash', amountCents: '1200' }],
      lines: [
        {
          lineId,
          productId: source.productId,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId: source.priceId,
          expectedLineTotalCents: '1200',
        },
      ],
    },
    undefined,
    2,
  );
  const created = await mustRpc(actor.token, 'create_sale', { p_envelope: saleEnvelope });
  assert.equal(created.code, 'sale_recorded', JSON.stringify(created));
  return { saleId, lineId, saleEnvelope };
}

function lineCorrection(saleLineId) {
  return [
    {
      sourceType: 'sale_line',
      sourceLineId: saleLineId,
      reverseQuantityThousandths: '1000',
      replacement: {
        productId: replacement.productId,
        quantityThousandths: '1000',
        pricingMode: 'fixed',
        priceId: replacement.priceId,
      },
    },
  ];
}

function correctionEnvelope(
  actor,
  device,
  saleId,
  revision,
  lineCorrections,
  cash,
  card,
  operationId,
) {
  return completeEnvelope(
    actor,
    device,
    'sale.correct',
    {
      saleId,
      expectedRevision: revision,
      lineCorrections,
      effectiveTenderCents: { cash: String(cash), card: String(card), credit: '0' },
      stockEffectAck: 'none',
    },
    operationId,
  );
}

const workerSale = await createSale(worker, workerDevice, uuid(), uuid(), uuid());
const workerCorrection = correctionEnvelope(
  worker,
  workerDevice,
  workerSale.saleId,
  0,
  lineCorrection(workerSale.lineId),
  '1200',
  '0',
);
const correctionResult = await mustRpc(worker.token, 'correct_sale', {
  p_envelope: workerCorrection,
});
assert.equal(correctionResult.code, 'sale_corrected', JSON.stringify(correctionResult));
assert.equal(
  (await mustRpc(worker.token, 'correct_sale', { p_envelope: workerCorrection })).code,
  'sale_corrected',
  'same operation and request hash replay the accepted amendment',
);
const changedRequest = structuredClone(workerCorrection);
changedRequest.payload.effectiveTenderCents = { cash: '0', card: '1200', credit: '0' };
const changedHashResult = await mustRpc(worker.token, 'correct_sale', {
  p_envelope: changedRequest,
});
assert.equal(changedHashResult.code, 'operation_id_conflict', JSON.stringify(changedHashResult));
const amendmentCount = Number(
  sql(
    `select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and operation_id=${q(workerCorrection.operationId)}::uuid`,
  ),
);
assert.equal(amendmentCount, 1, 'replay produces exactly one amendment');

const workerReduction = correctionEnvelope(
  worker,
  workerDevice,
  workerSale.saleId,
  1,
  [],
  '0',
  '1200',
);
const workerReductionResult = await mustRpc(worker.token, 'correct_sale', {
  p_envelope: workerReduction,
});
assert.equal(
  workerReductionResult.code,
  'worker_cash_reduction_forbidden',
  JSON.stringify(workerReductionResult),
);
assert.equal(
  Number(
    sql(
      `select count(*) from public.sale_amendments where operation_id=${q(workerReduction.operationId)}::uuid`,
    ),
  ),
  0,
  'rejected Worker cash reduction leaves no amendment',
);

// Lock the canonical subject until both real REST commands are waiting at the
// same subject boundary. Releasing it lets revision comparison elect one winner.
const raceSale = await createSale(owner, ownerDevice, uuid(), uuid(), uuid());
const barrier = databaseSession();
const barrierName = `sale-correction-barrier-${uuid()}`;
barrier.write(
  `begin; set application_name=${q(barrierName)}; select private.lock_sale_amendment_subject(${q(shopId)}::uuid,${q(raceSale.saleId)}::uuid); select 'CORRECTION_LOCK_HELD';`,
);
await barrier.marker('CORRECTION_LOCK_HELD');
const raceEnvelopes = [
  correctionEnvelope(
    owner,
    ownerDevice,
    raceSale.saleId,
    0,
    lineCorrection(raceSale.lineId),
    '1200',
    '0',
  ),
  correctionEnvelope(
    owner,
    ownerDevice,
    raceSale.saleId,
    0,
    lineCorrection(raceSale.lineId),
    '1200',
    '0',
  ),
];
const raceResponsesPromise = Promise.all(
  raceEnvelopes.map((value) => rpc(owner.token, 'correct_sale', { p_envelope: value })),
);
try {
  await waitFor(
    () =>
      Number(
        sql(
          "select count(*) from pg_stat_activity where wait_event='advisory' and query like '%correct_sale%'",
        ),
      ) >= 2,
    'both correction RPCs wait behind the same sale subject advisory lock',
  );
} finally {
  barrier.write("commit; select 'CORRECTION_LOCK_RELEASED';");
  await barrier.marker('CORRECTION_LOCK_RELEASED');
  barrier.close();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const waiting = sql(
      "select string_agg(pid||'|'||wait_event||'|'||array_to_string(pg_blocking_pids(pid),',')||'|'||left(query,120),E'\\n') from pg_stat_activity where wait_event='transactionid'",
    );
    if (waiting) {
      console.log('Correction transaction wait:', waiting);
      const blockedPids = [
        ...new Set(
          waiting
            .split(/\r?\n/)
            .flatMap((line) => [line.split('|')[0], ...line.split('|')[2].split(',')])
            .map(Number),
        ),
      ];
      console.log(
        'Correction locks:',
        sql(
          `select string_agg(pid||'|'||locktype||'|'||mode||'|'||granted||'|'||coalesce(relation::regclass::text,'-')||'|'||coalesce(transactionid::text,'-')||'|'||coalesce(classid::text,'-')||'|'||coalesce(objid::text,'-'),E'\\n') from pg_locks where pid in (${blockedPids.join(',')})`,
        ),
      );
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const raceResponses = await raceResponsesPromise;
for (const response of raceResponses)
  assert.equal(response.response.status, 200, JSON.stringify(response.body));
const raceResults = raceResponses.map(({ body }) => (Array.isArray(body) ? body[0] : body));
assert.deepEqual(
  raceResults.map((result) => result.code).sort(),
  ['revision_stale', 'sale_corrected'],
  JSON.stringify(raceResults),
);
assert.equal(
  Number(
    sql(
      `select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(raceSale.saleId)}::uuid`,
    ),
  ),
  1,
  'same expectedRevision race commits one amendment only',
);

// The first correction changes cash while holding the current session row
// UPDATE lock and waits at the sale-subject barrier. Commands at the next
// expected revision have a stale preflight snapshot, so they must queue for
// UPDATE before taking the subject lock. If they take SHARE, both can proceed
// to the sale lock; the winner then needs to upgrade to UPDATE for its cash
// movement while the loser holds SHARE and waits on the sale lock.
const stalePreflightSale = await createSale(owner, ownerDevice, uuid(), uuid(), uuid());
const stalePreflightBarrier = databaseSession();
stalePreflightBarrier.write(
  `begin; set application_name=${q(`sc-preflight-${uuid()}`)}; select private.lock_sale_amendment_subject(${q(shopId)}::uuid,${q(stalePreflightSale.saleId)}::uuid); select 'STALE_PREFLIGHT_LOCK_HELD';`,
);
await stalePreflightBarrier.marker('STALE_PREFLIGHT_LOCK_HELD');
let stalePreflightBarrierReleased = false;
const cashOutCorrection = correctionEnvelope(
  owner,
  ownerDevice,
  stalePreflightSale.saleId,
  0,
  [],
  '0',
  '1200',
);
const cashInCorrections = [
  correctionEnvelope(owner, ownerDevice, stalePreflightSale.saleId, 1, [], '1200', '0'),
  correctionEnvelope(owner, ownerDevice, stalePreflightSale.saleId, 1, [], '1200', '0'),
];
const stalePreflightResponsesPromise = Promise.all([
  rpc(owner.token, 'correct_sale', { p_envelope: cashOutCorrection }),
]);
try {
  await waitFor(
    () =>
      Number(
        sql(
          "select count(*) from pg_stat_activity where wait_event='advisory' and query like '%correct_sale%'",
        ),
      ) >= 1,
    'cash-out correction waits at the stale-preflight sale subject barrier',
  );
  // Hold the subject lock while the cash-out command owns the session UPDATE
  // lock, then launch next-revision commands that still preflight old cash.
  // Wait until the predecessor plus both successors are blocked before
  // releasing the subject, proving both successors queued before either can
  // acquire a session lock or proceed to the sale lock.
  const nextRevisionResponsesPromise = Promise.all(
    cashInCorrections.map((value) => rpc(owner.token, 'correct_sale', { p_envelope: value })),
  );
  await waitFor(
    () =>
      Number(
        sql(
          "select count(*) from pg_stat_activity where wait_event_type='Lock' and query like '%correct_sale%'",
        ),
      ) >= 3,
    'both next-revision corrections wait behind the cash-out session lock',
  );
  stalePreflightBarrier.write("commit; select 'STALE_PREFLIGHT_LOCK_RELEASED';");
  await stalePreflightBarrier.marker('STALE_PREFLIGHT_LOCK_RELEASED');
  stalePreflightBarrier.close();
  stalePreflightBarrierReleased = true;
  const [cashOutResponses, nextRevisionResponses] = await Promise.all([
    stalePreflightResponsesPromise,
    nextRevisionResponsesPromise,
  ]);
  const responses = [...cashOutResponses, ...nextRevisionResponses];
  for (const response of responses)
    assert.equal(response.response.status, 200, JSON.stringify(response.body));
  const results = responses.map(({ body }) => (Array.isArray(body) ? body[0] : body));
  assert.equal(results[0].code, 'sale_corrected', JSON.stringify(results));
  assert.deepEqual(
    results
      .slice(1)
      .map((result) => result.code)
      .sort(),
    ['revision_stale', 'sale_corrected'],
    JSON.stringify(results),
  );
  assert.equal(
    Number(
      sql(
        `select count(*) from public.sale_amendments where shop_id=${q(shopId)}::uuid and sale_id=${q(stalePreflightSale.saleId)}::uuid`,
      ),
    ),
    2,
    'cash changes commit as two serialized amendment revisions',
  );
  assert.equal(
    sql(
      `select string_agg(delta_cents::text,',' order by delta_cents) from public.cash_movements m join public.sale_amendments a on a.shop_id=m.shop_id and a.operation_id=m.operation_id where a.shop_id=${q(shopId)}::uuid and a.sale_id=${q(stalePreflightSale.saleId)}::uuid and m.movement_type='cash_correction'`,
    ),
    '-1200,1200',
    'the accepted cash-out and cash-in corrections each post one exact movement',
  );
} finally {
  if (!stalePreflightBarrierReleased) {
    stalePreflightBarrier.write("rollback; select 'STALE_PREFLIGHT_LOCK_RELEASED';");
    await stalePreflightBarrier.marker('STALE_PREFLIGHT_LOCK_RELEASED');
    stalePreflightBarrier.close();
  }
}

const heldSale = await createSale(owner, ownerDevice, uuid(), uuid(), uuid());
const independentSale = await createSale(owner, ownerDevice, uuid(), uuid(), uuid());
const independentBarrier = databaseSession();
independentBarrier.write(
  `begin; select private.lock_sale_amendment_subject(${q(shopId)}::uuid,${q(heldSale.saleId)}::uuid); select 'INDEPENDENT_LOCK_HELD';`,
);
await independentBarrier.marker('INDEPENDENT_LOCK_HELD');
try {
  const independentResponse = await rpc(owner.token, 'correct_sale', {
    p_envelope: correctionEnvelope(
      owner,
      ownerDevice,
      independentSale.saleId,
      0,
      lineCorrection(independentSale.lineId),
      '1200',
      '0',
    ),
  });
  assert.equal(independentResponse.response.status, 200, JSON.stringify(independentResponse.body));
  const independentResult = Array.isArray(independentResponse.body)
    ? independentResponse.body[0]
    : independentResponse.body;
  assert.equal(independentResult.code, 'sale_corrected', JSON.stringify(independentResult));
} finally {
  independentBarrier.write("commit; select 'INDEPENDENT_LOCK_RELEASED';");
  await independentBarrier.marker('INDEPENDENT_LOCK_RELEASED');
  independentBarrier.close();
}

const foreignEnvelope = correctionEnvelope(
  otherWorker,
  otherDevice,
  workerSale.saleId,
  1,
  [],
  '1200',
  '0',
);
const foreignResult = await mustRpc(otherWorker.token, 'correct_sale', {
  p_envelope: foreignEnvelope,
});
assert.equal(foreignResult.code, 'not_authorized', JSON.stringify(foreignResult));
assert.equal(
  Number(
    sql(
      `select count(*) from public.sale_amendments where operation_id=${q(foreignEnvelope.operationId)}::uuid`,
    ),
  ),
  0,
  'a different Worker cannot amend another Worker sale',
);

// Two independent sale subjects compete for one unit of a single approved
// count discrepancy. Holding the canonical count line makes both correction
// RPCs reach the shared capacity boundary before either can claim it.
const overlapShopId = uuid();
const overlapSessionOne = uuid();
const overlapSessionTwo = uuid();
const overlapSessionThree = uuid();
const overlapSessionFour = uuid();
const overlapSessionFive = uuid();
const overlapNonce = uuid();
const overlapOwnerDevice = uuid();
const overlapWorkerDevice = uuid();
const overlapShop = await admin('/rest/v1/shops', 'POST', {
  id: overlapShopId,
  name: `Correction overlap race ${overlapNonce}`,
});
assert.equal(overlapShop.response.status, 201, JSON.stringify(overlapShop.body));
for (const [actor, role] of [
  [owner, 'owner'],
  [worker, 'worker'],
]) {
  const membership = await admin('/rest/v1/shop_memberships', 'POST', {
    shop_id: overlapShopId,
    user_id: actor.id,
    role,
  });
  assert.equal(membership.response.status, 201, JSON.stringify(membership.body));
}
const overlapMemberships = new Map();
for (const actor of [owner, worker]) {
  const membership = await admin(
    `/rest/v1/shop_memberships?shop_id=eq.${overlapShopId}&user_id=eq.${actor.id}&select=id`,
    'GET',
  );
  assert.equal(membership.response.status, 200, JSON.stringify(membership.body));
  assert.equal(membership.body.length, 1);
  overlapMemberships.set(actor.id, membership.body[0].id);
}
await mustRpc(owner.token, 'open_shop_session', {
  p_session_id: overlapSessionOne,
  p_shop_id: overlapShopId,
});
// Refunds are paid from shop cash and are authorized only against a known cash basis
// (migration 20261107145000), so the overlap shop's Owner records an opening float while its first
// session is open, as the main shop does above. Later sessions carry that basis forward.
await mustRpc(owner.token, 'record_opening_cash_float', {
  p_shop_id: overlapShopId,
  p_float_id: uuid(),
  p_amount_cents: '500000',
  p_shop_session_id: overlapSessionOne,
});
// A refund that reverses a card payment is refused unless the shop's refund policy allows
// card-funded cash and the Owner has confirmed the applicable card rules. The reasons are the
// refund reason codes this suite uses.
assert.equal(
  (
    await mustRpc(owner.token, 'owner_set_refund_policy_v2', {
      p_shop_id: overlapShopId,
      p_return_window_days: 10,
      p_worker_per_refund_cents: '100000',
      p_worker_daily_cents: '200000',
      p_shop_daily_cents: '500000',
      p_allowed_reasons: [
        'count_decision_restoration_race',
        'approved_count_absorbs_refund',
        'pending_count_defers_refund_stock',
      ],
      p_allowed_conditions: ['returned_sellable'],
      p_require_return: false,
      p_allow_card_funded_cash: true,
      p_owner_approval_reasons: ['outside_policy'],
      p_blocked_reasons: ['fraud'],
      p_repeat_refund_threshold: 10,
      p_card_rules_confirmed: true,
    })
  ).code,
  'refund_policy_saved',
);
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: overlapSessionOne });
await mustRpc(owner.token, 'register_device_actor', {
  p_shop_id: overlapShopId,
  p_device_id: overlapOwnerDevice,
});
await mustRpc(worker.token, 'register_device_actor', {
  p_shop_id: overlapShopId,
  p_device_id: overlapWorkerDevice,
});

function overlapEnvelope(
  actor,
  deviceId,
  sessionId,
  operationType,
  payload,
  payloadVersion = 1,
  operationId = uuid(),
) {
  sequence += 1;
  return {
    envelopeVersion: 1,
    operationId,
    operationType,
    payloadVersion,
    shopId: overlapShopId,
    actorId: actor.id,
    actorMembershipId: overlapMemberships.get(actor.id),
    deviceId,
    localSequence: sequence,
    shopSessionId: sessionId,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  };
}

const overlapSourceProduct = uuid();
const overlapSourcePrice = uuid();
await mustRpc(owner.token, 'create_product', {
  p_product_id: overlapSourceProduct,
  p_shop_id: overlapShopId,
  p_name: `Overlap source ${overlapNonce}`,
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: overlapSourcePrice,
  p_price_cents: '1200',
});
const overlapReplacementProduct = uuid();
const overlapReplacementPrice = uuid();
await mustRpc(owner.token, 'create_product', {
  p_product_id: overlapReplacementProduct,
  p_shop_id: overlapShopId,
  p_name: `Overlap replacement ${overlapNonce}`,
  p_kind: 'digital_service',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: overlapReplacementPrice,
  p_price_cents: '1200',
});
const overlapOpening = overlapEnvelope(
  owner,
  overlapOwnerDevice,
  overlapSessionOne,
  'inventory.opening_balance',
  {
    openingId: uuid(),
    lines: [{ lineId: uuid(), productId: overlapSourceProduct, quantityThousandths: '10000' }],
  },
);
assert.equal(
  (await mustRpc(owner.token, 'inventory_opening_balance', { p_envelope: overlapOpening })).code,
  'opening_recorded',
);

const overlapSales = [];
for (let index = 0; index < 2; index += 1) {
  const saleId = uuid();
  const lineId = uuid();
  const sale = overlapEnvelope(
    owner,
    overlapOwnerDevice,
    overlapSessionOne,
    'sale.create',
    {
      saleId,
      payments: [{ paymentId: uuid(), method: 'cash', amountCents: '1200' }],
      lines: [
        {
          lineId,
          productId: overlapSourceProduct,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId: overlapSourcePrice,
          expectedLineTotalCents: '1200',
        },
      ],
    },
    2,
  );
  assert.equal(
    (await mustRpc(owner.token, 'create_sale', { p_envelope: sale })).code,
    'sale_recorded',
  );
  overlapSales.push({ saleId, lineId });
}

await mustRpc(owner.token, 'begin_shop_closing', { p_session_id: overlapSessionOne });
const overlapCashBeforeClose = await request(
  `/rest/v1/cash_position_view?shop_id=eq.${overlapShopId}&shop_session_id=eq.${overlapSessionOne}&select=expected_cash_cents`,
  { token: worker.token },
);
assert.equal(
  overlapCashBeforeClose.response.status,
  200,
  JSON.stringify(overlapCashBeforeClose.body),
);
const overlapClosingCashCount = await mustRpc(worker.token, 'cash_count', {
  p_envelope: overlapEnvelope(worker, overlapWorkerDevice, overlapSessionOne, 'cash.count', {
    countId: uuid(),
    countedCents: overlapCashBeforeClose.body[0].expected_cash_cents,
  }),
});
assert.equal(overlapClosingCashCount.code, 'cash_counted', JSON.stringify(overlapClosingCashCount));
await mustRpc(owner.token, 'close_shop_session', { p_session_id: overlapSessionOne });
await mustRpc(owner.token, 'open_shop_session', {
  p_session_id: overlapSessionTwo,
  p_shop_id: overlapShopId,
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: overlapSessionTwo });
const activationGate = await admin('/rest/v1/rpc/enable_closing_regime_activation', 'POST', {
  p_capability_version: 'sprint-13-0c-overlap-race',
  p_enabled_by: owner.id,
});
assert.equal(activationGate.response.status, 200, JSON.stringify(activationGate.body));
const activatedOverlapRegime = await admin('/rest/v1/rpc/activate_stock_count_regime', 'POST', {
  p_shop_id: overlapShopId,
  p_activated_by: owner.id,
});
assert.equal(
  activatedOverlapRegime.response.status,
  200,
  JSON.stringify(activatedOverlapRegime.body),
);
await mustRpc(owner.token, 'begin_shop_closing_v2', {
  p_session_id: overlapSessionTwo,
  p_blind_contract: 3,
});
const overlapScope = await mustRpc(worker.token, 'list_count_scope', {
  p_shop_id: overlapShopId,
  p_session_id: overlapSessionTwo,
});
assert.equal(overlapScope.products.length, 1, 'isolated overlap count has one physical product');
assert.equal(overlapScope.products[0].productId, overlapSourceProduct);
const overlapCountId = uuid();
const overlapCountOperation = overlapEnvelope(
  worker,
  overlapWorkerDevice,
  overlapSessionTwo,
  'stock.count_submit',
  {
    countId: overlapCountId,
    closingAttemptSeq: overlapScope.blindContext.closingAttemptSeq,
    blindContext: overlapScope.blindContext,
    localUnsyncedPhysicalCount: 0,
    lines: [
      {
        productId: overlapSourceProduct,
        unitCode: 'each',
        entryMarker: 'entered',
        countedQuantityThousandths: '9000',
      },
    ],
  },
);
assert.equal(
  (await mustRpc(worker.token, 'stock_count_submit', { p_envelope: overlapCountOperation })).code,
  'stock_count_recorded',
);
const overlapDecision = overlapEnvelope(
  owner,
  overlapOwnerDevice,
  overlapSessionTwo,
  'stock.reconciliation_decide',
  {
    decisionId: uuid(),
    countId: overlapCountId,
    lines: [
      {
        decisionLineId: uuid(),
        countLineProductId: overlapSourceProduct,
        decision: 'approve',
        seenDifferenceThousandths: '1000',
        reasonCode: 'count_confirmed',
      },
    ],
  },
);
assert.equal(
  (await mustRpc(owner.token, 'stock_reconciliation_decide', { p_envelope: overlapDecision })).code,
  'reconciliation_decided',
);
const overlapAttempt = Number(
  sql(
    `select max(seq) from public.shop_session_state_history where shop_id=${q(overlapShopId)}::uuid and session_id=${q(overlapSessionTwo)}::uuid and to_state='closing'`,
  ),
);
const overlapCashContext = await mustRpc(worker.token, 'get_cash_count_context', {
  p_shop_id: overlapShopId,
  p_session_id: overlapSessionTwo,
});
const overlapRegimeCashCount = await mustRpc(worker.token, 'cash_count', {
  p_envelope: overlapEnvelope(
    worker,
    overlapWorkerDevice,
    overlapSessionTwo,
    'cash.count',
    {
      countId: uuid(),
      countedCents: '502400',
      blindContext: overlapCashContext,
      localPhysicalOperationAttestation: {
        queued: 0,
        leased: 0,
        awaitingDependencies: 0,
        needsAttention: 0,
        rejected: 0,
        localRecovery: 0,
      },
    },
    2,
  ),
});
assert.equal(overlapRegimeCashCount.code, 'cash_counted', JSON.stringify(overlapRegimeCashCount));
const overlapCashCountId = overlapRegimeCashCount.metadata.entity_refs.find(
  (ref) => ref.type === 'cash_count',
).id;
const overlapClose = await mustRpc(owner.token, 'close_shop_session_v2', {
  p_session_id: overlapSessionTwo,
  p_closing_attempt_seq: overlapAttempt,
  p_close_id: uuid(),
  p_blind_contract: { countId: overlapCashCountId },
});
assert.equal(overlapClose.state, 'closed', JSON.stringify(overlapClose));
await mustRpc(owner.token, 'open_shop_session', {
  p_session_id: overlapSessionThree,
  p_shop_id: overlapShopId,
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: overlapSessionThree });

function overlapCorrection(actor, sale, operationId = uuid()) {
  return overlapEnvelope(
    actor,
    overlapOwnerDevice,
    overlapSessionThree,
    'sale.correct',
    {
      saleId: sale.saleId,
      expectedRevision: 0,
      lineCorrections: [
        {
          sourceType: 'sale_line',
          sourceLineId: sale.lineId,
          reverseQuantityThousandths: '1000',
          replacement: {
            productId: overlapReplacementProduct,
            quantityThousandths: '1000',
            pricingMode: 'fixed',
            priceId: overlapReplacementPrice,
          },
        },
      ],
      effectiveTenderCents: { cash: '1200', card: '0', credit: '0' },
      stockEffectAck: 'none',
    },
    1,
    operationId,
  );
}

const overlapCorrections = overlapSales.map((sale) => overlapCorrection(owner, sale));
const claimBarrier = databaseSession();
const claimBarrierName = `sc-claim-${uuid()}`;
claimBarrier.write(
  `begin; set application_name=${q(claimBarrierName)}; select product_id from public.stock_count_lines where shop_id=${q(overlapShopId)}::uuid and count_id=${q(overlapCountId)}::uuid and product_id=${q(overlapSourceProduct)}::uuid for update; select 'CLAIM_LOCK_HELD';`,
);
await claimBarrier.marker('CLAIM_LOCK_HELD');
const overlapRaceResponsesPromise = Promise.all(
  overlapCorrections.map((value) => rpc(owner.token, 'correct_sale', { p_envelope: value })),
);
try {
  await waitFor(
    () =>
      Number(
        sql(
          "select count(*) from pg_stat_activity where wait_event_type='Lock' and query ilike '%correct_sale%'",
        ),
      ) >= 2,
    'both sale corrections wait on the same canonical count line',
  );
} finally {
  claimBarrier.write("commit; select 'CLAIM_LOCK_RELEASED';");
  await claimBarrier.marker('CLAIM_LOCK_RELEASED');
  claimBarrier.close();
}
const overlapRaceResponses = await overlapRaceResponsesPromise;
for (const response of overlapRaceResponses)
  assert.equal(response.response.status, 200, JSON.stringify(response.body));
const overlapRaceResults = overlapRaceResponses.map(({ body }) =>
  Array.isArray(body) ? body[0] : body,
);
assert.deepEqual(
  overlapRaceResults.map((result) => result.code).sort(),
  ['reconciliation_overlap_capacity_exceeded', 'sale_corrected'],
  JSON.stringify(overlapRaceResults),
);
assert.equal(
  sql(
    `select count(*)||':'||sum(quantity)::text from public.sale_amendment_inventory_overlap_claims where shop_id=${q(overlapShopId)}::uuid and count_id=${q(overlapCountId)}::uuid and product_id=${q(overlapSourceProduct)}::uuid`,
  ),
  '1:1.000',
  'different sales cannot claim the same count discrepancy capacity twice',
);
assert.equal(
  Number(
    sql(`select count(*) from public.sale_amendments where shop_id=${q(overlapShopId)}::uuid`),
  ),
  1,
  'capacity loser leaves no amendment residue',
);
assert.equal(
  Number(
    sql(
      `select count(*) from public.inventory_movements where shop_id=${q(overlapShopId)}::uuid and movement_type='correction_restore'`,
    ),
  ),
  0,
  'absorbed winner does not post a duplicate restoration movement',
);

// RACE 9: a positive count decision and refund restoration serialize on the
// canonical product/count rows. Use credit tender so this stock race does not
// leave a cash payout pending at the session-close boundary.
const overlapCreditCustomerId = uuid();
function overlapSyntheticSaId() {
  const prefix = `800101${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}0${Math.floor(Math.random() * 10)}`;
  let sum = 0;
  for (let index = 0; index < 12; index += 1) {
    let digit = Number(prefix[index]);
    if ((index + 1) % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return `${prefix}${(10 - (sum % 10)) % 10}`;
}
const overlapCustomerRegistration = await mustRpc(owner.token, 'register_customer', {
  p_shop_id: overlapShopId,
  p_customer_id: overlapCreditCustomerId,
  p_name: 'Count race',
  p_surname: 'Refund',
  p_phone: `0${String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, '0')}`,
  p_id_number: overlapSyntheticSaId(),
  p_identity_inspected: true,
});
assert.equal(overlapCustomerRegistration.code, 'registered');
const overlapCreditAccess = await mustRpc(owner.token, 'set_customer_credit_access', {
  p_shop_id: overlapShopId,
  p_customer_id: overlapCreditCustomerId,
  p_request_id: uuid(),
  p_credit_enabled: true,
  p_limit_cents: '1000000',
  p_expected_version: 1,
});
assert.equal(overlapCreditAccess.code, 'credit_access_recorded');
async function createOverlapCreditSale(sessionId, saleId, saleLineId, quantity, totalCents) {
  const saleEnvelope = overlapEnvelope(
    worker,
    overlapWorkerDevice,
    sessionId,
    'sale.create',
    {
      saleId,
      customerId: overlapCreditCustomerId,
      payments: [{ paymentId: uuid(), method: 'credit', amountCents: totalCents }],
      lines: [
        {
          lineId: saleLineId,
          productId: overlapSourceProduct,
          pricingMode: 'fixed',
          quantityThousandths: quantity,
          priceId: overlapSourcePrice,
          expectedLineTotalCents: totalCents,
        },
      ],
    },
    3,
  );
  const reservation = await mustRpc(worker.token, 'reserve_credit_sale_operation', {
    p_shop_id: overlapShopId,
    p_reservation_request_id: uuid(),
    p_operation_type: saleEnvelope.operationType,
    p_payload_version: saleEnvelope.payloadVersion,
  });
  assert.equal(reservation.kind, 'reserved', JSON.stringify(reservation));
  saleEnvelope.operationId = reservation.operationId;
  const result = await mustRpc(worker.token, 'create_sale', { p_envelope: saleEnvelope });
  assert.equal(result.code, 'sale_recorded', JSON.stringify(result));
}
const restorationSaleId = uuid();
const restorationSaleLineId = uuid();
await createOverlapCreditSale(
  overlapSessionThree,
  restorationSaleId,
  restorationSaleLineId,
  '2000',
  '2400',
);
let restorationAuthorizationId;
await mustRpc(owner.token, 'begin_shop_closing_v2', {
  p_session_id: overlapSessionThree,
  p_blind_contract: 3,
});
const restorationScope = await mustRpc(worker.token, 'list_count_scope', {
  p_shop_id: overlapShopId,
  p_session_id: overlapSessionThree,
});
assert.equal(restorationScope.products.length, 1);
const restorationExpected = BigInt(
  sql(`select (sum(quantity_delta)*1000)::bigint::text
  from public.inventory_movements where shop_id=${q(overlapShopId)}::uuid and product_id=${q(overlapSourceProduct)}::uuid`),
);
const restorationCountId = uuid();
const restorationCount = await mustRpc(worker.token, 'stock_count_submit', {
  p_envelope: overlapEnvelope(
    worker,
    overlapWorkerDevice,
    overlapSessionThree,
    'stock.count_submit',
    {
      countId: restorationCountId,
      closingAttemptSeq: restorationScope.blindContext.closingAttemptSeq,
      blindContext: restorationScope.blindContext,
      localUnsyncedPhysicalCount: 0,
      lines: [
        {
          productId: overlapSourceProduct,
          unitCode: 'each',
          entryMarker: 'entered',
          countedQuantityThousandths: (restorationExpected + 2000n).toString(),
        },
      ],
    },
  ),
});
assert.equal(restorationCount.code, 'stock_count_recorded', JSON.stringify(restorationCount));
const restorationCashContext = await mustRpc(worker.token, 'get_cash_count_context', {
  p_shop_id: overlapShopId,
  p_session_id: overlapSessionThree,
});
const restorationCashCount = await mustRpc(worker.token, 'cash_count', {
  p_envelope: overlapEnvelope(
    worker,
    overlapWorkerDevice,
    overlapSessionThree,
    'cash.count',
    {
      countId: uuid(),
      countedCents: '502400',
      blindContext: restorationCashContext,
      localPhysicalOperationAttestation: {
        queued: 0,
        leased: 0,
        awaitingDependencies: 0,
        needsAttention: 0,
        rejected: 0,
        localRecovery: 0,
      },
    },
    2,
  ),
});
assert.equal(restorationCashCount.code, 'cash_counted', JSON.stringify(restorationCashCount));
const restorationClosingSeq = Number(
  sql(`select max(seq) from public.shop_session_state_history
  where shop_id=${q(overlapShopId)}::uuid and session_id=${q(overlapSessionThree)}::uuid and to_state='closing'`),
);
const restorationClose = await mustRpc(owner.token, 'close_shop_session_v2', {
  p_session_id: overlapSessionThree,
  p_closing_attempt_seq: restorationClosingSeq,
  p_close_id: uuid(),
  p_blind_contract: {
    countId: restorationCashCount.metadata.entity_refs.find((ref) => ref.type === 'cash_count').id,
  },
});
assert.equal(restorationClose.state, 'closed', JSON.stringify(restorationClose));
await mustRpc(owner.token, 'open_shop_session', {
  p_session_id: overlapSessionFour,
  p_shop_id: overlapShopId,
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: overlapSessionFour });

const restorationDecisionEnvelope = overlapEnvelope(
  owner,
  overlapOwnerDevice,
  overlapSessionThree,
  'stock.reconciliation_decide',
  {
    decisionId: uuid(),
    countId: restorationCountId,
    lines: [
      {
        decisionLineId: uuid(),
        countLineProductId: overlapSourceProduct,
        decision: 'approve',
        seenDifferenceThousandths: '2000',
        reasonCode: 'count_confirmed',
      },
    ],
  },
);
const restorationAuthorizationEnvelope = overlapEnvelope(
  owner,
  overlapOwnerDevice,
  overlapSessionFour,
  'sale.refund.authorize',
  {
    saleId: restorationSaleId,
    expectedRevision: 0,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: restorationSaleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'returned_sellable',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '0',
      cardReversalCents: '0',
      creditReversalCents: '1200',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'defer_to_count',
    reasonCode: 'count_decision_restoration_race',
  },
);
const restorationProductGate = databaseSession();
const restorationGateName = `sc-refund-count-${uuid()}`;
restorationProductGate.write(`begin; set application_name=${q(restorationGateName)}; select id from public.products
  where shop_id=${q(overlapShopId)}::uuid and id=${q(overlapSourceProduct)}::uuid for update; select 'RESTORE_PRODUCT_HELD';`);
await restorationProductGate.marker('RESTORE_PRODUCT_HELD');
let decisionEarlyResponse;
let authorizationEarlyResponse;
const decisionPromise = rpc(owner.token, 'stock_reconciliation_decide', {
  p_envelope: restorationDecisionEnvelope,
}).then((result) => {
  decisionEarlyResponse = result;
  return result;
});
const authorizationPromise = rpc(owner.token, 'sale_refund_authorize', {
  p_envelope: restorationAuthorizationEnvelope,
}).then((result) => {
  authorizationEarlyResponse = result;
  return result;
});
const decisionPid = Number(
  sql(`select pid from pg_stat_activity where application_name=${q(restorationGateName)}`),
);
const restorationWaiters = () =>
  JSON.parse(
    sql(`select coalesce(json_agg(json_build_object(
  'pid',pid,'query',query,'blockers',pg_blocking_pids(pid)) order by pid),'[]'::json)::text
  from pg_stat_activity where wait_event_type='Lock'`),
  );
let latestRestorationWaiters = [];
const raceWaitChainObserved = () => {
  const waiters = restorationWaiters();
  latestRestorationWaiters = waiters;
  const countWaiter = waiters.find((waiter) =>
    waiter.query.toLowerCase().includes('stock_reconciliation_decide'),
  );
  const refundWaiter = waiters.find((waiter) =>
    waiter.query.toLowerCase().includes('sale_refund_authorize'),
  );
  return Boolean(
    countWaiter &&
    refundWaiter &&
    (countWaiter.blockers.includes(decisionPid) ||
      waiters.some(
        (waiter) => waiter.pid === countWaiter.blockers[0] && waiter.blockers.includes(decisionPid),
      )) &&
    (refundWaiter.blockers.includes(decisionPid) ||
      refundWaiter.blockers.includes(countWaiter.pid) ||
      waiters.some(
        (waiter) =>
          waiter.pid === refundWaiter.blockers[0] &&
          (waiter.blockers.includes(decisionPid) || waiter.blockers.includes(countWaiter.pid)),
      )),
  );
};
try {
  await waitFor(
    () => decisionEarlyResponse !== undefined || raceWaitChainObserved(),
    'count decision to wait on the held product lock',
  );
  if (decisionEarlyResponse !== undefined)
    throw new Error(
      `count decision did not wait: ${JSON.stringify({
        response: decisionEarlyResponse,
        lastWaiters: latestRestorationWaiters,
      })}`,
    );
  await waitFor(
    () => authorizationEarlyResponse !== undefined || raceWaitChainObserved(),
    'count decision and refund authorization to wait in the product-lock chain',
  );
  if (authorizationEarlyResponse !== undefined)
    throw new Error(
      `refund authorization left the lock chain early: ${JSON.stringify({
        response: authorizationEarlyResponse,
        waiters: restorationWaiters(),
      })}`,
    );
  assert.ok(
    raceWaitChainObserved(),
    `pg_blocking_pids observes count decision and refund authorization in the product-lock chain: ${JSON.stringify(restorationWaiters())}`,
  );
} finally {
  restorationProductGate.write("commit; select 'RESTORE_PRODUCT_RELEASED';");
  await restorationProductGate.marker('RESTORE_PRODUCT_RELEASED');
  restorationProductGate.close();
}
const [decisionResponse, authorizationResponse] = await Promise.all([
  decisionPromise,
  authorizationPromise,
]);
assert.equal(decisionResponse.response.status, 200, JSON.stringify(decisionResponse.body));
assert.equal(
  authorizationResponse.response.status,
  200,
  JSON.stringify(authorizationResponse.body),
);
const decisionResult = Array.isArray(decisionResponse.body)
  ? decisionResponse.body[0]
  : decisionResponse.body;
const authorizationResult = Array.isArray(authorizationResponse.body)
  ? authorizationResponse.body[0]
  : authorizationResponse.body;
assert.equal(authorizationResult.code, 'refund_authorized', JSON.stringify(authorizationResult));
restorationAuthorizationId = authorizationResult.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
).id;
assert.equal(decisionResult.code, 'reconciliation_decided', JSON.stringify(decisionResult));

const restorationRaceFacts = JSON.parse(
  sql(`select jsonb_build_object(
  'positiveCountAdjustment',(select count(*) from public.inventory_movements where shop_id=${q(overlapShopId)}::uuid
    and operation_id=${q(restorationDecisionEnvelope.operationId)}::uuid and movement_type='count_adjustment'
    and quantity_delta=2),
  'refundRestores',(select count(*) from public.inventory_movements where shop_id=${q(overlapShopId)}::uuid
    and operation_id=${q(restorationAuthorizationEnvelope.operationId)}::uuid and movement_type='refund_restore'),
  'disposition',(select inventory_effect_state from public.sale_amendment_lines where shop_id=${q(overlapShopId)}::uuid
    and amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(overlapShopId)}::uuid
      and authorization_id=${q(restorationAuthorizationId)}::uuid)),
  'claim',(select count(*) from public.sale_amendment_inventory_overlap_claims where shop_id=${q(overlapShopId)}::uuid
    and amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(overlapShopId)}::uuid
      and authorization_id=${q(restorationAuthorizationId)}::uuid))
)::text`),
);
assert.equal(restorationRaceFacts.positiveCountAdjustment, 1, JSON.stringify(restorationRaceFacts));
assert.equal(
  restorationRaceFacts.refundRestores,
  0,
  'count adjustment and refund never double-restore stock',
);
assert.ok(
  ['absorbed_by_count', 'deferred_to_count'].includes(restorationRaceFacts.disposition),
  JSON.stringify(restorationRaceFacts),
);
assert.equal(
  Number(restorationRaceFacts.claim),
  restorationRaceFacts.disposition === 'absorbed_by_count' ? 1 : 0,
  'absorbed restoration has one claim; pending-first restoration is durably deferred',
);

// M1-A: a second valid refund line overlaps the remaining approved positive
// count capacity. It must complete as absorbed_by_count with the exact count
// and decision-line provenance, and must never post refund_restore.
const absorbedAuthorizationEnvelope = overlapEnvelope(
  owner,
  overlapOwnerDevice,
  overlapSessionFour,
  'sale.refund.authorize',
  {
    saleId: restorationSaleId,
    expectedRevision: 1,
    lines: [
      {
        sourceType: 'sale_line',
        sourceLineId: restorationSaleLineId,
        reverseQuantityThousandths: '1000',
        returnDisposition: 'returned_sellable',
      },
    ],
    tenderInstruction: {
      cashReversalCents: '0',
      cardReversalCents: '0',
      creditReversalCents: '1200',
    },
    reimbursementInstruction: { cashCents: '0', cardCents: '0' },
    stockEffectAck: 'defer_to_count',
    reasonCode: 'approved_count_absorbs_refund',
  },
);
const absorbedAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: absorbedAuthorizationEnvelope,
});
assert.equal(
  absorbedAuthorization.code,
  'refund_authorized',
  JSON.stringify(absorbedAuthorization),
);
const absorbedAuthorizationId = absorbedAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
).id;
const absorbedFacts = JSON.parse(
  sql(`select jsonb_build_object(
  'state',(select current_state from private.sale_refund_authorizations where shop_id=${q(overlapShopId)}::uuid and id=${q(absorbedAuthorizationId)}::uuid),
  'effect',(select l.inventory_effect_state from private.sale_refund_completions c join public.sale_amendment_lines l
    on l.shop_id=c.shop_id and l.amendment_id=c.amendment_id where c.shop_id=${q(overlapShopId)}::uuid and c.authorization_id=${q(absorbedAuthorizationId)}::uuid),
  'count',(select l.overlap_count_id::text from private.sale_refund_completions c join public.sale_amendment_lines l
    on l.shop_id=c.shop_id and l.amendment_id=c.amendment_id where c.shop_id=${q(overlapShopId)}::uuid and c.authorization_id=${q(absorbedAuthorizationId)}::uuid),
  'decision',(select c.decision_line_id::text from public.sale_amendment_inventory_overlap_claims c where c.shop_id=${q(overlapShopId)}::uuid
    and c.amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(absorbedAuthorizationId)}::uuid)),
  'expectedDecision',(select d.id::text from public.stock_reconciliation_decision_lines d where d.shop_id=${q(overlapShopId)}::uuid
    and d.count_id=${q(restorationCountId)}::uuid and d.product_id=${q(overlapSourceProduct)}::uuid and d.decision='approve'),
  'claims',(select count(*) from public.sale_amendment_inventory_overlap_claims where shop_id=${q(overlapShopId)}::uuid
    and amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(absorbedAuthorizationId)}::uuid)),
  'restores',(select count(*) from public.inventory_movements where shop_id=${q(overlapShopId)}::uuid
    and movement_type='refund_restore' and operation_id=${q(absorbedAuthorizationEnvelope.operationId)}::uuid),
  'refundMovementTotal',(select coalesce(sum(quantity_delta),0)::text from public.inventory_movements where shop_id=${q(overlapShopId)}::uuid
    and product_id=${q(overlapSourceProduct)}::uuid and movement_type='refund_restore'
    and operation_id in (${q(restorationAuthorizationEnvelope.operationId)}::uuid,${q(absorbedAuthorizationEnvelope.operationId)}::uuid))
)::text`),
);
assert.deepEqual(absorbedFacts, {
  state: 'completed',
  effect: 'absorbed_by_count',
  count: restorationCountId,
  decision: absorbedFacts.expectedDecision,
  expectedDecision: absorbedFacts.expectedDecision,
  claims: 1,
  restores: 0,
  refundMovementTotal: '0',
});

// M1-B: authorize a card-funded cash refund, reject an unsafe finalization,
// then complete it before close. A later positive count must not duplicate that restoration.
const deferredSaleId = uuid();
const deferredSaleLineId = uuid();
assert.equal(
  (
    await mustRpc(owner.token, 'create_sale', {
      p_envelope: overlapEnvelope(
        owner,
        overlapOwnerDevice,
        overlapSessionFour,
        'sale.create',
        {
          saleId: deferredSaleId,
          payments: [
            { paymentId: uuid(), method: 'card', amountCents: '1200', terminalApproved: true },
          ],
          lines: [
            {
              lineId: deferredSaleLineId,
              productId: overlapSourceProduct,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: overlapSourcePrice,
              expectedLineTotalCents: '1200',
            },
          ],
        },
        2,
      ),
    })
  ).code,
  'sale_recorded',
);
const deferredAuthorization = await mustRpc(owner.token, 'sale_refund_authorize', {
  p_envelope: overlapEnvelope(
    owner,
    overlapOwnerDevice,
    overlapSessionFour,
    'sale.refund.authorize',
    {
      saleId: deferredSaleId,
      expectedRevision: 0,
      lines: [
        {
          sourceType: 'sale_line',
          sourceLineId: deferredSaleLineId,
          reverseQuantityThousandths: '1000',
          returnDisposition: 'returned_sellable',
        },
      ],
      tenderInstruction: {
        cashReversalCents: '0',
        cardReversalCents: '1200',
        creditReversalCents: '0',
      },
      reimbursementInstruction: { cashCents: '0', cardCents: '0' },
      stockEffectAck: 'defer_to_count',
      reasonCode: 'pending_count_defers_refund_stock',
    },
  ),
});
assert.equal(
  deferredAuthorization.code,
  'refund_authorized',
  JSON.stringify(deferredAuthorization),
);
const deferredAuthorizationId = deferredAuthorization.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_authorization',
).id;
const deferredAttempt = await mustRpc(worker.token, 'sale_refund_attempt_start', {
  p_envelope: overlapEnvelope(
    worker,
    overlapWorkerDevice,
    overlapSessionFour,
    'sale.refund.attempt_start',
    {
      authorizationId: deferredAuthorizationId,
      method: 'cash',
      expectedAmountCents: '1200',
    },
  ),
});
assert.equal(deferredAttempt.code, 'refund_attempt_started', JSON.stringify(deferredAttempt));
const deferredAttemptId = deferredAttempt.metadata.entity_refs.find(
  (ref) => ref.type === 'refund_attempt',
).id;
assert.equal(
  (
    await mustRpc(worker.token, 'sale_refund_attempt_report', {
      p_envelope: overlapEnvelope(
        worker,
        overlapWorkerDevice,
        overlapSessionFour,
        'sale.refund.attempt_report',
        {
          attemptId: deferredAttemptId,
          outcome: 'executed',
          externalReference: `m1-deferred-${uuid()}`,
        },
      ),
    })
  ).code,
  'refund_attempt_reported',
);
const deferredFinalizeEnvelope = overlapEnvelope(
  worker,
  overlapWorkerDevice,
  overlapSessionFour,
  'sale.refund.finalize',
  { authorizationId: deferredAuthorizationId },
);

// L1: the stock overlap becomes unknown after this refund is authorized. The
// defensive missing-ack finalization path must reject without leaking facts.
const l1FinalizeProbeEnvelope = overlapEnvelope(
  worker,
  overlapWorkerDevice,
  overlapSessionFour,
  'sale.refund.finalize',
  { authorizationId: deferredAuthorizationId },
);
const l1FactsSnapshot = () =>
  sql(`select jsonb_build_object(
  'state',(select current_state from private.sale_refund_authorizations where shop_id=${q(overlapShopId)}::uuid and id=${q(deferredAuthorizationId)}::uuid),
  'attempts',(select count(*) from private.sale_refund_attempts where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(deferredAuthorizationId)}::uuid),
  'phases',(select count(*) from private.sale_refund_finalization_phases where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(deferredAuthorizationId)}::uuid),
  'completions',(select count(*) from private.sale_refund_completions where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(deferredAuthorizationId)}::uuid),
  'amendments',(select count(*) from public.sale_amendments where shop_id=${q(overlapShopId)}::uuid and sale_id=${q(deferredSaleId)}::uuid and amendment_kind='refund'),
  'payouts',(select count(*) from private.sale_refund_payouts where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(deferredAuthorizationId)}::uuid),
  'reimbursements',(select count(*) from private.sale_refund_payout_reimbursements where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(deferredAuthorizationId)}::uuid),
  'reductions',(select count(*) from private.credit_obligation_reductions where shop_id=${q(overlapShopId)}::uuid and sale_amendment_id in
    (select amendment_id from private.sale_refund_completions where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(deferredAuthorizationId)}::uuid)),
  'cashRefunds',(select count(*) from public.cash_movements where shop_id=${q(overlapShopId)}::uuid and movement_type='cash_refund'
    and sale_refund_payout_id in (select id from private.sale_refund_payouts where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(deferredAuthorizationId)}::uuid)),
  'restores',(select count(*) from public.inventory_movements where shop_id=${q(overlapShopId)}::uuid and movement_type='refund_restore'
    and operation_id in (select completion_operation_id from private.sale_refund_completions where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(deferredAuthorizationId)}::uuid))
)::text`);
const l1FactsBefore = l1FactsSnapshot();
const l1OverlapDefinition = sql(
  `select pg_catalog.pg_get_functiondef('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure)`,
);
let l1RejectedFinalize;
try {
  sql(`begin;
    set local session_replication_role=replica;
    update private.sale_refund_authorizations set stock_effect_ack='none'
      where shop_id=${q(overlapShopId)}::uuid and id=${q(deferredAuthorizationId)}::uuid;
    set local session_replication_role=origin;
    commit;
    do $l1_force_unknown$
    declare source text; needle text; replacement text;
    begin
      source:=pg_catalog.pg_get_functiondef('private.sale_correction_stock_overlap(uuid,uuid,text,uuid,uuid,numeric)'::regprocedure);
      needle:=$needle$begin
  if target_source_kind='sale_line' then$needle$;
      replacement:=$replacement$begin
  return query select 'unknown'::text,null::uuid,null::uuid; return;
  if target_source_kind='sale_line' then$replacement$;
      if pg_catalog.strpos(source,needle)=0 then raise exception 'L1_OVERLAP_MUTATION_ANCHOR_MISSING'; end if;
      execute pg_catalog.replace(source,needle,replacement);
    end
    $l1_force_unknown$;`);
  l1RejectedFinalize = await mustRpc(worker.token, 'sale_refund_finalize', {
    p_envelope: l1FinalizeProbeEnvelope,
  });
} finally {
  sql(`do $l1_restore_overlap$
  begin execute ${q(l1OverlapDefinition)}; end
  $l1_restore_overlap$;
  begin;
  set local session_replication_role=replica;
  update private.sale_refund_authorizations set stock_effect_ack='defer_to_count'
    where shop_id=${q(overlapShopId)}::uuid and id=${q(deferredAuthorizationId)}::uuid;
  set local session_replication_role=origin;
  commit;`);
}
assert.equal(
  l1RejectedFinalize.code,
  'reconciliation_overlap_unknown',
  'L1 exact unknown-overlap fallback persists the named rejected result',
);
assert.equal(
  l1FactsSnapshot(),
  l1FactsBefore,
  'L1 nested rollback leaves state, phase, amendment, payout, repayment, cash, and inventory facts unchanged',
);
const l1Replay = await mustRpc(worker.token, 'sale_refund_finalize', {
  p_envelope: l1FinalizeProbeEnvelope,
});
assert.equal(l1Replay.replayed, true, 'L1 rejected finalization result replays idempotently');
assert.equal(l1Replay.code, 'reconciliation_overlap_unknown');
const deferredFinalizeResult = await mustRpc(worker.token, 'sale_refund_finalize', {
  p_envelope: deferredFinalizeEnvelope,
});
assert.equal(
  deferredFinalizeResult.code,
  'refund_completed',
  JSON.stringify(deferredFinalizeResult),
);
await mustRpc(owner.token, 'begin_shop_closing_v2', {
  p_session_id: overlapSessionFour,
  p_blind_contract: 3,
});
const deferredScope = await mustRpc(worker.token, 'list_count_scope', {
  p_shop_id: overlapShopId,
  p_session_id: overlapSessionFour,
});
assert.equal(deferredScope.products.length, 1);
const deferredExpected = BigInt(
  sql(`select (sum(quantity_delta)*1000)::bigint::text
  from public.inventory_movements where shop_id=${q(overlapShopId)}::uuid and product_id=${q(overlapSourceProduct)}::uuid`),
);
const deferredCountId = uuid();
const deferredCount = await mustRpc(worker.token, 'stock_count_submit', {
  p_envelope: overlapEnvelope(
    worker,
    overlapWorkerDevice,
    overlapSessionFour,
    'stock.count_submit',
    {
      countId: deferredCountId,
      closingAttemptSeq: deferredScope.blindContext.closingAttemptSeq,
      blindContext: deferredScope.blindContext,
      localUnsyncedPhysicalCount: 0,
      lines: [
        {
          productId: overlapSourceProduct,
          unitCode: 'each',
          entryMarker: 'entered',
          countedQuantityThousandths: (deferredExpected + 1000n).toString(),
        },
      ],
    },
  ),
});
assert.equal(deferredCount.code, 'stock_count_recorded', JSON.stringify(deferredCount));
const deferredClosingSeq = Number(
  sql(`select max(seq) from public.shop_session_state_history
  where shop_id=${q(overlapShopId)}::uuid and session_id=${q(overlapSessionFour)}::uuid and to_state='closing'`),
);
assert.equal(
  (
    await mustRpc(owner.token, 'close_shop_session_with_exception', {
      p_session_id: overlapSessionFour,
      p_closing_attempt_seq: deferredClosingSeq,
      p_close_id: uuid(),
      p_reason_code: 'worker_unavailable',
      p_note: null,
      p_acknowledged_items: ['cash_count_missing'],
    })
  ).state,
  'closed',
);
await mustRpc(owner.token, 'open_shop_session', {
  p_session_id: overlapSessionFive,
  p_shop_id: overlapShopId,
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: overlapSessionFive });
const deferredFacts = JSON.parse(
  sql(`select jsonb_build_object(
  'state',(select current_state from private.sale_refund_authorizations where shop_id=${q(overlapShopId)}::uuid and id=${q(deferredAuthorizationId)}::uuid),
  'effect',(select l.inventory_effect_state from private.sale_refund_completions c join public.sale_amendment_lines l
    on l.shop_id=c.shop_id and l.amendment_id=c.amendment_id where c.shop_id=${q(overlapShopId)}::uuid and c.authorization_id=${q(deferredAuthorizationId)}::uuid),
  'overlapCount',(select l.overlap_count_id::text from private.sale_refund_completions c join public.sale_amendment_lines l
    on l.shop_id=c.shop_id and l.amendment_id=c.amendment_id where c.shop_id=${q(overlapShopId)}::uuid and c.authorization_id=${q(deferredAuthorizationId)}::uuid),
  'pendingCount',(select count(*) from public.stock_count_lines l where l.shop_id=${q(overlapShopId)}::uuid and l.count_id=${q(deferredCountId)}::uuid
    and l.product_id=${q(overlapSourceProduct)}::uuid and l.difference=1 and l.is_decidable),
  'decisions',(select count(*) from public.stock_reconciliation_decision_lines where shop_id=${q(overlapShopId)}::uuid and count_id=${q(deferredCountId)}::uuid),
  'claims',(select count(*) from public.sale_amendment_inventory_overlap_claims where shop_id=${q(overlapShopId)}::uuid
    and amendment_id=(select amendment_id from private.sale_refund_completions where shop_id=${q(overlapShopId)}::uuid and authorization_id=${q(deferredAuthorizationId)}::uuid)),
  'restores',(select count(*) from public.inventory_movements where shop_id=${q(overlapShopId)}::uuid
    and movement_type='refund_restore' and operation_id=${q(deferredFinalizeEnvelope.operationId)}::uuid)
)::text`),
);
assert.deepEqual(deferredFacts, {
  state: 'completed',
  effect: 'restore_posted',
  overlapCount: null,
  pendingCount: 1,
  decisions: 0,
  claims: 0,
  restores: 1,
});

console.log(
  'Sale correction API passed: trusted command, Worker authority, exact replay, revision serialization, count-capacity serialization, and RACE 9 count-decision/refund-authorization wait proof.',
);
