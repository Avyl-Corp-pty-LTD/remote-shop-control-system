import 'fake-indexeddb/auto';
import { createClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enqueueOperation as persistEnqueueOperation } from '../data/local/outbox-repository';
import type { EnqueueInput } from '../data/local/outbox-repository';
import { ShopLocalDatabase } from '../data/local/database';
import {
  enqueueAuthorizedTestOperation,
  persistClaimedResultForTest,
  seedInitializedPhysicalStockForTest,
} from '../test/support/enqueue';
import type { WorkerPullSource } from '../data/remote/sync-pull';
import {
  createSupabaseWorkerPullSource,
  WORKER_PULL_AUTH_TIMEOUT_MS,
  WORKER_PULL_REQUEST_TIMEOUT_MS,
} from '../data/remote/sync-pull';
import type { Database } from '../data/remote/database.types';
import {
  beginDurableLogout,
  beginExplicitSignIn,
  completeDurableLogout,
  completeExplicitSignIn,
  readAuthContext,
  setCurrentAuthContext,
} from '../data/local/auth-context';
import { loadWorkerSnapshot, refreshAndRebase } from './projection-coordinator';
import { toSanitizedProjectionInput } from './projection-input-repository';

/**
 * A physical sale is admitted only under a version 2 projection that marks its products initialized.
 * The projection is seeded for the admission and removed afterwards when this helper created it, so
 * each test's own refresh starts from the state it arranges.
 */
const enqueueOperation = async (
  database: ShopLocalDatabase,
  input: Omit<EnqueueInput, 'authorization'> | EnqueueInput,
  now?: string,
) => {
  const lines =
    input.operationType === 'sale.create'
      ? ((input.payload as { lines?: { productId: string }[] }).lines ?? [])
      : [];
  const created = await seedInitializedPhysicalStockForTest(
    database,
    input.shopId,
    lines.map((line) => line.productId),
    now ?? instant,
  );
  const result = await enqueueAuthorizedTestOperation(
    persistEnqueueOperation,
    database,
    input,
    now,
  );
  if (created) await database.snapshots.delete(`${input.shopId}:worker_projection`);
  return result;
};

const shop = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c1';
const actor = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c2';
const session = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c3';
const product = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c4';
const operation = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c5';
const device = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c7';
const instant = '2026-10-09T08:00:00.000Z';

function source(inventoryIds: string[] = []): WorkerPullSource {
  return {
    contractVersion: 2,
    catalogue: async () => [
      {
        product_id: product,
        shop_id: shop,
        name: 'Test product',
        kind: 'physical',
        unit_code: 'each',
        unit_max_decimals: 0,
        pricing_mode: 'fixed',
        is_active: true,
        price_id: product,
        price_cents: '500',
        price_effective_from: instant,
        updated_at: instant,
      },
    ],
    sessions: async () => [
      {
        id: session,
        shop_id: shop,
        state: 'active',
        business_date: '2026-10-09',
        opened_at: instant,
        created_at: instant,
      },
    ],
    inventory: async () => ({
      balances: [
        {
          product_id: product,
          shop_id: shop,
          expected_quantity_thousandths: '500',
          is_active: true,
          is_sellable: true,
          unit_code: 'each',
        },
      ],
      movements: inventoryIds.map((operation_id) => ({ shop_id: shop, operation_id })),
      initialization: [
        {
          productId: product,
          isInitialized: true,
          isActive: true,
          isSellable: true,
          expectedQuantityThousandths: '500',
          lowStockThresholdThousandths: null,
          thresholdVersion: null,
          inTransitThousandths: '0',
          state: 'in_stock',
        },
      ],
    }),
    cash: async () => ({
      position: {
        shop_id: shop,
        shop_session_id: session,
        state: 'active',
        expected_cash_cents: '1000',
        basis_cents: '1000',
        movement_net_cents: '0',
      },
      movements: [],
    }),
  };
}

function pullTestClient(userId: string) {
  const accessToken = `e30.eyJzdWIiOiI${userId.replace(/-/gu, '')}In0.signature`;
  const storageKey = `avyl-pull-auth-${userId}-${crypto.randomUUID()}`;
  const storedSession = JSON.stringify({
    access_token: accessToken,
    token_type: 'bearer',
    expires_in: 3_600,
    expires_at: Math.floor(Date.now() / 1000) + 3_600,
    refresh_token: 'pull-test-refresh-token',
    user: { id: userId, aud: 'authenticated', role: 'authenticated' },
  });
  const storage = {
    getItem: async (key: string) => (key === storageKey ? storedSession : null),
    setItem: async () => undefined,
    removeItem: async () => undefined,
  };
  return {
    accessToken,
    client: createClient<Database>('https://m2-test.supabase.co', 'm2-public-key', {
      auth: {
        storage,
        storageKey,
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    }),
  };
}

function instrumentPullAuth(client: ReturnType<typeof pullTestClient>['client'], events: string[]) {
  const getSession = client.auth.getSession.bind(client.auth);
  const refreshSession = client.auth.refreshSession.bind(client.auth);
  const getSessionSpy = vi.spyOn(client.auth, 'getSession').mockImplementation(async () => {
    events.push('auth_resolve_start');
    const result = await getSession();
    events.push('auth_resolve_complete');
    return result;
  });
  const refreshSessionSpy = vi
    .spyOn(client.auth, 'refreshSession')
    .mockImplementation(async (...args) => {
      events.push('refreshSession');
      return refreshSession(...args);
    });
  return { getSessionSpy, refreshSessionSpy };
}

describe('projection refresh coordinator', () => {
  const databases: ShopLocalDatabase[] = [];
  const createDb = async () => {
    const db = new ShopLocalDatabase(`projection-test-${crypto.randomUUID()}`);
    databases.push(db);
    await db.open();
    await setCurrentAuthContext(db, actor, instant);
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: actor,
      shopId: shop,
      membershipId: actor,
      role: 'worker',
      deviceId: device,
      enrollment: 'enrolled',
      verifiedAt: instant,
      status: 'active',
      statusAt: instant,
    });
    return db;
  };
  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        await db.delete();
      }),
    );
  });

  it('settles a pending physical sale under the version 2 contract by its movement operation ID, never twice', async () => {
    const db = await createDb();
    await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    // Server balance 500 has not yet absorbed the pending 1000 sale: the local projection is -500.
    const pending = await refreshAndRebase(db, source(), shop, instant);
    expect(pending.inventory.quantitiesThousandths[product]).toBe('-500');
    expect((await db.snapshots.get(`${shop}:worker_projection`))?.contractVersion).toBe(2);
    // Once the server reports the sale's movement, the balance already reflects it: no second subtraction.
    const settled = await refreshAndRebase(db, source([operation]), shop, instant);
    expect(settled.inventory.quantitiesThousandths[product]).toBe('500');
    expect((await db.snapshots.get(`${shop}:worker_projection`))?.contractVersion).toBe(2);
  });

  it('skips and alarms on an out-of-scope observation while merging valid batch observations', async () => {
    const db = await createDb();
    await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    const outsideOperation = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c8';
    const validOutboxRow = await db.outbox.get(`${shop}:${operation}`);
    expect(validOutboxRow).toBeDefined();
    await db.outbox.put({
      ...validOutboxRow!,
      id: `${shop}:${outsideOperation}`,
      operationId: outsideOperation,
      deviceId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93ca',
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const pullSource: WorkerPullSource = {
      ...source(),
      resolveAuthorization: async () => ({ actorId: actor, accessToken: 'test-access-token' }),
      readResolutionObservations: async () => [
        {
          operationId: outsideOperation,
          subjectKind: 'operation',
          subjectId: outsideOperation,
          recordId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93cb',
          tier: 'verified',
          resolutionSeq: 1,
          classifierVersion: 'rcss.resolution.exposure.v1',
          verifiedDomains: ['inventory'],
          verifiedProducts: [product],
        },
        {
          operationId: operation,
          subjectKind: 'operation',
          subjectId: operation,
          recordId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93cc',
          tier: 'verified',
          resolutionSeq: 1,
          classifierVersion: 'rcss.resolution.exposure.v1',
          verifiedDomains: ['inventory'],
          verifiedProducts: [product],
        },
      ],
    };
    await refreshAndRebase(db, pullSource, shop, instant);
    expect(
      (await db.outbox.get(`${shop}:${operation}`))?.resolutionObservations?.[
        `operation:${operation}`
      ]?.recordId,
    ).toBe('4f2ecaa2-90f0-4b77-9f4a-857102ae93cc');
    expect(
      (await db.outbox.get(`${shop}:${outsideOperation}`))?.resolutionObservations,
    ).toBeUndefined();
    expect(warn).toHaveBeenCalledWith('resolution_observation_ignored', {
      operationId: outsideOperation,
      subjectKey: `operation:${outsideOperation}`,
      code: 'resolution_observation_out_of_scope',
    });
    warn.mockRestore();
  });

  it('replaces one shop snapshot atomically and rebases current outbox each time', async () => {
    const db = await createDb();
    await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    const first = await refreshAndRebase(db, source(), shop, instant);
    expect(first.inventory.quantitiesThousandths[product]).toBe('-500');
    expect(first.cash.projectedCurrentCashCents).toBe('1500');
    const second = await refreshAndRebase(db, source(), shop, instant);
    expect(second).toEqual(first);
    expect(await db.snapshots.count()).toBe(1);
    expect(await loadWorkerSnapshot(db, shop)).toEqual(first.snapshot);
  });

  it('records freshness only after the canonical Worker pull and local rebase commit', async () => {
    const db = await createDb();
    await db.deviceStates.put({
      id: `${shop}:${device}`,
      shopId: shop,
      deviceId: device,
      nextLocalSequence: 1,
      nextSyncPass: 1,
      createdAt: instant,
    });
    const events: string[] = [];
    const pullSource: WorkerPullSource = {
      ...source(),
      resolveAuthorization: async () => ({ actorId: actor, accessToken: 'worker-token' }),
      recordCheckIn: vi.fn(async (input) => {
        events.push('check_in');
        expect(await db.syncMetadata.get(`pull_committed:${shop}`)).toMatchObject({ value: 1 });
        expect(await db.snapshots.get(`${shop}:worker_projection`)).toBeDefined();
        expect(input).toMatchObject({
          shopId: shop,
          deviceId: device,
          passSeq: 1,
          checkInId: expect.any(String),
          pendingCount: 0,
          authorization: { actorId: actor, accessToken: 'worker-token' },
        });
      }),
    };

    await refreshAndRebase(db, pullSource, shop, instant);
    expect(pullSource.recordCheckIn).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['check_in']);
    expect((await db.deviceStates.get(`${shop}:${device}`))?.nextSyncPass).toBe(2);
  });

  it('does not emit a Worker freshness event for an Owner binding', async () => {
    const db = await createDb();
    await db.accountBindings.update('current', { role: 'owner' });
    const pullSource: WorkerPullSource = {
      ...source(),
      resolveAuthorization: async () => ({ actorId: actor, accessToken: 'owner-token' }),
      recordCheckIn: vi.fn(),
    };
    await refreshAndRebase(db, pullSource, shop, instant);
    expect(pullSource.recordCheckIn).not.toHaveBeenCalled();
  });

  it('loads the canonical catalogue from the startup pull before any catalogue page is mounted', async () => {
    const db = await createDb();
    expect(await db.catalogueProducts.get(product)).toBeUndefined();

    const pulled = await refreshAndRebase(db, source(), shop, instant);
    expect(pulled.snapshot.catalogue).toHaveLength(1);
    expect(await db.catalogueProducts.get(product)).toMatchObject({
      id: product,
      shopId: shop,
      kind: 'physical',
      isActive: true,
      priceCents: '500',
      fetchedAt: instant,
    });

    const saved = await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: product,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
      },
      instant,
    );
    expect(saved.deliveryState).toBe('QUEUED');
  });

  it('resolves real Supabase auth before the pull lease and sends the snapshot with that user token', async () => {
    const db = await createDb();
    const auth = await setCurrentAuthContext(db, actor, instant);
    const { client, accessToken } = pullTestClient(actor);
    const events: string[] = [];
    const { getSessionSpy, refreshSessionSpy } = instrumentPullAuth(client, events);
    const rawSnapshot = {
      shop_id: shop,
      snapshot_version: 2,
      catalogue: [],
      projection_product_references: [],
      sessions: [],
      inventory: { balances: [], movements: [], initialization: [] },
      cash: { position: null, movements: [] },
    };
    const pullSource = createSupabaseWorkerPullSource(client, async (input, init) => {
      const lease = await db.syncMetadata.get(`pull_lease:${shop}`);
      expect(lease?.value).toMatchObject({ owner: expect.any(String), attempt: 1 });
      events.push('pull_lease_acquired');
      events.push('snapshot_rpc_start');
      expect(String(input)).toBe('https://m2-test.supabase.co/rest/v1/rpc/worker_sync_snapshot_v2');
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('apikey')).toBe('m2-public-key');
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${accessToken}`);
      expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
      expect(new Headers(init?.headers).get('Content-Profile')).toBe('public');
      expect(JSON.parse(String(init?.body))).toEqual({
        p_shop_id: shop,
        p_relevant_session_ids: [],
        p_relevant_operation_ids: [],
        p_relevant_product_ids: [],
      });
      expect(getSessionSpy).toHaveBeenCalledTimes(1);
      expect(refreshSessionSpy).not.toHaveBeenCalled();
      events.push('snapshot_rpc_end');
      return new Response(JSON.stringify(rawSnapshot), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const result = await refreshAndRebase(db, pullSource, shop, instant, {
      userId: actor,
      generation: auth.generation,
    });
    events.push('snapshot_commit');
    events.push('pull_attempt_complete');
    expect(result.snapshot.shopId).toBe(shop);
    expect(events.indexOf('auth_resolve_complete')).toBeLessThan(
      events.indexOf('pull_lease_acquired'),
    );
    expect(events.indexOf('pull_lease_acquired')).toBeLessThan(
      events.indexOf('snapshot_rpc_start'),
    );
    expect(events.indexOf('snapshot_rpc_start')).toBeLessThan(events.indexOf('snapshot_rpc_end'));
    expect(events.indexOf('snapshot_rpc_end')).toBeLessThan(events.indexOf('snapshot_commit'));
    expect(getSessionSpy).toHaveBeenCalledTimes(1);
    expect(refreshSessionSpy).not.toHaveBeenCalled();
    expect(JSON.stringify(await db.syncMetadata.toArray())).not.toContain(accessToken);
    expect(JSON.stringify(result.snapshot)).not.toContain(accessToken);
  });

  it(
    'times out real Supabase auth before acquiring the pull lease or dispatching a request',
    async () => {
      const db = await createDb();
      const auth = await setCurrentAuthContext(db, actor, instant);
      const { client } = pullTestClient(actor);
      const getSession = vi
        .spyOn(client.auth, 'getSession')
        .mockImplementation(
          () => new Promise<Awaited<ReturnType<typeof client.auth.getSession>>>(() => {}),
        );
      const fetchRequest = vi.fn(async () => {
        throw new Error('Snapshot transport must not start after auth timeout.');
      }) as unknown as typeof fetch;
      await expect(
        refreshAndRebase(db, createSupabaseWorkerPullSource(client, fetchRequest), shop, instant, {
          userId: actor,
          generation: auth.generation,
        }),
      ).rejects.toMatchObject({ code: 'auth_unavailable' });
      expect(getSession).toHaveBeenCalledTimes(1);
      expect(fetchRequest).not.toHaveBeenCalled();
      expect(await db.syncMetadata.get(`pull_lease:${shop}`)).toBeUndefined();
    },
    WORKER_PULL_AUTH_TIMEOUT_MS + 5_000,
  );

  it(
    'aborts the actual pull fetch at 20 seconds and releases the fenced lease without refreshing auth',
    async () => {
      const db = await createDb();
      const auth = await setCurrentAuthContext(db, actor, instant);
      const { client } = pullTestClient(actor);
      const events: string[] = [];
      const { getSessionSpy, refreshSessionSpy } = instrumentPullAuth(client, events);
      let enteredFetch!: () => void;
      const fetchEntered = new Promise<void>((resolve) => (enteredFetch = resolve));
      const fetchRequest: typeof fetch = async (_input, init) => {
        expect(await db.syncMetadata.get(`pull_lease:${shop}`)).toMatchObject({
          value: { owner: expect.any(String), attempt: 1 },
        });
        events.push('snapshot_rpc_start');
        enteredFetch();
        return await new Promise<Response>((_resolve, reject) => {
          const abort = () => reject(new DOMException('The request was aborted.', 'AbortError'));
          init?.signal?.addEventListener('abort', abort, { once: true });
          if (init?.signal?.aborted) abort();
        });
      };
      const pending = refreshAndRebase(
        db,
        createSupabaseWorkerPullSource(client, fetchRequest),
        shop,
        instant,
        { userId: actor, generation: auth.generation },
      );
      await fetchEntered;
      await expect(pending).rejects.toMatchObject({ code: 'request_timeout' });
      events.push('pull_attempt_complete');
      expect(getSessionSpy).toHaveBeenCalledTimes(1);
      expect(refreshSessionSpy).not.toHaveBeenCalled();
      expect(events).toContain('snapshot_rpc_start');
      expect(await db.syncMetadata.get(`pull_lease:${shop}`)).toBeUndefined();
    },
    WORKER_PULL_REQUEST_TIMEOUT_MS + 5_000,
  );

  it('ends a real direct pull 401 attempt before later auth re-verification', async () => {
    const db = await createDb();
    const auth = await setCurrentAuthContext(db, actor, instant);
    const { client, accessToken } = pullTestClient(actor);
    const events: string[] = [];
    const { getSessionSpy, refreshSessionSpy } = instrumentPullAuth(client, events);
    const pullSource = createSupabaseWorkerPullSource(client, async (_input, init) => {
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${accessToken}`);
      expect(await db.syncMetadata.get(`pull_lease:${shop}`)).toBeDefined();
      expect(getSessionSpy).toHaveBeenCalledTimes(1);
      expect(refreshSessionSpy).not.toHaveBeenCalled();
      events.push('snapshot_rpc_start');
      events.push('snapshot_rpc_end');
      return new Response(
        JSON.stringify({
          code: 'PGRST301',
          message: 'JWT expired',
          details: 'The JWT is expired.',
          hint: '',
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );
    });
    await expect(
      refreshAndRebase(db, pullSource, shop, instant, {
        userId: actor,
        generation: auth.generation,
      }),
    ).rejects.toMatchObject({ code: 'authorization_denied', status: 401, remoteCode: 'PGRST301' });
    events.push('pull_attempt_complete');
    expect(await db.syncMetadata.get(`pull_lease:${shop}`)).toBeUndefined();
    expect(getSessionSpy).toHaveBeenCalledTimes(1);
    expect(refreshSessionSpy).not.toHaveBeenCalled();
    await client.auth.getSession();
    events.push('auth_reverification_after_attempt');
    expect(events.indexOf('pull_attempt_complete')).toBeLessThan(
      events.indexOf('auth_reverification_after_attempt'),
    );
    expect(getSessionSpy).toHaveBeenCalledTimes(2);
  });

  it('coalesces two real-client first pulls through one durable lease and one HTTP snapshot request', async () => {
    const firstDb = await createDb();
    const secondDb = new ShopLocalDatabase(firstDb.name);
    databases.push(secondDb);
    await secondDb.open();
    const auth = await setCurrentAuthContext(firstDb, actor, instant);
    const { client } = pullTestClient(actor);
    let enterFetch!: () => void;
    let finishFetch!: (response: Response) => void;
    const fetchEntered = new Promise<void>((resolve) => (enterFetch = resolve));
    const fetchGate = new Promise<Response>((resolve) => (finishFetch = resolve));
    let remoteReads = 0;
    const fetchRequest: typeof fetch = async (_input, init) => {
      remoteReads++;
      expect(await firstDb.syncMetadata.get(`pull_lease:${shop}`)).toBeDefined();
      expect(init?.signal).toBeDefined();
      enterFetch();
      return fetchGate;
    };
    const firstPull = refreshAndRebase(
      firstDb,
      createSupabaseWorkerPullSource(client, fetchRequest),
      shop,
      instant,
      { userId: actor, generation: auth.generation },
    );
    await fetchEntered;
    await expect(
      refreshAndRebase(
        secondDb,
        createSupabaseWorkerPullSource(client, fetchRequest),
        shop,
        instant,
        { userId: actor, generation: auth.generation },
      ),
    ).rejects.toMatchObject({ code: 'coordinated_elsewhere' });
    expect(remoteReads).toBe(1);
    finishFetch(
      new Response(
        JSON.stringify({
          shop_id: shop,
          snapshot_version: 2,
          catalogue: [],
          projection_product_references: [],
          sessions: [],
          inventory: { balances: [], movements: [], initialization: [] },
          cash: { position: null, movements: [] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await firstPull;
    expect(remoteReads).toBe(1);
    expect(await loadWorkerSnapshot(secondDb, shop)).toMatchObject({ shopId: shop });
  });

  it('fences a reclaimed pull so a late old ACTIVE session cannot overwrite the newer CLOSED snapshot', async () => {
    const firstDb = await createDb();
    const secondDb = new ShopLocalDatabase(firstDb.name);
    databases.push(secondDb);
    await secondDb.open();
    let notifyStarted!: () => void;
    let finishOlder!: (rows: unknown[]) => void;
    const olderStarted = new Promise<void>((resolve) => (notifyStarted = resolve));
    const olderSessions = new Promise<unknown[]>((resolve) => (finishOlder = resolve));
    const activeSession = {
      id: session,
      shop_id: shop,
      state: 'active',
      business_date: '2026-10-09',
      opened_at: instant,
      created_at: instant,
    };
    const oldSource: WorkerPullSource = {
      ...source(),
      sessions: async () => {
        notifyStarted();
        return olderSessions;
      },
    };
    const newerSource: WorkerPullSource = {
      catalogue: async () => [],
      sessions: async () => [],
      inventory: async () => ({ balances: [], movements: [] }),
      cash: async () => ({ position: null, movements: [] }),
    };

    let leaseNow = Date.parse(instant);
    const olderPull = refreshAndRebase(firstDb, oldSource, shop, instant, undefined, {
      now: () => leaseNow,
      leaseMs: 30_000,
      owner: '4f2ecaa2-90f0-4b77-9f4a-857102ae93c6',
    });
    await olderStarted;
    let newerRemoteReads = 0;
    const countedNewerSource = {
      ...newerSource,
      sessions: async (...args: Parameters<NonNullable<WorkerPullSource['sessions']>>) => {
        newerRemoteReads++;
        return newerSource.sessions!(...args);
      },
    } satisfies WorkerPullSource;
    await expect(
      refreshAndRebase(secondDb, countedNewerSource, shop, '2026-10-09T08:01:00.000Z', undefined, {
        now: () => leaseNow,
        leaseMs: 30_000,
        owner: '4f2ecaa2-90f0-4b77-9f4a-857102ae93c7',
      }),
    ).rejects.toMatchObject({ code: 'coordinated_elsewhere' });
    expect(newerRemoteReads).toBe(0);
    leaseNow += 30_001;
    await refreshAndRebase(
      secondDb,
      countedNewerSource,
      shop,
      '2026-10-09T08:01:00.000Z',
      undefined,
      {
        now: () => leaseNow,
        leaseMs: 30_000,
        owner: '4f2ecaa2-90f0-4b77-9f4a-857102ae93c7',
      },
    );
    expect(newerRemoteReads).toBe(1);
    finishOlder([activeSession]);
    await expect(olderPull).rejects.toMatchObject({ code: 'stale_pull_attempt' });
    expect(await loadWorkerSnapshot(firstDb, shop)).toMatchObject({ sessions: [] });
    expect(await firstDb.sessions.get(session)).toBeUndefined();
  });

  it('does not commit an Owner pull that returns after the durable identity generation changes', async () => {
    const db = await createDb();
    await db.accountBindings.update('current', { role: 'owner' });
    const auth = await readAuthContext(db);
    expect(auth.kind).toBe('valid');
    if (auth.kind !== 'valid') throw new Error('Test identity was not initialized.');
    let notifyStarted!: () => void;
    let finishPull!: (rows: unknown[]) => void;
    const pullStarted = new Promise<void>((resolve) => (notifyStarted = resolve));
    const heldSessions = new Promise<unknown[]>((resolve) => (finishPull = resolve));
    const delayedSource: WorkerPullSource = {
      ...source(),
      sessions: async () => {
        notifyStarted();
        return heldSessions;
      },
    };
    let projectionPublications = 0;
    const onProjectionChanged = () => projectionPublications++;
    window.addEventListener('avyl:projection-changed', onProjectionChanged);
    const pending = refreshAndRebase(
      db,
      delayedSource,
      shop,
      instant,
      { userId: actor, generation: auth.context.generation },
      { owner: 'owner-pull-generation-race' },
    );
    await pullStarted;

    await beginDurableLogout(db, instant);
    await completeDurableLogout(db);
    const attemptId = crypto.randomUUID();
    await beginExplicitSignIn(db, attemptId, instant);
    const nextActor = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c8';
    await completeExplicitSignIn(db, attemptId, nextActor, instant);
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: nextActor,
      shopId: shop,
      membershipId: nextActor,
      role: 'worker',
      deviceId: device,
      enrollment: 'enrolled',
      verifiedAt: instant,
      status: 'active',
      statusAt: instant,
    });
    finishPull([]);

    await expect(pending).rejects.toMatchObject({ code: 'authorization_denied' });
    expect(await db.snapshots.get(`${shop}:worker_projection`)).toBeUndefined();
    expect(await loadWorkerSnapshot(db, shop)).toBeNull();
    expect(projectionPublications).toBe(0);
    window.removeEventListener('avyl:projection-changed', onProjectionChanged);
  });

  it('captures foreign physical effects one row at a time and returns no private payload fields', async () => {
    const db = await createDb();
    const privateDescription = 'Other: deliver after closing';
    await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'expense.record',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          expenseId: actor,
          categoryCode: 'other',
          description: privateDescription,
          amountCents: '250',
          paymentSource: 'till_cash',
        },
      },
      instant,
    );
    const fullArrayRead = vi
      .spyOn(db.outbox, 'toArray')
      .mockRejectedValue(new Error('projection must not aggregate raw actor payload rows'));
    const result = await refreshAndRebase(db, source(), shop, '2026-10-09T08:01:00.000Z');
    expect(fullArrayRead).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(privateDescription);
  });

  it('classifies malformed local projection payload as local corruption and preserves its row', async () => {
    const db = await createDb();
    const valid = await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    const badOperationId = '4f2ecaa2-90f0-4b77-9f4a-857102ae93d1';
    const bad = {
      ...valid,
      id: `${shop}:${badOperationId}`,
      operationId: badOperationId,
      localSequence: 2,
      payload: { damaged: true },
    };
    await db.outbox.add(bad);
    expect(await db.outbox.where('shopId').equals(shop).count()).toBe(2);
    expect(() => toSanitizedProjectionInput(bad)).toThrow('Corrupt local sale projection input.');
    await expect(
      refreshAndRebase(db, source(), shop, '2026-10-09T08:01:00.000Z'),
    ).rejects.toMatchObject({
      code: 'invalid_local_projection_state',
    });
    expect(await db.outbox.get(valid.id)).toBeDefined();
    expect(await db.outbox.get(bad.id)).toBeDefined();
    expect(await loadWorkerSnapshot(db, shop)).toBeNull();
  });

  it('uses domain movement observation and preserves the prior snapshot and outbox on pull failure', async () => {
    const db = await createDb();
    await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    await refreshAndRebase(db, source(), shop, instant);
    const observed = await refreshAndRebase(
      db,
      source([operation]),
      shop,
      '2026-10-09T08:01:00.000Z',
    );
    expect(observed.inventory.quantitiesThousandths[product]).toBe('500');
    expect(observed.cash.projectedCurrentCashCents).toBe('1500');
    await expect(
      refreshAndRebase(
        db,
        {
          ...source(),
          inventory: async () => {
            throw new Error('offline');
          },
        },
        shop,
        '2026-10-09T08:02:00.000Z',
      ),
    ).rejects.toMatchObject({ code: 'remote_read_failed' });
    expect((await loadWorkerSnapshot(db, shop))?.fetchedAt).toBe('2026-10-09T08:01:00.000Z');
    expect(await db.outbox.count()).toBe(1);
  });

  it('keeps shops isolated and preserves the known-good row if the snapshot write fails', async () => {
    const db = await createDb();
    await refreshAndRebase(db, source(), shop, instant);
    const other = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c6';
    expect(await loadWorkerSnapshot(db, other)).toBeNull();
    const prior = await db.snapshots.get(`${shop}:worker_projection`);
    db.snapshots.hook('updating', () => {
      throw new Error('write failed');
    });
    await expect(
      refreshAndRebase(db, source(), shop, '2026-10-09T08:01:00.000Z'),
    ).rejects.toMatchObject({ code: 'snapshot_persist_failed' });
    expect(await db.snapshots.get(`${shop}:worker_projection`)).toEqual(prior);
  });

  it('rebuilds a corrupt derived snapshot online while preserving the outbox claim', async () => {
    const db = await createDb();
    const operationRow = await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      payload: { shopId: 'not-the-shop', inventory: 'corrupt' },
      fetchedAt: instant,
    });
    const rebuilt = await refreshAndRebase(db, source(), shop, '2026-10-09T08:01:00.000Z');
    expect(rebuilt.snapshot.shopId).toBe(shop);
    expect(await db.outbox.get(operationRow.id)).toBeDefined();
    expect(await loadWorkerSnapshot(db, shop)).toMatchObject({ shopId: shop });
  });

  it('discards a pull when a new projection operation arrives in flight', async () => {
    const db = await createDb();
    await refreshAndRebase(db, source(), shop, instant);
    const firstId = operation;
    const secondId = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c7';
    const request = (operationId: string) => ({
      operationId,
      operationType: 'sale.create',
      payloadVersion: 2,
      shopId: shop,
      actorId: actor,
      shopSessionId: session,
      dependencyIds: [],
      payload: {
        saleId: actor,
        lines: [
          {
            lineId: actor,
            productId: product,
            pricingMode: 'fixed',
            quantityThousandths: '1000',
            priceId: actor,
            expectedLineTotalCents: '500',
          },
        ],
        payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
      },
      catalogueProductKinds: { [product]: 'physical' as const },
    });
    await enqueueOperation(db, request(firstId), instant);
    const another = source();
    const originalInventory = another.inventory!;
    another.inventory = async (requestedShop) => {
      await enqueueOperation(db, request(secondId), instant);
      return originalInventory(requestedShop);
    };
    await expect(
      refreshAndRebase(db, another, shop, '2026-10-09T08:01:00.000Z'),
    ).rejects.toMatchObject({ code: 'local_state_changed' });
    expect((await loadWorkerSnapshot(db, shop))?.fetchedAt).toBe(instant);
    expect(await db.outbox.count()).toBe(2);
  });

  it('fails locally above the unresolved operation cap and preserves the prior snapshot', async () => {
    const db = await createDb();
    await refreshAndRebase(db, source(), shop, instant);
    const first = await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    const additions = Array.from({ length: 4096 }, (_, index) => {
      const id = `4f2ecaa2-90f0-4b77-9f4a-${String(index + 10).padStart(12, '0')}`;
      return {
        ...first,
        id: `${shop}:${id}`,
        operationId: id,
        localSequence: first.localSequence + index + 1,
      };
    });
    await db.outbox.bulkAdd(additions);
    let reads = 0;
    const delegate = source();
    delegate.catalogue = async (requestedShop) => {
      reads++;
      return await source().catalogue!(requestedShop);
    };
    await expect(
      refreshAndRebase(db, delegate, shop, '2026-10-09T08:01:00.000Z'),
    ).rejects.toMatchObject({ code: 'projection_scope_exceeded' });
    expect(reads).toBe(0);
    expect((await loadWorkerSnapshot(db, shop))?.fetchedAt).toBe(instant);
  }, 45_000);

  it('persists domain inclusion proof so settled history stays out of later pull scopes', async () => {
    const db = await createDb();
    await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    await persistClaimedResultForTest(db, shop, actor, operation, {
      kind: 'result',
      operationId: operation,
      state: 'accepted',
      code: 'sale_recorded',
      receivedAt: instant,
      processedAt: instant,
      payloadHash: 'a'.repeat(64),
      metadata: {},
      replayed: false,
    });
    const first = await refreshAndRebase(db, source([operation]), shop, instant);
    expect(first.inventory.quantitiesThousandths[product]).toBe('500');
    expect(await db.outbox.get(`${shop}:${operation}`)).toMatchObject({
      observedPhysicalDomains: ['inventory'],
    });
    const later = await refreshAndRebase(db, source(), shop, '2026-10-09T08:01:00.000Z');
    expect(later.inventory.quantitiesThousandths[product]).toBe('500');
    expect(later.cash.projectedCurrentCashCents).toBe('1500');
  });

  it('fails closed and preserves the previous snapshot when an unresolved product reference is omitted', async () => {
    const db = await createDb();
    await refreshAndRebase(db, source(), shop, instant);
    await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    const unavailableReference = source();
    unavailableReference.catalogue = async () => [];
    await expect(
      refreshAndRebase(db, unavailableReference, shop, '2026-10-09T08:01:00.000Z'),
    ).rejects.toMatchObject({ code: 'missing_projection_reference' });
    expect((await loadWorkerSnapshot(db, shop))?.fetchedAt).toBe(instant);
    expect((await db.outbox.get(`${shop}:${operation}`))?.observedPhysicalDomains).toBeUndefined();
  });

  it('invalidates a pulled base if a terminal result changes while the read is in flight', async () => {
    const db = await createDb();
    await refreshAndRebase(db, source(), shop, instant);
    await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    const delegate = source();
    const original = delegate.inventory!;
    delegate.inventory = async (requestedShop) => {
      await persistClaimedResultForTest(db, shop, actor, operation, {
        kind: 'result',
        operationId: operation,
        state: 'accepted',
        code: 'sale_recorded',
        receivedAt: instant,
        processedAt: instant,
        payloadHash: 'b'.repeat(64),
        metadata: {},
        replayed: false,
      });
      return original(requestedShop);
    };
    await expect(
      refreshAndRebase(db, delegate, shop, '2026-10-09T08:01:00.000Z'),
    ).rejects.toMatchObject({ code: 'local_state_changed' });
    expect((await loadWorkerSnapshot(db, shop))?.fetchedAt).toBe(instant);
  });

  it('ignores lease and retry-attempt churn that does not change projection semantics', async () => {
    const db = await createDb();
    await refreshAndRebase(db, source(), shop, instant);
    await enqueueOperation(
      db,
      {
        operationId: operation,
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: actor,
          lines: [
            {
              lineId: actor,
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: actor,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
    const delegate = source();
    const originalInventory = delegate.inventory!;
    delegate.inventory = async (requestedShop) => {
      await db.outbox.update(`${shop}:${operation}`, {
        deliveryState: 'LEASED',
        attemptCount: 2,
        leaseOwner: 'other-tab',
        leaseExpiresAt: '2026-10-09T08:03:00.000Z',
        nextRetryAt: '2026-10-09T08:04:00.000Z',
        lastAttemptAt: '2026-10-09T08:02:00.000Z',
      });
      return originalInventory(requestedShop);
    };
    const refreshed = await refreshAndRebase(db, delegate, shop, '2026-10-09T08:01:00.000Z');
    expect(refreshed.snapshot.fetchedAt).toBe('2026-10-09T08:01:00.000Z');
    expect(refreshed.inventory.quantitiesThousandths[product]).toBe('-500');
  });
});
