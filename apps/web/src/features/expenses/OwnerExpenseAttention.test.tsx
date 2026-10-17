import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OwnerExpenseAttention } from './OwnerExpenseAttention';

const shopId = '10000000-0000-4000-8000-000000000001';
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc: mocks.rpc } }),
}));

const row = (n: number, overrides: Record<string, unknown> = {}) => ({
  operationId: `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  amountCents: '1250',
  categoryCode: 'purchase_transport',
  categoryLabel: 'Purchase transport',
  sessionId: '30000000-0000-4000-8000-000000000001',
  businessDate: '2026-10-12',
  state: 'needs_attention',
  resultCode: 'session_not_active',
  clientCreatedAt: '2026-10-12T08:00:00+00:00',
  receivedAt: '2026-10-12T18:00:00+00:00',
  processedAt: '2026-10-12T18:00:01+00:00',
  ...overrides,
});
const page = (rows: unknown[], extra: Record<string, unknown> = {}) => ({
  data: { rows, hasMore: false, totalCount: String(rows.length), nextCursor: null, ...extra },
  error: null,
});

describe('Owner expense attention list', () => {
  beforeEach(() => mocks.rpc.mockReset());
  afterEach(cleanup);

  it('shows unconfirmed wording, exact amounts, the reason and no ledger or action controls', async () => {
    mocks.rpc.mockResolvedValue(page([row(1), row(2, { resultCode: 'actor_membership_revoked' })]));
    render(<OwnerExpenseAttention shopId={shopId} />);
    expect(
      await screen.findByRole('heading', { name: 'Submitted expenses not recorded' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Nothing here has been added to the cash ledger/)).toBeInTheDocument();
    expect(await screen.findAllByText(/R12\.50/)).toHaveLength(2);
    expect(screen.getAllByText(/Purchase transport/).length).toBe(2);
    expect(
      screen.getByText(/The shop day was no longer open when it arrived\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/shop access changed before it arrived/)).toBeInTheDocument();
    expect(screen.getAllByText('Worker')).toHaveLength(2);
    expect(screen.getByText('Showing 2 of 2')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /approve|reject|edit|resolve|reverse|accept/i }),
    ).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(
      /cash (definitely )?left|cash was (removed|taken from)|definitely/i,
    );
    expect(document.body.textContent).not.toMatch(/20000000-0000-4000/);
  });

  it('pages through every row with the server cursor and reports the total', async () => {
    const cursor = {
      receivedAt: '2026-10-12T18:00:00.123456+00:00',
      operationId: '20000000-0000-4000-8000-000000000001',
    };
    mocks.rpc
      .mockResolvedValueOnce(page([row(1)], { hasMore: true, totalCount: '2', nextCursor: cursor }))
      .mockResolvedValueOnce(page([row(2)], { totalCount: '2' }));
    render(<OwnerExpenseAttention shopId={shopId} />);
    expect(await screen.findByText('Showing 1 of 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Showing 2 of 2')).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenLastCalledWith('list_owner_expense_attention', {
      p_shop_id: shopId,
      p_limit: 50,
      p_after_received_at: cursor.receivedAt,
      p_after_operation_id: cursor.operationId,
    });
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('shows an empty state when nothing is unrecorded', async () => {
    mocks.rpc.mockResolvedValue(page([]));
    render(<OwnerExpenseAttention shopId={shopId} />);
    expect(await screen.findByText('No unrecorded expense attempts.')).toBeInTheDocument();
  });

  it('refuses to render a malformed row and offers a retry', async () => {
    mocks.rpc
      .mockResolvedValueOnce(page([row(1, { description: 'Other: leaked note' })]))
      .mockResolvedValueOnce(page([row(1)]));
    render(<OwnerExpenseAttention shopId={shopId} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    expect(screen.queryByText(/leaked note/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByText('Showing 1 of 1')).toBeInTheDocument());
  });
});
