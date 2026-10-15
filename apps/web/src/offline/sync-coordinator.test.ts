import 'fake-indexeddb/auto';
import { createClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperationEnvelopeV1 } from '@avyl/sync-contracts';
import {
  claimDeviceLaneHead,
  classifyOwnerRevokedHead,
  recoverExpiredLeases,
  enqueueOperation as persistEnqueueOperation,
  type EnqueueInput,
} from '../data/local/outbox-repository';
import {
  enqueueAuthorizedTestOperation,
  persistClaimedResultForTest,
  setTestAuthority,
  seedDeviceLaneMetadataForTest,
} from '../test/support/enqueue';
import { ShopLocalDatabase } from '../data/local/database';
import type {
  OperationTransport,
  OperationTransportResult,
} from '../data/remote/operation-transport';
import type { Database } from '../data/remote/database.types';
const enqueueOperation = (
  database: ShopLocalDatabase,
  input: Omit<EnqueueInput, 'authorization'> | EnqueueInput,
  now?: string,
) => enqueueAuthorizedTestOperation(persistEnqueueOperation, database, input, now);
import {
  createOperationTransport,
  createSupabaseOperationTransport,
  OPERATION_RPC_TIMEOUT_MS,
} from '../data/remote/operation-transport';
import type { OperationRpcPort } from '../data/remote/operation-transport';
import {
  revokedActorDrain,
  SYNC_AUTH_LOOKUP_TIMEOUT_MS,
  syncUntilBlocked,
  immutableEnvelope,
} from './sync-coordinator';
import { toSanitizedProjectionInputs } from './projection-input-repository';
import { historicalMembershipRecord } from '../data/local/historical-memberships';

const ids = {
  shop: '77000000-0000-4000-8000-000000000001',
  actorA: '76000000-0000-4000-8000-000000000001',
  actorB: '76000000-0000-4000-8000-000000000002',
  session: '78000000-0000-4000-8000-000000000001',
  deviceB: '79000000-0000-4000-8000-000000000002',
};
const payload = {
  saleId: '71000000-0000-4000-8000-000000000001',
  lines: [
    {
      lineId: '72000000-0000-4000-8000-000000000001',
      productId: '73000000-0000-4000-8000-000000000001',
      pricingMode: 'fixed',
      quantityThousandths: '1000',
      priceId: '74000000-0000-4000-8000-000000000001',
      expectedLineTotalCents: '1200',
    },
  ],
  payments: [
    { paymentId: '75000000-0000-4000-8000-000000000001', method: 'cash', amountCents: '1200' },
  ],
};
function request(
  operationId: string,
  actorId = ids.actorA,
  dependencyIds: string[] = [],
): Omit<EnqueueInput, 'authorization'> {
  return {
    operationId,
    operationType: 'sale.create',
    payloadVersion: 2,
    shopId: ids.shop,
    actorId,
    shopSessionId: ids.session,
    dependencyIds,
    payload,
    catalogueProductKinds: { '73000000-0000-4000-8000-000000000001': 'physical' },
  };
}
function result(
  operationId: string,
  state: 'accepted' | 'rejected' | 'needs_attention' = 'accepted',
) {
  return {
    kind: 'result' as const,
    operationId,
    state,
    code:
      state === 'accepted'
        ? 'sale_recorded'
        : state === 'rejected'
          ? 'invalid_payload'
          : 'dependency_failed',
    metadata: {},
    payloadHash: 'b'.repeat(64),
    receivedAt: '2026-10-09T10:00:00Z',
    processedAt: '2026-10-09T10:00:01Z',
    replayed: false,
  };
}
type Send = (operation: OperationEnvelopeV1) => Promise<OperationTransportResult>;
const semanticEnvelope = (operation: OperationEnvelopeV1) => ({
  envelopeVersion: operation.envelopeVersion,
  operationId: operation.operationId,
  operationType: operation.operationType,
  payloadVersion: operation.payloadVersion,
  payload: operation.payload,
  shopId: operation.shopId,
  actorId: operation.actorId,
  deviceId: operation.deviceId,
  localSequence: operation.localSequence,
  shopSessionId: operation.shopSessionId,
  clientCreatedAt: operation.clientCreatedAt,
  timezone: operation.timezone,
  clientAppVersion: operation.clientAppVersion,
  dependencyIds: operation.dependencyIds,
});
function transport(
  actorId: string,
  send: Send,
  seen: OperationEnvelopeV1[] = [],
): OperationTransport {
  return {
    resolveAuthorization: async () => ({ actorId, accessToken: 'test-access-token' }),
    submit: async (operation) => {
      seen.push(operation);
      return send(operation);
    },
  };
}
const acceptedSender: Send = async (operation) => ({
  kind: 'outcome',
  outcome: result(operation.operationId),
});

function realSupabaseClient(actorId: string) {
  const accessToken = `e30.eyJzdWIiOiI${actorId.replace(/-/gu, '')}In0.signature`;
  const storageKey = `avyl-m2-auth-${actorId}-${crypto.randomUUID()}`;
  const storedSession = JSON.stringify({
    access_token: accessToken,
    token_type: 'bearer',
    expires_in: 3_600,
    expires_at: Math.floor(Date.now() / 1000) + 3_600,
    refresh_token: 'm2-test-refresh-token',
    user: { id: actorId, aud: 'authenticated', role: 'authenticated' },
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

function instrumentAuth(client: ReturnType<typeof realSupabaseClient>['client'], events: string[]) {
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

describe('offline sync coordinator', () => {
  const prefix = `sync-coordinator-${Math.random().toString(36).slice(2)}`;
  let db: ShopLocalDatabase;
  beforeEach(async () => {
    db = new ShopLocalDatabase(`${prefix}-${Math.random().toString(36).slice(2)}`);
    await db.open();
  });
  afterEach(async () => {
    vi.useRealTimers();
    db.close();
    await db.delete();
  });

  it('blocks Actor B behind Actor A without exposing or submitting Actor A payload', async () => {
    const first = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000001', ids.actorA),
    );
    const second = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000002', ids.actorB),
    );
    const seen: OperationEnvelopeV1[] = [];
    const blocked = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorB, acceptedSender, seen),
        ownerId: 'sender-b',
      },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: first.deviceId },
    );
    expect(blocked).toEqual({
      processed: 0,
      blockReason: 'blocked_other_actor',
      blockedSequence: 1,
    });
    expect(seen).toEqual([]);

    await enqueueOperation(db, request(first.operationId, ids.actorA));
    await persistClaimedResultForTest(
      db,
      ids.shop,
      ids.actorA,
      first.operationId,
      result(first.operationId),
    );
    await setTestAuthority(db, ids.shop, ids.actorB, second.deviceId);
    const proceeded = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorB, acceptedSender, seen),
        ownerId: 'sender-b',
      },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: second.deviceId },
    );
    expect(seen.map((operation) => operation.operationId)).toEqual([second.operationId]);
    expect(proceeded.processed).toBe(1);
    expect(await db.outbox.get(second.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });
  });

  it('Owner authority cannot drain a Worker foreign head from the shared device lane', async () => {
    const workerRow = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000004', ids.actorA),
    );
    await setTestAuthority(db, ids.shop, ids.actorB, workerRow.deviceId);
    await db.accountBindings.update('current', { role: 'owner' });
    const sent: OperationEnvelopeV1[] = [];

    const result = await syncUntilBlocked(
      { db, transport: transport(ids.actorB, acceptedSender, sent) },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: workerRow.deviceId },
    );

    expect(result).toMatchObject({ processed: 0, blockReason: 'blocked_other_actor' });
    expect(sent).toEqual([]);
    expect(await db.outbox.get(workerRow.id)).toMatchObject({
      actorId: ids.actorA,
      deliveryState: 'QUEUED',
      businessOutcome: 'NONE',
    });
    expect(await db.operationResults.count()).toBe(0);
  });

  it('replays a legacy row after the original actor verifies without sending local authority provenance', async () => {
    const operation = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000030', ids.actorA),
    );
    await new Promise<void>((resolve, reject) => {
      const transaction = db.backendDB().transaction('outbox', 'readwrite');
      const store = transaction.objectStore('outbox');
      const get = store.get(operation.id);
      get.onsuccess = () => store.put({ ...get.result, authorityVerifiedAt: null });
      get.onerror = () => reject(get.error);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Legacy row write aborted.'));
    });
    const seen: OperationEnvelopeV1[] = [];
    const result = await syncUntilBlocked(
      { db, transport: transport(ids.actorA, acceptedSender, seen) },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: operation.deviceId },
    );
    expect(result).toMatchObject({ processed: 1, blockReason: 'empty' });
    expect(await db.outbox.get(operation.id)).toMatchObject({
      actorId: ids.actorA,
      authorityVerifiedAt: null,
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      actorId: ids.actorA,
      shopSessionId: operation.shopSessionId,
      deviceId: operation.deviceId,
      localSequence: operation.localSequence,
    });
    expect(immutableEnvelope((await db.outbox.get(operation.id))!)).not.toHaveProperty(
      'authorityVerifiedAt',
    );
  });

  it('keeps a legacy row isolated from a different actor on the shared device', async () => {
    const operation = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000031', ids.actorA),
    );
    await new Promise<void>((resolve, reject) => {
      const transaction = db.backendDB().transaction('outbox', 'readwrite');
      const store = transaction.objectStore('outbox');
      const get = store.get(operation.id);
      get.onsuccess = () => store.put({ ...get.result, authorityVerifiedAt: null });
      get.onerror = () => reject(get.error);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Legacy row write aborted.'));
    });
    await setTestAuthority(db, ids.shop, ids.actorB, operation.deviceId);
    const sent: OperationEnvelopeV1[] = [];
    const result = await syncUntilBlocked(
      { db, transport: transport(ids.actorB, acceptedSender, sent) },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: operation.deviceId },
    );
    expect(result).toMatchObject({ processed: 0, blockReason: 'blocked_other_actor' });
    expect(sent).toEqual([]);
    expect(await db.outbox.get(operation.id)).toMatchObject({
      actorId: ids.actorA,
      shopSessionId: operation.shopSessionId,
      localSequence: operation.localSequence,
      authorityVerifiedAt: null,
      deliveryState: 'QUEUED',
    });
    expect(await db.operationResults.count()).toBe(0);
  });

  it('classifies an operation ID conflict locally and advances the shared device lane', async () => {
    const conflicted = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000101', ids.actorB),
    );
    const next = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000102', ids.actorB),
    );
    expect(next.deviceId).toBe(conflicted.deviceId);
    expect(next.localSequence).toBe(conflicted.localSequence + 1);
    const sent: OperationEnvelopeV1[] = [];
    const serverConflict: Send = async (operation) => {
      return operation.operationId === conflicted.operationId
        ? {
            kind: 'outcome',
            outcome: {
              kind: 'conflict',
              operationId: conflicted.operationId,
              code: 'operation_id_conflict',
            },
          }
        : { kind: 'outcome', outcome: result(operation.operationId) };
    };

    const response = await syncUntilBlocked(
      { db, transport: transport(ids.actorB, serverConflict, sent) },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: conflicted.deviceId },
    );

    expect(response).toMatchObject({ processed: 2, blockReason: 'empty' });
    expect(sent.map((operation) => operation.operationId)).toEqual([
      conflicted.operationId,
      next.operationId,
    ]);
    expect(await db.outbox.get(conflicted.id)).toMatchObject({
      operationId: conflicted.operationId,
      actorId: ids.actorB,
      actorMembershipId: ids.actorB,
      localSequence: conflicted.localSequence,
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
      lastTransportMessageCode: 'operation_id_conflict',
      leaseOwner: null,
    });
    expect(await db.operationResults.get(`${ids.shop}:${conflicted.operationId}`)).toBeUndefined();
    expect(await db.outbox.get(next.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });
    const inputs = toSanitizedProjectionInputs(
      (await db.outbox.toArray()) as unknown as Record<string, unknown>[],
      [],
    );
    expect(
      inputs.find((input) => input.safeInput?.operationId === conflicted.operationId),
    ).toMatchObject({ safeInput: { cashDeltaCents: '1200' } });
  });

  it('moves a conflicting shared-device sequence to fenced local recovery and sends the next row', async () => {
    const conflicted = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000111', ids.actorB),
    );
    const next = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000112', ids.actorB),
    );
    expect(next.deviceId).toBe(conflicted.deviceId);
    expect(next.localSequence).toBe(conflicted.localSequence + 1);
    const sent: OperationEnvelopeV1[] = [];
    const serverSequenceConflict: Send = async (operation) =>
      operation.operationId === conflicted.operationId
        ? {
            kind: 'failure',
            failureClass: 'protocol',
            retryable: false,
            messageCode: 'local_sequence_conflict',
          }
        : { kind: 'outcome', outcome: result(operation.operationId) };

    const actorBDrain = await syncUntilBlocked(
      { db, transport: transport(ids.actorB, serverSequenceConflict, sent) },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: conflicted.deviceId },
    );

    expect(actorBDrain).toMatchObject({ processed: 2, blockReason: 'empty' });
    expect(sent.map((operation) => operation.operationId)).toEqual([
      conflicted.operationId,
      next.operationId,
    ]);
    expect(await db.outbox.get(conflicted.id)).toMatchObject({
      operationId: conflicted.operationId,
      actorId: ids.actorB,
      actorMembershipId: ids.actorB,
      localSequence: conflicted.localSequence,
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
      lastTransportMessageCode: 'local_sequence_conflict',
      nextRetryAt: null,
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    expect(await db.operationResults.get(`${ids.shop}:${conflicted.operationId}`)).toBeUndefined();

    expect(await db.outbox.get(next.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });
    const inputs = toSanitizedProjectionInputs(
      (await db.outbox.toArray()) as unknown as Record<string, unknown>[],
      [],
    );
    expect(
      inputs.find((input) => input.safeInput?.operationId === conflicted.operationId),
    ).toMatchObject({ safeInput: { cashDeltaCents: '1200' } });
  });

  it('fails sync closed when a required browser coordination primitive is missing', async () => {
    const queued = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000099'));
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    const seen: OperationEnvelopeV1[] = [];
    try {
      const response = await syncUntilBlocked(
        { db, transport: transport(ids.actorA, acceptedSender, seen) },
        { shopId: ids.shop, actorId: ids.actorA, deviceId: queued.deviceId },
      );
      expect(response).toMatchObject({ processed: 0, blockReason: 'unsupported_browser' });
      expect(seen).toEqual([]);
      expect(await db.outbox.get(queued.id)).toMatchObject({
        deliveryState: 'QUEUED',
        attemptCount: 0,
      });
    } finally {
      if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
      else Reflect.deleteProperty(navigator, 'locks');
    }
  });

  it('does not submit higher sequences during retry wait, then resumes in sequence order', async () => {
    await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000011'));
    await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000012'));
    let now = Date.now();
    const seen: OperationEnvelopeV1[] = [];
    let firstAttempt = true;
    const sender: Send = async (operation) => {
      if (firstAttempt) {
        firstAttempt = false;
        return {
          kind: 'failure',
          failureClass: 'network',
          retryable: true,
          messageCode: 'network_error',
        };
      }
      return { kind: 'outcome', outcome: result(operation.operationId) };
    };
    const options = {
      db,
      transport: transport(ids.actorA, sender, seen),
      ownerId: 'sender-a',
      now: () => now,
      random: () => 0.5,
    };
    const retry = await syncUntilBlocked(options, {
      shopId: ids.shop,
      actorId: ids.actorA,
      deviceId: (await db.outbox.toArray())[0]!.deviceId,
    });
    expect(retry.blockReason).toBe('retry_wait');
    expect(seen.map((row) => row.operationId)).toEqual(['a1000000-0000-4000-8000-000000000011']);
    now += 20_000;
    const resumed = await syncUntilBlocked(options, {
      shopId: ids.shop,
      actorId: ids.actorA,
      deviceId: seen[0]!.deviceId,
    });
    expect(resumed.processed).toBe(2);
    expect(seen.map((row) => row.operationId)).toEqual([
      'a1000000-0000-4000-8000-000000000011',
      'a1000000-0000-4000-8000-000000000011',
      'a1000000-0000-4000-8000-000000000012',
    ]);
    expect(semanticEnvelope(seen[1]!)).toEqual(semanticEnvelope(seen[0]!));
  });

  it('leaves the head untouched for a wrong actor and allows its owner to progress later', async () => {
    const first = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000061'));
    const second = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000062'));
    const wrongSeen: OperationEnvelopeV1[] = [];
    const blocked = await syncUntilBlocked(
      { db, transport: transport(ids.actorB, acceptedSender, wrongSeen) },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(blocked.blockReason).toBe('actor_mismatch');
    expect(wrongSeen).toEqual([]);
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'QUEUED',
      businessOutcome: 'NONE',
      attemptCount: 0,
      lastTransportClass: null,
    });

    const ownerSeen: OperationEnvelopeV1[] = [];
    const recovered = await syncUntilBlocked(
      { db, transport: transport(ids.actorA, acceptedSender, ownerSeen) },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(recovered.processed).toBe(2);
    expect(ownerSeen.map((row) => row.operationId)).toEqual([
      first.operationId,
      second.operationId,
    ]);
  });

  it('persists a revoked actor terminal replay before allowing the next actor on the lane', async () => {
    const first = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000071', ids.actorA),
    );
    const second = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000072', ids.actorB),
    );
    const actorBSeen: OperationEnvelopeV1[] = [];
    const blocked = await syncUntilBlocked(
      { db, transport: transport(ids.actorB, acceptedSender, actorBSeen) },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: first.deviceId },
    );
    expect(blocked.blockReason).toBe('blocked_other_actor');
    expect(actorBSeen).toEqual([]);

    const actorASeen: OperationEnvelopeV1[] = [];
    const replayedAcceptance: Send = async (operation) => ({
      kind: 'outcome',
      outcome: {
        ...result(operation.operationId),
        replayed: true,
      },
    });
    await setTestAuthority(db, ids.shop, ids.actorA, first.deviceId);
    const recovered = await syncUntilBlocked(
      { db, transport: transport(ids.actorA, replayedAcceptance, actorASeen) },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(recovered.blockReason).toBe('blocked_other_actor');
    expect(actorASeen).toHaveLength(1);
    expect(semanticEnvelope(actorASeen[0]!)).toEqual(semanticEnvelope(first));
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });

    await setTestAuthority(db, ids.shop, ids.actorB, second.deviceId);
    const proceeded = await syncUntilBlocked(
      { db, transport: transport(ids.actorB, acceptedSender, actorBSeen) },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: second.deviceId },
    );
    expect(proceeded.processed).toBe(1);
    expect(actorBSeen.map((row) => row.operationId)).toEqual([second.operationId]);
    expect(await db.outbox.get(second.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });
  });

  it('releases the claimed attempt before auth re-verification and retries the same row later', async () => {
    const first = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000063'));
    const second = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000064'));
    let now = Date.now();
    let invocations = 0;
    let leaseStateAtIdentityLookup: string | undefined;
    let leaseStateAtTransport: string | undefined;
    const port: OperationRpcPort = {
      resolveAuthorization: async () => {
        leaseStateAtIdentityLookup = (await db.outbox.get(first.id))?.deliveryState;
        return { actorId: ids.actorA, accessToken: 'test-access-token' };
      },
      invoke: async () => {
        invocations++;
        leaseStateAtTransport = (await db.outbox.get(first.id))?.deliveryState;
        return {
          data: null,
          error: {
            code: 'PGRST301',
            message: 'JWT expired',
            details: 'The JWT is expired.',
            hint: '',
          },
          status: 401,
        };
      },
    };
    const blocked = await syncUntilBlocked(
      {
        db,
        transport: createOperationTransport(port),
        ownerId: 'refresh-changed-actor',
        now: () => now,
      },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(blocked.blockReason).toBe('auth_reverification_required');
    expect(invocations).toBe(1);
    expect(leaseStateAtIdentityLookup).toBe('QUEUED');
    expect(leaseStateAtTransport).toBe('LEASED');
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'QUEUED',
      businessOutcome: 'NONE',
      leaseOwner: null,
      nextRetryAt: expect.any(String),
      lastTransportClass: 'auth',
      lastTransportMessageCode: 'auth_reverification_required',
    });
    now = Date.parse((await db.outbox.get(first.id))!.nextRetryAt!) + 1;

    const seen: OperationEnvelopeV1[] = [];
    const recovered = await syncUntilBlocked(
      { db, transport: transport(ids.actorA, acceptedSender, seen), now: () => now },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: second.deviceId },
    );
    expect(recovered.processed).toBe(2);
    expect(seen.map((row) => row.operationId)).toEqual([first.operationId, second.operationId]);
  });

  it('uses real supabase-js auth resolution before claim and makes the RPC without auth-js under lease', async () => {
    const first = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000067'));
    const marker = await db.authContexts.get('current');
    expect(marker).toBeDefined();
    const { client, accessToken } = realSupabaseClient(ids.actorA);
    const events: string[] = [];
    const { getSessionSpy, refreshSessionSpy } = instrumentAuth(client, events);
    const fetchRequest: typeof fetch = async (input, init) => {
      const row = await db.outbox.get(first.id);
      expect(row).toMatchObject({ deliveryState: 'LEASED', actorId: ids.actorA });
      events.push('claim');
      events.push('rpc_start');
      expect(new URL(String(input)).pathname).toBe('/rest/v1/rpc/create_sale');
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${accessToken}`);
      expect(new Headers(init?.headers).get('apikey')).toBe('m2-public-key');
      expect(new Headers(init?.headers).get('Content-Profile')).toBe('public');
      expect(JSON.parse(String(init?.body))).toMatchObject({
        p_envelope: { operationId: first.operationId, actorId: ids.actorA },
      });
      expect(getSessionSpy).toHaveBeenCalledTimes(1);
      expect(refreshSessionSpy).not.toHaveBeenCalled();
      events.push('rpc_end');
      return new Response(JSON.stringify(result(first.operationId)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const response = await syncUntilBlocked(
      {
        db,
        transport: createSupabaseOperationTransport(client, fetchRequest),
        ownerId: 'real-supabase-auth-order',
        expectedAuthGeneration: marker!.generation,
      },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    events.push('result_persist');
    expect(response).toMatchObject({ processed: 1, blockReason: 'empty' });
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });
    events.push('attempt_complete');
    expect(events.indexOf('auth_resolve_complete')).toBeLessThan(events.indexOf('claim'));
    expect(events.indexOf('claim')).toBeLessThan(events.indexOf('rpc_start'));
    expect(events.indexOf('rpc_start')).toBeLessThan(events.indexOf('rpc_end'));
    expect(events.indexOf('rpc_end')).toBeLessThan(events.indexOf('result_persist'));
    expect(events.indexOf('result_persist')).toBeLessThan(events.indexOf('attempt_complete'));
    expect(getSessionSpy).toHaveBeenCalledTimes(1);
    expect(refreshSessionSpy).not.toHaveBeenCalled();
  });

  it('persists a real-shaped 401 before auth re-verification and never refreshes under the lease', async () => {
    const first = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000068'));
    const marker = await db.authContexts.get('current');
    expect(marker).toBeDefined();
    const { client, accessToken } = realSupabaseClient(ids.actorA);
    const events: string[] = [];
    const { getSessionSpy, refreshSessionSpy } = instrumentAuth(client, events);
    const fetchRequest: typeof fetch = async (_input, init) => {
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${accessToken}`);
      expect(await db.outbox.get(first.id)).toMatchObject({ deliveryState: 'LEASED' });
      events.push('claim');
      events.push('rpc_start');
      events.push('rpc_end');
      return new Response(
        JSON.stringify({
          code: 'PGRST301',
          message: 'JWT expired',
          details: 'The JWT is expired.',
          hint: '',
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );
    };
    const response = await syncUntilBlocked(
      {
        db,
        transport: createSupabaseOperationTransport(client, fetchRequest),
        ownerId: 'real-supabase-auth-401',
        expectedAuthGeneration: marker!.generation,
      },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    events.push('attempt_complete');
    expect(response.blockReason).toBe('auth_reverification_required');
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'QUEUED',
      leaseOwner: null,
      lastTransportClass: 'auth',
      lastTransportMessageCode: 'auth_reverification_required',
    });
    expect(getSessionSpy).toHaveBeenCalledTimes(1);
    expect(refreshSessionSpy).not.toHaveBeenCalled();
    await client.auth.getSession();
    events.push('auth_reverification_after_attempt');
    expect(events.indexOf('attempt_complete')).toBeLessThan(
      events.indexOf('auth_reverification_after_attempt'),
    );
  });

  it(
    'times out a stalled real-client auth resolution before claiming the lane',
    async () => {
      const first = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000069'));
      const { client } = realSupabaseClient(ids.actorA);
      const resolveStalled = vi
        .spyOn(client.auth, 'getSession')
        .mockImplementation(
          () => new Promise<Awaited<ReturnType<typeof client.auth.getSession>>>(() => {}),
        );
      const fetchRequest = vi.fn(async () => {
        throw new Error('transport must not start');
      }) as unknown as typeof fetch;
      const response = await syncUntilBlocked(
        {
          db,
          transport: createSupabaseOperationTransport(client, fetchRequest),
          ownerId: 'stalled-auth-before-claim',
        },
        { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
      );
      expect(response).toMatchObject({ processed: 0, blockReason: 'auth_unavailable' });
      expect(resolveStalled).toHaveBeenCalledTimes(1);
      expect(fetchRequest).not.toHaveBeenCalled();
      expect(await db.outbox.get(first.id)).toMatchObject({
        deliveryState: 'QUEUED',
        attemptCount: 0,
        leaseOwner: null,
      });
      const progressed = await syncUntilBlocked(
        { db, transport: transport(ids.actorA, acceptedSender) },
        { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
      );
      expect(progressed.processed).toBe(1);
    },
    SYNC_AUTH_LOOKUP_TIMEOUT_MS + 5_000,
  );

  it(
    'aborts the actual direct PostgREST fetch at 20 seconds without auth refresh under lease',
    async () => {
      const first = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000070'));
      const marker = await db.authContexts.get('current');
      expect(marker).toBeDefined();
      const { client } = realSupabaseClient(ids.actorA);
      const events: string[] = [];
      const { getSessionSpy, refreshSessionSpy } = instrumentAuth(client, events);
      let enteredFetch!: () => void;
      const fetchEntered = new Promise<void>((resolve) => (enteredFetch = resolve));
      const fetchRequest: typeof fetch = async (_input, init) => {
        expect(await db.outbox.get(first.id)).toMatchObject({ deliveryState: 'LEASED' });
        events.push('claim');
        events.push('rpc_start');
        enteredFetch();
        return await new Promise<Response>((_resolve, reject) => {
          const abort = () => reject(new DOMException('The request was aborted.', 'AbortError'));
          init?.signal?.addEventListener('abort', abort, { once: true });
          if (init?.signal?.aborted) abort();
        });
      };
      const pending = syncUntilBlocked(
        {
          db,
          transport: createSupabaseOperationTransport(
            client,
            fetchRequest,
            OPERATION_RPC_TIMEOUT_MS,
          ),
          ownerId: 'stalled-transport-under-lease',
          expectedAuthGeneration: marker!.generation,
        },
        { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
      );
      await fetchEntered;
      const response = await pending;
      expect(response.blockReason).toBe('retry_wait');
      expect(await db.outbox.get(first.id)).toMatchObject({
        deliveryState: 'QUEUED',
        leaseOwner: null,
        lastTransportClass: 'timeout',
        lastTransportMessageCode: 'request_timeout',
      });
      expect(events).toContain('rpc_start');
      expect(getSessionSpy).toHaveBeenCalledTimes(1);
      expect(refreshSessionSpy).not.toHaveBeenCalled();
    },
    OPERATION_RPC_TIMEOUT_MS + 5_000,
  );

  it('keeps revoked-drain post-claim checks persisted-only with the real auth client', async () => {
    const first = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000071'));
    await setTestAuthority(db, ids.shop, ids.actorA, first.deviceId, ids.actorA, 'revoked');
    const marker = await db.authContexts.get('current');
    expect(marker).toBeDefined();
    const { client, accessToken } = realSupabaseClient(ids.actorA);
    const events: string[] = [];
    const { getSessionSpy, refreshSessionSpy } = instrumentAuth(client, events);
    const fetchRequest: typeof fetch = async (_input, init) => {
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${accessToken}`);
      expect(await db.outbox.get(first.id)).toMatchObject({ deliveryState: 'LEASED' });
      events.push('claim');
      return new Response(JSON.stringify(result(first.operationId)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const response = await revokedActorDrain(
      {
        db,
        transport: createSupabaseOperationTransport(client, fetchRequest),
        expectedAuthGeneration: marker!.generation,
        isCurrent: async () => {
          const current = await db.authContexts.get('current');
          const binding = await db.accountBindings.get('current');
          return (
            current?.userId === ids.actorA &&
            current.generation === marker!.generation &&
            binding?.userId === ids.actorA &&
            binding.status === 'revoked'
          );
        },
      },
      {
        shopId: ids.shop,
        actorId: ids.actorA,
        deviceId: first.deviceId,
        membershipIds: [ids.actorA],
      },
    );
    expect(response.processed).toBe(1);
    expect(await db.outbox.get(first.id)).toMatchObject({ deliveryState: 'DELIVERED' });
    expect(getSessionSpy).toHaveBeenCalledTimes(1);
    expect(refreshSessionSpy).not.toHaveBeenCalled();
  });

  it('keeps the resolved actor token and immutable row across an in-flight account switch', async () => {
    const first = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000072'));
    const marker = await db.authContexts.get('current');
    expect(marker).toBeDefined();
    const { client, accessToken } = realSupabaseClient(ids.actorA);
    const events: string[] = [];
    const { getSessionSpy, refreshSessionSpy } = instrumentAuth(client, events);
    let enteredFetch!: () => void;
    const fetchEntered = new Promise<void>((resolve) => (enteredFetch = resolve));
    let finishFetch!: (response: Response) => void;
    const fetchRequest: typeof fetch = async (input, init) => {
      expect(new URL(String(input)).pathname).toBe('/rest/v1/rpc/create_sale');
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${accessToken}`);
      expect(await db.outbox.get(first.id)).toMatchObject({
        deliveryState: 'LEASED',
        actorId: ids.actorA,
      });
      events.push('claim');
      enteredFetch();
      return await new Promise<Response>((resolve) => (finishFetch = resolve));
    };
    const pending = syncUntilBlocked(
      {
        db,
        transport: createSupabaseOperationTransport(client, fetchRequest),
        ownerId: 'actor-switch-in-flight',
        expectedAuthGeneration: marker!.generation,
        isCurrent: async () => {
          const current = await db.authContexts.get('current');
          return (
            current?.status === 'authenticated' &&
            current.userId === ids.actorA &&
            current.generation === marker!.generation
          );
        },
      },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    await fetchEntered;
    await setTestAuthority(db, ids.shop, ids.actorB, first.deviceId);
    finishFetch(
      new Response(JSON.stringify(result(first.operationId)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const response = await pending;
    expect(response.blockReason).toBe('superseded');
    expect(await db.outbox.get(first.id)).toMatchObject({
      actorId: ids.actorA,
      deliveryState: 'QUEUED',
      leaseOwner: null,
      attemptCount: 1,
    });
    expect(getSessionSpy).toHaveBeenCalledTimes(1);
    expect(refreshSessionSpy).not.toHaveBeenCalled();
    const actorBSeen: OperationEnvelopeV1[] = [];
    const actorBMarker = await db.authContexts.get('current');
    const nextActor = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorB, acceptedSender, actorBSeen),
        expectedAuthGeneration: actorBMarker!.generation,
      },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: first.deviceId },
    );
    expect(nextActor.blockReason).toBe('blocked_other_actor');
    expect(actorBSeen).toEqual([]);
  });

  it('backs off an unstructured authorization failure, blocks higher work, then clears stale metadata', async () => {
    const first = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000065'));
    const second = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000066'));
    let now = Date.now();
    const seen: OperationEnvelopeV1[] = [];
    const forbidden: Send = async () => ({
      kind: 'failure',
      failureClass: 'authorization',
      retryable: false,
      messageCode: 'http_403',
    });
    const options = {
      db,
      transport: transport(ids.actorA, forbidden, seen),
      now: () => now,
      random: () => 0.5,
    };
    const failed = await syncUntilBlocked(options, {
      shopId: ids.shop,
      actorId: ids.actorA,
      deviceId: first.deviceId,
    });
    expect(failed.blockReason).toBe('retry_wait');
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'QUEUED',
      businessOutcome: 'NONE',
      leaseOwner: null,
      lastTransportClass: 'authorization',
      lastTransportMessageCode: 'http_403',
    });
    expect(await db.outbox.get(second.id)).toMatchObject({ deliveryState: 'QUEUED' });
    const retryAt = Date.parse((await db.outbox.get(first.id))!.nextRetryAt!);
    now = retryAt + 1;
    const ownerSeen: OperationEnvelopeV1[] = [];
    const recovered = await syncUntilBlocked(
      { db, transport: transport(ids.actorA, acceptedSender, ownerSeen), now: () => now },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(recovered.processed).toBe(2);
    expect(ownerSeen.map((row) => row.operationId)).toEqual([
      first.operationId,
      second.operationId,
    ]);
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
      nextRetryAt: null,
      lastTransportClass: null,
      lastTransportMessageCode: null,
    });
  });

  it('backs off malformed responses and later resolves the same head before progressing', async () => {
    const first = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000067'));
    const second = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000068'));
    let now = Date.now();
    const firstSeen: OperationEnvelopeV1[] = [];
    const malformed: Send = async () => ({
      kind: 'failure',
      failureClass: 'protocol',
      retryable: false,
      messageCode: 'invalid_rpc_response',
    });
    const failed = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorA, malformed, firstSeen),
        now: () => now,
        random: () => 0.5,
      },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(failed.blockReason).toBe('retry_wait');
    expect(await db.operationResults.get(first.id)).toBeUndefined();
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'QUEUED',
      businessOutcome: 'NONE',
      lastTransportClass: 'protocol',
      lastTransportMessageCode: 'invalid_rpc_response',
    });
    expect(await db.outbox.get(second.id)).toMatchObject({ deliveryState: 'QUEUED' });
    now = Date.parse((await db.outbox.get(first.id))!.nextRetryAt!) + 1;
    const recoveredSeen: OperationEnvelopeV1[] = [];
    const recovered = await syncUntilBlocked(
      { db, transport: transport(ids.actorA, acceptedSender, recoveredSeen), now: () => now },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(recovered.processed).toBe(2);
    expect(semanticEnvelope(recoveredSeen[0]!)).toEqual(semanticEnvelope(firstSeen[0]!));
    expect(recoveredSeen.map((row) => row.operationId)).toEqual([
      first.operationId,
      second.operationId,
    ]);
  });

  it('keeps awaiting dependencies nonterminal and stops the lane', async () => {
    const first = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000021', ids.actorA, [
        'a1000000-0000-4000-8000-000000000099',
      ]),
    );
    const second = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000022'));
    const seen: OperationEnvelopeV1[] = [];
    const waiting: Send = async (operation) => ({
      kind: 'outcome',
      outcome: {
        kind: 'result',
        operationId: operation.operationId,
        state: 'awaiting_dependencies',
        code: 'dependencies_pending',
        metadata: {},
        payloadHash: 'c'.repeat(64),
        receivedAt: '2026-10-09T10:00:00Z',
        processedAt: '2026-10-09T10:00:01Z',
        replayed: false,
      },
    });
    const response = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorA, waiting, seen),
        ownerId: 'sender',
        now: () => Date.now(),
      },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(response).toMatchObject({ blockReason: 'awaiting_dependencies', blockedSequence: 1 });
    expect(seen).toHaveLength(1);
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'AWAITING_DEPENDENCIES',
      businessOutcome: 'NONE',
    });
    expect(await db.outbox.get(second.id)).toMatchObject({
      deliveryState: 'QUEUED',
      businessOutcome: 'NONE',
    });
  });

  it('re-evaluates an awaiting operation for a still-authenticated revoked actor and advances the lane', async () => {
    const first = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000069', ids.actorA, [
        'a1000000-0000-4000-8000-000000000099',
      ]),
    );
    const second = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000070'));
    const waiting: Send = async (operation) => ({
      kind: 'outcome',
      outcome: {
        kind: 'result',
        operationId: operation.operationId,
        state: 'awaiting_dependencies',
        code: 'dependencies_pending',
        metadata: {},
        payloadHash: 'c'.repeat(64),
        receivedAt: '2026-10-09T10:00:00Z',
        processedAt: '2026-10-09T10:00:01Z',
        replayed: false,
      },
    });
    const initial = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorA, waiting),
        now: () => Date.now(),
      },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(initial.blockReason).toBe('awaiting_dependencies');
    expect(await db.outbox.get(first.id)).toMatchObject({ deliveryState: 'AWAITING_DEPENDENCIES' });

    const noAuthSeen: OperationEnvelopeV1[] = [];
    const noAuth = await syncUntilBlocked(
      { db, transport: transport('', acceptedSender, noAuthSeen) },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(noAuth.blockReason).toBe('actor_mismatch');
    expect(noAuthSeen).toEqual([]);
    expect(await db.outbox.get(first.id)).toMatchObject({ deliveryState: 'AWAITING_DEPENDENCIES' });

    const seen: OperationEnvelopeV1[] = [];
    const revokedResult: Send = async (operation) => ({
      kind: 'outcome',
      outcome: {
        ...result(operation.operationId, 'needs_attention'),
        code: 'actor_membership_revoked',
        replayed: false,
      },
    });
    const resolved = await syncUntilBlocked(
      { db, transport: transport(ids.actorA, revokedResult, seen) },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: first.deviceId },
    );
    expect(resolved.processed).toBe(2);
    expect(seen.map((row) => row.operationId)).toEqual([first.operationId, second.operationId]);
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'NEEDS_ATTENTION',
    });
  });

  it('allows an independent device lane to proceed while another device is blocked', async () => {
    const blocked = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000031', ids.actorA),
    );
    await setTestAuthority(db, ids.shop, ids.actorB, ids.deviceB);
    const binding = await db.accountBindings.get('current');
    const other = {
      ...blocked,
      id: `${ids.shop}:${'a1000000-0000-4000-8000-000000000032'}`,
      operationId: 'a1000000-0000-4000-8000-000000000032',
      actorId: ids.actorB,
      actorMembershipId: ids.actorB,
      authorityVerifiedAt: binding?.verifiedAt ?? null,
      deviceId: ids.deviceB,
      localSequence: 1,
    };
    await db.outbox.add(other);
    await seedDeviceLaneMetadataForTest(db, other);
    const seen: OperationEnvelopeV1[] = [];
    const response = await syncUntilBlocked(
      { db, transport: transport(ids.actorB, acceptedSender, seen), ownerId: 'sender-b' },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: ids.deviceB },
    );
    expect(response.processed).toBe(1);
    expect(seen.map((row) => row.deviceId)).toEqual([ids.deviceB]);
    expect(await db.outbox.get(blocked.id)).toMatchObject({ deliveryState: 'QUEUED' });
  });

  it('allows only one concurrent coordinator to lease a device lane head', async () => {
    const queued = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000041'));
    const claim = (ownerId: string) =>
      claimDeviceLaneHead(
        db,
        ids.shop,
        ids.actorA,
        queued.deviceId,
        ownerId,
        new Date().toISOString(),
        60_000,
      );
    const claims = await Promise.all([claim('sender-one'), claim('sender-two')]);
    expect(claims.filter((value) => value.kind === 'claimed')).toHaveLength(1);
    expect(claims.filter((value) => value.kind === 'leased')).toHaveLength(1);
    expect(await db.outbox.get(queued.id)).toMatchObject({
      deliveryState: 'LEASED',
      attemptCount: 1,
    });
  });

  it('recovers a server commit after local result persistence fails and retries the same envelope', async () => {
    const queued = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000051'));
    let now = Date.now();
    const seen: OperationEnvelopeV1[] = [];
    let calls = 0;
    const sender: Send = async (operation) => {
      calls++;
      return {
        kind: 'outcome',
        outcome: { ...result(operation.operationId), replayed: calls > 1 },
      };
    };
    const originalPut = db.operationResults.put.bind(db.operationResults);
    const originalUpdate = db.outbox.update.bind(db.outbox);
    let resultWriteCompleted = false;
    db.operationResults.put = (async (value: Parameters<typeof db.operationResults.put>[0]) => {
      const key = await originalPut(value);
      resultWriteCompleted = true;
      return key;
    }) as typeof db.operationResults.put;
    db.outbox.update = (async (...args: Parameters<typeof db.outbox.update>) => {
      if (resultWriteCompleted) throw new Error('simulated local crash before terminal commit');
      return originalUpdate(...args);
    }) as typeof db.outbox.update;
    try {
      await expect(
        syncUntilBlocked(
          {
            db,
            transport: transport(ids.actorA, sender, seen),
            ownerId: 'sender-crash',
            now: () => now,
            leaseMs: 1_000,
          },
          { shopId: ids.shop, actorId: ids.actorA, deviceId: queued.deviceId },
        ),
      ).rejects.toThrow('simulated local crash before terminal commit');
    } finally {
      db.operationResults.put = originalPut;
      db.outbox.update = originalUpdate;
    }
    expect(await db.operationResults.get(queued.id)).toBeUndefined();
    expect(await db.outbox.get(queued.id)).toMatchObject({
      deliveryState: 'LEASED',
      businessOutcome: 'NONE',
    });

    now += 2_000;
    const resumed = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorA, sender, seen),
        ownerId: 'sender-restart',
        now: () => now,
        leaseMs: 1_000,
      },
      { shopId: ids.shop, actorId: ids.actorA, deviceId: queued.deviceId },
    );
    expect(resumed.processed).toBe(1);
    expect(calls).toBe(2);
    expect(semanticEnvelope(seen[1]!)).toEqual(semanticEnvelope(seen[0]!));
    expect(await db.operationResults.get(queued.id)).toMatchObject({ replayed: true });
    expect(await db.outbox.get(queued.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });
  });

  it('treats a late attempt result after reclaim as benign supersession', async () => {
    const queued = await enqueueOperation(db, request('a1000000-0000-4000-8000-000000000052'));
    await db.outbox.update(queued.id, { attemptCount: 3 });
    await db.deviceLaneMetadata.update(queued.id, { attemptCount: 3 });
    const secondTab = new ShopLocalDatabase(db.name);
    await secondTab.open();
    let now = Date.now();
    const sender: Send = async (operation) => {
      const reclaimAt = now + 60_001;
      await recoverExpiredLeases(secondTab, new Date(reclaimAt).toISOString());
      const reclaimed = await claimDeviceLaneHead(
        secondTab,
        ids.shop,
        ids.actorA,
        queued.deviceId,
        'sender-attempt-five',
        new Date(reclaimAt).toISOString(),
        60_000,
      );
      expect(reclaimed.kind).toBe('claimed');
      if (reclaimed.kind !== 'claimed') throw new Error('Expected reclaimed attempt five.');
      expect(reclaimed.operation.attemptCount).toBe(5);
      await persistClaimedResultForTest(
        secondTab,
        ids.shop,
        ids.actorA,
        operation.operationId,
        result(operation.operationId),
      );
      now = reclaimAt;
      return { kind: 'outcome', outcome: result(operation.operationId) };
    };
    try {
      await expect(
        syncUntilBlocked(
          {
            db,
            transport: transport(ids.actorA, sender),
            ownerId: 'sender-attempt-four',
            now: () => now,
            leaseMs: 60_000,
          },
          { shopId: ids.shop, actorId: ids.actorA, deviceId: queued.deviceId },
        ),
      ).resolves.toMatchObject({ processed: 0, blockReason: 'attempt_superseded' });
      expect(await db.outbox.get(queued.id)).toMatchObject({
        deliveryState: 'DELIVERED',
        attemptCount: 5,
        leaseOwner: null,
        businessOutcome: 'ACCEPTED',
      });
      expect(await db.operationResults.get(queued.id)).toMatchObject({
        businessOutcome: 'ACCEPTED',
        resultCode: 'sale_recorded',
        operationId: queued.operationId,
      });
    } finally {
      secondTab.close();
      await secondTab.delete();
    }
  });

  it('classifies old and legacy membership provenance without stalling the shared device lane', async () => {
    const membershipM1 = '76000000-0000-4000-8000-000000000101';
    const membershipM2 = '76000000-0000-4000-8000-000000000102';
    const operationA = 'a1000000-0000-4000-8000-000000000081';
    const operationLegacy = 'a1000000-0000-4000-8000-000000000082';
    const first = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      { ...request(operationA), membershipId: membershipM1 },
      new Date().toISOString(),
    );
    await setTestAuthority(db, ids.shop, ids.actorA, first.deviceId, membershipM2);
    const { actorMembershipId: _legacyProvenance, ...legacy } = {
      ...first,
      id: `${ids.shop}:${operationLegacy}`,
      operationId: operationLegacy,
      localSequence: 2,
    };
    void _legacyProvenance;
    await db.outbox.add(legacy);
    await seedDeviceLaneMetadataForTest(db, legacy);
    await db.deviceStates.update(`${ids.shop}:${first.deviceId}`, { nextLocalSequence: 3 });
    await db.syncMetadata.put({
      id: `local_sequence:${ids.shop}:${first.deviceId}`,
      shopId: ids.shop,
      updatedAt: '2026-10-09T10:00:00.000Z',
      value: 2,
    });
    const classified = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorA, acceptedSender),
        now: () => Date.now(),
      },
      {
        shopId: ids.shop,
        actorId: ids.actorA,
        deviceId: first.deviceId,
        membershipId: membershipM2,
      },
    );
    expect(classified).toMatchObject({ processed: 2, blockReason: 'empty' });
    expect(await db.outbox.get(first.id)).toMatchObject({
      actorMembershipId: membershipM1,
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
      lastTransportMessageCode: 'membership_provenance_unavailable',
    });
    expect(await db.outbox.get(legacy.id)).toMatchObject({
      deliveryState: 'LOCAL_RECOVERY',
      lastTransportMessageCode: 'legacy_membership_provenance_missing',
    });
    const second = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000083', ids.actorB),
      new Date().toISOString(),
    );
    await setTestAuthority(db, ids.shop, ids.actorB, first.deviceId);
    expect(second.deviceId).toBe(first.deviceId);
    expect(second.localSequence).toBe(3);
    const seen: OperationEnvelopeV1[] = [];
    const nextActor = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorB, acceptedSender, seen),
        now: () => Date.now(),
      },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: first.deviceId, membershipId: ids.actorB },
    );
    expect(nextActor.processed).toBe(1);
    expect(seen.map((row) => row.actorId)).toEqual([ids.actorB]);
  });

  it('drains revoked actor A before B and preserves A physical effects without actor reassignment', async () => {
    const membershipA = '76000000-0000-4000-8000-000000000111';
    const operationA = 'a1000000-0000-4000-8000-000000000091';
    const first = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      { ...request(operationA), membershipId: membershipA },
      new Date().toISOString(),
    );
    await setTestAuthority(db, ids.shop, ids.actorA, first.deviceId, membershipA, 'revoked');
    const revokedTransport = transport(ids.actorA, async () => ({
      kind: 'outcome',
      outcome: {
        ...result(operationA, 'needs_attention'),
        code: 'actor_membership_revoked',
      },
    }));
    const drained = await revokedActorDrain(
      { db, transport: revokedTransport, now: () => Date.now() },
      {
        shopId: ids.shop,
        actorId: ids.actorA,
        deviceId: first.deviceId,
        membershipId: membershipA,
      },
    );
    expect(drained).toMatchObject({ processed: 1, blockReason: 'empty' });
    expect(await db.outbox.get(first.id)).toMatchObject({
      actorId: ids.actorA,
      actorMembershipId: membershipA,
      deliveryState: 'DELIVERED',
      businessOutcome: 'NEEDS_ATTENTION',
    });
    expect(await db.operationResults.get(first.id)).toMatchObject({
      resultCode: 'actor_membership_revoked',
      businessOutcome: 'NEEDS_ATTENTION',
    });
    const physicalInputs = toSanitizedProjectionInputs(
      (await db.outbox.toArray()) as unknown as Record<string, unknown>[],
      [],
    );
    expect(physicalInputs[0]?.safeInput).toMatchObject({
      operationId: operationA,
      cashDeltaCents: '1200',
    });
    expect(physicalInputs[0]?.safeInput).not.toHaveProperty('actorId');
    const next = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000092', ids.actorB),
      new Date().toISOString(),
    );
    expect(next.deviceId).toBe(first.deviceId);
    expect(next.localSequence).toBe(first.localSequence + 1);
    const seenB: OperationEnvelopeV1[] = [];
    const progressed = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorB, acceptedSender, seenB),
        now: () => Date.now(),
      },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: first.deviceId, membershipId: ids.actorB },
    );
    expect(progressed.processed).toBe(1);
    expect(seenB.map((row) => row.actorId)).toEqual([ids.actorB]);
    expect(await db.outbox.get(first.id)).toMatchObject({
      actorId: ids.actorA,
      actorMembershipId: membershipA,
    });
  });

  it('evaluates each revoked row against its own historical membership after re-adds', async () => {
    const membershipM1 = '76000000-0000-4000-8000-000000000131';
    const membershipM2 = '76000000-0000-4000-8000-000000000132';
    const first = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      { ...request('a1000000-0000-4000-8000-000000000131'), membershipId: membershipM1 },
      new Date().toISOString(),
    );
    const second = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      { ...request('a1000000-0000-4000-8000-000000000132'), membershipId: membershipM2 },
      new Date().toISOString(),
    );
    await setTestAuthority(db, ids.shop, ids.actorA, first.deviceId, membershipM2, 'revoked');
    const seen: OperationEnvelopeV1[] = [];
    const drained = await revokedActorDrain(
      {
        db,
        transport: transport(ids.actorA, acceptedSender, seen),
        now: () => Date.now(),
      },
      {
        shopId: ids.shop,
        actorId: ids.actorA,
        deviceId: first.deviceId,
        // Deliberately reverse the server's order to prove each immutable row
        // selects its own exact membership rather than a global latest row.
        membershipIds: [membershipM2, membershipM1],
      },
    );
    expect(drained).toMatchObject({ processed: 2, blockReason: 'empty' });
    expect(seen.map((operation) => operation.actorMembershipId)).toEqual([
      membershipM1,
      membershipM2,
    ]);
    expect(await db.outbox.get(first.id)).toMatchObject({
      actorMembershipId: membershipM1,
      deliveryState: 'DELIVERED',
    });
    expect(await db.outbox.get(second.id)).toMatchObject({
      actorMembershipId: membershipM2,
      deliveryState: 'DELIVERED',
    });
  });

  it('moves a revoked row without enrollment proof to manual recovery so it cannot own the scheduler head', async () => {
    const membershipA = '76000000-0000-4000-8000-000000000121';
    const first = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      { ...request('a1000000-0000-4000-8000-000000000093'), membershipId: membershipA },
      new Date().toISOString(),
    );
    await setTestAuthority(db, ids.shop, ids.actorA, first.deviceId, membershipA, 'revoked');
    const denied = await revokedActorDrain(
      {
        db,
        transport: transport(ids.actorA, async () => ({
          kind: 'failure',
          failureClass: 'authorization',
          retryable: false,
          messageCode: 'authorization_denied',
        })),
        now: () => Date.now(),
      },
      {
        shopId: ids.shop,
        actorId: ids.actorA,
        deviceId: first.deviceId,
        membershipId: membershipA,
      },
    );
    expect(denied).toMatchObject({ processed: 1, blockReason: 'empty' });
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
      lastTransportMessageCode: 'revoked_preservation_unavailable',
    });
  });

  it('keeps an Owner-classified LOCAL_RECOVERY physical effect and lets Worker B sync N+1', async () => {
    const membershipA = '76000000-0000-4000-8000-000000000141';
    const operationId = 'a1000000-0000-4000-8000-000000000141';
    const first = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      {
        operationId,
        operationType: 'expense.record',
        payloadVersion: 2,
        shopId: ids.shop,
        actorId: ids.actorA,
        membershipId: membershipA,
        shopSessionId: ids.session,
        dependencyIds: [],
        bindingRole: 'worker',
        payload: {
          expenseId: 'a8000000-0000-4000-8000-000000000141',
          categoryCode: 'supplies',
          description: 'Supplies',
          amountCents: '1200',
          paymentSource: 'till_cash',
        },
      },
      new Date().toISOString(),
    );
    expect(
      await classifyOwnerRevokedHead(db, {
        shopId: ids.shop,
        deviceId: first.deviceId,
        operationId,
        actorId: ids.actorA,
        actorMembershipId: membershipA,
        localSequence: first.localSequence,
      }),
    ).toBe(true);
    const localRecovery = await db.outbox.get(first.id);
    expect(localRecovery).toMatchObject({
      actorId: ids.actorA,
      actorMembershipId: membershipA,
      deviceId: first.deviceId,
      localSequence: first.localSequence,
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
      lastTransportMessageCode: 'revoked_actor_unavailable_owner_verified',
    });
    expect(await db.operationResults.count()).toBe(0);
    const projection = toSanitizedProjectionInputs(
      [localRecovery as unknown as Record<string, unknown>],
      [],
    );
    expect(projection[0]?.safeInput).toMatchObject({
      operationId,
      cashDeltaCents: '-1200',
    });
    expect(JSON.stringify(projection)).not.toContain('private note');

    const next = await enqueueOperation(
      db,
      request('a1000000-0000-4000-8000-000000000142', ids.actorB),
      new Date().toISOString(),
    );
    expect(next.deviceId).toBe(first.deviceId);
    expect(next.localSequence).toBe(first.localSequence + 1);
    const seen: OperationEnvelopeV1[] = [];
    const progressed = await syncUntilBlocked(
      {
        db,
        transport: transport(ids.actorB, acceptedSender, seen),
        now: () => Date.now(),
      },
      { shopId: ids.shop, actorId: ids.actorB, deviceId: first.deviceId, membershipId: ids.actorB },
    );
    expect(progressed).toMatchObject({ processed: 1, blockReason: 'empty' });
    expect(seen.map((operation) => operation.actorId)).toEqual([ids.actorB]);
    expect(await db.outbox.get(first.id)).toMatchObject({
      actorId: ids.actorA,
      actorMembershipId: membershipA,
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
    });
    expect(await db.operationResults.get(first.id)).toBeUndefined();
  });
});

describe('Sprint 11.3 expense membership preservation (scheduler)', () => {
  const dbName = `sync-expense-rotation-${crypto.randomUUID()}`;
  let db: ShopLocalDatabase;
  const membershipOld = '76000000-0000-4000-8000-000000000201';
  const membershipNew = '76000000-0000-4000-8000-000000000202';
  const membershipOther = '76000000-0000-4000-8000-000000000203';

  beforeEach(() => {
    db = new ShopLocalDatabase(dbName + Math.random().toString(36).slice(2));
  });
  afterEach(async () => {
    db.close();
    await db.delete();
  });

  const expenseRequest = (operationId: string, bindingRole: 'owner' | 'worker' = 'worker') => ({
    operationId,
    operationType: 'expense.record',
    payloadVersion: 2,
    shopId: ids.shop,
    actorId: ids.actorA,
    shopSessionId: ids.session,
    dependencyIds: [],
    bindingRole,
    payload: {
      expenseId: crypto.randomUUID(),
      categoryCode: 'supplies',
      description: 'Supplies',
      amountCents: '500',
      paymentSource: 'till_cash',
    },
  });
  const revokedResult = (operationId: string) => ({
    ...result(operationId, 'needs_attention'),
    code: 'actor_membership_revoked',
  });
  const storeHistory = (membershipIds: string[]) =>
    db.syncMetadata.put(
      historicalMembershipRecord(ids.shop, ids.actorA, membershipIds, new Date().toISOString()),
    );
  const rotate = async (operationId: string) => {
    const first = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      { ...expenseRequest(operationId), membershipId: membershipOld },
      new Date().toISOString(),
    );
    await setTestAuthority(db, ids.shop, ids.actorA, first.deviceId, membershipNew);
    return first;
  };
  const sync = (deviceId: string, send: Send, seen: OperationEnvelopeV1[] = []) =>
    syncUntilBlocked(
      { db, transport: transport(ids.actorA, send, seen), now: () => Date.now() },
      { shopId: ids.shop, actorId: ids.actorA, deviceId, membershipId: membershipNew },
    );

  it('submits an Expense v2 row under a verified historical membership unchanged and keeps the server result', async () => {
    const first = await rotate('a1000000-0000-4000-8000-000000000301');
    await storeHistory([membershipOld]);
    const seen: OperationEnvelopeV1[] = [];
    const outcome = await sync(
      first.deviceId,
      async (operation) => ({ kind: 'outcome', outcome: revokedResult(operation.operationId) }),
      seen,
    );
    expect(outcome).toMatchObject({ processed: 1, blockReason: 'empty' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      operationId: first.operationId,
      actorId: ids.actorA,
      actorMembershipId: membershipOld,
      shopSessionId: ids.session,
    });
    expect(await db.outbox.get(first.id)).toMatchObject({
      actorMembershipId: membershipOld,
      deliveryState: 'DELIVERED',
      businessOutcome: 'NEEDS_ATTENTION',
    });
    expect(await db.operationResults.get(first.id)).toMatchObject({
      resultCode: 'actor_membership_revoked',
    });
  });

  it('keeps Expense v2 in LOCAL_RECOVERY, never submitted, when there is no verified historical proof (D-2)', async () => {
    const first = await rotate('a1000000-0000-4000-8000-000000000302');
    const seen: OperationEnvelopeV1[] = [];
    const outcome = await sync(first.deviceId, acceptedSender, seen);
    expect(outcome).toMatchObject({ processed: 1, blockReason: 'empty' });
    expect(seen).toEqual([]);
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
      lastTransportMessageCode: 'membership_provenance_unavailable',
    });
    expect(await db.operationResults.get(first.id)).toBeUndefined();
  });

  it('does not submit a membership that is not in the verified historical set', async () => {
    const first = await rotate('a1000000-0000-4000-8000-000000000303');
    await storeHistory([membershipOther]);
    const seen: OperationEnvelopeV1[] = [];
    await sync(first.deviceId, acceptedSender, seen);
    expect(seen).toEqual([]);
    expect(await db.outbox.get(first.id)).toMatchObject({ deliveryState: 'LOCAL_RECOVERY' });
  });

  it('never submits a Sale under a historical membership: the client Sale fence is unchanged (D-1)', async () => {
    const sale = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      { ...request('a1000000-0000-4000-8000-000000000304'), membershipId: membershipOld },
      new Date().toISOString(),
    );
    await setTestAuthority(db, ids.shop, ids.actorA, sale.deviceId, membershipNew);
    await storeHistory([membershipOld]);
    const seen: OperationEnvelopeV1[] = [];
    await sync(sale.deviceId, acceptedSender, seen);
    expect(seen).toEqual([]);
    expect(await db.outbox.get(sale.id)).toMatchObject({
      deliveryState: 'LOCAL_RECOVERY',
      lastTransportMessageCode: 'membership_provenance_unavailable',
    });
  });

  it('classifies a proof-less legacy Expense row without membership provenance as LOCAL_RECOVERY', async () => {
    const first = await rotate('a1000000-0000-4000-8000-000000000305');
    await storeHistory([membershipOld]);
    const { actorMembershipId: _removed, ...legacy } = {
      ...first,
      id: `${ids.shop}:a1000000-0000-4000-8000-000000000306`,
      operationId: 'a1000000-0000-4000-8000-000000000306',
      localSequence: 2,
    };
    void _removed;
    await db.outbox.add(legacy);
    await seedDeviceLaneMetadataForTest(db, legacy);
    await db.deviceStates.update(`${ids.shop}:${first.deviceId}`, { nextLocalSequence: 3 });
    const seen: OperationEnvelopeV1[] = [];
    await sync(
      first.deviceId,
      async (operation) => ({
        kind: 'outcome',
        outcome: revokedResult(operation.operationId),
      }),
      seen,
    );
    expect(seen.map((operation) => operation.operationId)).toEqual([first.operationId]);
    expect(await db.outbox.get(legacy.id)).toMatchObject({
      deliveryState: 'LOCAL_RECOVERY',
      lastTransportMessageCode: 'legacy_membership_provenance_missing',
    });
  });

  it('turns an authorization failure in preservation mode into LOCAL_RECOVERY and releases the lane', async () => {
    const first = await rotate('a1000000-0000-4000-8000-000000000307');
    await storeHistory([membershipOld]);
    const second = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      { ...request('a1000000-0000-4000-8000-000000000308'), membershipId: membershipNew },
      new Date().toISOString(),
    );
    const seen: OperationEnvelopeV1[] = [];
    const outcome = await sync(
      first.deviceId,
      async (operation) =>
        operation.operationId === first.operationId
          ? {
              kind: 'failure',
              failureClass: 'authorization',
              retryable: false,
              messageCode: 'authorization_denied',
            }
          : { kind: 'outcome', outcome: result(operation.operationId) },
      seen,
    );
    expect(outcome.processed).toBe(2);
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'LOCAL_RECOVERY',
      lastTransportMessageCode: 'revoked_preservation_unavailable',
    });
    expect(second.localSequence).toBe(first.localSequence + 1);
    expect(await db.outbox.get(second.id)).toMatchObject({ deliveryState: 'DELIVERED' });
  });
});
