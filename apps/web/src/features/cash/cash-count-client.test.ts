import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { OutboxRecord } from '@avyl/sync';
import { ShopLocalDatabase } from '../../data/local/database';
import {
  cashTextToCents,
  countLocalPendingCashOperations,
  currentCashVisibilityLease,
  localPhysicalOperationAttestationSchema,
  recoverCashCount,
  recoverSessionClose,
  submitCashCount,
} from './cash-count-client';

const shop = 'a1000000-0000-4000-8000-000000000001';
const actor = 'a2000000-0000-4000-8000-000000000001';
const session = 'a3000000-0000-4000-8000-000000000001';
const otherSession = 'a3000000-0000-4000-8000-000000000002';
const now = new Date().toISOString();
const databases: ShopLocalDatabase[] = [];

afterEach(async () => {
  await Promise.all(
    databases.splice(0).map(async (db) => {
      db.close();
      await db.delete();
    }),
  );
});

async function createDb() {
  const db = new ShopLocalDatabase(`cash-count-attestation-${crypto.randomUUID()}`);
  databases.push(db);
  await db.open();
  return db;
}

function operation(
  operationId: string,
  deliveryState: OutboxRecord['deliveryState'],
  businessOutcome: OutboxRecord['businessOutcome'] = 'NONE',
  shopSessionId = session,
  actorId = actor,
): OutboxRecord {
  return {
    id: `${shop}:${operationId}`,
    envelopeVersion: 1,
    operationId,
    operationType: 'expense.record',
    payloadVersion: 1,
    shopId: shop,
    actorId,
    deviceId: 'a5000000-0000-4000-8000-000000000001',
    localSequence: Number.parseInt(operationId.slice(-4), 16),
    shopSessionId,
    clientCreatedAt: now,
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {},
    deliveryState,
    businessOutcome,
    leaseOwner: null,
    leaseExpiresAt: null,
    attemptCount: 0,
    nextRetryAt: null,
    lastAttemptAt: null,
    lastTransportClass: null,
    lastTransportMessageCode: null,
    createdAt: now,
    authorityVerifiedAt: null,
  };
}

describe('cashTextToCents', () => {
  it.each([
    ['0', '0'],
    ['0.00', '0'],
    ['150', '15000'],
    ['150.5', '15050'],
    ['150.05', '15005'],
    ['92233720368547758.07', '9223372036854775807'],
  ])('parses %s as integer cents', (text, expected) => {
    expect(cashTextToCents(text)).toBe(expected);
  });

  it.each(['', '-0.01', '+1', '01.00', '1.001', '1e2', '92233720368547758.08', 'R150'])(
    'rejects invalid amount %s',
    (text) => {
      expect(cashTextToCents(text)).toBeNull();
    },
  );
});

describe('local physical operation attestation', () => {
  it('accepts an explicit all-zero state summary and rejects malformed or unknown state counts', () => {
    const zero = {
      queued: 0,
      leased: 0,
      awaitingDependencies: 0,
      needsAttention: 0,
      rejected: 0,
      localRecovery: 0,
    };
    expect(localPhysicalOperationAttestationSchema.parse(zero)).toEqual(zero);
    expect(localPhysicalOperationAttestationSchema.safeParse({ ...zero, mystery: 0 }).success).toBe(
      false,
    );
    expect(localPhysicalOperationAttestationSchema.safeParse({ ...zero, queued: -1 }).success).toBe(
      false,
    );
    expect(
      localPhysicalOperationAttestationSchema.safeParse({ ...zero, queued: 1.5 }).success,
    ).toBe(false);
    expect(
      localPhysicalOperationAttestationSchema.safeParse({ ...zero, rejected: 10_001 }).success,
    ).toBe(false);
  });

  it('counts each state for this device and current session across actors', async () => {
    const db = await createDb();
    await db.outbox.bulkPut([
      operation('b1000000-0000-4000-8000-000000000001', 'QUEUED'),
      operation(
        'b1000000-0000-4000-8000-000000000008',
        'QUEUED',
        'NONE',
        session,
        'a2000000-0000-4000-8000-000000000002',
      ),
      operation('b1000000-0000-4000-8000-000000000002', 'LEASED'),
      operation('b1000000-0000-4000-8000-000000000003', 'AWAITING_DEPENDENCIES'),
      operation('b1000000-0000-4000-8000-000000000004', 'DELIVERED', 'NEEDS_ATTENTION'),
      operation('b1000000-0000-4000-8000-000000000005', 'DELIVERED', 'REJECTED'),
      operation('b1000000-0000-4000-8000-000000000006', 'LOCAL_RECOVERY'),
      operation('b1000000-0000-4000-8000-000000000007', 'QUEUED', 'NONE', otherSession),
    ]);

    await expect(countLocalPendingCashOperations(db, shop, session)).resolves.toEqual({
      queued: 2,
      leased: 1,
      awaitingDependencies: 1,
      needsAttention: 1,
      rejected: 1,
      localRecovery: 1,
    });
  });

  it.each(['QUEUED', 'LEASED', 'AWAITING_DEPENDENCIES'] as const)(
    'blocks normal submission when this device sees %s cash work',
    async (deliveryState) => {
      const db = await createDb();
      await db.outbox.add(operation('b1000000-0000-4000-8000-000000000009', deliveryState));
      await expect(
        submitCashCount({
          client: {} as never,
          db,
          shopId: shop,
          actorId: actor,
          membershipId: actor,
          deviceId: 'a5000000-0000-4000-8000-000000000001',
          sessionId: session,
          attemptId: 'a9000000-0000-4000-8000-000000000001',
          context: {
            sessionId: session,
            closingAttemptSeq: 1,
            visibilityGeneration: 1,
            contextId: 'aa000000-0000-4000-8000-000000000001',
          },
          countedCents: '0',
        }),
      ).rejects.toThrow('Sync pending cash work before counting.');
    },
  );
});

describe('cash visibility lease', () => {
  it('expires by monotonic elapsed time and only accepts the exact shop/session grant', () => {
    const grant = {
      state: 'CASH_VISIBLE_ACTIVE',
      leaseSeconds: 30,
    } as const;
    const lease = {
      shopId: shop,
      sessionId: session,
      value: grant,
      verifiedAtMonotonic: 100,
    };
    expect(currentCashVisibilityLease(lease, shop, session, 30_099)).toEqual(grant);
    expect(currentCashVisibilityLease(lease, shop, session, 30_100)).toBeNull();
    expect(currentCashVisibilityLease(lease, shop, otherSession, 1_000)).toBeNull();
    expect(currentCashVisibilityLease(lease, 'another-shop', session, 1_000)).toBeNull();
    expect(currentCashVisibilityLease(lease, shop, session, 99)).toBeNull();
  });
});

describe('uncertain close recovery', () => {
  it('reads the canonical close result and never submits a second close', async () => {
    const rpcCalls: string[] = [];
    const client = {
      rpc: async (name: string) => {
        rpcCalls.push(name);
        return {
          data: { closeId: 'b3000000-0000-4000-8000-000000000001', state: 'closed' },
          error: null,
        };
      },
    } as never;
    await expect(
      recoverSessionClose({ client, shopId: shop, sessionId: session }),
    ).resolves.toEqual({
      state: 'closed',
      result: { closeId: 'b3000000-0000-4000-8000-000000000001', state: 'closed' },
    });
    expect(rpcCalls).toEqual(['get_session_close_result']);
  });

  it('keeps an unconfirmed close unknown when no canonical result exists', async () => {
    const client = {
      rpc: async () => ({ data: null, error: null }),
    } as never;
    await expect(
      recoverSessionClose({ client, shopId: shop, sessionId: session }),
    ).resolves.toEqual({ state: 'unknown' });
  });
});

describe('uncertain cash count recovery', () => {
  it('resolves a committed count by its saved operation identity without resubmitting', async () => {
    const db = await createDb();
    const attemptId = 'b4000000-0000-4000-8000-000000000001';
    const operationId = 'b5000000-0000-4000-8000-000000000001';
    const device = 'a5000000-0000-4000-8000-000000000001';
    const membership = 'a6000000-0000-4000-8000-000000000001';
    await db.inventoryOperationAttempts.put({
      shopId: shop,
      actorId: actor,
      attemptId,
      operationId,
      operationType: 'cash.count',
      payloadVersion: 2,
      deviceId: device,
      localSequence: 1,
      shopSessionId: session,
      membershipId: membership,
      envelope: {
        payload: {
          countId: 'b6000000-0000-4000-8000-000000000001',
          countedCents: '12345',
          localPhysicalOperationAttestation: {
            queued: 0,
            leased: 0,
            awaitingDependencies: 0,
            needsAttention: 2,
            rejected: 0,
            localRecovery: 0,
          },
        },
      },
      state: 'SUBMITTED',
      terminalOutcome: null,
      resultCode: null,
      createdAt: now,
      submittedAt: now,
      closedAt: null,
    });
    await db.inventoryAttemptRecoveryIndex.put({
      shopId: shop,
      attemptId,
      operationId,
      operationType: 'cash.count',
      originActorId: actor,
      deviceId: device,
      state: 'SUBMITTED',
      ownerState: 'open',
      createdAt: now,
      submittedAt: now,
      safeStatusCode: null,
    });
    const rpcCalls: string[] = [];
    const client = {
      rpc: async (name: string) => {
        rpcCalls.push(name);
        if (name === 'get_cash_count_submit_status')
          return { data: { state: 'accepted', code: 'cash_counted' }, error: null };
        if (name === 'get_cash_count_result')
          return {
            data: {
              visibility: 'revealed_post_count',
              sessionId: session,
              closingAttemptSeq: 1,
              countId: 'b6000000-0000-4000-8000-000000000001',
              expectedCents: '10000',
              countedCents: '12345',
              varianceCents: '2345',
            },
            error: null,
          };
        throw new Error(`Unexpected RPC ${name}`);
      },
    } as never;

    await expect(
      recoverCashCount({ client, db, shopId: shop, actorId: actor, attemptId }),
    ).resolves.toMatchObject({ state: 'accepted', result: { countedCents: '12345' } });
    expect(rpcCalls).toEqual(['get_cash_count_submit_status', 'get_cash_count_result']);
    const stored = await db.inventoryOperationAttempts.get([shop, actor, attemptId]);
    expect(stored).toMatchObject({ state: 'TERMINAL', terminalOutcome: 'ACCEPTED' });
  });
});
