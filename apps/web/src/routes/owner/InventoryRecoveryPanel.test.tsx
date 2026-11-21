import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  terminal: vi.fn(),
  close: vi.fn(),
  canonical: { state: 'accepted', result_code: 'opening_recorded' } as {
    state: string;
    result_code: string;
  },
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      role: 'owner',
    },
  }),
}));
vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    client: {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: mocks.canonical, error: null }) }),
          }),
        }),
      }),
    },
  }),
}));
vi.mock('../../data/local/inventory-attempts', () => ({
  closeNeverSentInventoryAttempt: (...args: unknown[]) => mocks.close(...args),
  listOpenInventoryAttemptRecovery: (...args: unknown[]) => mocks.list(...args),
  recordInventoryAttemptTerminal: (...args: unknown[]) => mocks.terminal(...args),
}));

import { InventoryRecoveryPanel } from './InventoryRecoveryPanel';

const recovery = {
  shopId: '10000000-0000-4000-8000-000000000001',
  attemptId: 'a1000000-0000-4000-8000-000000000001',
  operationId: 'b1000000-0000-4000-8000-000000000001',
  operationType: 'inventory.opening_balance' as const,
  originActorId: '20000000-0000-4000-8000-000000000002',
  deviceId: '50000000-0000-4000-8000-000000000001',
  state: 'SUBMITTED' as const,
  ownerState: 'open' as const,
  createdAt: '2026-10-12T08:00:00.000Z',
  description: 'Opening stock',
  amountCents: '0',
  paymentSource: 'till_cash' as const,
  submittedAt: '2026-10-12T08:01:00.000Z',
  safeStatusCode: null,
};

describe('Owner inventory recovery panel', () => {
  beforeEach(() => {
    mocks.list.mockReset().mockResolvedValue([recovery]);
    mocks.terminal.mockReset().mockResolvedValue(undefined);
    mocks.close.mockReset().mockResolvedValue(undefined);
    mocks.canonical = { state: 'accepted', result_code: 'opening_recorded' };
  });
  afterEach(cleanup);

  it('restores submitted recovery entries after a panel reload', async () => {
    const { unmount } = render(<InventoryRecoveryPanel />);
    expect(await screen.findByRole('listitem')).toHaveTextContent(
      /Opening stock.*Sent, outcome unknown/,
    );
    unmount();
    render(<InventoryRecoveryPanel />);
    expect(await screen.findByRole('listitem')).toHaveTextContent(
      /Opening stock.*Sent, outcome unknown/,
    );
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['accepted', 'ACCEPTED'],
    ['rejected', 'REJECTED'],
    ['needs_attention', 'NEEDS_ATTENTION'],
  ] as const)('records canonical terminal state %s', async (canonicalState, localState) => {
    mocks.canonical = { state: canonicalState, result_code: `result_${canonicalState}` };
    render(<InventoryRecoveryPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check status' }));
    expect(await screen.findByText(`Canonical result confirmed: ${canonicalState}.`)).toBeTruthy();
    await waitFor(() => expect(mocks.terminal).toHaveBeenCalledOnce());
    expect(mocks.terminal.mock.calls[0]?.[2]).toBe(localState);
    expect(mocks.terminal.mock.calls[0]?.[3]).toBe(`result_${canonicalState}`);
  });

  it('keeps an unresolved canonical operation open and never resends it', async () => {
    mocks.canonical = { state: 'processing', result_code: 'still_processing' };
    render(<InventoryRecoveryPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check status' }));
    expect(await screen.findByText(/Still unresolved on the server: processing/)).toBeTruthy();
    expect(mocks.terminal).not.toHaveBeenCalled();
    expect(mocks.close).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /resend|retry/i })).toBeNull();
  });

  it('offers exact replay for the current Owner’s unresolved cost resolution', async () => {
    const costAttempt = {
      ...recovery,
      operationType: 'inventory.cost_resolution' as const,
      originActorId: '20000000-0000-4000-8000-000000000001',
    };
    mocks.list.mockResolvedValue([costAttempt]);
    const replay = vi.fn().mockResolvedValue({ kind: 'recorded', code: 'cost_resolved' });
    render(<InventoryRecoveryPanel replayCostResolution={replay} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry saved request' }));
    expect(await screen.findByText('Cost resolution recorded.')).toBeTruthy();
    expect(replay).toHaveBeenCalledWith(costAttempt.attemptId);
  });

  it('does not offer cost-resolution replay for another actor’s attempt', async () => {
    mocks.list.mockResolvedValue([
      { ...recovery, operationType: 'inventory.cost_resolution' as const },
    ]);
    render(
      <InventoryRecoveryPanel
        replayCostResolution={vi.fn().mockResolvedValue({ kind: 'recorded' })}
      />,
    );
    expect(await screen.findByRole('button', { name: 'Check status' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /retry saved request/i })).toBeNull();
  });
});
