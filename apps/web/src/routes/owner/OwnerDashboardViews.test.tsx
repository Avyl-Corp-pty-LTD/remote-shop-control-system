import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mocks = vi.hoisted(() => ({ readModules: [] as string[] }));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      shopId: '10000000-0000-4000-8000-000000000001',
      authGeneration: 3,
      role: 'owner',
      shopName: 'Shop',
    },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string) => {
    mocks.readModules.push(module);
    return { data: undefined, dataUpdatedAt: 0, isError: false, isLoading: false };
  },
}));
vi.mock('../../data/remote/client', () => ({ getSupabaseClient: () => ({ kind: 'unavailable' }) }));
vi.mock('./OwnerHomePage', () => ({ default: () => <p>Closing support</p> }));

import OwnerHome from './OwnerPages';

function renderAt(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/owner" element={<OwnerHome />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.readModules = [];
});

describe('LUNA dashboard views', () => {
  it.each([
    ['analytics', 'Analytics'],
    ['operations', 'Operations'],
    ['performance', 'Performance'],
  ])('%s says it is in development, reads nothing and shows no shop data', (view, label) => {
    renderAt(`/owner?view=${view}`);
    // The same single-line title system as Overview.
    expect(screen.getByRole('heading', { level: 1, name: `Shop ${label}` })).toHaveClass(
      'luna-page-title',
    );
    expect(
      screen.getByRole('heading', { name: 'This view is being developed.' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/does not show shop data yet/u)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return to Overview' })).toHaveAttribute(
      'href',
      '/owner',
    );
    expect(mocks.readModules).toEqual([]);
    expect(screen.queryByRole('heading', { name: 'Shop pulse' })).not.toBeInTheDocument();
  });

  it('renders the approved Overview dashboard for /owner and unknown views', () => {
    for (const path of ['/owner', '/owner?view=unknown']) {
      const view = renderAt(path);
      expect(screen.getByRole('heading', { level: 1, name: 'Shop Overview' })).toHaveClass(
        'luna-page-title',
      );
      expect(screen.queryByText('This view is being developed.')).not.toBeInTheDocument();
      view.unmount();
    }
    expect(mocks.readModules).toContain('home');
  });
});
