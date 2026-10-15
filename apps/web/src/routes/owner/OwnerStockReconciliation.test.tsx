import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StockReconciliationCount } from '../../features/inventory/stock-reconciliation-client';
import { OwnerStockReconciliation } from './OwnerStockReconciliation';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  decide: vi.fn(),
  recover: vi.fn(),
  recoveries: vi.fn(),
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
  }),
}));
vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('../../data/local/inventory-attempts', () => ({
  listOpenInventoryAttemptRecovery: (...args: unknown[]) => mocks.recoveries(...args),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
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
  beforeEach(() => {
    mocks.load.mockReset().mockResolvedValue([baseCount]);
    mocks.decide
      .mockReset()
      .mockResolvedValue({ state: 'accepted', code: 'reconciliation_decided' });
    mocks.recover.mockReset();
    mocks.recoveries.mockReset().mockResolvedValue([]);
  });
  afterEach(cleanup);

  it('shows neutral variance wording and only offers decisions on pending nonzero lines', async () => {
    render(<OwnerStockReconciliation />);
    expect(await screen.findByText('Counted more than expected · 25.0%')).toBeTruthy();
    expect(screen.getByText('Pending investigation · Needs Attention')).toBeTruthy();
    expect(screen.getByText('Related unsynced or rejected Sale operation')).toBeTruthy();
    expect(screen.getByText('Quantity: unknown')).toBeTruthy();
    expect(screen.getAllByText('Count matches expected')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /Approve adjustment/ })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /Reject · Not adjusted/ })).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/theft|shrinkage|loss|damage/i);
  });

  it('submits only the displayed line reference and refreshes after a canonical approval', async () => {
    render(<OwnerStockReconciliation />);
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
});
