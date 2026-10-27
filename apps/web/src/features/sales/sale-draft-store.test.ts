import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = vi.hoisted(() => new Map<string, Record<string, unknown>>());
vi.mock('../../data/local/database', () => ({
  localDatabase: {
    syncMetadata: {
      put: async (row: Record<string, unknown>) => stored.set(String(row.id), row),
      get: async (id: string) => stored.get(id),
      delete: async (id: string) => stored.delete(id),
      toArray: async () => [...stored.values()],
    },
  },
}));

import {
  clearWorkerSaleRecovery,
  countUnresolvedApprovedCardRecoveries,
  markWorkerCardRecoveryExternallyResolved,
  readWorkerSaleRecovery,
  saveWorkerSaleRecovery,
} from './sale-draft-store';
import { createSaleSubmission, makeSaleCartLine } from './sale-domain';

const shopId = '10000000-0000-4000-8000-000000000001';
const actorId = '20000000-0000-4000-8000-000000000001';

function recovery(paymentMethod: 'cash' | 'card' = 'card') {
  const product = {
    id: '60000000-0000-4000-8000-000000000001',
    shopId,
    name: 'Tea',
    kind: 'physical' as const,
    unitCode: 'each',
    unitMaxDecimals: 0,
    pricingMode: 'fixed' as const,
    isActive: true,
    priceId: '70000000-0000-4000-8000-000000000001',
    priceCents: '7300',
    priceEffectiveFrom: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    fetchedAt: '2026-10-11T08:00:00.000Z',
  };
  const cart = [makeSaleCartLine(product)];
  return {
    shopId,
    actorId,
    sessionId: '30000000-0000-4000-8000-000000000001',
    cart,
    submission: createSaleSubmission(
      cart,
      paymentMethod,
      paymentMethod === 'card' ? { cardTerminalApproved: true } : {},
    ),
  };
}

describe('Worker sale recovery draft', () => {
  beforeEach(() => stored.clear());

  it('persists the approved sale identity and payload for refresh recovery', async () => {
    const value = recovery();
    await saveWorkerSaleRecovery(value);
    expect(await readWorkerSaleRecovery(shopId, actorId)).toEqual(value);
  });

  it('ignores a damaged or mismatched recovery record', async () => {
    const value = recovery();
    await saveWorkerSaleRecovery(value);
    const key = `worker_sale_recovery:${shopId}:${actorId}:${value.submission.operationId}`;
    stored.set(key, { id: key, value: { ...value, actorId: shopId } });
    expect(await readWorkerSaleRecovery(shopId, actorId)).toBeNull();
  });

  it('clears only the account scoped card recovery row', async () => {
    const value = recovery();
    await saveWorkerSaleRecovery(value);
    await clearWorkerSaleRecovery(shopId, actorId, value.submission.operationId);
    expect(await readWorkerSaleRecovery(shopId, actorId)).toBeNull();
  });

  it('persists cash sales through the same account scoped recovery lane', async () => {
    const value = recovery('cash');
    await saveWorkerSaleRecovery(value);
    expect(await readWorkerSaleRecovery(shopId, actorId)).toEqual(value);
  });

  it('retains explicit external terminal reversal evidence and no longer treats the card sale as unresolved', async () => {
    const value = recovery();
    await saveWorkerSaleRecovery(value);
    await markWorkerCardRecoveryExternallyResolved(shopId, actorId, value.submission.operationId);
    const restored = await readWorkerSaleRecovery(shopId, actorId, value.submission.operationId);
    expect(restored?.externalTerminalResolutionAt).toMatch(/^\d{4}-/u);
    await expect(
      countUnresolvedApprovedCardRecoveries(
        { syncMetadata: { toArray: async () => [...stored.values()] } } as never,
        actorId,
      ),
    ).resolves.toBe(0);
  });

  it('counts unresolved externally approved card recovery for sign-out inspection', async () => {
    const value = recovery();
    await saveWorkerSaleRecovery(value);
    await expect(
      countUnresolvedApprovedCardRecoveries(
        { syncMetadata: { toArray: async () => [...stored.values()] } } as never,
        actorId,
      ),
    ).resolves.toBe(1);
  });
});
