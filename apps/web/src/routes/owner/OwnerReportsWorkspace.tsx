import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import type {
  OwnerCashReportV5,
  OwnerCreditReportV1,
  OwnerProcurementReportV1,
  OwnerProfitabilityReportV1,
  OwnerRefundSettlementReportV1,
  OwnerSalesReportV1,
  OwnerStockReportV1,
} from '@avyl/sync-contracts';
import { getSupabaseClient } from '../../data/remote/client';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { OwnerPageTitle } from './OwnerPageTitle';
import { Money } from './OwnerMoney';
import { formatOwnerAverage, formatOwnerTime } from './owner-formatters';
import {
  InfoRow,
  MetricCard,
  MetricSkeleton,
  StatePanel,
  WorkspacePanel,
} from './owner-workspace-ui';
import { formatProfitabilityMargin, formatReportQuantity } from './report-presentation';
import {
  businessDateToday,
  describeReportPeriod,
  formatBusinessDate,
  isBusinessDate,
  lastIncludedDate,
  parseReportPeriodKind,
  REPORT_PERIOD_KINDS,
  reportPeriodBounds,
  type ReportPeriodKind,
} from './report-period';
import { useOwnerRead } from './use-owner-read';
import '../../styles/luna-owner-reports.css';

/*
 * Shop Reports: one workspace, seven sections. Each section is its own component and calls only
 * its own authoritative reader, so only the selected report loads. Figures, statuses and
 * reconciliation results come straight from the readers; nothing here recalculates them.
 */

const REPORT_SECTIONS = [
  {
    id: 'sales',
    label: 'Sales',
    intro: 'Sales, corrections, completed refunds, payment methods and product performance.',
  },
  {
    id: 'profitability',
    label: 'Profitability',
    intro: 'Physical product gross profit, cost coverage and inventory losses.',
  },
  {
    id: 'cash',
    label: 'Cash & Expenses',
    intro: 'Cash by session, custody and banking, expenses and the expense register.',
  },
  {
    id: 'refunds',
    label: 'Refunds',
    intro: 'How completed refunds were settled: cash, card and credit.',
  },
  {
    id: 'purchases',
    label: 'Purchases',
    intro: 'Purchases, recorded costs, payments and what was received.',
  },
  {
    id: 'credit',
    label: 'Credit',
    intro: 'Historical customer credit: issued, repaid, allocated and ageing.',
  },
  {
    id: 'stock',
    label: 'Stock',
    intro: 'Historical stock quantities: beginning, movement, ending and count variance.',
  },
] as const;
type ReportSectionId = (typeof REPORT_SECTIONS)[number]['id'];

/** Old in-page anchors keep working: /owner/reports#cash-report opens Cash & Expenses. */
const LEGACY_ANCHORS: Record<string, ReportSectionId> = {
  '#sales-report': 'sales',
  '#profitability-report': 'profitability',
  '#cash-report': 'cash',
  '#refund-settlement-report': 'refunds',
  '#procurement-report': 'purchases',
  '#credit-report': 'credit',
  '#stock-report': 'stock',
};

const PERIOD_LABELS: Record<ReportPeriodKind, string> = {
  DAY: 'Day',
  WEEK: 'Week',
  MONTH: 'Month',
};

function readClient() {
  const state = getSupabaseClient();
  if (state.kind !== 'ready') throw new Error('Owner information is unavailable.');
  return state.client;
}

type ReportParams = { readonly period: ReportPeriodKind; readonly anchorDate: string };

export type OwnerReportsWorkspaceProps = {
  /** The existing expense register (with its correction writer), given exact period bounds. */
  readonly renderExpenseRegister: (fromDate: string, toDateExclusive: string) => ReactNode;
  readonly expenseCategoryLabel: (category: string) => string;
};

export function OwnerReportsWorkspace({
  renderExpenseRegister,
  expenseCategoryLabel,
}: OwnerReportsWorkspaceProps) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const requestedView = params.get('view');
  const section = REPORT_SECTIONS.find((item) => item.id === requestedView) ?? REPORT_SECTIONS[0];
  const period = parseReportPeriodKind(params.get('period'));
  const requestedDate = params.get('date');
  const anchorDate = isBusinessDate(requestedDate) ? requestedDate : businessDateToday();

  useEffect(() => {
    const legacy = LEGACY_ANCHORS[location.hash];
    if (!legacy || params.get('view')) return;
    const next = new URLSearchParams(params);
    next.set('view', legacy);
    navigate({ pathname: location.pathname, search: `?${next.toString()}` }, { replace: true });
  }, [location.hash, location.pathname, navigate, params]);

  const searchFor = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) next.set(key, value);
    return `?${next.toString()}`;
  };
  const setPeriod = (changes: { period?: ReportPeriodKind; date?: string }) => {
    const next = new URLSearchParams(params);
    next.set('view', section.id);
    next.set('period', changes.period ?? period);
    next.set('date', changes.date ?? anchorDate);
    setParams(next, { preventScrollReset: true });
  };
  const report: ReportParams = { period, anchorDate };

  return (
    <div className="owner-page luna-fp luna-reports">
      <OwnerPageTitle>Shop Reports</OwnerPageTitle>
      <p className="luna-ws-intro">
        Explore detailed sales, cash, stock, purchasing and credit records.
      </p>
      <ReportingPeriodPanel
        period={period}
        anchorDate={anchorDate}
        onPeriod={(next) => setPeriod({ period: next })}
        onDate={(date) => setPeriod({ date })}
      />
      <nav className="luna-cc-tabs luna-reports-tabs" aria-label="Report sections">
        <ul>
          {REPORT_SECTIONS.map((item) => (
            <li key={item.id}>
              <Link
                to={{ pathname: '/owner/reports', search: searchFor({ view: item.id }) }}
                className="luna-cc-tab"
                aria-current={item.id === section.id ? 'page' : undefined}
                preventScrollReset
              >
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <p className="luna-ws-intro luna-reports-section-intro">{section.intro}</p>
      <div className="luna-reports-section" data-section={section.id}>
        {section.id === 'sales' && <SalesReport {...report} />}
        {section.id === 'profitability' && <ProfitabilityReport {...report} />}
        {section.id === 'cash' && (
          <CashReport
            {...report}
            renderExpenseRegister={renderExpenseRegister}
            expenseCategoryLabel={expenseCategoryLabel}
          />
        )}
        {section.id === 'refunds' && <RefundsReport {...report} />}
        {section.id === 'purchases' && <PurchasesReport {...report} />}
        {section.id === 'credit' && <CreditReport {...report} />}
        {section.id === 'stock' && <StockReport {...report} />}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ period */

function ReportingPeriodPanel({
  period,
  anchorDate,
  onPeriod,
  onDate,
}: {
  period: ReportPeriodKind;
  anchorDate: string;
  onPeriod: (period: ReportPeriodKind) => void;
  onDate: (date: string) => void;
}) {
  // The Owner's choice shows at once; the URL (and so the reports) follows as a router transition.
  // A choice or draft only applies while the reported value is still the one it was made from.
  const [choice, setChoice] = useState<{ from: ReportPeriodKind; to: ReportPeriodKind } | null>(
    null,
  );
  const [draft, setDraft] = useState<{ from: string; value: string } | null>(null);
  const shownPeriod = choice?.from === period ? choice.to : period;
  const shownDate = draft?.from === anchorDate ? draft.value : anchorDate;
  const dateError =
    shownDate !== anchorDate && !isBusinessDate(shownDate)
      ? 'Enter a full date, for example 2026-11-15.'
      : null;
  const bounds = reportPeriodBounds(period, anchorDate);
  return (
    <section
      className="owner-card luna-panel luna-fp-head luna-reports-period"
      aria-labelledby="reports-period-title"
    >
      <h2 id="reports-period-title" className="sr-only">
        Reporting period
      </h2>
      <div className="luna-reports-period-controls">
        <fieldset className="luna-fp-presets">
          <legend>Period</legend>
          {REPORT_PERIOD_KINDS.map((kind) => (
            <label key={kind} className="luna-fp-preset">
              <input
                type="radio"
                name="reports-period"
                value={kind}
                checked={shownPeriod === kind}
                onChange={() => {
                  setChoice({ from: period, to: kind });
                  onPeriod(kind);
                }}
              />
              <span>{PERIOD_LABELS[kind]}</span>
            </label>
          ))}
        </fieldset>
        <div className="luna-fp-field luna-reports-date">
          <label htmlFor="reports-date">Date in period</label>
          <input
            id="reports-date"
            type="date"
            value={shownDate}
            aria-invalid={dateError ? 'true' : undefined}
            aria-describedby={dateError ? 'reports-date-error' : undefined}
            onChange={(event) => {
              const value = event.target.value;
              setDraft({ from: anchorDate, value });
              if (isBusinessDate(value)) onDate(value);
            }}
          />
          {dateError && (
            <p id="reports-date-error" className="luna-fp-field-error" role="alert">
              {dateError}
            </p>
          )}
        </div>
      </div>
      <div className="luna-fp-context">
        <p className="luna-fp-period" aria-live="polite">
          <span className="luna-fp-period-label">Reporting period </span>
          {describeReportPeriod(period, anchorDate)}
        </p>
        <p className="luna-fp-hint">
          {period === 'DAY'
            ? `Business date ${bounds.from}.`
            : `Business dates ${bounds.from} to ${lastIncludedDate(bounds.toExclusive)}.`}{' '}
          Dates follow the shop’s timezone; weeks start on Monday. A session counts toward the
          business date it opened on. Each report is read separately and shows its own time.
        </p>
      </div>
    </section>
  );
}

/* ------------------------------------------------------- shared report frame */

type ReportRead<T> = {
  readonly data: T | undefined;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly isFetching?: boolean;
  readonly fetchStatus?: string;
  readonly refresh: () => unknown;
};
type ReportEnvelope = {
  readonly asOf: string;
  readonly status: string;
  readonly quality: string;
  readonly period: {
    readonly from: string;
    readonly toExclusive: string;
    readonly status: string;
    readonly sessionCount: number;
  };
};

const QUALITY_COPY: Record<
  string,
  { state: 'CONFIRMED' | 'INCOMPLETE' | 'UNAVAILABLE'; label: string }
> = {
  GOOD: { state: 'CONFIRMED', label: 'Complete' },
  PASS: { state: 'CONFIRMED', label: 'Reconciled' },
  INCOMPLETE: { state: 'INCOMPLETE', label: 'Incomplete' },
  UNKNOWN: { state: 'INCOMPLETE', label: 'Quality unknown' },
  UNAVAILABLE: { state: 'INCOMPLETE', label: 'Quality unknown' },
  NEEDS_ATTENTION: { state: 'UNAVAILABLE', label: 'Needs attention' },
  MISMATCH: { state: 'UNAVAILABLE', label: 'Needs attention' },
};
const PERIOD_STATUS_COPY: Record<string, string> = {
  IN_PROGRESS: 'Period in progress',
  CLOSED: 'Closed period',
  NO_SESSIONS_IN_PERIOD: 'No trading sessions',
};

function Badge({ state, children }: { state: string; children: ReactNode }) {
  return (
    <span className="luna-fp-badge" data-state={state}>
      {children}
    </span>
  );
}

function CheckResult({ value }: { value: string | null | undefined }) {
  if (value === 'PASS') return <Badge state="CONFIRMED">Pass</Badge>;
  if (value === 'MISMATCH') return <Badge state="UNAVAILABLE">Mismatch</Badge>;
  if (value === 'NOT_APPLICABLE') return <Badge state="NEUTRAL">Not applicable</Badge>;
  return <Badge state="INCOMPLETE">{value === 'UNKNOWN' ? 'Unknown' : 'Unavailable'}</Badge>;
}

/** Money that is never shown as R0.00 when the reader withheld or did not know it. */
function Amount({
  cents,
  missing = 'Unavailable',
}: {
  cents: string | null | undefined;
  missing?: string;
}) {
  if (cents == null)
    return (
      <span className="luna-fp-value" data-state="UNAVAILABLE">
        {missing}
      </span>
    );
  return (
    <span className="luna-fp-value">
      <Money cents={cents} />
    </span>
  );
}

function shortRef(id: string) {
  return id.slice(0, 8);
}

function ReportFrame<T extends ReportEnvelope>({
  name,
  read,
  cards = 4,
  showWithoutSessions = false,
  noSessionsCopy,
  children,
}: {
  name: string;
  read: ReportRead<T>;
  cards?: number;
  showWithoutSessions?: boolean;
  noSessionsCopy?: string;
  children: (report: T) => ReactNode;
}) {
  const retry = (
    <button type="button" className="luna-fp-button" onClick={() => void read.refresh()}>
      <RefreshCw aria-hidden="true" /> Try again
    </button>
  );
  const report = read.data;
  if (!report) {
    if (read.isError)
      return (
        <StatePanel kind="failure" title={`${name} report couldn’t be loaded`} action={retry}>
          <p>
            LUNA couldn’t load this report. This does not mean there was no activity. Try again, or
            choose another period.
          </p>
        </StatePanel>
      );
    if (read.fetchStatus === 'paused')
      return (
        <StatePanel kind="offline" title="You are offline">
          <p>Reports are read online. Connect to load the {name.toLowerCase()} report.</p>
        </StatePanel>
      );
    return <MetricSkeleton count={cards} label={`Loading the ${name.toLowerCase()} report`} />;
  }
  const quality = QUALITY_COPY[report.quality] ?? { state: 'INCOMPLETE', label: report.quality };
  const noSessions = report.status === 'NO_SESSIONS_IN_PERIOD';
  return (
    <>
      <div className="owner-card luna-panel luna-reports-status">
        <div className="luna-reports-status-badges">
          <Badge state={noSessions ? 'NEUTRAL' : quality.state}>
            {noSessions ? 'No sessions' : quality.label}
          </Badge>
          <span className="luna-fp-chip">
            {PERIOD_STATUS_COPY[report.period.status] ?? report.period.status}
          </span>
          {!noSessions && (
            <span className="luna-reports-sessions">
              {report.period.sessionCount === 1
                ? '1 session'
                : `${report.period.sessionCount} sessions`}
            </span>
          )}
        </div>
        <p className="luna-reports-asof" role="status">
          {read.isFetching ? 'Refreshing… ' : ''}
          {name} report as of {formatOwnerTime(report.asOf)}
        </p>
        <button
          type="button"
          className="luna-fp-link-button luna-reports-refresh"
          onClick={() => void read.refresh()}
          disabled={read.isFetching}
        >
          Refresh
        </button>
      </div>
      {read.isError && (
        <div className="owner-card luna-panel luna-fp-banner" data-status="INCOMPLETE" role="alert">
          <p className="luna-fp-banner-title">The latest update did not load</p>
          <p className="luna-fp-muted">
            Showing the report from {formatOwnerTime(report.asOf)}. It may be out of date.
          </p>
          <div className="luna-fp-actions">{retry}</div>
        </div>
      )}
      {!noSessions && report.quality === 'NEEDS_ATTENTION' && (
        <QualityBanner status="NEEDS_ATTENTION" title="Reconciliation needs attention">
          Conflicting records were found. Check the integrity details below before relying on these
          totals.
        </QualityBanner>
      )}
      {!noSessions && report.quality === 'INCOMPLETE' && (
        <QualityBanner status="INCOMPLETE" title="Totals may change">
          {report.period.status === 'IN_PROGRESS'
            ? 'This period is still in progress, so these totals are so far only.'
            : 'Some source information for this period is incomplete.'}
        </QualityBanner>
      )}
      {!noSessions && report.quality === 'UNKNOWN' && (
        <QualityBanner status="INCOMPLETE" title="Report quality is unknown">
          Some required source information is unavailable, so these figures can’t be confirmed.
        </QualityBanner>
      )}
      {noSessions && (
        <StatePanel kind="empty" title="No trading sessions in this period">
          <p>
            {noSessionsCopy ??
              `No shop sessions opened between ${formatBusinessDate(report.period.from)} and ${formatBusinessDate(lastIncludedDate(report.period.toExclusive))}, so there is nothing to report. This is a confirmed result, not a failed read.`}
          </p>
        </StatePanel>
      )}
      {(!noSessions || showWithoutSessions) && children(report)}
    </>
  );
}

function QualityBanner({
  status,
  title,
  children,
}: {
  status: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div
      className="owner-card luna-panel luna-fp-banner"
      data-status={status}
      role={status === 'NEEDS_ATTENTION' ? 'alert' : 'status'}
    >
      <p className="luna-fp-banner-title">{title}</p>
      <p className="luna-fp-muted">{children}</p>
    </div>
  );
}

function Related({ children }: { children: ReactNode }) {
  return (
    <nav className="luna-reports-related" aria-label="Related pages">
      <span className="luna-fp-muted">Related:</span> {children}
    </nav>
  );
}

function ConfirmedZero({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="owner-card luna-panel luna-fp-banner" data-status="OK" role="status">
      <p className="luna-fp-banner-title">{title}</p>
      <p className="luna-fp-muted">{children}</p>
    </div>
  );
}

/* --------------------------------------------------------------------- sales */

function useProductNames() {
  // Display names only; the Sales reader identifies products by ID.
  return useOwnerRead('reports-product-names-v1', null, async (shop) => {
    const response = await readClient()
      .from('shop_catalogue_current')
      .select('product_id,name')
      .eq('shop_id', shop);
    if (response.error) throw response.error;
    const names: Record<string, string> = {};
    for (const row of response.data ?? [])
      if (row.product_id && row.name) names[row.product_id] = row.name;
    return { asOf: new Date().toISOString(), names };
  });
}

function SalesReport({ period, anchorDate }: ReportParams) {
  const read = useOwnerRead('reports-sales-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.salesReportV1(readClient(), shop, period, anchorDate),
  );
  const names = useProductNames().data?.names ?? {};
  const [ranking, setRanking] = useState<'quantity' | 'value'>('quantity');
  return (
    <ReportFrame name="Sales" read={read}>
      {(report: OwnerSalesReportV1) => {
        const m = report.metrics;
        if (!m) return null;
        const products = ranking === 'quantity' ? m.productsByQuantity : m.productsByValue;
        return (
          <>
            {m.originalSaleTransactions === 0 && (
              <ConfirmedZero title="No sales recorded">
                The shop traded in this period but recorded no sales. The R0.00 figures are
                confirmed.
              </ConfirmedZero>
            )}
            <div className="luna-fp-metrics">
              <MetricCard
                id="sales-net"
                label="Net completed sales"
                value={<Money cents={m.netCompletedSalesCents} />}
                definition="Original sales, plus signed corrections, less completed refunds."
              />
              <MetricCard
                id="sales-original"
                label="Original sales"
                value={<Money cents={m.originalGrossCents} />}
                definition="Sales as first recorded, before corrections and refunds."
              />
              <MetricCard
                id="sales-transactions"
                label="Sales transactions"
                value={m.originalSaleTransactions}
                definition={`${m.refundedTransactions} with a completed refund.`}
              />
              <MetricCard
                id="sales-basket"
                label="Net basket"
                value={
                  m.netBasketDenominator === 0
                    ? 'No sales'
                    : (formatOwnerAverage(m.netBasketNumeratorCents, m.netBasketDenominator) ??
                      'Unavailable')
                }
                definition="Net completed sales per original sale."
              />
            </div>
            <div className="luna-fp-breakdown">
              <WorkspacePanel
                id="sales-adjustments"
                title="Sales adjustments"
                description="How original sales became net completed sales."
              >
                <dl className="luna-fp-list">
                  <InfoRow label="Original sales">
                    <Amount cents={m.originalGrossCents} />
                  </InfoRow>
                  <InfoRow label="Signed corrections">
                    <Amount cents={m.signedCorrectionEffectsCents} />
                  </InfoRow>
                  <InfoRow
                    label="Completed refunds"
                    note="Only completed refunds are deducted; pending refunds are not."
                  >
                    <Amount cents={m.completedRefundPrincipalCents} />
                  </InfoRow>
                  <InfoRow label="Net completed sales" emphasis>
                    <Amount cents={m.netCompletedSalesCents} />
                  </InfoRow>
                </dl>
              </WorkspacePanel>
              <WorkspacePanel
                id="sales-payments"
                title="Payment breakdown"
                description="Net effect of sales, corrections and refunds on each payment method."
              >
                <dl className="luna-fp-list">
                  <InfoRow label="Cash">
                    <Amount cents={m.cashTenderEffectCents} />
                  </InfoRow>
                  <InfoRow label="Card">
                    <Amount cents={m.cardTenderEffectCents} />
                  </InfoRow>
                  <InfoRow
                    label="Credit"
                    note="Sales paid on credit. Credit is a way of paying, not extra revenue."
                  >
                    <Amount cents={m.creditTenderEffectCents} />
                  </InfoRow>
                  <InfoRow
                    label="Legacy unallocated"
                    note="Older payments recorded without a payment method."
                  >
                    <Amount cents={m.legacyUnallocatedCents} />
                  </InfoRow>
                </dl>
              </WorkspacePanel>
            </div>
            <WorkspacePanel
              id="sales-products"
              title="Product performance"
              description="Net of corrections and completed refunds. Quantities stay in each product’s own unit."
              actions={
                <fieldset
                  className="luna-fp-presets luna-reports-toggle"
                  aria-label="Rank products by"
                >
                  {(['quantity', 'value'] as const).map((option) => (
                    <label key={option} className="luna-fp-preset">
                      <input
                        type="radio"
                        name="sales-ranking"
                        value={option}
                        checked={ranking === option}
                        onChange={() => setRanking(option)}
                      />
                      <span>{option === 'quantity' ? 'Top by quantity' : 'Top by value'}</span>
                    </label>
                  ))}
                </fieldset>
              }
            >
              {m.productsTruncated && (
                <p className="luna-fp-muted" role="status">
                  Showing the top 20 products.
                </p>
              )}
              {products.length === 0 ? (
                <p className="luna-fp-muted">No net product sales were recorded in this period.</p>
              ) : (
                <div className="luna-fp-table-wrap">
                  <table className="luna-fp-table luna-ws-table">
                    <caption className="sr-only">
                      Top products by net {ranking === 'quantity' ? 'quantity' : 'value'}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Product</th>
                        <th scope="col" className="luna-ws-num">
                          Net quantity
                        </th>
                        <th scope="col" className="luna-ws-num">
                          Net value
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {products.map((product) => (
                        <tr key={`${product.productId}:${product.unitCode}`}>
                          <th scope="row">
                            {names[product.productId] ?? `Product ${shortRef(product.productId)}`}
                          </th>
                          <td className="luna-ws-num" data-label="Net quantity">
                            {formatReportQuantity(product.netQuantity, product.unitCode)}
                          </td>
                          <td className="luna-ws-num" data-label="Net value">
                            <Money cents={product.netValueCents} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </WorkspacePanel>
            <WorkspacePanel
              id="sales-integrity"
              title="Integrity and limitations"
              description="Reconciliation checks and operations that are not yet included in the totals."
            >
              <dl className="luna-fp-list">
                <InfoRow
                  label="Payment allocation (R1)"
                  note="Every sale’s payments add up to its value."
                >
                  <CheckResult value={report.reconciliation?.R1} />
                </InfoRow>
                <InfoRow
                  label="Refund consequences (R7)"
                  note="Completed refund principal equals its payout and credit-reduction evidence, which stay separate."
                >
                  <CheckResult value={report.reconciliation?.R7} />
                </InfoRow>
                <InfoRow
                  label="Possible effects not included"
                  note="Operations in this period’s sessions that were not accepted, so they are not in the totals."
                >
                  <span className="luna-fp-value">{m.possibleEffects.count}</span>
                </InfoRow>
              </dl>
              {report.reconciliation && (
                <details className="luna-fp-details">
                  <summary>Reconciliation detail</summary>
                  <dl className="luna-fp-list luna-fp-list-compact">
                    <InfoRow label="Line original gross">
                      <Amount cents={report.reconciliation.lineOriginalGrossCents} />
                    </InfoRow>
                    <InfoRow label="Line correction effects">
                      <Amount cents={report.reconciliation.lineCorrectionEffectsCents} />
                    </InfoRow>
                    <InfoRow label="Original tenders">
                      <Amount cents={report.reconciliation.originalTenderCents} />
                    </InfoRow>
                    <InfoRow label="Signed amendment tender effects">
                      <Amount cents={report.reconciliation.signedAmendmentTenderEffectsCents} />
                    </InfoRow>
                    <InfoRow label="Legacy remainder">
                      <Amount cents={report.reconciliation.legacyRemainderCents} />
                    </InfoRow>
                    <InfoRow label="R7 completed refund principal">
                      <Amount cents={report.reconciliation.R7CompletedRefundPrincipalCents} />
                    </InfoRow>
                    <InfoRow label="R7 payout evidence">
                      <Amount cents={report.reconciliation.R7PayoutEvidenceCents} />
                    </InfoRow>
                    <InfoRow label="R7 credit reduction">
                      <Amount cents={report.reconciliation.R7CreditReductionCents} />
                    </InfoRow>
                  </dl>
                </details>
              )}
              {m.possibleEffects.count > 0 && (
                <details className="luna-fp-details">
                  <summary>
                    {m.possibleEffects.count} operation{m.possibleEffects.count === 1 ? '' : 's'}{' '}
                    not included in totals
                  </summary>
                  {m.possibleEffects.byCategoryRisk.length > 0 && (
                    <ul className="luna-fp-limitations">
                      {m.possibleEffects.byCategoryRisk.map((effect) => (
                        <li key={`${effect.operationCategory}:${effect.effectRisk}`}>
                          {effect.operationCategory} · {effect.effectRisk} · {effect.operationCount}{' '}
                          operations · {effect.knownAmountCount} with a recorded request amount
                        </li>
                      ))}
                    </ul>
                  )}
                  {m.possibleEffects.truncated && (
                    <p className="luna-fp-muted" role="status">
                      More than 100 possible effects; showing the first 100.
                    </p>
                  )}
                  <ul className="luna-fp-limitations">
                    {m.possibleEffects.operations.map((effect) => (
                      <li key={effect.operationId}>
                        {effect.operationCategory} · {effect.state} · {effect.effectRisk} ·{' '}
                        {effect.knownAmountCents === null ? (
                          'Amount unknown'
                        ) : (
                          <Money cents={effect.knownAmountCents} />
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <Related>
                <Link to="/owner/sales">Shop Sales</Link> ·{' '}
                <Link to="/owner/activity">Activity</Link>
                {m.possibleEffects.count > 0 && (
                  <>
                    {' '}
                    · <Link to="/owner/attention">Attention</Link>
                  </>
                )}
              </Related>
            </WorkspacePanel>
          </>
        );
      }}
    </ReportFrame>
  );
}

/* ------------------------------------------------------------- profitability */

const COST_AVAILABILITY_COPY: Record<string, string> = {
  AVAILABLE: 'Available',
  PARTIAL_COST_COVERAGE: 'Partial cost coverage',
  NOT_ACTIVATED: 'Costing not activated',
  INTEGRITY_ERROR: 'Integrity error',
  MARGIN_UNDEFINED_ZERO_SALES: 'Margin undefined',
  MARGIN_UNDEFINED_NEGATIVE_SALES: 'Margin undefined',
};
const LOSS_STATUS_COPY: Record<string, string> = {
  AVAILABLE: 'Available',
  PARTIAL: 'Partial',
  UNKNOWN: 'Unknown',
  NOT_ACTIVATED: 'Costing not activated',
  INTEGRITY_ERROR: 'Integrity error',
};

function ProfitabilityReport({ period, anchorDate }: ReportParams) {
  const read = useOwnerRead('reports-profitability-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.profitabilityReportV1(readClient(), shop, period, anchorDate),
  );
  return (
    <ReportFrame name="Profitability" read={read}>
      {(report: OwnerProfitabilityReportV1) => {
        const cost = report.cost;
        const withheld = 'Withheld';
        return (
          <>
            <div className="luna-fp-metrics">
              <MetricCard
                id="profit-sales"
                label="Physical net sales"
                value={<Amount cents={report.revenue?.physicalNetSalesCents} />}
                definition="Digital services are excluded from product profit."
              />
              <MetricCard
                id="profit-cogs"
                label="Physical COGS"
                value={<Amount cents={cost?.physicalCogsCents} missing={withheld} />}
                definition="Recorded acquisition cost of the products sold."
              />
              <MetricCard
                id="profit-gross"
                label="Physical product gross profit"
                value={
                  <Amount
                    cents={report.grossProfit?.physicalProductGrossProfitCents}
                    missing={withheld}
                  />
                }
                definition="Gross profit, not net profit: expenses are not deducted."
              />
              <MetricCard
                id="profit-margin"
                label="Physical gross margin"
                value={formatProfitabilityMargin(report)}
                definition="Gross profit as a share of physical net sales."
              />
            </div>
            {cost &&
              cost.availability !== 'AVAILABLE' &&
              !cost.availability.startsWith('MARGIN') && (
                <QualityBanner status="INCOMPLETE" title="Gross profit is withheld">
                  {cost.availability === 'NOT_ACTIVATED'
                    ? 'Stock costing is not activated, so cost of goods sold is not known.'
                    : cost.availability === 'INTEGRITY_ERROR'
                      ? 'Cost records failed an integrity check, so cost of goods sold is not shown.'
                      : 'Some sold items have no recorded cost. LUNA does not estimate unknown costs or treat them as R0.00.'}
                </QualityBanner>
              )}
            <div className="luna-fp-breakdown">
              <WorkspacePanel id="profit-revenue" title="Physical and digital sales">
                <dl className="luna-fp-list">
                  <InfoRow label="Physical net sales">
                    <Amount cents={report.revenue?.physicalNetSalesCents} />
                  </InfoRow>
                  <InfoRow
                    label="Digital net sales"
                    note="Digital commissions and costs are not recorded, so digital sales are not in product profit."
                  >
                    <Amount cents={report.revenue?.digitalNetSalesCents} />
                  </InfoRow>
                  <InfoRow label="Net completed sales" emphasis>
                    <Amount cents={report.revenue?.netCompletedSalesCents} />
                  </InfoRow>
                </dl>
              </WorkspacePanel>
              <WorkspacePanel
                id="profit-cost"
                title="Cost coverage"
                description="Costs use the bounded weighted-average method (luna.wac.bounded.v1)."
              >
                <dl className="luna-fp-list">
                  <InfoRow label="Coverage">
                    <span className="luna-fp-value">
                      {cost
                        ? (COST_AVAILABILITY_COPY[cost.availability] ?? cost.availability)
                        : 'Unknown'}
                    </span>
                  </InfoRow>
                  <InfoRow label="Movement events covered">
                    <span className="luna-fp-value">
                      {cost ? `${cost.coveredEventCount} of ${cost.requiredEventCount}` : 'Unknown'}
                    </span>
                  </InfoRow>
                  <InfoRow label="Events with missing or unknown cost">
                    <span className="luna-fp-value">{cost?.missingEventCount ?? 'Unknown'}</span>
                  </InfoRow>
                  <InfoRow
                    label="Refund restorations without a COGS reversal"
                    note="The original acquisition cost may remain unknown."
                  >
                    <span className="luna-fp-value">
                      {cost?.noCogsReversalPostedCount ?? 'Unknown'}
                    </span>
                  </InfoRow>
                  <InfoRow label="Physical COGS" emphasis>
                    <Amount cents={cost?.physicalCogsCents} missing={withheld} />
                  </InfoRow>
                </dl>
                {cost && cost.missingReasons.length > 0 && (
                  <details className="luna-fp-details">
                    <summary>Why some costs are missing</summary>
                    <ul className="luna-fp-limitations">
                      {cost.missingReasons.map((item) => (
                        <li key={item.reason}>
                          {item.reason.replaceAll('_', ' ').toLowerCase()} · {item.eventCount} event
                          {item.eventCount === 1 ? '' : 's'}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </WorkspacePanel>
              <WorkspacePanel
                id="profit-losses"
                title="Inventory losses"
                description="Shown separately from cost of goods sold."
              >
                <dl className="luna-fp-list">
                  <InfoRow label="Status">
                    <span className="luna-fp-value">
                      {report.inventoryLosses
                        ? (LOSS_STATUS_COPY[report.inventoryLosses.status] ??
                          report.inventoryLosses.status)
                        : 'Unknown'}
                    </span>
                  </InfoRow>
                  <InfoRow label="Write-offs">
                    <Amount cents={report.inventoryLosses?.writeOffCents} missing="Unknown" />
                  </InfoRow>
                  <InfoRow label="Negative stock adjustments">
                    <Amount
                      cents={report.inventoryLosses?.negativeAdjustmentCents}
                      missing="Unknown"
                    />
                  </InfoRow>
                  <InfoRow label="Conversion losses">
                    <Amount cents={report.inventoryLosses?.conversionLossCents} missing="Unknown" />
                  </InfoRow>
                  <InfoRow label="Loss events with unknown cost">
                    <span className="luna-fp-value">
                      {report.inventoryLosses?.unknownLossCount ?? 'Unknown'}
                    </span>
                  </InfoRow>
                </dl>
              </WorkspacePanel>
              <WorkspacePanel id="profit-checks" title="Reconciliation and limitations">
                <dl className="luna-fp-list">
                  {Object.entries(report.reconciliation ?? {}).map(([check, result]) => (
                    <InfoRow key={check} label={check}>
                      <CheckResult value={result} />
                    </InfoRow>
                  ))}
                </dl>
                {report.limitations.length > 0 && (
                  <ul className="luna-fp-limitations">
                    {report.limitations.map((limitation) => (
                      <li key={limitation}>{limitation}</li>
                    ))}
                  </ul>
                )}
                <Related>
                  <Link to="/owner/stock?view=costing">Stock costing</Link> ·{' '}
                  <Link to="/owner?view=performance">Financial Performance</Link>
                </Related>
              </WorkspacePanel>
            </div>
          </>
        );
      }}
    </ReportFrame>
  );
}

/* ------------------------------------------------------------- cash/expenses */

function CashReport({
  period,
  anchorDate,
  renderExpenseRegister,
  expenseCategoryLabel,
}: ReportParams & OwnerReportsWorkspaceProps) {
  const read = useOwnerRead('reports-cash-v5', { period, anchorDate }, (shop) =>
    ownerDashboardReads.cashReportV5(readClient(), shop, period, anchorDate),
  );
  // Exact bounds from the authoritative period rules, so the register never narrows to one day
  // when the cash report is loading or failed.
  const bounds = reportPeriodBounds(period, anchorDate);
  return (
    <>
      <ReportFrame
        name="Cash"
        read={read}
        showWithoutSessions
        noSessionsCopy="No shop sessions opened in this period. Off-session expenses and cash custody below can still apply."
      >
        {(report: OwnerCashReportV5) => {
          const activity = report.financialActivity;
          const corrections = activity.expenseCorrectionActivity;
          const totals = report.metrics?.totals;
          return (
            <>
              {totals && (
                <div className="luna-fp-metrics">
                  <MetricCard
                    id="cash-expenses"
                    label="Operating expenses"
                    value={<Money cents={totals.operatingExpenseCents} />}
                    definition="In-session expenses in this period."
                  />
                  <MetricCard
                    id="cash-till-expenses"
                    label="Paid from the till"
                    value={<Money cents={totals.tillCashExpenseCents} />}
                    definition="Expenses paid with till cash."
                  />
                  <MetricCard
                    id="cash-deposits"
                    label="Actual deposits"
                    value={<Money cents={totals.depositActualCents} />}
                    definition="Cash deposits recorded from sessions."
                  />
                  <MetricCard
                    id="cash-deposit-variance"
                    label="Deposit variance"
                    value={<Money cents={totals.depositVarianceCents} />}
                    definition="Actual minus expected deposits."
                  />
                </div>
              )}
              {report.metrics && (
                <WorkspacePanel
                  id="cash-overview"
                  title="Cash overview"
                  description={
                    report.quality === 'UNKNOWN'
                      ? 'The opening cash basis is unavailable for one or more sessions.'
                      : 'From recorded session cash movements, counts and deposits.'
                  }
                >
                  <dl className="luna-fp-list">
                    <InfoRow label="Operating expenses">
                      <Amount cents={report.metrics.totals.operatingExpenseCents} />
                    </InfoRow>
                    <InfoRow label="Till cash expenses">
                      <Amount cents={report.metrics.totals.tillCashExpenseCents} />
                    </InfoRow>
                    <InfoRow label="Non-till expenses">
                      <Amount cents={report.metrics.totals.nonTillExpenseCents} />
                    </InfoRow>
                    <InfoRow label="Expected deposits">
                      <Amount cents={report.metrics.totals.depositExpectedCents} />
                    </InfoRow>
                    <InfoRow label="Actual deposits">
                      <Amount cents={report.metrics.totals.depositActualCents} />
                    </InfoRow>
                    <InfoRow label="Deposit variance" emphasis>
                      <Amount cents={report.metrics.totals.depositVarianceCents} />
                    </InfoRow>
                    <InfoRow label="Cash movement reconciliation (R2)">
                      <CheckResult value={report.reconciliation?.R2} />
                    </InfoRow>
                  </dl>
                </WorkspacePanel>
              )}
              {report.metrics && (
                <WorkspacePanel
                  id="cash-sessions"
                  title="Cash by session"
                  description="Missing counts stay unavailable; they are never shown as R0.00."
                >
                  <div className="luna-fp-table-wrap">
                    <table className="luna-fp-table luna-ws-table">
                      <caption className="sr-only">
                        Cash and stock-count variance by shop session
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col">Business date</th>
                          <th scope="col" className="luna-ws-num">
                            Opening
                          </th>
                          <th scope="col" className="luna-ws-num">
                            Expected close
                          </th>
                          <th scope="col" className="luna-ws-num">
                            Counted
                          </th>
                          <th scope="col" className="luna-ws-num">
                            Variance
                          </th>
                          <th scope="col">Stock count variance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.metrics.sessions.map((session) => (
                          <tr key={session.sessionId}>
                            <th scope="row">{formatBusinessDate(session.businessDate)}</th>
                            <td className="luna-ws-num" data-label="Opening">
                              {session.openingBasisKnown ? (
                                <Money cents={session.openingCashCents ?? null} />
                              ) : (
                                `Unknown (${session.openingBasisSource?.replaceAll('_', ' ') ?? 'not recorded'})`
                              )}
                            </td>
                            <td className="luna-ws-num" data-label="Expected close">
                              {session.expectedClosingCashCents === null ? (
                                'Unavailable'
                              ) : (
                                <Money cents={session.expectedClosingCashCents} />
                              )}
                            </td>
                            <td className="luna-ws-num" data-label="Counted">
                              {session.countedCashCents === null ? (
                                'Not recorded'
                              ) : (
                                <Money cents={session.countedCashCents} />
                              )}
                            </td>
                            <td className="luna-ws-num" data-label="Variance">
                              {session.cashVarianceCents === null ? (
                                'Not recorded'
                              ) : (
                                <Money cents={session.cashVarianceCents} />
                              )}
                            </td>
                            <td data-label="Stock count variance">
                              {session.stockCountValidity === 'invalidated'
                                ? 'Count invalidated'
                                : session.stockCountVarianceByUnit === null
                                  ? 'Not recorded'
                                  : session.stockCountVarianceByUnit.length === 0
                                    ? 'No variance'
                                    : session.stockCountVarianceByUnit
                                        .map((variance) =>
                                          formatReportQuantity(
                                            variance.absoluteVarianceQuantity,
                                            variance.unitCode,
                                          ),
                                        )
                                        .join(' · ')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </WorkspacePanel>
              )}
              <div className="luna-fp-breakdown">
                <WorkspacePanel
                  id="cash-custody"
                  title="Cash custody and banking"
                  description="Cash taken from the till for banking, and what was reported and reviewed."
                >
                  <dl className="luna-fp-list" aria-label="Bank deposit custody totals">
                    <InfoRow label="Removed from till at handover">
                      <Amount cents={report.custody.cashRemovedFromTillCents} />
                    </InfoRow>
                    <InfoRow label="Delivery reported by custodian">
                      <Amount cents={report.custody.bankDeliveryReportedCents} />
                    </InfoRow>
                    <InfoRow label="Evidence reviewed by Owner">
                      <Amount cents={report.custody.ownerReviewedCents} />
                    </InfoRow>
                    <InfoRow
                      label="Bank settlement confirmed"
                      note="LUNA records custody and evidence; it does not confirm bank settlement."
                    >
                      <span className="luna-fp-value" data-state="UNAVAILABLE">
                        Not confirmed
                      </span>
                    </InfoRow>
                  </dl>
                </WorkspacePanel>
                <WorkspacePanel
                  id="cash-expenses-panel"
                  title="Expenses"
                  description={
                    activity.status === 'NO_FINANCIAL_ACTIVITY'
                      ? 'No financial activity was recorded in this period.'
                      : activity.status === 'NO_SESSIONS'
                        ? `${activity.offSessionExpenseCount} off-session operating expense(s) recorded; there were no trading sessions.`
                        : 'Operating expenses, including Owner expenses recorded outside sessions.'
                  }
                >
                  <dl className="luna-fp-list">
                    <InfoRow label="Off-session operating expenses">
                      <Amount cents={activity.offSessionOperatingExpenseCents} />
                    </InfoRow>
                    <InfoRow label="Original operating expenses">
                      <Amount cents={corrections.originalGrossExpenseCents} />
                    </InfoRow>
                    <InfoRow
                      label="Signed bookkeeping adjustments"
                      note={`${corrections.correctionCount} correction${corrections.correctionCount === 1 ? '' : 's'} in this period.`}
                    >
                      <Amount cents={corrections.periodAdjustmentCents} />
                    </InfoRow>
                    <InfoRow label="Net adjusted expense effect" emphasis>
                      <Amount cents={corrections.adjustedOperatingExpenseCents} />
                    </InfoRow>
                  </dl>
                  <p className="luna-fp-note">
                    These adjustments do not represent money received. A bookkeeping correction
                    changes the recorded expense, not the cash in the shop.
                  </p>
                  {corrections.categoryDeltas.length > 0 && (
                    <details className="luna-fp-details">
                      <summary>Adjustments by category</summary>
                      <dl
                        className="luna-fp-list luna-fp-list-compact"
                        aria-label="Expense category correction adjustments"
                      >
                        {corrections.categoryDeltas.map((item) => (
                          <InfoRow key={item.category} label={expenseCategoryLabel(item.category)}>
                            <Amount cents={item.deltaCents} />
                          </InfoRow>
                        ))}
                      </dl>
                    </details>
                  )}
                </WorkspacePanel>
                <WorkspacePanel
                  id="cash-quality"
                  title="Data quality"
                  description="What could make these cash figures incomplete."
                >
                  <dl className="luna-fp-list" aria-label="Cash report quality coverage">
                    <InfoRow label="Sessions missing a cash count">
                      <span className="luna-fp-value">
                        {report.qualityDisclosure.missingCountSessions}
                      </span>
                    </InfoRow>
                    <InfoRow label="Exception closes">
                      <span className="luna-fp-value">
                        {report.qualityDisclosure.exceptionCloses}
                      </span>
                    </InfoRow>
                    <InfoRow label="Unreviewed cash variances">
                      <span className="luna-fp-value">
                        {report.qualityDisclosure.unreviewedVariances}
                      </span>
                    </InfoRow>
                    <InfoRow label="Pending cash-affecting operations">
                      <span className="luna-fp-value">
                        {report.qualityDisclosure.pendingCashAffectingOperations}
                      </span>
                    </InfoRow>
                    <InfoRow label="Operations needing attention">
                      <span className="luna-fp-value">
                        {report.qualityDisclosure.needsAttentionOperations}
                      </span>
                    </InfoRow>
                    <InfoRow label="Possible unsynced activity">
                      <span className="luna-fp-value">
                        {report.qualityDisclosure.possibleUnsyncedActivity
                          ? 'Possible'
                          : 'None reported'}
                      </span>
                    </InfoRow>
                  </dl>
                  <Related>
                    <Link to="/owner/cash">Cash</Link> ·{' '}
                    <Link to="/owner/attention">Attention</Link>
                  </Related>
                </WorkspacePanel>
              </div>
            </>
          );
        }}
      </ReportFrame>
      {renderExpenseRegister(bounds.from, bounds.toExclusive)}
    </>
  );
}

/* ------------------------------------------------------------------- refunds */

function RefundsReport({ period, anchorDate }: ReportParams) {
  const read = useOwnerRead('reports-refund-settlement-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.refundSettlementReportV1(readClient(), shop, period, anchorDate),
  );
  return (
    <ReportFrame
      name="Refunds"
      read={read}
      noSessionsCopy="No shop sessions opened in this period, so no refund settlement is reported."
    >
      {(report: OwnerRefundSettlementReportV1) => {
        const m = report.metrics;
        if (!m) return null;
        return (
          <>
            {m.completedRefundCount === 0 && (
              <ConfirmedZero title="No completed refunds">
                No refunds were completed in this period. Pending refunds are never counted here.
              </ConfirmedZero>
            )}
            <div className="luna-fp-metrics">
              <MetricCard
                id="refund-principal"
                label="Completed refunds"
                value={<Money cents={m.completedRefundPrincipalCents} />}
                definition={`${m.completedRefundCount} completed refund${m.completedRefundCount === 1 ? '' : 's'}. Pending refunds are excluded.`}
              />
              <MetricCard
                id="refund-cash"
                label="Cash paid out"
                value={<Money cents={m.cashPayoutCents} />}
              />
              <MetricCard
                id="refund-card"
                label="Card paid out"
                value={<Money cents={m.cardPayoutCents} />}
              />
              <MetricCard
                id="refund-credit"
                label="Credit reduced"
                value={<Money cents={m.creditReductionCents} />}
                definition="Customer credit owed was reduced instead of paying money out."
              />
            </div>
            <div className="luna-fp-breakdown">
              <WorkspacePanel
                id="refund-settlement"
                title="Settlement breakdown"
                description="How completed refunds were settled. Already deducted in Sales; not deducted again."
              >
                <dl className="luna-fp-list">
                  <InfoRow label="Cash payout">
                    <Amount cents={m.cashPayoutCents} />
                  </InfoRow>
                  <InfoRow label="Card payout">
                    <Amount cents={m.cardPayoutCents} />
                  </InfoRow>
                  <InfoRow label="Credit obligation reduction">
                    <Amount cents={m.creditReductionCents} />
                  </InfoRow>
                  <InfoRow label="Total settlement evidence" emphasis>
                    <Amount cents={m.totalSettlementEvidenceCents} />
                  </InfoRow>
                </dl>
              </WorkspacePanel>
              <WorkspacePanel id="refund-checks" title="Reconciliation">
                <dl className="luna-fp-list">
                  <InfoRow
                    label="Independent settlement check (R7)"
                    note="Completed refund principal equals the cash, card and credit settlement evidence."
                  >
                    <CheckResult value={report.reconciliation?.R7} />
                  </InfoRow>
                  <InfoRow label="Completed refund principal">
                    <Amount cents={m.completedRefundPrincipalCents} />
                  </InfoRow>
                  <InfoRow label="Settlement evidence">
                    <Amount cents={report.reconciliation?.totalSettlementEvidenceCents} />
                  </InfoRow>
                </dl>
                <Related>
                  <Link to="/owner/refunds">Refunds</Link> ·{' '}
                  <Link to="/owner/reports?view=sales">Sales report</Link>
                </Related>
              </WorkspacePanel>
            </div>
          </>
        );
      }}
    </ReportFrame>
  );
}

/* ----------------------------------------------------------------- purchases */

function PurchasesReport({ period, anchorDate }: ReportParams) {
  const read = useOwnerRead('reports-procurement-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.procurementReportV1(readClient(), shop, period, anchorDate),
  );
  return (
    <ReportFrame name="Purchases" read={read}>
      {(report: OwnerProcurementReportV1) => {
        const m = report.metrics;
        if (!m) return null;
        return (
          <>
            {m.purchases.length === 0 && (
              <ConfirmedZero title="No purchases recorded">
                No purchases were recorded in this period.
              </ConfirmedZero>
            )}
            <div className="luna-fp-metrics">
              <MetricCard
                id="purchase-count"
                label="Purchases"
                value={m.totals.purchaseCount}
                definition={`${m.totals.lineCount} product line${m.totals.lineCount === 1 ? '' : 's'}.`}
              />
              <MetricCard
                id="purchase-cost"
                label="Recorded line costs"
                value={<Money cents={m.totals.costedLineSubtotalCents} />}
                definition={`${m.totals.costedLineCount} line${m.totals.costedLineCount === 1 ? '' : 's'} with a recorded cost.`}
              />
              <MetricCard
                id="purchase-payments"
                label="Purchase payments"
                value={<Money cents={m.totals.purchasePaymentCents} />}
                definition="Payments are recorded separately from receiving."
              />
              <MetricCard
                id="purchase-missing"
                label="Lines without a cost"
                value={m.totals.missingCostLineCount}
                definition="Unknown costs are not estimated or counted as R0.00."
              />
            </div>
            {m.purchases.length > 0 && (
              <WorkspacePanel
                id="purchase-list"
                title="Purchases and receipts"
                description="Each purchase keeps its own date and session; payments and receipts can happen in other sessions."
              >
                <div className="luna-fp-table-wrap">
                  <table className="luna-fp-table luna-ws-table luna-reports-purchases">
                    <caption className="sr-only">
                      Purchase lines with purchased, received and in-transit quantities
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Product</th>
                        <th scope="col" className="luna-ws-num">
                          Purchased
                        </th>
                        <th scope="col" className="luna-ws-num">
                          Received
                        </th>
                        <th scope="col" className="luna-ws-num">
                          In transit
                        </th>
                        <th scope="col" className="luna-ws-num">
                          Recorded cost
                        </th>
                      </tr>
                    </thead>
                    {m.purchases.map((purchase) => (
                      <tbody key={purchase.purchaseId}>
                        <tr className="luna-reports-group">
                          <th scope="rowgroup" colSpan={5}>
                            <span className="luna-reports-group-title">{purchase.supplier}</span>{' '}
                            <span className="luna-fp-muted">
                              {formatBusinessDate(purchase.purchaseDate)} ·{' '}
                              {purchase.origin === 'owner_procurement'
                                ? 'Purchase order'
                                : 'Emergency purchase'}{' '}
                              · Purchase {shortRef(purchase.purchaseId)} · Session{' '}
                              {shortRef(purchase.purchaseSessionId)}
                            </span>
                          </th>
                        </tr>
                        {purchase.lines.map((line) => (
                          <tr key={line.lineId}>
                            <th scope="row">{line.productName}</th>
                            <td className="luna-ws-num" data-label="Purchased">
                              {formatReportQuantity(line.purchasedQuantity, line.unitCode)}
                            </td>
                            <td className="luna-ws-num" data-label="Received">
                              {formatReportQuantity(line.receivedQuantity, line.unitCode)}
                            </td>
                            <td className="luna-ws-num" data-label="In transit">
                              {purchase.origin === 'owner_procurement'
                                ? formatReportQuantity(line.inTransitQuantity, line.unitCode)
                                : 'Not tracked'}
                            </td>
                            <td className="luna-ws-num" data-label="Recorded cost">
                              {line.lineCostCents === null ? (
                                'Not recorded'
                              ) : (
                                <Money cents={line.lineCostCents} />
                              )}
                            </td>
                          </tr>
                        ))}
                        <tr className="luna-reports-group-foot">
                          <td colSpan={5}>
                            <span>
                              <strong>Payments: </strong>
                              {purchase.payments.length === 0
                                ? 'No payment recorded'
                                : purchase.payments.map((payment, index) => (
                                    <span key={payment.expenseId}>
                                      {index > 0 && '; '}
                                      <Money cents={payment.amountCents} />{' '}
                                      {payment.paymentSource === 'till_cash'
                                        ? 'from the till'
                                        : 'not from the till'}{' '}
                                      · session {shortRef(payment.paymentSessionId)}
                                    </span>
                                  ))}
                            </span>
                            <span>
                              <strong>Receipts: </strong>
                              {purchase.receipts.length === 0
                                ? 'Not received yet'
                                : purchase.receipts.map((receipt, index) => (
                                    <span key={receipt.receiptId}>
                                      {index > 0 && '; '}
                                      {formatOwnerTime(receipt.recordedAt)} · receipt{' '}
                                      {shortRef(receipt.receiptId)} · session{' '}
                                      {shortRef(receipt.receiptSessionId)}
                                    </span>
                                  ))}
                            </span>
                          </td>
                        </tr>
                      </tbody>
                    ))}
                  </table>
                </div>
                <p className="luna-fp-note">
                  In-transit quantities are tracked for purchase orders only. Costs are recorded
                  purchase line costs; payments and receipts are separate events.
                </p>
                <Related>
                  <Link to="/owner/stock?view=procurement">Stock procurement</Link>
                </Related>
              </WorkspacePanel>
            )}
          </>
        );
      }}
    </ReportFrame>
  );
}

/* -------------------------------------------------------------------- credit */

function CreditReport({ period, anchorDate }: ReportParams) {
  const read = useOwnerRead('reports-credit-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.creditReportV1(readClient(), shop, period, anchorDate),
  );
  return (
    <ReportFrame name="Credit" read={read}>
      {(report: OwnerCreditReportV1) => {
        const m = report.metrics;
        if (!m) return null;
        return (
          <>
            {report.status === 'PARTIAL' && (
              <QualityBanner status="INCOMPLETE" title="Opening credit is partly unknown">
                Historical opening credit can’t be fully rebuilt from recorded history, so some
                balances are unavailable.
              </QualityBanner>
            )}
            <div className="luna-fp-metrics">
              <MetricCard
                id="credit-issued"
                label="Credit issued"
                value={<Money cents={m.creditIssuedCents} />}
                definition="Sales given on credit in this period."
              />
              <MetricCard
                id="credit-collected"
                label="Repayments collected"
                value={<Money cents={m.repaymentsCollectedCents} />}
                definition="Money collected from customers. Not sales revenue."
              />
              <MetricCard
                id="credit-opening"
                label="Beginning outstanding"
                value={<Amount cents={m.openingOutstandingCents} />}
              />
              <MetricCard
                id="credit-ending"
                label="Ending outstanding"
                value={<Amount cents={m.endingOutstandingCents} />}
              />
            </div>
            <div className="luna-fp-breakdown">
              <WorkspacePanel
                id="credit-movement"
                title="Credit balance movement"
                description="Credit owed at the start, what changed it, and what was owed at the end."
              >
                <dl className="luna-fp-list">
                  <InfoRow label="Beginning outstanding">
                    <Amount cents={m.openingOutstandingCents} />
                  </InfoRow>
                  <InfoRow label="Credit issued">
                    <Amount cents={m.creditIssuedCents} />
                  </InfoRow>
                  <InfoRow label="Repayments allocated">
                    <Amount cents={m.repaymentAllocationsCents} />
                  </InfoRow>
                  <InfoRow label="Refund credit reductions">
                    <Amount cents={m.refundCreditReductionsCents} />
                  </InfoRow>
                  <InfoRow label="Ending outstanding" emphasis>
                    <Amount cents={m.endingOutstandingCents} />
                  </InfoRow>
                </dl>
              </WorkspacePanel>
              <WorkspacePanel
                id="credit-repayments"
                title="Repayments"
                description="Collections are applied to what customers owe; some may not be applied yet."
              >
                <dl className="luna-fp-list">
                  <InfoRow label="Repayments collected">
                    <Amount cents={m.repaymentsCollectedCents} />
                  </InfoRow>
                  <InfoRow label="Allocated to credit owed">
                    <Amount cents={m.repaymentAllocationsCents} />
                  </InfoRow>
                  <InfoRow label="Collected but not allocated" emphasis>
                    <Amount cents={m.unallocatedCollectionsCents} />
                  </InfoRow>
                </dl>
              </WorkspacePanel>
              {m.aging && (
                <WorkspacePanel id="credit-ageing" title="Ageing at period end">
                  <dl className="luna-fp-list">
                    <InfoRow label="Not yet due">
                      <Amount cents={m.aging.notYetDueCents} />
                    </InfoRow>
                    <InfoRow label="1–30 days overdue">
                      <Amount cents={m.aging.overdue1To30Cents} />
                    </InfoRow>
                    <InfoRow label="31–60 days overdue">
                      <Amount cents={m.aging.overdue31To60Cents} />
                    </InfoRow>
                    <InfoRow label="61–90 days overdue">
                      <Amount cents={m.aging.overdue61To90Cents} />
                    </InfoRow>
                    <InfoRow label="Over 90 days overdue">
                      <Amount cents={m.aging.overdueOver90Cents} />
                    </InfoRow>
                    <InfoRow label="Customers overdue" emphasis>
                      <span className="luna-fp-value">{m.aging.overdueCustomerCount}</span>
                    </InfoRow>
                  </dl>
                </WorkspacePanel>
              )}
              <WorkspacePanel id="credit-checks" title="Reconciliation and history">
                <dl className="luna-fp-list">
                  <InfoRow
                    label="Credit conservation (R4)"
                    note="Beginning balance plus issued, less allocated repayments and refund reductions, equals the ending balance."
                  >
                    <CheckResult value={report.reconciliation?.R4} />
                  </InfoRow>
                  <InfoRow
                    label="Historical ban state"
                    note="Past credit bans are not recorded historically."
                  >
                    <span className="luna-fp-value" data-state="UNAVAILABLE">
                      Not recorded
                    </span>
                  </InfoRow>
                </dl>
                <p className="luna-fp-note">
                  This is credit history for the period. Current balances and customer actions are
                  in Credit Customers.
                </p>
                <Related>
                  <Link to="/owner/credit-customers/credit">Credit Customers</Link>
                </Related>
              </WorkspacePanel>
            </div>
          </>
        );
      }}
    </ReportFrame>
  );
}

/* --------------------------------------------------------------------- stock */

function StockReport({ period, anchorDate }: ReportParams) {
  const read = useOwnerRead('reports-stock-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.stockReportV1(readClient(), shop, period, anchorDate),
  );
  return (
    <ReportFrame name="Stock" read={read} cards={3}>
      {(report: OwnerStockReportV1) => {
        const m = report.metrics;
        if (!m) return null;
        return (
          <>
            {m.historicalBasis === 'LEGACY_UNSEQUENCED' && (
              <QualityBanner status="NEEDS_ATTENTION" title="Historical position is incomplete">
                Earlier stock movements have no recorded ledger sequence, so beginning quantities
                may be incomplete.
              </QualityBanner>
            )}
            <div className="luna-fp-metrics">
              <MetricCard
                id="stock-products"
                label="Products reported"
                value={m.productCount}
                definition="Physical products. Each keeps its own unit; units are never added together."
              />
              <MetricCard
                id="stock-conservation"
                label="Inventory conservation"
                value={<CheckResult value={report.reconciliation?.R3} />}
                definition="Beginning plus movement equals ending."
              />
              <MetricCard
                id="stock-basis"
                label="Ledger basis"
                value={m.historicalBasis === 'RECORDED_LEDGER' ? 'Recorded ledger' : 'Legacy'}
                definition={`Checked at ledger position ${m.movementLedgerWatermark}.`}
              />
            </div>
            <WorkspacePanel
              id="stock-quantities"
              title="Stock quantities"
              description="Beginning stock, plus movement during the period, equals ending stock. Count variance is the difference found by stock counts."
            >
              {m.products.length === 0 ? (
                <p className="luna-fp-muted">No physical products were recorded for this shop.</p>
              ) : (
                <div className="luna-fp-table-wrap">
                  <table className="luna-fp-table luna-ws-table">
                    <caption className="sr-only">
                      Beginning, movement, ending and count variance by product
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Product</th>
                        <th scope="col" className="luna-ws-num">
                          Beginning
                        </th>
                        <th scope="col" className="luna-ws-num">
                          Movement
                        </th>
                        <th scope="col" className="luna-ws-num">
                          Ending
                        </th>
                        <th scope="col" className="luna-ws-num">
                          Count variance
                        </th>
                        <th scope="col" className="luna-ws-num">
                          Movements
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {m.products.map((item) => (
                        <tr key={item.productId}>
                          <th scope="row">
                            {item.productName}
                            {!item.active && <Badge state="NEUTRAL">Inactive</Badge>}
                          </th>
                          <td className="luna-ws-num" data-label="Beginning">
                            {formatReportQuantity(item.beginningQuantity, item.unitCode)}
                          </td>
                          <td className="luna-ws-num" data-label="Movement">
                            {formatReportQuantity(item.inPeriodMovement, item.unitCode, true)}
                          </td>
                          <td className="luna-ws-num" data-label="Ending">
                            {formatReportQuantity(item.endingQuantity, item.unitCode)}
                          </td>
                          <td className="luna-ws-num" data-label="Count variance">
                            {formatReportQuantity(item.countVariance, item.unitCode)}
                          </td>
                          <td className="luna-ws-num" data-label="Movements">
                            {item.movementCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="luna-fp-note">
                This is a quantity report. Stock value and acquisition cost are in Stock → Costing
                and Financial Performance.
              </p>
              <Related>
                <Link to="/owner/stock?view=overview">Stock overview</Link> ·{' '}
                <Link to="/owner/stock?view=reconciliation">Stock reconciliation</Link> ·{' '}
                <Link to="/owner/stock?view=costing">Stock costing</Link>
              </Related>
            </WorkspacePanel>
          </>
        );
      }}
    </ReportFrame>
  );
}
