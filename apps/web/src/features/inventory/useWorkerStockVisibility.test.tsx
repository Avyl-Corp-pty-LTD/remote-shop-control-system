import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkerStockVisibility } from './useWorkerStockVisibility';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  changeHandler: null as null | (() => void),
  removeChannel: vi.fn(),
  client: {
    rpc: (...args: unknown[]) => mocks.rpc(...args),
    channel: vi.fn(() => ({
      on: (_event: string, _filter: unknown, handler: () => void) => {
        mocks.changeHandler = handler;
        return { subscribe: vi.fn() };
      },
    })),
    removeChannel: (...args: unknown[]) => mocks.removeChannel(...args),
  },
  access: {
    account: {
      shopId: '10000000-0000-4000-8000-000000000001',
      userId: '20000000-0000-4000-8000-000000000001',
      role: 'worker',
    },
    capabilities: { canSync: true },
  },
}));

vi.mock('../../auth/useAccess', () => ({ useAccess: () => mocks.access }));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: mocks.client }),
}));

const shopId = '10000000-0000-4000-8000-000000000001';
const sessionId = '30000000-0000-4000-8000-000000000001';
const countId = '40000000-0000-4000-8000-000000000001';

describe('Worker stock visibility hook', () => {
  beforeEach(() => {
    mocks.access.account = {
      shopId,
      userId: '20000000-0000-4000-8000-000000000001',
      role: 'worker',
    };
    mocks.access.capabilities = { canSync: true };
    mocks.rpc.mockReset();
    mocks.client.channel.mockClear();
    mocks.removeChannel.mockReset();
    mocks.changeHandler = null;
  });

  it('confirms the current ACTIVE generation from v3', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        inventory: {
          visibility: { sessionId, state: 'active', visibilityGeneration: 2, postCount: null },
        },
      },
      error: null,
    });
    const { result } = renderHook(() => useWorkerStockVisibility());
    await waitFor(() => expect(result.current.state).toBe('VISIBLE_CONFIRMED_ACTIVE'));
    expect(mocks.rpc).toHaveBeenCalledWith('worker_sync_snapshot_v3', { p_shop_id: shopId });
  });

  it('immediately revokes cached stock and rereads when the canonical session changes', async () => {
    let closing = false;
    mocks.rpc.mockImplementation(() =>
      Promise.resolve(
        closing
          ? { data: { inventory: { visibility: 'blind' } }, error: null }
          : {
              data: {
                inventory: {
                  visibility: {
                    sessionId,
                    state: 'active',
                    visibilityGeneration: 2,
                    postCount: null,
                  },
                },
              },
              error: null,
            },
      ),
    );
    const { result } = renderHook(() => useWorkerStockVisibility());
    await waitFor(() => expect(result.current.state).toBe('VISIBLE_CONFIRMED_ACTIVE'));
    expect(mocks.changeHandler).toBeTypeOf('function');
    closing = true;
    act(() => mocks.changeHandler?.());
    expect(result.current.state).toBe('HIDDEN_UNCONFIRMED');
    await waitFor(() => expect(result.current.state).toBe('BLIND_CLOSING'));
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it('does not let a late old reveal read overwrite a newer session generation', async () => {
    let snapshotReads = 0;
    let resolveOldProof!: (value: { data: unknown; error: null }) => void;
    mocks.rpc.mockImplementation((name: string) => {
      if (name === 'worker_sync_snapshot_v3') {
        snapshotReads += 1;
        return Promise.resolve({
          data: {
            inventory: {
              visibility:
                snapshotReads === 1
                  ? {
                      sessionId,
                      state: 'closing',
                      visibilityGeneration: 3,
                      postCount: { countId, closingAttemptSeq: 2, visibilityGeneration: 3 },
                    }
                  : { sessionId, state: 'active', visibilityGeneration: 4, postCount: null },
            },
          },
          error: null,
        });
      }
      return new Promise((resolve) => {
        resolveOldProof = resolve;
      });
    });
    const { result } = renderHook(() => useWorkerStockVisibility());
    await waitFor(() => expect(resolveOldProof).toBeTypeOf('function'));
    expect(mocks.changeHandler).toBeTypeOf('function');
    act(() => mocks.changeHandler?.());
    await waitFor(() => expect(result.current.state).toBe('VISIBLE_CONFIRMED_ACTIVE'));
    await act(async () => {
      resolveOldProof({
        data: {
          visibility: 'revealed_post_window',
          countId,
          sessionId,
          closingAttemptSeq: 2,
          visibilityGeneration: 3,
        },
        error: null,
      });
    });
    expect(result.current).toMatchObject({
      state: 'VISIBLE_CONFIRMED_ACTIVE',
      sessionState: 'active',
      visibilityGeneration: 4,
      countId: null,
    });
  });

  it('requires a matching canonical count-result read for reveal without an ACTIVE grant', async () => {
    mocks.rpc.mockImplementation((name: string) => {
      if (name === 'worker_sync_snapshot_v3')
        return Promise.resolve({
          data: {
            inventory: {
              visibility: {
                sessionId,
                state: 'closing',
                visibilityGeneration: 3,
                postCount: { countId, closingAttemptSeq: 2, visibilityGeneration: 3 },
              },
            },
          },
          error: null,
        });
      return Promise.resolve({
        data: {
          visibility: 'revealed_post_window',
          countId,
          sessionId,
          closingAttemptSeq: 2,
          visibilityGeneration: 3,
        },
        error: null,
      });
    });
    const { result } = renderHook(() => useWorkerStockVisibility());
    await waitFor(() => expect(result.current.state).toBe('REVEALED_POST_WINDOW'));
    expect(result.current).toMatchObject({
      sessionId,
      countId,
      closingAttemptSeq: 2,
      visibilityGeneration: 3,
    });
    expect(mocks.rpc).toHaveBeenCalledWith('get_stock_count_result', {
      p_shop_id: shopId,
      p_count_id: countId,
    });
  });

  it('preserves the committed count reveal after CLOSED using that attempt generation', async () => {
    mocks.rpc.mockImplementation((name: string) =>
      name === 'worker_sync_snapshot_v3'
        ? Promise.resolve({
            data: {
              inventory: {
                visibility: {
                  sessionId,
                  state: 'closed',
                  visibilityGeneration: 4,
                  postCount: { countId, closingAttemptSeq: 2, visibilityGeneration: 3 },
                },
              },
            },
            error: null,
          })
        : Promise.resolve({
            data: {
              visibility: 'revealed_post_window',
              countId,
              sessionId,
              closingAttemptSeq: 2,
              visibilityGeneration: 3,
            },
            error: null,
          }),
    );
    const { result } = renderHook(() => useWorkerStockVisibility());
    await waitFor(() => expect(result.current.state).toBe('REVEALED_POST_WINDOW'));
    expect(result.current.visibilityGeneration).toBe(3);
  });

  it('allows canonical CLOSED Expected rendering without a prior count result', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        inventory: {
          visibility: { sessionId, state: 'closed', visibilityGeneration: 4, postCount: null },
        },
      },
      error: null,
    });
    const { result } = renderHook(() => useWorkerStockVisibility());
    await waitFor(() => expect(result.current.state).toBe('REVEALED_POST_WINDOW'));
    expect(result.current).toMatchObject({
      sessionId,
      sessionState: 'closed',
      visibilityGeneration: 4,
      countId: null,
    });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed reveal read hidden and changes identity to hidden immediately', async () => {
    mocks.rpc.mockImplementation((name: string) =>
      name === 'worker_sync_snapshot_v3'
        ? Promise.resolve({
            data: {
              inventory: {
                visibility: {
                  sessionId,
                  state: 'closing',
                  visibilityGeneration: 3,
                  postCount: { countId, closingAttemptSeq: 2, visibilityGeneration: 3 },
                },
              },
            },
            error: null,
          })
        : Promise.resolve({ data: null, error: { message: 'denied' } }),
    );
    const { result, rerender } = renderHook(() => useWorkerStockVisibility());
    await waitFor(() => expect(result.current.state).toBe('BLIND_CLOSING'));
    act(() => {
      mocks.access.account = {
        shopId,
        userId: '20000000-0000-4000-8000-000000000002',
        role: 'worker',
      };
    });
    rerender();
    expect(result.current.state).toBe('HIDDEN_UNCONFIRMED');
  });

  it('revokes cached reveal immediately while revalidating after a canonical state change', async () => {
    let refreshStarted = false;
    mocks.rpc.mockImplementation((name: string) => {
      if (name === 'worker_sync_snapshot_v3') {
        return Promise.resolve({
          data: {
            inventory: {
              visibility: !refreshStarted
                ? {
                    sessionId,
                    state: 'closing',
                    visibilityGeneration: 3,
                    postCount: { countId, closingAttemptSeq: 2, visibilityGeneration: 3 },
                  }
                : { sessionId, state: 'active', visibilityGeneration: 4, postCount: null },
            },
          },
          error: null,
        });
      }
      return Promise.resolve({
        data: {
          visibility: 'revealed_post_window',
          countId,
          sessionId,
          closingAttemptSeq: 2,
          visibilityGeneration: 3,
        },
        error: null,
      });
    });
    const { result, rerender } = renderHook(({ refresh }) => useWorkerStockVisibility(refresh), {
      initialProps: { refresh: 0 },
    });
    await waitFor(() => expect(result.current.state).toBe('REVEALED_POST_WINDOW'));
    refreshStarted = true;
    rerender({ refresh: 1 });
    expect(result.current.state).toBe('HIDDEN_UNCONFIRMED');
    await waitFor(() => expect(result.current.state).toBe('VISIBLE_CONFIRMED_ACTIVE'));
    expect(result.current).toMatchObject({
      sessionState: 'active',
      visibilityGeneration: 4,
      countId: null,
    });
  });
});
