import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  ArrowRight,
  Banknote,
  Boxes,
  CircleAlert,
  ClipboardList,
  CreditCard as CreditCardIcon,
  Package,
  ReceiptText,
  RotateCcw,
  ShoppingCart,
  Store,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import type { OwnerActivityFeedV2, OwnerProfitabilityReportV1 } from '@avyl/sync-contracts';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import {
  ownerDashboardReads,
  ownerQueryKey,
  ownerResponseAge,
} from '../../data/remote/owner-dashboard';
import { useOwnerRead } from './use-owner-read';
import { OwnerPageTitle } from './OwnerPageTitle';
import ExistingOwnerHome from './OwnerHomePage';
import { formatOwnerAverage, formatOwnerMoney, formatOwnerTime } from './owner-formatters';
import { actionCountCopy, attentionEntries } from './attention-presentation';
import { AttentionPreviewRows } from './AttentionPresentation';
import { RefundLifecycleTile } from './RefundPresentation';
import { presentActivity } from './activity-presentation';
import { formatProfitabilityMargin } from './report-presentation';
import { businessDateToday, formatBusinessDate } from './report-period';
import {
  cashControl,
  comparableNetSales,
  differenceText,
  lastConfirmedSale,
  outstandingSetupTasks,
  parseSetupReadiness,
  paymentMix,
  relativeTime,
  salesContext,
  sessionBars,
  shopStatus,
  stockHealth,
  systemHealth,
  type SetupReadiness,
  type Tone,
} from './owner-overview-model';
import '../../styles/luna-owner-overview.css';

function readClient() {
  const state = getSupabaseClient();
  if (state.kind !== 'ready') throw new Error('Owner information is unavailable.');
  return state.client;
}

const shortDay = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
});
function dayLabel(businessDate: string) {
  const date = new Date(`${businessDate}T00:00:00Z`);
  return Number.isFinite(date.getTime()) ? shortDay.format(date) : businessDate;
}
const clock = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg',
  hour: '2-digit',
  minute: '2-digit',
});
function clockTime(iso: string) {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? clock.format(date) : 'time not recorded';
}

// ---------------------------------------------------------------------------------------------
// Shared pieces

/** The original LUNA Owner panel: translucent grey surface, spaced display heading, plain link. */
function Card({
  id,
  title,
  titleTo,
  action,
  className,
  children,
}: {
  readonly id: string;
  readonly title: string;
  /** Renders the title itself as the link (the original Cash and Stock panels). */
  readonly titleTo?: string;
  readonly action?: { to: string; label: string };
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={`owner-card luna-panel${className ? ` ${className}` : ''}`}
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
    >
      <div className="owner-card-heading">
        <h2 id={`${id}-title`}>{titleTo ? <Link to={titleTo}>{title}</Link> : title}</h2>
        {action && <Link to={action.to}>{action.label}</Link>}
      </div>
      <div className="luna-ov-body">{children}</div>
    </section>
  );
}

function CardState({
  loading,
  failed,
  label,
}: {
  loading: boolean;
  failed: boolean;
  label: string;
}) {
  if (failed)
    return (
      <p className="luna-ov-state" role="alert">
        {label} is unavailable right now. Refresh to try again.
      </p>
    );
  if (loading)
    return (
      <p className="luna-ov-state luna-ov-loading" aria-live="polite">
        Loading {label.toLowerCase()}…
      </p>
    );
  return null;
}

function Dot({ tone }: { tone: Tone }) {
  return <span className="luna-ov-dot" data-tone={tone} aria-hidden="true" />;
}

// ---------------------------------------------------------------------------------------------
// Overview

export function OwnerOverviewDashboard() {
  const { account } = useAccess();
  const location = useLocation();
  useEffect(() => {
    // Search, notifications and System status address Overview sections by fragment.
    const target = location.hash ? document.getElementById(location.hash.slice(1)) : null;
    if (!target) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView?.({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    if (target.tabIndex === -1) target.focus({ preventScroll: true });
  }, [location.hash, location.key]);

  const home = useOwnerRead('home', null, (shop) => ownerDashboardReads.home(readClient(), shop));
  const sessions = useOwnerRead('session', null, (shop) =>
    ownerDashboardReads.session(readClient(), shop),
  );
  const salesToday = useOwnerRead('sales', 'TODAY', (shop) =>
    ownerDashboardReads.sales(readClient(), shop, 'TODAY'),
  );
  const salesRecent = useOwnerRead('sales', '7_TRADING_SESSIONS', (shop) =>
    ownerDashboardReads.sales(readClient(), shop, '7_TRADING_SESSIONS'),
  );
  const attention = useOwnerRead('attention', { limit: 5 }, (shop) =>
    ownerDashboardReads.attention(readClient(), shop, 5),
  );
  const cash = useOwnerRead('cash', null, (shop) => ownerDashboardReads.cash(readClient(), shop));
  const lastVerified = useOwnerRead('last-verified-cash-v1', null, (shop) =>
    ownerDashboardReads.lastVerifiedCashV1(readClient(), shop),
  );
  const stock = useOwnerRead('stock', null, (shop) =>
    ownerDashboardReads.stock(readClient(), shop),
  );
  const freshness = useOwnerRead('freshness', null, (shop) =>
    ownerDashboardReads.freshness(readClient(), shop),
  );
  const activity = useOwnerRead('activity-v2', { overview: 6 }, (shop) =>
    ownerDashboardReads.activityFeedV2(readClient(), shop, 6),
  );
  const today = businessDateToday();
  const priorDate = new Date(`${today}T00:00:00Z`);
  priorDate.setUTCDate(priorDate.getUTCDate() - 1);
  const priorDay = priorDate.toISOString().slice(0, 10);
  const profitToday = useOwnerRead(
    'reports-profitability-v1',
    { period: 'DAY', anchorDate: today },
    (shop) => ownerDashboardReads.profitabilityReportV1(readClient(), shop, 'DAY', today),
  );
  const profitPrior = useOwnerRead(
    'reports-profitability-v1',
    { period: 'DAY', anchorDate: priorDay },
    (shop) => ownerDashboardReads.profitabilityReportV1(readClient(), shop, 'DAY', priorDay),
  );
  const currentSession = sessions.data?.currentSession ?? null;
  const sessionDate = currentSession?.businessDate ?? null;
  const salesReport = useOwnerRead(
    'reports-sales-v1',
    { period: 'DAY', anchorDate: sessionDate ?? today },
    (shop) => ownerDashboardReads.salesReportV1(readClient(), shop, 'DAY', sessionDate ?? today),
  );
  const readiness = useSetupReadiness(account?.shopId ?? null);

  const tasks = readiness.value ? outstandingSetupTasks(readiness.value) : [];
  const state = currentSession?.state ?? null;
  const showDecisions =
    tasks.length > 0 ||
    (sessions.data !== undefined && state !== 'ACTIVE') ||
    (readiness.failed && state !== 'ACTIVE' && sessions.data !== undefined);

  const attentionCard = (
    <Card
      id="owner-attention-preview"
      title="Attention"
      action={{ to: '/owner/attention', label: 'Open Attention' }}
      className="luna-operations"
    >
      <CardState loading={attention.isLoading} failed={attention.isError} label="Attention" />
      {attention.data && (
        <>
          <p className="owner-attention-headline">
            {attention.data.totals.actionable === 0
              ? 'Nothing needs your action'
              : actionCountCopy(attention.data.totals.actionable)}
          </p>
          {attention.data.items.length > 0 ? (
            <AttentionPreviewRows entries={attentionEntries([attention.data]).slice(0, 3)} />
          ) : (
            <p className="luna-ov-empty">
              No open attention items. New issues appear here as the server finds them.
            </p>
          )}
          {attention.data.totals.openParents > 3 && (
            <Link className="luna-ov-more" to="/owner/attention">
              See all {attention.data.totals.openParents} open items
              <ArrowRight aria-hidden="true" size={15} />
            </Link>
          )}
        </>
      )}
      {home.data && <RefundLifecycleTile value={home.data.refundLifecycle} />}
    </Card>
  );

  // The original LUNA Overview composition: Shop pulse, then Cash + Stock (and Credit) on the left;
  // Sales Data, then Attention on the right; support panels below.
  return (
    <div className="owner-page luna-home luna-ov">
      <OwnerPageTitle>Shop Overview</OwnerPageTitle>
      <div className="owner-module-grid luna-home-grid">
        <div className="luna-home-column">
          <ShopPulse
            shopName={account?.shopName ?? 'Shop'}
            windows={sessions.data}
            sessionsLoading={sessions.isLoading}
            sessionsFailed={sessions.isError}
            sale={lastConfirmedSale({ summary: salesRecent.data, failed: salesRecent.isError })}
            cash={cashControl({
              home: home.data?.cash,
              summary: cash.data,
              sessionId: currentSession?.sessionId ?? null,
              failed: home.isError,
              summaryFailed: cash.isError,
            })}
            actionable={
              attention.isError
                ? null
                : attention.data
                  ? attention.data.totals.actionable
                  : undefined
            }
          />
          <div className="luna-home-pair">
            <CashPosition
              home={home}
              summary={cash.data}
              summaryFailed={cash.isError}
              sessionId={currentSession?.sessionId ?? null}
              lastVerified={lastVerified.data}
            />
            <StockHealthCard stock={stock} />
          </div>
          <CreditCard home={home} />
        </div>
        <div className="luna-home-column">
          <SalesPerformance
            today={salesToday}
            recent={salesRecent}
            session={currentSession}
            netSalesCents={comparableNetSales(salesReport.data, currentSession?.sessionId ?? null)}
          />
          {attentionCard}
        </div>
      </div>
      <div className="luna-home-more">
        {showDecisions && (
          <section
            id="owner-decisions"
            className="owner-card luna-panel luna-decisions"
            aria-labelledby="owner-decisions-title"
            tabIndex={-1}
          >
            <h2 id="owner-decisions-title">Decisions and closing support</h2>
            {state === 'CLOSING' && (
              <ClosingProgress
                cashCount={home.data?.cash.countState ?? null}
                stockCount={stock.data?.status === 'AVAILABLE' ? stock.data.countState : null}
              />
            )}
            {sessions.data ? (
              <ExistingOwnerHome
                showTitle={false}
                canonicalSession={currentSession}
                canonicalSessionStatus={sessions.data.status}
                setupTasks={tasks}
                setupUnavailable={readiness.failed}
                onSessionMutationSuccess={() =>
                  Promise.all([sessions.refresh(), home.refresh(), cash.refresh()])
                }
              />
            ) : (
              <CardState loading={sessions.isLoading} failed={sessions.isError} label="Session" />
            )}
          </section>
        )}
        <SystemCard
          freshness={freshness}
          shopId={account?.shopId ?? ''}
          generation={account?.authGeneration ?? -1}
          homeAsOf={home.data?.asOf}
        />
        <PerformanceCard
          today={today}
          priorDay={priorDay}
          current={profitToday}
          prior={profitPrior}
          sessionDate={state && state !== 'CLOSED' ? sessionDate : null}
        />
        <ActivityCard activity={activity} />
      </div>
    </div>
  );
}

const countStateCopy: Record<string, { text: string; tone: Tone }> = {
  NOT_SUBMITTED: { text: 'Not submitted yet', tone: 'warn' },
  SUBMITTED: { text: 'Submitted', tone: 'ok' },
  DISCREPANCY: { text: 'Submitted with a difference', tone: 'alert' },
  RECONCILIATION_REQUIRED: { text: 'Reconciliation required', tone: 'alert' },
  RECONCILED: { text: 'Reconciled', tone: 'ok' },
  BLOCKED: { text: 'Blocked', tone: 'alert' },
  NOT_APPLICABLE: { text: 'Not needed', tone: 'neutral' },
};

/** Closing is Worker-led: the Owner sees the server's count states and acts only on exceptions. */
function ClosingProgress({
  cashCount,
  stockCount,
}: {
  readonly cashCount: string | null;
  readonly stockCount: string | null;
}) {
  const rows = [
    ['Cash count', cashCount],
    ['Stock count', stockCount],
  ] as const;
  return (
    <div className="luna-ov-closing">
      <p className="luna-ov-footnote">
        The Worker counts the till and the stock and closes the shop. You only step in for an
        exception.
      </p>
      <ul>
        {rows.map(([label, value]) => {
          const copy = value ? countStateCopy[value] : undefined;
          return (
            <li key={label}>
              <Dot tone={copy?.tone ?? 'unknown'} />
              <span>{label}</span>
              <strong>{copy?.text ?? 'Not known yet'}</strong>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function useSetupReadiness(shopId: string | null) {
  const [result, setResult] = useState<{
    shopId: string;
    value: SetupReadiness | null;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    if (!shopId) return;
    const client = getSupabaseClient();
    if (client.kind !== 'ready') return;
    let live = true;
    void Promise.resolve(
      client.client.rpc('luna_owner_setup_readiness_v1', { p_shop_id: shopId }),
    ).then(
      (result) => {
        if (!live) return;
        const value = !result || result.error ? null : parseSetupReadiness(result.data);
        setResult({ shopId, value, failed: value === null });
      },
      () => {
        if (live) setResult({ shopId, value: null, failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, [shopId]);
  const current = result && result.shopId === shopId ? result : null;
  const clientMissing = getSupabaseClient().kind !== 'ready';
  return { value: current?.value ?? null, failed: clientMissing || current?.failed === true };
}

// ---------------------------------------------------------------------------------------------
// Level 1: Shop pulse

const sessionStateCopy = {
  OPEN: 'Open',
  ACTIVE: 'Trading',
  CLOSING: 'Closing',
  CLOSED: 'Closed',
} as const;

function ShopPulse({
  shopName,
  windows,
  sessionsLoading,
  sessionsFailed,
  sale,
  cash,
  actionable,
}: {
  readonly shopName: string;
  readonly windows: Awaited<ReturnType<typeof ownerDashboardReads.session>> | undefined;
  readonly sessionsLoading: boolean;
  readonly sessionsFailed: boolean;
  readonly sale: ReturnType<typeof lastConfirmedSale>;
  readonly cash: ReturnType<typeof cashControl>;
  readonly actionable: number | null | undefined;
}) {
  const session = windows?.currentSession ?? null;
  const dataState = sessionsFailed
    ? 'unavailable'
    : session
      ? session.state.toLowerCase()
      : windows?.status === 'NO_CURRENT_BUSINESS_SESSION'
        ? 'none'
        : 'unknown';
  return (
    <section
      id="owner-overview"
      className="owner-card luna-panel luna-overview"
      aria-labelledby="owner-overview-title"
      tabIndex={-1}
    >
      <div className="luna-panel-head">
        <h2 id="owner-overview-title">Shop pulse</h2>
        <p className="luna-shop-name">{shopName}</p>
      </div>
      <div className="luna-overview-body">
        <div className="luna-session" data-state={dataState}>
          <p className="luna-session-label">Session</p>
          <p className="luna-session-state">
            <span className="luna-status-dot" aria-hidden="true" />
            {session ? (
              <span>
                {sessionStateCopy[session.state]} ·{' '}
                <span className="luna-nowrap">{session.businessDate}</span>
              </span>
            ) : sessionsFailed ? (
              'Session status unavailable'
            ) : sessionsLoading ? (
              'Checking session…'
            ) : windows?.status === 'NO_CURRENT_BUSINESS_SESSION' ? (
              'No current business session'
            ) : (
              'Session status unknown'
            )}
          </p>
          {session && <p>Opened {formatOwnerTime(session.openedAt)}</p>}
          {session?.continuesPastMidnight && <p>This session continues past midnight.</p>}
          {session?.orderBasis === 'unknown' && <p>Session order is uncertain.</p>}
          {!session && windows?.status === 'NO_CURRENT_BUSINESS_SESSION' && (
            <p>The Owner opens the first session.</p>
          )}
        </div>
        <dl className="luna-facts luna-ov-facts-pulse">
          <div>
            <dt>Last confirmed sale</dt>
            <dd>
              {sale.kind === 'sale' ? (
                <>
                  <time dateTime={sale.recordedAt}>{relativeTime(sale.recordedAt)}</time>
                  <span className="luna-ov-fact-sub">
                    {formatOwnerMoney(sale.grossCents) ?? 'Amount unknown'} ·{' '}
                    {clockTime(sale.recordedAt)} · {sale.actorRole === 'owner' ? 'Owner' : 'Worker'}
                  </span>
                </>
              ) : (
                <>
                  {sale.kind === 'none'
                    ? 'No sales yet'
                    : sale.kind === 'loading'
                      ? 'Checking…'
                      : 'Unavailable'}
                  <span className="luna-ov-fact-sub">
                    {sale.kind === 'none'
                      ? 'None in the last 7 sessions'
                      : 'Only sales the server has accepted count'}
                  </span>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>Cash control</dt>
            <dd>
              <span className="luna-ov-fact-line">
                <Dot tone={cash.tone} />
                {cash.label}
              </span>
              {cash.detail && <span className="luna-ov-fact-sub">{cash.detail}</span>}
            </dd>
          </div>
          <div className="luna-ov-fact-action" data-tone={actionable ? 'alert' : undefined}>
            <dt>Needs action</dt>
            <dd>
              <Link
                to="/owner/attention"
                aria-label={
                  actionable == null
                    ? 'Needs action: count unavailable. Open Attention'
                    : `Needs action: ${actionable} ${actionable === 1 ? 'item' : 'items'}. Open Attention`
                }
              >
                <span className="luna-ov-count">
                  {actionable === undefined ? '…' : actionable === null ? '—' : actionable}
                </span>
                <span className="luna-ov-fact-sub">
                  {actionable === null
                    ? 'Count unavailable'
                    : actionable === 0
                      ? 'Nothing waiting'
                      : 'Open Attention'}
                  <ArrowRight aria-hidden="true" size={14} />
                </span>
              </Link>
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Level 2: Sales performance

type SalesRead = ReturnType<
  typeof useOwnerRead<Awaited<ReturnType<typeof ownerDashboardReads.sales>>>
>;

function SalesPerformance({
  today,
  recent,
  session,
  netSalesCents,
}: {
  readonly today: SalesRead;
  readonly recent: SalesRead;
  readonly session: ReturnType<typeof shopStatus>['session'];
  readonly netSalesCents: string | null;
}) {
  const context = salesContext(session);
  const data = today.data;
  const available = data?.status === 'AVAILABLE';
  const mix = paymentMix(data);
  return (
    <Card
      id="owner-sales"
      title="Sales Data"
      action={{ to: '/owner/sales?window=TODAY', label: "View today's Sales" }}
      className="luna-sales"
    >
      {context && session && (
        <p className="luna-ov-context">
          {context.live && <span className="luna-ov-live">Live</span>}
          {context.label} · business day {formatBusinessDate(session.businessDate)}
        </p>
      )}
      <CardState loading={today.isLoading} failed={today.isError} label="Sales" />
      {data && !available && (
        <p className="luna-ov-empty">
          {data.status === 'NO_CURRENT_BUSINESS_SESSION' || data.status === 'NO_TRADING_SESSIONS'
            ? 'No sessions yet. Sales appear here once the shop trades.'
            : 'Sales are unavailable right now.'}
        </p>
      )}
      {available && (
        <div className="luna-ov-sales-top">
          <div className="luna-ov-headline">
            <p className="luna-ov-headline-label">Gross sales</p>
            <p className="luna-ov-headline-value">
              {formatOwnerMoney(data.grossSalesCents) ?? 'Unavailable'}
            </p>
            {data.quality !== 'GOOD' && (
              <p className="luna-ov-quality">
                <CircleAlert aria-hidden="true" size={14} />
                {data.quality === 'INCOMPLETE'
                  ? 'Some sales may still be on their way to the server'
                  : 'A sale in this session needs attention'}
              </p>
            )}
          </div>
          <dl className="luna-ov-figures">
            <div>
              <dt>Transactions</dt>
              <dd>{data.transactionCount ?? 'Unavailable'}</dd>
            </div>
            <div>
              <dt>Average sale</dt>
              <dd>
                {formatOwnerAverage(
                  data.averageBasketNumeratorCents,
                  data.averageBasketDenominator,
                ) ?? 'Unavailable'}
              </dd>
            </div>
            {netSalesCents !== null && (
              <div>
                <dt>Net after refunds</dt>
                <dd>{formatOwnerMoney(netSalesCents) ?? 'Unavailable'}</dd>
              </div>
            )}
          </dl>
        </div>
      )}
      {available && mix && mix.parts.some((part) => part.cents !== '0') && (
        <PaymentMixBar mix={mix} />
      )}
      <SessionChart recent={recent} />
      <nav className="luna-ov-links" aria-label="Sales reports">
        <Link to="/owner/sales?window=7">Last 7 sessions</Link>
        <Link to="/owner?view=performance">Performance</Link>
      </nav>
    </Card>
  );
}

function PaymentMixBar({ mix }: { readonly mix: NonNullable<ReturnType<typeof paymentMix>> }) {
  const labelId = useId();
  return (
    <div className="luna-ov-mix">
      <p className="luna-ov-mini-title" id={labelId}>
        Payment mix
      </p>
      {mix.drawable ? (
        <div className="luna-ov-mix-bar" role="img" aria-labelledby={labelId}>
          {mix.parts.map((part) =>
            part.share && part.share > 0 ? (
              <span
                key={part.key}
                data-part={part.key}
                style={{ width: `${part.share}%` }}
                title={`${part.label}: ${formatOwnerMoney(part.cents) ?? 'amount unknown'}`}
              />
            ) : null,
          )}
        </div>
      ) : null}
      <ul className="luna-ov-mix-legend">
        {mix.parts.map((part) => (
          <li key={part.key} data-part={part.key}>
            <span className="luna-ov-swatch" aria-hidden="true" />
            <span>{part.label}</span>
            <strong>{formatOwnerMoney(part.cents) ?? 'Unavailable'}</strong>
          </li>
        ))}
      </ul>
      {!mix.drawable && mix.parts.some((part) => part.cents !== '0') && (
        <p className="luna-ov-footnote">
          Refunds reversed more than was taken in one method, so shares are not drawn.
        </p>
      )}
    </div>
  );
}

function SessionChart({ recent }: { readonly recent: SalesRead }) {
  const { bars, maxCents } = sessionBars(recent.data);
  const tableId = useId();
  if (recent.isError)
    return <p className="luna-ov-state">Recent sessions are unavailable right now.</p>;
  if (!recent.data) return null;
  if (bars.length === 0) return null;
  if (maxCents === 0n)
    return (
      <p className="luna-ov-empty">
        No sales recorded in{' '}
        {bars.length === 1 ? 'this session' : `the last ${bars.length} sessions`} yet.
      </p>
    );
  return (
    <figure className="luna-ov-chart" aria-describedby={tableId}>
      <figcaption className="luna-ov-mini-title">
        Gross sales by session
        <span>
          {bars.length === 1 ? 'Only one session so far' : `Last ${bars.length} sessions`}
        </span>
      </figcaption>
      <div className="luna-ov-chart-plot" aria-hidden="true">
        <span className="luna-ov-chart-max">{formatOwnerMoney(maxCents.toString())}</span>
        <div className="luna-ov-chart-bars">
          {bars.map((bar) => (
            <div key={bar.sessionId} className="luna-ov-chart-col">
              <span
                className="luna-ov-chart-bar"
                data-live={bar.inProgress ? 'true' : undefined}
                data-empty={bar.heightPercent === 0 ? 'true' : undefined}
                style={{ height: bar.heightPercent ? `${bar.heightPercent}%` : undefined }}
              />
              <span className="luna-ov-chart-label">
                {dayLabel(bar.businessDate)}
                {bar.inProgress && <em>now</em>}
              </span>
            </div>
          ))}
        </div>
      </div>
      <div className="sr-only" id={tableId}>
        <table>
          <caption>Gross sales for each recent session, oldest first</caption>
          <thead>
            <tr>
              <th scope="col">Business day</th>
              <th scope="col">Gross sales</th>
              <th scope="col">Transactions</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((bar) => (
              <tr key={bar.sessionId}>
                <th scope="row">
                  {formatBusinessDate(bar.businessDate)}
                  {bar.inProgress ? ' (in progress)' : ''}
                </th>
                <td>
                  {bar.cents === null
                    ? 'Unavailable'
                    : (formatOwnerMoney(bar.cents.toString()) ?? 'Unavailable')}
                </td>
                <td>{bar.transactions}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------------------------------------
// Level 3: Cash position and stock health

function CashPosition({
  home,
  summary,
  summaryFailed,
  sessionId,
  lastVerified,
}: {
  readonly home: ReturnType<
    typeof useOwnerRead<Awaited<ReturnType<typeof ownerDashboardReads.home>>>
  >;
  readonly summary: Awaited<ReturnType<typeof ownerDashboardReads.cash>> | undefined;
  readonly summaryFailed: boolean;
  readonly sessionId: string | null;
  readonly lastVerified:
    | Awaited<ReturnType<typeof ownerDashboardReads.lastVerifiedCashV1>>
    | undefined;
}) {
  const cash = home.data?.cash;
  const summaryKnown = summary?.status === 'AVAILABLE' && summary.sessionId === sessionId;
  const count = summaryKnown ? (summary.latestCount ?? null) : null;
  // When the count reader failed or has not answered, the count is unknown, never "not counted".
  const countUnknown = summaryFailed || summary !== undefined ? 'Unavailable' : '…';
  const known = cash?.status === 'AVAILABLE' && cash.basisState === 'ESTABLISHED';
  return (
    <Card id="owner-cash" title="Cash" titleTo="/owner/cash" className="luna-ov-cash">
      <CardState loading={home.isLoading} failed={home.isError} label="Cash" />
      {cash && (
        <>
          <div className="luna-ov-headline">
            <p className="luna-ov-headline-label">Expected in the till</p>
            {known ? (
              <p className="luna-ov-headline-value">
                {formatOwnerMoney(cash.expectedCents) ?? 'Unavailable'}
              </p>
            ) : (
              <>
                <p className="luna-ov-headline-value luna-ov-muted-value">
                  {cash.status === 'NO_CURRENT_BUSINESS_SESSION' ? 'No session' : 'Unknown'}
                </p>
                <p className="luna-ov-reason">
                  {cash.status === 'NO_CURRENT_BUSINESS_SESSION'
                    ? 'Expected cash starts with the next session.'
                    : cash.status === 'UNAVAILABLE'
                      ? 'Cash information is unavailable right now.'
                      : 'The opening cash for this session has not been recorded, so LUNA cannot work out what should be in the till.'}
                </p>
              </>
            )}
          </div>
          <dl className="luna-ov-facts">
            <div>
              <dt>Count this session</dt>
              <dd>
                {count
                  ? `${formatOwnerMoney(count.countedCents) ?? 'Unavailable'} · ${clockTime(count.recordedAt)}`
                  : cash.status !== 'AVAILABLE'
                    ? '—'
                    : summaryKnown
                      ? 'Not counted yet'
                      : countUnknown}
              </dd>
            </div>
            <div>
              <dt>Difference</dt>
              <dd
                data-tone={
                  count?.varianceCents && count.varianceCents !== '0' ? 'alert' : undefined
                }
              >
                {count?.varianceCents != null
                  ? differenceText(count.varianceCents)
                  : count
                    ? 'Not established'
                    : cash.status !== 'AVAILABLE'
                      ? '—'
                      : summaryKnown
                        ? 'Needs a count'
                        : countUnknown}
                {count?.varianceCents && count.varianceCents !== '0'
                  ? count.review.disposition === 'REVIEWED'
                    ? ' · reviewed'
                    : ' · not reviewed'
                  : ''}
              </dd>
            </div>
            <div>
              <dt>Last verified count</dt>
              <dd>
                {lastVerified?.availability === 'AVAILABLE'
                  ? `${formatOwnerMoney(lastVerified.countedCashCents) ?? 'Unavailable'} · ${dayLabel(lastVerified.businessDate)}`
                  : lastVerified
                    ? 'None yet'
                    : '—'}
              </dd>
            </div>
          </dl>
          {cash.possibleUnsynced && (
            <p className="luna-ov-footnote">
              A tablet may still hold cash work it has not sent. Figures can change when it does.
            </p>
          )}
        </>
      )}
    </Card>
  );
}

function StockHealthCard({
  stock,
}: {
  readonly stock: ReturnType<
    typeof useOwnerRead<Awaited<ReturnType<typeof ownerDashboardReads.stock>>>
  >;
}) {
  const health = stockHealth(stock.data);
  return (
    <Card id="owner-stock" title="Stock" titleTo="/owner/stock" className="luna-ov-stock">
      <CardState loading={stock.isLoading} failed={stock.isError} label="Stock" />
      {stock.data && !health && <p className="luna-ov-empty">Stock information is unavailable.</p>}
      {health && (
        <>
          <div className="luna-ov-stock-primary">
            <div data-tone={health.outOfStock > 0 ? 'alert' : undefined}>
              <p className="luna-ov-headline-label">Out of stock</p>
              <p className="luna-ov-headline-value">{health.outOfStock}</p>
            </div>
            <div data-tone={health.lowStock > 0 ? 'warn' : undefined}>
              <p className="luna-ov-headline-label">Low stock</p>
              <p className="luna-ov-headline-value">{health.lowStock}</p>
            </div>
          </div>
          {!health.lowStockComplete && (
            <p className="luna-ov-footnote">
              Low stock only counts products with a low-stock level; some have none yet.
            </p>
          )}
          <ul className="luna-ov-stock-secondary">
            {health.secondary.map((item) => (
              <li
                key={item.key}
                data-tone={item.value > 0 ? (item.urgent ? 'alert' : 'warn') : undefined}
              >
                <span>{item.label}</span>
                <strong>{item.value}</strong>
              </li>
            ))}
          </ul>
          {health.possibleUnsynced && (
            <p className="luna-ov-footnote">A tablet may still hold stock work it has not sent.</p>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
// Level 5: performance, credit, system and activity

type ProfitRead = ReturnType<typeof useOwnerRead<OwnerProfitabilityReportV1>>;

/** Availabilities where the server states a gross-profit amount (a margin may still be undefined). */
const grossProfitKnown = new Set([
  'AVAILABLE',
  'MARGIN_UNDEFINED_ZERO_SALES',
  'MARGIN_UNDEFINED_NEGATIVE_SALES',
]);

function profitLine(data: OwnerProfitabilityReportV1 | undefined) {
  if (!data) return null;
  if (data.status === 'NO_SESSIONS_IN_PERIOD') return { empty: true as const };
  const gp = data.grossProfit;
  const cost = data.cost;
  return {
    empty: false as const,
    net: data.revenue?.netCompletedSalesCents ?? null,
    grossProfit:
      gp && grossProfitKnown.has(gp.availability) ? gp.physicalProductGrossProfitCents : null,
    margin: gp && grossProfitKnown.has(gp.availability) ? formatProfitabilityMargin(data) : null,
    integrityError: gp?.availability === 'INTEGRITY_ERROR',
    coverage: cost ? { covered: cost.coveredEventCount, required: cost.requiredEventCount } : null,
    notActivated: gp?.availability === 'NOT_ACTIVATED',
    partial: gp?.availability === 'PARTIAL_COST_COVERAGE',
    mismatch: data.quality === 'MISMATCH',
    inProgress: data.period.status === 'IN_PROGRESS',
  };
}

function PerformanceCard({
  today,
  priorDay,
  current,
  prior,
  sessionDate,
}: {
  readonly today: string;
  readonly priorDay: string;
  readonly current: ProfitRead;
  readonly prior: ProfitRead;
  readonly sessionDate: string | null;
}) {
  const now = profitLine(current.data);
  const before = profitLine(prior.data);
  const sessionOutside = sessionDate !== null && sessionDate !== today;
  return (
    <Card
      id="owner-performance"
      title="Performance"
      action={{ to: '/owner/reports?period=DAY', label: 'View reports' }}
      className="luna-ov-performance"
    >
      <p className="luna-ov-context">Business day {formatBusinessDate(today)}</p>
      <CardState loading={current.isLoading} failed={current.isError} label="Performance" />
      {now?.empty && <p className="luna-ov-empty">No session is dated {dayLabel(today)}.</p>}
      {now && !now.empty && (
        <dl className="luna-ov-facts">
          <div>
            <dt>Net sales</dt>
            <dd>{formatOwnerMoney(now.net) ?? 'Unavailable'}</dd>
          </div>
          <div>
            <dt>Product gross profit</dt>
            <dd>
              {now.grossProfit !== null
                ? `${formatOwnerMoney(now.grossProfit) ?? 'Unavailable'} · ${now.margin}`
                : now.notActivated
                  ? 'Costing not activated'
                  : now.partial
                    ? 'Withheld: costs missing'
                    : now.integrityError
                      ? 'Withheld: cost records conflict'
                      : 'Unavailable'}
            </dd>
          </div>
          {now.coverage && now.coverage.required > 0 && (
            <div>
              <dt>Sale events with a known cost</dt>
              <dd>
                {now.coverage.covered} of {now.coverage.required}
              </dd>
            </div>
          )}
        </dl>
      )}
      {now && !now.empty && now.mismatch && (
        <p className="luna-ov-footnote" role="alert">
          The report found conflicting figures. Open Reports before relying on them.
        </p>
      )}
      {sessionOutside && sessionDate && (
        <p className="luna-ov-note">
          The session in progress is dated {dayLabel(sessionDate)}, and reports group sessions by
          the day they opened.{' '}
          <Link to={`/owner/reports?period=DAY&date=${sessionDate}`}>
            View {dayLabel(sessionDate)}
          </Link>
        </p>
      )}
      <p className="luna-ov-compare">
        {dayLabel(priorDay)}:{' '}
        {prior.isError
          ? 'unavailable'
          : !before
            ? '…'
            : before.empty
              ? 'no session'
              : `net ${formatOwnerMoney(before.net) ?? 'unavailable'}`}
      </p>
      <p className="luna-ov-footnote">
        Gross profit covers physical products, not digital services.
      </p>
      <nav className="luna-ov-links" aria-label="Performance reports">
        <Link to="/owner/reports?period=DAY">Profitability report</Link>
        <Link to="/owner/reports?period=DAY#sales-report">Sales report</Link>
      </nav>
    </Card>
  );
}

function CreditCard({
  home,
}: {
  readonly home: ReturnType<
    typeof useOwnerRead<Awaited<ReturnType<typeof ownerDashboardReads.home>>>
  >;
}) {
  const credit = home.data?.credit;
  return (
    <Card
      id="owner-credit"
      title="Credit"
      action={{ to: '/owner/credit-customers/overview', label: 'View customer credit' }}
      className="luna-credit"
    >
      <CardState loading={home.isLoading} failed={home.isError} label="Credit" />
      {credit &&
        (credit.status === 'AVAILABLE' ? (
          <dl className="luna-ov-facts luna-ov-facts-row">
            <div>
              <dt>Owed to the shop</dt>
              <dd>{formatOwnerMoney(credit.outstandingCents) ?? 'Unavailable'}</dd>
            </div>
            <div>
              <dt>Overdue</dt>
              <dd
                data-tone={credit.overdueCents && credit.overdueCents !== '0' ? 'alert' : undefined}
              >
                {formatOwnerMoney(credit.overdueCents) ?? 'Unavailable'}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="luna-ov-empty">Credit information is unavailable.</p>
        ))}
    </Card>
  );
}

function SystemCard({
  freshness,
  shopId,
  generation,
  homeAsOf,
}: {
  readonly freshness: ReturnType<
    typeof useOwnerRead<Awaited<ReturnType<typeof ownerDashboardReads.freshness>>>
  >;
  readonly shopId: string;
  readonly generation: number;
  readonly homeAsOf: string | undefined;
}) {
  const [age, setAge] = useState<'CURRENT' | 'RECENT' | 'STALE' | 'UNKNOWN'>('UNKNOWN');
  useEffect(() => {
    const key = ownerQueryKey(shopId, generation, 'home');
    const update = () => setAge(ownerResponseAge(key));
    update();
    const timer = window.setInterval(update, 10_000);
    return () => window.clearInterval(timer);
  }, [shopId, generation, homeAsOf]);
  const health = systemHealth(freshness.data);
  return (
    <Card
      id="system"
      title="System"
      action={{ to: '/owner#system', label: 'System status' }}
      className="luna-ov-system"
    >
      <CardState loading={freshness.isLoading} failed={freshness.isError} label="System status" />
      {health && (
        <>
          <p className="luna-ov-system-line">
            <Dot tone={health.tone} />
            {health.enrolled === 0
              ? 'No tablet has reported yet'
              : health.silent > 0
                ? `${health.silent} of ${health.enrolled} ${health.enrolled === 1 ? 'tablet has' : 'tablets have'} not reported recently`
                : `${health.enrolled} ${health.enrolled === 1 ? 'tablet' : 'tablets'} reporting`}
          </p>
          {health.reportedWaiting > 0 && (
            <p className="luna-ov-system-line">
              <Dot tone="warn" />
              {health.reportedWaiting} {health.reportedWaiting === 1 ? 'item' : 'items'} reported
              waiting to sync
            </p>
          )}
          <p className="luna-ov-footnote">
            A tablet that is offline can still hold unsent work; LUNA only knows what each tablet
            last reported.
            {health.lastOperationAt
              ? ` Last server-confirmed operation ${relativeTime(health.lastOperationAt)}.`
              : ''}
            {age === 'STALE' ? ' This page may be out of date; refresh it.' : ''}
          </p>
          {health.devices.length > 0 && (
            <details className="luna-ov-details">
              <summary>Tablet details</summary>
              <ul>
                {health.devices.map((device) => (
                  <li key={device.deviceId}>
                    <span>{device.deviceLabel ?? 'Worker tablet'}</span>
                    <span>
                      {device.enrolled ? '' : 'not enrolled · '}
                      {device.observedAt
                        ? `last seen ${relativeTime(device.observedAt)}`
                        : 'never seen'}
                      {device.reportedPendingCount && device.reportedPendingCount !== '0'
                        ? ` · ${device.reportedPendingCount} waiting`
                        : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </Card>
  );
}

const activityIcons: Record<string, LucideIcon> = {
  sale: ShoppingCart,
  cash: Banknote,
  inventory: Boxes,
  purchase: Package,
  refund: RotateCcw,
  credit: CreditCardIcon,
  customer: UserRound,
  session: Store,
  catalogue: ClipboardList,
};

function ActivityCard({
  activity,
}: {
  readonly activity: ReturnType<typeof useOwnerRead<OwnerActivityFeedV2>>;
}) {
  return (
    <Card
      id="owner-activity"
      title="Recent activity"
      action={{ to: '/owner/activity', label: 'All activity' }}
      className="luna-ov-activity"
    >
      <CardState loading={activity.isLoading} failed={activity.isError} label="Activity" />
      {activity.data && activity.data.items.length === 0 && (
        <p className="luna-ov-empty">Nothing recorded yet.</p>
      )}
      {activity.data && activity.data.items.length > 0 && (
        <ol className="luna-ov-activity-list">
          {activity.data.items.slice(0, 6).map((event) => {
            const view = presentActivity(event);
            const Icon = activityIcons[event.sourceClass] ?? ReceiptText;
            const amount = view.amountCents ? formatOwnerMoney(view.amountCents) : null;
            return (
              <li key={event.eventId}>
                <span className="luna-ov-activity-icon" aria-hidden="true">
                  <Icon size={16} />
                </span>
                <div>
                  <Link to={event.detailRoute}>{view.title}</Link>
                  <p>
                    {event.actorRole === 'owner'
                      ? 'Owner'
                      : event.actorRole === 'worker'
                        ? 'Worker'
                        : 'Actor not recorded'}
                    {' · '}
                    <time dateTime={event.serverTime}>{relativeTime(event.serverTime)}</time>
                  </p>
                </div>
                {amount && <strong>{amount}</strong>}
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
