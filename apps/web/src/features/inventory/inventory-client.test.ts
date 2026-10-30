import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ShopLocalDatabase } from '../../data/local/database';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import type { InventoryRpcPort } from '../../data/remote/inventory-transport';
import {
  loadStockProducts,
  submitOpeningStock,
  submitReceive,
  submitCostingCheckpointAttestation,
  type InventoryRecordContext,
} from './inventory-client';

const shopId = '50000000-0000-4000-8000-0000000000c1';
const actorId = '60000000-0000-4000-8000-0000000000c1';
const membershipId = '70000000-0000-4000-8000-0000000000c1';
const sessionId = '80000000-0000-4000-8000-0000000000c1';
const notUsed = {} as SupabaseClient;

describe('Owner stock product reader', () => {
  const row = {
    productId: '90000000-0000-4000-8000-000000000001',
    name: 'Bread',
    unitCode: 'each',
    unitMaxDecimals: 0,
    isActive: true,
    isSellable: true,
    isInitialized: false,
    expectedQuantityThousandths: '0',
    lowStockThresholdThousandths: null,
    thresholdVersion: null,
    inTransitThousandths: '0',
    lastReceiptAt: null,
  };

  it('returns an eligible uninitialized physical product from the canonical reader', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [row], error: null });
    const client = { rpc } as unknown as SupabaseClient;

    await expect(loadStockProducts(client, shopId)).resolves.toEqual([row]);
    expect(rpc).toHaveBeenCalledWith('list_stock_products', { p_shop_id: shopId });
  });

  it('rejects missing or malformed reader data instead of treating it as an empty result', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const client = { rpc } as unknown as SupabaseClient;

    await expect(loadStockProducts(client, shopId)).rejects.toThrow();
  });
});

function port(
  response: Awaited<ReturnType<InventoryRpcPort['invoke']>> | Error,
): InventoryRpcPort & { readonly calls: number } {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    invoke: async () => {
      calls += 1;
      if (response instanceof Error) throw response;
      return response;
    },
  };
}

describe('receiving submit through the durable attempt (Sprint 11.4)', () => {
  let db: ShopLocalDatabase;
  let deviceId: string;
  let ctx: (
    rpc: InventoryRpcPort,
    sessionAvailable?: () => Promise<boolean>,
  ) => InventoryRecordContext;
  const lines = [{ purchaseLineId: 'a1000000-0000-4000-8000-000000000001', thousandths: '2000' }];
  const receiptLineIds = {
    'a1000000-0000-4000-8000-000000000001': 'b1000000-0000-4000-8000-000000000001',
  };

  beforeEach(async () => {
    db = new ShopLocalDatabase(`inventory-client-${crypto.randomUUID()}`);
    deviceId = (
      await seedTestEnqueueAuthority(db, {
        shopId,
        actorId,
        membershipId,
        shopSessionId: sessionId,
        bindingRole: 'worker',
      })
    ).deviceId;
    ctx = (rpc, sessionAvailable = async () => true) => ({
      db,
      client: notUsed,
      port: rpc,
      shopId,
      actorId,
      deviceId,
      membershipId,
      shopSessionId: sessionId,
      sessionAvailable,
    });
  });
  afterEach(async () => {
    db.close();
    await db.delete();
  });

  it('records an accepted receipt and keeps the terminal identity', async () => {
    const rpc = port({ data: { state: 'accepted', code: 'receipt_recorded' }, error: null });
    const result = await submitReceive(ctx(rpc), {
      attemptId: 'c1000000-0000-4000-8000-000000000001',
      receiptId: 'd1000000-0000-4000-8000-000000000001',
      purchaseId: 'e1000000-0000-4000-8000-000000000001',
      lines,
      receiptLineIds,
    });
    expect(result).toMatchObject({ kind: 'recorded', code: 'receipt_recorded' });
    expect(rpc.calls).toBe(1);
  });

  it('reports a refused over-receipt as rejected with no second send on retry', async () => {
    const rpc = port({
      data: { state: 'rejected', code: 'quantity_exceeds_remaining' },
      error: null,
    });
    const input = {
      attemptId: 'c1000000-0000-4000-8000-000000000002',
      receiptId: 'd1000000-0000-4000-8000-000000000002',
      purchaseId: 'e1000000-0000-4000-8000-000000000001',
      lines,
      receiptLineIds,
    };
    expect(await submitReceive(ctx(rpc), input)).toMatchObject({
      kind: 'rejected',
      code: 'quantity_exceeds_remaining',
    });
    const again = await submitReceive(ctx(rpc), input);
    expect(again).toMatchObject({ kind: 'rejected' });
    expect(rpc.calls).toBe(1);
  });

  it('sends nothing and creates no attempt when the session is unavailable', async () => {
    const rpc = port({ data: null, error: null });
    const result = await submitReceive(
      ctx(rpc, async () => false),
      {
        attemptId: 'c1000000-0000-4000-8000-000000000003',
        receiptId: 'd1000000-0000-4000-8000-000000000003',
        purchaseId: 'e1000000-0000-4000-8000-000000000001',
        lines,
        receiptLineIds,
      },
    );
    expect(result.kind).toBe('not_sent');
    expect(rpc.calls).toBe(0);
    expect(await db.inventoryOperationAttempts.count()).toBe(0);
  });

  it('names the product in opening quantity precision errors instead of exposing its UUID', () => {
    expect(() =>
      submitOpeningStock(ctx(port({ data: null, error: null })), {
        attemptId: 'c1000000-0000-4000-8000-000000000011',
        openingId: 'd1000000-0000-4000-8000-000000000011',
        lines: [
          {
            productId: 'e1000000-0000-4000-8000-000000000011',
            productName: 'Soap',
            unitCode: 'each',
            unitMaxDecimals: 0,
            quantityText: '1.2',
          },
        ],
      }),
    ).toThrow('Enter a valid quantity for Soap.');
  });

  it('keeps an interrupted send recoverable with the same identity instead of minting a new one', async () => {
    const rpc = port(new TypeError('network connection lost'));
    const input = {
      attemptId: 'c1000000-0000-4000-8000-000000000004',
      receiptId: 'd1000000-0000-4000-8000-000000000004',
      purchaseId: 'e1000000-0000-4000-8000-000000000001',
      lines,
      receiptLineIds,
    };
    const result = await submitReceive(ctx(rpc), input);
    expect(result.kind).toBe('unresolved');
    const [attempt] = await db.inventoryOperationAttempts.toArray();
    expect(attempt).toMatchObject({ state: 'SUBMITTED' });
    expect(
      await db.inventoryAttemptRecoveryIndex
        .where('[shopId+ownerState]')
        .equals([shopId, 'open'])
        .count(),
    ).toBe(1);
  });

  it('accepts checkpoint device counts 1, 999, and 1000', async () => {
    const rpc = port({ data: { state: 'accepted', code: 'checkpoint_attested' }, error: null });
    for (const [index, knownDeviceCount] of [1, 999, 1000].entries()) {
      await expect(
        submitCostingCheckpointAttestation(ctx(rpc), {
          attemptId: `c1000000-0000-4000-8000-${String(index + 20).padStart(12, '0')}`,
          knownDeviceCount,
          evidence: 'Owner reviewed the devices included in the sync check.',
        }),
      ).resolves.toMatchObject({ kind: 'recorded', code: 'checkpoint_attested' });
    }
    expect(rpc.calls).toBe(3);
  });

  it('rejects checkpoint device counts above 1000 before sending', () => {
    const rpc = port({ data: { state: 'accepted', code: 'checkpoint_attested' }, error: null });
    expect(() =>
      submitCostingCheckpointAttestation(ctx(rpc), {
        attemptId: 'c1000000-0000-4000-8000-000000000099',
        knownDeviceCount: 1001,
        evidence: 'Owner reviewed the devices included in the sync check.',
      }),
    ).toThrow('Enter the number of shop devices included in this sync check.');
    expect(rpc.calls).toBe(0);
  });
});
