import { describe, expect, it } from 'vitest';
import { pullWorkerSnapshot, WorkerPullError, type WorkerPullSource } from './sync-pull';

const shop = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c1';
const session = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c2';
const product = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c3';
const operation = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c4';
const valid = {
  catalogue: async (requestedShopId: string) => {
    expect(requestedShopId).toBe(shop);
    return [
      {
        product_id: product,
        shop_id: shop,
        name: 'Tea',
        kind: 'physical',
        unit_code: 'each',
        unit_max_decimals: 0,
        pricing_mode: 'fixed',
        is_active: true,
        price_id: product,
        price_cents: '125',
        price_effective_from: '2026-10-09T07:00:00.000Z',
        updated_at: '2026-10-09T07:00:00.000Z',
      },
    ];
  },
  sessions: async (requestedShopId: string, relevant: readonly string[]) => {
    expect(requestedShopId).toBe(shop);
    expect(relevant).toEqual([]);
    return [
      {
        id: session,
        shop_id: shop,
        state: 'active',
        business_date: '2026-10-09',
        opened_at: '2026-10-09T07:00:00.000Z',
        created_at: '2026-10-09T07:00:00.000Z',
      },
    ];
  },
  inventory: async (requestedShopId: string) => {
    expect(requestedShopId).toBe(shop);
    return {
      balances: [
        {
          product_id: product,
          shop_id: shop,
          expected_quantity_thousandths: '2000',
          is_active: true,
          is_sellable: true,
          unit_code: 'each',
        },
      ],
      movements: [{ shop_id: shop, operation_id: operation }],
    };
  },
  cash: async (requestedShopId: string, sessionId: string | null) => {
    expect(requestedShopId).toBe(shop);
    expect(sessionId).toBeNull();
    return {
      position: {
        shop_id: shop,
        shop_session_id: session,
        state: 'active',
        expected_cash_cents: '950',
        basis_cents: '1000',
        movement_net_cents: '-50',
      },
      movements: [{ shop_id: shop, operation_id: operation }],
    };
  },
};
const validSource: WorkerPullSource = valid;

describe('worker scoped pull validation', () => {
  it('normalizes a valid minimal worker snapshot and movement IDs', async () => {
    const snapshot = await pullWorkerSnapshot(
      validSource,
      shop.toUpperCase(),
      [],
      '2026-10-09T08:00:00.000Z',
    );
    expect(snapshot.shopId).toBe(shop);
    expect(snapshot.inventory.items[0]?.quantityThousandths).toBe('2000');
    expect(snapshot.inventory.movementOperationIds).toEqual([operation]);
    expect(snapshot.cash).toEqual({
      sessionId: session,
      expectedCents: '950',
      movementOperationIds: [operation],
    });
  });

  it('accepts the single statement snapshot adapter shape and verifies its shop scope', async () => {
    const raw = {
      shop_id: shop,
      catalogue: await valid.catalogue(shop),
      projection_product_references: [],
      sessions: await valid.sessions(shop, []),
      inventory: await valid.inventory(shop),
      cash: await valid.cash(shop, null),
    };
    const snapshot = await pullWorkerSnapshot(
      {
        readSnapshot: async (_requestedShop, _sessions, operations) => {
          expect(_requestedShop).toBe(shop);
          expect(_sessions).toEqual([]);
          expect(operations).toEqual([operation]);
          return raw;
        },
      },
      shop,
      [],
      '2026-10-09T08:00:00.000Z',
      [operation.toUpperCase(), operation],
    );
    expect(snapshot.cash.expectedCents).toBe('950');
    await expect(
      pullWorkerSnapshot({ readSnapshot: async () => ({ ...raw, shop_id: session }) }, shop, []),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });

  it('fails closed on malformed values, extra fields, and cross-shop rows', async () => {
    for (const change of [
      {
        catalogue: async () => [
          { ...((await valid.catalogue(shop)) as Array<object>)[0], price_cents: 12 },
        ],
      },
      {
        inventory: async () => ({
          balances: [
            {
              ...((await valid.inventory(shop)).balances as Array<object>[number]),
              impossible: true,
            },
          ],
          movements: [],
        }),
      },
      {
        sessions: async () => [
          { ...((await valid.sessions(shop, [])) as Array<object>)[0], shop_id: session },
        ],
      },
    ]) {
      await expect(pullWorkerSnapshot({ ...valid, ...change }, shop, [])).rejects.toMatchObject({
        code: 'malformed_remote_data',
      });
    }
  });

  it('maps authorization and remote failures to bounded codes', async () => {
    await expect(
      pullWorkerSnapshot(
        {
          ...valid,
          inventory: async () => {
            throw new WorkerPullError('authorization_denied');
          },
        },
        shop,
        [],
      ),
    ).rejects.toMatchObject({ code: 'authorization_denied' });
    await expect(
      pullWorkerSnapshot(
        {
          ...valid,
          catalogue: async () => {
            throw new WorkerPullError('remote_read_failed');
          },
        },
        shop,
        [],
      ),
    ).rejects.toMatchObject({ code: 'remote_read_failed' });
  });

  it('bounds every pull scope and response collection before accepting a snapshot', async () => {
    let called = false;
    await expect(
      pullWorkerSnapshot(
        {
          readSnapshot: async () => {
            called = true;
            return {};
          },
        },
        shop,
        [],
        '2026-10-09T08:00:00.000Z',
        [],
        Array.from(
          { length: 513 },
          (_, index) => `4f2ecaa2-90f0-4b77-9f4a-${String(index + 1).padStart(12, '0')}`,
        ),
      ),
    ).rejects.toMatchObject({ code: 'projection_scope_exceeded' });
    expect(called).toBe(false);
    await expect(pullWorkerSnapshot(validSource, 'not-a-uuid', [])).rejects.toMatchObject({
      code: 'malformed_remote_data',
    });

    const raw = {
      shop_id: shop,
      catalogue: await valid.catalogue(shop),
      projection_product_references: [],
      sessions: await valid.sessions(shop, []),
      inventory: await valid.inventory(shop),
      cash: await valid.cash(shop, null),
    };
    const row = ((await valid.catalogue(shop)) as Array<Record<string, unknown>>)[0]!;
    const inventory = await valid.inventory(shop);
    const sessionRow = ((await valid.sessions(shop, [])) as Array<Record<string, unknown>>)[0]!;
    const oversized = [
      { catalogue: Array(2049).fill(row) },
      { sessions: Array(257).fill(sessionRow) },
      {
        projection_product_references: Array(513).fill({
          product_id: product,
          shop_id: shop,
          product_kind: 'physical',
        }),
      },
      { inventory: { ...inventory, balances: Array(10001).fill(inventory.balances[0]) } },
      {
        inventory: {
          ...inventory,
          movements: Array(4097).fill({ shop_id: shop, operation_id: operation }),
        },
      },
    ];
    for (const change of oversized)
      await expect(
        pullWorkerSnapshot({ readSnapshot: async () => ({ ...raw, ...change }) }, shop, []),
      ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });
});
