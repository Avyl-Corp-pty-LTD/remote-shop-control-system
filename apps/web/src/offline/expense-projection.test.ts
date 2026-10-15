import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from '../data/local/database';
import { confirmExpenseAttempt, prepareExpenseAttempt } from '../data/local/expense-attempts';
import type { WorkerPullSource } from '../data/remote/sync-pull';
import { persistClaimedResultForTest, seedTestEnqueueAuthority } from '../test/support/enqueue';
import { refreshAndRebase } from './projection-coordinator';

const shop = '5f2ecaa2-90f0-4b77-9f4a-857102ae93c1';
const actor = '5f2ecaa2-90f0-4b77-9f4a-857102ae93c2';
const membership = '5f2ecaa2-90f0-4b77-9f4a-857102ae93c6';
const sessionA = '5f2ecaa2-90f0-4b77-9f4a-857102ae93c3';
const sessionB = '5f2ecaa2-90f0-4b77-9f4a-857102ae93c4';
const instant = '2026-10-12T08:00:00.000Z';

/** Real Dexie, real attempts/outbox, real projection coordinator; only the server pull is scripted. */
describe('Worker expense projection through the real local stack', () => {
  let db: ShopLocalDatabase;
  let authorization: Awaited<ReturnType<typeof seedTestEnqueueAuthority>>;
  const server = {
    activeSession: sessionA,
    expectedCents: '1000',
    cashMovementOperationIds: [] as string[],
  };
  const source = (): WorkerPullSource => ({
    catalogue: async () => [],
    sessions: async () => [
      ...(server.activeSession === sessionB
        ? [
            {
              id: sessionA,
              shop_id: shop,
              state: 'closed' as const,
              business_date: '2026-10-11',
              opened_at: instant,
              created_at: instant,
            },
          ]
        : []),
      {
        id: server.activeSession,
        shop_id: shop,
        state: 'active' as const,
        business_date: '2026-10-12',
        opened_at: instant,
        created_at: instant,
      },
    ],
    inventory: async () => ({ balances: [], movements: [] }),
    cash: async () => ({
      position: {
        shop_id: shop,
        shop_session_id: server.activeSession,
        state: 'active' as const,
        expected_cash_cents: server.expectedCents,
        basis_cents: '1000',
        movement_net_cents: '0',
      },
      movements: server.cashMovementOperationIds.map((operation_id) => ({
        shop_id: shop,
        operation_id,
      })),
    }),
  });
  const project = () => refreshAndRebase(db, source(), shop, new Date().toISOString());

  async function queuedExpense(amountCents: string, sequenceSession = sessionA) {
    const prepared = await prepareExpenseAttempt(db, {
      shopId: shop,
      actorId: actor,
      attemptId: crypto.randomUUID(),
      membershipId: membership,
      sessionId: sequenceSession,
      categoryCode: 'supplies',
      amountCents,
    });
    return {
      prepared: prepared.attempt,
      confirm: () =>
        confirmExpenseAttempt(db, {
          shopId: shop,
          actorId: actor,
          attemptId: prepared.attempt.attemptId,
          authorization,
        }),
    };
  }
  const result = (
    operationId: string,
    state: 'accepted' | 'needs_attention' | 'rejected',
    code: string,
  ) => ({
    kind: 'result' as const,
    operationId,
    state,
    code,
    metadata: {},
    payloadHash: 'a'.repeat(64),
    receivedAt: instant,
    processedAt: instant,
    replayed: false,
  });

  beforeEach(async () => {
    db = new ShopLocalDatabase(`expense-projection-${crypto.randomUUID()}`);
    authorization = await seedTestEnqueueAuthority(db, {
      shopId: shop,
      actorId: actor,
      membershipId: membership,
      shopSessionId: sessionA,
      bindingRole: 'worker',
    });
    server.activeSession = sessionA;
    server.expectedCents = '1000';
    server.cashMovementOperationIds = [];
  });
  afterEach(async () => {
    db.close();
    await db.delete();
  });

  it('PREPARED has zero projection effect; the queued outbox row reduces expected cash once', async () => {
    const draft = await queuedExpense('300');
    const before = await project();
    expect(before.cash.projectedCurrentCashCents).toBe('1000');
    expect(before.cash.currentCashOverlayCents).toBe('0');
    await draft.confirm();
    const after = await project();
    expect(after.cash.projectedCurrentCashCents).toBe('700');
    expect(after.cash.currentCashOverlayCents).toBe('-300');
    expect(after.cash.currentUnresolvedCashCents).toBe('0');
    // Re-projecting is a rebase, not an accumulation.
    expect((await project()).cash.projectedCurrentCashCents).toBe('700');
  });

  it('settles an accepted expense exactly once when its movement is observed', async () => {
    const draft = await queuedExpense('300');
    const { operation } = await draft.confirm();
    await persistClaimedResultForTest(
      db,
      shop,
      actor,
      operation.operationId,
      result(operation.operationId, 'accepted', 'expense_recorded'),
    );
    // Accepted but the authoritative movement is not observed yet: the local effect remains.
    expect((await project()).cash.projectedCurrentCashCents).toBe('700');
    // The authoritative base now includes the movement: pending contribution is removed, not added again.
    server.expectedCents = '700';
    server.cashMovementOperationIds = [operation.operationId];
    const settled = await project();
    expect(settled.cash.projectedCurrentCashCents).toBe('700');
    expect(settled.cash.currentCashOverlayCents).toBe('0');
    // The proof is durable: a later pull that omits the movement list keeps it settled.
    server.cashMovementOperationIds = [];
    expect((await project()).cash.projectedCurrentCashCents).toBe('700');
  });

  it.each([
    ['needs_attention', 'session_not_active'],
    ['needs_attention', 'session_unresolved'],
    ['needs_attention', 'actor_membership_revoked'],
    ['needs_attention', 'not_authorized'],
    ['rejected', 'not_authorized'],
  ] as const)(
    'keeps a zero-effect %s / %s as an unresolved current effect and never restores cash',
    async (state, code) => {
      const draft = await queuedExpense('300');
      const { operation } = await draft.confirm();
      await persistClaimedResultForTest(
        db,
        shop,
        actor,
        operation.operationId,
        result(operation.operationId, state, code),
      );
      const projected = await project();
      expect(projected.cash.projectedCurrentCashCents).toBe('700');
      expect(projected.cash.currentUnresolvedCashCents).toBe('-300');
      expect(projected.cash.historicalUnresolvedCashCents).toBe('0');
    },
  );

  it('moves an unresolved effect to the historical bucket when the session changes, never into current cash and never twice', async () => {
    const draft = await queuedExpense('300');
    const { operation } = await draft.confirm();
    await persistClaimedResultForTest(
      db,
      shop,
      actor,
      operation.operationId,
      result(operation.operationId, 'needs_attention', 'session_not_active'),
    );
    server.activeSession = sessionB;
    const projected = await project();
    expect(projected.cash.sessionId).toBe(sessionB);
    expect(projected.cash.projectedCurrentCashCents).toBe('1000');
    expect(projected.cash.currentUnresolvedCashCents).toBe('0');
    expect(projected.cash.historicalUnresolvedCashCents).toBe('-300');
    expect(projected.cash.historicalUnresolvedCashBySession).toEqual({ [sessionA]: '-300' });
  });

  it('another Worker on the same tablet still sees the shop-level physical effect without the attempt', async () => {
    const draft = await queuedExpense('300');
    await draft.confirm();
    const otherActor = '5f2ecaa2-90f0-4b77-9f4a-857102ae93c9';
    await seedTestEnqueueAuthority(db, {
      shopId: shop,
      actorId: otherActor,
      membershipId: '5f2ecaa2-90f0-4b77-9f4a-857102ae93ca',
      shopSessionId: sessionA,
      bindingRole: 'worker',
    });
    expect((await project()).cash.projectedCurrentCashCents).toBe('700');
    expect(
      await db.expenseAttempts
        .where('[shopId+actorId+state]')
        .equals([shop, otherActor, 'PREPARED'])
        .count(),
    ).toBe(0);
  });
});
