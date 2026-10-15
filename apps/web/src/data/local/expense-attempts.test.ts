import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_DATABASE_VERSION, ShopLocalDatabase } from './database';
import {
  cancelExpenseAttempt,
  confirmExpenseAttempt,
  countPreparedExpenseAttempts,
  ExpenseAttemptConflictError,
  ExpenseAttemptInvalidError,
  ExpenseConfirmRefusedError,
  getExpenseAttempt,
  listPreparedExpenseAttempts,
  prepareExpenseAttempt,
  type PrepareExpenseAttemptInput,
} from './expense-attempts';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import { enqueueOperation } from './outbox-repository';

const shop = '10000000-0000-4000-8000-0000000000a1';
const actorA = '20000000-0000-4000-8000-0000000000a1';
const actorB = '20000000-0000-4000-8000-0000000000b2';
const membershipA = '30000000-0000-4000-8000-0000000000a1';
const membershipB = '30000000-0000-4000-8000-0000000000b2';
const session = '40000000-0000-4000-8000-0000000000a1';
const newerSession = '40000000-0000-4000-8000-0000000000a2';

describe('prepared Worker expense attempts', () => {
  let db: ShopLocalDatabase;
  const peers: ShopLocalDatabase[] = [];
  let authorization: Awaited<ReturnType<typeof seedTestEnqueueAuthority>>;

  const input = (
    overrides: Partial<PrepareExpenseAttemptInput> = {},
  ): PrepareExpenseAttemptInput => ({
    shopId: shop,
    actorId: actorA,
    attemptId: crypto.randomUUID(),
    membershipId: membershipA,
    sessionId: session,
    categoryCode: 'purchase_transport',
    amountCents: '1250',
    ...overrides,
  });
  const seed = (actorId = actorA, membershipId = membershipA) =>
    seedTestEnqueueAuthority(db, {
      shopId: shop,
      actorId,
      membershipId,
      shopSessionId: session,
      bindingRole: 'worker',
    });

  beforeEach(async () => {
    db = new ShopLocalDatabase(`expense-attempt-${crypto.randomUUID()}`);
    authorization = await seed();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const peer of peers.splice(0)) peer.close();
    db.close();
    await db.delete();
  });

  const nextSequence = async () =>
    (await db.deviceStates.get(`${shop}:${authorization.deviceId}`))!.nextLocalSequence;

  it('is an additive Dexie store at the current version', () => {
    expect(LOCAL_DATABASE_VERSION).toBeGreaterThanOrEqual(11);
    expect(db.tables.map((table) => table.name)).toContain('expenseAttempts');
  });

  describe('PREPARED has zero effect', () => {
    it('creates no outbox row, no sequence and no lane metadata', async () => {
      const before = await nextSequence();
      const { kind, attempt } = await prepareExpenseAttempt(db, input());
      expect(kind).toBe('prepared');
      expect(attempt).toMatchObject({
        state: 'PREPARED',
        queuedAt: null,
        paymentSource: 'till_cash',
      });
      expect(await db.outbox.count()).toBe(0);
      expect(await db.deviceLaneMetadata.count()).toBe(0);
      expect(await db.dependencies.count()).toBe(0);
      expect(await nextSequence()).toBe(before);
    });

    it('stores only what recovery needs and no customer, identity, evidence or credential fields', async () => {
      const { attempt } = await prepareExpenseAttempt(
        db,
        input({ categoryCode: 'other', note: 'Bread for the shop' }),
      );
      expect(Object.keys(attempt).sort()).toEqual(
        [
          'actorId',
          'amountCents',
          'attemptId',
          'categoryCode',
          'createdAt',
          'createdUnderMembershipId',
          'description',
          'expenseId',
          'operationId',
          'paymentSource',
          'queuedAt',
          'sessionId',
          'shopId',
          'state',
        ].sort(),
      );
    });
  });

  describe('attempt identity', () => {
    it('resolves the same (shop, actor, attemptId) to the same operation, expense, payload and session', async () => {
      const first = input();
      const created = await prepareExpenseAttempt(db, first);
      const again = await prepareExpenseAttempt(db, first);
      expect(again.kind).toBe('existing');
      expect(again.attempt).toEqual(created.attempt);
      expect(await db.expenseAttempts.count()).toBe(1);
    });

    it('never overwrites a changed payload under the same attemptId', async () => {
      const first = input();
      const created = await prepareExpenseAttempt(db, first);
      await expect(
        prepareExpenseAttempt(db, { ...first, amountCents: '9999' }),
      ).rejects.toBeInstanceOf(ExpenseAttemptConflictError);
      await expect(
        prepareExpenseAttempt(db, { ...first, sessionId: newerSession }),
      ).rejects.toBeInstanceOf(ExpenseAttemptConflictError);
      await expect(
        prepareExpenseAttempt(db, { ...first, categoryCode: 'supplies' }),
      ).rejects.toBeInstanceOf(ExpenseAttemptConflictError);
      expect(await getExpenseAttempt(db, shop, actorA, first.attemptId)).toEqual(created.attempt);
    });

    it('keeps distinct attemptIds as distinct attempts even with identical fields', async () => {
      const a = await prepareExpenseAttempt(db, input());
      const b = await prepareExpenseAttempt(db, input());
      expect(a.attempt.attemptId).not.toBe(b.attempt.attemptId);
      expect(a.attempt.operationId).not.toBe(b.attempt.operationId);
      expect(a.attempt.expenseId).not.toBe(b.attempt.expenseId);
      expect(await listPreparedExpenseAttempts(db, shop, actorA)).toHaveLength(2);
    });

    it('freezes the canonical description at creation', async () => {
      const other = await prepareExpenseAttempt(
        db,
        input({ categoryCode: 'other', note: '  Bread   and milk ' }),
      );
      expect(other.attempt.description).toBe('Other: Bread and milk');
      const fixed = await prepareExpenseAttempt(db, input({ categoryCode: 'repairs_maintenance' }));
      expect(fixed.attempt.description).toBe('Repairs and maintenance');
    });

    it('refuses categories, amounts and notes the Worker policy forbids', async () => {
      await expect(
        prepareExpenseAttempt(db, input({ categoryCode: 'bank_charges' as never })),
      ).rejects.toBeInstanceOf(ExpenseAttemptInvalidError);
      await expect(
        prepareExpenseAttempt(db, input({ categoryCode: 'purchase_payment' as never })),
      ).rejects.toBeInstanceOf(ExpenseAttemptInvalidError);
      for (const amountCents of ['0', '-5', '1.5', '', '9223372036854775808'])
        await expect(prepareExpenseAttempt(db, input({ amountCents }))).rejects.toBeInstanceOf(
          ExpenseAttemptInvalidError,
        );
      for (const note of [undefined, '', '8001015009087', 'x'.repeat(61)])
        await expect(
          prepareExpenseAttempt(db, {
            ...input({ categoryCode: 'other' }),
            ...(note === undefined ? {} : { note }),
          }),
        ).rejects.toBeInstanceOf(ExpenseAttemptInvalidError);
      expect(await db.expenseAttempts.count()).toBe(0);
    });

    it('refuses to prepare for an account that is not the signed-in actor', async () => {
      await expect(
        prepareExpenseAttempt(db, input({ actorId: actorB, membershipId: membershipB })),
      ).rejects.toBeInstanceOf(ExpenseAttemptInvalidError);
    });
  });

  describe('durable Confirm', () => {
    it('allocates one sequence, inserts the canonical envelope and marks QUEUED in one transaction', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      await new Promise((resolve) => setTimeout(resolve, 15));
      const before = await nextSequence();
      const confirmed = await confirmExpenseAttempt(db, {
        shopId: shop,
        actorId: actorA,
        attemptId: attempt.attemptId,
        authorization,
      });
      expect(confirmed.alreadyQueued).toBe(false);
      expect(confirmed.operation).toMatchObject({
        operationId: attempt.operationId,
        operationType: 'expense.record',
        payloadVersion: 2,
        actorId: actorA,
        actorMembershipId: membershipA,
        shopSessionId: attempt.sessionId,
        dependencyIds: [],
        deliveryState: 'QUEUED',
        localSequence: before,
        payload: {
          expenseId: attempt.expenseId,
          categoryCode: 'purchase_transport',
          description: 'Transport',
          amountCents: '1250',
          paymentSource: 'till_cash',
        },
      });
      expect(await nextSequence()).toBe(before + 1);
      const queued = await getExpenseAttempt(db, shop, actorA, attempt.attemptId);
      expect(queued?.state).toBe('QUEUED');
      // clientCreatedAt is the durable-Confirm instant, not the review-open instant.
      expect(Date.parse(confirmed.operation.clientCreatedAt)).toBeGreaterThan(
        Date.parse(attempt.createdAt),
      );
      expect(queued?.queuedAt).toBe(confirmed.operation.clientCreatedAt);
    });

    it('is idempotent: a second Confirm returns the same operation without a sequence or row', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      const args = { shopId: shop, actorId: actorA, attemptId: attempt.attemptId, authorization };
      const first = await confirmExpenseAttempt(db, args);
      const sequenceAfter = await nextSequence();
      const second = await confirmExpenseAttempt(db, args);
      expect(second.alreadyQueued).toBe(true);
      expect(second.operation.operationId).toBe(first.operation.operationId);
      expect(second.operation.clientCreatedAt).toBe(first.operation.clientCreatedAt);
      expect(await db.outbox.count()).toBe(1);
      expect(await nextSequence()).toBe(sequenceAfter);
    });

    it('serializes concurrent Confirms from two tabs into one outbox row', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      const peer = new ShopLocalDatabase(db.name);
      await peer.open();
      peers.push(peer);
      const args = { shopId: shop, actorId: actorA, attemptId: attempt.attemptId, authorization };
      const results = await Promise.allSettled([
        confirmExpenseAttempt(db, args),
        confirmExpenseAttempt(peer, args),
        confirmExpenseAttempt(db, args),
      ]);
      expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
      expect(await db.outbox.count()).toBe(1);
      expect(
        new Set(
          results.map((result) =>
            result.status === 'fulfilled' ? result.value.operation.operationId : '',
          ),
        ).size,
      ).toBe(1);
      expect(await nextSequence()).toBe(2);
    });

    it('survives a crash after the commit: reload reads QUEUED and creates nothing new', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      await confirmExpenseAttempt(db, {
        shopId: shop,
        actorId: actorA,
        attemptId: attempt.attemptId,
        authorization,
      });
      db.close();
      const reopened = new ShopLocalDatabase(db.name);
      await reopened.open();
      peers.push(reopened);
      const row = await getExpenseAttempt(reopened, shop, actorA, attempt.attemptId);
      expect(row?.state).toBe('QUEUED');
      const again = await confirmExpenseAttempt(reopened, {
        shopId: shop,
        actorId: actorA,
        attemptId: attempt.attemptId,
        authorization,
      });
      expect(again.alreadyQueued).toBe(true);
      expect(await reopened.outbox.count()).toBe(1);
    });

    it('rolls back everything when the attempt cannot be marked QUEUED (crash during the transaction)', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      const before = await nextSequence();
      vi.spyOn(db.expenseAttempts, 'update').mockRejectedValue(new Error('simulated crash'));
      await expect(
        confirmExpenseAttempt(db, {
          shopId: shop,
          actorId: actorA,
          attemptId: attempt.attemptId,
          authorization,
        }),
      ).rejects.toThrow();
      vi.restoreAllMocks();
      expect(await db.outbox.count()).toBe(0);
      expect(await db.deviceLaneMetadata.count()).toBe(0);
      expect(await nextSequence()).toBe(before);
      expect((await getExpenseAttempt(db, shop, actorA, attempt.attemptId))?.state).toBe(
        'PREPARED',
      );
    });

    async function expectRefusedWithNothingSaved(
      attemptId: string,
      reason: ExpenseConfirmRefusedError['reason'],
      auth = authorization,
    ) {
      const before = await nextSequence();
      await expect(
        confirmExpenseAttempt(db, {
          shopId: shop,
          actorId: actorA,
          attemptId,
          authorization: auth,
        }),
      ).rejects.toMatchObject({ name: 'ExpenseConfirmRefusedError', reason });
      expect(await db.outbox.count()).toBe(0);
      expect(await nextSequence()).toBe(before);
      expect((await getExpenseAttempt(db, shop, actorA, attemptId))?.state).toBe('PREPARED');
    }

    it('refuses when the frozen session is no longer ACTIVE and never swaps to a newer session', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      await db.sessions.update(session, { state: 'closing' });
      await db.sessions.put({
        id: newerSession,
        shopId: shop,
        state: 'active',
        businessDate: '2026-10-12',
        openedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        serverSyncedAt: new Date().toISOString(),
      });
      await expectRefusedWithNothingSaved(attempt.attemptId, 'session_not_active');
      expect((await getExpenseAttempt(db, shop, actorA, attempt.attemptId))?.sessionId).toBe(
        session,
      );
    });

    it('refuses when the membership changed since the attempt was created', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      const rotated = await seed(actorA, membershipB);
      await expectRefusedWithNothingSaved(attempt.attemptId, 'membership_changed', rotated);
    });

    it('refuses on a clock rollback and on an expired 72-hour authority', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      const clock = (await db.deviceClock.get(authorization.deviceId))!;
      await db.deviceClock.put({
        ...clock,
        lastObservedAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
      await expectRefusedWithNothingSaved(attempt.attemptId, 'not_permitted');
      await db.deviceClock.put(clock);
      const binding = (await db.accountBindings.get('current'))!;
      await db.accountBindings.put({
        ...binding,
        verifiedAt: new Date(Date.now() - 73 * 3_600_000).toISOString(),
      });
      await expectRefusedWithNothingSaved(attempt.attemptId, 'not_permitted');
    });

    it('refuses when the device binding is not enrolled', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      const binding = (await db.accountBindings.get('current'))!;
      await db.accountBindings.put({ ...binding, enrollment: 'unproven' });
      await expectRefusedWithNothingSaved(attempt.attemptId, 'not_permitted');
    });

    it('refuses a missing attempt and creates nothing', async () => {
      await expect(
        confirmExpenseAttempt(db, {
          shopId: shop,
          actorId: actorA,
          attemptId: crypto.randomUUID(),
          authorization,
        }),
      ).rejects.toMatchObject({ reason: 'attempt_missing' });
      expect(await db.outbox.count()).toBe(0);
    });
  });

  describe('account switch', () => {
    it("hides Worker A's prepared and queued attempts from Worker B and keeps them for A", async () => {
      const prepared = await prepareExpenseAttempt(db, input());
      const queued = await prepareExpenseAttempt(db, input());
      await confirmExpenseAttempt(db, {
        shopId: shop,
        actorId: actorA,
        attemptId: queued.attempt.attemptId,
        authorization,
      });
      const authorizationB = await seed(actorB, membershipB);

      expect(await listPreparedExpenseAttempts(db, shop, actorB)).toEqual([]);
      expect(await countPreparedExpenseAttempts(db, actorB)).toBe(0);
      expect(await getExpenseAttempt(db, shop, actorB, prepared.attempt.attemptId)).toBeUndefined();
      expect(await cancelExpenseAttempt(db, shop, actorB, prepared.attempt.attemptId)).toBe(false);
      await expect(
        confirmExpenseAttempt(db, {
          shopId: shop,
          actorId: actorB,
          attemptId: prepared.attempt.attemptId,
          authorization: authorizationB,
        }),
      ).rejects.toMatchObject({ reason: 'attempt_missing' });
      expect(await db.outbox.count()).toBe(1);

      await seed(actorA, membershipA);
      expect(await countPreparedExpenseAttempts(db, actorA)).toBe(1);
      expect((await getExpenseAttempt(db, shop, actorA, queued.attempt.attemptId))?.state).toBe(
        'QUEUED',
      );
    });
  });

  describe('cancel', () => {
    it('discards a PREPARED draft with zero outbox or sequence effect', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      const before = await nextSequence();
      expect(await cancelExpenseAttempt(db, shop, actorA, attempt.attemptId)).toBe(true);
      expect(await getExpenseAttempt(db, shop, actorA, attempt.attemptId)).toBeUndefined();
      expect(await db.outbox.count()).toBe(0);
      expect(await nextSequence()).toBe(before);
    });

    it('never cancels a QUEUED attempt', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      await confirmExpenseAttempt(db, {
        shopId: shop,
        actorId: actorA,
        attemptId: attempt.attemptId,
        authorization,
      });
      expect(await cancelExpenseAttempt(db, shop, actorA, attempt.attemptId)).toBe(false);
      expect((await getExpenseAttempt(db, shop, actorA, attempt.attemptId))?.state).toBe('QUEUED');
    });

    it('has no automatic expiry: an old PREPARED draft still resumes and confirms', async () => {
      const { attempt } = await prepareExpenseAttempt(db, input());
      await db.expenseAttempts.update([shop, actorA, attempt.attemptId], {
        createdAt: '2020-01-01T00:00:00.000Z',
      });
      expect(await listPreparedExpenseAttempts(db, shop, actorA)).toHaveLength(1);
      const confirmed = await confirmExpenseAttempt(db, {
        shopId: shop,
        actorId: actorA,
        attemptId: attempt.attemptId,
        authorization,
      });
      expect(confirmed.operation.operationId).toBe(attempt.operationId);
    });
  });

  describe('role-aware enqueue guard (direct enqueue, not through Confirm)', () => {
    const direct = (
      auth: typeof authorization,
      payload: Record<string, unknown>,
      overrides: { dependencyIds?: string[]; payloadVersion?: number } = {},
    ) =>
      enqueueOperation(db, {
        operationId: crypto.randomUUID(),
        operationType: 'expense.record',
        payloadVersion: overrides.payloadVersion ?? 2,
        shopId: shop,
        actorId: actorA,
        shopSessionId: session,
        dependencyIds: overrides.dependencyIds ?? [],
        payload: {
          expenseId: crypto.randomUUID(),
          categoryCode: 'supplies',
          description: 'Supplies',
          amountCents: '500',
          paymentSource: 'till_cash',
          ...payload,
        },
        authorization: auth,
      });

    it('queues a canonical Worker expense', async () => {
      await expect(direct(authorization, {})).resolves.toMatchObject({ deliveryState: 'QUEUED' });
    });

    it.each([
      ['bank_charges', { categoryCode: 'bank_charges', description: 'Bank charges' }],
      ['non_till', { paymentSource: 'non_till' }],
      ['a free-text description', { description: 'Cleaning supplies' }],
      ['a purchaseId', { purchaseId: crypto.randomUUID() }],
      ['purchase_payment', { categoryCode: 'purchase_payment', description: 'Pay' }],
    ])('refuses %s under a Worker binding and saves nothing', async (_label, payload) => {
      const before = await nextSequence();
      await expect(direct(authorization, payload)).rejects.toThrow(/not eligible/);
      expect(await db.outbox.count()).toBe(0);
      expect(await nextSequence()).toBe(before);
    });

    it('refuses dependencies and expense v1 under a Worker binding', async () => {
      await expect(
        direct(authorization, {}, { dependencyIds: [crypto.randomUUID()] }),
      ).rejects.toThrow(/not eligible/);
      await expect(direct(authorization, {}, { payloadVersion: 1 })).rejects.toThrow(
        /not eligible/,
      );
      expect(await db.outbox.count()).toBe(0);
    });

    it('refuses offline enqueue under an Owner binding', async () => {
      const ownerAuthorization = await seedTestEnqueueAuthority(db, {
        shopId: shop,
        actorId: actorA,
        membershipId: membershipA,
        shopSessionId: session,
        bindingRole: 'owner',
      });
      await expect(direct(ownerAuthorization, { categoryCode: 'supplies' })).rejects.toThrow(
        /Current startup authorization/,
      );
      expect(await db.outbox.count()).toBe(0);
    });
  });
});
