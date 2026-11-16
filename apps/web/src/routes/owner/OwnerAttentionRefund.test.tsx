import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import {
  ownerHomeSummaryEnvelopeSchema,
  parseOwnerActivityItemsPage,
  parseOwnerAttentionItemsPage,
  refundExecutionTasksSchema,
} from '@avyl/sync-contracts';

const shopId = '10000000-0000-4000-8000-000000000001';
const authorizationId = '2d000000-0000-4000-8000-000000000001';
const saleId = '2d000000-0000-4000-8000-000000000002';
const attemptId = '2d000000-0000-4000-8000-000000000003';
const sessionId = '2d000000-0000-4000-8000-000000000004';
const operationId = '2d000000-0000-4000-8000-000000000005';

// Shapes exactly as owner_attention_page emits them (13.2B …070000…:2473-2497).
const refundItem = (reasonCode = 'refund_authorizer_revoked', childReasons: unknown[] = []) => ({
  attentionId: `refund:${authorizationId}`,
  type: 'A1',
  severity: 'ACTION_REQUIRED',
  effectRisk: 'POSSIBLE_CASH_CUSTODY',
  status: 'OPEN',
  openedAt: '2026-10-22T08:00:00.123456+02:00',
  canonicalRef: { kind: 'refund_authorization', id: authorizationId, saleId },
  titleCode: 'A1',
  params: { amountCents: '4500', reasonCode },
  childReasons,
  actionRoute: 'refund',
  quality: 'NEEDS_ATTENTION',
  sourceLatestAt: '2026-10-22T08:05:00.000000+02:00',
});
const operationItem = {
  attentionId: `operation:${operationId}`,
  type: 'C1',
  severity: 'CRITICAL',
  effectRisk: 'POSSIBLE_COMBINED',
  status: 'OPEN',
  openedAt: '2026-10-22T07:00:00.000Z',
  canonicalRef: { kind: 'operation', id: operationId },
  titleCode: 'C1',
  params: { reasonCode: 'operation_needs_attention' },
  childReasons: [],
  actionRoute: 'attention',
  quality: 'NEEDS_ATTENTION',
  sourceLatestAt: null,
};
const futureItem = {
  ...operationItem,
  attentionId: 'future:2d000000-0000-4000-8000-000000000009',
  actionRoute: 'refund_v2',
  severity: 'WARNING',
};
const garbageItem = { surprise: true };
const totals = (count: number) => ({
  openParents: count,
  critical: 1,
  actionRequired: count - 1,
  warning: 0,
  informational: 0,
  actionable: count,
  categories: {
    cashIntegrity: 0,
    stockIntegrity: 0,
    unresolvedOperations: count,
    credit: 0,
    stockLevel: 0,
    freshness: 0,
  },
  effectRisk: {
    NO_EXTERNAL_EFFECT: 0,
    POSSIBLE_CASH_CUSTODY: 1,
    POSSIBLE_EXTERNAL_PAYMENT: 0,
    POSSIBLE_PHYSICAL_GOODS: 0,
    POSSIBLE_COMBINED: count - 1,
    UNKNOWN_EFFECT: 0,
  },
});
const attentionPage = (items: unknown[]) =>
  parseOwnerAttentionItemsPage({
    asOf: '2026-10-22T08:06:00.000Z',
    status: 'AVAILABLE',
    items,
    count: items.length,
    totals: totals(items.length),
    hasMore: false,
    nextCursor: null,
  });
const tasks = refundExecutionTasksSchema.parse({
  status: 'AVAILABLE',
  asOf: '2026-10-22T08:06:00.000Z',
  tasks: [
    {
      authorizationId,
      saleId,
      state: 'executing',
      authorizedAt: '2026-10-22T07:00:00.000Z',
      expiresAt: '2026-10-23T07:00:00.000Z',
      authorizedBy: '2d000000-0000-4000-8000-00000000000a',
      authorizedRole: 'owner',
      amountCents: '4500',
      method: 'cash',
      amountToExecuteCents: '4500',
      action: 'report',
      attemptId,
      attemptOutcome: 'unresolved',
      executionSessionId: sessionId,
      cardLegExecuted: false,
    },
  ],
});

const mocks = vi.hoisted(() => ({
  reads: {} as Record<string, { data?: unknown; isError?: boolean }>,
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: { shopId, authGeneration: 3, role: 'owner', shopName: 'Shop' },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string) => ({
    data: mocks.reads[module]?.data,
    dataUpdatedAt: 1,
    isError: mocks.reads[module]?.isError ?? false,
    isLoading: false,
    refresh: vi.fn(),
  }),
}));
vi.mock('../../data/remote/client', () => ({ getSupabaseClient: () => ({ kind: 'unavailable' }) }));
vi.mock('./OwnerHomePage', () => ({ default: () => <p>Closing support</p> }));

import OwnerHome, { OwnerActivityPage, OwnerAttentionPage } from './OwnerPages';
import { OwnerShell } from './OwnerShell';

function renderAt(path: string, element: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
function stubDesktop(matches: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

describe('Owner Attention with live 13.2B refund records (Phase 0 / O-5)', () => {
  beforeEach(() => {
    stubDesktop(false);
    mocks.reads = {
      attention: { data: attentionPage([refundItem(), operationItem]) },
      refundTasks: { data: tasks },
    };
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('F-1/F-17: refund row links to the original sale without claiming a payout', () => {
    renderAt('/owner/attention', <OwnerAttentionPage />);
    const list = screen.getByRole('region', { name: 'Open attention items' });
    const rows = within(list).getAllByRole('listitem');
    const refundRow = rows.find(
      (row) => within(row).queryAllByText('Refund needs attention').length,
    )!;
    const operationRow = rows.find(
      (row) => within(row).queryAllByText('Operation needs attention').length,
    )!;
    expect(within(refundRow).getByText('Approving Owner no longer has access')).toBeInTheDocument();
    expect(within(refundRow).getByText(/Authorised amount:/)).toBeInTheDocument();
    expect(
      within(refundRow).getByRole('link', { name: 'Open original sale and refund history' }),
    ).toHaveAttribute('href', `/owner/reports/sale/${saleId}`);
    expect(within(refundRow).queryByText(/refunded|paid out/i)).toBeNull();
    expect(within(refundRow).getByRole('link', { name: 'Open in Refunds' })).toHaveAttribute(
      'href',
      `/owner/refunds?saleId=${saleId}`,
    );
    // An operation is reviewed on this page: it offers its review instead of a link back here.
    expect(within(operationRow).queryByRole('link')).toBeNull();
    expect(within(operationRow).getByRole('button', { name: 'Review' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(document.querySelector('a[href="/owner/refund"]')).toBeNull();
    expect(screen.getByText(/2 items need action/)).toBeInTheDocument();
  });

  it('O-T31: the refund item renders the read-only RefundStatusPanel with its open steps and no actions', () => {
    renderAt(`/owner/attention?item=refund:${authorizationId}`, <OwnerAttentionPage />);
    const list = screen.getByRole('region', { name: 'Open attention items' });
    const panel = within(list).getByRole('region', { name: 'Refund status' });
    expect(within(panel).getByText('Refund detail')).toBeInTheDocument();
    expect(
      within(panel).getByText(
        'Approval is not proof that a refund happened. Only a reported and finalised refund changes cash, card or credit records.',
      ),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/Started; nobody has reported/)).toHaveTextContent(/^Cash ·/);
    expect(within(panel).queryByRole('button')).toBeNull();
    expect(within(panel).queryByRole('link')).toBeNull();
  });

  it('O-T31: a task read failure keeps the attention data and says the steps are unavailable', () => {
    mocks.reads.refundTasks = { isError: true };
    renderAt(`/owner/attention?item=refund:${authorizationId}`, <OwnerAttentionPage />);
    const list = screen.getByRole('region', { name: 'Open attention items' });
    const panel = within(list).getByRole('region', { name: 'Refund status' });
    expect(within(panel).getByText('Refund steps are unavailable.')).toBeInTheDocument();
    expect(within(panel).getByText('Refund detail')).toBeInTheDocument();
  });

  it('O-T35: unrecognised and unparseable items are kept, rendered without actions, and placeholders are not selectable', () => {
    stubDesktop(true);
    mocks.reads.attention = { data: attentionPage([futureItem, garbageItem, operationItem]) };
    renderAt('/owner/attention', <OwnerAttentionPage />);
    const list = screen.getByRole('region', { name: 'Open attention items' });
    expect(within(list).getAllByText('Unrecognised attention item')).toHaveLength(2);
    expect(
      within(list).getAllByText(/can't show yet\. It is still open\. Update AVYL or refresh\./),
    ).toHaveLength(2);
    const master = screen.getByRole('list', { name: 'Open attention items' });
    // The minimally parsed item and the operation are buttons; the placeholder is static.
    expect(within(master).getAllByRole('button')).toHaveLength(2);
    expect(screen.getByText(/3 items need action/)).toBeInTheDocument();
  });

  it('O-T33: the shell badge counts refund items from server totals', () => {
    mocks.reads.attention = { data: attentionPage([refundItem(), operationItem]) };
    renderAt('/owner', <OwnerShell />);
    expect(screen.getAllByText('2 attention items').length).toBeGreaterThan(0);
  });
});

describe('Owner Activity and Home refund presentation (O-6, O-7)', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('O-T34: Activity renders refund, resolution and unrecognised events with frozen copy', () => {
    stubDesktop(false);
    const event = (eventType: string, summaryCode: string, kind: string, actorRole = 'owner') => ({
      eventType,
      actorRole,
      serverTime: '2026-10-22T08:00:00.000Z',
      canonicalRef: { kind, id: authorizationId },
      summaryCode,
    });
    mocks.reads = {
      activity: {
        data: parseOwnerActivityItemsPage({
          asOf: '2026-10-22T08:06:00.000Z',
          status: 'AVAILABLE',
          items: [
            event('sale.refund.authorized', 'refund_state_changed', 'refund_authorization'),
            event(
              'sale.refund.attempt_reported',
              'refund_attempt_uncertain',
              'refund_authorization',
              'worker',
            ),
            event(
              'sale.refund.completed',
              'refund_state_changed',
              'refund_authorization',
              'worker',
            ),
            event(
              'operation_resolution.acknowledge',
              'operation_resolution_recorded',
              'operation_resolution',
            ),
            event(
              'local_recovery.claim_registered',
              'local_recovery_claim_registered',
              'local_recovery_claim',
              'worker',
            ),
            {
              eventType: 'future.event',
              actorRole: 'worker',
              serverTime: '2026-10-22T08:00:00.000Z',
            },
          ],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        }),
      },
    };
    renderAt('/owner/activity', <OwnerActivityPage />);
    for (const text of [
      'Refund approved (not yet carried out)',
      'Refund step reported: unsure',
      'Refund completed',
      'Owner acknowledgement recorded (not verification)',
      'Device recovery claim received',
      'Shop activity recorded',
    ])
      expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/^Refunded$/)).toBeNull();
  });

  it('O-T32: the Home refund tile renders counts and survives an isolated refundLifecycle failure', async () => {
    stubDesktop(false);
    const home = (refundLifecycle: unknown) =>
      ownerHomeSummaryEnvelopeSchema.parse({
        asOf: '2026-10-22T08:06:00.000Z',
        quality: 'GOOD',
        currentSession: { status: 'NO_CURRENT_BUSINESS_SESSION', session: null },
        sales: {
          status: 'NO_CURRENT_BUSINESS_SESSION',
          quality: 'GOOD',
          grossSalesCents: null,
          transactionCount: null,
        },
        cash: {
          status: 'NO_CURRENT_BUSINESS_SESSION',
          quality: 'GOOD',
          basisState: null,
          expectedCents: null,
          countState: null,
          varianceCents: null,
          possibleUnsynced: null,
        },
        stock: {
          status: 'UNAVAILABLE',
          quality: 'UNKNOWN',
          counts: null,
          countState: null,
          possibleUnsynced: null,
        },
        credit: {
          status: 'UNAVAILABLE',
          quality: 'UNKNOWN',
          outstandingCents: null,
          overdueCents: null,
          bannedCustomers: null,
        },
        attention: { status: 'AVAILABLE', actionableCount: 1, hasMore: false },
        refundLifecycle,
        freshness: { status: 'AVAILABLE', quality: 'GOOD', devices: [] },
      });
    mocks.reads = {
      home: {
        data: home({
          unresolvedAttempts: 1,
          executedNotCompleted: 0,
          revokedAuthorizerUntouched: 2,
          nearExpiry: 0,
        }),
      },
      attention: { data: attentionPage([refundItem()]) },
    };
    const view = renderAt('/owner', <OwnerHome />);
    const tile = screen.getByRole('region', { name: 'Refunds needing action' });
    expect(within(tile).getByText('1 unresolved attempt')).toBeInTheDocument();
    expect(
      within(tile).getByText('2 approvals with an Owner who no longer has access'),
    ).toBeInTheDocument();
    expect(within(tile).getByRole('link', { name: 'Open Attention' })).toHaveAttribute(
      'href',
      '/owner/attention',
    );
    view.unmount();

    mocks.reads.home = { data: home({ unresolvedAttempts: 'many' }) };
    await act(async () => {
      renderAt('/owner', <OwnerHome />);
    });
    expect(screen.getByText('Refund status unavailable.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Shop Overview' })).toBeInTheDocument();
    // The rest of Home still renders from its strict sections.
    expect(screen.getByRole('region', { name: 'Shop pulse' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Attention' })).toBeInTheDocument();
  });
});
