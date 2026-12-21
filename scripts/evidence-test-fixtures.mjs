import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { localSupabaseEnvironment, requireLocalUrl } from './local-supabase-env.mjs';

export const env = localSupabaseEnvironment();
export const apiUrl = requireLocalUrl(env.API_URL);
export const dbUrl = env.DB_URL;
export const anonKey = env.ANON_KEY;
export const serviceKey = env.SERVICE_ROLE_KEY;
assert.ok(anonKey && serviceKey, 'local Supabase keys are required');

export const uuid = () => randomUUID();
export const q = (value) => `'${String(value).replaceAll("'", "''")}'`;

export function sql(statement) {
  return execFileSync(
    'psql',
    [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement],
    { encoding: 'utf8' },
  ).trim();
}

export async function request(
  path,
  { token = anonKey, key = anonKey, method = 'GET', body, headers = {} } = {},
) {
  let response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${token}`,
        ...(body === undefined || body instanceof Uint8Array
          ? {}
          : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined
        ? {}
        : { body: body instanceof Uint8Array ? body : JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    throw new Error(`Local Supabase request failed: ${method} ${path}`, { cause: error });
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    parsed = null;
  }
  return { response, body: parsed, bytes };
}

export const admin = (path, method, body) =>
  request(path, { method, body, key: serviceKey, token: serviceKey });
export const rpc = (token, name, args) =>
  request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
export const serviceRpc = (name, args) => rpc(serviceKey, name, args);

async function login(email, password) {
  const result = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body.access_token;
}

async function makeUser(prefix) {
  const email = `${prefix}-${uuid()}@example.test`;
  const password = `Evidence-${uuid()}-Aa9!`;
  const result = await admin('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return { id: result.body.id, token: await login(email, password), email };
}

async function mustRpc(token, name, args) {
  const result = await rpc(token, name, args);
  assert.equal(result.response.status, 200, JSON.stringify({ name, body: result.body }));
  return Array.isArray(result.body) ? result.body[0] : result.body;
}

export async function createEvidenceFixture(prefix = 'evidence') {
  const owner = await makeUser(`${prefix}-owner`);
  const worker = await makeUser(`${prefix}-worker`);
  const otherWorker = await makeUser(`${prefix}-other-worker`);
  const revokedWorker = await makeUser(`${prefix}-revoked-worker`);
  const revokedOwner = await makeUser(`${prefix}-revoked-owner`);
  const foreignOwner = await makeUser(`${prefix}-foreign-owner`);
  const shopId = uuid();
  const foreignShopId = uuid();
  const sessionId = uuid();
  const nonce = uuid();

  for (const [id, name] of [
    [shopId, `${prefix} shop ${nonce}`],
    [foreignShopId, `${prefix} foreign shop ${nonce}`],
  ]) {
    const result = await admin('/rest/v1/shops', 'POST', { id, name });
    assert.equal(result.response.status, 201, JSON.stringify(result.body));
  }
  const memberships = [
    [owner, shopId, 'owner'],
    [worker, shopId, 'worker'],
    [otherWorker, shopId, 'worker'],
    [revokedWorker, shopId, 'worker'],
    [revokedOwner, shopId, 'owner'],
    [foreignOwner, foreignShopId, 'owner'],
  ];
  for (const [user, shop, role] of memberships) {
    const result = await admin('/rest/v1/shop_memberships', 'POST', {
      shop_id: shop,
      user_id: user.id,
      role,
    });
    assert.equal(result.response.status, 201, JSON.stringify(result.body));
    user.membershipId =
      result.body?.[0]?.id ??
      sql(
        `select id from public.shop_memberships where shop_id=${q(shop)}::uuid and user_id=${q(user.id)}::uuid and revoked_at is null order by created_at desc limit 1`,
      );
  }

  await mustRpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
  await mustRpc(owner.token, 'record_opening_cash_float', {
    p_shop_id: shopId,
    p_float_id: uuid(),
    p_amount_cents: '10000',
    p_shop_session_id: sessionId,
  });
  await mustRpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
  const digitalPolicy = await mustRpc(owner.token, 'set_digital_sale_policy', {
    p_shop_id: shopId,
    p_enabled: true,
    p_ceiling_cents: '9223372036854775807',
    p_expected_version: 0,
  });
  assert.equal(digitalPolicy.code, 'policy_recorded');
  await serviceRpc('enable_closing_regime_activation', {
    p_capability_version: `evidence-fixture-${uuid()}`,
    p_enabled_by: owner.id,
  });
  await serviceRpc('activate_stock_count_regime', { p_shop_id: shopId, p_activated_by: owner.id });

  for (const actor of [owner, worker, otherWorker, revokedWorker, revokedOwner]) {
    actor.deviceId = uuid();
    await mustRpc(actor.token, 'register_device_actor', {
      p_shop_id: shopId,
      p_device_id: actor.deviceId,
    });
  }

  const products = [];
  for (let index = 0; index < 2; index += 1) {
    const productId = uuid();
    const priceId = uuid();
    await mustRpc(owner.token, 'create_product', {
      p_product_id: productId,
      p_shop_id: shopId,
      p_name: `${prefix} digital ${index} ${uuid()}`,
      p_kind: 'digital_service',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: priceId,
      p_price_cents: '1200',
    });
    products.push({ productId, priceId });
  }
  let sequence = 0;
  const envelope = (actor, operationType, payload, operationId = uuid(), payloadVersion = 1) => {
    sequence += 1;
    return {
      envelopeVersion: 1,
      operationId,
      operationType,
      payloadVersion,
      shopId,
      actorId: actor.id,
      actorMembershipId: actor.membershipId,
      deviceId: actor.deviceId,
      localSequence: sequence,
      shopSessionId: sessionId,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload,
    };
  };

  const saleId = uuid();
  const saleLineId = uuid();
  const saleOperationId = uuid();
  const sale = await mustRpc(worker.token, 'record_digital_sale', {
    p_envelope: envelope(
      worker,
      'sale.create',
      {
        saleId,
        payments: [{ paymentId: uuid(), method: 'cash', amountCents: '1200' }],
        lines: [
          {
            lineId: saleLineId,
            productId: products[0].productId,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId: products[0].priceId,
            expectedLineTotalCents: '1200',
          },
        ],
      },
      saleOperationId,
      2,
    ),
  });
  assert.equal(sale.code, 'sale_recorded', JSON.stringify(sale));
  const amendmentOperationId = uuid();
  const correction = await mustRpc(worker.token, 'correct_sale', {
    p_envelope: envelope(
      worker,
      'sale.correct',
      {
        saleId,
        expectedRevision: 0,
        lineCorrections: [
          {
            sourceType: 'sale_line',
            sourceLineId: saleLineId,
            reverseQuantityThousandths: '1000',
            replacement: {
              productId: products[1].productId,
              quantityThousandths: '1000',
              pricingMode: 'fixed',
              priceId: products[1].priceId,
            },
          },
        ],
        effectiveTenderCents: { cash: '1200', card: '0', credit: '0' },
        stockEffectAck: 'none',
      },
      amendmentOperationId,
    ),
  });
  assert.equal(correction.code, 'sale_corrected', JSON.stringify(correction));
  const amendmentId = sql(
    `select id from public.sale_amendments where shop_id=${q(shopId)}::uuid and operation_id=${q(amendmentOperationId)}::uuid`,
  );
  assert.ok(amendmentId, 'accepted sale amendment fixture exists');

  const secondSaleId = uuid();
  const secondSaleLineId = uuid();
  const secondSaleOperationId = uuid();
  const secondSale = await mustRpc(otherWorker.token, 'create_sale', {
    p_envelope: envelope(
      otherWorker,
      'sale.create',
      {
        saleId: secondSaleId,
        payments: [{ paymentId: uuid(), method: 'cash', amountCents: '1200' }],
        lines: [
          {
            lineId: secondSaleLineId,
            productId: products[0].productId,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId: products[0].priceId,
            expectedLineTotalCents: '1200',
          },
        ],
      },
      secondSaleOperationId,
      2,
    ),
  });
  assert.equal(secondSale.code, 'sale_recorded', JSON.stringify(secondSale));
  const secondAmendmentOperationId = uuid();
  const secondCorrection = await mustRpc(otherWorker.token, 'correct_sale', {
    p_envelope: envelope(
      otherWorker,
      'sale.correct',
      {
        saleId: secondSaleId,
        expectedRevision: 0,
        lineCorrections: [
          {
            sourceType: 'sale_line',
            sourceLineId: secondSaleLineId,
            reverseQuantityThousandths: '1000',
            replacement: {
              productId: products[1].productId,
              quantityThousandths: '1000',
              pricingMode: 'fixed',
              priceId: products[1].priceId,
            },
          },
        ],
        effectiveTenderCents: { cash: '1200', card: '0', credit: '0' },
        stockEffectAck: 'none',
      },
      secondAmendmentOperationId,
    ),
  });
  assert.equal(secondCorrection.code, 'sale_corrected', JSON.stringify(secondCorrection));
  const secondAmendmentId = sql(
    `select id from public.sale_amendments where shop_id=${q(shopId)}::uuid and operation_id=${q(secondAmendmentOperationId)}::uuid`,
  );
  assert.ok(secondAmendmentId, 'second accepted sale amendment fixture exists');

  const purchaseId = uuid();
  const purchaseOperationId = uuid();
  const receiptId = uuid();
  const receiptOperationId = uuid();
  const purchaseOperation = envelope(owner, 'purchase.record', { purchaseId }, purchaseOperationId);
  const receiptOperation = envelope(
    worker,
    'purchase.receive',
    { receiptId, purchaseId },
    receiptOperationId,
  );
  const supplierId = uuid();
  // Procurement authoring is retired. These minimal rows represent historical
  // supplier-backed records so evidence compatibility and access rules remain
  // testable without invoking the retired create_supplier/purchase_record APIs.
  sql(`begin;
    set local session_replication_role=replica;
    insert into public.suppliers(id,shop_id,name,created_by,updated_by)
    values(${q(supplierId)}::uuid,${q(shopId)}::uuid,${q(`${prefix} historical supplier`)},
      ${q(owner.id)}::uuid,${q(owner.id)}::uuid);
    insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,
      semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,
      client_created_at,timezone,state,result_code,processed_at)
    values
      (${q(shopId)}::uuid,${q(purchaseOperationId)}::uuid,'purchase.record',1,1,decode(repeat('00',32),'hex'),1,
       ${q(owner.id)}::uuid,'owner',${q(owner.deviceId)}::uuid,${purchaseOperation.localSequence},
       ${q(sessionId)}::uuid,${q(purchaseOperation.clientCreatedAt)}::timestamptz,
       'Africa/Johannesburg','accepted','purchase_recorded',clock_timestamp()),
      (${q(shopId)}::uuid,${q(receiptOperationId)}::uuid,'purchase.receive',1,1,decode(repeat('00',32),'hex'),1,
       ${q(worker.id)}::uuid,'worker',${q(worker.deviceId)}::uuid,${receiptOperation.localSequence},
       ${q(sessionId)}::uuid,${q(receiptOperation.clientCreatedAt)}::timestamptz,
       'Africa/Johannesburg','accepted','receipt_recorded',clock_timestamp());
    insert into public.purchases(id,shop_id,operation_id,shop_session_id,actor_user_id,origin,supplier_id,
      supplier_name,purchase_date)
    values(${q(purchaseId)}::uuid,${q(shopId)}::uuid,${q(purchaseOperationId)}::uuid,${q(sessionId)}::uuid,
      ${q(owner.id)}::uuid,'owner_procurement',${q(supplierId)}::uuid,${q(`${prefix} historical supplier`)},
      current_date);
    insert into public.receipts(id,shop_id,purchase_id,operation_id,shop_session_id,actor_user_id)
    values(${q(receiptId)}::uuid,${q(shopId)}::uuid,${q(purchaseId)}::uuid,${q(receiptOperationId)}::uuid,
      ${q(sessionId)}::uuid,${q(worker.id)}::uuid);
    commit;`);

  return {
    owner,
    worker,
    otherWorker,
    revokedWorker,
    revokedOwner,
    foreignOwner,
    shopId,
    foreignShopId,
    sessionId,
    saleId,
    saleOperationId,
    amendmentId,
    amendmentOperationId,
    secondAmendmentId,
    secondAmendmentOperationId,
    supplierId,
    purchaseId,
    purchaseOperationId,
    receiptId,
    receiptOperationId,
    products,
    envelope,
  };
}

export async function createIntent(
  fixture,
  user,
  requestId = uuid(),
  subjectId = fixture.amendmentId,
  kindCode = 'correction_support',
) {
  const args = {
    p_request_id: requestId,
    p_kind_code: kindCode,
    p_subject_id: subjectId,
  };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const result = await request('/rest/v1/rpc/create_evidence_upload_intent', {
        token: user.token,
        method: 'POST',
        body: args,
        headers: { Connection: 'close' },
      });
      return {
        ...result,
        value: Array.isArray(result.body) ? result.body[0] : result.body,
        requestId,
      };
    } catch (error) {
      const transientSocketFailure = [
        'ECONNRESET',
        'ECONNREFUSED',
        'ETIMEDOUT',
        'UND_ERR_SOCKET',
      ].includes(error.cause?.code);
      if (!transientSocketFailure || attempt === 3) throw error;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 200 * (attempt + 1)));
    }
  }
  throw new Error('Evidence upload intent request exhausted its transient retry budget');
}
