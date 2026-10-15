import { describe, expect, it } from 'vitest';
import { parseWorkerPullSnapshotByVersion } from './sync-pull';

const shopId = '11111111-1111-4111-8111-111111111111';
const productId = '22222222-2222-4222-8222-222222222222';

const v1 = {
  shopId,
  fetchedAt: '2026-10-13T08:00:00.000Z',
  catalogue: [],
  projectionProductReferences: [],
  sessions: [],
  inventory: { items: [{ productId, quantityThousandths: '-2000' }], movementOperationIds: [] },
  cash: { sessionId: null, expectedCents: null, movementOperationIds: [] },
};

const initialization = {
  productId,
  isInitialized: true,
  isActive: true,
  isSellable: true,
  expectedQuantityThousandths: '-2000',
  lowStockThresholdThousandths: '3000',
  thresholdVersion: 2,
  inTransitThousandths: '5000',
  state: 'negative_expected',
};

const v2 = {
  ...v1,
  contractVersion: 2,
  inventory: { ...v1.inventory, initialization: [initialization] },
};

describe('worker snapshot contract versions (Sprint 11.4)', () => {
  it('reads a legacy payload with no version as contract version 1 (persisted projections survive)', () => {
    const parsed = parseWorkerPullSnapshotByVersion(v1);
    expect(parsed.contractVersion).toBe(1);
  });

  it('parses an explicit version 2 with canonical initialization, threshold version and in-transit', () => {
    const parsed = parseWorkerPullSnapshotByVersion(v2);
    expect(parsed.contractVersion).toBe(2);
    expect(parsed.contractVersion === 2 && parsed.snapshot.inventory.initialization).toEqual([
      initialization,
    ]);
  });

  it('keeps the version 1 shape closed: version 2 fields inside a version 1 payload are rejected', () => {
    expect(() =>
      parseWorkerPullSnapshotByVersion({
        ...v1,
        inventory: { ...v1.inventory, initialization: [initialization] },
      }),
    ).toThrow();
  });

  it('rejects a version 2 payload that omits initialization, invents a state, or carries cost or actor data', () => {
    expect(() => parseWorkerPullSnapshotByVersion({ ...v2, inventory: v1.inventory })).toThrow();
    expect(() =>
      parseWorkerPullSnapshotByVersion({
        ...v2,
        inventory: {
          ...v1.inventory,
          initialization: [{ ...initialization, state: 'actual_stock' }],
        },
      }),
    ).toThrow();
    expect(() =>
      parseWorkerPullSnapshotByVersion({
        ...v2,
        inventory: {
          ...v1.inventory,
          initialization: [{ ...initialization, lineCostCents: '900' }],
        },
      }),
    ).toThrow();
  });

  it('refuses an unknown contract version instead of guessing', () => {
    expect(() => parseWorkerPullSnapshotByVersion({ ...v1, contractVersion: 3 })).toThrow(
      'Unsupported',
    );
  });
});
