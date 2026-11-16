import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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
const routed = (node: ReactNode) => render(<MemoryRouter>{node}</MemoryRouter>);

describe('Owner rejected Worker expense attempts', () => {
  beforeEach(() => mocks.rpc.mockReset());
  afterEach(cleanup);

  it('shows not-recorded wording, exact amounts, the reason and no ledger or action controls', async () => {
    mocks.rpc.mockResolvedValue(page([row(1), row(2, { resultCode: 'actor_membership_revoked' })]));
    routed(<OwnerExpenseAttention shopId={shopId} />);
    expect(
      await screen.findByRole('heading', { name: 'Rejected Worker Expense Attempts' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Nothing here has been added to the cash ledger/)).toBeInTheDocument();
    expect(await screen.findAllByText(/R12\.50/)).toHaveLength(2);
    expect(screen.getAllByText(/Purchase transport/).length).toBe(2);
    expect(
      screen.getByText(/The shop day was no longer open when it arrived\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/shop access changed before it arrived/)).toBeInTheDocument();
    expect(screen.getAllByText('Worker expense screen')).toHaveLength(2);
    expect(screen.getAllByText('Rejected — not recorded')).toHaveLength(2);
    expect(screen.getByText('Showing 2 of 2')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /approve|reject|edit|resolve|reverse|accept|post/i }),
    ).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(
      /cash (definitely )?left|cash was (removed|taken from)|definitely/i,
    );
    expect(document.body.textContent).not.toMatch(/20000000-0000-4000/);
  });

  it('separates the tablet clock from the time LUNA received the attempt', async () => {
    mocks.rpc.mockResolvedValue(page([row(1)]));
    routed(<OwnerExpenseAttention shopId={shopId} />);
    const item = (await screen.findAllByRole('listitem'))[0]!;
    expect(within(item).getByText('Submitted on the tablet')).toBeInTheDocument();
    expect(within(item).getByText('Received by LUNA')).toBeInTheDocument();
    expect(within(item).getByText(/tablet's own clock/)).toBeInTheDocument();
    expect(within(item).getByText('12 Oct 2026, 10:00')).toBeInTheDocument();
    expect(within(item).getByText('12 Oct 2026, 20:00')).toBeInTheDocument();
  });

  it('links an attempt to its operation in the issue list, except when its shop day is unknown', async () => {
    const onReviewOperation = vi.fn();
    mocks.rpc.mockResolvedValue(
      page([row(1), row(2, { resultCode: 'session_unresolved', businessDate: null })]),
    );
    routed(<OwnerExpenseAttention shopId={shopId} onReviewOperation={onReviewOperation} />);
    const links = await screen.findAllByRole('link', { name: 'Find in the issue list' });
    expect(links).toHaveLength(1);
    fireEvent.click(links[0]!);
    expect(onReviewOperation).toHaveBeenCalledWith(
      'operation:20000000-0000-4000-8000-000000000001',
    );
    expect(screen.getByText('Not recorded')).toBeInTheDocument();
  });

  it('points to the existing cash workflow instead of offering to post the expense', async () => {
    mocks.rpc.mockResolvedValue(page([row(1)]));
    routed(<OwnerExpenseAttention shopId={shopId} />);
    expect(await screen.findByRole('link', { name: 'Cash movements' })).toHaveAttribute(
      'href',
      '/owner/cash/movements',
    );
  });

  it('pages through every row with the server cursor and reports the total', async () => {
    const cursor = {
      receivedAt: '2026-10-12T18:00:00.123456+00:00',
      operationId: '20000000-0000-4000-8000-000000000001',
    };
    mocks.rpc
      .mockResolvedValueOnce(page([row(1)], { hasMore: true, totalCount: '2', nextCursor: cursor }))
      .mockResolvedValueOnce(page([row(2)], { totalCount: '2' }));
    routed(<OwnerExpenseAttention shopId={shopId} />);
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

  it('keeps loaded rows when a later page fails and retries the same cursor', async () => {
    const cursor = {
      receivedAt: '2026-10-12T18:00:00+00:00',
      operationId: '20000000-0000-4000-8000-000000000001',
    };
    mocks.rpc
      .mockResolvedValueOnce(page([row(1)], { hasMore: true, totalCount: '2', nextCursor: cursor }))
      .mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
      .mockResolvedValueOnce(page([row(2)], { totalCount: '2' }));
    routed(<OwnerExpenseAttention shopId={shopId} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('More attempts could not be loaded');
    expect(screen.getByText('Showing 1 of 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Showing 2 of 2')).toBeInTheDocument();
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      'list_owner_expense_attention',
      expect.objectContaining({ p_after_operation_id: cursor.operationId }),
    );
  });

  it('shows an empty state only after a confirmed empty read', async () => {
    const onSummary = vi.fn();
    mocks.rpc.mockResolvedValue(page([]));
    routed(<OwnerExpenseAttention shopId={shopId} onSummary={onSummary} />);
    expect(screen.getByText('Loading rejected expense attempts…')).toBeInTheDocument();
    expect(screen.queryByText('No rejected Worker expense attempts.')).toBeNull();
    expect(await screen.findByText('No rejected Worker expense attempts.')).toBeInTheDocument();
    expect(onSummary).toHaveBeenLastCalledWith({ status: 'ready', total: '0' });
  });

  it('refuses to render a malformed row, never reads as empty, and offers a retry', async () => {
    const onSummary = vi.fn();
    mocks.rpc
      .mockResolvedValueOnce(page([row(1, { description: 'Other: leaked note' })]))
      .mockResolvedValueOnce(page([row(1)]));
    routed(<OwnerExpenseAttention shopId={shopId} onSummary={onSummary} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    expect(screen.getByRole('alert')).toHaveTextContent('This does not mean there are none.');
    expect(screen.queryByText('No rejected Worker expense attempts.')).toBeNull();
    expect(onSummary).toHaveBeenLastCalledWith({ status: 'failed', total: null });
    expect(screen.queryByText(/leaked note/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByText('Showing 1 of 1')).toBeInTheDocument());
  });
});
