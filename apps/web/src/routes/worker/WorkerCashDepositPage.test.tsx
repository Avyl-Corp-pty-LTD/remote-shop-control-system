import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ stale: false, state: 'closing' }));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    session: { id: '30000000-0000-4000-8000-000000000001', state: mocks.state },
    stale: mocks.stale,
  }),
}));
vi.mock('../../features/cash/CashDepositCustodyPanel', () => ({
  CashDepositCustodyPanel: ({ sessionId }: { sessionId: string | null }) => (
    <section aria-label="custody panel">{sessionId ?? 'no session'}</section>
  ),
}));
vi.mock('./WorkerUndoClosing', () => ({ WorkerUndoClosing: () => null }));
vi.mock('./WorkerShell', () => ({
  WorkerShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import WorkerCashDepositPage from './WorkerCashDepositPage';

const renderPage = () =>
  render(
    <MemoryRouter>
      <WorkerCashDepositPage />
    </MemoryRouter>,
  );

describe('Worker Bank deposit custody screen', () => {
  afterEach(() => {
    cleanup();
    mocks.stale = false;
    mocks.state = 'closing';
  });

  it('is the third step of the closing journey, like Stock count and Count cash', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Bank deposit custody' })).toBeTruthy();
    expect(screen.getByText('CLOSING MODE')).toBeTruthy();
    const steps = screen.getByRole('navigation', { name: 'Closing steps' });
    expect(steps).toHaveTextContent('Count stock');
    expect(steps).toHaveTextContent('Count cash');
    expect(
      screen.getByRole('link', { name: /Bank deposit custody/ }).getAttribute('aria-current'),
    ).toBe('step');
    expect(screen.getByRole('link', { name: 'Back to closing' }).getAttribute('href')).toBe(
      '/worker/operations#closing',
    );
  });

  it('passes the session to the panel and withholds it while shop status is stale', () => {
    renderPage();
    expect(screen.getByLabelText('custody panel')).toHaveTextContent(
      '30000000-0000-4000-8000-000000000001',
    );
    cleanup();
    mocks.stale = true;
    renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent(/Refresh shop status/);
    expect(screen.getByLabelText('custody panel')).toHaveTextContent('no session');
  });

  it('does not claim closing mode outside a closing session', () => {
    mocks.state = 'active';
    renderPage();
    expect(screen.getByText('CASH CUSTODY')).toBeTruthy();
    expect(screen.queryByText('CLOSING MODE')).toBeNull();
  });
});
