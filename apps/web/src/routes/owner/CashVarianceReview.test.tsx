import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearOwnerReviewIntentState, ownerQueryKey } from '../../data/remote/owner-dashboard';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  online: true,
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: { shopId: '11111111-1111-4111-8111-111111111111', authGeneration: 4, role: 'owner' },
    capabilities: { canSync: mocks.online, canAccessOwnerOnlineRoutes: mocks.online },
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc: mocks.rpc } }),
}));
vi.mock('../../features/owner/assert-owner-online', () => ({
  useOwnerOnlineGuard: () => () => {
    if (!mocks.online || !navigator.onLine) throw new Error('owner_offline');
  },
}));

import { CashVarianceReview } from './CashVarianceReview';

let reviewStateFailures = 0;

const subject = {
  asOf: '2026-10-16T10:00:00.000Z',
  countId: '22222222-2222-4222-8222-222222222222',
  sessionId: '33333333-3333-4333-8333-333333333333',
  closingAttemptSeq: 4,
  businessDate: '2026-10-15',
  sessionOrdinal: 7,
  recordedAt: '2026-10-15T18:00:00.000Z',
  countedCents: '35149',
  expectedCents: '40149',
  varianceCents: '-5000',
  effective: true,
  reviewable: true,
  ineligibleReason: null,
  attemptStatus: 'CLOSED_SESSION',
};

function renderControl(props: Partial<React.ComponentProps<typeof CashVarianceReview>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <CashVarianceReview
        countId={subject.countId}
        sessionId={subject.sessionId}
        attemptSeq={subject.closingAttemptSeq}
        referenceVarianceCents={subject.varianceCents}
        showEvidence
        {...props}
      />
    </QueryClientProvider>,
  );
  return { ...view, queryClient: client };
}

describe('CashVarianceReview historical evidence', () => {
  let reviewAccepted = false;
  beforeEach(() => {
    cleanup();
    clearOwnerReviewIntentState();
    onlineManager.setOnline(true);
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    mocks.online = true;
    reviewAccepted = false;
    reviewStateFailures = 0;
    mocks.rpc.mockReset().mockImplementation(async (name: string) => {
      if (name === 'owner_cash_variance_subject') return { data: subject, error: null };
      if (name === 'get_cash_variance_review_state') {
        if (reviewStateFailures > 0) {
          reviewStateFailures -= 1;
          return { data: null, error: { message: 'temporary status read failure' } };
        }
        return {
          data: {
            revision: reviewAccepted ? 1 : 0,
            disposition: reviewAccepted ? 'REVIEWED' : null,
            status: reviewAccepted ? 'CLOSED' : 'OPEN',
            recordedAt: reviewAccepted ? '2026-10-16T10:01:00.000Z' : null,
            supersedesRevision: null,
          },
          error: null,
        };
      }
      if (name === 'review_cash_variance') {
        reviewAccepted = true;
        return {
          data: {
            outcome: 'ACCEPTED',
            code: 'accepted',
            revision: 1,
            current: {
              revision: 1,
              disposition: 'REVIEWED',
              status: 'CLOSED',
              actor_user_id: '55555555-5555-4555-8555-555555555555',
              recorded_at: '2026-10-16T10:01:00.000Z',
              supersedes_revision: null,
            },
          },
          error: null,
        };
      }
      throw new Error(`Unexpected RPC ${name}`);
    });
  });
  afterEach(() => {
    onlineManager.setOnline(true);
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    cleanup();
  });

  it('renders the historical subject values and sends the verified attempt when reviewing', async () => {
    renderControl();
    expect(await screen.findByText('R401.49')).toBeInTheDocument();
    expect(screen.getByText('R351.49')).toBeInTheDocument();
    expect(screen.getByText('-R50.00')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as reviewed' }));
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith(
        'review_cash_variance',
        expect.objectContaining({
          p_session_id: subject.sessionId,
          p_closing_attempt_seq: subject.closingAttemptSeq,
          p_cash_count_id: subject.countId,
          p_disposition: 'REVIEWED',
          p_expected_revision: 0,
        }),
      ),
    );
    expect(await screen.findByText('Cash difference marked reviewed.')).toBeInTheDocument();
    const commandId = String(
      mocks.rpc.mock.calls.find(([name]) => name === 'review_cash_variance')?.[1]
        .p_review_command_id ?? '',
    );
    expect(commandId).not.toBe('');
    const persistent = JSON.stringify({ localStorage, sessionStorage });
    expect(persistent).not.toContain(commandId);
    expect(persistent).not.toContain('55555555-5555-4555-8555-555555555555');
    expect(document.body.textContent).not.toContain('55555555-5555-4555-8555-555555555555');
  });

  it('fails closed when subject evidence does not match the Attention variance', async () => {
    renderControl({ referenceVarianceCents: '-5001' });
    expect(await screen.findByText('Cash difference details are unavailable.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as reviewed' })).not.toBeInTheDocument();
  });

  it('shows unavailable evidence and no action when the subject read fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'denied' } });
    renderControl();
    expect(await screen.findByText('Cash difference details are unavailable.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as reviewed' })).not.toBeInTheDocument();
  });

  it('invalidates every cached Attention variant after an accepted review without a lifecycle callback', async () => {
    const view = renderControl();
    const owner = '11111111-1111-4111-8111-111111111111';
    const limitFive = ownerQueryKey(owner, 4, 'attention', { limit: 5 });
    const cursorPage = ownerQueryKey(owner, 4, 'attention', { limit: 50, cursor: { id: 'c' } });
    const otherShop = ownerQueryKey('22222222-2222-4222-8222-222222222222', 4, 'attention', {
      limit: 5,
    });
    view.queryClient.setQueryData(limitFive, { asOf: subject.asOf });
    view.queryClient.setQueryData(cursorPage, { asOf: subject.asOf });
    view.queryClient.setQueryData(otherShop, { asOf: subject.asOf });
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as reviewed' }));
    await screen.findByText('Cash difference marked reviewed.');
    await waitFor(() => {
      expect(view.queryClient.getQueryState(limitFive)?.isInvalidated).toBe(true);
      expect(view.queryClient.getQueryState(cursorPage)?.isInvalidated).toBe(true);
    });
    expect(view.queryClient.getQueryState(otherShop)?.isInvalidated).toBe(false);
  });

  it('removes actionability while cached review state cannot be refreshed, then restores it on retry', async () => {
    const view = renderControl();
    expect(await screen.findByRole('button', { name: 'Mark as reviewed' })).toBeInTheDocument();
    reviewStateFailures = 2;
    await act(async () => {
      await view.queryClient.invalidateQueries({
        queryKey: ownerQueryKey('11111111-1111-4111-8111-111111111111', 4, 'cash-review-state', {
          countId: subject.countId,
        }),
      });
    });
    expect(await screen.findByText('Review status is unavailable.')).toBeInTheDocument();
    expect(screen.getByText('Last confirmed review: Not reviewed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as reviewed' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Mark as reviewed' })).toBeInTheDocument();
    expect(screen.queryByText('Review status is unavailable.')).not.toBeInTheDocument();
  });

  it('does not submit an offline review on reconnect; a new deliberate click reviews it', async () => {
    renderControl();
    const reviewButton = await screen.findByRole('button', { name: 'Mark as reviewed' });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    onlineManager.setOnline(false);
    fireEvent.click(reviewButton);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const reviewCalls = () =>
      mocks.rpc.mock.calls.filter(([name]) => name === 'review_cash_variance').length;
    const offlineRejectedImmediately =
      (await screen.findByText('Connect to make this change.').catch(() => null)) !== null;
    const callsBeforeReconnect = reviewCalls();

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    onlineManager.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect({
      offlineRejectedImmediately,
      callsBeforeReconnect,
      callsAfterReconnect: reviewCalls(),
      disposition: screen.queryByText('Review: Reviewed') ? 'REVIEWED' : 'UNREVIEWED',
    }).toEqual({
      offlineRejectedImmediately: true,
      callsBeforeReconnect: 0,
      callsAfterReconnect: 0,
      disposition: 'UNREVIEWED',
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Mark as reviewed' }));
    await waitFor(() => expect(reviewCalls()).toBe(1));
    expect(await screen.findByText('Review: Reviewed')).toBeInTheDocument();
    expect(reviewCalls()).toBe(1);
  });

  it.each([
    [
      'SQLSTATE permission rejection',
      { code: '42501', message: 'permission denied' },
      'That review could not be saved. Refresh the review status and try again.',
    ],
    [
      'uncertain server failure',
      { status: 503, code: 'P0001', message: 'server unavailable' },
      'Review outcome is unknown. Refresh the review state before trying again.',
    ],
  ] as const)(
    '%s uses the shared definitive-error classification for its copy',
    async (_label, error, copy) => {
      const canonicalReads = mocks.rpc.getMockImplementation();
      mocks.rpc.mockImplementation(async (name: string) => {
        if (name === 'review_cash_variance') return { data: null, error };
        if (canonicalReads) return canonicalReads(name);
        throw new Error(`Unexpected RPC ${name}`);
      });
      renderControl();
      fireEvent.click(await screen.findByRole('button', { name: 'Mark as reviewed' }));
      expect(await screen.findByText(copy)).toBeInTheDocument();
    },
  );
});
