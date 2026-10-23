import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutboxRecord } from '@avyl/sync';
import { ShopLocalDatabase } from '../../data/local/database';
import {
  listResolutionAttemptsForSubject,
  type FrozenTransport,
} from '../../data/local/resolution-journal';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import {
  additionalAttentionCount,
  readOwnWorkerSavedItemStatuses,
} from '../../routes/worker/saved-item-data';
import type { RawTransportResult } from './outcome';
import { sendRecoveryClaim, type WorkerClaimContext } from './worker-claim';
import { deriveTabletReference } from './tablet-reference';

const shop = '53000000-0000-4000-8000-0000000000a1';
const actor = '63000000-0000-4000-8000-0000000000a1';
const otherActor = '63000000-0000-4000-8000-0000000000b2';
const membership = '73000000-0000-4000-8000-0000000000a1';
const session = '83000000-0000-4000-8000-0000000000a1';
const claimId = '93000000-0000-4000-8000-0000000000c1';
const otherClaimId = '93000000-0000-4000-8000-0000000000c2';
const HASH = 'b'.repeat(64);
const op = (n: number) => `43000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let db: ShopLocalDatabase;
let context: WorkerClaimContext;

function outcome(
  operationId: string,
  state: 'accepted' | 'rejected',
  code: string,
  entityId: string | null = claimId,
): RawTransportResult {
  return {
    kind: 'response',
    httpStatus: 200,
    bodyText: JSON.stringify({
      kind: 'result',
      operationId,
      state,
      code,
      metadata: entityId ? { entity_refs: [{ type: 'local_recovery_claim', id: entityId }] } : {},
      payloadHash: HASH,
      receivedAt: '2026-10-22T08:00:00.000Z',
      processedAt: '2026-10-22T08:00:01.000Z',
      replayed: false,
    }),
  };
}

/** A transport that answers through `respond` and records every frozen envelope it was given. */
function fakeTransport(respond: (envelope: Record<string, unknown>) => RawTransportResult) {
  const sent: Record<string, unknown>[] = [];
  const transport: FrozenTransport = (envelope) => {
    sent.push(envelope as Record<string, unknown>);
    return { result: Promise.resolve(respond(envelope as Record<string, unknown>)) };
  };
  return { transport, sent };
}
const accepting = () =>
  fakeTransport((envelope) =>
    outcome(String(envelope.operationId), 'accepted', 'recovery_claim_registered'),
  );

async function putRow(
  operationId: string,
  overrides: Partial<OutboxRecord> = {},
  createdAt = '2026-10-21T10:00:00.000Z',
) {
  await db.outbox.put({
    id: `${shop}:${operationId}`,
    envelopeVersion: 1,
    operationId,
    operationType: 'expense.record',
    payloadVersion: 2,
    shopId: shop,
    actorId: actor,
    deviceId: context.deviceId,
    localSequence: 900 + Number(operationId.slice(-4)),
    shopSessionId: session,
    clientCreatedAt: '2026-10-21T12:00:00+02:00',
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      expenseId: '13000000-0000-4000-8000-000000000011',
      categoryCode: 'supplies',
      description: 'Shop supplies',
      amountCents: '1200',
      paymentSource: 'till_cash',
    },
    actorMembershipId: membership,
    authorityVerifiedAt: null,
    deliveryState: 'LOCAL_RECOVERY',
    businessOutcome: 'NONE',
    leaseOwner: null,
    leaseExpiresAt: null,
    attemptCount: 1,
    nextRetryAt: null,
    lastAttemptAt: null,
    lastTransportClass: null,
    lastTransportMessageCode: 'membership_provenance_unavailable',
    createdAt,
    ...overrides,
  } as OutboxRecord);
}
const status = async (operationId: string) =>
  (await readOwnWorkerSavedItemStatuses(db, shop, actor, operationId))[0];

beforeEach(async () => {
  db = new ShopLocalDatabase(`worker-claim-${crypto.randomUUID()}`);
  const authority = await seedTestEnqueueAuthority(db, {
    shopId: shop,
    actorId: actor,
    membershipId: membership,
    shopSessionId: session,
    bindingRole: 'worker',
  });
  await db.authContexts.update('current', { operationalState: 'ready' });
  const auth = (await db.authContexts.get('current'))!;
  context = {
    shopId: shop,
    actorId: actor,
    deviceId: authority.deviceId,
    membershipId: membership,
    authGeneration: auth.generation,
    shopSessionId: session,
  };
});
afterEach(async () => {
  db.close();
  await db.delete();
});

describe('Worker saved-item status reader (design §6.1, §5.3)', () => {
  it('W-T17 LOCAL_RECOVERY, faulted and open-claim rows older than the newest 20 stay listed', async () => {
    for (let n = 1; n <= 22; n++)
      await putRow(
        op(n),
        { deliveryState: 'QUEUED', attemptCount: 0, lastTransportMessageCode: null },
        `2026-10-21T10:${String(n).padStart(2, '0')}:00.000Z`,
      );
    await putRow(op(100), {}, '2026-10-01T10:00:00.000Z');
    await putRow(
      op(101),
      {
        deliveryState: 'DELIVERED',
        businessOutcome: 'ACCEPTED',
        resolutionObservationFaults: {
          [`operation:${op(101)}` as const]: 'resolution_regression_observed',
        },
      },
      '2026-10-01T09:00:00.000Z',
    );
    await putRow(op(102), { deliveryState: 'QUEUED' }, '2026-09-01T09:00:00.000Z');
    const items = await readOwnWorkerSavedItemStatuses(db, shop, actor);
    const ids = items.map((item) => item.operationId);
    expect(items).toHaveLength(22);
    expect(ids).toContain(op(100));
    expect(ids).toContain(op(101));
    expect(ids).not.toContain(op(102));
    expect(ids).not.toContain(op(1));
    expect(items.find((item) => item.operationId === op(101))?.headline).toBe('integrity_alarm');
    // The accepted faulted row is not in the inspection's recovery/attention count (design §6.4).
    expect(additionalAttentionCount(items)).toBe(1);
  });

  it('W-T14 never returns another actor’s row or another shop’s row', async () => {
    await putRow(op(1), { actorId: otherActor });
    expect(await status(op(1))).toBeUndefined();
    expect(await readOwnWorkerSavedItemStatuses(db, shop, otherActor, op(1))).toEqual([]);
    expect(
      await readOwnWorkerSavedItemStatuses(db, '53000000-0000-4000-8000-0000000000ff', actor),
    ).toEqual([]);
  });

  it('derives the tablet reference and the local view from the stored row', async () => {
    await putRow(op(7));
    const item = (await status(op(7)))!;
    expect(item.headline).toBe('local_recovery');
    expect(item.tabletReference).toBe(deriveTabletReference(context.deviceId, 907));
    expect(item.localView).toEqual({
      kind: 'expense',
      amountCents: '1200',
      paymentSource: 'till_cash',
    });
    expect(item.typeLabel).toBe('Expense');
    expect(item.totalCents).toBe('1200');
  });
});

describe('Worker recovery claim adapter (design §11.5, W-WF4)', () => {
  it('registers an accepted claim and freezes the original envelope with the tablet reference', async () => {
    await putRow(op(1));
    const { transport, sent } = accepting();
    expect(await sendRecoveryClaim(db, context, op(1), transport)).toEqual({ kind: 'registered' });
    expect(sent).toHaveLength(1);
    const payload = sent[0]!.payload as Record<string, unknown>;
    expect(sent[0]!.operationType).toBe('recovery.claim_submit');
    expect((payload.claimEnvelope as Record<string, unknown>).operationId).toBe(op(1));
    expect((payload.claimEnvelope as Record<string, unknown>).actorMembershipId).toBe(membership);
    expect(payload.deviceRecoveryCode).toBe(deriveTabletReference(context.deviceId, 901));
    const row = (await db.outbox.get(`${shop}:${op(1)}`))!;
    expect(row.claimRegisteredId).toBe(claimId);
    // Projection facts are untouched by registration (13.3 §13).
    expect(row.deliveryState).toBe('LOCAL_RECOVERY');
    expect((await status(op(1)))!.headline).toBe('claim_submitted');
  });

  it('treats claim_already_registered as registered', async () => {
    await putRow(op(2));
    const { transport } = fakeTransport((envelope) =>
      outcome(String(envelope.operationId), 'rejected', 'claim_already_registered'),
    );
    expect(await sendRecoveryClaim(db, context, op(2), transport)).toEqual({ kind: 'registered' });
    expect((await db.outbox.get(`${shop}:${op(2)}`))!.claimRegisteredId).toBe(claimId);
  });

  it('records claim_key_conflict as a persistent conflict, never as registration', async () => {
    await putRow(op(3));
    const { transport } = fakeTransport((envelope) =>
      outcome(String(envelope.operationId), 'rejected', 'claim_key_conflict', otherClaimId),
    );
    expect(await sendRecoveryClaim(db, context, op(3), transport)).toEqual({ kind: 'conflict' });
    const row = (await db.outbox.get(`${shop}:${op(3)}`))!;
    expect(row.claimRegisteredId).toBeUndefined();
    expect(row.claimConflictId).toBe(otherClaimId);
    expect((await status(op(3)))!.headline).toBe('integrity_alarm');
  });

  it('W-T18 an unreadable stored envelope makes no attempt and no RPC', async () => {
    await putRow(op(4), { timezone: 'UTC' as 'Africa/Johannesburg' });
    expect((await status(op(4)))!.headline).toBe('claim_envelope_unreadable');
    const { transport, sent } = accepting();
    expect(await sendRecoveryClaim(db, context, op(4), transport)).toEqual({
      kind: 'unavailable',
    });
    expect(sent).toHaveLength(0);
    expect(
      await listResolutionAttemptsForSubject(db, shop, actor, `claim_source:${op(4)}`),
    ).toEqual([]);
  });

  it('an uncertain send stays unconfirmed and the resend sends the identical frozen envelope', async () => {
    await putRow(op(5));
    let first = true;
    const { transport, sent } = fakeTransport((envelope) => {
      if (first) {
        first = false;
        return { kind: 'network_error' };
      }
      return outcome(String(envelope.operationId), 'accepted', 'recovery_claim_registered');
    });
    expect(await sendRecoveryClaim(db, context, op(5), transport)).toEqual({
      kind: 'unconfirmed',
    });
    expect((await status(op(5)))!.headline).toBe('claim_unconfirmed');
    expect(await sendRecoveryClaim(db, context, op(5), transport)).toEqual({ kind: 'registered' });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(
      await listResolutionAttemptsForSubject(db, shop, actor, `claim_source:${op(5)}`),
    ).toHaveLength(1);
  });

  it('DUP-T1 a double tap prepares one attempt and makes one RPC', async () => {
    await putRow(op(6));
    let release: (value: RawTransportResult) => void = () => undefined;
    const sent: unknown[] = [];
    const transport: FrozenTransport = (envelope) => {
      sent.push(envelope);
      return {
        result: new Promise<RawTransportResult>((resolve) => {
          release = resolve;
        }),
      };
    };
    const firstSend = sendRecoveryClaim(db, context, op(6), transport);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const second = await sendRecoveryClaim(db, context, op(6), transport);
    expect(second).toEqual({ kind: 'unconfirmed' });
    release(
      outcome(
        String((sent[0] as { operationId: string }).operationId),
        'accepted',
        'recovery_claim_registered',
      ),
    );
    expect(await firstSend).toEqual({ kind: 'registered' });
    expect(sent).toHaveLength(1);
    expect(
      await listResolutionAttemptsForSubject(db, shop, actor, `claim_source:${op(6)}`),
    ).toHaveLength(1);
  });

  it('a failed local registration write shows unconfirmed and is re-applied without an RPC', async () => {
    await putRow(op(8));
    const { transport, sent } = accepting();
    // A stale auth generation: the journal records the result, the registration write refuses.
    expect(
      await sendRecoveryClaim(
        db,
        { ...context, authGeneration: context.authGeneration + 1 },
        op(8),
        transport,
      ),
    ).toEqual({ kind: 'unconfirmed' });
    const pending = (await status(op(8)))!;
    expect(pending.headline).toBe('claim_unconfirmed');
    expect(pending.pendingRegistration?.resultEntityId).toBe(claimId);
    expect(await sendRecoveryClaim(db, context, op(8), transport)).toEqual({ kind: 'registered' });
    expect(sent).toHaveLength(1);
    expect((await status(op(8)))!.headline).toBe('claim_submitted');
  });

  it('resolution_session_stale is conclusive and the row stays kept on this tablet', async () => {
    await putRow(op(9));
    const { transport } = fakeTransport((envelope) =>
      outcome(String(envelope.operationId), 'rejected', 'resolution_session_stale', null),
    );
    expect(await sendRecoveryClaim(db, context, op(9), transport)).toEqual({
      kind: 'session_stale',
    });
    expect((await status(op(9)))!.headline).toBe('local_recovery');
  });

  it('refuses to send for a registered row, a non-recovery row or another actor', async () => {
    await putRow(op(10), { claimRegisteredId: claimId });
    await putRow(op(11), { deliveryState: 'QUEUED' });
    await putRow(op(12), { actorId: otherActor });
    const { transport, sent } = accepting();
    for (const id of [op(10), op(11), op(12)])
      expect(await sendRecoveryClaim(db, context, id, transport)).toEqual({ kind: 'unavailable' });
    expect(sent).toHaveLength(0);
  });
});
