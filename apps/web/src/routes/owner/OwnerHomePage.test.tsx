import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), sessionState: 'closed' as 'closed' | 'closing' }));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      membershipId: '40000000-0000-4000-8000-000000000001',
      role: 'owner',
      deviceId: '50000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-12T08:00:00.000Z',
      authGeneration: 3,
    },
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc: mocks.rpc } }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    session: {
      id: '30000000-0000-4000-8000-000000000001',
      state: mocks.sessionState,
      businessDate: '2026-10-12',
    },
    history: [],
    isOnline: true,
    loading: false,
    run: vi.fn(),
  }),
}));
vi.mock('../../features/catalogue/CatalogueWorkspace', () => ({ CatalogueWorkspace: () => null }));
vi.mock('../../features/expenses/OwnerExpenseAttention', () => ({
  OwnerExpenseAttention: () => null,
}));

import OwnerHomePage from './OwnerHomePage';

afterEach(() => {
  cleanup();
  mocks.rpc.mockReset();
  mocks.sessionState = 'closed';
});

describe('Owner close result money', () => {
  it('renders exact integer cents, including beyond 2^53 and negative values, never rounded', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        closeId: '70000000-0000-4000-8000-000000000001',
        mode: 'normal',
        countedCents: '9007199254740993',
        expectedCents: '9007199254740995',
        varianceCents: '-2',
        exception: false,
        closedAt: '2026-10-12T20:00:00.000Z',
      },
      error: null,
    });
    render(<OwnerHomePage />);
    await userEvent.click(screen.getByRole('button', { name: 'Load close details' }));
    await waitFor(() => expect(screen.getByText('R90071992547409.93')).toBeTruthy());
    expect(screen.getByText('R90071992547409.95')).toBeTruthy();
    expect(screen.getByText('-R0.02')).toBeTruthy();
  });

  it('shows unavailable for NULL and for malformed money rather than inventing a value', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        closeId: '70000000-0000-4000-8000-000000000002',
        mode: 'exception',
        countedCents: null,
        expectedCents: '12.5',
        varianceCents: null,
        exception: true,
        closedAt: '2026-10-12T20:00:00.000Z',
      },
      error: null,
    });
    render(<OwnerHomePage />);
    await userEvent.click(screen.getByRole('button', { name: 'Load close details' }));
    await waitFor(() => expect(screen.getByText('Not counted')).toBeTruthy());
    expect(screen.getAllByText('Not available').length).toBe(2);
  });
});

describe('Owner exception-close outcome copy', () => {
  async function runExceptionClose(
    canonicalCloseId: (sentCloseId: string) => string,
    mode: string,
  ) {
    mocks.sessionState = 'closing';
    let sentCloseId = '';
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'get_session_close_prerequisites')
        return {
          data: { state: 'closing', closingAttemptSeq: 3, missingItems: ['cash_count_missing'] },
          error: null,
        };
      if (name === 'close_shop_session_with_exception') {
        sentCloseId = String(args.p_close_id);
        return { data: null, error: null };
      }
      return {
        data: {
          closeId: canonicalCloseId(sentCloseId),
          mode,
          countedCents: null,
          expectedCents: null,
          varianceCents: null,
          exception: mode === 'exception',
          closedAt: '2026-10-12T20:00:00.000Z',
        },
        error: null,
      };
    });
    render(<OwnerHomePage />);
    await userEvent.click(await screen.findByLabelText(/these exact items will stay missing/u));
    await userEvent.click(screen.getByRole('button', { name: 'Close with missing evidence' }));
  }

  it('claims the close only when the canonical result is this request exception close', async () => {
    await runExceptionClose((sent) => sent, 'exception');
    expect(
      await screen.findByText('The session closed with the missing evidence recorded.'),
    ).toBeTruthy();
  });

  it('does not claim the close when the canonical result belongs to another close', async () => {
    await runExceptionClose(() => '70000000-0000-4000-8000-0000000000ff', 'normal');
    expect(await screen.findByText(/already closed by another action/u)).toBeTruthy();
    expect(screen.queryByText('The session closed with the missing evidence recorded.')).toBeNull();
  });
});
