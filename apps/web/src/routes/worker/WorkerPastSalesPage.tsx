import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Search,
  WifiOff,
} from 'lucide-react';
import { formatCents } from '@avyl/domain';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import {
  formatQuantity,
  readWorkerSalesHistory,
  shortSaleReference,
  workerSaleItemSummary,
  WorkerSalesHistoryError,
  workerTenderSummary,
  type WorkerSalesHistoryCursor,
  type WorkerSalesHistoryErrorCode,
  type WorkerSalesHistoryFilters,
  type WorkerSalesHistoryRow,
} from '../../features/sales/worker-sales-history-client';
import { WorkerShell } from './WorkerShell';
import { WorkerPageHeader } from './WorkerWorkspace';

type FilterDraft = {
  readonly item: string;
  readonly reference: string;
  readonly method: '' | 'cash' | 'card' | 'credit';
  readonly kind: '' | 'physical' | 'digital';
  readonly fromDate: string;
  readonly toDate: string;
};

const emptyDraft: FilterDraft = {
  item: '',
  reference: '',
  method: '',
  kind: '',
  fromDate: '',
  toDate: '',
};

type LoadState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly append: boolean }
  | {
      readonly kind: 'failed';
      readonly code: WorkerSalesHistoryErrorCode;
      readonly append: boolean;
    };

const failureCopy: Record<WorkerSalesHistoryErrorCode, string> = {
  not_authorized: 'Your access to this shop’s sales history is not active. Ask the Owner.',
  invalid_filter:
    'These filters could not be used. Check the dates and the reference, then search again.',
  stale_cursor:
    'The list could not continue from where it stopped. Refresh to load it again from the newest sale.',
  unavailable: 'Sales could not be loaded. Check the connection and try again.',
  invalid_response:
    'Sales could not be shown because the server answer was not in the expected form. Try again.',
};

/** Client-side mirror of the server's input rules, so mistakes are explained before a request. */
function draftProblem(draft: FilterDraft): string | null {
  const reference = draft.reference.trim();
  if (reference && !/^[0-9a-fA-F-]{4,36}$/u.test(reference))
    return 'A reference uses the letters a–f, numbers and dashes, and needs at least four characters.';
  if (draft.item.trim().length > 60) return 'Item search can be up to 60 characters.';
  if (draft.fromDate && draft.toDate && draft.fromDate > draft.toDate)
    return 'The “From” day must be on or before the “To” day.';
  return null;
}

function toFilters(draft: FilterDraft): WorkerSalesHistoryFilters {
  return {
    ...(draft.item.trim() ? { item: draft.item.trim() } : {}),
    ...(draft.reference.trim() ? { reference: draft.reference.trim() } : {}),
    ...(draft.method ? { method: draft.method } : {}),
    ...(draft.kind ? { kind: draft.kind } : {}),
    ...(draft.fromDate ? { fromDate: draft.fromDate } : {}),
    ...(draft.toDate ? { toDate: draft.toDate } : {}),
  };
}

function money(cents: string) {
  try {
    return formatCents(cents);
  } catch {
    return 'Amount unavailable';
  }
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const fullFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'medium' });

type CopyState = 'idle' | 'copied' | 'failed';

/** Clipboard write that also works on plain-http LAN origins, where navigator.clipboard is absent. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function SaleRow({ sale }: { readonly sale: WorkerSalesHistoryRow }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const recorded = new Date(sale.recordedAt);
  const reference = shortSaleReference(sale.reference);
  const [copy, setCopy] = useState<CopyState>('idle');
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);
  async function copyReference() {
    const ok = await copyText(sale.reference);
    setCopy(ok ? 'copied' : 'failed');
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopy('idle'), ok ? 2000 : 4000);
  }
  return (
    <li className="worker-luna-sale-row" data-open={open ? 'true' : undefined}>
      <div className="worker-luna-sale-row-summary">
        <span className="worker-luna-sale-meta">
          <span className="worker-luna-sale-cell-time">
            <strong>{timeFormat.format(recorded)}</strong>
            <span>{dayFormat.format(recorded)}</span>
          </span>
          <span className="worker-luna-sale-cell-ref">
            <span className="worker-luna-sale-label">Ref </span>
            {reference}
          </span>
          <span className="worker-luna-sale-cell-pay">{workerTenderSummary(sale.tenders)}</span>
        </span>
        <span className="worker-luna-sale-cell-items">
          {workerSaleItemSummary(sale.lines)}
          {sale.kind !== 'physical' ? (
            <span className="worker-luna-sale-kind">
              {sale.kind === 'digital' ? 'Digital' : 'Physical and digital'}
            </span>
          ) : null}
        </span>
        <span className="worker-luna-sale-cell-copy">
          <button
            aria-label={`Copy reference for sale ${reference}`}
            className="worker-luna-sale-copy"
            data-state={copy}
            onClick={() => void copyReference()}
            type="button"
          >
            {copy === 'copied' ? (
              <Check aria-hidden="true" size={15} />
            ) : (
              <Copy aria-hidden="true" size={15} />
            )}
            <span aria-hidden="true">
              {copy === 'copied' ? 'Copied' : copy === 'failed' ? 'Not copied' : 'Copy ref'}
            </span>
          </button>
          <span aria-live="polite" className="sr-only" role="status">
            {copy === 'copied'
              ? `Reference for sale ${reference} copied.`
              : copy === 'failed'
                ? 'Could not copy. Open Details and select the full reference instead.'
                : ''}
          </span>
        </span>
        <span className="worker-luna-sale-cell-amount">{money(sale.totalCents)}</span>
        <button
          aria-controls={detailsId}
          aria-expanded={open}
          aria-label={`${open ? 'Hide' : 'Show'} details for sale ${reference}, ${money(sale.totalCents)}`}
          className="worker-luna-sale-toggle"
          onClick={() => setOpen((value) => !value)}
          type="button"
        >
          <span aria-hidden="true">Details</span>
          <ChevronDown aria-hidden="true" size={18} />
        </button>
      </div>
      {open ? (
        <div className="worker-luna-sale-details" id={detailsId}>
          <dl>
            <div>
              <dt>Recorded</dt>
              <dd>{fullFormat.format(recorded)}</dd>
            </div>
            <div>
              <dt>Reference</dt>
              <dd className="worker-luna-sale-full-ref">{sale.reference}</dd>
            </div>
            <div>
              <dt>Payment</dt>
              <dd>{workerTenderSummary(sale.tenders)}</dd>
            </div>
            <div>
              <dt>Sale total</dt>
              <dd>{money(sale.totalCents)}</dd>
            </div>
          </dl>
          <table className="worker-luna-sale-lines">
            <caption className="sr-only">Items in sale {reference}</caption>
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Quantity</th>
              </tr>
            </thead>
            <tbody>
              {sale.lines.map((line, index) => (
                <tr key={`${line.name}-${index}`}>
                  <td>{line.name}</td>
                  <td>
                    {formatQuantity(line.quantity)} {line.unitCode}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {sale.changedAfterSale ? (
            <p className="worker-luna-sale-changed" role="note">
              This sale was changed after it was recorded (a correction or refund). The total shown
              is the original sale. Ask the Owner for details.
            </p>
          ) : null}
          <p className="worker-luna-sale-refund">
            <Link
              aria-label={`Refund sale ${reference}`}
              className="worker-button worker-button-primary"
              to={`/worker/refunds?saleId=${sale.saleId}`}
            >
              <RotateCcw aria-hidden="true" size={17} /> Refund sale
            </Link>
            <span>
              Opens Refunds with this sale selected. Nothing is refunded or paid until the shop’s
              refund rules allow it.
            </span>
          </p>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Past Sales: every sale the server has recorded for this shop, by any Worker, read-only. Filters
 * and pagination run on the server; nothing here comes from the tablet's saved-work queue.
 */
function WorkerPastSalesContent({ shopId }: { readonly shopId: string }) {
  const { startupState } = useAccess();
  const online = startupState === 'ONLINE_READY';
  const [draft, setDraft] = useState<FilterDraft>(emptyDraft);
  const [applied, setApplied] = useState<WorkerSalesHistoryFilters>({});
  const [rows, setRows] = useState<readonly WorkerSalesHistoryRow[]>([]);
  const [cursor, setCursor] = useState<WorkerSalesHistoryCursor | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [state, setState] = useState<LoadState>({ kind: 'idle' });
  const [problem, setProblem] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const sequence = useRef(0);
  const resultsHeading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(
    async (filters: WorkerSalesHistoryFilters, from: WorkerSalesHistoryCursor | null) => {
      const supabase = getSupabaseClient();
      const current = ++sequence.current;
      const append = from !== null;
      setState({ kind: 'loading', append });
      if (supabase.kind !== 'ready') {
        setState({ kind: 'failed', code: 'unavailable', append });
        return;
      }
      try {
        const page = await readWorkerSalesHistory(supabase.client, {
          shopId,
          filters,
          cursor: from,
        });
        if (current !== sequence.current) return;
        setRows((previous) => {
          if (!append) return page.rows;
          const seen = new Set(previous.map((row) => row.saleId));
          return [...previous, ...page.rows.filter((row) => !seen.has(row.saleId))];
        });
        setCursor(page.nextCursor);
        if (!append) setAsOf(page.asOf);
        setLoaded(true);
        setState({ kind: 'idle' });
      } catch (error) {
        if (current !== sequence.current) return;
        setState({
          kind: 'failed',
          code: error instanceof WorkerSalesHistoryError ? error.code : 'unavailable',
          append,
        });
      }
    },
    [shopId],
  );

  useEffect(() => {
    if (!online) return;
    const timer = window.setTimeout(() => void load(applied, null), 0);
    return () => window.clearTimeout(timer);
  }, [applied, load, online, refreshToken]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const next = draftProblem(draft);
    setProblem(next);
    if (next) return;
    setRows([]);
    setCursor(null);
    setLoaded(false);
    setApplied(toFilters(draft));
    setRefreshToken((value) => value + 1);
    window.setTimeout(() => resultsHeading.current?.focus(), 0);
  }

  function clear() {
    setDraft(emptyDraft);
    setProblem(null);
    setRows([]);
    setCursor(null);
    setLoaded(false);
    setApplied({});
    setRefreshToken((value) => value + 1);
  }

  function refresh() {
    setRows([]);
    setCursor(null);
    setLoaded(false);
    setRefreshToken((value) => value + 1);
  }

  const filtered = Object.keys(applied).length > 0;
  const busy = state.kind === 'loading';
  const failure = state.kind === 'failed' ? state : null;

  return (
    <WorkerShell>
      <div className="worker-luna-workspace worker-luna-past-sales">
        <WorkerPageHeader eyebrow="SHOP SALES" title="Past Sales" titleId="worker-past-sales-title">
          <p>
            Sales recorded by the server for this shop, by every Worker. Read-only. Work that has
            not reached the server yet is in <Link to="/worker/saved">Saved work & sync</Link>.
          </p>
        </WorkerPageHeader>

        <form
          aria-label="Find a sale"
          className="worker-luna-group worker-luna-sales-filters"
          noValidate
          onSubmit={submit}
        >
          <div className="worker-luna-filter-grid">
            <label>
              <span>Item</span>
              <input
                autoComplete="off"
                maxLength={60}
                onChange={(event) => setDraft({ ...draft, item: event.target.value })}
                placeholder="e.g. bread"
                type="search"
                value={draft.item}
              />
            </label>
            <label>
              <span>Reference</span>
              <input
                autoCapitalize="characters"
                autoComplete="off"
                inputMode="text"
                maxLength={36}
                onChange={(event) => setDraft({ ...draft, reference: event.target.value })}
                placeholder="First characters"
                spellCheck={false}
                type="search"
                value={draft.reference}
              />
            </label>
            <label>
              <span>Payment</span>
              <select
                onChange={(event) =>
                  setDraft({ ...draft, method: event.target.value as FilterDraft['method'] })
                }
                value={draft.method}
              >
                <option value="">Any payment</option>
                <option value="cash">Cash</option>
                <option value="card">Card</option>
                <option value="credit">Credit</option>
              </select>
            </label>
            <label>
              <span>Type</span>
              <select
                onChange={(event) =>
                  setDraft({ ...draft, kind: event.target.value as FilterDraft['kind'] })
                }
                value={draft.kind}
              >
                <option value="">Any sale</option>
                <option value="physical">Physical products</option>
                <option value="digital">Digital services</option>
              </select>
            </label>
            <label>
              <span>From day</span>
              <input
                onChange={(event) => setDraft({ ...draft, fromDate: event.target.value })}
                type="date"
                value={draft.fromDate}
              />
            </label>
            <label>
              <span>To day</span>
              <input
                onChange={(event) => setDraft({ ...draft, toDate: event.target.value })}
                type="date"
                value={draft.toDate}
              />
            </label>
          </div>
          {problem ? (
            <p className="worker-field-error" role="alert">
              {problem}
            </p>
          ) : null}
          <div className="worker-luna-filter-actions">
            <button
              className="worker-button worker-button-primary"
              disabled={!online}
              type="submit"
            >
              <Search aria-hidden="true" size={18} /> Search sales
            </button>
            <button className="worker-button worker-button-secondary" onClick={clear} type="button">
              Clear
            </button>
          </div>
        </form>

        <section aria-labelledby="worker-past-sales-results" className="worker-luna-sales-results">
          <div className="worker-luna-results-head">
            <h2 id="worker-past-sales-results" ref={resultsHeading} tabIndex={-1}>
              {filtered ? 'Matching sales' : 'Recent sales'}
            </h2>
            <p aria-live="polite" className="worker-luna-results-meta">
              {!online
                ? loaded && asOf
                  ? `Last loaded from the server at ${timeFormat.format(new Date(asOf))}. It may be out of date.`
                  : null
                : busy && !state.append
                  ? 'Loading sales…'
                  : loaded
                    ? `${rows.length} ${rows.length === 1 ? 'sale' : 'sales'} shown${cursor ? ' so far' : ''}${asOf ? ` · as of ${timeFormat.format(new Date(asOf))}` : ''}`
                    : null}
            </p>
            <button
              className="worker-icon-button"
              disabled={!online || busy}
              onClick={refresh}
              type="button"
            >
              <RefreshCw aria-hidden="true" size={18} />
              <span className="sr-only">Refresh sales</span>
            </button>
          </div>

          {!online ? (
            <p className="worker-luna-notice worker-luna-notice-warn" role="status">
              <WifiOff aria-hidden="true" size={20} />
              <span>
                Past Sales needs an internet connection. Sales history is read from the server and
                is not kept on this tablet.
              </span>
            </p>
          ) : failure && !failure.append ? (
            <div className="worker-luna-notice worker-luna-notice-alert" role="alert">
              <p>{failureCopy[failure.code]}</p>
              {failure.code !== 'not_authorized' ? (
                <button className="worker-text-button" onClick={refresh} type="button">
                  Try again
                </button>
              ) : null}
            </div>
          ) : loaded && rows.length === 0 ? (
            <p className="worker-luna-empty">
              {filtered ? 'No sales match these filters.' : 'No sales have been recorded yet.'}
            </p>
          ) : null}

          {rows.length > 0 ? (
            <>
              <div aria-hidden="true" className="worker-luna-sale-columns">
                <span>Time</span>
                <span>Reference</span>
                <span>Items</span>
                <span>Copy</span>
                <span>Payment</span>
                <span>Amount</span>
                <span />
              </div>
              <ol aria-label="Sales, newest first" className="worker-luna-sale-list">
                {rows.map((sale) => (
                  <SaleRow key={sale.saleId} sale={sale} />
                ))}
              </ol>
            </>
          ) : null}

          {failure?.append ? (
            <div className="worker-luna-notice worker-luna-notice-alert" role="alert">
              <p>{failureCopy[failure.code]}</p>
              {failure.code === 'stale_cursor' ? (
                <button className="worker-text-button" onClick={refresh} type="button">
                  Refresh from the newest sale
                </button>
              ) : (
                <button
                  className="worker-text-button"
                  onClick={() => void load(applied, cursor)}
                  type="button"
                >
                  Try again
                </button>
              )}
            </div>
          ) : null}

          {cursor && online ? (
            <button
              className="worker-button worker-button-secondary worker-luna-load-more"
              disabled={busy}
              onClick={() => void load(applied, cursor)}
              type="button"
            >
              {busy && state.append ? (
                <>
                  <LoaderCircle aria-hidden="true" className="worker-spin" size={18} /> Loading…
                </>
              ) : (
                'Load more sales'
              )}
            </button>
          ) : loaded && rows.length > 0 && online ? (
            <p className="worker-luna-footnote">End of the list.</p>
          ) : null}
        </section>
      </div>
    </WorkerShell>
  );
}

export default function WorkerPastSalesPage() {
  const { account } = useAccess();
  if (!account?.shopId) return null;
  return (
    <WorkerPastSalesContent key={`${account.shopId}:${account.userId}`} shopId={account.shopId} />
  );
}
