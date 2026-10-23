import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  admin,
  apiUrl,
  createEvidenceFixture,
  createIntent,
  env,
  q,
  request,
  rpc,
  serviceKey,
  sql,
  uuid,
} from './evidence-test-fixtures.mjs';

const root = resolve(import.meta.dirname, '..');
const functionUrl = `${apiUrl}/functions/v1/finalize-evidence`;
const MAX_BYTES = 8 * 1024 * 1024;
const EVIDENCE_SUPPLEMENTARY_CONSUMERS = Object.freeze([
  'operations',
  'amendments',
  'saleLines',
  'tenders',
  'cash',
  'cashPosition',
  'cashBasis',
  'cashCounts',
  'cashReconciliation',
  'inventory',
  'inventoryBalance',
  'stockCounts',
  'stockReconciliation',
  'deposits',
  'purchases',
  'purchaseFulfilment',
  'purchaseCosts',
  'receipts',
  'credit',
  'repayments',
  'customerCredit',
]);

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function localS3Runtime() {
  // The live-verified disposable identity names the Storage container. The repository
  // config.toml names the developer stack and must not select a container to inspect.
  const projectId = env.PROJECT_ID;
  assert.ok(projectId, 'verified disposable Supabase project ID is available for Storage');
  const inspected = spawnSync(
    'docker',
    ['inspect', '--format', '{{json .Config.Env}}', `supabase_storage_${projectId}`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  assert.equal(inspected.status, 0, 'local Storage runtime is available for S3 behavior checks');
  const runtime = Object.fromEntries(
    JSON.parse(inspected.stdout).map((entry) => {
      const separator = entry.indexOf('=');
      return [entry.slice(0, separator), entry.slice(separator + 1)];
    }),
  );
  assert.equal(runtime.S3_PROTOCOL_ENABLED, 'false', 'Storage runtime receives S3 disabled');
  assert.equal(
    Boolean(runtime.S3_PROTOCOL_ACCESS_KEY_ID),
    Boolean(runtime.S3_PROTOCOL_ACCESS_KEY_SECRET),
    'local S3 protocol credentials are either both present or both absent',
  );
  return runtime;
}

function signS3Request(runtime, method, path, body = Buffer.alloc(0)) {
  const url = new URL(path, apiUrl);
  if (!runtime.S3_PROTOCOL_ACCESS_KEY_ID || !runtime.S3_PROTOCOL_ACCESS_KEY_SECRET) {
    return { url, headers: { apikey: env.ANON_KEY, 'Content-Type': 'image/png' } };
  }
  const payloadHash = createHash('sha256').update(body).digest('hex');
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/gu, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = runtime.STORAGE_S3_REGION || 'us-east-1';
  const canonicalQuery = [...url.searchParams.entries()]
    .map(([key, value]) => [encodeURIComponent(key), encodeURIComponent(value)])
    .sort(([leftKey, leftValue], [rightKey, rightValue]) =>
      leftKey === rightKey ? leftValue.localeCompare(rightValue) : leftKey.localeCompare(rightKey),
    )
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalHeaders =
    `host:${url.host}\n` + `x-amz-content-sha256:${payloadHash}\n` + `x-amz-date:${amzDate}\n`;
  const canonicalRequest = [
    method,
    url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n');
  const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
  const dateKey = hmac(`AWS4${runtime.S3_PROTOCOL_ACCESS_KEY_SECRET}`, dateStamp);
  const regionKey = hmac(dateKey, region);
  const serviceKeyValue = hmac(regionKey, 's3');
  const signingKey = hmac(serviceKeyValue, 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${runtime.S3_PROTOCOL_ACCESS_KEY_ID}/${scope},` +
    ` SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return {
    url,
    headers: {
      apikey: env.ANON_KEY,
      Authorization: authorization,
      'Content-Type': 'image/png',
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    },
  };
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])));
  return Buffer.concat([length, typeBytes, data, crc]);
}

function pngBytes(size = null) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 6;
  const ihdr = pngChunk('IHDR', header);
  const idat = pngChunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 255])));
  const iend = pngChunk('IEND', Buffer.alloc(0));
  if (size === null) return Buffer.concat([signature, ihdr, idat, iend]);
  const textDataLength = size - signature.length - ihdr.length - idat.length - iend.length - 12;
  assert.ok(textDataLength >= 0);
  return Buffer.concat([
    signature,
    ihdr,
    idat,
    pngChunk('tEXt', Buffer.alloc(textDataLength)),
    iend,
  ]);
}

function jpegSegment(marker, payload) {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), length, payload]);
}

function jpegBytes() {
  const app0 = Buffer.from([0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const quantization = Buffer.alloc(65, 1);
  quantization[0] = 0;
  const frame = Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
  const scan = Buffer.from([1, 1, 0, 0, 63, 0]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    jpegSegment(0xe0, app0),
    jpegSegment(0xdb, quantization),
    jpegSegment(0xc0, frame),
    jpegSegment(0xda, scan),
    Buffer.from([0, 0xff, 0xd9]),
  ]);
}

function pdfBytes() {
  const beforeXref = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n', 'latin1');
  const offset = beforeXref.length;
  return Buffer.concat([
    beforeXref,
    Buffer.from(
      `xref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
      'latin1',
    ),
  ]);
}

function objectCount(path) {
  return Number(
    sql(`select count(*) from storage.objects where bucket_id='shop-evidence' and name=${q(path)}`),
  );
}

function objectIdentity(path) {
  return sql(`select jsonb_build_object('id',id,'owner',owner,'owner_id',owner_id,'version',version,'metadata',metadata)::text
    from storage.objects where bucket_id='shop-evidence' and name=${q(path)}`);
}

function eligibleEvidenceIds(fixture) {
  return sql(`select coalesce(string_agg(evidence_id::text,',' order by evidence_id),'') from (
    select evidence_id from private.eligible_evidence_for_operation(
      ${q(fixture.shopId)}::uuid,${q(fixture.amendmentOperationId)}::uuid,'correction_support',1
    )
  ) eligible`);
}

function sqlMustFail(statement, message) {
  const result = spawnSync('psql', [env.DB_URL, '-X', '-v', 'ON_ERROR_STOP=1', '-c', statement], {
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0, message);
  return result.stderr;
}

function assertIllegalLifecycleEdge(evidenceId, sequence, fromState, toState) {
  const error = sqlMustFail(
    `insert into private.evidence_state_transitions
      (evidence_id,transition_seq,from_state,to_state,actor_kind,actor_user_id,reason_code)
     values (${q(evidenceId)}::uuid,${sequence},${q(fromState)},${q(toState)},'system',null,'illegal_edge_probe')`,
    `${fromState} to ${toState} is rejected by the lifecycle graph`,
  );
  assert.match(
    error,
    /evidence_transition_edge_check/u,
    `${fromState} to ${toState} fails specifically on the frozen lifecycle edge constraint`,
  );
}

async function listEvidenceObjects(user, shopId) {
  return storageRequest('/object/list/shop-evidence', {
    user,
    method: 'POST',
    body: {
      prefix: `v1/${shopId}`,
      limit: 100,
      offset: 0,
      sortBy: { column: 'name', order: 'asc' },
    },
    headers: { 'Content-Type': 'application/json' },
  });
}

function returnedSignedCapabilities(body) {
  const found = [];
  const visit = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (
          ['signedurl', 'signedurls', 'url', 'token'].includes(
            key.toLowerCase().replaceAll('_', ''),
          ) &&
          typeof item === 'string' &&
          item.length > 0
        ) {
          found.push(item);
        }
        visit(item);
      }
    }
  };
  visit(body);
  return found;
}

async function assertSignedDownloadsDenied(user, objectPath, actorLabel) {
  const single = await storageRequest(`/object/sign/shop-evidence/${objectPath}`, {
    user,
    method: 'POST',
    body: { expiresIn: 60 },
    headers: { 'Content-Type': 'application/json' },
  });
  assert.ok(
    single.response.status >= 400,
    `${actorLabel} signed single-object download issuance is denied (${single.response.status})`,
  );
  assert.deepEqual(
    returnedSignedCapabilities(single.body),
    [],
    `${actorLabel} signed single-object denial returns no usable URL or token`,
  );

  const multiple = await storageRequest('/object/sign/shop-evidence', {
    user,
    method: 'POST',
    body: { expiresIn: 60, paths: [objectPath] },
    headers: { 'Content-Type': 'application/json' },
  });
  const multiFailed =
    multiple.response.status >= 400 ||
    (Array.isArray(multiple.body) &&
      multiple.body.length === 1 &&
      multiple.body.every((item) => item && item.error));
  assert.equal(
    multiFailed,
    true,
    `${actorLabel} signed multi-object download issuance fails rather than issuing a capability`,
  );
  assert.deepEqual(
    returnedSignedCapabilities(multiple.body),
    [],
    `${actorLabel} signed multi-object denial returns no usable URL or token`,
  );
}

function financialSnapshot(shopId, saleId, sessionId) {
  const shop = `${q(shopId)}::uuid`;
  const sale = `${q(saleId)}::uuid`;
  const session = `${q(sessionId)}::uuid`;
  return sql(`select jsonb_build_object(
    'operations',(select coalesce(jsonb_agg(to_jsonb(x) order by x.operation_id),'[]'::jsonb) from public.operations x where x.shop_id=${shop}),
    'amendments',(select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) from public.sale_amendments x where x.shop_id=${shop}),
    'saleLines',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from private.effective_sale_lines(${shop},${sale}) x),
    'tenders',(select coalesce(jsonb_agg(to_jsonb(x) order by x.sale_id),'[]'::jsonb) from public.sale_tender_view x where x.shop_id=${shop}),
    'cash',(select coalesce(jsonb_agg(to_jsonb(x) order by x.ledger_seq),'[]'::jsonb) from public.cash_movements x where x.shop_id=${shop}),
    'cashPosition',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from private._cash_position_view x where x.shop_id=${shop}),
    'cashBasis',(select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from private.cash_session_basis(${shop},${session}) x),
    'cashCounts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.cash_count_view x where x.shop_id=${shop}),
    'cashReconciliation',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.cash_session_reconciliation_view x where x.shop_id=${shop}),
    'inventory',(select coalesce(jsonb_agg(to_jsonb(x) order by x.ledger_seq),'[]'::jsonb) from public.inventory_movements x where x.shop_id=${shop}),
    'inventoryBalance',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.inventory_balance_view x where x.shop_id=${shop}),
    'stockCounts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.stock_counts x where x.shop_id=${shop}),
    'stockReconciliation',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.stock_reconciliation_decisions x where x.shop_id=${shop}),
    'deposits',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.bank_deposit_view x where x.shop_id=${shop}),
    'purchases',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.purchases x where x.shop_id=${shop}),
    'purchaseFulfilment',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.purchase_fulfilment_view x where x.shop_id=${shop}),
    'purchaseCosts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.purchase_line_cost_view x where x.shop_id=${shop}),
    'receipts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.receipts x where x.shop_id=${shop}),
    'credit',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.credit_obligation_view x where x.shop_id=${shop}),
    'repayments',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.credit_repayment_view x where x.shop_id=${shop}),
    'customerCredit',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.customer_credit_position_view x where x.shop_id=${shop})
  )::text`);
}

function objectPathFromIntent(value) {
  assert.equal(value.state, 'PENDING_UPLOAD');
  assert.match(value.object_path, /^v1\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/u);
  return value.object_path;
}

async function upload(user, path, bytes, contentType = 'image/png', upsert = false) {
  return request(`/storage/v1/object/shop-evidence/${path}`, {
    token: user.token,
    method: 'POST',
    body: new Uint8Array(bytes),
    headers: {
      'Content-Type': contentType,
      'x-upsert': String(upsert),
      'cache-control': 'no-cache',
    },
  });
}

async function storageRequest(path, { user, method = 'GET', body, headers = {} } = {}) {
  const token = user?.token ?? env.ANON_KEY;
  const key = env.ANON_KEY;
  const response = await fetch(`${apiUrl}/storage/v1${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    parsed = null;
  }
  return { response, bytes, body: parsed };
}

async function startFunctionServer() {
  const directory = mkdtempSync(join(tmpdir(), 'avyl-evidence-edge-'));
  const envFile = join(directory, 'edge.env');
  writeFileSync(
    envFile,
    `SUPABASE_URL=${apiUrl}\nSUPABASE_ANON_KEY=${env.ANON_KEY}\nSUPABASE_SERVICE_ROLE_KEY=${serviceKey}\n`,
    { mode: 0o600 },
  );
  const child = spawn('pnpm', ['exec', 'supabase', 'functions', 'serve', '--env-file', envFile], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: 'true' },
    detached: true,
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const deadline = Date.now() + 90_000;
  let ready = false;
  let consecutiveReadyResponses = 0;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      const response = await fetch(functionUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(1000),
      });
      if ([401, 405].includes(response.status)) {
        consecutiveReadyResponses += 1;
        if (consecutiveReadyResponses >= 3) {
          ready = true;
          break;
        }
      } else {
        consecutiveReadyResponses = 0;
      }
    } catch {
      consecutiveReadyResponses = 0;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
  }
  if (!ready) {
    child.kill('SIGTERM');
    rmSync(directory, { recursive: true, force: true });
    const safe = output
      .replaceAll(env.ANON_KEY ?? '', '[redacted]')
      .replaceAll(serviceKey, '[redacted]');
    throw new Error(`Finalize Edge Function did not start: ${safe.slice(-2500)}`);
  }
  return {
    output() {
      return output
        .replaceAll(env.ANON_KEY ?? '', '[redacted]')
        .replaceAll(serviceKey, '[redacted]');
    },
    async close() {
      try {
        if (child.exitCode === null) {
          try {
            process.kill(-child.pid, 'SIGTERM');
          } catch {
            child.kill('SIGTERM');
          }
          await new Promise((resolvePromise) => {
            if (child.exitCode !== null) resolvePromise();
            else child.once('exit', resolvePromise);
          });
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  };
}

async function finalize(user, evidenceId, extra = {}) {
  let lastResponse;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    lastResponse = await fetch(functionUrl, {
      method: 'POST',
      headers: {
        apikey: env.ANON_KEY,
        Authorization: `Bearer ${user.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ evidence_id: evidenceId, ...extra }),
      signal: AbortSignal.timeout(60_000),
    });
    if (![502, 503].includes(lastResponse.status) || attempt === 2) return lastResponse;
    await lastResponse.clone().arrayBuffer();
  }
  return lastResponse;
}

async function withLostResponseProxy(targetPath, bytes, user) {
  const server = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const upstream = await fetch(`${apiUrl}/storage/v1${incoming.url}`, {
      method: incoming.method,
      headers: {
        apikey: env.ANON_KEY,
        Authorization: `Bearer ${user.token}`,
        'Content-Type': incoming.headers['content-type'],
        'x-upsert': incoming.headers['x-upsert'],
      },
      body: Buffer.concat(chunks),
    });
    await upstream.arrayBuffer();
    if (upstream.ok) outgoing.destroy();
    else {
      outgoing.writeHead(upstream.status);
      outgoing.end();
    }
  });
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  const address = server.address();
  const proxyUrl = `http://127.0.0.1:${address.port}`;
  let lostResponse = false;
  try {
    await fetch(`${proxyUrl}/object/shop-evidence/${targetPath}`, {
      method: 'POST',
      headers: {
        apikey: env.ANON_KEY,
        Authorization: `Bearer ${user.token}`,
        'Content-Type': 'image/png',
        'x-upsert': 'false',
      },
      body: bytes,
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    lostResponse = true;
  } finally {
    await new Promise((resolvePromise) => server.close(resolvePromise));
  }
  assert.equal(lostResponse, true, 'test proxy dropped the successful upload response');
}

const fixture = await createEvidenceFixture('evidence-storage');
const edge = await startFunctionServer();
try {
  const { owner, worker, otherWorker, revokedWorker, revokedOwner, foreignOwner } = fixture;

  const foreignSubjectRequestId = uuid();
  const foreignSubjectIntent = await createIntent(
    fixture,
    foreignOwner,
    foreignSubjectRequestId,
    fixture.amendmentId,
    'correction_support',
  );
  assert.ok(
    foreignSubjectIntent.response.status >= 400,
    "a caller with membership only in Shop B cannot resolve Shop A's selected amendment",
  );
  assert.equal(
    sql(`select count(*) from private.evidence_records where uploader_user_id=${q(foreignOwner.id)}::uuid
      and request_id=${q(foreignSubjectRequestId)}::uuid`),
    '0',
    'cross-shop subject resolution denial creates no upload intent',
  );

  const shopScopedDuplicateProof = sql(`begin;
    set local session_replication_role=replica;
    insert into public.purchases
      (id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_id,supplier_name,purchase_date,recorded_at)
    select p.id,${q(fixture.foreignShopId)}::uuid,p.operation_id,p.shop_session_id,p.actor_user_id,p.origin,
      p.supplier_id,p.supplier_name,p.purchase_date,p.recorded_at
    from public.purchases p where p.shop_id=${q(fixture.shopId)}::uuid and p.id=${q(fixture.purchaseId)}::uuid;
    do $scope$
    declare resolved_shop uuid; resolved_count integer;
    begin
      perform set_config('request.jwt.claim.sub',${q(owner.id)},true);
      select count(*),(array_agg(s.shop_id))[1] into resolved_count,resolved_shop
        from private.resolve_evidence_subject('supplier_invoice',${q(fixture.purchaseId)}::uuid) s;
      if resolved_count<>1 or resolved_shop is distinct from ${q(fixture.shopId)}::uuid then
        raise exception 'shop_scoped_resolver_failed_closed_on_foreign_duplicate';
      end if;
    end;
    $scope$;
    rollback;
    select 'shop_scoped';`);
  assert.equal(
    shopScopedDuplicateProof,
    'shop_scoped',
    'a Shop B purchase with the same subject UUID does not make Shop A resolution ambiguous',
  );

  const dualMembershipRequestId = uuid();
  const dualMembershipProof = sql(`begin;
    set local session_replication_role=replica;
    insert into public.purchases
      (id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_id,supplier_name,purchase_date,recorded_at)
    select p.id,${q(fixture.foreignShopId)}::uuid,p.operation_id,p.shop_session_id,p.actor_user_id,p.origin,
      p.supplier_id,p.supplier_name,p.purchase_date,p.recorded_at
    from public.purchases p where p.shop_id=${q(fixture.shopId)}::uuid and p.id=${q(fixture.purchaseId)}::uuid;
    set local session_replication_role=origin;
    insert into public.shop_memberships(id,shop_id,user_id,role)
    values(${q(uuid())}::uuid,${q(fixture.foreignShopId)}::uuid,${q(owner.id)}::uuid,'owner');
    do $ambiguous$
    begin
      perform set_config('request.jwt.claim.sub',${q(owner.id)},true);
      perform set_config('request.jwt.claim.role','authenticated',true);
      begin
        perform public.create_evidence_upload_intent(${q(dualMembershipRequestId)}::uuid,
          'supplier_invoice',${q(fixture.purchaseId)}::uuid);
        raise exception 'dual_membership_intent_unexpectedly_created';
      exception when sqlstate '22023' then
        if sqlerrm<>'evidence_subject_missing_or_ambiguous' then raise; end if;
      end;
      if exists(select 1 from private.evidence_records e
        where e.uploader_user_id=${q(owner.id)}::uuid
          and e.request_id=${q(dualMembershipRequestId)}::uuid) then
        raise exception 'dual_membership_intent_row_created';
      end if;
    end;
    $ambiguous$;
    rollback;
    select 'dual_membership_ambiguous';`);
  assert.equal(
    dualMembershipProof,
    'dual_membership_ambiguous',
    'a caller active in both shops cannot resolve a duplicate purchase UUID or create an upload intent',
  );

  const schemaMetadata = await request('/rest/v1/evidence_records?select=*');
  assert.ok(
    [404, 406].includes(schemaMetadata.response.status),
    'private evidence metadata is not exposed through Data API',
  );
  const capability = await rpc(serviceKey, 'does_not_exist', {});
  assert.notEqual(capability.response.status, 200);
  assert.equal(sql("select public from storage.buckets where id='shop-evidence'"), 'f');
  assert.equal(
    sql("select file_size_limit from storage.buckets where id='shop-evidence'"),
    String(MAX_BYTES),
  );
  assert.equal(
    sql(
      "select array_agg(u.mime order by u.mime)::text from storage.buckets b cross join lateral unnest(b.allowed_mime_types) u(mime) where b.id='shop-evidence'",
    ),
    '{application/pdf,image/jpeg,image/png}',
  );

  const baseline = financialSnapshot(fixture.shopId, fixture.saleId, fixture.sessionId);
  assert.deepEqual(
    Object.keys(JSON.parse(baseline)).sort(),
    [...EVIDENCE_SUPPLEMENTARY_CONSUMERS].sort(),
    'the differential snapshot exactly covers the registered supplementary evidence consumers',
  );
  const assertFinancialUnchanged = (stage) =>
    assert.equal(
      financialSnapshot(fixture.shopId, fixture.saleId, fixture.sessionId),
      baseline,
      `optional evidence at ${stage} leaves canonical financial/business outputs unchanged`,
    );

  const ownerIntent = await createIntent(fixture, owner);
  assert.equal(ownerIntent.response.status, 200, JSON.stringify(ownerIntent.body));
  assertFinancialUnchanged('intent creation');
  console.log('evidence phase: intent, policy and alternate-protocol probes');
  const ownerPath = objectPathFromIntent(ownerIntent.value);
  assertIllegalLifecycleEdge(ownerIntent.value.evidence_id, 1, 'PENDING_UPLOAD', 'REVOKED');
  const sameIntent = await createIntent(fixture, owner, ownerIntent.requestId);
  assert.equal(sameIntent.response.status, 200, JSON.stringify(sameIntent.body));
  assert.equal(
    sameIntent.value.evidence_id,
    ownerIntent.value.evidence_id,
    'same key and binding returns the same intent',
  );
  assert.equal(sameIntent.value.object_path, ownerPath);
  sqlMustFail(
    `update private.evidence_records set sale_amendment_subject_id=${q(uuid())}::uuid where evidence_id=${q(ownerIntent.value.evidence_id)}::uuid`,
    'canonical subject binding is immutable after intent creation',
  );
  sqlMustFail(
    `update private.evidence_records set object_path='${ownerPath}/changed' where evidence_id=${q(ownerIntent.value.evidence_id)}::uuid`,
    'Storage path is immutable after intent creation',
  );
  const crossShopEvidenceId = uuid();
  const crossShopObjectUuid = uuid();
  const crossShopTupleError = sqlMustFail(`begin;
    alter table private.evidence_records drop constraint evidence_operation_fkey;
    select set_config('avyl.evidence_write','intent',true);
    insert into private.evidence_records
      (evidence_id,shop_id,uploader_user_id,uploader_role_snapshot,uploader_membership_id,request_id,
       kind_code,kind_version,operation_id,event_session_id,source_actor_user_id,source_actor_role,
       sale_amendment_subject_id,object_uuid,object_path,created_at,expires_at)
    select ${q(crossShopEvidenceId)}::uuid,${q(fixture.foreignShopId)}::uuid,${q(foreignOwner.id)}::uuid,'owner',
      ${q(foreignOwner.membershipId)}::uuid,${q(uuid())}::uuid,'correction_support',1,a.operation_id,
      a.event_session_id,a.actor_user_id,a.actor_role,a.id,${q(crossShopObjectUuid)}::uuid,
      'v1/${fixture.foreignShopId}/${crossShopEvidenceId}/${crossShopObjectUuid}',t.created_at,t.created_at+interval '30 minutes'
    from public.sale_amendments a cross join (select clock_timestamp() created_at) t
    where a.id=${q(fixture.amendmentId)}::uuid;`);
  assert.match(
    crossShopTupleError,
    /evidence_sale_amendment_provenance_fkey/u,
    'a complete provenance tuple cannot bind another shop\u2019s evidence row to the canonical amendment',
  );
  console.log('evidence phase: provenance mutation probes complete');

  const alternateIngressFindings = [];
  const signedUpload = await storageRequest(`/object/upload/sign/shop-evidence/${ownerPath}`, {
    user: owner,
    method: 'POST',
    body: { upsert: false },
    headers: { 'Content-Type': 'application/json' },
  });
  console.log(`evidence alternate ingress: signed-upload response ${signedUpload.response.status}`);
  let signedObjectCount = 0;
  if (signedUpload.response.ok && typeof signedUpload.body?.url === 'string') {
    const signedUrl = new URL(`${apiUrl}/storage/v1${signedUpload.body.url}`);
    const signedIngress = await fetch(signedUrl, {
      method: 'PUT',
      headers: {
        apikey: env.ANON_KEY,
        'Content-Type': 'image/png',
        'x-upsert': 'false',
      },
      body: pngBytes(),
      signal: AbortSignal.timeout(15_000),
    });
    signedObjectCount = objectCount(ownerPath);
    if (signedObjectCount > 0) {
      const signedRead = await request(`/storage/v1/object/shop-evidence/${ownerPath}`, {
        token: serviceKey,
        key: serviceKey,
      });
      if (signedRead.response.status !== 200 || !Buffer.from(signedRead.bytes).equals(pngBytes())) {
        alternateIngressFindings.push(
          `signed upload created an object but service inspection did not match its bytes (HTTP ${signedIngress.status})`,
        );
      }
      await admin('/storage/v1/object/shop-evidence', 'DELETE', { prefixes: [ownerPath] });
    }
    if (signedUpload.response.status < 400 || signedObjectCount > 0) {
      alternateIngressFindings.push(
        `signed-upload route is usable (create HTTP ${signedUpload.response.status}, object count ${signedObjectCount}, byte upload HTTP ${signedIngress.status})`,
      );
    }
  } else if (
    signedUpload.response.status < 400 ||
    typeof signedUpload.body?.url === 'string' ||
    typeof signedUpload.body?.token === 'string'
  ) {
    alternateIngressFindings.push(
      `signed-upload route returned a successful response or usable token (HTTP ${signedUpload.response.status})`,
    );
  }
  assert.equal(
    objectCount(ownerPath),
    0,
    'signed-upload probe cleanup leaves no object before the standard upload tests',
  );
  const tusMetadata = [
    `bucketName ${Buffer.from('shop-evidence').toString('base64')}`,
    `objectName ${Buffer.from(ownerPath).toString('base64')}`,
    `contentType ${Buffer.from('image/png').toString('base64')}`,
  ].join(',');
  const tusAttempt = await fetch(`${apiUrl}/storage/v1/upload/resumable`, {
    method: 'POST',
    headers: {
      apikey: env.ANON_KEY,
      Authorization: `Bearer ${owner.token}`,
      'Tus-Resumable': '1.0.0',
      'Upload-Length': String(pngBytes().length),
      'Upload-Metadata': tusMetadata,
      'Content-Type': 'application/offset+octet-stream',
    },
    signal: AbortSignal.timeout(15_000),
  });
  console.log(`evidence alternate ingress: TUS response ${tusAttempt.status}`);
  const tusLocation = tusAttempt.headers.get('location');
  let tusObjectCount = 0;
  if (tusAttempt.status === 201 && tusLocation) {
    const tusIngress = await fetch(new URL(tusLocation, `${apiUrl}/storage/v1/`), {
      method: 'PATCH',
      headers: {
        apikey: env.ANON_KEY,
        Authorization: `Bearer ${owner.token}`,
        'Tus-Resumable': '1.0.0',
        'Upload-Offset': '0',
        'Content-Type': 'application/offset+octet-stream',
      },
      body: pngBytes(),
      signal: AbortSignal.timeout(15_000),
    });
    tusObjectCount = objectCount(ownerPath);
    if (tusObjectCount > 0) {
      const tusRead = await request(`/storage/v1/object/shop-evidence/${ownerPath}`, {
        token: serviceKey,
        key: serviceKey,
      });
      if (tusRead.response.status !== 200 || !Buffer.from(tusRead.bytes).equals(pngBytes())) {
        alternateIngressFindings.push(
          `TUS created an object but service inspection did not match its bytes (PATCH HTTP ${tusIngress.status})`,
        );
      }
      await admin('/storage/v1/object/shop-evidence', 'DELETE', { prefixes: [ownerPath] });
    } else {
      await fetch(new URL(tusLocation, `${apiUrl}/storage/v1/`), {
        method: 'DELETE',
        headers: {
          apikey: env.ANON_KEY,
          Authorization: `Bearer ${owner.token}`,
          'Tus-Resumable': '1.0.0',
        },
        signal: AbortSignal.timeout(15_000),
      });
    }
    if (tusObjectCount === 0) {
      alternateIngressFindings.push(
        `TUS route created a session but PATCH did not create the bound object (PATCH HTTP ${tusIngress.status})`,
      );
    }
  }
  if (tusAttempt.status < 400 || tusLocation || tusObjectCount > 0) {
    alternateIngressFindings.push(
      `TUS route is usable (session HTTP ${tusAttempt.status}, object count ${tusObjectCount})`,
    );
  }
  assert.equal(objectCount(ownerPath), 0, 'TUS probe object is cleaned after inspection');
  assert.equal(
    objectCount(ownerPath),
    0,
    'TUS probe cleanup leaves no object before the standard upload tests',
  );

  const missingIntent = await createIntent(fixture, owner);
  const missingPath = objectPathFromIntent(missingIntent.value);
  const missingFinalize = await finalize(owner, missingIntent.value.evidence_id);
  assert.ok(
    [404, 502, 503].includes(missingFinalize.status),
    `missing object finalization fails closed (${missingFinalize.status}): ${await missingFinalize.clone().text()}\n${edge.output().slice(-2500)}`,
  );
  assert.equal(
    sql(
      `select state from private.evidence_records where evidence_id=${q(missingIntent.value.evidence_id)}::uuid`,
    ),
    'PENDING_UPLOAD',
  );
  assert.equal(
    objectCount(missingPath),
    0,
    'missing-object finalization stays uncommitted and creates no object',
  );

  const wrongPath = `v1/${fixture.shopId}/${uuid()}/${uuid()}`;
  const wrongPathUpload = await upload(owner, wrongPath, pngBytes());
  assert.ok(
    wrongPathUpload.response.status >= 400,
    `arbitrary path denied (${wrongPathUpload.response.status})`,
  );
  assert.equal(objectCount(wrongPath), 0, 'wrong-path denial leaves no object');

  const wrongWorkerUpload = await upload(worker, ownerPath, pngBytes());
  assert.ok(
    wrongWorkerUpload.response.status >= 400,
    `wrong uploader denied (${wrongWorkerUpload.response.status})`,
  );
  assert.equal(objectCount(ownerPath), 0, 'wrong-uploader denial leaves no object');

  const pendingRead = await storageRequest(`/object/authenticated/shop-evidence/${ownerPath}`, {
    user: owner,
  });
  assert.ok(
    pendingRead.response.status >= 400,
    `missing pending object read denied (${pendingRead.response.status})`,
  );
  const authorizedPendingUpload = await upload(owner, ownerPath, pngBytes());
  assert.equal(
    authorizedPendingUpload.response.status,
    200,
    JSON.stringify(authorizedPendingUpload.body),
  );
  assert.equal(objectCount(ownerPath), 1, 'authorized exact-path upload creates its bound object');
  assertFinancialUnchanged('pending upload');
  const pendingObjectRead = await storageRequest(
    `/object/authenticated/shop-evidence/${ownerPath}`,
    { user: owner },
  );
  assert.ok(
    pendingObjectRead.response.status >= 400,
    `pending object with bytes remains unreadable (${pendingObjectRead.response.status})`,
  );
  const pendingReview = await rpc(owner.token, 'review_evidence', {
    p_evidence_id: ownerIntent.value.evidence_id,
    p_decision: 'ACCEPTED',
    p_reason_code: 'pending_review',
  });
  assert.notEqual(pendingReview.response.status, 200, 'pending evidence cannot be reviewed');
  const pendingRevoke = await rpc(owner.token, 'revoke_evidence', {
    p_evidence_id: ownerIntent.value.evidence_id,
    p_reason_code: 'pending_revoke',
  });
  assert.notEqual(pendingRevoke.response.status, 200, 'pending evidence cannot be revoked');

  const expiredIntent = await createIntent(fixture, worker);
  assert.equal(expiredIntent.response.status, 200, JSON.stringify(expiredIntent.body));
  const expiredPath = objectPathFromIntent(expiredIntent.value);
  sql(
    `set session_replication_role=replica; with t as (select clock_timestamp()-interval '31 minutes' as created) update private.evidence_records e set created_at=t.created,expires_at=t.created+interval '30 minutes' from t where e.evidence_id=${q(expiredIntent.value.evidence_id)}::uuid; set session_replication_role=origin`,
  );
  const expiredUpload = await upload(worker, expiredPath, pngBytes());
  assert.ok(
    expiredUpload.response.status >= 400,
    `expired intent denied (${expiredUpload.response.status})`,
  );
  assert.equal(objectCount(expiredPath), 0, 'expired intent denial leaves no object');

  const otherShopIntent = await rpc(foreignOwner.token, 'create_evidence_upload_intent', {
    p_request_id: uuid(),
    p_kind_code: 'correction_support',
    p_subject_id: fixture.amendmentId,
  });
  assert.notEqual(
    otherShopIntent.response.status,
    200,
    'cross-shop subject cannot create an intent',
  );

  const invalidMimeIntent = await createIntent(fixture, owner);
  const invalidMimePath = objectPathFromIntent(invalidMimeIntent.value);
  const forbiddenMime = await upload(owner, invalidMimePath, pngBytes(), 'image/heic');
  assert.ok(
    forbiddenMime.response.status >= 400,
    `HEIC declaration denied (${forbiddenMime.response.status})`,
  );
  assert.equal(objectCount(invalidMimePath), 0, 'forbidden MIME denial leaves no object');

  const spoofIntent = await createIntent(fixture, owner);
  const spoofPath = objectPathFromIntent(spoofIntent.value);
  const spoofUpload = await upload(
    owner,
    spoofPath,
    Buffer.from('%PDF-1.7\nnot a PDF\n%%EOF'),
    'image/png',
  );
  assert.equal(spoofUpload.response.status, 200, JSON.stringify(spoofUpload.body));
  assert.equal(objectCount(spoofPath), 1, 'declared-MIME first filter persisted the test payload');
  const spoofFinalized = await finalize(owner, spoofIntent.value.evidence_id);
  const spoofBody = await spoofFinalized.text();
  assert.ok(
    [410, 422].includes(spoofFinalized.status),
    `${spoofFinalized.status} ${spoofBody}\n${edge.output().slice(-2500)}`,
  );
  assert.equal(
    sql(
      `select state from private.evidence_records where evidence_id=${q(spoofIntent.value.evidence_id)}::uuid`,
    ),
    'INVALID',
  );
  assert.equal(
    sql(
      `select count(*) from private.evidence_state_transitions where evidence_id=${q(spoofIntent.value.evidence_id)}::uuid and to_state='INVALID'`,
    ),
    '1',
  );

  const sizeIntent = await createIntent(fixture, owner);
  const sizePath = objectPathFromIntent(sizeIntent.value);
  const maxFile = pngBytes(MAX_BYTES);
  assert.equal(maxFile.length, MAX_BYTES);
  await withLostResponseProxy(sizePath, maxFile, owner);
  assert.equal(objectCount(sizePath), 1, 'lost successful response leaves exactly one object');
  const beforeRetry = objectIdentity(sizePath);
  const retry = await upload(owner, sizePath, maxFile);
  assert.ok(
    retry.response.status >= 400,
    `duplicate no-upsert retry denied (${retry.response.status})`,
  );
  assert.equal(
    objectIdentity(sizePath),
    beforeRetry,
    'retry without upsert preserves original object identity and bytes',
  );
  const genericServiceFinalize = await request('/rest/v1/rpc/finalize_evidence', {
    key: serviceKey,
    token: serviceKey,
    method: 'POST',
    body: {
      p_evidence_id: sizeIntent.value.evidence_id,
      p_verified_user_id: foreignOwner.id,
      p_storage_object_id: uuid(),
      p_storage_owner: owner.id,
      p_storage_owner_id: owner.id,
      p_storage_version: 'untrusted_service_observation',
      p_storage_etag: 'untrusted_service_observation',
      p_size: 1,
      p_declared_content_type: 'image/png',
      p_detected_content_type: 'image/png',
      p_sha256: `\\x${'00'.repeat(32)}`,
      p_finalizer_version: 'untrusted_service_observation',
    },
  });
  assert.ok(
    genericServiceFinalize.response.status >= 400,
    `service finalization rejects an asserted user other than the immutable uploader (${genericServiceFinalize.response.status})`,
  );
  assert.equal(
    sql(
      `select state from private.evidence_records where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    'PENDING_UPLOAD',
    'generic service credential cannot commit evidence using fabricated observations',
  );
  assert.equal(
    sql(
      `select count(*) from private.evidence_state_transitions where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    '0',
    'denied generic service finalization leaves lifecycle history unchanged',
  );
  const exactFinalized = await finalize(owner, sizeIntent.value.evidence_id);
  const exactFinalizeBody = await exactFinalized.clone().text();
  assert.equal(exactFinalized.status, 200, `${exactFinalizeBody}\n${edge.output().slice(-2500)}`);
  const exactBody = await exactFinalized.json();
  assert.equal(exactBody.status, 'COMMITTED');
  assertFinancialUnchanged('committed evidence');
  assertIllegalLifecycleEdge(sizeIntent.value.evidence_id, 2, 'COMMITTED', 'INVALID');
  const originalTransitionReason = sql(
    `select reason_code from private.evidence_state_transitions where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid and transition_seq=1`,
  );
  const updateTransitionError = sqlMustFail(
    `update private.evidence_state_transitions set reason_code='append_only_probe'
      where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid and transition_seq=1`,
    'lifecycle transition history rejects UPDATE',
  );
  assert.match(updateTransitionError, /append-only/u);
  const deleteTransitionError = sqlMustFail(
    `delete from private.evidence_state_transitions
      where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid and transition_seq=1`,
    'lifecycle transition history rejects DELETE',
  );
  assert.match(deleteTransitionError, /append-only/u);
  const truncateTransitionError = sqlMustFail(
    'truncate table private.evidence_state_transitions',
    'lifecycle transition history rejects TRUNCATE',
  );
  assert.match(truncateTransitionError, /append-only/u);
  assert.equal(
    sql(
      `select count(*) from private.evidence_state_transitions where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    '1',
    'rejected UPDATE, DELETE, and TRUNCATE leave the committed transition row present',
  );
  assert.equal(
    sql(
      `select reason_code from private.evidence_state_transitions where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid and transition_seq=1`,
    ),
    originalTransitionReason,
    'rejected lifecycle history edits preserve its original reason code',
  );
  assert.equal(
    sql(
      `select verified_size from private.evidence_records where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    String(MAX_BYTES),
  );
  sqlMustFail(
    `begin;
      select set_config('avyl.evidence_write','revoke',true);
      select set_config('avyl.evidence_actor_user_id',${q(owner.id)},true);
      select set_config('avyl.evidence_reason_code','mutation_probe',true);
      update private.evidence_records set state='REVOKED',transition_seq=transition_seq+1,
        verified_sha256=decode(repeat('00',32),'hex')
      where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid;`,
    'committed byte identity cannot be rewritten during a revocation transition',
  );
  assert.equal(
    sql(
      `select encode(verified_sha256,'hex') from private.evidence_records where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    createHash('sha256').update(maxFile).digest('hex'),
    'rejected revocation identity mutation leaves the verified hash unchanged',
  );
  const storedIdentity = JSON.parse(objectIdentity(sizePath));
  const changedHashFinalize = await request('/rest/v1/rpc/finalize_evidence', {
    key: serviceKey,
    token: serviceKey,
    method: 'POST',
    body: {
      p_evidence_id: sizeIntent.value.evidence_id,
      p_verified_user_id: owner.id,
      p_storage_object_id: storedIdentity.id,
      p_storage_owner: storedIdentity.owner,
      p_storage_owner_id: storedIdentity.owner_id,
      p_storage_version: storedIdentity.version,
      p_storage_etag: storedIdentity.metadata.eTag,
      p_size: MAX_BYTES,
      p_declared_content_type: 'image/png',
      p_detected_content_type: 'image/png',
      p_sha256: `\\x${'00'.repeat(32)}`,
      p_finalizer_version: 'evidence-finalizer-v1',
    },
  });
  assert.ok(
    changedHashFinalize.response.status >= 400,
    'service finalization cannot mutate committed evidence with a changed hash',
  );
  assert.equal(
    sql(
      `select state from private.evidence_records where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    'COMMITTED',
    'changed hash cannot alter the committed evidence projection',
  );
  assert.equal(
    sql(
      `select encode(verified_sha256,'hex') from private.evidence_records where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    createHash('sha256').update(maxFile).digest('hex'),
    'changed hash cannot replace the historical verified hash',
  );
  sqlMustFail(
    `update private.evidence_records set sale_amendment_subject_id=${q(fixture.secondAmendmentId)}::uuid where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    'committed canonical subject binding cannot be rewritten',
  );
  sqlMustFail(
    `update private.evidence_records set object_path='${sizePath}/changed' where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    'committed Storage path cannot be rewritten',
  );
  const exactFinalizedAgain = await finalize(owner, sizeIntent.value.evidence_id);
  assert.equal(exactFinalizedAgain.status, 200, await exactFinalizedAgain.clone().text());
  assert.deepEqual(
    await exactFinalizedAgain.json(),
    exactBody,
    'same observations return same committed result',
  );
  console.log('evidence phase: 8 MiB lost-response retry and finalization');

  for (const [kind, bytes, contentType] of [
    ['image/jpeg', jpegBytes(), 'image/jpeg'],
    ['application/pdf', pdfBytes(), 'application/pdf'],
  ]) {
    const formatIntent = await createIntent(fixture, owner);
    const formatPath = objectPathFromIntent(formatIntent.value);
    const formatUpload = await upload(owner, formatPath, bytes, contentType);
    assert.equal(formatUpload.response.status, 200, JSON.stringify(formatUpload.body));
    const formatFinalized = await finalize(owner, formatIntent.value.evidence_id);
    assert.equal(formatFinalized.status, 200, await formatFinalized.clone().text());
    assert.equal(
      sql(
        `select detected_content_type from private.evidence_records where evidence_id=${q(formatIntent.value.evidence_id)}::uuid`,
      ),
      kind,
    );
  }

  const oversizeIntent = await createIntent(fixture, owner);
  const oversizePath = objectPathFromIntent(oversizeIntent.value);
  const oversize = await upload(owner, oversizePath, pngBytes(MAX_BYTES + 1));
  assert.ok(oversize.response.status >= 400, `8 MiB + 1 denied (${oversize.response.status})`);
  assert.equal(objectCount(oversizePath), 0, 'oversize denial leaves no object');

  const directFinalize = await rpc(owner.token, 'finalize_evidence', {
    p_evidence_id: sizeIntent.value.evidence_id,
    p_verified_user_id: owner.id,
    p_storage_object_id: uuid(),
    p_storage_owner: owner.id,
    p_storage_owner_id: owner.id,
    p_storage_version: 'mutation',
    p_storage_etag: 'mutation',
    p_size: 1,
    p_declared_content_type: 'image/png',
    p_detected_content_type: 'image/png',
    p_sha256: `\\x${'00'.repeat(32)}`,
    p_finalizer_version: 'test',
  });
  assert.notEqual(
    directFinalize.response.status,
    200,
    'authenticated clients cannot invoke privileged finalizer RPC',
  );
  const anonymousFinalize = await fetch(functionUrl, {
    method: 'POST',
    headers: { apikey: env.ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ evidence_id: sizeIntent.value.evidence_id }),
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(
    anonymousFinalize.status,
    401,
    'anonymous callers cannot invoke the finalizer Edge action',
  );

  const extraBody = await finalize(owner, sizeIntent.value.evidence_id, {
    bucket: 'private-other',
  });
  assert.equal(extraBody.status, 400, 'Edge request accepts evidence_id only');
  const allForbiddenFields = await finalize(owner, sizeIntent.value.evidence_id, {
    shop_id: fixture.shopId,
    bucket: 'shop-evidence',
    path: sizePath,
    subject_id: fixture.amendmentId,
    kind_code: 'correction_support',
    operation_id: fixture.amendmentOperationId,
    hash: '00'.repeat(32),
    size: MAX_BYTES,
    content_type: 'image/png',
    role: 'owner',
  });
  assert.equal(
    allForbiddenFields.status,
    400,
    'finalizer rejects every caller-supplied authority and byte observation',
  );

  const handle = await rpc(owner.token, 'evidence_retrieval_handle', {
    p_evidence_id: sizeIntent.value.evidence_id,
  });
  assert.equal(handle.response.status, 200, JSON.stringify(handle.body));
  assert.deepEqual(handle.body[0], { bucket_id: 'shop-evidence', object_path: sizePath });
  const ownerRead = await storageRequest(`/object/authenticated/shop-evidence/${sizePath}`, {
    user: owner,
  });
  assert.equal(
    ownerRead.response.status,
    200,
    `active Owner can read committed evidence (${ownerRead.response.status})`,
  );
  assert.deepEqual(Buffer.from(ownerRead.bytes), maxFile);
  await assertSignedDownloadsDenied(owner, sizePath, 'authorized Owner');
  const sourceActorRead = await storageRequest(`/object/authenticated/shop-evidence/${sizePath}`, {
    user: worker,
  });
  assert.ok(
    sourceActorRead.response.status >= 400,
    'source-event Worker cannot read evidence uploaded by Owner',
  );
  const otherWorkerRead = await storageRequest(`/object/authenticated/shop-evidence/${sizePath}`, {
    user: otherWorker,
  });
  assert.ok(
    otherWorkerRead.response.status >= 400,
    'another Worker cannot read Owner-uploaded evidence',
  );
  const anonymousRead = await storageRequest(`/object/authenticated/shop-evidence/${sizePath}`);
  assert.ok(
    anonymousRead.response.status >= 400,
    'anonymous callers cannot read committed evidence',
  );

  const ownerEvidenceListing = await listEvidenceObjects(owner, fixture.shopId);
  assert.equal(
    ownerEvidenceListing.response.status,
    200,
    `active Owner can enumerate same-shop evidence (${ownerEvidenceListing.response.status})`,
  );
  assert.ok(
    JSON.stringify(ownerEvidenceListing.body).includes(sizeIntent.value.evidence_id),
    'Owner listing includes the authorized committed evidence folder',
  );
  for (const [label, actor] of [
    ['source-event Worker', worker],
    ['other same-shop Worker', otherWorker],
    ['different-shop Owner', foreignOwner],
    ['revoked Worker', revokedWorker],
    ['anonymous caller', undefined],
  ]) {
    const listing = await listEvidenceObjects(actor, fixture.shopId);
    assert.ok(
      !JSON.stringify(listing.body).includes(sizeIntent.value.evidence_id) &&
        !JSON.stringify(listing.body).includes(sizePath),
      `${label} listing does not expose the Owner evidence folder or object path (HTTP ${listing.response.status})`,
    );
  }

  const ownerInvoiceIntent = await createIntent(
    fixture,
    owner,
    uuid(),
    fixture.purchaseId,
    'supplier_invoice',
  );
  assert.equal(ownerInvoiceIntent.response.status, 200, JSON.stringify(ownerInvoiceIntent.body));
  const ownerInvoicePath = objectPathFromIntent(ownerInvoiceIntent.value);
  assert.equal((await upload(owner, ownerInvoicePath, pngBytes())).response.status, 200);
  const ownerInvoiceFinalized = await finalize(owner, ownerInvoiceIntent.value.evidence_id);
  assert.equal(ownerInvoiceFinalized.status, 200, await ownerInvoiceFinalized.clone().text());
  assert.equal(
    sql(`select count(*) from private.eligible_evidence_for_operation(
    ${q(fixture.shopId)}::uuid,${q(fixture.purchaseOperationId)}::uuid,'supplier_invoice',1
  ) where evidence_id=${q(ownerInvoiceIntent.value.evidence_id)}::uuid`),
    '1',
    'Owner-uploaded supplier invoice is bound to the canonical Worker purchase operation',
  );
  const ownerInvoiceRead = await storageRequest(
    `/object/authenticated/shop-evidence/${ownerInvoicePath}`,
    { user: owner },
  );
  assert.equal(
    ownerInvoiceRead.response.status,
    200,
    'active Owner can read evidence for the Worker purchase',
  );
  const workerInvoiceRead = await storageRequest(
    `/object/authenticated/shop-evidence/${ownerInvoicePath}`,
    { user: worker },
  );
  assert.ok(
    workerInvoiceRead.response.status >= 400,
    'Worker who performed the purchase cannot read later Owner-uploaded evidence',
  );

  const ownerReceiptIntent = await createIntent(
    fixture,
    owner,
    uuid(),
    fixture.receiptId,
    'supplier_receipt',
  );
  assert.equal(ownerReceiptIntent.response.status, 200, JSON.stringify(ownerReceiptIntent.body));
  const ownerReceiptPath = objectPathFromIntent(ownerReceiptIntent.value);
  assert.equal((await upload(owner, ownerReceiptPath, pngBytes())).response.status, 200);
  const ownerReceiptFinalized = await finalize(owner, ownerReceiptIntent.value.evidence_id);
  assert.equal(ownerReceiptFinalized.status, 200, await ownerReceiptFinalized.clone().text());
  assert.equal(
    sql(`select count(*) from private.eligible_evidence_for_operation(
    ${q(fixture.shopId)}::uuid,${q(fixture.receiptOperationId)}::uuid,'supplier_receipt',1
  ) where evidence_id=${q(ownerReceiptIntent.value.evidence_id)}::uuid`),
    '1',
    'Owner-uploaded supplier receipt is bound to the canonical Worker receipt operation',
  );
  const ownerReceiptRead = await storageRequest(
    `/object/authenticated/shop-evidence/${ownerReceiptPath}`,
    { user: owner },
  );
  assert.equal(
    ownerReceiptRead.response.status,
    200,
    'active Owner can read evidence for the Worker receipt',
  );
  const workerReceiptRead = await storageRequest(
    `/object/authenticated/shop-evidence/${ownerReceiptPath}`,
    { user: worker },
  );
  assert.ok(
    workerReceiptRead.response.status >= 400,
    'Worker who recorded the receipt cannot read later Owner-uploaded evidence',
  );

  const workerReview = await rpc(worker.token, 'review_evidence', {
    p_evidence_id: sizeIntent.value.evidence_id,
    p_decision: 'ACCEPTED',
    p_reason_code: 'worker_review',
  });
  assert.notEqual(workerReview.response.status, 200, 'Worker cannot review evidence');
  const workerRevoke = await rpc(worker.token, 'revoke_evidence', {
    p_evidence_id: sizeIntent.value.evidence_id,
    p_reason_code: 'worker_revoke',
  });
  assert.notEqual(workerRevoke.response.status, 200, 'Worker cannot revoke evidence');
  assert.equal(
    sql(
      `update public.shop_memberships set revoked_at=clock_timestamp() where shop_id=${q(fixture.shopId)}::uuid and user_id=${q(revokedOwner.id)}::uuid returning user_id`,
    ),
    revokedOwner.id,
  );
  for (const actor of [foreignOwner, revokedOwner]) {
    const review = await rpc(actor.token, 'review_evidence', {
      p_evidence_id: sizeIntent.value.evidence_id,
      p_decision: 'ACCEPTED',
      p_reason_code: 'foreign_review',
    });
    assert.notEqual(
      review.response.status,
      200,
      'Owner from another shop or revoked Owner cannot review',
    );
    const revoke = await rpc(actor.token, 'revoke_evidence', {
      p_evidence_id: sizeIntent.value.evidence_id,
      p_reason_code: 'foreign_revoke',
    });
    assert.notEqual(
      revoke.response.status,
      200,
      'Owner from another shop or revoked Owner cannot revoke',
    );
  }
  const eligibleBeforeReject = eligibleEvidenceIds(fixture).split(',').filter(Boolean);
  assert.ok(
    eligibleBeforeReject.includes(sizeIntent.value.evidence_id),
    'committed unreviewed item is initially eligible',
  );
  const rejected = await rpc(owner.token, 'review_evidence', {
    p_evidence_id: sizeIntent.value.evidence_id,
    p_decision: 'REJECTED',
    p_reason_code: 'not_supporting',
  });
  assert.equal(rejected.response.status, 200, JSON.stringify(rejected.body));
  assert.equal(
    sql(
      `select review_seq||':'||decision from private.evidence_reviews where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    '1:REJECTED',
  );
  const eligibleAfterReject = eligibleEvidenceIds(fixture).split(',').filter(Boolean);
  assert.deepEqual(
    eligibleAfterReject,
    eligibleBeforeReject.filter((id) => id !== sizeIntent.value.evidence_id),
    'latest rejected review excludes only that evidence item and preserves every other item',
  );
  assertFinancialUnchanged('review rejection');
  const accepted = await rpc(owner.token, 'review_evidence', {
    p_evidence_id: sizeIntent.value.evidence_id,
    p_decision: 'ACCEPTED',
    p_reason_code: 'verified_support',
  });
  assert.equal(accepted.response.status, 200, JSON.stringify(accepted.body));
  assert.deepEqual(
    eligibleEvidenceIds(fixture).split(',').filter(Boolean),
    eligibleBeforeReject,
    'accepted review restores that item to the full eligible set',
  );

  const workerIntent = await createIntent(fixture, worker);
  const workerPath = objectPathFromIntent(workerIntent.value);
  const workerUpload = await upload(worker, workerPath, pngBytes());
  assert.equal(workerUpload.response.status, 200, JSON.stringify(workerUpload.body));
  const workerFinalized = await finalize(worker, workerIntent.value.evidence_id);
  assert.equal(workerFinalized.status, 200, await workerFinalized.clone().text());
  const workerRead = await storageRequest(`/object/authenticated/shop-evidence/${workerPath}`, {
    user: worker,
  });
  assert.equal(
    workerRead.response.status,
    200,
    'active Worker can read committed evidence they uploaded',
  );
  assert.deepEqual(Buffer.from(workerRead.bytes), pngBytes());
  await assertSignedDownloadsDenied(worker, workerPath, 'authorized Worker-uploader');
  const workerEvidenceListing = await listEvidenceObjects(worker, fixture.shopId);
  assert.equal(
    workerEvidenceListing.response.status,
    200,
    'active Worker can use the required direct Storage listing operation',
  );
  assert.ok(
    JSON.stringify(workerEvidenceListing.body).includes(workerIntent.value.evidence_id),
    'Worker listing includes their own authorized evidence',
  );
  assert.ok(
    !JSON.stringify(workerEvidenceListing.body).includes(sizeIntent.value.evidence_id),
    "Worker listing omits another uploader's evidence",
  );
  const newerRejected = await rpc(owner.token, 'review_evidence', {
    p_evidence_id: workerIntent.value.evidence_id,
    p_decision: 'REJECTED',
    p_reason_code: 'newer_rejected_item',
  });
  assert.equal(newerRejected.response.status, 200, JSON.stringify(newerRejected.body));
  assert.equal(
    sql(
      `select count(*) from private.eligible_evidence_for_operation(${q(fixture.shopId)}::uuid,${q(fixture.amendmentOperationId)}::uuid,'correction_support',1) where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    '1',
    'a newer rejected item does not mask an older accepted item',
  );
  const workerPendingIntent = await createIntent(fixture, worker);
  assert.equal(workerPendingIntent.response.status, 200, JSON.stringify(workerPendingIntent.body));
  const workerPendingPath = objectPathFromIntent(workerPendingIntent.value);
  assert.equal(
    sql(
      `select count(*) from private.eligible_evidence_for_operation(${q(fixture.shopId)}::uuid,${q(fixture.amendmentOperationId)}::uuid,'correction_support',1) where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    '1',
    'a newer pending item does not mask an older committed item',
  );
  const revokedWorkerAccess = await admin(
    `/rest/v1/shop_memberships?id=eq.${worker.membershipId}`,
    'PATCH',
    { revoked_at: new Date().toISOString() },
  );
  assert.ok([200, 204].includes(revokedWorkerAccess.response.status));
  const revokedMemberUpload = await upload(worker, workerPendingPath, pngBytes());
  assert.ok(
    revokedMemberUpload.response.status >= 400,
    `revoked membership upload denied (${revokedMemberUpload.response.status})`,
  );
  assert.equal(objectCount(workerPendingPath), 0, 'revoked membership denial leaves no object');
  const revokedUploaderRead = await storageRequest(
    `/object/authenticated/shop-evidence/${workerPath}`,
    { user: worker },
  );
  assert.ok(
    revokedUploaderRead.response.status >= 400,
    'revoked uploader loses access to historic evidence immediately',
  );
  const revokedMemberRead = await storageRequest(
    `/object/authenticated/shop-evidence/${workerPath}`,
    { user: revokedWorker },
  );
  assert.ok(
    revokedMemberRead.response.status >= 400,
    'another revoked or inactive Worker cannot read historic evidence',
  );
  const revokedMemberIntent = await createIntent(fixture, revokedWorker);
  assert.equal(
    revokedMemberIntent.response.status,
    403,
    'revoked Worker cannot create another upload intent',
  );
  assert.equal(
    sql(
      `select count(*) from private.evidence_records where uploader_user_id=${q(revokedWorker.id)}::uuid`,
    ),
    '0',
  );

  const postActorRevocationReview = await rpc(owner.token, 'review_evidence', {
    p_evidence_id: sizeIntent.value.evidence_id,
    p_decision: 'ACCEPTED',
    p_reason_code: 'source_revoked_ok',
  });
  assert.equal(
    postActorRevocationReview.response.status,
    200,
    JSON.stringify(postActorRevocationReview.body),
  );
  assert.equal(
    sql(
      `select max(review_seq) from private.evidence_reviews where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    '3',
    'current Owner can review after the source-event Worker membership is revoked',
  );

  const tamperIntent = await createIntent(fixture, owner);
  const tamperPath = objectPathFromIntent(tamperIntent.value);
  const tamperUpload = await upload(owner, tamperPath, pngBytes());
  assert.equal(tamperUpload.response.status, 200, JSON.stringify(tamperUpload.body));
  const tamperFinalize = await finalize(owner, tamperIntent.value.evidence_id);
  assert.equal(tamperFinalize.status, 200, await tamperFinalize.clone().text());
  sql(
    `update storage.objects set version=${q(uuid())} where bucket_id='shop-evidence' and name=${q(tamperPath)}`,
  );
  assert.equal(
    sql(
      `select private.evidence_object_identity_valid(${q(tamperIntent.value.evidence_id)}::uuid)`,
    ),
    'f',
  );
  assert.equal(
    sql(
      `select count(*) from private.eligible_evidence_for_operation(${q(fixture.shopId)}::uuid,${q(fixture.amendmentOperationId)}::uuid,'correction_support',1) where evidence_id=${q(tamperIntent.value.evidence_id)}::uuid`,
    ),
    '0',
    'committed evidence with changed object identity is not eligible',
  );
  const tamperRead = await storageRequest(`/object/authenticated/shop-evidence/${tamperPath}`, {
    user: owner,
  });
  assert.ok(
    tamperRead.response.status >= 400,
    'changed object identity fails Storage SELECT closed',
  );
  const tamperRetry = await finalize(owner, tamperIntent.value.evidence_id);
  assert.ok(
    tamperRetry.status >= 400,
    `changed object identity cannot be finalized as usable (${tamperRetry.status})`,
  );
  assert.equal(
    sql(
      `select state from private.evidence_records where evidence_id=${q(tamperIntent.value.evidence_id)}::uuid`,
    ),
    'COMMITTED',
    'failed re-finalization preserves the historical committed projection while eligibility remains fail-closed',
  );

  const missingCommittedIntent = await createIntent(fixture, owner);
  const missingCommittedPath = objectPathFromIntent(missingCommittedIntent.value);
  const missingCommittedUpload = await upload(owner, missingCommittedPath, pngBytes());
  assert.equal(missingCommittedUpload.response.status, 200);
  const missingCommittedFinalize = await finalize(owner, missingCommittedIntent.value.evidence_id);
  assert.equal(missingCommittedFinalize.status, 200, await missingCommittedFinalize.clone().text());
  const trustedRemoval = await request('/storage/v1/object/shop-evidence', {
    token: serviceKey,
    key: serviceKey,
    method: 'DELETE',
    body: { prefixes: [missingCommittedPath] },
  });
  assert.equal(trustedRemoval.response.status, 200, JSON.stringify(trustedRemoval.body));
  assert.equal(
    objectCount(missingCommittedPath),
    0,
    'test fixture now has committed metadata without a Storage object',
  );
  assert.equal(
    sql(
      `select state from private.evidence_records where evidence_id=${q(missingCommittedIntent.value.evidence_id)}::uuid`,
    ),
    'COMMITTED',
  );
  assert.equal(
    sql(
      `select private.evidence_object_identity_valid(${q(missingCommittedIntent.value.evidence_id)}::uuid)`,
    ),
    'f',
  );
  assert.equal(
    sql(
      `select count(*) from private.eligible_evidence_for_operation(${q(fixture.shopId)}::uuid,${q(fixture.amendmentOperationId)}::uuid,'correction_support',1) where evidence_id=${q(missingCommittedIntent.value.evidence_id)}::uuid`,
    ),
    '0',
    'committed evidence with missing Storage bytes is not eligible',
  );
  const missingCommittedRead = await storageRequest(
    `/object/authenticated/shop-evidence/${missingCommittedPath}`,
    { user: owner },
  );
  assert.ok(
    missingCommittedRead.response.status >= 400,
    'committed metadata with a missing Storage object is unreadable',
  );
  const missingCommittedRetry = await finalize(owner, missingCommittedIntent.value.evidence_id);
  assert.ok(
    missingCommittedRetry.status >= 400,
    'missing committed object cannot be finalized or made usable again',
  );
  const cleanupCandidates = await rpc(serviceKey, 'evidence_cleanup_candidates', { p_limit: 100 });
  assert.equal(cleanupCandidates.response.status, 200, JSON.stringify(cleanupCandidates.body));
  assert.ok(
    !cleanupCandidates.body.some((candidate) => candidate.object_path === missingCommittedPath),
    'committed evidence is never a cleanup candidate, even if its Storage object is missing',
  );
  console.log('evidence phase: missing/replaced object integrity');

  const beforeDelete = objectIdentity(sizePath);
  const deleteAttempt = await storageRequest(`/object/shop-evidence`, {
    user: owner,
    method: 'DELETE',
    body: { prefixes: [sizePath] },
    headers: { 'Content-Type': 'application/json' },
  });
  assert.ok(
    deleteAttempt.response.ok || deleteAttempt.response.status >= 400,
    'Storage delete route completed its HTTP response',
  );
  assert.equal(
    objectCount(sizePath),
    1,
    `delete attempt leaves committed object present (HTTP ${deleteAttempt.response.status})`,
  );
  assert.equal(
    objectIdentity(sizePath),
    beforeDelete,
    'delete attempt leaves object identity unchanged',
  );
  const afterDeleteRead = await storageRequest(`/object/authenticated/shop-evidence/${sizePath}`, {
    user: owner,
  });
  assert.deepEqual(
    Buffer.from(afterDeleteRead.bytes),
    Buffer.from(ownerRead.bytes),
    'delete attempt leaves original bytes readable',
  );

  const beforeOverwrite = objectIdentity(sizePath);
  const beforeBytes = Buffer.from(ownerRead.bytes);
  const overwrite = await upload(owner, sizePath, pngBytes(), 'image/png', true);
  assert.ok(
    overwrite.response.status >= 400,
    `overwrite/upsert denied (${overwrite.response.status})`,
  );
  assert.equal(
    objectIdentity(sizePath),
    beforeOverwrite,
    'denied overwrite leaves object identity unchanged',
  );
  const afterOverwriteRead = await storageRequest(
    `/object/authenticated/shop-evidence/${sizePath}`,
    { user: owner },
  );
  assert.deepEqual(
    Buffer.from(afterOverwriteRead.bytes),
    beforeBytes,
    'denied overwrite preserves original bytes',
  );

  const eligibleBeforeRevoke = eligibleEvidenceIds(fixture).split(',').filter(Boolean);
  assert.ok(eligibleBeforeRevoke.includes(sizeIntent.value.evidence_id));
  const revoke = await rpc(owner.token, 'revoke_evidence', {
    p_evidence_id: sizeIntent.value.evidence_id,
    p_reason_code: 'superseded_fact',
  });
  assert.equal(revoke.response.status, 200, JSON.stringify(revoke.body));
  assert.equal(
    sql(
      `select state from private.evidence_records where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    'REVOKED',
  );
  assert.equal(
    sql(
      `select count(*) from private.evidence_reviews where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    '3',
  );
  assert.equal(
    sql(
      `select count(*) from private.evidence_state_transitions where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    '2',
  );
  assertFinancialUnchanged('revocation');
  assert.equal(objectCount(sizePath), 1, 'revocation preserves Storage bytes');
  const revokedRead = await storageRequest(`/object/authenticated/shop-evidence/${sizePath}`, {
    user: owner,
  });
  assert.ok(revokedRead.response.status >= 400, 'revoked evidence is no longer retrievable');
  assert.equal(
    sql(
      `select count(*) from private.eligible_evidence_for_operation(${q(fixture.shopId)}::uuid,${q(fixture.amendmentOperationId)}::uuid,'correction_support',1) where evidence_id=${q(sizeIntent.value.evidence_id)}::uuid`,
    ),
    '0',
  );
  assert.deepEqual(
    eligibleEvidenceIds(fixture).split(',').filter(Boolean),
    eligibleBeforeRevoke.filter((id) => id !== sizeIntent.value.evidence_id),
    'revoking one evidence item leaves every other currently eligible item intact',
  );

  const s3Runtime = localS3Runtime();
  const s3BehaviorFindings = [];
  const s3Probe = async (method, path, body = Buffer.alloc(0)) => {
    const signed = signS3Request(s3Runtime, method, path, body);
    const response = await fetch(signed.url, {
      method,
      headers: signed.headers,
      ...(method === 'PUT' ? { body } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    return { response, bytes: Buffer.from(await response.arrayBuffer()) };
  };
  const s3Before = objectIdentity(sizePath);
  const signedObjectList = await s3Probe('GET', '/storage/v1/s3/shop-evidence?list-type=2');
  if (signedObjectList.response.status < 400)
    s3BehaviorFindings.push(
      `valid S3 credentials listed evidence objects (HTTP ${signedObjectList.response.status})`,
    );
  const signedBucketList = await s3Probe('GET', '/storage/v1/s3?list-type=2');
  if (signedBucketList.response.status < 400)
    s3BehaviorFindings.push(
      `valid S3 credentials listed buckets (HTTP ${signedBucketList.response.status})`,
    );
  const signedObjectRead = await s3Probe('GET', `/storage/v1/s3/shop-evidence/${sizePath}`);
  if (signedObjectRead.response.status < 400) {
    s3BehaviorFindings.push(
      signedObjectRead.bytes.equals(pngBytes(MAX_BYTES))
        ? 'valid S3 credentials read committed evidence bytes'
        : `valid S3 credentials received a successful object read (HTTP ${signedObjectRead.response.status})`,
    );
  }
  const s3ProbePath = `v1/${fixture.shopId}/${uuid()}/${uuid()}`;
  const signedObjectWrite = await s3Probe(
    'PUT',
    `/storage/v1/s3/shop-evidence/${s3ProbePath}`,
    pngBytes(),
  );
  const s3ProbeCount = objectCount(s3ProbePath);
  if (signedObjectWrite.response.status < 400 || s3ProbeCount > 0) {
    s3BehaviorFindings.push(
      `valid S3 credentials used evidence ingress (HTTP ${signedObjectWrite.response.status}, object count ${s3ProbeCount})`,
    );
    if (s3ProbeCount > 0) {
      const s3Stored = await request(`/storage/v1/object/shop-evidence/${s3ProbePath}`, {
        token: serviceKey,
        key: serviceKey,
      });
      if (s3Stored.response.status !== 200 || !Buffer.from(s3Stored.bytes).equals(pngBytes()))
        s3BehaviorFindings.push('S3 ingress object bytes did not match the submitted probe');
      await admin('/storage/v1/object/shop-evidence', 'DELETE', { prefixes: [s3ProbePath] });
    }
  }
  assert.equal(objectCount(s3ProbePath), 0, 'S3 probe leaves no evidence object behind');
  assert.equal(
    objectIdentity(sizePath),
    s3Before,
    'S3 ingress/read/list attempts do not mutate existing evidence identity',
  );
  console.log('evidence phase: S3-disabled behavioral probes');

  const after = financialSnapshot(fixture.shopId, fixture.saleId, fixture.sessionId);
  assert.equal(
    after,
    baseline,
    'optional evidence lifecycle never changes canonical sale, tender, cash, count, stock, credit, deposit, purchase, or receipt outputs',
  );
  assert.deepEqual(
    [...s3BehaviorFindings, ...alternateIngressFindings],
    [],
    'S3, signed-upload, and TUS routes are unusable under the frozen Evidence Foundation boundary',
  );
  console.log('evidence Storage HTTP and Edge finalizer acceptance passed');
} finally {
  await edge.close();
}
