import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StockReconciliationCount } from '../../features/inventory/stock-reconciliation-client';
import { ShopLocalDatabase } from '../../data/local/database';
import { listOpenInventoryAttemptRecovery } from '../../data/local/inventory-attempts';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import { OwnerStockReconciliation } from './OwnerStockReconciliation';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  decide: vi.fn(),
  recover: vi.fn(),
  canSync: true,
  db: null as unknown,
  rpc: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      membershipId: '40000000-0000-4000-8000-000000000001',
      deviceId: '50000000-0000-4000-8000-000000000001',
      role: 'owner',
    },
    capabilities: { canSync: mocks.canSync },
  }),
}));
vi.mock('../../data/local/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../data/local/database')>()),
  get localDatabase() {
    return mocks.db;
  },
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    client: {
      rpc: mocks.rpc,
      auth: {
        getSession: async () => ({
          data: { session: { access_token: 'test-token' } },
          error: null,
        }),
      },
      supabaseUrl: 'https://local.test',
      supabaseKey: 'test-anon-key',
      headers: {},
      rest: { schemaName: 'public' },
    },
  }),
}));
vi.mock('../../features/inventory/stock-reconciliation-client', () => ({
  loadStockReconciliation: (...args: unknown[]) => mocks.load(...args),
  decideStockReconciliation: (...args: unknown[]) => mocks.decide(...args),
  recoverStockReconciliation: (...args: unknown[]) => mocks.recover(...args),
}));

const baseCount: StockReconciliationCount = {
  countId: '60000000-0000-4000-8000-000000000001',
  sessionId: '30000000-0000-4000-8000-000000000001',
  closingAttemptSeq: 2,
  countOrdinal: 1,
  recordedAt: '2026-10-13T10:00:00Z',
  lines: [
    {
      productId: '70000000-0000-4000-8000-000000000001',
      productName: 'Tea tins',
      unitCode: 'each',
      unitMaxDecimals: 0,
      expectedThousandths: '4000',
      countedThousandths: '5000',
      differenceThousandths: '1000',
      state: 'pending',
      decisionReason: null,
      unresolvedOperations: [],
    },
    {
      productId: '70000000-0000-4000-8000-000000000002',
      productName: 'Unknown operation',
      unitCode: 'litre',
      unitMaxDecimals: 3,
      expectedThousandths: '0',
      countedThousandths: '1000',
      differenceThousandths: '1000',
      state: 'pending_investigation',
      decisionReason: null,
      unresolvedOperations: [
        {
          operationId: '80000000-0000-4000-8000-000000000001',
          operationType: 'sale.create',
          productId: '70000000-0000-4000-8000-000000000002',
          derivedPhysicalQuantityThousandths: null,
          quantityProvenanceStatus: 'unparseable',
          originalSessionId: '30000000-0000-4000-8000-000000000002',
          observedState: 'rejected',
          observedResultCode: 'invalid_payload',
          currentState: 'rejected',
          currentResultCode: 'invalid_payload',
        },
      ],
    },
    {
      productId: '70000000-0000-4000-8000-000000000003',
      productName: 'Zero difference',
      unitCode: 'each',
      unitMaxDecimals: 0,
      expectedThousandths: '1000',
      countedThousandths: '1000',
      differenceThousandths: '0',
      state: 'zero_difference',
      decisionReason: null,
      unresolvedOperations: [],
    },
  ],
};

describe('Owner stock reconciliation', () => {
  let db: ShopLocalDatabase;
  const renderPage = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <OwnerStockReconciliation />
      </QueryClientProvider>,
    );
  beforeEach(async () => {
    db = new ShopLocalDatabase(`owner-stock-reconciliation-${crypto.randomUUID()}`);
    mocks.db = db;
    await seedTestEnqueueAuthority(db, {
      shopId: '10000000-0000-4000-8000-000000000001',
      actorId: '20000000-0000-4000-8000-000000000001',
      membershipId: '40000000-0000-4000-8000-000000000001',
      shopSessionId: baseCount.sessionId,
      deviceId: '50000000-0000-4000-8000-000000000001',
      bindingRole: 'owner',
    });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    mocks.load.mockReset().mockResolvedValue([baseCount]);
    mocks.decide
      .mockReset()
      .mockResolvedValue({ state: 'accepted', code: 'reconciliation_decided' });
    mocks.recover.mockReset();
    mocks.rpc.mockReset().mockResolvedValue({ data: null, error: { message: 'unexpected RPC' } });
  });
  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    db.close();
    await db.delete();
  });

  it('shows neutral variance wording and only offers decisions on pending nonzero lines', async () => {
    renderPage();
    expect(await screen.findByText('Counted more than expected · 25.0%')).toBeTruthy();
    expect(screen.getByText('Pending investigation · Needs Attention')).toBeTruthy();
    expect(screen.getByText('Related unsynced or rejected Sale operation')).toBeTruthy();
    expect(screen.getByText('Quantity: unknown')).toBeTruthy();
    expect(screen.getAllByText('Count matches expected')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /Approve adjustment/ })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /Reject · Not adjusted/ })).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/theft|shrinkage|loss|damage/i);
  });

  it('keeps expected, counted and difference as separate labelled facts for each line', async () => {
    renderPage();
    await screen.findByText('Counted more than expected · 25.0%');
    const line = screen.getByText('Counted more than expected · 25.0%').closest('li')!;
    const facts = [...line.querySelectorAll('.luna-stock-count-facts .luna-fp-row')].map((row) =>
      [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent?.trim()].join(
        ': ',
      ),
    );
    expect(facts.map((fact) => fact.split(':')[0])).toEqual([
      'Expected (system record)',
      'Counted (physical)',
      'Difference',
    ]);
    expect(facts).toEqual([
      'Expected (system record): 4 each',
      'Counted (physical): 5 each',
      'Difference: 1 each',
    ]);
    const investigation = screen.getByText('Unknown operation').closest('li')!;
    expect(investigation.querySelector('.luna-ws-status')).toHaveTextContent(
      'Pending investigation · Needs Attention',
    );
  });

  it('explains that no submitted count is not the same as reconciled', async () => {
    mocks.load.mockReset().mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText('No submitted counts.')).toBeInTheDocument();
    expect(screen.getByText(/No count does not mean stock is reconciled\./u)).toBeInTheDocument();
  });

  it('shows a retryable reader error instead of remaining on a loading state', async () => {
    mocks.load.mockRejectedValueOnce(new Error('reader unavailable'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(/Count results are unavailable/);
    expect(screen.queryByText('Loading count results…')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry count results' }));
    expect(await screen.findByText('Tea tins')).toBeInTheDocument();
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  it('submits only the displayed line reference and refreshes after a canonical approval', async () => {
    renderPage();
    await screen.findByText('Tea tins');
    fireEvent.click(screen.getByRole('button', { name: 'Approve adjustment' }));
    await waitFor(() => expect(mocks.decide).toHaveBeenCalledTimes(1));
    expect(mocks.decide.mock.calls[0]![0]).toMatchObject({
      decision: 'approve',
      count: { countId: baseCount.countId },
      line: { productId: baseCount.lines[0]!.productId, differenceThousandths: '1000' },
    });
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2));
  });

  it('rejects an offline transition before creating an inventory attempt', async () => {
    const actual = await vi.importActual<
      typeof import('../../features/inventory/stock-reconciliation-client')
    >('../../features/inventory/stock-reconciliation-client');
    mocks.decide.mockImplementation((input: unknown) =>
      actual.decideStockReconciliation(
        input as Parameters<typeof actual.decideStockReconciliation>[0],
      ),
    );
    renderPage();
    await screen.findByText('Tea tins');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    fireEvent.click(screen.getByRole('button', { name: 'Approve adjustment' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Connect to make this change.');
    expect(mocks.decide).not.toHaveBeenCalled();
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(await db.inventoryOperationAttempts.count()).toBe(0);
    expect(await db.inventoryAttemptRecoveryIndex.count()).toBe(0);

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    window.dispatchEvent(new Event('online'));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(mocks.decide).not.toHaveBeenCalled();
    expect(mocks.recover).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(await db.inventoryOperationAttempts.count()).toBe(0);
    expect(await db.inventoryAttemptRecoveryIndex.count()).toBe(0);
    expect(
      await listOpenInventoryAttemptRecovery(db, '10000000-0000-4000-8000-000000000001'),
    ).toHaveLength(0);
  });

  it('retains only the approved bounded payload in terminal Owner recovery records', async () => {
    const actual = await vi.importActual<
      typeof import('../../features/inventory/stock-reconciliation-client')
    >('../../features/inventory/stock-reconciliation-client');
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ state: 'accepted', code: 'reconciliation_decided' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetch);
    mocks.decide.mockImplementation((input: unknown) =>
      actual.decideStockReconciliation(
        input as Parameters<typeof actual.decideStockReconciliation>[0],
      ),
    );
    renderPage();
    await screen.findByText('Tea tins');
    fireEvent.click(screen.getByRole('button', { name: 'Approve adjustment' }));
    await screen.findByText('Adjustment recorded.');

    const attempts = await db.inventoryOperationAttempts.toArray();
    const recoveries = await db.inventoryAttemptRecoveryIndex.toArray();
    expect(attempts).toHaveLength(1);
    expect(recoveries).toHaveLength(1);
    const attempt = attempts[0]!;
    expect(attempt).toMatchObject({ state: 'TERMINAL', terminalOutcome: 'ACCEPTED' });
    expect(Object.keys(attempt).sort()).toEqual(
      [
        'actorId',
        'attemptId',
        'closedAt',
        'createdAt',
        'deviceId',
        'envelope',
        'localSequence',
        'membershipId',
        'operationId',
        'operationType',
        'payloadVersion',
        'resultCode',
        'shopId',
        'shopSessionId',
        'state',
        'submittedAt',
        'terminalOutcome',
      ].sort(),
    );
    expect(Object.keys(attempt.envelope).sort()).toEqual(
      [
        'actorId',
        'actorMembershipId',
        'clientCreatedAt',
        'dependencyIds',
        'deviceId',
        'envelopeVersion',
        'localSequence',
        'operationId',
        'operationType',
        'payload',
        'payloadVersion',
        'shopId',
        'shopSessionId',
        'timezone',
      ].sort(),
    );
    const payload = attempt.envelope.payload as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(['countId', 'decisionId', 'lines'].sort());
    expect(Object.keys((payload.lines as Record<string, unknown>[])[0]!).sort()).toEqual(
      [
        'countLineProductId',
        'decision',
        'decisionLineId',
        'reasonCode',
        'seenDifferenceThousandths',
      ].sort(),
    );
    expect(recoveries[0]).toMatchObject({
      state: 'TERMINAL',
      ownerState: 'closed',
      safeStatusCode: 'reconciliation_decided',
    });
    expect(Object.keys(recoveries[0]!).sort()).toEqual(
      [
        'attemptId',
        'createdAt',
        'deviceId',
        'operationId',
        'operationType',
        'originActorId',
        'ownerState',
        'safeStatusCode',
        'shopId',
        'state',
        'submittedAt',
      ].sort(),
    );
    const persisted = JSON.stringify({ attempts, recoveries });
    expect(persisted).not.toMatch(
      /customer|email|phone|money|currency|cents|cash|token|credential|password|secret|document|actor_user_id/iu,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
