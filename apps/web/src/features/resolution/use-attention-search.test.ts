import { useState } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  ATTENTION_SEARCH_PAGE_BUDGET,
  useAttentionSearch,
  type AttentionPageFetchResult,
} from './use-attention-search';

/**
 * A paged list behind the hook, like OwnerAttentionPage: appending a page re-renders with the new
 * loaded set in the same batch as the hook's own budget update.
 */
function harness(
  initialPages: string[][],
  outcomes: Partial<Record<number, AttentionPageFetchResult>> = {},
) {
  const list = { pages: initialPages, loaded: 1, calls: 0 };
  const fetches = vi.fn();
  let rerenderList: () => void = () => undefined;
  const useHarness = (target: string) => {
    const [, setVersion] = useState(0);
    rerenderList = () => setVersion((value) => value + 1);
    return useAttentionSearch({
      target,
      found: list.pages.slice(0, list.loaded).flat().includes(target),
      hasMore: list.loaded < list.pages.length,
      ready: true,
      fetchNext: async () => {
        fetches();
        list.calls += 1;
        const forced = outcomes[list.calls];
        if (forced && forced !== 'appended') return forced;
        list.loaded += 1;
        setVersion((value) => value + 1);
        return 'appended';
      },
    });
  };
  return { list, fetches, useHarness, refresh: () => rerenderList() };
}

describe('bounded ?item= search (design §7.1, DL-T1…DL-T7)', () => {
  it('DL-T1 finds an item on page two with one extra page', async () => {
    const h = harness([['a'], ['b'], ['c']]);
    const { result } = renderHook(() => h.useHarness('b'));
    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(h.fetches).toHaveBeenCalledTimes(1);
  });

  it('DL-T2 reports "exhausted" (never closed) when no pages remain', async () => {
    const h = harness([['a'], ['b']]);
    const { result } = renderHook(() => h.useHarness('zz'));
    await waitFor(() => expect(result.current.status).toBe('exhausted'));
    expect(h.fetches).toHaveBeenCalledTimes(1);
  });

  it('DL-T3 stops after five pages; "Keep looking" fetches five more', async () => {
    const h = harness(Array.from({ length: 20 }, (_, index) => [`p${index}`]));
    const { result } = renderHook(() => h.useHarness('p15'));
    await waitFor(() => expect(result.current.status).toBe('bound_reached'));
    expect(h.fetches).toHaveBeenCalledTimes(ATTENTION_SEARCH_PAGE_BUDGET);
    act(() => result.current.keepLooking());
    await waitFor(() => expect(result.current.status).toBe('bound_reached'));
    expect(h.fetches).toHaveBeenCalledTimes(ATTENTION_SEARCH_PAGE_BUDGET * 2);
    act(() => result.current.keepLooking());
    await waitFor(() => expect(result.current.status).toBe('found'));
  });

  it('DL-T4 a read failure stops with retry; loaded pages stay and retry continues', async () => {
    const h = harness([['a'], ['b'], ['c']], { 1: 'failed' });
    const { result } = renderHook(() => h.useHarness('c'));
    await waitFor(() => expect(result.current.status).toBe('failed'));
    expect(h.list.loaded).toBe(1);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe('found'));
  });

  it('DL-T5 a totals change stops the search', async () => {
    const h = harness([['a'], ['b']], { 1: 'totals_changed' });
    const { result } = renderHook(() => h.useHarness('b'));
    await waitFor(() => expect(result.current.status).toBe('totals_changed'));
    expect(h.fetches).toHaveBeenCalledTimes(1);
  });

  it('DL-T6 a still-open item missing from the refreshed first page is searched for, not closed', async () => {
    const h = harness([['a', 'b'], ['c']]);
    const { result } = renderHook(() => h.useHarness('b'));
    await waitFor(() => expect(result.current.status).toBe('found'));
    // After a command the refreshed first page no longer holds the still-open item.
    act(() => {
      h.list.pages = [['a'], ['b']];
      h.list.loaded = 1;
      h.refresh();
    });
    await waitFor(() => expect(h.fetches).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.status).toBe('found'));
  });

  it('DL-T7 navigation away stops the search without late state updates', async () => {
    let resolve: (value: AttentionPageFetchResult) => void = () => undefined;
    const fetchNext = vi.fn(
      () =>
        new Promise<AttentionPageFetchResult>((done) => {
          resolve = done;
        }),
    );
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result, unmount } = renderHook(() =>
      useAttentionSearch({ target: 'x', found: false, hasMore: true, ready: true, fetchNext }),
    );
    await waitFor(() => expect(fetchNext).toHaveBeenCalledTimes(1));
    expect(result.current.status).toBe('searching');
    unmount();
    await act(async () => resolve('failed'));
    expect(fetchNext).toHaveBeenCalledTimes(1);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
