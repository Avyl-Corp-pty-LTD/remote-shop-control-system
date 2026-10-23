import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  access: {
    account: {
      shopId: '10000000-0000-4000-8000-000000000001',
      authGeneration: 3,
      role: 'owner',
      shopName: 'Test Shop',
    },
    capabilities: { canSync: true },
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
  useOwnerRead: () => ({ data: { totals: { actionable: 0 } }, isError: false }),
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
    expect(invalidate).toHaveBeenCalledTimes(9);
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'session'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'home'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'cash'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'attention'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'stock'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'sales'],
      ['owner', '10000000-0000-4000-8000-000000000001', 3, 'reports-sales-v1'],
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
    expect(invalidate).toHaveBeenCalledTimes(9);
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
