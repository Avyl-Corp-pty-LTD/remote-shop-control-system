import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import {
  localSupabaseEnvironment,
  requireLocalUrl,
} from '../../../../scripts/local-supabase-env.mjs';
import { ShopLocalDatabase } from '../data/local/database';
import { enqueueOperation as persistEnqueueOperation } from '../data/local/outbox-repository';
import type { EnqueueInput } from '../data/local/outbox-repository';
import { createSupabaseWorkerPullSource } from '../data/remote/sync-pull';
import { loadWorkerSnapshot, refreshAndRebase } from './projection-coordinator';
import {
  enqueueAuthorizedTestOperation,
  setTestAuthority,
  persistClaimedResultForTest,
} from '../test/support/enqueue';

const enqueueOperation = (
  database: ShopLocalDatabase,
  input: Omit<EnqueueInput, 'authorization'> | EnqueueInput,
  now?: string,
) => enqueueAuthorizedTestOperation(persistEnqueueOperation, database, input, now);

const integration = process.env.RUN_LOCAL_SUPABASE_INTEGRATION === '1' ? describe : describe.skip;
integration('local Supabase worker pull/rebase integration', () => {
  it('proves authoritative base, movement inclusion, and unresolved overlays', async () => {
    const env =
      process.env.API_URL && process.env.ANON_KEY && process.env.SERVICE_ROLE_KEY
        ? process.env
        : localSupabaseEnvironment();
    const url = requireLocalUrl(env.API_URL);
    assert.ok(env.ANON_KEY && env.SERVICE_ROLE_KEY, 'local Supabase keys are required');
    const anon = env.ANON_KEY;
    const service = env.SERVICE_ROLE_KEY;

    async function http(
      path: string,
      options: { token?: string; key?: string; method?: string; body?: unknown } = {},
    ) {
      const method = options.method ?? 'GET';
      const response = await fetch(`${url}${path}`, {
        method,
        headers: {
          apikey: options.key ?? anon,
          Authorization: `Bearer ${options.token ?? anon}`,
          'Content-Type': 'application/json',
          ...(method === 'GET' ? {} : { Prefer: 'return=representation' }),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
      const raw = await response.text();
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        data = null;
      }
      return { response, data, raw };
    }
    const admin = (path: string, method: string, body: unknown) =>
      http(path, { token: service, key: service, method, body });

    async function makeUser(label: string) {
      const email = `pull-${label}-${randomUUID()}@example.test`;
      const password = `Pull-${randomUUID()}-Aa9!`;
      const made = await admin('/auth/v1/admin/users', 'POST', {
        email,
        password,
        email_confirm: true,
      });
      assert.equal(made.response.status, 200, made.raw);
      const login = await http('/auth/v1/token?grant_type=password', {
        method: 'POST',
        body: { email, password },
      });
      assert.equal(login.response.status, 200, login.raw);
      const credentials = login.data as {
        access_token: string;
        refresh_token: string;
        token_type: string;
        expires_in: number;
        user: Record<string, unknown>;
      };
      return {
        id: (made.data as { id: string }).id,
        token: credentials.access_token,
        credentials,
      };
    }
    function clientForUser(user: Awaited<ReturnType<typeof makeUser>>, label: string) {
      const storageKey = `pull-${label}-${randomUUID()}`;
      const storedSession = JSON.stringify({
        ...user.credentials,
        expires_at: Math.floor(Date.now() / 1000) + user.credentials.expires_in,
      });
      const storage = {
        getItem: async (key: string) => (key === storageKey ? storedSession : null),
        setItem: async () => undefined,
        removeItem: async () => undefined,
      };
      return createClient(url, anon, {
        auth: {
          storage,
          storageKey,
          persistSession: true,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      });
    }
    async function rpc<T>(token: string, name: string, args: Record<string, unknown>): Promise<T> {
      const result = await http(`/rest/v1/rpc/${name}`, { token, method: 'POST', body: args });
      assert.equal(result.response.status, 200, `${name}: ${result.raw}`);
      return (Array.isArray(result.data) ? result.data[0] : result.data) as T;
    }

    const owner = await makeUser('owner');
    const worker = await makeUser('worker');
    const shopId = randomUUID();
    const shop = await admin('/rest/v1/shops', 'POST', {
      id: shopId,
      name: `Pull integration ${shopId}`,
    });
    assert.equal(shop.response.status, 201, shop.raw);
    const membershipIds = new Map<string, string>();
    for (const [user, role] of [
      [owner, 'owner'],
      [worker, 'worker'],
    ] as const) {
      const membership = await admin('/rest/v1/shop_memberships', 'POST', {
        shop_id: shopId,
        user_id: user.id,
        role,
      });
      assert.equal(membership.response.status, 201, membership.raw);
      membershipIds.set(user.id, (membership.data as { id: string }[])[0]!.id);
    }
    const ownerClient = clientForUser(owner, 'owner');
    const workerClient = clientForUser(worker, 'worker');
    const sessionId = randomUUID();
    await rpc(owner.token, 'open_shop_session', { p_session_id: sessionId, p_shop_id: shopId });
    const productId = randomUUID();
    const priceId = randomUUID();
    await rpc(owner.token, 'create_product', {
      p_product_id: productId,
      p_shop_id: shopId,
      p_name: 'Projection test item',
      p_kind: 'physical',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: priceId,
      p_price_cents: '500',
    });
    const digitalPolicy = await rpc<{ code: string }>(owner.token, 'set_digital_sale_policy', {
      p_shop_id: shopId,
      p_enabled: true,
      p_ceiling_cents: '9223372036854775807',
      p_expected_version: 0,
    });
    assert.equal(digitalPolicy.code, 'policy_recorded');
    await rpc(owner.token, 'record_opening_cash_float', {
      p_shop_id: shopId,
      p_float_id: randomUUID(),
      p_shop_session_id: sessionId,
      p_amount_cents: '10000',
    });
    await rpc(owner.token, 'activate_shop_session', { p_session_id: sessionId });
    // Canonical opening (Sprint 11.4): physical Sales require an initialized product; zero keeps balances unchanged.
    const opening = await rpc<{ code: string }>(owner.token, 'inventory_opening_balance', {
      p_envelope: {
        envelopeVersion: 1,
        operationId: randomUUID(),
        operationType: 'inventory.opening_balance',
        payloadVersion: 1,
        shopId,
        actorId: owner.id,
        deviceId: randomUUID(),
        localSequence: 1,
        shopSessionId: sessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          openingId: randomUUID(),
          lines: [{ lineId: randomUUID(), productId, quantityThousandths: '0' }],
        },
      },
    });
    assert.equal(opening.code, 'opening_recorded');

    const db = new ShopLocalDatabase(`pull-rebase-integration-${randomUUID()}`);
    await db.open();
    const pullSource = createSupabaseWorkerPullSource(workerClient as never);
    const ownerPullSource = createSupabaseWorkerPullSource(ownerClient as never);
    const deviceId = randomUUID();
    await rpc(worker.token, 'register_device_actor', { p_shop_id: shopId, p_device_id: deviceId });
    // Sprint 11.6: a pull requires a durable authenticated identity plus an active account binding.
    // Each pull below first installs the identity of the principal that owns the pull source.
    const bindLocalIdentity = (user: { id: string }) =>
      setTestAuthority(
        db,
        shopId,
        user.id,
        deviceId,
        membershipIds.get(user.id) ?? user.id,
        'active',
        user.id === owner.id ? 'owner' : 'worker',
      );
    await bindLocalIdentity(worker);
    const initial = await refreshAndRebase(db, pullSource, shopId);
    console.log('pull/rebase integration: base loaded');
    assert.equal(initial.inventory.quantitiesThousandths[productId] ?? '0', '0');
    assert.equal(initial.cash.projectedCurrentCashCents, '10000');
    await bindLocalIdentity(owner);
    assert.equal((await refreshAndRebase(db, ownerPullSource, shopId)).snapshot.shopId, shopId);
    await bindLocalIdentity(worker);
    assert.equal(
      (await refreshAndRebase(db, pullSource, shopId)).cash.projectedCurrentCashCents,
      '10000',
    );
    const outsider = await makeUser('outsider');
    const outsiderClient = clientForUser(outsider, 'outsider');
    await assert.rejects(
      refreshAndRebase(db, createSupabaseWorkerPullSource(outsiderClient), shopId),
      { code: 'authorization_denied' },
    );
    assert.equal((await loadWorkerSnapshot(db, shopId))?.cash.expectedCents, '10000');

    let sequence = 0;
    function envelope(
      type: 'sale.create' | 'expense.record',
      operationId: string,
      payload: unknown,
    ) {
      return {
        envelopeVersion: 1 as const,
        operationId,
        operationType: type,
        payloadVersion: 2,
        shopId,
        actorId: worker.id,
        deviceId,
        localSequence: ++sequence,
        shopSessionId: sessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg' as const,
        dependencyIds: [],
        payload,
      };
    }
    function sale(method: 'cash' | 'card' = 'cash') {
      return {
        saleId: randomUUID(),
        lines: [
          {
            lineId: randomUUID(),
            productId,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId,
            expectedLineTotalCents: '500',
          },
        ],
        payments: [
          {
            paymentId: randomUUID(),
            method,
            amountCents: '500',
            ...(method === 'card' ? { terminalApproved: true } : {}),
          },
        ],
      };
    }
    async function queue(type: 'sale.create' | 'expense.record', payload: unknown) {
      const op = envelope(type, randomUUID(), payload);
      await enqueueOperation(db, {
        ...op,
        // Sprint 11.3: expense.record v2 carries the real current membership provenance.
        membershipId: membershipIds.get(worker.id)!,
        ...(type === 'sale.create'
          ? { catalogueProductKinds: { [productId]: 'physical' as const } }
          : {}),
      } as Parameters<typeof enqueueOperation>[1]);
      const stored = await db.outbox
        .where('[shopId+operationId]')
        .equals([shopId, op.operationId])
        .first();
      assert.ok(stored);
      return stored;
    }
    async function serverResult(op: {
      operationType: string;
      operationId: string;
      actorId: string;
      shopId: string;
      payloadVersion: number;
      payload: unknown;
      envelopeVersion: 1;
      deviceId: string;
      localSequence: number;
      shopSessionId: string;
      clientCreatedAt: string;
      timezone: 'Africa/Johannesburg';
      dependencyIds: string[];
    }) {
      const rpcName = op.operationType === 'sale.create' ? 'create_sale' : 'expense_record';
      const response = await rpc<{
        state: string;
        code: string;
        operationId: string;
        payloadHash: string;
        receivedAt: string;
        processedAt: string;
        metadata: { entity_refs?: Array<{ type: string; id: string }> };
        replayed: boolean;
      }>(worker.token, rpcName, { p_envelope: canonicalEnvelope(op) });
      assert.equal(response.operationId, op.operationId);
      await persistClaimedResultForTest(db, shopId, worker.id, op.operationId, {
        kind: 'result',
        ...response,
      });
      return response;
    }
    function canonicalEnvelope(op: {
      envelopeVersion: 1;
      operationId: string;
      operationType: string;
      payloadVersion: number;
      shopId: string;
      actorId: string;
      deviceId: string;
      localSequence: number;
      shopSessionId: string;
      clientCreatedAt: string;
      timezone: 'Africa/Johannesburg';
      dependencyIds: string[];
      payload: unknown;
      actorMembershipId?: string;
    }) {
      return {
        ...(op.operationType === 'expense.record' && op.actorMembershipId
          ? { actorMembershipId: op.actorMembershipId }
          : {}),
        envelopeVersion: op.envelopeVersion,
        operationId: op.operationId,
        operationType: op.operationType,
        payloadVersion: op.payloadVersion,
        shopId: op.shopId,
        actorId: op.actorId,
        deviceId: op.deviceId,
        localSequence: op.localSequence,
        shopSessionId: op.shopSessionId,
        clientCreatedAt: op.clientCreatedAt,
        timezone: op.timezone,
        dependencyIds: op.dependencyIds,
        payload: op.payload,
      };
    }

    // B/C/D/E/F: queue, accept, deliberately omit movement proof once, then observe it.
    const cashSale = await queue('sale.create', sale());
    const queued = await refreshAndRebase(db, pullSource, shopId);
    console.log('pull/rebase integration: cash sale queued');
    assert.equal(queued.inventory.quantitiesThousandths[productId], '-1000');
    assert.equal(queued.cash.projectedCurrentCashCents, '10500');
    assert.equal((await serverResult(cashSale)).state, 'accepted');
    console.log('pull/rebase integration: cash sale accepted');
    // Server acceptance and the RPC pull are real; this wrapper deliberately omits movement
    // proof once to exercise the accepted-unobserved client projection branch.
    const omitSaleMovement = {
      contractVersion: 2 as const,
      readSnapshot: async (
        id: string,
        sessions: readonly string[],
        operations: readonly string[],
        products: readonly string[],
      ) => {
        const { data, error } = await workerClient.rpc('worker_sync_snapshot_v2', {
          p_shop_id: id,
          p_relevant_session_ids: [...sessions],
          p_relevant_operation_ids: [...operations],
          p_relevant_product_ids: [...products],
        });
        if (error) throw error;
        const value = data as {
          inventory: { movements: unknown[] };
          cash: { movements: unknown[] };
        };
        return {
          ...value,
          inventory: { ...value.inventory, movements: [] },
          cash: { ...value.cash, movements: [] },
        };
      },
    };
    const acceptedUnobserved = await refreshAndRebase(db, omitSaleMovement, shopId);
    assert.equal(acceptedUnobserved.inventory.quantitiesThousandths[productId], '-2000');
    assert.equal(acceptedUnobserved.cash.projectedCurrentCashCents, '11000');
    const observedSale = await refreshAndRebase(db, pullSource, shopId);
    console.log('pull/rebase integration: accepted sale movement observed');
    assert.equal(observedSale.inventory.quantitiesThousandths[productId], '-1000');
    assert.equal(observedSale.cash.projectedCurrentCashCents, '10500');

    const rejectedPayload = { ...sale(), saleId: (cashSale.payload as { saleId: string }).saleId };
    const rejectedSale = await queue('sale.create', rejectedPayload);
    const rejectedResult = await serverResult(rejectedSale);
    assert.deepEqual([rejectedResult.state, rejectedResult.code], ['rejected', 'sale_id_conflict']);
    const rejectedProjection = await refreshAndRebase(db, pullSource, shopId);
    assert.equal(rejectedProjection.inventory.quantitiesThousandths[productId], '-2000');
    assert.equal(rejectedProjection.cash.projectedCurrentCashCents, '11000');
    assert.ok(
      rejectedProjection.inventory.unresolvedOperationIds.includes(rejectedSale.operationId),
    );

    // H: card sale has inventory effect and no cash effect.
    const cardSale = await queue('sale.create', sale('card'));
    assert.equal(
      (await refreshAndRebase(db, pullSource, shopId)).cash.projectedCurrentCashCents,
      '11000',
    );
    assert.equal((await serverResult(cardSale)).state, 'accepted');
    const cardObserved = await refreshAndRebase(db, pullSource, shopId);
    assert.equal(cardObserved.inventory.quantitiesThousandths[productId], '-3000');
    assert.equal(cardObserved.cash.projectedCurrentCashCents, '11000');

    // I: till expense changes cash only.
    const expense = await queue('expense.record', {
      expenseId: randomUUID(),
      categoryCode: 'supplies',
      description: 'Supplies',
      amountCents: '125',
      paymentSource: 'till_cash',
    });
    const expenseQueued = await refreshAndRebase(db, pullSource, shopId);
    assert.equal(expenseQueued.inventory.quantitiesThousandths[productId], '-3000');
    assert.equal(expenseQueued.cash.projectedCurrentCashCents, '10875');
    assert.equal((await serverResult(expense)).state, 'accepted');
    const expenseObserved = await refreshAndRebase(db, pullSource, shopId);
    console.log('pull/rebase integration: card and expense observed');
    assert.equal(expenseObserved.inventory.quantitiesThousandths[productId], '-3000');
    assert.equal(expenseObserved.cash.projectedCurrentCashCents, '10875');

    // Digital services are online-only: client enqueue rejects them, while the existing
    // online server sale path remains valid and creates no inventory movement.
    const digitalProductId = randomUUID();
    const digitalPriceId = randomUUID();
    await rpc(owner.token, 'create_product', {
      p_product_id: digitalProductId,
      p_shop_id: shopId,
      p_name: 'Flash airtime',
      p_kind: 'digital_service',
      p_unit_code: 'each',
      p_pricing_mode: 'fixed',
      p_price_id: digitalPriceId,
      p_price_cents: '500',
    });
    const digitalPayload = sale();
    digitalPayload.lines[0] = {
      ...digitalPayload.lines[0]!,
      productId: digitalProductId,
      priceId: digitalPriceId,
    };
    const digitalEnvelope = envelope('sale.create', randomUUID(), digitalPayload);
    await assert.rejects(
      enqueueOperation(db, {
        ...digitalEnvelope,
        catalogueProductKinds: { [digitalProductId]: 'digital_service' },
      }),
      /known physical catalogue products/u,
    );
    const onlineDigital = await rpc<{ state: string }>(worker.token, 'record_digital_sale', {
      p_envelope: canonicalEnvelope(digitalEnvelope),
    });
    assert.equal(onlineDigital.state, 'accepted');
    // This online-only operation still consumes the shared shop/device sequence.
    await db.deviceStates.update(`${shopId}:${deviceId}`, { nextLocalSequence: sequence + 1 });
    const digitalMoves = await admin(
      `/rest/v1/inventory_movements?shop_id=eq.${shopId}&operation_id=eq.${digitalEnvelope.operationId}&select=operation_id`,
      'GET',
      undefined,
    );
    assert.equal(digitalMoves.response.status, 200, digitalMoves.raw);
    assert.equal((digitalMoves.data as unknown[]).length, 0);
    await rpc(owner.token, 'set_product_active', {
      p_product_id: digitalProductId,
      p_is_active: false,
    });
    const inactivePull = await refreshAndRebase(db, pullSource, shopId);
    assert.equal(
      inactivePull.snapshot.catalogue.some((row) => row.productId === digitalProductId),
      false,
    );

    // CLOSING is not ACTIVE: the queued operation retains its original session and requires attention.
    const lateSale = await queue('sale.create', sale());
    const enabled = await admin('/rest/v1/rpc/enable_closing_regime_activation', 'POST', {
      p_capability_version: 'sync-pull-rebase-closing-v1',
      p_enabled_by: owner.id,
    });
    assert.equal(enabled.response.status, 200, enabled.raw);
    const activationBody = {
      p_shop_id: shopId,
      p_activated_by: owner.id,
    };
    let closingRegime = await admin(
      '/rest/v1/rpc/activate_stock_count_regime',
      'POST',
      activationBody,
    );
    if (closingRegime.data && (closingRegime.data as { code?: string }).code === '57014')
      closingRegime = await admin(
        '/rest/v1/rpc/activate_stock_count_regime',
        'POST',
        activationBody,
      );
    assert.equal(closingRegime.response.status, 200, closingRegime.raw);
    await rpc(owner.token, 'begin_shop_closing_v2', {
      p_session_id: sessionId,
      p_blind_contract: 3,
    });
    const countDeviceId = randomUUID();
    await rpc(worker.token, 'register_device_actor', {
      p_shop_id: shopId,
      p_device_id: countDeviceId,
    });
    const countScope = await rpc<{
      products: Array<{ productId: string; unitCode: string }>;
      blindContext: { closingAttemptSeq: number };
    }>(worker.token, 'list_count_scope', {
      p_shop_id: shopId,
      p_session_id: sessionId,
    });
    const stockCountId = randomUUID();
    const stockCount = await rpc<{ code: string }>(worker.token, 'stock_count_submit', {
      p_envelope: {
        envelopeVersion: 1,
        operationId: randomUUID(),
        operationType: 'stock.count_submit',
        payloadVersion: 1,
        shopId,
        actorId: worker.id,
        actorMembershipId: membershipIds.get(worker.id)!,
        deviceId: countDeviceId,
        localSequence: 1,
        shopSessionId: sessionId,
        clientCreatedAt: new Date().toISOString(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload: {
          countId: stockCountId,
          closingAttemptSeq: countScope.blindContext.closingAttemptSeq,
          blindContext: countScope.blindContext,
          localUnsyncedPhysicalCount: 1,
          lines: countScope.products.map((product) => ({
            productId: product.productId,
            unitCode: product.unitCode,
            entryMarker: 'zero_confirmed',
            countedQuantityThousandths: '0',
          })),
        },
      },
    });
    assert.equal(stockCount.code, 'stock_count_recorded');
    const blindContext = await rpc<Record<string, unknown>>(
      worker.token,
      'get_cash_count_context',
      {
        p_shop_id: shopId,
        p_session_id: sessionId,
      },
    );
    const cashCountEnvelope = {
      envelopeVersion: 1,
      operationId: randomUUID(),
      operationType: 'cash.count',
      payloadVersion: 2,
      shopId,
      actorId: worker.id,
      actorMembershipId: membershipIds.get(worker.id)!,
      deviceId: countDeviceId,
      localSequence: 2,
      shopSessionId: sessionId,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: {
        countId: randomUUID(),
        countedCents: '11375',
        blindContext,
        localPhysicalOperationAttestation: {
          queued: 1,
          leased: 0,
          awaitingDependencies: 0,
          needsAttention: 0,
          rejected: 0,
          localRecovery: 0,
        },
      },
    };
    const countResult = await rpc<{
      state: string;
      metadata: { entity_refs?: Array<{ type: string; id: string }> };
    }>(worker.token, 'cash_count', {
      p_envelope: cashCountEnvelope,
    });
    assert.equal(countResult.state, 'accepted');
    const countId = countResult.metadata.entity_refs?.find((ref) => ref.type === 'cash_count')?.id;
    assert.ok(countId, 'accepted closing count returns its canonical count ID');
    const closed = await rpc<{ state: string }>(owner.token, 'close_shop_session_v2', {
      p_session_id: sessionId,
      p_closing_attempt_seq: Number(blindContext.closingAttemptSeq),
      p_close_id: randomUUID(),
      p_blind_contract: { countId },
    });
    assert.equal(closed.state, 'closed');
    const lateResult = await rpc<{
      state: string;
      code: string;
      operationId: string;
      payloadHash: string;
      receivedAt: string;
      processedAt: string;
      metadata: object;
      replayed: boolean;
    }>(worker.token, 'create_sale', { p_envelope: canonicalEnvelope(lateSale) });
    assert.deepEqual(
      [lateResult.state, lateResult.code],
      ['needs_attention', 'session_not_active'],
    );
    await persistClaimedResultForTest(db, shopId, worker.id, lateSale.operationId, {
      kind: 'result',
      ...lateResult,
    });
    const sessionAttention = await refreshAndRebase(db, pullSource, shopId);
    console.log('pull/rebase integration: closed session Needs Attention');
    assert.equal(sessionAttention.inventory.quantitiesThousandths[productId], '-4000');
    assert.equal(sessionAttention.cash.projectedCurrentCashCents, null);
    assert.equal(sessionAttention.cash.currentCashOverlayCents, '0');
    assert.equal(sessionAttention.cash.historicalUnresolvedCashCents, '1000');

    // Revoked actor: its already-enrolled device preserves an exact Needs Attention result with no movement.
    const revokedSale = await queue('sale.create', sale());
    const revoked = await admin(
      `/rest/v1/shop_memberships?shop_id=eq.${shopId}&user_id=eq.${worker.id}&revoked_at=is.null`,
      'PATCH',
      { revoked_at: new Date().toISOString() },
    );
    assert.equal(revoked.response.status, 200, revoked.raw);
    const revokedResult = await serverResult(revokedSale);
    console.log('pull/rebase integration: revoked actor Needs Attention');
    assert.deepEqual(
      [revokedResult.state, revokedResult.code],
      ['needs_attention', 'actor_membership_revoked'],
    );
    await bindLocalIdentity(owner);
    const unresolved = await refreshAndRebase(db, ownerPullSource, shopId);
    assert.equal(unresolved.inventory.quantitiesThousandths[productId], '-5000');
    assert.equal(unresolved.cash.projectedCurrentCashCents, null);
    assert.equal(unresolved.cash.currentCashOverlayCents, '0');
    assert.equal(unresolved.cash.historicalUnresolvedCashCents, '1500');
    assert.deepEqual(
      (await refreshAndRebase(db, ownerPullSource, shopId)).inventory,
      unresolved.inventory,
    );

    assert.equal(
      (
        await http(
          `/rest/v1/inventory_movement_view?shop_id=eq.${shopId}&operation_id=in.(${revokedSale.operationId},${lateSale.operationId})&select=id`,
          { token: owner.token },
        )
      ).data instanceof Array,
      true,
    );
    assert.equal((await db.snapshots.toArray()).length, 1);
    db.close();
    await db.delete();
    console.log(
      'pull/rebase integration passed: scoped base, queued effects, accepted movement proof, card, expense, revoked and closed-session Needs Attention, repeat rebase',
    );
  }, 120_000);
});
