import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  access: {
    account: {
      shopId: '10000000-0000-4000-8000-000000000001',
      authGeneration: 3,
      role: 'owner',
      shopName: 'Test Shop',
    },
    capabilities: { canSync: true },
    signOut: vi.fn(async () => {}),
    inspectSignOutWork: vi.fn(async () => ({
      status: 'CLEAR',
      inspectionAvailable: true,
      unresolvedCount: 0,
      pendingSyncCount: 0,
      recoveryOrAttentionCount: 0,
    })),
  },
  attentionRead: { data: { totals: { actionable: 0 } }, isError: false } as {
    data?: { totals: { actionable: number } };
    isError: boolean;
  },
  channels: [] as Array<{
    name: string;
    filter: unknown;
    onEvent: ((payload: unknown) => void) | null;
    onStatus: ((status: string) => void) | null;
  }>,
  removeChannel: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({ useAccess: () => mocks.access }));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: () => mocks.attentionRead,
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    client: {
      channel: (name: string) => {
        const record = {
          name,
          filter: null as unknown,
          onEvent: null as ((payload: unknown) => void) | null,
          onStatus: null as ((status: string) => void) | null,
        };
        mocks.channels.push(record);
        return {
          on: (_event: string, filter: unknown, handler: (payload: unknown) => void) => {
            record.filter = filter;
            record.onEvent = handler;
            return {
              subscribe: (handlerForStatus: (status: string) => void) => {
                record.onStatus = handlerForStatus;
                return record;
              },
            };
          },
        };
      },
      removeChannel: mocks.removeChannel,
    },
  }),
}));

import { OwnerShell } from './OwnerShell';
import { OwnerPageTitle } from './OwnerPageTitle';

function renderShell(queryClient = new QueryClient()) {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/owner']}>
        <Routes>
          <Route path="/owner" element={<OwnerShell />}>
            <Route index element={<p>Canonical Owner view</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  mocks.access.signOut.mockClear();
  mocks.access.inspectSignOutWork.mockClear();
  mocks.attentionRead = { data: { totals: { actionable: 0 } }, isError: false };
  vi.useRealTimers();
  mocks.channels = [];
  mocks.removeChannel.mockReset();
  mocks.access.account.shopId = '10000000-0000-4000-8000-000000000001';
  mocks.access.account.authGeneration = 3;
  mocks.access.account.role = 'owner';
  mocks.access.capabilities.canSync = true;
});

describe('Owner session Realtime invalidation', () => {
  it('coalesces scoped signals, ignores payload data, and removes the channel on shop switch', async () => {
    vi.useFakeTimers();
    const { queryClient, rerender } = renderShell();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    expect(screen.getByText('Canonical Owner view')).toBeTruthy();
    expect(mocks.channels).toHaveLength(1);
    const first = mocks.channels[0]!;
    expect(first.name).toBe('owner-session-signals:10000000-0000-4000-8000-000000000001:3');
    expect(first.filter).toMatchObject({
      schema: 'public',
      table: 'shop_session_visibility_signals',
      filter: 'shop_id=eq.10000000-0000-4000-8000-000000000001',
    });

    act(() => {
      first.onStatus?.('SUBSCRIBED');
      first.onEvent?.({ new: { state: 'CLOSED', privateSentinel: 'payload-is-not-truth' } });
      first.onEvent?.({ new: { state: 'CLOSED', privateSentinel: 'payload-is-not-truth' } });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(invalidate).toHaveBeenCalledTimes(12);
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'session'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'home'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'cash'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'attention'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'stock'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'sales'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'reports-sales-v1'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'financial-performance'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'financial-position'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'shop-analytics'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'credit'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'activity'],
    ]);
    expect(JSON.stringify(queryClient.getQueryCache().getAll())).not.toContain(
      'payload-is-not-truth',
    );
    expect(screen.getByText('Canonical Owner view')).toBeTruthy();

    mocks.access.account.shopId = '20000000-0000-4000-8000-000000000002';
    mocks.access.account.authGeneration = 4;
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/owner']}>
          <Routes>
            <Route path="/owner" element={<OwnerShell />}>
              <Route index element={<p>Canonical Owner view</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(mocks.removeChannel).toHaveBeenCalledWith(first);
    expect(mocks.channels).toHaveLength(2);
    const second = mocks.channels[1]!;
    expect(second.filter).toMatchObject({
      filter: 'shop_id=eq.20000000-0000-4000-8000-000000000002',
    });
    const countBeforeLateOldEvent = invalidate.mock.calls.length;
    act(() => first.onEvent?.({ new: { state: 'ACTIVE' } }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(invalidate).toHaveBeenCalledTimes(countBeforeLateOldEvent);
  });

  it('invalidates once on initial subscription and tears down on unmount', async () => {
    vi.useFakeTimers();
    const { queryClient, unmount } = renderShell();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const channel = mocks.channels[0]!;
    act(() => channel.onStatus?.('SUBSCRIBED'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(invalidate).toHaveBeenCalledTimes(12);
    unmount();
    expect(mocks.removeChannel).toHaveBeenCalledWith(channel);
    const countAfterUnmount = invalidate.mock.calls.length;
    act(() => channel.onEvent?.({ new: { state: 'CLOSED' } }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(invalidate).toHaveBeenCalledTimes(countAfterUnmount);
  });
});

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</p>;
}

function renderShellAt(path = '/owner') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/owner/*" element={<OwnerShell />}>
            <Route path="*" element={<LocationProbe />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('LUNA Owner shell', () => {
  it('shows the supplied LUNA logo and keeps every Owner destination in the sidebar', () => {
    renderShellAt();
    const logos = screen.getAllByRole('img', { name: 'LUNA home' });
    expect(logos.map((logo) => logo.getAttribute('src'))).toContain(
      '/brand/luna/luna-full-logo.png',
    );
    const rail = screen.getAllByRole('navigation', { name: 'Owner' })[0]!;
    expect(
      within(rail)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([
      '/owner',
      '/owner/attention',
      '/owner/sales',
      '/owner/refunds',
      '/owner/activity',
      '/owner/cash',
      '/owner/stock',
      '/owner/catalogue',
      '/owner/credit-customers',
      '/owner/reports',
      '/owner/financial-position',
    ]);
    // Shop administration lives under Account → Settings, not in the route rail.
    expect(within(rail).queryByRole('link', { name: 'Workers' })).not.toBeInTheDocument();
    expect(within(rail).queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
    expect(within(rail).queryByRole('link', { name: 'Analytics' })).not.toBeInTheDocument();
    expect(within(rail).queryByRole('link', { name: 'Financials' })).not.toBeInTheDocument();
    expect(within(rail).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('expands to text-led navigation, collapses again and remembers the preference', () => {
    const { container, unmount } = renderShellAt();
    const shell = container.querySelector('.owner-shell')!;
    expect(shell).toHaveAttribute('data-sidebar', 'collapsed');
    const expand = screen.getByRole('button', { name: 'Expand navigation' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(expand);
    expect(shell).toHaveAttribute('data-sidebar', 'expanded');
    expect(screen.getByRole('button', { name: 'Collapse navigation' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(window.localStorage.getItem('luna.owner.sidebar')).toBe('expanded');
    unmount();

    const again = renderShellAt('/owner/cash');
    expect(again.container.querySelector('.owner-shell')).toHaveAttribute(
      'data-sidebar',
      'expanded',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Collapse navigation' }));
    expect(again.container.querySelector('.owner-shell')).toHaveAttribute(
      'data-sidebar',
      'collapsed',
    );
    expect(window.localStorage.getItem('luna.owner.sidebar')).toBe('collapsed');
  });

  it('opens the Account control and signs out through the shared inspection path', async () => {
    renderShellAt();
    const account = screen.getByRole('button', { name: 'Account' });
    expect(account).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(account);
    expect(account).toHaveAttribute('aria-expanded', 'true');
    const actions = screen.getByRole('group', { name: 'Account actions' });
    expect(within(actions).getByText('Test Shop')).toBeInTheDocument();
    expect(
      within(actions)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['Settings', '/owner/settings'],
      ['System status', '/owner#system'],
    ]);
    fireEvent.click(within(actions).getByRole('button', { name: 'Sign out' }));
    expect(mocks.access.inspectSignOutWork).toHaveBeenCalledOnce();
    await waitFor(() => expect(mocks.access.signOut).toHaveBeenCalledOnce());
  });

  it('opens Settings from the Account menu and closes the menu', () => {
    renderShellAt();
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Account actions' })).getByRole('link', {
        name: 'Settings',
      }),
    );
    expect(screen.getByTestId('location')).toHaveTextContent('/owner/settings');
    expect(screen.getByRole('button', { name: 'Account' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('scrolls the route list inside the rail only when its rows cannot fit', () => {
    const observers: Array<() => void> = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: () => void) {
        observers.push(() => this.callback());
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const heights = { scroll: 480, client: 480 };
    const scroll = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(() => heights.scroll);
    const client = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(() => heights.client);
    try {
      renderShellAt('/owner/financial-position');
      const rail = screen.getAllByRole('navigation', { name: 'Owner' })[0]!;
      expect(rail).not.toHaveAttribute('data-overflow');
      heights.client = 400;
      act(() => observers.forEach((notify) => notify()));
      expect(rail).toHaveAttribute('data-overflow', 'true');
      heights.client = 480;
      act(() => observers.forEach((notify) => notify()));
      expect(rail).not.toHaveAttribute('data-overflow');
    } finally {
      scroll.mockRestore();
      client.mockRestore();
      globalThis.ResizeObserver = original;
    }
  });

  it('closes the Account menu with Escape and returns focus to its trigger', () => {
    renderShellAt();
    const profile = screen.getByRole('button', { name: 'Profile' });
    fireEvent.click(profile);
    expect(screen.getByRole('group', { name: 'Profile actions' })).toBeVisible();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(profile).toHaveAttribute('aria-expanded', 'false');
    expect(profile).toHaveFocus();
  });

  it('searches Owner pages and Home sections and navigates to the chosen result', () => {
    renderShellAt();
    const search = screen.getByRole('combobox', {
      name: 'Search shop pages and dashboard sections',
    });
    fireEvent.change(search, { target: { value: 'low stock' } });
    const options = screen.getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'StockPage',
      'Stock summaryHome section',
    ]);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(search).toHaveAttribute('aria-activedescendant', options[1]!.id);
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByTestId('location')).toHaveTextContent('/owner#owner-stock');

    fireEvent.change(search, { target: { value: 'customer phone number' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText(/not individual records/u)).toBeInTheDocument();
  });

  it('keeps all four dashboard tabs in the Home shell and selects them from the URL', () => {
    renderShellAt();
    const tabs = screen.getByRole('navigation', { name: 'Dashboard views' });
    const links = within(tabs).getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Overview', '/owner'],
      ['Analytics', '/owner?view=analytics'],
      ['Operations', '/owner?view=operations'],
      ['Performance', '/owner?view=performance'],
    ]);
    // Each icon is decorative: the accessible name is the label alone.
    for (const link of links) {
      expect(link).toHaveAccessibleName(link.textContent!);
      expect(link.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
    }
    expect(within(tabs).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    fireEvent.click(within(tabs).getByRole('link', { name: 'Analytics' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/owner?view=analytics');
    expect(screen.getByRole('navigation', { name: 'Dashboard views' })).toBeInTheDocument();
    expect(within(tabs).getByRole('link', { name: 'Analytics' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(tabs).getByRole('link', { name: 'Overview' })).not.toHaveAttribute(
      'aria-current',
    );
    const rail = screen.getAllByRole('navigation', { name: 'Owner' })[0]!;
    expect(within(rail).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    fireEvent.click(within(tabs).getByRole('link', { name: 'Performance' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/owner?view=performance');
    expect(within(tabs).getByRole('link', { name: 'Performance' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    fireEvent.click(within(tabs).getByRole('link', { name: 'Operations' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/owner?view=operations');
    expect(within(tabs).getByRole('link', { name: 'Operations' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    fireEvent.click(within(tabs).getByRole('link', { name: 'Overview' }));
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/owner$/u);
    expect(within(tabs).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('shows the view tabs only on Home and keeps search before the header utilities', () => {
    const { unmount } = renderShellAt('/owner/cash');
    expect(screen.queryByRole('navigation', { name: 'Dashboard views' })).not.toBeInTheDocument();
    unmount();

    renderShellAt('/owner?view=unknown');
    const tabs = screen.getByRole('navigation', { name: 'Dashboard views' });
    expect(within(tabs).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const order = [
      screen.getByRole('combobox', { name: 'Search shop pages and dashboard sections' }),
      screen.getByRole('button', { name: 'Refresh' }),
      screen.getByRole('link', { name: /Notifications/u }),
      screen.getByRole('button', { name: 'Profile' }),
    ];
    for (let index = 1; index < order.length; index += 1)
      expect(
        order[index - 1]!.compareDocumentPosition(order[index]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
  });

  it('shows a detail page title once, in the header row; Home keeps its title under the tabs', () => {
    const renderTitled = (path: string, title: string) =>
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/owner/*" element={<OwnerShell />}>
                <Route
                  path="*"
                  element={
                    <div className="owner-page">
                      <OwnerPageTitle>{title}</OwnerPageTitle>
                      <p>Page content</p>
                    </div>
                  }
                />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );

    const detail = renderTitled('/owner/cash', 'Shop Cash');
    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings.map((heading) => heading.textContent)).toEqual(['Shop Cash']);
    expect(headings[0]!.closest('.luna-header')).not.toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Dashboard views' })).not.toBeInTheDocument();
    detail.unmount();

    const { container } = renderTitled('/owner', 'Shop Overview');
    const home = screen.getByRole('heading', { level: 1, name: 'Shop Overview' });
    expect(home.closest('.luna-header')).toBeNull();
    expect(container.querySelector('#owner-main')).toContainElement(home);
    expect(container.querySelector('.luna-header-title')).toBeNull();
  });

  it('refreshes every Owner read for the current shop and auth generation from the header', () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    renderShell(queryClient);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['owner', '10000000-0000-4000-8000-000000000001', 3],
    });
  });

  it('shows the canonical Attention count on the notifications control, never a false zero', () => {
    mocks.attentionRead = { data: { totals: { actionable: 2 } }, isError: false };
    const view = renderShellAt();
    const bell = screen.getByRole('link', { name: /Notifications/u });
    expect(bell).toHaveAttribute('href', '/owner/attention');
    expect(bell).toHaveAccessibleName('Notifications 2 attention items');
    view.unmount();

    mocks.attentionRead = { isError: true };
    renderShellAt();
    const failed = screen.getByRole('link', { name: /Notifications/u });
    expect(failed).toHaveAccessibleName('Notifications Attention count unavailable');
    expect(failed).not.toHaveTextContent('0');
  });
});

describe('LUNA Account pill retraction', () => {
  it('retracts while a panel occupies the pill strip and restores when it leaves', async () => {
    const observers: Array<{
      callback: IntersectionObserverCallback;
      options: IntersectionObserverInit | undefined;
      targets: Element[];
    }> = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        targets: Element[] = [];
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          observers.push({ callback, options, targets: this.targets });
        }
        observe(target: Element) {
          this.targets.push(target);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('luna-side'))
          return DOMRect.fromRect({ x: 0, y: 0, width: 160, height: 1080 });
        if (this.classList.contains('luna-account-pill'))
          return DOMRect.fromRect({ x: 14, y: 1000, width: 196, height: 56 });
        return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
      });
    try {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={['/owner']}>
            <Routes>
              <Route path="/owner" element={<OwnerShell />}>
                <Route index element={<section className="luna-panel">Cash</section>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await waitFor(() => expect(observers.at(-1)?.targets.length).toBeGreaterThan(0));
      const observer = observers.at(-1)!;
      // The root is the strip right of the 160px column up to the expanded pill edge.
      expect(observer.options?.rootMargin).toMatch(/^-992px -?\d+px -?\d+px -160px$/u);
      const pill = screen.getByRole('button', { name: 'Account' });
      const side = pill.closest('.luna-account-side')!;
      const panel = observer.targets[0]!;
      const entry = (isIntersecting: boolean) =>
        ({
          target: panel,
          isIntersecting,
          intersectionRect: DOMRect.fromRect({ width: isIntersecting ? 40 : 0, height: 20 }),
        }) as unknown as IntersectionObserverEntry;
      act(() => observer.callback([entry(true)], {} as IntersectionObserver));
      expect(side).toHaveAttribute('data-retracted', 'true');
      expect(pill).toBeVisible();
      expect(pill).toHaveAccessibleName('Account');
      act(() => observer.callback([entry(false)], {} as IntersectionObserver));
      expect(side).not.toHaveAttribute('data-retracted');
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('Owner shell while a page is still loading', () => {
  it('keeps the Owner navigation on screen and shows a compact loading state inside the content area', async () => {
    const { lazy } = await import('react');
    const NeverLoads = lazy(() => new Promise<never>(() => undefined));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/owner']}>
          <Routes>
            <Route path="/owner" element={<OwnerShell />}>
              <Route index element={<NeverLoads />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Loading this page…');
    // The shell's own navigation is still there, so the Owner is not dropped onto a bare screen.
    expect(screen.getAllByRole('navigation').length).toBeGreaterThan(0);
    expect(document.querySelector('.luna-system-page')).toBeNull();
    cleanup();
  });
});
