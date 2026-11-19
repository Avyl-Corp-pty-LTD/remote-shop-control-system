import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SignOutWorkInspection } from '../../data/local/sign-out-inspection';
import type { WorkerSavedItemStatus } from './saved-item-data';
import { savedItemStatusForTest } from '../../test/support/saved-item-status';
import { groupSavedWork, savedWorkGroupFor, savedWorkGroups } from './worker-saved-work';
import type { WorkerHeadlineKey } from '../../features/resolution/worker-presentation';

const mocks = vi.hoisted(() => ({
  startupState: 'ONLINE_READY',
  items: [] as readonly WorkerSavedItemStatus[],
  read: vi.fn(),
  readFails: false,
  inspection: null as SignOutWorkInspection | null,
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    startupState: mocks.startupState,
    capabilities: { canCreateOfflineOperation: true, canViewOperationalProjection: true },
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      role: 'worker',
      shopName: 'Test Shop',
    },
  }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({ session: null, loading: false, stale: false }),
}));
vi.mock('../../data/local/database', () => ({ localDatabase: { name: 'test-db' } }));
vi.mock('../../data/local/sign-out-inspection', () => ({
  inspectCurrentActorSignOutWork: () => Promise.resolve(mocks.inspection),
}));
vi.mock('../../offline/sync-coordinator', () => ({ isSyncPassInFlight: () => false }));
vi.mock('./saved-item-data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./saved-item-data')>()),
  readOwnWorkerSavedItemStatuses: (...args: unknown[]) => {
    mocks.read(...args);
    return mocks.readFails ? Promise.reject(new Error('idb')) : Promise.resolve(mocks.items);
  },
}));

import WorkerSavedWorkPage from './WorkerSavedWorkPage';

const clear: SignOutWorkInspection = {
  status: 'CLEAR',
  inspectionAvailable: true,
  unresolvedCount: 0,
  pendingSyncCount: 0,
  recoveryOrAttentionCount: 0,
};

function item(id: string, overrides: Partial<WorkerSavedItemStatus>) {
  return savedItemStatusForTest({
    operationId: `40000000-0000-4000-8000-0000000000${id}`,
    ...overrides,
  });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/worker/saved']}>
      <WorkerSavedWorkPage />
    </MemoryRouter>,
  );
}

describe('Saved work grouping', () => {
  it('places every Worker headline in exactly one group', () => {
    const all: WorkerHeadlineKey[] = [
      'integrity_alarm',
      'claim_envelope_unreadable',
      'claim_unconfirmed',
      'claim_submitted',
      'local_recovery',
      'confirmed_by_shop_records',
      'accepted',
      'rejected',
      'needs_attention',
      'awaiting_dependency',
      'pending_check',
      'pending_sync',
    ];
    const listed = savedWorkGroups.flatMap((group) => group.headlines);
    expect([...listed].sort()).toEqual([...all].sort());
    expect(savedWorkGroupFor('accepted')).toBe('recorded');
    expect(savedWorkGroupFor('pending_check')).toBe('checking');
    expect(savedWorkGroupFor('claim_unconfirmed')).toBe('uncertain');
  });

  it('never files a faulted row as recorded, even with an accepted headline', () => {
    const grouped = groupSavedWork([
      item('01', {
        headline: 'accepted',
        deliveryState: 'DELIVERED',
        businessOutcome: 'ACCEPTED',
        claimConflict: true,
      }),
    ]);
    expect(grouped.map((entry) => entry.group.id)).toEqual(['review']);
  });

  it('warns against re-entry everywhere except recorded work', () => {
    for (const group of savedWorkGroups) expect(group.doNotRepeat).toBe(group.id !== 'recorded');
  });
});

describe('Worker Saved work & sync page', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.items = [];
    mocks.read.mockReset();
    mocks.readFails = false;
    mocks.inspection = clear;
  });
  afterEach(cleanup);

  it('reads only the signed-in Worker’s rows for this shop', async () => {
    renderPage();
    expect(
      await screen.findByText('Nothing is saved on this tablet for your account yet.'),
    ).toBeVisible();
    expect(mocks.read).toHaveBeenCalledWith(
      { name: 'test-db' },
      '10000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000001',
    );
    const nav = screen.getByRole('navigation', { name: 'Worker navigation' });
    expect(within(nav).getByRole('link', { name: 'Saved work & sync' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('separates waiting, checking, recorded, rejected, uncertain and review work', async () => {
    mocks.items = [
      item('01', { headline: 'pending_sync' }),
      item('02', { headline: 'pending_check', deliveryState: 'LEASED' }),
      item('03', { headline: 'accepted', deliveryState: 'DELIVERED', businessOutcome: 'ACCEPTED' }),
      item('04', { headline: 'rejected', deliveryState: 'DELIVERED', businessOutcome: 'REJECTED' }),
      item('05', { headline: 'claim_unconfirmed', deliveryState: 'LOCAL_RECOVERY' }),
      item('06', {
        headline: 'local_recovery',
        deliveryState: 'LOCAL_RECOVERY',
        countedAsAttention: true,
      }),
    ];
    renderPage();
    const titles = (await screen.findAllByRole('heading', { level: 2 })).map((heading) =>
      heading.textContent?.replace(/\d+$/u, '').trim(),
    );
    expect(titles).toEqual([
      'Needs recovery or review',
      'Outcome uncertain',
      'Not recorded',
      'Checking with the server',
      'Waiting to sync',
      'Recorded by the server',
    ]);
    const recorded = screen.getByRole('region', { name: /Recorded by the server/ });
    expect(within(recorded).getByText('Recorded')).toBeVisible();
    expect(within(recorded).queryByText(/Do not enter these again/)).toBeNull();
    const waiting = screen.getByRole('region', { name: /Waiting to sync/ });
    expect(within(waiting).getByText(/Do not enter these again/)).toBeVisible();
    expect(within(waiting).getByText('Saved on this tablet')).toBeVisible();
    expect(within(waiting).getByText('R12.00')).toBeVisible();
    // Every row opens the existing detail and recovery screen.
    for (const link of within(screen.getByRole('main'))
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href')?.startsWith('/worker/saved/')))
      expect(link.getAttribute('href')).toMatch(/^\/worker\/saved\/40000000-/u);
    expect(screen.getAllByRole('link', { name: /Sale/ }).length).toBeGreaterThanOrEqual(6);
  });

  it('uses compact rows instead of the long per-item explanation', async () => {
    mocks.items = [
      item('01', { headline: 'pending_sync' }),
      item('02', { headline: 'pending_sync' }),
    ];
    renderPage();
    await screen.findByRole('region', { name: /Waiting to sync/ });
    expect(screen.queryByText('Waiting to send. Do not enter it again.')).toBeNull();
    expect(screen.getAllByText(/Do not enter these again/)).toHaveLength(1);
  });

  it('never presents saved work as sales history', async () => {
    mocks.items = [
      item('03', { headline: 'accepted', deliveryState: 'DELIVERED', businessOutcome: 'ACCEPTED' }),
    ];
    renderPage();
    expect(await screen.findByText(/This is not sales history/)).toBeVisible();
    expect(screen.queryByRole('heading', { name: /past sales|sales history/i })).toBeNull();
  });

  it('shows device-level counts and says when they could not be checked', async () => {
    mocks.inspection = {
      ...clear,
      status: 'PENDING_SYNC',
      pendingSyncCount: 3,
      recoveryOrAttentionCount: 1,
    };
    renderPage();
    const summary = screen.getByRole('group', { name: 'Sync status' });
    expect(await within(summary).findByText('3')).toBeVisible();
    expect(within(summary).getByText('1')).toBeVisible();
    cleanup();
    mocks.inspection = {
      ...clear,
      inspectionAvailable: false,
      pendingSyncCount: null,
      recoveryOrAttentionCount: null,
    };
    renderPage();
    expect(await screen.findByText(/Saved work could not be checked on this tablet/)).toBeVisible();
    expect(screen.getAllByText('Not checked').length).toBe(2);
  });

  it('surfaces unrecorded approved card sales and unsaved expenses with their warnings', async () => {
    mocks.inspection = { ...clear, unrecordedApprovedCardSaleCount: 1, unsavedDraftCount: 2 };
    renderPage();
    expect(
      await screen.findByRole('link', { name: /approved card sale is not confirmed as recorded/ }),
    ).toHaveAttribute('href', '/worker/sale');
    expect(
      screen.getByText('Open New sale to continue it. Do not process the card again.'),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: /2 expenses are not saved yet/ })).toHaveAttribute(
      'href',
      '/worker/expense',
    );
  });

  it('reports an unreadable local store instead of an empty list', async () => {
    mocks.readFails = true;
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Saved work could not be read');
    expect(screen.queryByText('Nothing is saved on this tablet for your account yet.')).toBeNull();
  });

  it('offline: pauses sending without claiming anything synced', async () => {
    mocks.startupState = 'OFFLINE_READY';
    renderPage();
    expect(await screen.findByText('Paused until the internet returns')).toBeVisible();
    expect(document.body.textContent).not.toMatch(/all synced|sync complete/i);
  });
});
