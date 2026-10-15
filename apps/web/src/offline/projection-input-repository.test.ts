import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCashProjection } from '@avyl/sync';
import { ShopLocalDatabase } from '../data/local/database';
import { enqueueOperation as persistEnqueueOperation } from '../data/local/outbox-repository';
import { enqueueAuthorizedTestOperation } from '../test/support/enqueue';
import { toSanitizedProjectionInputs } from './projection-input-repository';

const actorA = 'a1000000-0000-4000-8000-000000000001';
const actorB = 'a1000000-0000-4000-8000-000000000002';
const membershipA = 'a5000000-0000-4000-8000-000000000001';
const membershipB = 'a5000000-0000-4000-8000-000000000002';
const shop = 'a2000000-0000-4000-8000-000000000001';
const session = 'a3000000-0000-4000-8000-000000000001';

describe('sanitized physical projection inputs', () => {
  const databases: ShopLocalDatabase[] = [];
  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        await db.delete();
      }),
    );
  });

  it('keeps another actor’s cash effect while excluding expense text and other payload fields', async () => {
    const db = new ShopLocalDatabase(`projection-input-test-${crypto.randomUUID()}`);
    databases.push(db);
    const operationId = crypto.randomUUID();
    const expenseId = crypto.randomUUID();
    const privateDescription = 'Supplies';
    await enqueueAuthorizedTestOperation(persistEnqueueOperation, db, {
      operationId,
      operationType: 'expense.record',
      payloadVersion: 2,
      shopId: shop,
      actorId: actorA,
      shopSessionId: session,
      dependencyIds: [],
      payload: {
        expenseId,
        categoryCode: 'supplies',
        description: privateDescription,
        amountCents: '500',
        paymentSource: 'till_cash',
      },
      bindingRole: 'worker',
    });
    const rows = await db.outbox.toArray();
    const projectionInputs = toSanitizedProjectionInputs(
      rows as unknown as Record<string, unknown>[],
      [],
    );
    expect(projectionInputs).toHaveLength(1);
    expect(projectionInputs[0]).toMatchObject({
      safeInput: {
        operationId,
        shopId: shop,
        shopSessionId: session,
        operationType: 'expense.record',
        payloadVersion: 2,
        cashDeltaCents: '-500',
      },
    });
    expect(Object.keys(projectionInputs[0]!.safeInput!).sort()).toEqual(
      [
        'operationId',
        'shopId',
        'shopSessionId',
        'operationType',
        'payloadVersion',
        'localSequence',
        'inventoryLines',
        'cashDeltaCents',
        'resultCode',
        'observedPhysicalDomains',
      ].sort(),
    );
    expect(JSON.stringify(projectionInputs)).not.toContain(privateDescription);
    expect(JSON.stringify(projectionInputs)).not.toContain(expenseId);
    expect(JSON.stringify(projectionInputs)).not.toContain('categoryCode');
    expect(
      buildCashProjection(
        {
          shopId: shop,
          sessionId: session,
          expectedCents: '1000',
          movementOperationIds: [],
        },
        projectionInputs,
      ).projectedCurrentCashCents,
    ).toBe('500');
  });

  it('preserves actor ownership and the shared device sequence while deriving same-shop effects', async () => {
    const db = new ShopLocalDatabase(`shared-projection-input-test-${crypto.randomUUID()}`);
    databases.push(db);
    const operationA = crypto.randomUUID();
    const operationB = crypto.randomUUID();
    await enqueueAuthorizedTestOperation(persistEnqueueOperation, db, {
      operationId: operationA,
      operationType: 'expense.record',
      payloadVersion: 2,
      shopId: shop,
      actorId: actorA,
      membershipId: membershipA,
      shopSessionId: session,
      dependencyIds: [],
      payload: {
        expenseId: crypto.randomUUID(),
        categoryCode: 'supplies',
        description: 'Supplies',
        amountCents: '500',
        paymentSource: 'till_cash',
      },
      bindingRole: 'worker',
    });
    await enqueueAuthorizedTestOperation(persistEnqueueOperation, db, {
      operationId: operationB,
      operationType: 'expense.record',
      payloadVersion: 2,
      shopId: shop,
      actorId: actorB,
      membershipId: membershipB,
      shopSessionId: session,
      dependencyIds: [],
      payload: {
        expenseId: crypto.randomUUID(),
        categoryCode: 'supplies',
        description: 'Supplies',
        amountCents: '200',
        paymentSource: 'till_cash',
      },
      bindingRole: 'worker',
    });
    const [rowA, rowB] = await db.outbox.orderBy('localSequence').toArray();
    expect(rowA).toMatchObject({
      actorId: actorA,
      actorMembershipId: membershipA,
      localSequence: 1,
    });
    expect(rowB).toMatchObject({
      actorId: actorB,
      actorMembershipId: membershipB,
      deviceId: rowA?.deviceId,
      localSequence: 2,
    });
    const projectionInputs = toSanitizedProjectionInputs(
      (await db.outbox.toArray()) as unknown as Record<string, unknown>[],
      [],
    );
    expect(projectionInputs.every((item) => !('actorId' in item.safeInput!))).toBe(true);
    expect(JSON.stringify(projectionInputs)).not.toContain('Worker A private instruction');
    expect(JSON.stringify(projectionInputs)).not.toContain('Worker B private instruction');
    expect(
      buildCashProjection(
        {
          shopId: shop,
          sessionId: session,
          expectedCents: '1000',
          movementOperationIds: [],
        },
        projectionInputs,
      ).projectedCurrentCashCents,
    ).toBe('300');
  });
});
