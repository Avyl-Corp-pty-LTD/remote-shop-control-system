import { useCallback, useEffect, useRef, useState } from 'react';

/** Additional pages fetched per user action while looking for a deep-linked item (design §7.1). */
export const ATTENTION_SEARCH_PAGE_BUDGET = 5;

export type AttentionSearchStatus =
  | 'idle'
  | 'searching'
  | 'found'
  | 'exhausted'
  | 'bound_reached'
  | 'totals_changed'
  | 'failed';

export type AttentionPageFetchResult = 'appended' | 'totals_changed' | 'failed';

type Stop = 'failed' | 'totals_changed' | null;

/**
 * Bounded `?item=` search (RV-06). Following pages are fetched one at a time through the same
 * append path as "Show more". The search stops at the first of: item found; no more pages; five
 * additional pages; a totals change; a read failure; navigation away. Absence from the loaded pages
 * is never treated as closure.
 */
export function useAttentionSearch({
  target,
  found,
  hasMore,
  ready,
  fetchNext,
}: {
  readonly target: string | null;
  readonly found: boolean;
  readonly hasMore: boolean;
  readonly ready: boolean;
  readonly fetchNext: () => Promise<AttentionPageFetchResult>;
}) {
  const [budget, setBudget] = useState(ATTENTION_SEARCH_PAGE_BUDGET);
  const [stop, setStop] = useState<Stop>(null);
  const [inFlight, setInFlight] = useState(false);
  // Derived-state resets (React "adjusting state on prop change"): a new target starts a fresh
  // bounded search; a found item that leaves the loaded pages is looked for again (DL-T6).
  const [previous, setPrevious] = useState({ target, found });
  if (previous.target !== target || previous.found !== found) {
    setPrevious({ target, found });
    if (previous.target !== target || (previous.found && !found)) {
      setBudget(ATTENTION_SEARCH_PAGE_BUDGET);
      setStop(null);
    }
  }
  const live = useRef(true);
  const fetchRef = useRef(fetchNext);
  useEffect(() => {
    fetchRef.current = fetchNext;
  }, [fetchNext]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const status: AttentionSearchStatus = !target
    ? 'idle'
    : found
      ? 'found'
      : stop
        ? stop
        : !hasMore
          ? 'exhausted'
          : budget <= 0
            ? 'bound_reached'
            : 'searching';

  useEffect(() => {
    if (status !== 'searching' || !ready || inFlight) return;
    const timer = window.setTimeout(() => {
      setInFlight(true);
      void fetchRef.current().then((result) => {
        if (!live.current) return;
        setInFlight(false);
        if (result === 'appended') setBudget((value) => value - 1);
        else setStop(result);
      });
    }, 0);
    return () => window.clearTimeout(timer);
    // `budget` changes on every appended page: `inFlight` can go true→false within one batch,
    // so it alone would not re-run this effect for the next page.
  }, [status, ready, inFlight, budget]);

  const keepLooking = useCallback(() => {
    setBudget(ATTENTION_SEARCH_PAGE_BUDGET);
    setStop(null);
  }, []);
  return { status, keepLooking, retry: keepLooking };
}
