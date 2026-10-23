import assertModule from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ownerActivityPageSchema,
  ownerAttentionPageSchema,
} from '../packages/sync-contracts/src/owner-dashboard.ts';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

let assertions = 0;
const assert = new Proxy(assertModule, {
  get(target, key) {
    const value = Reflect.get(target, key, target);
    return typeof value === 'function'
      ? (...args) => {
          assertions++;
          return Reflect.apply(value, target, args);
        }
      : value;
  },
});
const local = localSupabaseEnvironment();
const apiUrl = requireLocalUrl(local.API_URL);
const { ANON_KEY: anonKey, SERVICE_ROLE_KEY: serviceKey } = local;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');
const sql = (statement) =>
  execFileSync(
    'psql',
    [local.DB_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    { encoding: 'utf8' },
  ).trim();
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const uuid = () => randomUUID();
function startPsql(appName) {
  const child = spawn('psql', [local.DB_URL, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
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
async function waitForSql(description, query, expected, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const actual = sql(query);
    if (typeof expected === 'function' ? expected(actual) : actual === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${description}.`);
}
const conservationManifest = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('./fixtures/sprint-13-3-conservation-manifest.json', import.meta.url)),
    'utf8',
  ),
);
const conservationQuery = `select coalesce(jsonb_agg(to_jsonb(s) order by s.object_name collate "C"),'[]'::jsonb)::text from (${[
  ...conservationManifest.relations
    .filter((relation) => ['F', 'C'].includes(relation.class))
    .map((relation) => {
      const schema = `"${relation.schema.replaceAll('"', '""')}"`;
      const table = `"${relation.name.replaceAll('"', '""')}"`;
      const order = relation.primaryKey
        .map((column) => `t."${column.replaceAll('"', '""')}"::text collate "C"`)
        .join(',');
      return `select ${q(`${relation.schema}.${relation.name}`)} object_name,count(*)::text row_count,
      encode(extensions.digest(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' order by ${order}),''),'UTF8'),'sha256'),'hex') state_hash
      from ${schema}.${table} t`;
    }),
  ...conservationManifest.sequences
    .filter((sequence) => ['F', 'C'].includes(sequence.class))
    .map((sequence) => {
      const schema = `"${sequence.schema.replaceAll('"', '""')}"`;
      const name = `"${sequence.name.replaceAll('"', '""')}"`;
      return `select ${q(`${sequence.schema}.${sequence.name}`)} object_name,last_value::text||':'||is_called::text row_count,
      encode(extensions.digest(convert_to(last_value::text||':'||is_called::text,'UTF8'),'sha256'),'hex') state_hash from ${schema}.${name}`;
    }),
].join(' union all ')}) s`;
const factsDigest = () => sql(conservationQuery);
function assertNoCanonicalDelta(beforeSnapshot, label) {
  assert.equal(
    factsDigest(),
    beforeSnapshot,
    `${label} preserves every manifest F/C relation and sequence`,
  );
}
const krRelations = conservationManifest.relations.filter((relation) =>
  ['K', 'R'].includes(relation.class),
);
function krState() {
  const rows = krRelations.map((relation) => {
    const schema = `"${relation.schema.replaceAll('"', '""')}"`;
    const table = `"${relation.name.replaceAll('"', '""')}"`;
    const order = relation.primaryKey
      .map((column) => `t."${column.replaceAll('"', '""')}"::text collate "C"`)
      .join(',');
    return `select ${q(`${relation.schema}.${relation.name}`)} relation,
      coalesce(jsonb_agg(to_jsonb(t) order by ${order}),'[]'::jsonb) rows
      from ${schema}.${table} t where t.shop_id=${q(shopId)}::uuid`;
  });
  return JSON.parse(
    sql(
      `select coalesce(jsonb_agg(to_jsonb(s) order by s.relation collate "C"),'[]'::jsonb)::text from (${rows.join(' union all ')}) s`,
    ),
  );
}
function assertKrDelta(before, expectedChanges, label) {
  const after = krState();
  for (const relation of krRelations) {
    const name = `${relation.schema}.${relation.name}`;
    const beforeRows = new Map(
      (before.find((item) => item.relation === name)?.rows ?? []).map((row) => [
        relation.primaryKey.map((key) => row[key]).join(':'),
        JSON.stringify(row),
      ]),
    );
    const afterRows = new Map(
      (after.find((item) => item.relation === name)?.rows ?? []).map((row) => [
        relation.primaryKey.map((key) => row[key]).join(':'),
        JSON.stringify(row),
      ]),
    );
    let changed = 0;
    for (const [key, row] of afterRows)
      if (beforeRows.has(key) && beforeRows.get(key) !== row) changed++;
    const added = [...afterRows.keys()].filter((key) => !beforeRows.has(key)).length;
    const removed = [...beforeRows.keys()].filter((key) => !afterRows.has(key)).length;
    const actual = added + changed + removed;
    const expected = expectedChanges[name] ?? 0;
    assert.equal(actual, expected, `${label}: ${name} exact K/R row delta`);
  }
}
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
const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
async function newUser(label) {
  const email = `${label}-${uuid()}@example.test`;
  const password = `Resolution-${uuid()}-Aa9!`;
  const created = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.response.status, 200, JSON.stringify(created.body));
  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.body));
  return { id: created.body.id, token: login.body.access_token };
}
async function mustRpc(token, name, args) {
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 200, JSON.stringify({ name, body: result.body }));
  const body = Array.isArray(result.body) ? result.body[0] : result.body;
  if (
    [
      'resolution_verify',
      'resolution_acknowledge',
      'resolution_withdraw',
      'recovery_claim_submit',
    ].includes(name)
  ) {
    assert.ok(
      ['result', 'conflict'].includes(body.kind),
      `${name} returns a canonical operation outcome`,
    );
    if (body.kind === 'conflict') {
      assert.equal(body.code, 'operation_id_conflict');
    } else {
      assert.match(body.operationId, /^[0-9a-f-]{36}$/u);
      assert.ok(
        ['accepted', 'rejected', 'needs_attention', 'awaiting_dependencies'].includes(body.state),
      );
      assert.equal(typeof body.replayed, 'boolean');
    }
  }
  return body;
}
const owner = await newUser('resolution-owner');
const worker = await newUser('resolution-worker');
const shopId = uuid();
const sessionId = uuid();
const ownerMembership = uuid();
const workerMembership = uuid();
const ownerDevice = uuid();
const workerDevice = uuid();
const madeShop = await admin('/rest/v1/shops', 'POST', {
  id: shopId,
  name: `Resolution API ${uuid()}`,
});
assert.equal(madeShop.response.status, 201, JSON.stringify(madeShop.body));
for (const [id, user, role] of [
  [ownerMembership, owner, 'owner'],
  [workerMembership, worker, 'worker'],
]) {
  const inserted = await admin('/rest/v1/shop_memberships', 'POST', {
    id,
    shop_id: shopId,
    user_id: user.id,
    role,
  });
  assert.equal(inserted.response.status, 201, JSON.stringify(inserted.body));
}
await mustRpc(owner.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: ownerDevice,
});
await mustRpc(worker.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: workerDevice,
});
await mustRpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
await mustRpc(owner.token, 'record_opening_cash_float', {
  p_shop_id: shopId,
  p_float_id: uuid(),
  p_amount_cents: '10000',
  p_shop_session_id: sessionId,
});
await mustRpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
const productId = uuid();
const priceId = uuid();
await mustRpc(owner.token, 'create_product', {
  p_product_id: productId,
  p_shop_id: shopId,
  p_name: 'Resolution API physical',
  p_kind: 'physical',
  p_unit_code: 'each',
  p_pricing_mode: 'fixed',
  p_price_id: priceId,
  p_price_cents: 100,
});
let ownerSeq = 0;
const envelope = (actor, membership, device, localSequence, operationType, payload) => ({
  envelopeVersion: 1,
  operationId: uuid(),
  operationType,
  payloadVersion: 1,
  shopId,
  actorId: actor.id,
  actorMembershipId: membership,
  deviceId: device,
  localSequence,
  shopSessionId: sessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload,
});
const operationId = uuid();
const saleEnvelope = envelope(owner, ownerMembership, ownerDevice, ++ownerSeq, 'sale.create', {
  saleId: uuid(),
  lines: [
    {
      lineId: uuid(),
      productId,
      pricingMode: 'fixed',
      quantityThousandths: '1000',
      priceId,
      expectedLineTotalCents: '100',
    },
  ],
});
saleEnvelope.operationId = operationId;
const sale = await mustRpc(owner.token, 'create_sale', { p_envelope: saleEnvelope });
assert.equal(
  sale.state,
  'needs_attention',
  'sale.create v1 produces a genuine attention operation without tender facts',
);
const workerAttentionOperationId = uuid();
const workerAttentionEnvelope = envelope(worker, workerMembership, workerDevice, 1, 'sale.create', {
  saleId: uuid(),
  lines: [
    {
      lineId: uuid(),
      productId,
      pricingMode: 'fixed',
      quantityThousandths: '1000',
      priceId,
      expectedLineTotalCents: '100',
    },
  ],
});
workerAttentionEnvelope.operationId = workerAttentionOperationId;
const workerAttention = await mustRpc(worker.token, 'create_sale', {
  p_envelope: workerAttentionEnvelope,
});
assert.equal(
  workerAttention.state,
  'needs_attention',
  'source Worker owns an eligible attention operation',
);
for (const user of [owner, worker]) {
  const intent = await rpc(user.token, 'create_evidence_upload_intent', {
    p_request_id: uuid(),
    p_kind_code: 'operation_resolution_support',
    p_subject_id: workerAttentionOperationId,
  });
  assert.equal(intent.response.status, 200, JSON.stringify(intent.body));
  assert.equal(
    (Array.isArray(intent.body) ? intent.body[0] : intent.body).state,
    'PENDING_UPLOAD',
    'F2-T1 eligible needs_attention evidence intent succeeds for Owner and source Worker',
  );
}
const acceptedControlOperationEnvelope = envelope(
  owner,
  ownerMembership,
  ownerDevice,
  ++ownerSeq,
  'expense.record',
  {
    expenseId: uuid(),
    categoryCode: 'supplies',
    description: 'Evidence gate control',
    amountCents: '100',
    paymentSource: 'till_cash',
  },
);
acceptedControlOperationEnvelope.payloadVersion = 2;
const acceptedControlOperation = await mustRpc(owner.token, 'expense_record', {
  p_envelope: acceptedControlOperationEnvelope,
});
assert.equal(
  acceptedControlOperation.state,
  'accepted',
  `accepted-state control operation is available for F2-T2: ${JSON.stringify(acceptedControlOperation)}`,
);
const ineligibleIntent = await rpc(owner.token, 'create_evidence_upload_intent', {
  p_request_id: uuid(),
  p_kind_code: 'operation_resolution_support',
  p_subject_id: acceptedControlOperationEnvelope.operationId,
});
assert.equal(
  ineligibleIntent.response.status,
  400,
  'F2-T2 accepted operation is not eligible for resolution evidence',
);
assert.equal(ineligibleIntent.body.code, '23514');
assert.match(ineligibleIntent.body.message, /evidence_operation_incompatible/u);
let diffBefore = factsDigest();
let krBefore = krState();
const verify = envelope(owner, ownerMembership, ownerDevice, ++ownerSeq, 'resolution.verify', {
  subjectKind: 'operation',
  subjectId: operationId,
  expectedResolutionSeq: 0,
  reasonCode: 'initial_review',
});
const verified = await mustRpc(owner.token, 'resolution_verify', { p_envelope: verify });
assert.equal(verified.state, 'accepted');
assertNoCanonicalDelta(diffBefore, 'DIF-CM accepted verify');
const verifyRead = await mustRpc(owner.token, 'owner_resolution_subject', {
  p_shop_id: shopId,
  p_subject_kind: 'operation',
  p_subject_id: operationId,
});
assertKrDelta(
  krBefore,
  {
    'public.operations': 1,
    'public.operation_payloads': 1,
    'rcss_resolution.resolution_records': 1,
    'rcss_resolution.resolution_dispositions': verifyRead.dispositions.length,
  },
  'DIF-CM accepted verify',
);
const unacknowledgedRead = await mustRpc(owner.token, 'owner_resolution_subject', {
  p_shop_id: shopId,
  p_subject_kind: 'operation',
  p_subject_id: operationId,
});
assert.equal(
  unacknowledgedRead.ackActive,
  false,
  'verify does not create an Owner acknowledgement',
);
assert.ok(
  unacknowledgedRead.dispositions.some(
    (item) =>
      item.domain === 'goods' && item.tier === 'unresolved' && item.code === 'no_later_count',
  ),
  'the actual public RPC and reader preserve the goods classification when no active acknowledgement exists',
);
diffBefore = factsDigest();
krBefore = krState();
const replay = await mustRpc(owner.token, 'resolution_verify', { p_envelope: verify });
assert.equal(replay.replayed, true, 'public HTTP RPC exact replay is idempotent');
assertNoCanonicalDelta(diffBefore, 'DIF-CM replay');
assertKrDelta(krBefore, {}, 'DIF-CM exact replay');
diffBefore = factsDigest();
krBefore = krState();
const acknowledged = await mustRpc(owner.token, 'resolution_acknowledge', {
  p_envelope: envelope(owner, ownerMembership, ownerDevice, ++ownerSeq, 'resolution.acknowledge', {
    subjectKind: 'operation',
    subjectId: operationId,
    expectedResolutionSeq: 1,
    reasonCode: 'awaiting_external_information',
    note: null,
    linkedOperationIds: [],
  }),
});
assert.equal(acknowledged.state, 'accepted');
assertNoCanonicalDelta(diffBefore, 'DIF-CM accepted acknowledgement');
const ackRead = await mustRpc(owner.token, 'owner_resolution_subject', {
  p_shop_id: shopId,
  p_subject_kind: 'operation',
  p_subject_id: operationId,
});
assertKrDelta(
  krBefore,
  {
    'public.operations': 1,
    'public.operation_payloads': 1,
    'rcss_resolution.resolution_records': 1,
    'rcss_resolution.resolution_dispositions': ackRead.dispositions.length,
  },
  'DIF-CM accepted acknowledgement',
);
diffBefore = factsDigest();
krBefore = krState();
const withdrawn = await mustRpc(owner.token, 'resolution_withdraw', {
  p_envelope: envelope(owner, ownerMembership, ownerDevice, ++ownerSeq, 'resolution.withdraw', {
    subjectKind: 'operation',
    subjectId: operationId,
    expectedResolutionSeq: 2,
    reasonCode: 'new_information',
    note: null,
  }),
});
assert.equal(withdrawn.state, 'accepted');
assertNoCanonicalDelta(diffBefore, 'DIF-CM accepted withdrawal');
const ownerRead = await mustRpc(owner.token, 'owner_resolution_subject', {
  p_shop_id: shopId,
  p_subject_kind: 'operation',
  p_subject_id: operationId,
});
assertKrDelta(
  krBefore,
  {
    'public.operations': 1,
    'public.operation_payloads': 1,
    'rcss_resolution.resolution_records': 1,
    'rcss_resolution.resolution_dispositions': ownerRead.dispositions.length,
  },
  'DIF-CM accepted withdrawal',
);
assert.equal(ownerRead.resolutionSeq, 3);

// Exercise the Owner's real HTTP abort against a backend blocked inside the
// public RPC. The failed request must release PostgREST's transaction and
// leave the command envelope reusable after the trigger barrier is removed.
const cancelSubjectEnvelope = envelope(
  owner,
  ownerMembership,
  ownerDevice,
  ++ownerSeq,
  'sale.create',
  {
    saleId: uuid(),
    lines: [
      {
        lineId: uuid(),
        productId,
        pricingMode: 'fixed',
        quantityThousandths: '1000',
        priceId,
        expectedLineTotalCents: '100',
      },
    ],
  },
);
const cancelSubject = await mustRpc(owner.token, 'create_sale', {
  p_envelope: cancelSubjectEnvelope,
});
assert.equal(
  cancelSubject.state,
  'needs_attention',
  'cancellation subject is a genuine non-posted canonical operation',
);
const cancelEnvelope = envelope(
  owner,
  ownerMembership,
  ownerDevice,
  ++ownerSeq,
  'resolution.verify',
  {
    subjectKind: 'operation',
    subjectId: cancelSubjectEnvelope.operationId,
    expectedResolutionSeq: 0,
    reasonCode: 'initial_review',
  },
);
sql(`create or replace function public.sprint13_3_api_wait_disposition() returns trigger
language plpgsql security invoker set search_path='' as $f$
begin if new.shop_id=${q(shopId)}::uuid then perform pg_catalog.pg_advisory_xact_lock(13331333001); end if; return new; end$f$;
revoke all on function public.sprint13_3_api_wait_disposition() from public,anon,authenticated,service_role;
create trigger sprint13_3_api_wait_disposition before insert on rcss_resolution.resolution_dispositions
for each row execute function public.sprint13_3_api_wait_disposition();`);
const gate = startPsql(`rcss-13-3-owner-http-timeout-${process.pid}`);
gate.send(
  "select 'API_TIMEOUT_GATE_PID='||pg_backend_pid(); select pg_advisory_lock(13331333001); select 'API_TIMEOUT_GATE_READY';",
);
const gateDeadline = Date.now() + 5000;
while (!gate.stdout().includes('API_TIMEOUT_GATE_READY') && Date.now() < gateDeadline)
  await new Promise((resolve) => setTimeout(resolve, 10));
assert.ok(
  gate.stdout().includes('API_TIMEOUT_GATE_READY'),
  `timeout test gate acquired: ${gate.stderr()}`,
);
const pendingApiCommand = fetch(`${apiUrl}/rest/v1/rpc/resolution_verify`, {
  method: 'POST',
  headers: {
    apikey: anonKey,
    Authorization: `Bearer ${owner.token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ p_envelope: cancelEnvelope }),
  signal: AbortSignal.timeout(7_000),
});
let pendingApiStatus = 'pending';
void pendingApiCommand.then(
  async (response) => {
    pendingApiStatus = `response ${response.status}: ${await response.text()}`;
  },
  (error) => {
    pendingApiStatus = `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`;
  },
);
try {
  await waitForSql(
    'PostgREST backend blocked inside resolution_verify',
    "select count(*)::text from pg_locks where locktype='advisory' and not granted",
    (count) => Number(count) >= 1,
    5000,
  );
} catch (error) {
  throw new Error(
    `${error instanceof Error ? error.message : String(error)} HTTP request state: ${pendingApiStatus}`,
    { cause: error },
  );
}
const cancelBefore = factsDigest();
const cancelKrBefore = krState();
await assert.rejects(pendingApiCommand, (error) =>
  ['AbortError', 'TimeoutError'].includes(error?.name),
);
await waitForSql(
  'aborted HTTP request releases its PostgreSQL backend lock wait',
  "select count(*)::text from pg_locks where locktype='advisory' and not granted",
  '0',
  4000,
);
assertNoCanonicalDelta(cancelBefore, 'DIF-CM HTTP timeout rollback');
assertKrDelta(cancelKrBefore, {}, 'DIF-CM HTTP timeout rollback');
assert.equal(
  sql(
    `select count(*) from public.operations where shop_id=${q(shopId)}::uuid and operation_id=${q(cancelEnvelope.operationId)}::uuid`,
  ),
  '0',
);
assert.equal(
  sql(
    `select count(*) from rcss_resolution.resolution_records where shop_id=${q(shopId)}::uuid and subject_operation_id=${q(cancelSubjectEnvelope.operationId)}::uuid`,
  ),
  '0',
);
gate.send('select pg_advisory_unlock(13331333001);');
const gateReleaseDeadline = Date.now() + 3000;
while (!gate.stdout().includes('t') && Date.now() < gateReleaseDeadline)
  await new Promise((resolve) => setTimeout(resolve, 10));
gate.send('\\q');
gate.close();
await new Promise((resolve, reject) =>
  gate.child.once('exit', (code) =>
    code === 0 ? resolve() : reject(new Error(`advisory gate psql exit ${code}: ${gate.stderr()}`)),
  ),
);
sql(
  'drop trigger sprint13_3_api_wait_disposition on rcss_resolution.resolution_dispositions; drop function public.sprint13_3_api_wait_disposition();',
);
diffBefore = factsDigest();
krBefore = krState();
const afterTimeoutRetry = await mustRpc(owner.token, 'resolution_verify', {
  p_envelope: cancelEnvelope,
});
assert.equal(
  afterTimeoutRetry.state,
  'accepted',
  'same envelope is retryable after complete HTTP cancellation rollback',
);
assertNoCanonicalDelta(diffBefore, 'DIF-CM HTTP timeout retry');
const afterTimeoutRead = await mustRpc(owner.token, 'owner_resolution_subject', {
  p_shop_id: shopId,
  p_subject_kind: 'operation',
  p_subject_id: cancelSubjectEnvelope.operationId,
});
assert.equal(afterTimeoutRead.resolutionSeq, 1);
assertKrDelta(
  krBefore,
  {
    'public.operations': 1,
    'public.operation_payloads': 1,
    'rcss_resolution.resolution_records': 1,
    'rcss_resolution.resolution_dispositions': afterTimeoutRead.dispositions.length,
  },
  'DIF-CM HTTP timeout retry',
);

const attention = await mustRpc(owner.token, 'owner_attention_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
ownerAttentionPageSchema.parse(attention);
assert.ok(
  attention.items.some((item) => item.attentionId === `operation:${operationId}`),
  'open operation remains visible in Owner attention',
);
const workerCommand = envelope(worker, workerMembership, workerDevice, 2, 'resolution.verify', {
  subjectKind: 'operation',
  subjectId: operationId,
  expectedResolutionSeq: 4,
  reasonCode: 'recheck_other',
});
diffBefore = factsDigest();
krBefore = krState();
const denied = await mustRpc(worker.token, 'resolution_verify', { p_envelope: workerCommand });
assert.equal(
  denied.code,
  'not_authorized',
  'Worker cannot enter an Owner decision through the public HTTP RPC',
);
assertNoCanonicalDelta(diffBefore, 'DIF-CM rejected Worker authority');
assertKrDelta(
  krBefore,
  { 'public.operations': 1, 'public.operation_payloads': 1 },
  'DIF-CM rejected after claim',
);
const claimedEnvelope = {
  envelopeVersion: 1,
  operationId: workerAttentionOperationId,
  operationType: 'unknown.operation',
  payloadVersion: 1,
  shopId,
  actorId: worker.id,
  actorMembershipId: workerMembership,
  deviceId: workerDevice,
  localSequence: 7,
  shopSessionId: sessionId,
  clientCreatedAt: new Date().toISOString(),
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: { opaque: 'held locally' },
};
diffBefore = factsDigest();
krBefore = krState();
const claim = await mustRpc(worker.token, 'recovery_claim_submit', {
  p_envelope: envelope(worker, workerMembership, workerDevice, 3, 'recovery.claim_submit', {
    claimEnvelope: claimedEnvelope,
    deviceRecoveryCode: 'ABCD-EFGH',
  }),
});
assert.equal(
  claim.state,
  'accepted',
  'holding Worker can submit its own LOCAL_RECOVERY claim over HTTP',
);
assertNoCanonicalDelta(diffBefore, 'DIF-CM accepted claim submission');
assertKrDelta(
  krBefore,
  {
    'public.operations': 1,
    'public.operation_payloads': 1,
    'rcss_resolution.local_recovery_claims': 1,
  },
  'DIF-CM accepted claim submission',
);
const claims = await mustRpc(owner.token, 'owner_local_recovery_claims_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
assert.ok(
  claims.claims.some(
    (item) =>
      item.originalOperationId === claimedEnvelope.operationId &&
      item.parseStatus === 'unparseable',
  ),
);
const claimId = claims.claims.find(
  (item) => item.originalOperationId === claimedEnvelope.operationId,
).claimId;
const claimResolution = await mustRpc(owner.token, 'resolution_verify', {
  p_envelope: envelope(owner, ownerMembership, ownerDevice, ++ownerSeq, 'resolution.verify', {
    subjectKind: 'local_claim',
    subjectId: claimId,
    expectedResolutionSeq: 0,
    reasonCode: 'initial_review',
  }),
});
assert.equal(claimResolution.state, 'accepted');
const operationResolution = await mustRpc(owner.token, 'resolution_verify', {
  p_envelope: envelope(owner, ownerMembership, ownerDevice, ++ownerSeq, 'resolution.verify', {
    subjectKind: 'operation',
    subjectId: workerAttentionOperationId,
    expectedResolutionSeq: 0,
    reasonCode: 'initial_review',
  }),
});
assert.equal(operationResolution.state, 'accepted');
const dualSubjectResponse = await rpc(owner.token, 'worker_resolution_observations', {
  p_shop_id: shopId,
  p_device_id: workerDevice,
  p_operation_ids: [workerAttentionOperationId],
});
assert.equal(dualSubjectResponse.response.status, 200, JSON.stringify(dualSubjectResponse.body));
const dualSubjectRows = dualSubjectResponse.body;
assert.equal(
  dualSubjectRows.length,
  2,
  'OBS-API-T1 emits both canonical subjects for one operation row',
);
assert.deepEqual(
  dualSubjectRows.map(({ subjectKind, subjectId }) => [subjectKind, subjectId]),
  [
    ['local_claim', claimId],
    ['operation', workerAttentionOperationId],
  ],
);
assert.deepEqual(
  dualSubjectRows.map(({ resolutionSeq }) => resolutionSeq),
  [1, 1],
  'OBS-API-T1 keeps sequence 1 independently on both subjects',
);
assert.ok(
  dualSubjectRows.every((item) => ['verified', 'acknowledged', 'unresolved'].includes(item.tier)),
  'each row carries its own tier',
);
const workerOtherDevice = uuid();
await mustRpc(worker.token, 'register_device_actor', {
  p_shop_id: shopId,
  p_device_id: workerOtherDevice,
});
const otherDeviceObservations = await rpc(worker.token, 'worker_resolution_observations', {
  p_shop_id: shopId,
  p_device_id: workerOtherDevice,
  p_operation_ids: [workerAttentionOperationId],
});
assert.equal(
  otherDeviceObservations.response.status,
  200,
  JSON.stringify(otherDeviceObservations.body),
);
assert.deepEqual(
  otherDeviceObservations.body,
  [],
  'OBS-API-T2 another Worker device receives no rows',
);
const revokedObservations = await rpc(worker.token, 'worker_resolution_observations', {
  p_shop_id: shopId,
  p_device_id: uuid(),
  p_operation_ids: [workerAttentionOperationId],
});
assert.equal(
  revokedObservations.response.status,
  403,
  'OBS-API-T2 unauthorized device access is denied',
);
const claimEvidenceIntent = await rpc(worker.token, 'create_evidence_upload_intent', {
  p_request_id: uuid(),
  p_kind_code: 'local_recovery_claim_support',
  p_subject_id: claimId,
});
assert.equal(
  claimEvidenceIntent.response.status,
  200,
  `F2-T3 accepted local recovery claim evidence intent succeeds: ${JSON.stringify(claimEvidenceIntent.body)}`,
);
const badClaimEvidenceIntent = await rpc(worker.token, 'create_evidence_upload_intent', {
  p_request_id: uuid(),
  p_kind_code: 'local_recovery_claim_support',
  p_subject_id: acceptedControlOperationEnvelope.operationId,
});
assert.equal(
  badClaimEvidenceIntent.response.status,
  400,
  'F2-T4 unrelated accepted sale remains incompatible with claim evidence',
);
const legacyEvidenceIntent = await rpc(owner.token, 'create_evidence_upload_intent', {
  p_request_id: uuid(),
  p_kind_code: 'correction_support',
  p_subject_id: workerAttentionOperationId,
});
assert.equal(
  legacyEvidenceIntent.response.status,
  400,
  'F2-T5 unrelated legacy evidence kind retains its subject rejection',
);
const activity = await mustRpc(owner.token, 'owner_activity_page', {
  p_shop_id: shopId,
  p_limit: 100,
  p_cursor: null,
});
ownerActivityPageSchema.parse(activity);
assert.ok(
  activity.items.some(
    (item) =>
      item.eventType === 'operation_resolution.verify' &&
      item.canonicalRef.kind === 'operation_resolution',
  ),
);
assert.ok(
  activity.items.some(
    (item) =>
      item.eventType === 'local_recovery.claim_registered' &&
      item.canonicalRef.kind === 'local_recovery_claim',
  ),
);

// The same operation ID with a changed semantic payload is a conflict, and
// cannot alter any canonical financial or inventory relation or sequence.
const conflictingVerify = structuredClone(verify);
conflictingVerify.payload.reasonCode = 'recheck_other';
diffBefore = factsDigest();
krBefore = krState();
const conflict = await mustRpc(owner.token, 'resolution_verify', { p_envelope: conflictingVerify });
assert.equal(conflict.kind, 'conflict');
assert.equal(conflict.code, 'operation_id_conflict');
assertNoCanonicalDelta(diffBefore, 'DIF-CM conflict');
assertKrDelta(krBefore, { 'public.operation_conflicts': 1 }, 'DIF-CM payload conflict');

// Force a statement error after a real public command has claimed an operation
// ID and begun its append. PostgreSQL must roll back both operation and chain.
const abortFunction = `create or replace function public.sprint13_3_api_abort_disposition() returns trigger
language plpgsql security invoker set search_path='' as $f$
begin if new.shop_id='${shopId}'::uuid then raise exception 'injected_resolution_abort' using errcode='23514'; end if; return new; end$f$;
revoke all on function public.sprint13_3_api_abort_disposition() from public,anon,authenticated,service_role;
create trigger sprint13_3_api_abort_disposition before insert on rcss_resolution.resolution_dispositions
for each row execute function public.sprint13_3_api_abort_disposition();`;
sql(abortFunction);
const exceptionSale = envelope(owner, ownerMembership, ownerDevice, ++ownerSeq, 'sale.create', {
  saleId: uuid(),
  lines: [
    {
      lineId: uuid(),
      productId,
      pricingMode: 'fixed',
      quantityThousandths: '1000',
      priceId,
      expectedLineTotalCents: '100',
    },
  ],
});
const exceptionOperation = await mustRpc(owner.token, 'create_sale', { p_envelope: exceptionSale });
assert.equal(exceptionOperation.state, 'needs_attention');
const exceptionVerify = envelope(
  owner,
  ownerMembership,
  ownerDevice,
  ++ownerSeq,
  'resolution.verify',
  {
    subjectKind: 'operation',
    subjectId: exceptionSale.operationId,
    expectedResolutionSeq: 0,
    reasonCode: 'initial_review',
  },
);
diffBefore = factsDigest();
krBefore = krState();
const exceptionResponse = await rpc(owner.token, 'resolution_verify', {
  p_envelope: exceptionVerify,
});
assert.ok(exceptionResponse.response.status >= 400, JSON.stringify(exceptionResponse.body));
assert.equal(
  exceptionResponse.body.code,
  '23514',
  'RC-4 unrelated invariant failures preserve their exact database SQLSTATE',
);
assert.equal(
  exceptionResponse.body.message,
  'injected_resolution_abort',
  'RC-4 unrelated integrity failure preserves database provenance',
);
assertNoCanonicalDelta(diffBefore, 'DIF-CM exception rollback');
assertKrDelta(krBefore, {}, 'DIF-CM exception rollback');
assert.equal(
  sql(
    `select count(*) from public.operations where shop_id=${q(shopId)}::uuid and operation_id=${q(exceptionVerify.operationId)}::uuid`,
  ),
  '0',
);
assert.equal(
  sql(
    `select count(*) from rcss_resolution.resolution_records where shop_id=${q(shopId)}::uuid and subject_operation_id=${q(exceptionSale.operationId)}::uuid`,
  ),
  '0',
);
sql(
  'drop trigger sprint13_3_api_abort_disposition on rcss_resolution.resolution_dispositions; drop function public.sprint13_3_api_abort_disposition();',
);

// Revocation is a denied command with no effect. The membership row is a
// synthetic API-test fixture and remains revoked for auditability.
sql(
  `update public.shop_memberships set revoked_at=clock_timestamp() where id=${q(ownerMembership)}::uuid`,
);
const revokedEnvelope = envelope(
  owner,
  ownerMembership,
  ownerDevice,
  ownerSeq + 1,
  'resolution.verify',
  {
    subjectKind: 'operation',
    subjectId: operationId,
    expectedResolutionSeq: 3,
    reasonCode: 'recheck_other',
  },
);
diffBefore = factsDigest();
krBefore = krState();
const revokedResponse = await rpc(owner.token, 'resolution_verify', {
  p_envelope: revokedEnvelope,
});
assert.ok(revokedResponse.response.status >= 400, JSON.stringify(revokedResponse.body));
assertNoCanonicalDelta(diffBefore, 'DIF-CM revoked authority');
assertKrDelta(krBefore, {}, 'DIF-CM revoked authority');
assert.equal(
  sql(
    `select count(*) from public.operations where shop_id=${q(shopId)}::uuid and operation_id=${q(revokedEnvelope.operationId)}::uuid`,
  ),
  '0',
);
console.log(
  `Operation-resolution API passed (${assertions} assertions; Owner commands, exact replay/conflict, Worker authority, rollback/revocation, readers, attention/activity, F/C/K/R differential).`,
);
