import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkerStartupPage } from './WorkerStartupPage';

const mocks = vi.hoisted(() => ({
  access: { kind: 'loading' } as { kind: string },
  startupState: 'BOOTING',
  retry: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    access: mocks.access,
    startupState: mocks.startupState,
    retry: mocks.retry,
    account: null,
    signOut: vi.fn(),
    inspectSignOutWork: vi.fn(),
    signOutError: null,
  }),
}));

describe('Worker startup messages', () => {
  afterEach(() => {
    cleanup();
    mocks.retry.mockReset();
  });

  it.each([
    ['loading', 'BOOTING', 'Starting LUNA…'],
    ['loading', 'AUTH_UNKNOWN', 'Starting LUNA…'],
    ['loading', 'AUTHENTICATED', 'Starting LUNA…'],
    ['loading', 'MEMBERSHIP_LOADING', 'Getting the shop ready…'],
    ['account_changed', 'ACCOUNT_CHANGED', 'Checking this account'],
    ['needs_verification', 'NEEDS_VERIFICATION', 'LUNA could not finish checking this tablet'],
    ['auth_failure', 'AUTH_EXPIRED', 'Your session has expired'],
    ['revoked', 'MEMBERSHIP_REVOKED', 'Shop access has been removed'],
    ['local_state_incompatible', 'LOCAL_STATE_INCOMPATIBLE', 'This tablet needs attention'],
    ['fatal_startup_error', 'FATAL_STARTUP_ERROR', 'Something went wrong starting LUNA'],
    ['unsupported_browser', 'FATAL_STARTUP_ERROR', 'LUNA needs Chrome on this tablet'],
    ['storage_unavailable', 'FATAL_STARTUP_ERROR', 'LUNA cannot safely save work'],
    ['app_update_required', 'FATAL_STARTUP_ERROR', 'Update LUNA before continuing'],
    ['offline_blocked', 'SIGNED_OUT', 'Internet needed to sign in'],
  ])('presents %s in plain Worker language', (kind, state, heading) => {
    mocks.access = { kind };
    mocks.startupState = state;
    render(
      <MemoryRouter>
        <WorkerStartupPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    if (kind === 'needs_verification')
      expect(screen.getByText(/The shop information did not load/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(
      /BOOTING|AUTH_UNKNOWN|MEMBERSHIP_LOADING|NEEDS_VERIFICATION|AUTH_EXPIRED|MEMBERSHIP_REVOKED|LOCAL_STATE_INCOMPATIBLE|FATAL_STARTUP_ERROR|unsupported_browser|PostgREST|RPC/,
    );
  });

  it('asks for the internet only when the browser is actually offline', () => {
    mocks.access = { kind: 'needs_verification' };
    mocks.startupState = 'NEEDS_VERIFICATION';
    const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      render(
        <MemoryRouter>
          <WorkerStartupPage />
        </MemoryRouter>,
      );
      expect(
        screen.getByRole('heading', { name: 'Internet needed to verify this tablet' }),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Online verification is required before offline work/),
      ).toBeInTheDocument();
    } finally {
      online.mockRestore();
    }
  });

  it('routes an expired Worker session to the canonical sign-in entry', () => {
    mocks.access = { kind: 'auth_failure' };
    mocks.startupState = 'AUTH_EXPIRED';
    render(
      <MemoryRouter initialEntries={['/worker']}>
        <Routes>
          <Route element={<WorkerStartupPage />} path="/worker" />
          <Route element={<h1>Canonical sign-in route</h1>} path="/sign-in" />
        </Routes>
      </MemoryRouter>,
    );

    expect(
      screen.getByText('Sign in again to continue. Your saved work stays on this tablet.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Sign in again' }));
    expect(screen.getByRole('heading', { name: 'Canonical sign-in route' })).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Your session has expired' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Today at Test Shop' })).not.toBeInTheDocument();
  });
});
