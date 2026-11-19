import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  startupState: 'ONLINE_READY',
  session: null as null | { id: string; state: string; businessDate: string },
  stale: false,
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
  useShopSession: () => ({ session: mocks.session, loading: false, stale: mocks.stale }),
}));
vi.mock('./useWorkerShellStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./useWorkerShellStatus')>()),
  useWorkerSyncInspection: () => ({ inspection: null, syncing: false }),
}));

import WorkerCustomersPage from './WorkerCustomersPage';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/worker/customers']}>
      <WorkerCustomersPage />
    </MemoryRouter>,
  );
}

describe('Worker Customers & Credit workspace', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.session = {
      id: '30000000-0000-4000-8000-000000000001',
      state: 'active',
      businessDate: '2026-11-19',
    };
    mocks.stale = false;
  });
  afterEach(cleanup);

  it('links to the existing registration and repayment workflows', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Customers & Credit' })).toBeVisible();
    expect(screen.getByRole('link', { name: /Register customer/ })).toHaveAttribute(
      'href',
      '/worker/register-customer',
    );
    expect(screen.getByRole('link', { name: /Credit repayment/ })).toHaveAttribute(
      'href',
      '/worker/repayment',
    );
  });

  it('keeps both tasks visible but unavailable offline, with the reason', () => {
    mocks.startupState = 'OFFLINE_READY';
    renderPage();
    expect(screen.getByRole('button', { name: /Register customer/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Credit repayment/ })).toBeDisabled();
    expect(
      screen.getByText('Credit repayments need an internet connection. Nothing is saved offline.'),
    ).toBeVisible();
  });

  it('allows registration but not repayment while the shop is not trading', () => {
    mocks.session = { ...mocks.session!, state: 'closing' };
    renderPage();
    expect(screen.getByRole('link', { name: /Register customer/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /Credit repayment/ })).toBeDisabled();
    expect(
      screen.getByText('The shop must be actively trading before a repayment can be recorded.'),
    ).toBeVisible();
  });
});
