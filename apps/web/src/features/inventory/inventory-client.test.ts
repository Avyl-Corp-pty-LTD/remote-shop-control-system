import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ShopLocalDatabase } from '../../data/local/database';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import type { InventoryRpcPort } from '../../data/remote/inventory-transport';
import {
  loadStockProducts,
  listPendingStockReceiveAttempts,
  replayPendingUnknownCostResolution,
  replayPendingStockReceive,
  submitOpeningStock,
  submitReceive,
  submitStockReceive,
  submitUnknownCostResolution,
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

  it('restores and replays the exact persisted stock receipt envelope after an uncertain send', async () => {
    const sent: Record<string, unknown>[] = [];
    let call = 0;
    const rpc: InventoryRpcPort = {
      invoke: async (_name, envelope) => {
        sent.push(envelope);
        call += 1;
        if (call === 1) throw new TypeError('connection dropped after send');
        return { data: { state: 'accepted', code: 'stock_received' }, error: null, status: 200 };
      },
    };
    const input = {
      attemptId: 'c1000000-0000-4000-8000-000000000041',
      receiptId: 'd1000000-0000-4000-8000-000000000041',
      role: 'owner' as const,
      lines: [
        {
          productId: 'e1000000-0000-4000-8000-000000000041',
          productName: 'Soap',
          unitMaxDecimals: 0,
          quantityText: '5',
          lineId: 'a1000000-0000-4000-8000-000000000041',
          cost: { basis: 'known', totalCostCents: '12000', evidence: 'Invoice 41' } as const,
        },
      ],
    };
    expect((await submitStockReceive(ctx(rpc), input)).kind).toBe('unresolved');
    const ownAttempt = await db.inventoryOperationAttempts.get([shopId, actorId, input.attemptId]);
    expect(ownAttempt).toBeTruthy();
    for (const [otherShopId, otherActorId, otherAttemptId] of [
      [shopId, '60000000-0000-4000-8000-0000000000c2', 'c1000000-0000-4000-8000-000000000042'],
      ['50000000-0000-4000-8000-0000000000c2', actorId, 'c1000000-0000-4000-8000-000000000043'],
    ]) {
      const otherOperationId = crypto.randomUUID();
      const otherAttempt = {
        ...ownAttempt!,
        shopId: otherShopId!,
        actorId: otherActorId!,
        attemptId: otherAttemptId!,
        operationId: otherOperationId,
        envelope: {
          ...ownAttempt!.envelope,
          shopId: otherShopId,
          actorId: otherActorId,
          operationId: otherOperationId,
        },
      };
      await db.inventoryOperationAttempts.add(otherAttempt);
      await db.inventoryAttemptRecoveryIndex.add({
        shopId: otherShopId!,
        attemptId: otherAttemptId!,
        operationId: otherOperationId,
        operationType: 'inventory.stock_receive',
        originActorId: otherActorId!,
        deviceId,
        state: 'SUBMITTED',
        ownerState: 'open',
        createdAt: otherAttempt.createdAt,
        submittedAt: otherAttempt.submittedAt,
        safeStatusCode: null,
      });
    }
    expect(await listPendingStockReceiveAttempts({ db, shopId, actorId })).toEqual([
      input.attemptId,
    ]);
    expect(await replayPendingStockReceive(ctx(rpc), input.attemptId)).toMatchObject({
      kind: 'recorded',
      code: 'stock_received',
    });
    expect(call).toBe(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  describe('cost-aware opening stock', () => {
    const soap = {
      productId: 'e1000000-0000-4000-8000-000000000021',
      productName: 'Soap',
      unitCode: 'each',
      unitMaxDecimals: 0,
    };
    const base = {
      attemptId: 'c1000000-0000-4000-8000-000000000021',
      openingId: 'd1000000-0000-4000-8000-000000000021',
    };
    const capture = () => {
      const sent: Record<string, unknown>[] = [];
      const rpc: InventoryRpcPort = {
        invoke: async (_name, envelope) => {
          sent.push(envelope as Record<string, unknown>);
          return {
            data: { state: 'accepted', code: 'opening_recorded' },
            error: null,
            status: 200,
          };
        },
      } as InventoryRpcPort;
      return { rpc, sent };
    };

    it('sends payload version 2 with the explicit cost and trimmed evidence', async () => {
      const { rpc, sent } = capture();
      await submitOpeningStock(ctx(rpc), {
        ...base,
        costAware: true,
        lines: [
          {
            ...soap,
            quantityText: '5',
            cost: { basis: 'known', totalCostCents: '25000', evidence: '  Invoice 7 ' },
          },
        ],
      });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        operationType: 'inventory.opening_balance',
        payloadVersion: 2,
      });
      const payload = sent[0]!.payload as { lines: Record<string, unknown>[] };
      expect(payload.lines[0]).toMatchObject({
        quantityThousandths: '5000',
        cost: { basis: 'known', totalCostCents: '25000', evidence: 'Invoice 7' },
      });
    });

    it('requires a cost for every stocked line and refuses one on a zero line', () => {
      const { rpc } = capture();
      expect(() =>
        submitOpeningStock(ctx(rpc), {
          ...base,
          costAware: true,
          lines: [{ ...soap, quantityText: '5' }],
        }),
      ).toThrow(/Say what Soap cost/);
      expect(() =>
        submitOpeningStock(ctx(rpc), {
          ...base,
          costAware: true,
          lines: [{ ...soap, quantityText: '0', cost: { basis: 'unknown' } }],
        }),
      ).toThrow(/has no stock/);
    });

    it('rejects known costs that are blank, zero, decimal or without evidence', () => {
      const { rpc } = capture();
      for (const cost of [
        { basis: 'known', totalCostCents: '', evidence: 'x' },
        { basis: 'known', totalCostCents: '0', evidence: 'x' },
        { basis: 'known', totalCostCents: '12.5', evidence: 'x' },
        { basis: 'known', totalCostCents: '123456789012', evidence: 'x' },
        { basis: 'known', totalCostCents: '100', evidence: '   ' },
        { basis: 'known_zero', evidence: '' },
      ] as const) {
        expect(() =>
          submitOpeningStock(ctx(rpc), {
            ...base,
            costAware: true,
            lines: [{ ...soap, quantityText: '5', cost }],
          }),
        ).toThrow();
      }
    });

    it('stays version 1 and refuses a cost field when costing is not active', async () => {
      const { rpc, sent } = capture();
      expect(() =>
        submitOpeningStock(ctx(rpc), {
          ...base,
          lines: [{ ...soap, quantityText: '5', cost: { basis: 'unknown' } }],
        }),
      ).toThrow(/once costing is active/);
      await submitOpeningStock(ctx(rpc), { ...base, lines: [{ ...soap, quantityText: '5' }] });
      expect(sent[0]).toMatchObject({ payloadVersion: 1 });
      expect(JSON.stringify(sent[0]!.payload)).not.toContain('cost');
    });
  });

  describe('stock receive', () => {
    const base = {
      attemptId: 'c1000000-0000-4000-8000-000000000031',
      receiptId: 'd1000000-0000-4000-8000-000000000031',
    };
    const line = {
      productId: 'e1000000-0000-4000-8000-000000000031',
      productName: 'Soap',
      unitMaxDecimals: 0,
      quantityText: '5',
      lineId: 'f1000000-0000-4000-8000-000000000031',
    };
    const capture = () => {
      const sent: Record<string, unknown>[] = [];
      const rpc = {
        invoke: async (_n: string, envelope: unknown) => {
          sent.push(envelope as Record<string, unknown>);
          return { data: { state: 'accepted', code: 'stock_received' }, error: null, status: 200 };
        },
      } as unknown as InventoryRpcPort;
      return { rpc, sent };
    };

    it("sends payload version 1 with the Owner's explicit cost and no supplier, order or payment", async () => {
      const { rpc, sent } = capture();
      await submitStockReceive(ctx(rpc), {
        ...base,
        role: 'owner',
        lines: [
          { ...line, cost: { basis: 'known', totalCostCents: '12000', evidence: ' Invoice 7 ' } },
        ],
      });
      expect(sent[0]).toMatchObject({
        operationType: 'inventory.stock_receive',
        payloadVersion: 1,
      });
      const payload = sent[0]!.payload as { receiptId: string; lines: Record<string, unknown>[] };
      expect(payload.lines[0]).toMatchObject({
        quantityThousandths: '5000',
        cost: { basis: 'known', totalCostCents: '12000', evidence: 'Invoice 7' },
      });
      expect(Object.keys(payload).sort()).toEqual(['lines', 'receiptId']);
    });

    it('requires a cost for every Owner line and a quantity above zero', () => {
      const { rpc } = capture();
      expect(() => submitStockReceive(ctx(rpc), { ...base, role: 'owner', lines: [line] })).toThrow(
        /Say what Soap cost/,
      );
      expect(() =>
        submitStockReceive(ctx(rpc), {
          ...base,
          role: 'owner',
          lines: [{ ...line, quantityText: '0', cost: { basis: 'unknown' } }],
        }),
      ).toThrow(/above zero/);
    });

    it('sends a Worker line as unknown and refuses a Worker cost', async () => {
      const { rpc, sent } = capture();
      await submitStockReceive(ctx(rpc), { ...base, role: 'worker', lines: [line] });
      const payload = sent[0]!.payload as { lines: { cost: unknown }[] };
      expect(payload.lines[0]!.cost).toEqual({ basis: 'unknown' });
      expect(() =>
        submitStockReceive(ctx(rpc), {
          ...base,
          role: 'worker',
          lines: [{ ...line, cost: { basis: 'known_zero', evidence: 'x' } }],
        }),
      ).toThrow(/Owner adds the cost/);
    });
  });

  it('sends one frozen prospective cost-resolution payload with the Owner-approved position', async () => {
    const sent: Record<string, unknown>[] = [];
    const rpc: InventoryRpcPort = {
      invoke: async (_name, envelope) => {
        sent.push(envelope as Record<string, unknown>);
        return { data: { state: 'accepted', code: 'cost_resolved' }, error: null, status: 200 };
      },
    };
    const result = await submitUnknownCostResolution(ctx(rpc), {
      attemptId: 'c1000000-0000-4000-8000-000000000041',
      resolutionId: 'd1000000-0000-4000-8000-000000000041',
      productId: 'e1000000-0000-4000-8000-000000000041',
      expectedPosition: {
        entryCount: '4',
        costedThousandths: '1000',
        uncostedThousandths: '2000',
        valueSubminor: '500000000',
      },
      resolveQuantityThousandths: '2000',
      totalCostCents: '30000',
      basis: 'known',
      evidence: ' Invoice 42 ',
    });
    expect(result.kind).toBe('recorded');
    expect(sent[0]).toMatchObject({
      operationType: 'inventory.cost_resolution',
      payloadVersion: 1,
    });
    expect(sent[0]?.payload).toEqual({
      resolutionId: 'd1000000-0000-4000-8000-000000000041',
      productId: 'e1000000-0000-4000-8000-000000000041',
      expectedPosition: {
        entryCount: '4',
        costedThousandths: '1000',
        uncostedThousandths: '2000',
        valueSubminor: '500000000',
      },
      resolveQuantityThousandths: '2000',
      totalCostCents: '30000',
      basis: 'known',
      evidence: 'Invoice 42',
    });
  });

  it('replays the exact saved cost-resolution envelope after an uncertain send', async () => {
    const sent: Record<string, unknown>[] = [];
    let call = 0;
    const rpc: InventoryRpcPort = {
      invoke: async (_name, envelope) => {
        sent.push(envelope as Record<string, unknown>);
        call += 1;
        if (call === 1) throw new TypeError('connection dropped after send');
        return { data: { state: 'accepted', code: 'cost_resolved' }, error: null, status: 200 };
      },
    };
    const input = {
      attemptId: 'c1000000-0000-4000-8000-000000000051',
      resolutionId: 'd1000000-0000-4000-8000-000000000051',
      productId: 'e1000000-0000-4000-8000-000000000051',
      expectedPosition: {
        entryCount: '4',
        costedThousandths: '1000',
        uncostedThousandths: '2000',
        valueSubminor: '500000000',
      },
      resolveQuantityThousandths: '2000',
      totalCostCents: '30000',
      basis: 'known' as const,
      evidence: 'Invoice 51',
    };
    expect((await submitUnknownCostResolution(ctx(rpc), input)).kind).toBe('unresolved');
    expect(await replayPendingUnknownCostResolution(ctx(rpc), input.attemptId)).toMatchObject({
      kind: 'recorded',
      code: 'cost_resolved',
    });
    expect(call).toBe(2);
    expect(sent[1]).toEqual(sent[0]);
  });
});
