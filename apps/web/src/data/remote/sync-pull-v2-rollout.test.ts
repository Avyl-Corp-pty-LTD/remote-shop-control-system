import { describe, expect, it } from 'vitest';
import {
  createSupabaseWorkerPullSource,
  pullWorkerSnapshot,
  snapshotContractVersion,
} from './sync-pull';

const shop = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c1';
const actor = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c9';
const product = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c3';
const authorization = { actorId: actor, accessToken: 'token-for-test' };
const fetchedAt = '2026-10-13T08:00:00.000Z';

const fakeClient = {
  supabaseUrl: 'https://rollout-test.supabase.co',
  supabaseKey: 'public-key',
  headers: {},
  rest: {},
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
  },
} as never;

const v1Raw = {
  shop_id: shop,
  catalogue: [],
  projection_product_references: [],
  sessions: [],
  inventory: { balances: [], movements: [] },
  cash: { position: null, movements: [] },
};

const initialization = {
  productId: product,
  isInitialized: true,
  isActive: true,
  isSellable: true,
  expectedQuantityThousandths: '2000',
  lowStockThresholdThousandths: '3000',
  thresholdVersion: 1,
  inTransitThousandths: '0',
  state: 'low_stock',
};
const v2Raw = {
  ...v1Raw,
  snapshot_version: 2,
  inventory: { balances: [], movements: [], initialization: [initialization] },
};

function recordingSource(
  payload: unknown,
  contractVersion?: 1 | 2,
): { source: Parameters<typeof pullWorkerSnapshot>[0]; urls: string[] } {
  const urls: string[] = [];
  const fetchRequest = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  const base = createSupabaseWorkerPullSource(
    fakeClient,
    fetchRequest,
    contractVersion === undefined ? {} : { contractVersion },
  );
  return { source: base, urls };
}

describe('worker snapshot production contract (Sprint 11.4 rollout)', () => {
  it('production source requests the version 2 RPC by default', async () => {
    const { source, urls } = recordingSource(v2Raw);
    expect(source.contractVersion).toBe(2);
    const snapshot = await pullWorkerSnapshot(
      source,
      shop,
      [],
      fetchedAt,
      [],
      [product],
      authorization,
    );
    expect(urls).toEqual(['https://rollout-test.supabase.co/rest/v1/rpc/worker_sync_snapshot_v2']);
    expect(snapshotContractVersion(snapshot)).toBe(2);
    expect('contractVersion' in snapshot && snapshot.contractVersion).toBe(2);
    expect(
      'inventory' in snapshot &&
        (snapshot.inventory as { initialization: unknown[] }).initialization,
    ).toEqual([initialization]);
  });

  it('keeps version 1 available: explicit version 1 calls the legacy RPC and yields an unversioned snapshot', async () => {
    const { source, urls } = recordingSource(v1Raw, 1);
    const snapshot = await pullWorkerSnapshot(source, shop, [], fetchedAt, [], [], authorization);
    expect(urls).toEqual(['https://rollout-test.supabase.co/rest/v1/rpc/worker_sync_snapshot']);
    expect(snapshotContractVersion(snapshot)).toBe(1);
    expect('contractVersion' in snapshot).toBe(false);
  });

  it('fails closed when the version 2 request receives an unversioned version 1 payload', async () => {
    const { source } = recordingSource(v1Raw);
    await expect(
      pullWorkerSnapshot(source, shop, [], fetchedAt, [], [], authorization),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });

  it('fails closed when a version 2 snapshot omits the canonical initialization', async () => {
    const { source } = recordingSource({
      ...v1Raw,
      snapshot_version: 2,
      inventory: { balances: [], movements: [] },
    });
    await expect(
      pullWorkerSnapshot(source, shop, [], fetchedAt, [], [], authorization),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });

  it('fails closed when a version 1 request receives a version 2 payload (no silent downgrade or mixing)', async () => {
    const { source } = recordingSource(v2Raw, 1);
    await expect(
      pullWorkerSnapshot(source, shop, [], fetchedAt, [], [], authorization),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });

  it('keeps cost, supplier, actor and payload data out of the version 2 snapshot', async () => {
    const leaky = {
      ...v2Raw,
      inventory: {
        balances: [],
        movements: [],
        initialization: [{ ...initialization, unitCostCents: '900' }],
      },
    };
    const { source } = recordingSource(leaky);
    await expect(
      pullWorkerSnapshot(source, shop, [], fetchedAt, [], [product], authorization),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
    const { source: clean } = recordingSource(v2Raw);
    const snapshot = await pullWorkerSnapshot(
      clean,
      shop,
      [],
      fetchedAt,
      [],
      [product],
      authorization,
    );
    const serialized = JSON.stringify(snapshot);
    for (const forbidden of [
      'unitCost',
      'supplier',
      'actorId',
      'payload',
      'paymentSource',
      'phone',
    ])
      expect(serialized).not.toContain(forbidden);
  });

  it('refuses a split source asked for version 2 when it omits the initialization', async () => {
    const split = {
      contractVersion: 2 as const,
      catalogue: async () => [],
      sessions: async () => [],
      inventory: async () => ({ balances: [], movements: [] }),
      cash: async () => ({ position: null, movements: [] }),
    };
    await expect(
      pullWorkerSnapshot(split, shop, [], fetchedAt, [], [], authorization),
    ).rejects.toMatchObject({
      code: 'malformed_remote_data',
    });
  });
});

describe('snapshot contract version symmetry on the split adapter (Sprint 11.4 A1)', () => {
  const splitSource = (
    contractVersion: 1 | 2 | undefined,
    inventory: { balances: unknown[]; movements: unknown[]; initialization?: unknown[] },
  ) =>
    ({
      ...(contractVersion === undefined ? {} : { contractVersion }),
      catalogue: async () => [],
      sessions: async () => [],
      inventory: async () => inventory,
      cash: async () => ({ position: null, movements: [] }),
    }) as Parameters<typeof pullWorkerSnapshot>[0];

  it('fails closed when a version 1 ATOMIC request receives initialization without a version marker (no silent strip)', async () => {
    // Initialization data with no snapshot_version: a v1 request must reject it rather than drop the field.
    const mixed = {
      ...v1Raw,
      inventory: { balances: [], movements: [], initialization: [initialization] },
    };
    const { source } = recordingSource(mixed, 1);
    await expect(
      pullWorkerSnapshot(source, shop, [], fetchedAt, [], [product], authorization),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });

  it('fails closed when a version 2 ATOMIC request receives a version 1 marker carrying initialization', async () => {
    const mixed = { ...v2Raw, snapshot_version: 1 };
    const { source } = recordingSource(mixed);
    await expect(
      pullWorkerSnapshot(source, shop, [], fetchedAt, [], [product], authorization),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });

  it('fails closed when a version 1 split request receives a version 2 payload with initialization', async () => {
    const split = splitSource(1, { balances: [], movements: [], initialization: [initialization] });
    await expect(
      pullWorkerSnapshot(split, shop, [], fetchedAt, [], [product], authorization),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });

  it('fails closed when an unversioned (legacy default) split request receives initialization', async () => {
    const split = splitSource(undefined, {
      balances: [],
      movements: [],
      initialization: [initialization],
    });
    await expect(
      pullWorkerSnapshot(split, shop, [], fetchedAt, [], [product], authorization),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });

  it('fails closed when a version 1 split request receives an EMPTY initialization array', async () => {
    const split = splitSource(1, { balances: [], movements: [], initialization: [] });
    await expect(
      pullWorkerSnapshot(split, shop, [], fetchedAt, [], [], authorization),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });

  it('fails closed when a version 2 split request receives a version 1 payload (reverse direction)', async () => {
    const split = splitSource(2, { balances: [], movements: [] });
    await expect(
      pullWorkerSnapshot(split, shop, [], fetchedAt, [], [], authorization),
    ).rejects.toMatchObject({ code: 'malformed_remote_data' });
  });

  it('accepts matching split versions: v1 without initialization and v2 with it', async () => {
    const v1 = await pullWorkerSnapshot(
      splitSource(1, { balances: [], movements: [] }),
      shop,
      [],
      fetchedAt,
      [],
      [],
      authorization,
    );
    expect(snapshotContractVersion(v1)).toBe(1);
    const v2 = await pullWorkerSnapshot(
      splitSource(2, { balances: [], movements: [], initialization: [initialization] }),
      shop,
      [],
      fetchedAt,
      [],
      [product],
      authorization,
    );
    expect(snapshotContractVersion(v2)).toBe(2);
  });
});

describe('version 2 projection base (Sprint 11.4)', () => {
  it('takes the projected base from the canonical initialization even when balance rows omit the product', async () => {
    const negative = {
      ...initialization,
      expectedQuantityThousandths: '-1000',
      state: 'negative_expected',
    };
    const { source } = recordingSource({
      ...v1Raw,
      snapshot_version: 2,
      inventory: { balances: [], movements: [], initialization: [negative] },
    });
    const snapshot = await pullWorkerSnapshot(
      source,
      shop,
      [],
      fetchedAt,
      [],
      [product],
      authorization,
    );
    expect(snapshot.inventory.items).toEqual([
      { productId: product, quantityThousandths: '-1000' },
    ]);
  });
});
