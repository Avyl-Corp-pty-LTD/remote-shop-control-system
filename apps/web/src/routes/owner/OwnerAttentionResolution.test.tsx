import { useEffect, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseOwnerAttentionItemsPage } from '@avyl/sync-contracts';
import {
  acceptOwnerSnapshot,
  ownerQueryKey,
  recordOwnerReceipt,
} from '../../data/remote/owner-dashboard';

const operationA = '2a000000-0000-4000-8000-0000000000a1';
const operationB = '2a000000-0000-4000-8000-0000000000b1';
const claimId = '2a000000-0000-4000-8000-0000000000c1';

const operationItem = (id: string, reasonCode?: string) => ({
  attentionId: `operation:${id}`,
  type: 'C1',
  severity: 'CRITICAL',
  effectRisk: 'POSSIBLE_COMBINED',
  status: 'OPEN',
  openedAt: '2026-10-22T07:00:00.000Z',
  canonicalRef: { kind: 'operation', id },
  titleCode: 'C1',
  params: reasonCode ? { reasonCode } : {},
  childReasons: [],
  actionRoute: 'attention',
  quality: 'NEEDS_ATTENTION',
  sourceLatestAt: null,
});
const claimItem = {
  ...operationItem(claimId),
  attentionId: `local_claim:${claimId}`,
  type: 'A1',
  titleCode: 'A1',
  canonicalRef: { kind: 'local_recovery_claim', id: claimId },
  params: { reasonCode: 'device_claim_registered' },
};
const page = (items: unknown[]) =>
  parseOwnerAttentionItemsPage({
    asOf: '2026-10-22T08:06:00.000Z',
    status: 'AVAILABLE',
    items,
    count: items.length,
    totals: {
      openParents: items.length,
      critical: items.length,
      actionRequired: 0,
      warning: 0,
      informational: 0,
      actionable: items.length,
      categories: {
        cashIntegrity: 0,
        stockIntegrity: 0,
        unresolvedOperations: items.length,
        credit: 0,
        stockLevel: 0,
        freshness: 0,
      },
      effectRisk: {
        NO_EXTERNAL_EFFECT: 0,
        POSSIBLE_CASH_CUSTODY: 0,
        POSSIBLE_EXTERNAL_PAYMENT: 0,
        POSSIBLE_PHYSICAL_GOODS: 0,
        POSSIBLE_COMBINED: items.length,
        UNKNOWN_EFFECT: 0,
      },
    },
    hasMore: false,
    nextCursor: null,
  });

const mocks = vi.hoisted(() => ({
  attention: null as unknown,
  quality: null as unknown,
  qualityError: false,
  updatedAt: 1,
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: { shopId: '2a000000-0000-4000-8000-000000000001', authGeneration: 3, role: 'owner' },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string) => {
    if (module === 'attention-quality-totals')
      return {
        data: mocks.quality,
        dataUpdatedAt: mocks.updatedAt,
        isError: mocks.qualityError,
        isLoading: false,
        refresh: vi.fn(),
      };
    return {
      data: module === 'attention' ? mocks.attention : undefined,
      dataUpdatedAt: mocks.updatedAt,
      isError: false,
      isLoading: false,
      refresh: vi.fn(),
    };
  },
}));
vi.mock('../../data/remote/client', () => ({ getSupabaseClient: () => ({ kind: 'unavailable' }) }));
vi.mock('./OwnerHomePage', () => ({ default: () => null }));
vi.mock('./ResolutionPanel', () => ({
  ResolutionPanel: ({
    item,
    onCommandSettled,
  }: {
    item: { attentionId: string };
    onCommandSettled?: (value: { closesSubject: boolean }) => void;
  }) => (
    <button onClick={() => onCommandSettled?.({ closesSubject: true })} type="button">
      Panel for {item.attentionId}
    </button>
  ),
}));

const { OwnerAttentionPage } = await import('./OwnerPages');

const probe = { location: '' };
function LocationProbe() {
  const current = useLocation();
  useEffect(() => {
    probe.location = `${current.pathname}${current.search}`;
  });
  return null;
}
function tree(path: string, client: QueryClient): ReactNode {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <OwnerAttentionPage />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const qualityTotals = (overrides: Record<string, unknown> = {}) => ({
  definitionVersion: 1,
  asOf: '2026-10-22T08:06:00.000Z',
  status: 'AVAILABLE',
  freshness: 'CURRENT',
  openParents: 0,
  assessedCount: 0,
  couldNotBeFullyAssessed: 0,
  qualityCounts: { GOOD: 0, INCOMPLETE: 0, NEEDS_ATTENTION: 0, UNKNOWN: 0 },
  severityCounts: { critical: 0, actionRequired: 0, warning: 0, informational: 0, actionable: 0 },
  categoryCounts: {
    cashIntegrity: 0,
    stockIntegrity: 0,
    unresolvedOperations: 0,
    credit: 0,
    stockLevel: 0,
    freshness: 0,
  },
  allClear: true,
  itemsTruncated: false,
  ...overrides,
});

describe('Owner Attention with resolution subjects (O-T27…O-T30)', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    mocks.attention = page([operationItem(operationA), operationItem(operationB), claimItem]);
    mocks.quality = null;
    mocks.qualityError = false;
    mocks.updatedAt = 1;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('O-T30 titles a claim item "Device recovery claim" and opens the ResolutionPanel', () => {
    render(tree(`/owner/attention?item=local_claim:${claimId}`, new QueryClient()));
    const list = screen.getByRole('region', { name: 'Open attention items' });
    expect(within(list).getAllByText('Device recovery claim').length).toBeGreaterThan(0);
    expect(
      within(list).getByText('A tablet reported this entry. The report is not a shop record.'),
    ).toBeInTheDocument();
    expect(
      within(list).getByRole('button', { name: `Panel for local_claim:${claimId}` }),
    ).toBeInTheDocument();
  });

  it('O-T28 ?item= on page one selects the item and survives a refresh', () => {
    const client = new QueryClient();
    const view = render(tree(`/owner/attention?item=operation:${operationB}`, client));
    const list = screen.getByRole('region', { name: 'Open attention items' });
    expect(
      within(list).getByRole('button', { name: `Panel for operation:${operationB}` }),
    ).toBeInTheDocument();
    mocks.attention = page([operationItem(operationB), operationItem(operationA), claimItem]);
    mocks.updatedAt = 2;
    view.rerender(tree(`/owner/attention?item=operation:${operationB}`, client));
    expect(
      within(screen.getByRole('region', { name: 'Open attention items' })).getByRole('button', {
        name: `Panel for operation:${operationB}`,
      }),
    ).toBeInTheDocument();
    expect(probe.location).toBe(`/owner/attention?item=operation:${operationB}`);
  });

  it('O-T27 an acknowledged item remains listed with its not-verified reason', () => {
    mocks.attention = page([operationItem(operationA, 'owner_acknowledged')]);
    render(tree('/owner/attention', new QueryClient()));
    const list = screen.getByRole('region', { name: 'Open attention items' });
    expect(
      within(list).getByText('Owner acknowledged — not verified. Effects remain open.'),
    ).toBeInTheDocument();
  });

  it('O-T29 a closing command announces closure and selects the next item once the list confirms it', async () => {
    const client = new QueryClient();
    const view = render(tree(`/owner/attention?item=operation:${operationA}`, client));
    const list = screen.getByRole('region', { name: 'Open attention items' });
    fireEvent.click(
      within(list).getByRole('button', { name: `Panel for operation:${operationA}` }),
    );
    // Nothing is announced until the refreshed list arrives (closure comes from the subject read).
    expect(screen.queryByText(/Closed — verified by shop records/u)).toBeNull();
    mocks.attention = page([operationItem(operationB), claimItem]);
    mocks.updatedAt = 2;
    view.rerender(tree(`/owner/attention?item=operation:${operationA}`, client));
    await waitFor(() =>
      expect(
        screen.getByText('Closed — verified by shop records. 2 items need action.'),
      ).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(new URLSearchParams(probe.location.split('?')[1]).get('item')).toBe(
        `operation:${operationB}`,
      ),
    );
  });

  it('does not announce all-clear when quality totals are unavailable', () => {
    mocks.attention = page([]);
    mocks.qualityError = true;
    const key = ownerQueryKey('2a000000-0000-4000-8000-000000000001', 3, 'attention', {
      limit: 50,
    });
    acceptOwnerSnapshot(key, mocks.attention as { asOf: string }, undefined);
    recordOwnerReceipt(key, (mocks.attention as { asOf: string }).asOf);
    render(tree('/owner/attention', new QueryClient()));
    expect(screen.getByRole('alert')).toHaveTextContent('all-clear cannot be verified');
    expect(screen.queryByText(/No open attention items as of/u)).toBeNull();
  });

  it('keeps an empty snapshot from appearing clear while the browser is offline', () => {
    mocks.attention = page([]);
    mocks.quality = qualityTotals();
    const key = ownerQueryKey('2a000000-0000-4000-8000-000000000001', 3, 'attention', {
      limit: 50,
    });
    acceptOwnerSnapshot(key, mocks.attention as { asOf: string }, undefined);
    recordOwnerReceipt(key, (mocks.attention as { asOf: string }).asOf);
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    render(tree('/owner/attention', new QueryClient()));
    expect(screen.getByText(/last loaded attention snapshot/u)).toBeInTheDocument();
    expect(screen.queryByText(/No open attention items as of/u)).toBeNull();
  });
});
