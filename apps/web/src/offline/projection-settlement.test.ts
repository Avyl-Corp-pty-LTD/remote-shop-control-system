import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { enqueueOperation as persistEnqueueOperation } from '../data/local/outbox-repository';
import { ShopLocalDatabase } from '../data/local/database';
import {
  enqueueAuthorizedTestOperation,
  persistClaimedResultForTest,
  seedInitializedPhysicalStockForTest,
} from '../test/support/enqueue';
import type { WorkerPullSource } from '../data/remote/sync-pull';
import { setCurrentAuthContext } from '../data/local/auth-context';
import type { WorkerResolutionObservation } from '../data/remote/operation-resolution';
import { loadWorkerOperationalProjection, refreshAndRebase } from './projection-coordinator';
import { readOwnWorkerSavedItemStatuses } from '../routes/worker/saved-item-data';
import {
  workerDomainLines,
  workerHeadlineCopy,
  workerModifiers,
} from '../features/resolution/worker-presentation';

const shop = '13000000-0000-4000-8000-000000000001';
const actor = '13000000-0000-4000-8000-000000000002';
const session = '13000000-0000-4000-8000-000000000003';
const productA = '13000000-0000-4000-8000-00000000000a';
const productB = '13000000-0000-4000-8000-00000000000b';
const operation = '13000000-0000-4000-8000-000000000005';
const device = '13000000-0000-4000-8000-000000000007';
const instant = '2026-10-09T08:00:00.000Z';

function source(observations: () => WorkerResolutionObservation[]): WorkerPullSource {
  const balance = (productId: string) => ({
    product_id: productId,
    shop_id: shop,
    expected_quantity_thousandths: '5000',
    is_active: true,
    is_sellable: true,
    unit_code: 'each',
  });
  const initialised = (productId: string) => ({
    productId,
    isInitialized: true,
    isActive: true,
    isSellable: true,
    expectedQuantityThousandths: '5000',
    lowStockThresholdThousandths: null,
    thresholdVersion: null,
    inTransitThousandths: '0',
    state: 'in_stock',
  });
  return {
    contractVersion: 2,
    resolveAuthorization: async () => ({ actorId: actor, accessToken: 'test-access-token' }),
    readResolutionObservations: async () => observations(),
    catalogue: async () =>
      [productA, productB].map((productId) => ({
        product_id: productId,
        shop_id: shop,
        name: productId === productA ? 'Bread' : 'Milk',
        kind: 'physical',
        unit_code: 'each',
        unit_max_decimals: 0,
        pricing_mode: 'fixed',
        is_active: true,
        price_id: productId,
        price_cents: '500',
        price_effective_from: instant,
        updated_at: instant,
      })),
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
      balances: [balance(productA), balance(productB)],
      movements: [],
      initialization: [initialised(productA), initialised(productB)],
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

describe('Phase 3 same-refresh settlement (CLS-T7) and fault preservation (FLT-T6)', () => {
  const databases: ShopLocalDatabase[] = [];
  async function seededSale() {
    const db = new ShopLocalDatabase(`projection-settlement-${crypto.randomUUID()}`);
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
    const created = await seedInitializedPhysicalStockForTest(
      db,
      shop,
      [productA, productB],
      instant,
    );
    await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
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
              productId: productA,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: productA,
              expectedLineTotalCents: '500',
            },
            {
              lineId: device,
              productId: productB,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: productB,
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: actor, method: 'cash', amountCents: '1000' }],
        },
        catalogueProductKinds: { [productA]: 'physical', [productB]: 'physical' },
      },
      instant,
    );
    if (created) await db.snapshots.delete(`${shop}:worker_projection`);
    await persistClaimedResultForTest(db, shop, actor, operation, {
      kind: 'result',
      operationId: operation,
      state: 'needs_attention',
      code: 'session_not_active',
      receivedAt: instant,
      processedAt: instant,
      payloadHash: 'a'.repeat(64),
      metadata: {},
      replayed: false,
    });
    return db;
  }
  const verifyA: WorkerResolutionObservation = {
    operationId: operation,
    subjectKind: 'operation',
    subjectId: operation,
    recordId: '13000000-0000-4000-8000-0000000000c1',
    resolutionSeq: 1,
    tier: 'unresolved',
    classifierVersion: 'rcss.resolution.exposure.v1',
    verifiedDomains: ['inventory'],
    verifiedProducts: [productA],
  };
  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        await db.delete();
      }),
    );
  });

  it('CLS-T7 a first verifying observation clears that product in the same refresh, idempotently', async () => {
    const db = await seededSale();
    const before = await refreshAndRebase(
      db,
      source(() => []),
      shop,
      instant,
    );
    expect(before.inventory.quantitiesThousandths).toMatchObject({
      [productA]: '4000',
      [productB]: '4000',
    });
    const refreshed = await refreshAndRebase(
      db,
      source(() => [verifyA]),
      shop,
      instant,
    );
    // The stored row holds the observation and this same refresh stopped counting product A.
    expect(
      (await db.outbox.get(`${shop}:${operation}`))?.resolutionObservations?.[
        `operation:${operation}`
      ]?.recordId,
    ).toBe(verifyA.recordId);
    expect(refreshed.inventory.quantitiesThousandths).toMatchObject({
      [productA]: '5000',
      [productB]: '4000',
    });
    expect(refreshed.cash.currentUnresolvedCashCents).toBe('1000');
    expect(refreshed.inventory.unresolvedOperationIds).toEqual([operation]);
    const loaded = await loadWorkerOperationalProjection(db, shop);
    expect(loaded?.inventory.quantitiesThousandths).toEqual(
      refreshed.inventory.quantitiesThousandths,
    );
    // A second refresh with the same observation changes nothing.
    const again = await refreshAndRebase(
      db,
      source(() => [verifyA]),
      shop,
      instant,
    );
    expect(again.inventory).toEqual(refreshed.inventory);
    expect(again.cash).toEqual(refreshed.cash);
  });

  it('CLS-T8 Worker detail reads the settlement the projection consumed in that refresh', async () => {
    const db = await seededSale();
    const refreshed = await refreshAndRebase(
      db,
      source(() => [verifyA]),
      shop,
      instant,
    );
    const [status] = await readOwnWorkerSavedItemStatuses(db, shop, actor, operation);
    const loaded = await loadWorkerOperationalProjection(db, shop);
    // The detail settlement is the one the display projection's builders consumed, and that
    // projection equals the refresh result (no second classification policy).
    expect(status?.settlement).toEqual(loaded?.settlements.get(operation));
    expect(loaded?.settlements.get(operation)).toEqual(refreshed.settlements.get(operation));
    expect(loaded?.inventory).toEqual(refreshed.inventory);
    // Hand-written expectations (CLS-T1 row: needs_attention sale, product A verified).
    const lines = workerDomainLines(status!.settlement, {
      accepted: false,
      productName: (id) => (id === productA ? 'Bread' : 'Milk'),
      formatAmount: (cents) => `R${(Number(cents) / 100).toFixed(2)}`,
    });
    expect(lines).toEqual([
      {
        domain: 'cash',
        text: 'Cash: this tablet still counts R10.00 in its till total, pending review.',
      },
      {
        domain: 'stock',
        text: 'Stock for Bread: accounted for in shop records after Owner review. This tablet no longer counts it.',
      },
      { domain: 'stock', text: 'Stock for Milk: this tablet still counts it, pending review.' },
    ]);
    // …and the words agree with the totals: A is no longer counted, B and the cash still are.
    expect(refreshed.inventory.quantitiesThousandths).toMatchObject({
      [productA]: '5000',
      [productB]: '4000',
    });
    expect(refreshed.cash.currentUnresolvedCashCents).toBe('1000');
    expect(workerHeadlineCopy[status!.headline].label).toBe('Needs Owner review');
    expect(workerModifiers(status!.settlement)).toEqual(['Partly accounted for']);
  });

  it('CLS-T7 a regression detected in this refresh takes effect in this refresh', async () => {
    const db = await seededSale();
    await refreshAndRebase(
      db,
      source(() => [verifyA]),
      shop,
      instant,
    );
    const regressed = await refreshAndRebase(
      db,
      source(() => [
        {
          ...verifyA,
          recordId: '13000000-0000-4000-8000-0000000000c2',
          resolutionSeq: 2,
          verifiedDomains: [],
          verifiedProducts: [],
        },
      ]),
      shop,
      instant,
    );
    expect(regressed.inventory.quantitiesThousandths).toMatchObject({
      [productA]: '4000',
      [productB]: '4000',
    });
  });

  it('FLT-T6 pull and rebase preserve faults byte for byte', async () => {
    const db = await seededSale();
    await refreshAndRebase(
      db,
      source(() => [verifyA]),
      shop,
      instant,
    );
    await refreshAndRebase(
      db,
      source(() => [{ ...verifyA, recordId: '13000000-0000-4000-8000-0000000000c3' }]),
      shop,
      instant,
    );
    const fault = JSON.stringify(
      (await db.outbox.get(`${shop}:${operation}`))?.resolutionObservationFaults,
    );
    expect(fault).toContain('resolution_observation_conflict');
    await refreshAndRebase(
      db,
      source(() => [verifyA]),
      shop,
      instant,
    );
    await refreshAndRebase(
      db,
      source(() => []),
      shop,
      instant,
    );
    expect(
      JSON.stringify((await db.outbox.get(`${shop}:${operation}`))?.resolutionObservationFaults),
    ).toBe(fault);
  });
});
