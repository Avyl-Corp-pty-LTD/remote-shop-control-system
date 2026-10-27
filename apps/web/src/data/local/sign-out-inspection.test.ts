import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnqueueInput } from './outbox-repository';
import { enqueueOperation } from './outbox-repository';
import { ShopLocalDatabase } from './database';
import { noteLiveAuthIdentity, setCurrentAuthContext } from './auth-context';
import { inspectCurrentActorSignOutWork } from './sign-out-inspection';
import { countUnresolvedApprovedCardRecoveries } from '../../features/sales/sale-draft-store';
import { enqueueAuthorizedTestOperation, setTestAuthIdentity } from '../../test/support/enqueue';

const shopId = 'a2000000-0000-4000-8000-000000000001';
const actorA = 'a1000000-0000-4000-8000-000000000001';
const actorB = 'a1000000-0000-4000-8000-000000000002';
const sessionId = 'a3000000-0000-4000-8000-000000000001';
const productId = 'a4000000-0000-4000-8000-000000000001';
const now = '2026-10-10T08:00:00.000Z';

function sale(
  actorId: string,
  operationId: string,
  method: 'cash' | 'card' = 'cash',
): Omit<EnqueueInput, 'authorization'> {
  return {
    operationId,
    operationType: 'sale.create',
    payloadVersion: 2,
    shopId,
    actorId,
    shopSessionId: sessionId,
    dependencyIds: [],
    catalogueProductKinds: { [productId]: 'physical' },
    payload: {
      saleId: operationId,
      lines: [
        {
          lineId: operationId,
          productId,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId: operationId,
          expectedLineTotalCents: '250',
        },
      ],
      payments: [
        {
          paymentId: operationId,
          method,
          amountCents: '250',
          ...(method === 'card' ? { terminalApproved: true } : {}),
        },
      ],
    },
  };
}

function expense(actorId: string, operationId: string): Omit<EnqueueInput, 'authorization'> {
  return {
    operationId,
    operationType: 'expense.record',
    payloadVersion: 2,
    shopId,
    actorId,
    shopSessionId: sessionId,
    dependencyIds: [],
    payload: {
      expenseId: operationId,
      categoryCode: 'supplies',
      description: 'Supplies',
      amountCents: '250',
      paymentSource: 'till_cash',
    },
  };
}

describe('durable sign-out work inspection', () => {
  let db: ShopLocalDatabase | undefined;

  afterEach(async () => {
    if (!db) return;
    db.close();
    await db.delete();
    db = undefined;
  });

  it('classifies only the current actor’s unresolved work and never returns private payloads', async () => {
    db = new ShopLocalDatabase(`sign-out-inspection-${crypto.randomUUID()}`);
    await db.open();
    const actorAOperation = await enqueueAuthorizedTestOperation(
      enqueueOperation,
      db,
      sale(actorA, 'a5000000-0000-4000-8000-000000000001'),
      now,
    );
    const actorBOperation = await enqueueAuthorizedTestOperation(
      enqueueOperation,
      db,
      sale(actorB, 'a5000000-0000-4000-8000-000000000002'),
      now,
    );
    await db.outbox.update(actorBOperation.id, { deliveryState: 'LOCAL_RECOVERY' });

    await setTestAuthIdentity(db, actorA, now);
    noteLiveAuthIdentity(actorA);
    const beforeA = await db.outbox.toArray();
    const resultA = await inspectCurrentActorSignOutWork(db);
    expect(resultA).toMatchObject({
      status: 'PENDING_SYNC',
      inspectionAvailable: true,
      unresolvedCount: 1,
      pendingSyncCount: 1,
      recoveryOrAttentionCount: 0,
      unsavedDraftCount: 0,
    });
    expect(JSON.stringify(resultA)).not.toContain(actorAOperation.operationId);
    expect(JSON.stringify(resultA)).not.toContain('saleId');
    expect(await db.outbox.toArray()).toEqual(beforeA);

    await setTestAuthIdentity(db, actorB, now);
    noteLiveAuthIdentity(actorB);
    const resultB = await inspectCurrentActorSignOutWork(db);
    expect(resultB).toMatchObject({
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      inspectionAvailable: true,
      unresolvedCount: 1,
      pendingSyncCount: 0,
      recoveryOrAttentionCount: 1,
      unsavedDraftCount: 0,
    });
    expect(JSON.stringify(resultB)).not.toContain(actorBOperation.operationId);
    expect(JSON.stringify(resultB)).not.toContain('saleId');
    expect(await db.outbox.get(actorAOperation.id)).toBeDefined();
  });

  it('keeps sign-out warning active for an externally approved card sale with no outbox row', async () => {
    db = new ShopLocalDatabase(`sign-out-approved-card-${crypto.randomUUID()}`);
    await db.open();
    await db.syncMetadata.put({
      id: `worker_sale_recovery:${shopId}:${actorA}:a5000000-0000-4000-8000-000000000041`,
      shopId,
      updatedAt: now,
      value: {
        shopId,
        actorId: actorA,
        sessionId,
        cart: [],
        submission: { paymentMethod: 'card' },
      },
    });
    await setCurrentAuthContext(db, actorA, now);
    noteLiveAuthIdentity(actorA);

    const result = await inspectCurrentActorSignOutWork(db);

    expect(result).toMatchObject({
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      unrecordedApprovedCardSaleCount: 1,
      recoveryOrAttentionCount: 1,
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('does not keep sign-out blocked after external card reversal was explicitly recorded', async () => {
    db = new ShopLocalDatabase(`sign-out-approved-card-reversed-${crypto.randomUUID()}`);
    await db.open();
    await db.syncMetadata.put({
      id: `worker_sale_recovery:${shopId}:${actorA}:a5000000-0000-4000-8000-000000000042`,
      shopId,
      updatedAt: now,
      value: {
        shopId,
        actorId: actorA,
        sessionId,
        cart: [],
        submission: { paymentMethod: 'card' },
        externalTerminalResolutionAt: now,
      },
    });
    await setCurrentAuthContext(db, actorA, now);
    noteLiveAuthIdentity(actorA);

    const result = await inspectCurrentActorSignOutWork(db);

    expect(result.unrecordedApprovedCardSaleCount).toBe(0);
    expect(result.status).toBe('CLEAR');
  });

  it('does not misclassify a validated queued card sale as an unsaved approved payment', async () => {
    db = new ShopLocalDatabase(`sign-out-queued-card-${crypto.randomUUID()}`);
    await db.open();
    const operationId = 'a5000000-0000-4000-8000-000000000043';
    const queued = await enqueueAuthorizedTestOperation(
      enqueueOperation,
      db,
      { ...sale(actorA, operationId, 'card'), bindingRole: 'worker' },
      now,
    );
    const submission = {
      operationId,
      paymentMethod: 'card',
      clientCreatedAt: now,
      totalCents: '250',
      payload: queued.payload,
    };
    await db.syncMetadata.put({
      id: `worker_sale_recovery:${shopId}:${actorA}:${operationId}`,
      shopId,
      updatedAt: now,
      value: { shopId, actorId: actorA, sessionId, cart: [], submission },
    });
    await setCurrentAuthContext(db, actorA, now);
    noteLiveAuthIdentity(actorA);

    const result = await inspectCurrentActorSignOutWork(db);

    expect(result.unrecordedApprovedCardSaleCount).toBe(0);
    expect(result.status).toBe('PENDING_SYNC');
    expect(await db.outbox.get(queued.id)).toMatchObject({ deliveryState: 'QUEUED' });
  });

  it('keeps the approved-card sign-out warning when durable payload identity mismatches', async () => {
    db = new ShopLocalDatabase(`sign-out-card-mismatch-${crypto.randomUUID()}`);
    await db.open();
    const operationId = 'a5000000-0000-4000-8000-000000000044';
    const queued = await enqueueAuthorizedTestOperation(
      enqueueOperation,
      db,
      { ...sale(actorA, operationId, 'card'), bindingRole: 'worker' },
      now,
    );
    const mismatchedPayload = structuredClone(queued.payload) as {
      payments: Array<{ amountCents: string }>;
    };
    mismatchedPayload.payments[0]!.amountCents = '251';
    await db.syncMetadata.put({
      id: `worker_sale_recovery:${shopId}:${actorA}:${operationId}`,
      shopId,
      updatedAt: now,
      value: {
        shopId,
        actorId: actorA,
        sessionId,
        cart: [],
        submission: {
          operationId,
          paymentMethod: 'card',
          clientCreatedAt: now,
          totalCents: '250',
          payload: mismatchedPayload,
        },
      },
    });
    await setCurrentAuthContext(db, actorA, now);
    noteLiveAuthIdentity(actorA);

    const result = await inspectCurrentActorSignOutWork(db);

    expect(result.unrecordedApprovedCardSaleCount).toBe(1);
    expect(result.status).toBe('LOCAL_RECOVERY_OR_ATTENTION');
  });

  it('keeps the approved-card warning when the outbox lookup fails', async () => {
    db = new ShopLocalDatabase(`sign-out-card-read-failure-${crypto.randomUUID()}`);
    await db.open();
    const operationId = 'a5000000-0000-4000-8000-000000000045';
    const cardSale = sale(actorA, operationId, 'card');
    await db.syncMetadata.put({
      id: `worker_sale_recovery:${shopId}:${actorA}:${operationId}`,
      shopId,
      updatedAt: now,
      value: {
        shopId,
        actorId: actorA,
        sessionId,
        cart: [],
        submission: {
          operationId,
          paymentMethod: 'card',
          clientCreatedAt: now,
          totalCents: '250',
          payload: cardSale.payload,
        },
      },
    });
    vi.spyOn(db.outbox, 'where').mockImplementation(() => {
      throw new Error('outbox unavailable');
    });

    await expect(countUnresolvedApprovedCardRecoveries(db, actorA)).resolves.toBe(1);
  });

  it.each([
    ['physical sale', 'a5000000-0000-4000-8000-000000000011', sale],
    ['physical cash expense', 'a5000000-0000-4000-8000-000000000012', expense],
  ] as const)(
    'warns before sign-out for a delivered REJECTED %s',
    async (_label, operationId, operationInput) => {
      db = new ShopLocalDatabase(`sign-out-rejected-${crypto.randomUUID()}`);
      await db.open();
      const operation = await enqueueAuthorizedTestOperation(
        enqueueOperation,
        db,
        { ...operationInput(actorA, operationId), bindingRole: 'worker' },
        now,
      );
      await db.outbox.update(operation.id, {
        deliveryState: 'DELIVERED',
        businessOutcome: 'REJECTED',
      });
      await setCurrentAuthContext(db, actorA, now);
      noteLiveAuthIdentity(actorA);

      const result = await inspectCurrentActorSignOutWork(db);
      expect(result).toMatchObject({
        status: 'LOCAL_RECOVERY_OR_ATTENTION',
        inspectionAvailable: true,
        unresolvedCount: 1,
        pendingSyncCount: 0,
        recoveryOrAttentionCount: 1,
      });
      expect(result.status).not.toBe('CLEAR');
      expect(JSON.stringify(result)).not.toContain(operationId);
      expect(await db.outbox.get(operation.id)).toMatchObject({
        deliveryState: 'DELIVERED',
        businessOutcome: 'REJECTED',
      });
    },
  );

  it('classifies the full durable sign-out matrix conservatively without mutating rows', async () => {
    db = new ShopLocalDatabase(`sign-out-matrix-${crypto.randomUUID()}`);
    await db.open();
    const addSale = async (suffix: number) =>
      enqueueAuthorizedTestOperation(
        enqueueOperation,
        db!,
        sale(actorA, `a5000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`),
        now,
      );
    const queued = await addSale(21);
    const leased = await addSale(22);
    const awaitingDependencies = await addSale(23);
    const accepted = await addSale(24);
    const rejectedSale = await addSale(25);
    const rejectedExpense = await enqueueAuthorizedTestOperation(
      enqueueOperation,
      db,
      { ...expense(actorA, 'a5000000-0000-4000-8000-000000000026'), bindingRole: 'worker' },
      now,
    );
    const needsAttention = await addSale(27);
    const localRecovery = await addSale(28);
    const deliveredUnresolved = await addSale(29);

    await db.outbox.update(leased.id, {
      deliveryState: 'LEASED',
      leaseOwner: 'sync-worker',
      leaseExpiresAt: '2026-10-10T08:05:00.000Z',
    });
    await db.outbox.update(awaitingDependencies.id, { deliveryState: 'AWAITING_DEPENDENCIES' });
    await db.outbox.update(accepted.id, {
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });
    await db.outbox.update(rejectedSale.id, {
      deliveryState: 'DELIVERED',
      businessOutcome: 'REJECTED',
    });
    await db.outbox.update(rejectedExpense.id, {
      deliveryState: 'DELIVERED',
      businessOutcome: 'REJECTED',
    });
    await db.outbox.update(needsAttention.id, {
      deliveryState: 'DELIVERED',
      businessOutcome: 'NEEDS_ATTENTION',
    });
    await db.outbox.update(localRecovery.id, { deliveryState: 'LOCAL_RECOVERY' });
    // DELIVERED + NONE violates the durable row contract and must fail closed.
    await db.outbox.update(deliveredUnresolved.id, { deliveryState: 'DELIVERED' });
    // Actor attribution is safe, but the malformed row must not be called clear.
    await db.outbox.put({ id: 'malformed-current-actor-row', actorId: actorA } as never);

    await setCurrentAuthContext(db, actorA, now);
    noteLiveAuthIdentity(actorA);
    const before = await db.outbox.toArray();
    const result = await inspectCurrentActorSignOutWork(db);
    expect(result).toMatchObject({
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      inspectionAvailable: true,
      unresolvedCount: 9,
      pendingSyncCount: 3,
      recoveryOrAttentionCount: 6,
      unsavedDraftCount: 0,
    });
    expect(await db.outbox.toArray()).toEqual(before);
    expect(JSON.stringify(result)).not.toContain('saleId');
    expect(JSON.stringify(result)).not.toContain('Cash supplies expense');
    expect(await db.outbox.get(queued.id)).toMatchObject({ deliveryState: 'QUEUED' });
    expect(await db.outbox.get(accepted.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });
  });

  it('does not warn for a terminal rejected operation with no physical local effect', async () => {
    db = new ShopLocalDatabase(`sign-out-nonphysical-${crypto.randomUUID()}`);
    await db.open();
    const template = await enqueueAuthorizedTestOperation(
      enqueueOperation,
      db,
      sale(actorA, 'a5000000-0000-4000-8000-000000000031'),
      now,
    );
    await db.outbox.update(template.id, {
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
    });
    const operationId = 'a5000000-0000-4000-8000-000000000032';
    await db.outbox.put({
      ...template,
      id: `${shopId}:${operationId}`,
      operationId,
      operationType: 'system.probe',
      payloadVersion: 1,
      payload: {},
      localSequence: template.localSequence + 100,
      deliveryState: 'DELIVERED',
      businessOutcome: 'REJECTED',
    });
    await setCurrentAuthContext(db, actorA, now);
    noteLiveAuthIdentity(actorA);

    expect(await inspectCurrentActorSignOutWork(db)).toMatchObject({
      status: 'CLEAR',
      inspectionAvailable: true,
      unresolvedCount: 0,
      pendingSyncCount: 0,
      recoveryOrAttentionCount: 0,
      unsavedDraftCount: 0,
    });
  });

  it('does not report CLEAR when the device has no current actor', async () => {
    db = new ShopLocalDatabase(`sign-out-no-actor-${crypto.randomUUID()}`);
    await db.open();
    const priorActorOperation = await enqueueAuthorizedTestOperation(
      enqueueOperation,
      db,
      sale(actorA, 'a5000000-0000-4000-8000-000000000041'),
      now,
    );
    await setCurrentAuthContext(db, null, now);
    noteLiveAuthIdentity(null);

    const result = await inspectCurrentActorSignOutWork(db);
    expect(result).toMatchObject({
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      inspectionAvailable: false,
      unresolvedCount: null,
      pendingSyncCount: null,
      recoveryOrAttentionCount: null,
      unsavedDraftCount: null,
    });
    expect(JSON.stringify(result)).not.toContain(priorActorOperation.operationId);
  });
});
