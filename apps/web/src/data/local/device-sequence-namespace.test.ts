import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import {
  confirmExpenseAttempt,
  prepareExpenseAttempt,
  type PrepareExpenseAttemptInput,
} from './expense-attempts';
import {
  closeNeverSentInventoryAttempt,
  getInventoryAttempt,
  prepareInventoryAttempt,
  type PrepareInventoryAttemptInput,
} from './inventory-attempts';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';

/**
 * One device-wide sequence namespace (Sprint 11.4 I60). The outbox (confirmed expense) and the online
 * inventory attempt (prepared receipt) are different stores, and they must draw from one counter on the
 * same device. Each test runs the two writers concurrently on two database handles to the same device.
 */
const shop = '90000000-0000-4000-8000-0000000000a1';
const actor = '91000000-0000-4000-8000-0000000000a1';
const membership = '92000000-0000-4000-8000-0000000000a1';
const session = '93000000-0000-4000-8000-0000000000a1';

const receivePayload = () => ({
  receiptId: crypto.randomUUID(),
  purchaseId: crypto.randomUUID(),
  lines: [
    {
      receiptLineId: crypto.randomUUID(),
      purchaseLineId: crypto.randomUUID(),
      quantityThousandths: '1000',
    },
  ],
});

describe('device-wide sequence namespace across outbox and inventory attempts (Sprint 11.4 I60)', () => {
  let db: ShopLocalDatabase;
  let peer: ShopLocalDatabase;
  let deviceId: string;
  let authorization: Awaited<ReturnType<typeof seedTestEnqueueAuthority>>;
  const databases: ShopLocalDatabase[] = [];

  const expenseInput = (): PrepareExpenseAttemptInput => ({
    shopId: shop,
    actorId: actor,
    attemptId: crypto.randomUUID(),
    membershipId: membership,
    sessionId: session,
    categoryCode: 'purchase_transport',
    amountCents: '1250',
  });

  const inventoryInput = (): PrepareInventoryAttemptInput => ({
    shopId: shop,
    actorId: actor,
    attemptId: crypto.randomUUID(),
    deviceId,
    membershipId: membership,
    shopSessionId: session,
    operationType: 'purchase.receive',
    payloadVersion: 1,
    payload: receivePayload(),
  });

  const sequenceOf = async (attemptId: string) =>
    (await getInventoryAttempt(db, { shopId: shop, actorId: actor, attemptId }))!.localSequence;

  const outboxSequence = async (operationId: string) =>
    (await db.outbox.get(`${shop}:${operationId}`))!.localSequence;

  const nextSequence = async () =>
    (await db.deviceStates.get(`${shop}:${deviceId}`))!.nextLocalSequence;

  beforeEach(async () => {
    db = new ShopLocalDatabase(`sequence-namespace-${crypto.randomUUID()}`);
    databases.push(db);
    authorization = await seedTestEnqueueAuthority(db, {
      shopId: shop,
      actorId: actor,
      membershipId: membership,
      shopSessionId: session,
      bindingRole: 'worker',
    });
    deviceId = authorization.deviceId;
    peer = new ShopLocalDatabase(db.name);
    databases.push(peer);
    await peer.open();
  });

  afterEach(async () => {
    for (const handle of databases.splice(0)) {
      handle.close();
      await handle.delete();
    }
  });

  it('ORDER A, outbox first: an awaited outbox allocation is never reused by the inventory attempts that follow', async () => {
    const expense = await prepareExpenseAttempt(db, expenseInput());
    const confirmed = await confirmExpenseAttempt(peer, {
      shopId: shop,
      actorId: actor,
      attemptId: expense.attempt.attemptId,
      authorization,
    });
    const outbox = await outboxSequence(confirmed.operation.operationId);
    const first = await prepareInventoryAttempt(db, inventoryInput());
    const second = await prepareInventoryAttempt(peer, inventoryInput());
    const sequences = [outbox, first.attempt.localSequence, second.attempt.localSequence];
    expect(new Set(sequences).size).toBe(3);
    expect(first.attempt.localSequence).toBeGreaterThan(outbox);
    expect(second.attempt.localSequence).toBeGreaterThan(first.attempt.localSequence);
    expect(await nextSequence()).toBe(second.attempt.localSequence + 1);
  });

  it('ORDER B, inventory first: an awaited inventory allocation is never reused by the outbox confirm that follows', async () => {
    const expense = await prepareExpenseAttempt(db, expenseInput());
    const first = await prepareInventoryAttempt(db, inventoryInput());
    const confirmed = await confirmExpenseAttempt(peer, {
      shopId: shop,
      actorId: actor,
      attemptId: expense.attempt.attemptId,
      authorization,
    });
    const outbox = await outboxSequence(confirmed.operation.operationId);
    const second = await prepareInventoryAttempt(peer, inventoryInput());
    const sequences = [first.attempt.localSequence, outbox, second.attempt.localSequence];
    expect(new Set(sequences).size).toBe(3);
    expect(outbox).toBeGreaterThan(first.attempt.localSequence);
    expect(second.attempt.localSequence).toBeGreaterThan(outbox);
    expect(await nextSequence()).toBe(second.attempt.localSequence + 1);
  });

  it('keeps a consumed sequence consumed: a cancelled inventory attempt is never reused by the next allocation', async () => {
    const cancelled = await prepareInventoryAttempt(db, inventoryInput());
    const consumed = cancelled.attempt.localSequence;
    await closeNeverSentInventoryAttempt(
      db,
      { shopId: shop, actorId: actor, attemptId: cancelled.attempt.attemptId },
      { userId: actor, isSameShopOwner: false },
    );
    const next = await prepareInventoryAttempt(peer, inventoryInput());
    expect(next.attempt.localSequence).toBeGreaterThan(consumed);
    const expense = await prepareExpenseAttempt(db, expenseInput());
    const confirmed = await confirmExpenseAttempt(peer, {
      shopId: shop,
      actorId: actor,
      attemptId: expense.attempt.attemptId,
      authorization,
    });
    const outbox = await outboxSequence(confirmed.operation.operationId);
    expect(outbox).not.toBe(consumed);
    expect(outbox).toBeGreaterThan(next.attempt.localSequence);
    expect(await sequenceOf(cancelled.attempt.attemptId)).toBe(consumed);
    expect(await nextSequence()).toBe(outbox + 1);
  });

  it('a retry of an existing inventory attempt allocates no new sequence and keeps its identity', async () => {
    const input = inventoryInput();
    const first = await prepareInventoryAttempt(db, input);
    const before = await nextSequence();
    const retry = await prepareInventoryAttempt(peer, input);
    expect(retry.kind).toBe('existing');
    expect(retry.attempt.localSequence).toBe(first.attempt.localSequence);
    expect(retry.attempt.operationId).toBe(first.attempt.operationId);
    expect(await nextSequence()).toBe(before);
  });

  it('an outbox confirm retried from another tab reuses its sequence and allocates nothing new', async () => {
    const expense = await prepareExpenseAttempt(db, expenseInput());
    const args = {
      shopId: shop,
      actorId: actor,
      attemptId: expense.attempt.attemptId,
      authorization,
    };
    const first = await confirmExpenseAttempt(db, args);
    const before = await nextSequence();
    const again = await confirmExpenseAttempt(peer, args);
    expect(again.operation.operationId).toBe(first.operation.operationId);
    expect(await outboxSequence(again.operation.operationId)).toBe(
      await outboxSequence(first.operation.operationId),
    );
    expect(await nextSequence()).toBe(before);
  });
});
