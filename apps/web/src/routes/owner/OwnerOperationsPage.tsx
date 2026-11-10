import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowUpRight, CircleHelp, RefreshCw, ShieldAlert } from 'lucide-react';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { getSupabaseClient } from '../../data/remote/client';
import { useAccess } from '../../auth/useAccess';
import { useOwnerRead } from './use-owner-read';
import { OwnerPageTitle } from './OwnerPageTitle';
import { formatOwnerMoney, formatOwnerTime } from './owner-formatters';
import '../../styles/luna-owner-operations.css';

function readClient() {
  const state = getSupabaseClient();
  if (state.kind !== 'ready') throw new Error('Owner information is unavailable.');
  return state.client;
}

function ReadState({
  loading,
  error,
  asOf,
  retry,
}: {
  loading: boolean;
  error: boolean;
  asOf: string | undefined;
  retry: () => unknown;
}) {
  if (loading)
    return (
      <p className="ops-read-state" role="status">
        Loading current shop information…
      </p>
    );
  if (error)
    return (
      <div className="ops-read-error" role="alert">
        <p>This information could not be loaded. No all-clear status is inferred.</p>
        <button type="button" onClick={retry}>
          <RefreshCw aria-hidden="true" /> Retry
        </button>
      </div>
    );
  return asOf ? <p className="ops-updated">Updated {formatOwnerTime(asOf)}</p> : null;
}

function sessionState(value: string) {
  return ({ OPEN: 'Open', ACTIVE: 'Trading', CLOSING: 'Closing', CLOSED: 'Closed' } as const)[
    value as 'OPEN' | 'ACTIVE' | 'CLOSING' | 'CLOSED'
  ];
}

function reasonText(value: unknown) {
  return typeof value === 'string'
    ? value.replaceAll('_', ' ').replace(/^./u, (char) => char.toUpperCase())
    : 'Shop operation needs review';
}

function recordContext(item: {
  canonicalRef: { kind: string; sessionId?: string | undefined; id?: string | undefined };
}) {
  const session = item.canonicalRef.sessionId
    ? `Session ${item.canonicalRef.sessionId.slice(0, 8)}`
    : null;
  const ref =
    item.canonicalRef.kind === 'shop'
      ? 'Shop'
      : `${item.canonicalRef.kind.replaceAll('_', ' ')}${item.canonicalRef.id ? ` ${item.canonicalRef.id.slice(0, 8)}` : ''}`;
  return [ref, session].filter(Boolean).join(' · ');
}

function actionHref(route: string) {
  if (route === 'system') return '/owner#system';
  if (route === 'refund') return '/owner/refunds';
  if (['attention', 'cash', 'stock', 'credit', 'sales'].includes(route)) return `/owner/${route}`;
  return '/owner/attention';
}

export default function OwnerOperationsPage() {
  const session = useOwnerRead('session', null, (shop) =>
    ownerDashboardReads.session(readClient(), shop),
  );
  const cash = useOwnerRead('cash', null, (shop) => ownerDashboardReads.cash(readClient(), shop));
  const stock = useOwnerRead('stock', null, (shop) =>
    ownerDashboardReads.stock(readClient(), shop),
  );
  const attention = useOwnerRead('attention', { limit: 100 }, (shop) =>
    ownerDashboardReads.attention(readClient(), shop, 100),
  );
  const workforce = useOwnerRead('operations-workforce', null, (shop) =>
    ownerDashboardReads.operationsWorkforceV1(readClient(), shop),
  );
  const { account } = useAccess();

  const current = session.data?.currentSession ?? null;
  const loading =
    session.isLoading ||
    cash.isLoading ||
    stock.isLoading ||
    attention.isLoading ||
    workforce.isLoading;
  const unavailable =
    session.isError ||
    cash.isError ||
    stock.isError ||
    attention.isError ||
    workforce.isError ||
    cash.data?.status === 'UNAVAILABLE' ||
    stock.data?.status === 'UNAVAILABLE';
  const dataIncomplete =
    cash.data?.quality === 'INCOMPLETE' ||
    cash.data?.quality === 'UNKNOWN' ||
    stock.data?.quality === 'INCOMPLETE' ||
    stock.data?.quality === 'UNKNOWN' ||
    cash.data?.possibleUnsynced === true ||
    stock.data?.possibleUnsynced === true;
  const basisUnknown =
    cash.data?.basisState === 'EXPECTED_UNKNOWN' || cash.data?.basisState === 'NOT_ESTABLISHED';
  const needsAttention = Boolean(
    (attention.data?.totals.critical ?? 0) > 0 ||
    (attention.data?.totals.actionRequired ?? 0) > 0 ||
    (attention.data?.totals.warning ?? 0) > 0 ||
    basisUnknown ||
    (stock.data?.unresolvedDiscrepancyCount ?? 0) > 0 ||
    (stock.data?.reconciliationRequiredCount ?? 0) > 0 ||
    (stock.data?.receivingExceptionCount ?? 0) > 0,
  );

  const attentionItems =
    attention.data?.items.flatMap((item) => (item.kind === 'envelope' ? [item.value] : [])) ?? [];
  const groups = [
    {
      id: 'urgent',
      label: 'Urgent',
      items: attentionItems.filter((item) => item.severity === 'CRITICAL'),
    },
    {
      id: 'attention',
      label: 'Requires attention',
      items: attentionItems.filter(
        (item) => item.severity === 'ACTION_REQUIRED' || item.severity === 'WARNING',
      ),
    },
    {
      id: 'information',
      label: 'Informational',
      items: attentionItems.filter((item) => item.severity === 'INFORMATIONAL'),
    },
  ];

  return (
    <div className="owner-page luna-home luna-operations" aria-labelledby="operations-page-title">
      <OwnerPageTitle>Operations</OwnerPageTitle>
      <header className="ops-intro">
        <p>Shop supervision</p>
        <h2 id="operations-page-title">What needs attention today?</h2>
        <p>
          Operational records are shown as recorded. Recent sign-in, device check-in and an open
          session do not mean someone is online.
        </p>
      </header>

      <section
        className={`ops-condition ${unavailable || loading ? 'is-unknown' : needsAttention ? 'is-attention' : dataIncomplete ? 'is-unknown' : current?.state === 'ACTIVE' ? 'is-trading' : 'is-neutral'}`}
        aria-live="polite"
      >
        {unavailable || dataIncomplete || loading ? (
          <CircleHelp aria-hidden="true" />
        ) : needsAttention ? (
          <AlertTriangle aria-hidden="true" />
        ) : (
          <ShieldAlert aria-hidden="true" />
        )}
        <div>
          <p className="ops-eyebrow">Shop operating condition</p>
          <h2>
            {unavailable
              ? 'Some operating information is unavailable'
              : loading
                ? 'Checking current operating information'
                : needsAttention
                  ? 'Owner attention required'
                  : dataIncomplete
                    ? 'Operating information is incomplete'
                    : current?.state === 'ACTIVE'
                      ? 'Trading session active'
                      : current
                        ? `Session ${sessionState(current.state).toLowerCase()}`
                        : 'No current trading session'}
          </h2>
          <p>
            {unavailable
              ? 'Review the affected sections below. A failed read is not treated as a clear state.'
              : loading
                ? 'The shop condition will appear when current readers finish.'
                : dataIncomplete
                  ? 'Some source information is incomplete or may not be synchronized; review the sections below.'
                  : current
                    ? `${sessionState(current.state)} · business date ${current.businessDate}`
                    : 'The session reader reports no current business session.'}
          </p>
        </div>
        <Link to="/owner/attention">
          Open Attention <ArrowUpRight aria-hidden="true" />
        </Link>
      </section>

      <div className="ops-grid">
        <section className="owner-card ops-card ops-workers" aria-labelledby="ops-workers-title">
          <div className="ops-card-heading">
            <div>
              <p className="ops-eyebrow">Team</p>
              <h2 id="ops-workers-title">Worker freshness</h2>
            </div>
            <Link to="/owner/activity">Activity history</Link>
          </div>
          <ReadState
            loading={workforce.isLoading}
            error={workforce.isError}
            asOf={workforce.data?.asOf}
            retry={() => void workforce.refresh()}
          />
          {workforce.data &&
            (workforce.data.workers.length ? (
              <ul className="ops-worker-list">
                {workforce.data.workers.map((worker) => {
                  const latest = worker.latestSession;
                  return (
                    <li key={worker.workerUserId}>
                      <div>
                        <strong>{worker.displayName}</strong>
                        <span>Assigned to {account?.shopName ?? 'this shop'}</span>
                      </div>
                      <dl>
                        <div>
                          <dt>Last signed in</dt>
                          <dd>
                            {worker.lastSignedInAt
                              ? formatOwnerTime(worker.lastSignedInAt)
                              : 'Not recorded'}
                          </dd>
                        </div>
                        <div>
                          <dt>Latest session</dt>
                          <dd>
                            {latest
                              ? `${sessionState(latest.state)} · started ${formatOwnerTime(latest.openedAt)}`
                              : 'No session recorded'}
                          </dd>
                        </div>
                        <div>
                          <dt>Last activity recorded</dt>
                          <dd>
                            {worker.lastActivityAt
                              ? formatOwnerTime(worker.lastActivityAt)
                              : 'Activity not available'}
                          </dd>
                        </div>
                      </dl>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="ops-empty">No active Worker memberships are recorded for this shop.</p>
            ))}
          <p className="ops-note">
            Presence is not available from these records; no Worker is labelled online.
          </p>
        </section>

        <section className="owner-card ops-card" aria-labelledby="ops-session-title">
          <div className="ops-card-heading">
            <div>
              <p className="ops-eyebrow">Trading</p>
              <h2 id="ops-session-title">Current session</h2>
            </div>
            <Link to="/owner/cash">Cash and close</Link>
          </div>
          <ReadState
            loading={session.isLoading}
            error={session.isError}
            asOf={session.data?.asOf}
            retry={() => void session.refresh()}
          />
          {session.data &&
            (current ? (
              <dl className="ops-facts">
                <div>
                  <dt>Condition</dt>
                  <dd>{sessionState(current.state)}</dd>
                </div>
                <div>
                  <dt>Started</dt>
                  <dd>{formatOwnerTime(current.openedAt)}</dd>
                </div>
                <div>
                  <dt>Business date</dt>
                  <dd>{current.businessDate} · Johannesburg</dd>
                </div>
                <div>
                  <dt>Ordering confidence</dt>
                  <dd>
                    {current.orderBasis === 'unknown'
                      ? 'Historical ordering uncertain'
                      : 'Canonical ordering available'}
                  </dd>
                </div>
                <div>
                  <dt>Closing progress</dt>
                  <dd>
                    {current.state === 'CLOSING'
                      ? stock.data?.countState === 'NOT_SUBMITTED'
                        ? 'Stock count not submitted'
                        : stock.data?.countState
                          ? stock.data.countState.replaceAll('_', ' ').toLowerCase()
                          : 'Checking close readers'
                      : 'No closing in progress'}
                  </dd>
                </div>
                <div>
                  <dt>Unresolved shop operations</dt>
                  <dd>
                    {attention.data?.totals.categories.unresolvedOperations ?? 'Not available'}
                  </dd>
                </div>
                <div>
                  <dt>Session attention items</dt>
                  <dd>
                    {attention.data
                      ? attention.data.items.filter(
                          (item) =>
                            item.kind === 'envelope' &&
                            item.value.canonicalRef.sessionId === current.sessionId,
                        ).length
                      : 'Not available'}
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="ops-empty">No current business session is recorded.</p>
            ))}
          {current &&
            current.state !== 'CLOSED' &&
            workforce.data?.workers.find(
              (worker) => worker.latestSession?.sessionId === current.sessionId,
            ) && (
              <p className="ops-note">
                Session opened by{' '}
                {
                  workforce.data.workers.find(
                    (worker) => worker.latestSession?.sessionId === current.sessionId,
                  )?.displayName
                }
                . An open session does not establish current presence.
              </p>
            )}
        </section>

        <section className="owner-card ops-card" aria-labelledby="ops-cash-title">
          <div className="ops-card-heading">
            <div>
              <p className="ops-eyebrow">Cash control</p>
              <h2 id="ops-cash-title">Cash exceptions</h2>
            </div>
            <Link to="/owner/cash">Open Cash</Link>
          </div>
          <ReadState
            loading={cash.isLoading}
            error={cash.isError || cash.data?.status === 'UNAVAILABLE'}
            asOf={cash.data?.asOf}
            retry={() => void cash.refresh()}
          />
          {cash.data &&
            (cash.data.status === 'UNAVAILABLE' ? (
              <p className="ops-unknown">Cash reader unavailable; cash condition is unknown.</p>
            ) : (
              <>
                {basisUnknown ? (
                  <div className="ops-exception" role="status">
                    <strong>Trusted opening cash basis missing</strong>
                    <p>
                      Expected cash is not a verified physical count. This session requires special
                      recovery; an opening float or count cannot be entered retrospectively here.
                    </p>
                    <span>Requires special recovery</span>
                  </div>
                ) : cash.data.basisState === 'ESTABLISHED' ? (
                  <p className="ops-good">Trusted cash basis established for this session.</p>
                ) : (
                  <p className="ops-empty">
                    {cash.data.status === 'NO_CURRENT_BUSINESS_SESSION'
                      ? 'No current session cash basis applies.'
                      : 'Cash basis state is not reported.'}
                  </p>
                )}
                <dl className="ops-facts">
                  <div>
                    <dt>Cash count</dt>
                    <dd>
                      {cash.data.countState?.replaceAll('_', ' ').toLowerCase() ?? 'Not reported'}
                    </dd>
                  </div>
                  <div>
                    <dt>Open refund operations</dt>
                    <dd>{cash.data.openRefundLifecycleItems ?? 'Not reported'}</dd>
                  </div>
                  <div>
                    <dt>Awaiting cash operations</dt>
                    <dd>{cash.data.awaitingCashOperations ?? 'Not reported'}</dd>
                  </div>
                  {cash.data.custody && (
                    <div>
                      <dt>Outstanding cash custody</dt>
                      <dd>{formatOwnerMoney(cash.data.custody.outstandingHandoverCents)}</dd>
                    </div>
                  )}
                  {cash.data.latestCount && (
                    <div>
                      <dt>Latest till count review</dt>
                      <dd>
                        {cash.data.latestCount.review.status === 'OPEN'
                          ? 'Review outstanding'
                          : cash.data.latestCount.review.status === 'CLOSED'
                            ? 'Review closed'
                            : 'Not applicable'}
                      </dd>
                    </div>
                  )}
                  {cash.data.latestCount?.varianceCents !== null &&
                    cash.data.latestCount?.varianceCents !== undefined && (
                      <div>
                        <dt>Latest recorded count difference</dt>
                        <dd>{formatOwnerMoney(cash.data.latestCount.varianceCents)}</dd>
                      </div>
                    )}
                  {cash.data.expectedCents !== undefined && cash.data.expectedCents !== null && (
                    <div>
                      <dt>Expected cash (not physical verification)</dt>
                      <dd>{formatOwnerMoney(cash.data.expectedCents)}</dd>
                    </div>
                  )}
                </dl>
              </>
            ))}
        </section>

        <section className="owner-card ops-card" aria-labelledby="ops-stock-title">
          <div className="ops-card-heading">
            <div>
              <p className="ops-eyebrow">Inventory control</p>
              <h2 id="ops-stock-title">Stock exceptions</h2>
            </div>
            <Link to="/owner/stock">Open Stock</Link>
          </div>
          <ReadState
            loading={stock.isLoading}
            error={stock.isError || stock.data?.status === 'UNAVAILABLE'}
            asOf={stock.data?.asOf}
            retry={() => void stock.refresh()}
          />
          {stock.data &&
            (stock.data.status === 'UNAVAILABLE' ? (
              <p className="ops-unknown">Stock reader unavailable; stock condition is unknown.</p>
            ) : (
              <>
                <dl className="ops-facts">
                  <div>
                    <dt>Uninitialized active products</dt>
                    <dd>{stock.data.counts?.notInitialized ?? 'Not reported'}</dd>
                  </div>
                  <div>
                    <dt>Unresolved count differences</dt>
                    <dd>{stock.data.unresolvedDiscrepancyCount ?? 'Not reported'}</dd>
                  </div>
                  <div>
                    <dt>Reconciliations required</dt>
                    <dd>{stock.data.reconciliationRequiredCount ?? 'Not reported'}</dd>
                  </div>
                  <div>
                    <dt>Receiving exceptions</dt>
                    <dd>{stock.data.receivingExceptionCount ?? 'Not reported'}</dd>
                  </div>
                  <div>
                    <dt>Closing stock count</dt>
                    <dd>
                      {stock.data.countState?.replaceAll('_', ' ').toLowerCase() ?? 'Not reported'}
                    </dd>
                  </div>
                </dl>
                {stock.data.quality === 'NEEDS_ATTENTION' && (
                  <p className="ops-unknown">
                    The canonical Stock reader reports issues requiring review.
                  </p>
                )}
              </>
            ))}
        </section>
      </div>

      <section className="owner-card ops-card ops-actions" aria-labelledby="ops-actions-title">
        <div className="ops-card-heading">
          <div>
            <p className="ops-eyebrow">Canonical Owner Attention</p>
            <h2 id="ops-actions-title">Outstanding actions</h2>
          </div>
          <Link to="/owner/attention">View all Attention items</Link>
        </div>
        <ReadState
          loading={attention.isLoading}
          error={attention.isError}
          asOf={attention.data?.asOf}
          retry={() => void attention.refresh()}
        />
        {attention.data &&
          groups.map((group) => (
            <section
              key={group.id}
              aria-labelledby={`ops-group-${group.id}`}
              className="ops-action-group"
            >
              <h3 id={`ops-group-${group.id}`}>
                {group.label}
                <span>{group.items.length}</span>
              </h3>
              {group.items.length ? (
                <ul>
                  {group.items.map((item) => (
                    <li key={item.attentionId} data-severity={item.severity.toLowerCase()}>
                      <div>
                        <strong>{reasonText(item.params.reasonCode)}</strong>
                        <p>
                          {recordContext(item)} · recorded {formatOwnerTime(item.openedAt)}
                        </p>
                        <small>
                          {item.quality === 'UNKNOWN'
                            ? 'Evidence quality unknown'
                            : item.quality === 'INCOMPLETE'
                              ? 'Evidence incomplete'
                              : 'Canonical Attention record'}
                        </small>
                      </div>
                      <Link to={actionHref(item.actionRoute)}>
                        Open{' '}
                        {item.actionRoute === 'refund'
                          ? 'Refunds'
                          : item.actionRoute.replaceAll('_', ' ')}{' '}
                        <ArrowUpRight aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="ops-empty">
                  No {group.label.toLowerCase()} items are reported by the Attention reader.
                </p>
              )}
            </section>
          ))}
        {attention.data?.hasMore && (
          <p className="ops-note">Additional items are available in the full Attention workflow.</p>
        )}
        {attention.data?.items.some((item) => item.kind !== 'envelope') && (
          <p className="ops-unknown">
            Some Attention records could not be summarized here. Open the full Attention workflow to
            review them.
          </p>
        )}
      </section>
      <p className="ops-scope">
        Shop: {account?.shopName ?? 'Current Owner shop'} · all data reads are scoped to the active
        Owner membership.
      </p>
    </div>
  );
}
