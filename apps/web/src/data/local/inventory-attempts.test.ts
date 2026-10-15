import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShopLocalDatabase } from './database';
import {
  closeNeverSentInventoryAttempt,
  getInventoryAttempt,
  inspectInventoryAttemptsForSignOut,
  InventoryAttemptRefusedError,
  listOpenInventoryAttemptRecovery,
  markInventoryAttemptSubmitted,
  prepareInventoryAttempt,
  runInventoryAttempt,
  type PrepareInventoryAttemptInput,
} from './inventory-attempts';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import { inspectCurrentActorSignOutWork } from './sign-out-inspection';
import { setCurrentAuthContext } from './auth-context';
import { discardActorPreparedInventoryAttempts } from './inventory-attempts';

const shop = '50000000-0000-4000-8000-0000000000a1';
const actorA = '60000000-0000-4000-8000-0000000000a1';
const actorB = '60000000-0000-4000-8000-0000000000b2';
const membershipA = '70000000-0000-4000-8000-0000000000a1';
const session = '80000000-0000-4000-8000-0000000000a1';

const receivePayload = (suffix: string) => ({
  receiptId: `90000000-0000-4000-8000-${suffix.padStart(12, '0')}`,
  purchaseId: 'a0000000-0000-4000-8000-000000000001',
  lines: [
    {
      receiptLineId: `b0000000-0000-4000-8000-${suffix.padStart(12, '0')}`,
      purchaseLineId: 'c0000000-0000-4000-8000-000000000001',
      quantityThousandths: '1000',
    },
  ],
});

describe('online inventory attempts (Sprint 11.4)', () => {
  let db: ShopLocalDatabase;
  let deviceId: string;

  const input = (
    overrides: Partial<PrepareInventoryAttemptInput> = {},
  ): PrepareInventoryAttemptInput => ({
    shopId: shop,
    actorId: actorA,
    attemptId: crypto.randomUUID(),
    deviceId,
    membershipId: membershipA,
    shopSessionId: session,
    operationType: 'purchase.receive',
    payloadVersion: 1,
    payload: receivePayload('1'),
    ...overrides,
  });

  beforeEach(async () => {
    db = new ShopLocalDatabase(`inventory-attempt-${crypto.randomUUID()}`);
    const authorization = await seedTestEnqueueAuthority(db, {
      shopId: shop,
      actorId: actorA,
      membershipId: membershipA,
      shopSessionId: session,
      bindingRole: 'worker',
    });
    deviceId = authorization.deviceId;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    db.close();
    await db.delete();
  });

  const sequenceNow = async () =>
    (await db.deviceStates.get(`${shop}:${deviceId}`))!.nextLocalSequence;

  describe('PREPARED is durable and has no business effect', () => {
    it('persists the frozen identity, consumes one device sequence and opens a recovery entry', async () => {
      const before = await sequenceNow();
      const result = await prepareInventoryAttempt(db, input());
      expect(result.kind).toBe('prepared');
      expect(result.attempt).toMatchObject({
        state: 'PREPARED',
        localSequence: before,
        actorId: actorA,
      });
      expect(await sequenceNow()).toBe(before + 1);
      expect(await db.outbox.count()).toBe(0);
      expect(await listOpenInventoryAttemptRecovery(db, shop)).toHaveLength(1);
    });

    it('returns the stored attempt for an identical retry and refuses a different payload under the same identity', async () => {
      const first = input();
      const created = await prepareInventoryAttempt(db, first);
      const again = await prepareInventoryAttempt(db, first);
      expect(again.kind).toBe('existing');
      expect(again.attempt.operationId).toBe(created.attempt.operationId);
      await expect(
        prepareInventoryAttempt(db, { ...first, payload: receivePayload('2') }),
      ).rejects.toMatchObject({ reason: 'attempt_conflict' });
    });
  });

  describe('persist-before-send', () => {
    it('makes no transport call when the local SUBMITTED write fails', async () => {
      const prepared = await prepareInventoryAttempt(db, input());
      const transport = vi.fn(async () => ({
        kind: 'canonical' as const,
        outcome: 'ACCEPTED' as const,
        code: 'receipt_recorded',
      }));
      vi.spyOn(db.inventoryOperationAttempts, 'put').mockRejectedValueOnce(new Error('disk full'));
      await expect(
        runInventoryAttempt(
          db,
          input({ attemptId: prepared.attempt.attemptId, payload: receivePayload('1') }),
          transport,
        ),
      ).rejects.toThrow('disk full');
      expect(transport).not.toHaveBeenCalled();
      expect((await getInventoryAttempt(db, prepared.attempt))!.state).toBe('PREPARED');
    });

    it('keeps the same identity recoverable when the response is lost after a possible commit', async () => {
      const request = input();
      const transport = vi.fn(async () => {
        throw new TypeError('network connection lost');
      });
      const attempt = await runInventoryAttempt(db, request, transport);
      expect(transport).toHaveBeenCalledTimes(1);
      expect(attempt.state).toBe('SUBMITTED');
      expect(attempt.operationId).toBe((await getInventoryAttempt(db, attempt))!.operationId);
      const [entry] = await listOpenInventoryAttemptRecovery(db, shop);
      expect(entry).toMatchObject({
        state: 'SUBMITTED',
        ownerState: 'open',
        safeStatusCode: 'transport_outcome_unknown',
      });
    });

    it('records a canonical result as terminal and closes its recovery entry', async () => {
      const attempt = await runInventoryAttempt(db, input(), async () => ({
        kind: 'canonical',
        outcome: 'ACCEPTED',
        code: 'receipt_recorded',
      }));
      expect(attempt).toMatchObject({
        state: 'TERMINAL',
        terminalOutcome: 'ACCEPTED',
        resultCode: 'receipt_recorded',
      });
      expect(await listOpenInventoryAttemptRecovery(db, shop)).toHaveLength(0);
    });

    it('records a deterministic no-commit refusal as NOT_RECORDED, never as an unresolved send', async () => {
      const attempt = await runInventoryAttempt(db, input(), async () => ({
        kind: 'no_commit',
        code: 'quantity_exceeds_remaining',
      }));
      expect(attempt).toMatchObject({ state: 'TERMINAL', terminalOutcome: 'NOT_RECORDED' });
    });
  });

  describe('proved never-sent closure', () => {
    it('cancels a PREPARED attempt, closes the recovery entry and keeps the sequence consumed', async () => {
      const prepared = await prepareInventoryAttempt(db, input());
      const consumed = await sequenceNow();
      await closeNeverSentInventoryAttempt(db, prepared.attempt, {
        userId: actorA,
        isSameShopOwner: false,
      });
      expect((await getInventoryAttempt(db, prepared.attempt))!.state).toBe('CANCELLED_NEVER_SENT');
      expect(await listOpenInventoryAttemptRecovery(db, shop)).toHaveLength(0);
      expect(await sequenceNow()).toBe(consumed);
      await expect(markInventoryAttemptSubmitted(db, prepared.attempt)).rejects.toMatchObject({
        reason: 'not_prepared',
      });
    });

    it('lets a same-shop Owner close another actor PREPARED attempt, but refuses a non-owner', async () => {
      const prepared = await prepareInventoryAttempt(db, input());
      await expect(
        closeNeverSentInventoryAttempt(db, prepared.attempt, {
          userId: actorB,
          isSameShopOwner: false,
        }),
      ).rejects.toMatchObject({ reason: 'not_permitted' });
      await closeNeverSentInventoryAttempt(db, prepared.attempt, {
        userId: actorB,
        isSameShopOwner: true,
      });
      expect((await getInventoryAttempt(db, prepared.attempt))!.state).toBe('CANCELLED_NEVER_SENT');
    });

    it('refuses to cancel a SUBMITTED attempt and leaves it unresolved and recoverable', async () => {
      const prepared = await prepareInventoryAttempt(db, input());
      await markInventoryAttemptSubmitted(db, prepared.attempt);
      await expect(
        closeNeverSentInventoryAttempt(db, prepared.attempt, {
          userId: actorA,
          isSameShopOwner: true,
        }),
      ).rejects.toMatchObject({ reason: 'not_prepared' });
      expect((await getInventoryAttempt(db, prepared.attempt))!.state).toBe('SUBMITTED');
      expect(await listOpenInventoryAttemptRecovery(db, shop)).toHaveLength(1);
    });
  });

  describe('actor-to-owner race (multi-tab): exactly one safe result wins', () => {
    it('either the actor submits first and the closure is refused, or the closure wins and the send never happens', async () => {
      const prepared = await prepareInventoryAttempt(db, input());
      const transport = vi.fn(async () => ({
        kind: 'canonical' as const,
        outcome: 'ACCEPTED' as const,
        code: 'receipt_recorded',
      }));
      const actorSubmit = markInventoryAttemptSubmitted(db, prepared.attempt).then(
        (row) => ({ won: true as const, row }),
        (error: unknown) => ({ won: false as const, error }),
      );
      const ownerClose = closeNeverSentInventoryAttempt(db, prepared.attempt, {
        userId: actorB,
        isSameShopOwner: true,
      }).then(
        () => ({ won: true as const }),
        (error: unknown) => ({ won: false as const, error }),
      );
      const [submit, close] = await Promise.all([actorSubmit, ownerClose]);
      expect([submit.won, close.won].filter(Boolean)).toHaveLength(1);
      const row = await getInventoryAttempt(db, prepared.attempt);
      const [entry] = await listOpenInventoryAttemptRecovery(db, shop);
      if (close.won) {
        expect(row!.state).toBe('CANCELLED_NEVER_SENT');
        expect(entry).toBeUndefined();
        expect(transport).not.toHaveBeenCalled();
      } else {
        expect(row!.state).toBe('SUBMITTED');
        expect(entry).toMatchObject({ ownerState: 'open' });
      }
      if (!submit.won) expect(submit.error).toBeInstanceOf(InventoryAttemptRefusedError);
    });
  });

  describe('account isolation and Owner discovery', () => {
    it('gives another actor no read, no closure and no sign-out visibility into this attempt', async () => {
      const prepared = await prepareInventoryAttempt(db, input());
      expect(
        await getInventoryAttempt(db, { ...prepared.attempt, actorId: actorB }),
      ).toBeUndefined();
      expect(await inspectInventoryAttemptsForSignOut(db, shop, actorB)).toEqual({
        prepared: 0,
        unresolved: 0,
      });
      expect(await inspectInventoryAttemptsForSignOut(db, shop, actorA)).toEqual({
        prepared: 1,
        unresolved: 0,
      });
    });

    it('exposes the Owner index with safe fields only, never the envelope or payload', async () => {
      await prepareInventoryAttempt(db, input());
      const [entry] = await listOpenInventoryAttemptRecovery(db, shop);
      expect(Object.keys(entry!).sort()).toEqual(
        [
          'attemptId',
          'createdAt',
          'deviceId',
          'operationId',
          'operationType',
          'originActorId',
          'ownerState',
          'safeStatusCode',
          'shopId',
          'state',
          'submittedAt',
        ].sort(),
      );
      expect(JSON.stringify(entry)).not.toContain('receiptLineId');
    });

    it('shows a prepared attempt as an unsaved draft and a submitted attempt as recovery work at sign-out', async () => {
      const prepared = await prepareInventoryAttempt(db, input());
      expect((await inspectCurrentActorSignOutWork(db)).status).toBe('UNSAVED_DRAFT');
      await markInventoryAttemptSubmitted(db, prepared.attempt);
      const inspection = await inspectCurrentActorSignOutWork(db);
      expect(inspection.status).toBe('LOCAL_RECOVERY_OR_ATTENTION');
      expect(inspection.stockResultPendingCount).toBe(1);
      expect(inspection.recoveryOrAttentionCount).toBe(0);
    });

    it('refuses to prepare when the signed-in actor does not match the attempt actor', async () => {
      await expect(prepareInventoryAttempt(db, input({ actorId: actorB }))).rejects.toMatchObject({
        reason: 'not_signed_in',
      });
    });
  });
});

describe('sign-out and account switch around stock attempts (Sprint 11.4)', () => {
  let db: ShopLocalDatabase;
  let deviceId: string;
  beforeEach(async () => {
    db = new ShopLocalDatabase(`inventory-signout-${crypto.randomUUID()}`);
    deviceId = (
      await seedTestEnqueueAuthority(db, {
        shopId: shop,
        actorId: actorA,
        membershipId: membershipA,
        shopSessionId: session,
        bindingRole: 'worker',
      })
    ).deviceId;
  });
  afterEach(async () => {
    db.close();
    await db.delete();
  });

  const request = (
    overrides: Partial<PrepareInventoryAttemptInput> = {},
  ): PrepareInventoryAttemptInput => ({
    shopId: shop,
    actorId: actorA,
    attemptId: crypto.randomUUID(),
    deviceId,
    membershipId: membershipA,
    shopSessionId: session,
    operationType: 'purchase.receive',
    payloadVersion: 1,
    payload: receivePayload('9'),
    ...overrides,
  });

  it('discards only never-sent entries; a submitted entry is left untouched and its sequence stays consumed', async () => {
    const draft = await prepareInventoryAttempt(db, request());
    const submitted = await prepareInventoryAttempt(db, request({ payload: receivePayload('8') }));
    await markInventoryAttemptSubmitted(db, submitted.attempt);
    const sequenceBefore = (await db.deviceStates.get(`${shop}:${deviceId}`))!.nextLocalSequence;

    expect(await discardActorPreparedInventoryAttempts(db, actorA)).toBe(1);
    expect((await getInventoryAttempt(db, draft.attempt))!.state).toBe('CANCELLED_NEVER_SENT');
    expect((await getInventoryAttempt(db, submitted.attempt))!.state).toBe('SUBMITTED');
    expect((await db.deviceStates.get(`${shop}:${deviceId}`))!.nextLocalSequence).toBe(
      sequenceBefore,
    );
    await expect(markInventoryAttemptSubmitted(db, draft.attempt)).rejects.toMatchObject({
      reason: 'not_prepared',
    });
  });

  it('keeps an unresolved submitted entry through sign-out and never hands it to another account', async () => {
    const submitted = await prepareInventoryAttempt(db, request());
    await markInventoryAttemptSubmitted(db, submitted.attempt);
    await setCurrentAuthContext(db, null, new Date().toISOString());

    const stillThere = await db.inventoryOperationAttempts.get([
      shop,
      actorA,
      submitted.attempt.attemptId,
    ]);
    expect(stillThere).toMatchObject({ state: 'SUBMITTED', actorId: actorA });
    expect(
      await getInventoryAttempt(db, { ...submitted.attempt, actorId: actorB }),
    ).toBeUndefined();
    expect(await discardActorPreparedInventoryAttempts(db, actorB)).toBe(0);
    expect(
      (await db.inventoryOperationAttempts.get([shop, actorA, submitted.attempt.attemptId]))!.state,
    ).toBe('SUBMITTED');
  });
});
