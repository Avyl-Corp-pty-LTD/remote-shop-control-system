import { useId, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Equal,
  Minus,
  RotateCw,
  WifiOff,
} from 'lucide-react';
import { useAccess } from '../../auth/useAccess';
import {
  FINANCIAL_PERFORMANCE_SCHEMA_DIAGNOSTIC,
  OwnerFinancialPerformanceReadError,
} from '../../data/remote/owner-dashboard';
import { OwnerPageTitle } from './OwnerPageTitle';
import { coveredPanelView } from './covered-gross-profit-model';
import { formatOwnerMoney, formatOwnerTime } from './owner-formatters';
import {
  CUSTOM_RANGE_ERROR_COPY,
  MAX_REPORT_DAYS,
  PERIOD_PRESETS,
  formatDayCount,
  formatPeriod,
  johannesburgBusinessDate,
  lastDateOf,
  periodLength,
  precedingPeriod,
  selectedPeriod,
  selectionFromSearch,
  trendBuckets,
  type PeriodSelection,
  type ReportPeriod,
  type TrendBucket,
} from './financial-performance-periods';
import {
  AVAILABILITY_LABEL,
  FIGURE_STATE_LABEL,
  HEADLINE_METRIC_LABEL,
  OVERALL_STATUS_COPY,
  changeText,
  compareFigures,
  completenessRows,
  creditRepaymentExplanation,
  figure,
  figureText,
  headlineMetrics,
  inventoryLossExplanation,
  isConfirmedZeroActivity,
  metricFigure,
  tenderExplanation,
  type Availability,
  type Change,
  type Figure,
  type HeadlineMetricId,
  type Report,
  type TrendMetricId,
} from './financial-performance-model';
import {
  isAccessDenial,
  readErrorCode,
  useFinancialPerformance,
  useFinancialPerformanceTrend,
} from './use-financial-performance';
import '../../styles/luna-financial-performance.css';

const PERIOD_STATUS_COPY: Record<Report['period']['status'], string> = {
  SETTLED_HISTORICAL: 'Settled period',
  LIVE_REVISABLE: 'Includes today · may change',
  INCOMPLETE: 'Trading session open · will change',
};

const RECONCILIATION_COPY: Record<Report['reconciliation']['sales'], string> = {
  PASS: 'Reconciled',
  MISMATCH: 'Mismatch — needs review',
  INCOMPLETE: 'Incomplete',
  UNAVAILABLE: 'Unavailable',
};

/* ---------------------------------------------------------------- figures */

function StateBadge({ value }: { value: Figure }) {
  const Icon =
    value.state === 'CONFIRMED'
      ? CircleCheck
      : value.state === 'INCOMPLETE'
        ? CircleDashed
        : CircleAlert;
  const text =
    value.state === 'INCOMPLETE' && value.partial
      ? 'Incomplete · partial figure'
      : value.availability === 'INTEGRITY_ERROR'
        ? 'Unavailable · needs review'
        : FIGURE_STATE_LABEL[value.state];
  return (
    <span className="luna-fp-badge" data-state={value.state}>
      <Icon aria-hidden="true" />
      {text}
    </span>
  );
}

function FigureValue({ value, large = false }: { value: Figure; large?: boolean }) {
  return (
    <span
      className={large ? 'luna-fp-value luna-fp-value-large' : 'luna-fp-value'}
      data-state={value.state}
      data-partial={value.partial || undefined}
    >
      {figureText(value)}
    </span>
  );
}

function ChangeIcon({ kind }: { kind: Change['kind'] }) {
  if (kind === 'INCREASED') return <ArrowUp aria-hidden="true" />;
  if (kind === 'DECREASED') return <ArrowDown aria-hidden="true" />;
  if (kind === 'UNCHANGED') return <Equal aria-hidden="true" />;
  return <Minus aria-hidden="true" />;
}

function ChangeLine({ change }: { change: Change }) {
  return (
    <span className="luna-fp-change" data-kind={change.kind}>
      <ChangeIcon kind={change.kind} />
      <span>{changeText(change)}</span>
    </span>
  );
}

/** A labelled figure inside a breakdown list; the state is spelled out when not confirmed. */
function FigureRow({
  label,
  value,
  note,
  emphasis = false,
}: {
  label: string;
  value: Figure;
  note?: ReactNode;
  emphasis?: boolean;
}) {
  return (
    <div className={emphasis ? 'luna-fp-row luna-fp-row-total' : 'luna-fp-row'}>
      <dt>{label}</dt>
      <dd>
        <FigureValue value={value} />
        {value.partial && <StateBadge value={value} />}
      </dd>
      {note && <dd className="luna-fp-row-note">{note}</dd>}
    </div>
  );
}

function Panel({
  id,
  title,
  description,
  children,
  className,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      id={id}
      className={`owner-card luna-panel luna-fp-panel${className ? ` ${className}` : ''}`}
      aria-labelledby={`${id}-title`}
    >
      <h2 id={`${id}-title`}>{title}</h2>
      {description && <p className="luna-fp-panel-description">{description}</p>}
      {children}
    </section>
  );
}

/* ---------------------------------------------------------- period controls */

function selectionKey(selection: PeriodSelection) {
  return selection.kind === 'custom'
    ? `custom:${selection.from}:${selection.to}`
    : `preset:${selection.preset.id}`;
}

/** The custom range form; keyed by the selection so its fields restart from the shown period. */
function CustomRangeForm({
  selection,
  today,
  onCustom,
}: {
  selection: PeriodSelection;
  today: string;
  onCustom: (from: string, to: string) => void;
}) {
  const fromId = useId();
  const toId = useId();
  const errorId = useId();
  const initial = selectedPeriod(selection);
  const [from, setFrom] = useState(
    selection.kind === 'custom' ? selection.from : (initial?.fromDate ?? ''),
  );
  const [to, setTo] = useState(
    selection.kind === 'custom' ? selection.to : initial ? lastDateOf(initial) : '',
  );
  const customError =
    selection.kind === 'custom' && !selection.result.ok
      ? CUSTOM_RANGE_ERROR_COPY[selection.result.error]
      : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onCustom(from, to);
  };
  return (
    <form className="luna-fp-custom" onSubmit={submit} noValidate aria-label="Custom range">
      <div className="luna-fp-field">
        <label htmlFor={fromId}>From</label>
        <input
          id={fromId}
          type="date"
          value={from}
          max={today}
          aria-describedby={customError ? errorId : undefined}
          aria-invalid={customError ? true : undefined}
          onChange={(event) => setFrom(event.target.value)}
        />
      </div>
      <div className="luna-fp-field">
        <label htmlFor={toId}>To (included)</label>
        <input
          id={toId}
          type="date"
          value={to}
          max={today}
          aria-describedby={customError ? errorId : undefined}
          aria-invalid={customError ? true : undefined}
          onChange={(event) => setTo(event.target.value)}
        />
      </div>
      <button type="submit" className="luna-fp-button">
        Show period
      </button>
      <p className="luna-fp-hint">
        Business dates in Johannesburg time, up to {MAX_REPORT_DAYS} days, ending no later than
        today.
      </p>
      {customError && (
        <p id={errorId} className="luna-fp-field-error" role="alert">
          {customError}
        </p>
      )}
    </form>
  );
}

/**
 * The period radio group stays mounted across selections, so the chosen radio keeps keyboard
 * focus (arrow keys move through the presets) while the URL drives what is reported.
 */
function PeriodControls({
  selection,
  today,
  onPreset,
  onCustom,
}: {
  selection: PeriodSelection;
  today: string;
  onPreset: (id: string) => void;
  onCustom: (from: string, to: string) => void;
}) {
  const key = selectionKey(selection);
  const reported = selection.kind === 'custom' ? 'custom' : selection.preset.id;
  // The Owner's choice is shown at once; the URL (and so the report) follows as a router
  // transition. A stale choice is ignored as soon as the reported selection changes.
  const [choice, setChoice] = useState<{ key: string; value: string } | null>(null);
  const chosen = choice?.key === key ? choice.value : reported;
  const customOpen = chosen === 'custom';
  return (
    <div className="luna-fp-controls">
      <fieldset className="luna-fp-presets">
        <legend>Reporting period</legend>
        {PERIOD_PRESETS.map((preset) => (
          <label key={preset.id} className="luna-fp-preset" title={preset.description}>
            <input
              type="radio"
              name="financial-period"
              value={preset.id}
              checked={chosen === preset.id}
              onChange={() => {
                setChoice({ key, value: preset.id });
                onPreset(preset.id);
              }}
            />
            <span>{preset.label}</span>
          </label>
        ))}
        <label className="luna-fp-preset">
          <input
            type="radio"
            name="financial-period"
            value="custom"
            checked={customOpen}
            onChange={() => setChoice({ key, value: 'custom' })}
          />
          <span>Custom range</span>
        </label>
      </fieldset>
      {!customOpen && (
        <p className="luna-fp-hint luna-fp-preset-description">
          {PERIOD_PRESETS.find((preset) => preset.id === chosen)?.description}
        </p>
      )}
      {customOpen && (
        <CustomRangeForm key={key} selection={selection} today={today} onCustom={onCustom} />
      )}
    </div>
  );
}

/* ----------------------------------------------------------------- states */

function readFailureCopy(error: unknown): { title: string; body: string; retry: boolean } {
  const code = readErrorCode(error);
  const diagnostic = error instanceof OwnerFinancialPerformanceReadError ? error.diagnostic : null;
  switch (code) {
    case 'NOT_AUTHORIZED':
      return {
        title: 'Owner access is required',
        body: 'This account is not authorised to view financial performance for this shop. If your access recently changed, sign in again or contact the shop Owner.',
        retry: false,
      };
    case 'AUTHENTICATION_EXPIRED':
      return {
        title: 'Your sign-in has expired',
        body: 'Sign in again to load financial performance. No figures are shown until your access is confirmed.',
        retry: false,
      };
    case 'INVALID_PERIOD':
      return {
        title: 'This period cannot be reported',
        body: `Choose a period of at most ${MAX_REPORT_DAYS} days that ends today or earlier. Very busy periods are also limited to 400 trading sessions; choose a shorter period if this one is longer.`,
        retry: false,
      };
    case 'TRANSIENT_READ_FAILURE':
      return {
        title: 'Could not reach the reporting service',
        body: 'Check the internet connection, then try again. No figures are shown until they load.',
        retry: true,
      };
    case 'UNAVAILABLE':
      return diagnostic?.startsWith(FINANCIAL_PERFORMANCE_SCHEMA_DIAGNOSTIC) ||
        diagnostic === 'response_request_mismatch'
        ? {
            title: 'The figures could not be verified',
            body: 'The report did not pass validation, so no figures are shown. Try again; if this continues, contact support.',
            retry: true,
          }
        : {
            title: 'Financial performance is unavailable',
            body: 'The report could not be produced right now. Try again shortly.',
            retry: true,
          };
  }
}

function ReadFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const copy = readFailureCopy(error);
  const signIn = isAccessDenial(error);
  return (
    <section className="owner-card luna-panel luna-fp-failure" role="alert">
      <h2>{copy.title}</h2>
      <p>{copy.body}</p>
      <div className="luna-fp-actions">
        {copy.retry && (
          <button type="button" className="luna-fp-button" onClick={onRetry}>
            <RotateCw aria-hidden="true" />
            Try again
          </button>
        )}
        {signIn && (
          <Link className="luna-fp-button" to="/sign-in">
            Sign in again
          </Link>
        )}
      </div>
    </section>
  );
}

function OfflineNotice() {
  return (
    <section className="owner-card luna-panel luna-fp-failure" role="status">
      <h2>
        <WifiOff aria-hidden="true" className="luna-fp-heading-icon" /> You are offline
      </h2>
      <p>Financial performance needs an internet connection. Figures load when it returns.</p>
    </section>
  );
}

function SummarySkeleton() {
  return (
    <div className="luna-fp-skeleton" aria-hidden="true">
      <div className="luna-fp-metrics">
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="owner-card luna-panel luna-fp-metric luna-fp-metric-skeleton">
            <span className="luna-fp-skeleton-line luna-fp-skeleton-short" />
            <span className="luna-fp-skeleton-line luna-fp-skeleton-value" />
            <span className="luna-fp-skeleton-line" />
          </div>
        ))}
      </div>
      <div className="owner-card luna-panel luna-fp-skeleton-block" />
      <div className="owner-card luna-panel luna-fp-skeleton-block" />
    </div>
  );
}

function StatusBanner({ report }: { report: Report }) {
  const status = report.completeness.status;
  const copy = OVERALL_STATUS_COPY[status];
  const alert = status === 'NEEDS_ATTENTION' || status === 'UNAVAILABLE';
  return (
    <div className="luna-fp-banners">
      <section
        className="owner-card luna-panel luna-fp-banner"
        data-status={status}
        role={alert ? 'alert' : 'status'}
        aria-label="Report completeness"
      >
        <p className="luna-fp-banner-title">
          {status === 'OK' ? (
            <CircleCheck aria-hidden="true" />
          ) : (
            <CircleAlert aria-hidden="true" />
          )}
          {copy.title}
        </p>
        <p>{copy.body}</p>
        {status === 'NEEDS_ATTENTION' && (
          <p>
            <Link to="/owner/attention">Review items in Attention</Link>
          </p>
        )}
      </section>
      {report.period.sessionCount === 0 && (
        <section
          className="owner-card luna-panel luna-fp-banner"
          data-status="EMPTY"
          role="status"
          aria-label="Trading activity"
        >
          <p className="luna-fp-banner-title">No trading sessions in this period</p>
          <p>
            No shop session was opened on these business dates, so there are no sales. Expenses
            recorded outside a session are still included.
          </p>
        </section>
      )}
      {isConfirmedZeroActivity(report) && (
        <section
          className="owner-card luna-panel luna-fp-banner"
          data-status="ZERO"
          role="status"
          aria-label="Trading activity"
        >
          <p className="luna-fp-banner-title">No sales or expenses recorded</p>
          <p>
            {report.period.sessionCount === 1
              ? 'The shop traded in 1 session'
              : `The shop traded in ${report.period.sessionCount} sessions`}{' '}
            in this period with no sales and no operating expenses. The R0.00 figures are confirmed.
          </p>
        </section>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- summary */

function MetricCard({
  metric,
  change,
}: {
  metric: ReturnType<typeof headlineMetrics>[number];
  change: Change | null;
}) {
  const titleId = useId();
  return (
    <article
      className="owner-card luna-panel luna-fp-metric"
      data-metric={metric.id}
      aria-labelledby={titleId}
    >
      <h3 id={titleId}>{metric.label}</h3>
      <FigureValue value={metric.value} large />
      <StateBadge value={metric.value} />
      <p className="luna-fp-definition">{metric.definition}</p>
      {metric.explanation && <p className="luna-fp-explanation">{metric.explanation}</p>}
      {change && (
        <p className="luna-fp-card-change">
          <span className="luna-fp-card-change-label">vs previous period: </span>
          <ChangeLine change={change} />
        </p>
      )}
    </article>
  );
}

const COMPARED_METRICS: readonly HeadlineMetricId[] = [
  'physicalNetSales',
  'physicalCogs',
  'physicalGrossProfit',
  'operatingExpenses',
  'digitalTransactionValue',
];

function metricChanges(report: Report, prior: Report | undefined) {
  const context = {
    currentOpen: report.period.status === 'INCOMPLETE',
    priorOpen: prior?.period.status === 'INCOMPLETE',
  };
  return Object.fromEntries(
    COMPARED_METRICS.map((id) => [
      id,
      compareFigures(metricFigure(report, id), prior ? metricFigure(prior, id) : null, context),
    ]),
  ) as Record<HeadlineMetricId, Change>;
}

function ComparisonPanel({
  report,
  prior,
  priorPeriod,
  priorState,
  onRetry,
}: {
  report: Report;
  prior: Report | undefined;
  priorPeriod: ReportPeriod;
  priorState: 'loading' | 'failed' | 'offline' | 'ready';
  onRetry: () => void;
}) {
  const changes = metricChanges(report, prior);
  return (
    <Panel
      id="financial-comparison"
      title="Compared with the previous period"
      description={
        <>
          {formatPeriod({
            fromDate: report.period.from,
            toDateExclusive: report.period.toExclusive,
          })}{' '}
          compared with {formatPeriod(priorPeriod)}, the {formatDayCount(periodLength(priorPeriod))}{' '}
          immediately before. Changes are differences only; an increase is not necessarily
          favourable (higher expenses or costs are not good).
        </>
      }
    >
      {priorState === 'loading' && (
        <p className="luna-fp-inline-status" role="status">
          Loading the previous period…
        </p>
      )}
      {priorState === 'offline' && (
        <p className="luna-fp-inline-status" role="status">
          The previous period loads when the connection returns.
        </p>
      )}
      {priorState === 'failed' && (
        <div className="luna-fp-inline-status" role="alert">
          <p>The previous period could not be loaded, so no comparison is shown.</p>
          <button type="button" className="luna-fp-button" onClick={onRetry}>
            <RotateCw aria-hidden="true" />
            Try again
          </button>
        </div>
      )}
      <div className="luna-fp-table-wrap">
        <table className="luna-fp-table">
          <caption className="sr-only">
            Selected period compared with the preceding period of equal length
          </caption>
          <thead>
            <tr>
              <th scope="col">Measure</th>
              <th scope="col">This period</th>
              <th scope="col">Previous period</th>
              <th scope="col">Change</th>
            </tr>
          </thead>
          <tbody>
            {COMPARED_METRICS.map((id) => {
              const current = metricFigure(report, id);
              const previous = prior ? metricFigure(prior, id) : null;
              const change = changes[id];
              return (
                <tr key={id}>
                  <th scope="row">{HEADLINE_METRIC_LABEL[id]}</th>
                  <td>
                    <FigureValue value={current} />
                    {current.partial && <StateBadge value={current} />}
                  </td>
                  <td>
                    {previous ? (
                      <>
                        <FigureValue value={previous} />
                        {previous.partial && <StateBadge value={previous} />}
                      </>
                    ) : (
                      <span className="luna-fp-value" data-state="UNAVAILABLE">
                        {priorState === 'loading' ? 'Loading…' : 'Unavailable'}
                      </span>
                    )}
                  </td>
                  <td>
                    <ChangeLine change={change} />
                    {change.note && <span className="luna-fp-row-note">{change.note}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------ trend */

const TREND_METRICS: readonly TrendMetricId[] = [
  'physicalNetSales',
  'physicalGrossProfit',
  'operatingExpenses',
  'digitalTransactionValue',
];

type TrendPoint = {
  bucket: TrendBucket;
  status: 'loading' | 'failed' | 'ready';
  value: Figure | null;
};

function percentOf(part: bigint, whole: bigint): number {
  if (whole === 0n) return 0;
  return Number((part * 10_000n) / whole) / 100;
}

function TrendChart({ points, metric }: { points: TrendPoint[]; metric: TrendMetricId }) {
  const values = points.map((point) =>
    point.value?.cents != null ? BigInt(point.value.cents) : null,
  );
  const maxPositive = values.reduce<bigint>((top, v) => (v !== null && v > top ? v : top), 0n);
  const maxNegative = values.reduce<bigint>((top, v) => (v !== null && -v > top ? -v : top), 0n);
  const range = maxPositive + maxNegative;
  const zeroFromTop = range === 0n ? 100 : percentOf(maxPositive, range);
  const labelEvery = Math.max(1, Math.ceil(points.length / 8));
  const confirmed = points.filter((p) => p.value?.state === 'CONFIRMED').length;
  const partial = points.filter((p) => p.value?.partial).length;
  const missing = points.filter(
    (p) => p.status === 'failed' || (p.value !== null && p.value.cents === null),
  ).length;
  const loading = points.filter((p) => p.status === 'loading').length;
  const summary = `${HEADLINE_METRIC_LABEL[metric]} for ${points.length} periods: ${confirmed} confirmed, ${partial} partial, ${missing} without a figure${loading ? `, ${loading} loading` : ''}.`;
  return (
    <figure className="luna-fp-chart">
      <div className="luna-fp-chart-frame">
        <div className="luna-fp-chart-scale" aria-hidden="true">
          <span>{formatOwnerMoney(maxPositive.toString())}</span>
          {maxNegative > 0n && <span>{formatOwnerMoney((-maxNegative).toString())}</span>}
        </div>
        <div
          className="luna-fp-chart-plot"
          role="img"
          aria-label={summary}
          style={{ ['--luna-fp-zero' as string]: `${zeroFromTop}%` }}
        >
          <span className="luna-fp-chart-zero" aria-hidden="true" />
          {points.map((point, index) => {
            const cents = values[index] ?? null;
            const state =
              point.status === 'loading'
                ? 'loading'
                : point.status === 'failed' || cents === null
                  ? 'missing'
                  : point.value?.partial
                    ? 'partial'
                    : 'confirmed';
            let style: CSSProperties | undefined;
            if (cents === 0n || (cents !== null && range === 0n)) {
              // A confirmed zero sits on the zero line, including when every bucket is zero.
              style = { top: `${zeroFromTop}%` };
            } else if (cents !== null) {
              const height = Math.max(1, percentOf(cents < 0n ? -cents : cents, range));
              style =
                cents >= 0n
                  ? { top: `${zeroFromTop - height}%`, height: `${height}%` }
                  : { top: `${zeroFromTop}%`, height: `${height}%` };
            }
            const text =
              point.status === 'loading'
                ? 'loading'
                : point.status === 'failed'
                  ? 'could not be loaded'
                  : point.value
                    ? `${figureText(point.value)}${point.value.state !== 'CONFIRMED' ? ` (${FIGURE_STATE_LABEL[point.value.state].toLowerCase()})` : ''}`
                    : 'unavailable';
            return (
              <span
                key={point.bucket.period.fromDate}
                className="luna-fp-bar-slot"
                title={`${point.bucket.fullLabel}: ${text}`}
              >
                <span
                  className="luna-fp-bar"
                  data-state={state}
                  data-zero={cents === 0n || undefined}
                  data-partial-month={point.bucket.partialMonth || undefined}
                  style={style}
                />
              </span>
            );
          })}
        </div>
        <span aria-hidden="true" />
        <div className="luna-fp-chart-axis" aria-hidden="true">
          {points.map((point, index) => (
            <span key={point.bucket.period.fromDate}>
              {index % labelEvery === 0 || index === points.length - 1
                ? `${point.bucket.label}${point.bucket.partialMonth ? ' (part)' : ''}`
                : ''}
            </span>
          ))}
        </div>
      </div>
      <figcaption>
        <span className="luna-fp-legend">
          <span className="luna-fp-key" data-state="confirmed" aria-hidden="true" /> Confirmed
        </span>
        <span className="luna-fp-legend">
          <span className="luna-fp-key" data-state="partial" aria-hidden="true" /> Partial figure
        </span>
        <span className="luna-fp-legend">
          <span className="luna-fp-key" data-state="missing" aria-hidden="true" /> No figure
          (unavailable or incomplete — not zero)
        </span>
        <span className="luna-fp-trend-counts">{summary}</span>
      </figcaption>
    </figure>
  );
}

function TrendPanel({ period, enabled }: { period: ReportPeriod; enabled: boolean }) {
  const buckets = trendBuckets(period);
  const results = useFinancialPerformanceTrend(buckets, enabled);
  const [metric, setMetric] = useState<TrendMetricId>('physicalNetSales');
  const groupName = useId();
  const daily = buckets.length > 0 && periodLength(buckets[0]!.period) === 1;
  if (buckets.length === 0)
    return (
      <Panel id="financial-trend" title="Trend">
        <p>Choose a period longer than one day to see a trend.</p>
      </Panel>
    );
  const points: TrendPoint[] = buckets.map((bucket, index) => {
    const result = results[index]!;
    if (result.data) return { bucket, status: 'ready', value: metricFigure(result.data, metric) };
    if (result.isError) return { bucket, status: 'failed', value: null };
    return { bucket, status: 'loading', value: null };
  });
  const failed = results.filter((result) => result.isError && !result.data);
  return (
    <Panel
      id="financial-trend"
      title={daily ? 'Daily trend' : 'Monthly trend'}
      description={
        daily
          ? 'Each bar is a separate report for one business date. Days without a figure are shown as gaps, not zero.'
          : 'Each bar is a separate report for one calendar month inside the period. Months only partly inside the period are marked “part”.'
      }
    >
      <fieldset className="luna-fp-presets luna-fp-trend-metrics">
        <legend>Measure</legend>
        {TREND_METRICS.map((id) => (
          <label key={id} className="luna-fp-preset">
            <input
              type="radio"
              name={groupName}
              value={id}
              checked={metric === id}
              onChange={() => setMetric(id)}
            />
            <span>{HEADLINE_METRIC_LABEL[id]}</span>
          </label>
        ))}
      </fieldset>
      <TrendChart points={points} metric={metric} />
      {failed.length > 0 && (
        <div className="luna-fp-inline-status" role="alert">
          <p>
            {failed.length === 1
              ? '1 period could not be loaded and is shown without a figure.'
              : `${failed.length} periods could not be loaded and are shown without a figure.`}
          </p>
          <button
            type="button"
            className="luna-fp-button"
            onClick={() => failed.forEach((result) => void result.refetch())}
          >
            <RotateCw aria-hidden="true" />
            Try again
          </button>
        </div>
      )}
      <details className="luna-fp-details">
        <summary>Show the figure for each {daily ? 'day' : 'month'}</summary>
        <div className="luna-fp-table-wrap">
          <table className="luna-fp-table">
            <caption className="sr-only">
              {HEADLINE_METRIC_LABEL[metric]} for each {daily ? 'business date' : 'month'}
            </caption>
            <thead>
              <tr>
                <th scope="col">{daily ? 'Business date' : 'Month'}</th>
                <th scope="col">{HEADLINE_METRIC_LABEL[metric]}</th>
              </tr>
            </thead>
            <tbody>
              {points.map((point) => (
                <tr key={point.bucket.period.fromDate}>
                  <th scope="row">{point.bucket.fullLabel}</th>
                  <td>
                    {point.value ? (
                      <>
                        <FigureValue value={point.value} />
                        {point.value.partial && <StateBadge value={point.value} />}
                      </>
                    ) : (
                      <span className="luna-fp-value" data-state="UNAVAILABLE">
                        {point.status === 'loading' ? 'Loading…' : 'Could not be loaded'}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Panel>
  );
}

/* ------------------------------------------------- covered-sales gross profit */

/**
 * Gross profit on the sales whose cost is fully recorded (D6). It sits beside, never in place of, the overall
 * gross profit above it, states its scope in its description, and discloses what it leaves out.
 */
function CoveredGrossProfitPanel({ covered }: { covered: Report['coveredGrossProfit'] }) {
  const view = coveredPanelView(covered);
  const money = (cents: string | null) =>
    figure(cents, cents === null ? 'UNAVAILABLE' : 'AVAILABLE');
  const hasFigures = view.kind === 'figures';
  const hasLeftOut = view.excludedRevenueCents !== null && (view.excludedSales ?? 0) > 0;
  return (
    <Panel id="financial-covered-profit" title={view.title} description={view.scope}>
      {view.message && <p className="luna-fp-explanation">{view.message}</p>}
      {(hasFigures || hasLeftOut) && (
        <dl className="luna-fp-list">
          {hasFigures && (
            <>
              <div className="luna-fp-row">
                <dt>Sales counted</dt>
                <dd>
                  <span className="luna-fp-value">
                    {view.includedSales} of {(view.includedSales ?? 0) + (view.excludedSales ?? 0)}{' '}
                    sales
                  </span>
                </dd>
              </div>
              <FigureRow label="Value of those sales" value={money(view.revenueCents)} />
              <FigureRow label="Less their cost of goods sold" value={money(view.cogsCents)} />
              <FigureRow
                label="Gross profit on these sales"
                value={money(view.grossProfitCents)}
                emphasis
                note={
                  view.marginPercent ? `Margin on these sales: ${view.marginPercent}` : undefined
                }
              />
            </>
          )}
          {hasLeftOut && (
            <>
              <FigureRow
                label={`Sales left out (${view.excludedSales})`}
                value={money(view.excludedRevenueCents)}
                note="Value of the sales whose cost is not fully recorded. They are not in the figures above."
              />
              {view.coveragePercent && (
                <div className="luna-fp-row">
                  <dt>Share of sales value counted</dt>
                  <dd>
                    <span className="luna-fp-value">{view.coveragePercent}</span>
                  </dd>
                </div>
              )}
            </>
          )}
        </dl>
      )}
      {view.reasons.length > 0 && (
        <>
          <p className="luna-fp-note">Why sales were left out:</p>
          <ul className="luna-fp-list">
            {view.reasons.map((reason) => (
              <li key={reason.label}>
                {reason.label}: {reason.saleCount} {reason.saleCount === 1 ? 'sale' : 'sales'}
              </li>
            ))}
          </ul>
        </>
      )}
      {view.inProgressNote && <p className="luna-fp-explanation">{view.inProgressNote}</p>}
      {hasLeftOut && (
        <p className="luna-fp-note">
          To have future sales counted, record what new stock cost when you add it (
          <Link to="/owner/stock?view=products">Stock</Link>). Stock that was already sold cannot be
          given a cost afterwards.
        </p>
      )}
    </Panel>
  );
}

/* -------------------------------------------------------------- breakdown */

function BreakdownPanels({ report }: { report: Report }) {
  const revenue = report.revenue;
  const sales = report.completeness.physicalSales;
  const digital = report.completeness.digitalSales;
  const cogs = report.physicalCogs;
  const expenses = report.operatingExpenses;
  const losses = report.inventoryLosses;
  const collections = report.collections;
  const salesNote = headlineMetrics(report).find((m) => m.id === 'physicalNetSales')!.explanation;
  const digitalNote = headlineMetrics(report).find(
    (m) => m.id === 'digitalTransactionValue',
  )!.explanation;
  const cogsMetric = headlineMetrics(report).find((m) => m.id === 'physicalCogs')!;
  const grossMetric = headlineMetrics(report).find((m) => m.id === 'physicalGrossProfit')!;
  const expenseNote = headlineMetrics(report).find(
    (m) => m.id === 'operatingExpenses',
  )!.explanation;
  const lossNote = inventoryLossExplanation(report);
  const tenderNote = tenderExplanation(report);
  const repaymentNote = creditRepaymentExplanation(report);
  return (
    <div className="luna-fp-breakdown">
      <Panel
        id="financial-physical-sales"
        title="Physical sales"
        description="Physical products only. Sales are counted on their session’s business date."
      >
        <dl className="luna-fp-list">
          <FigureRow
            label="Original sales"
            value={figure(revenue.physicalOriginalGrossCents, sales)}
          />
          <FigureRow
            label="Signed corrections"
            value={figure(revenue.signedCorrectionEffectsCents, sales)}
          />
          <FigureRow
            label="Less completed refunds"
            value={figure(revenue.completedRefundPrincipalCents, sales)}
            note="Refund principal deducted once, on the date each refund completed."
          />
          <FigureRow
            label="Physical net sales"
            value={figure(revenue.physicalNetRecognizedSalesCents, sales)}
            emphasis
          />
          <div className="luna-fp-row">
            <dt>Pending refunds</dt>
            <dd>
              <span className="luna-fp-value" data-state="UNAVAILABLE">
                Not deducted
              </span>
            </dd>
            <dd className="luna-fp-row-note">
              Refunds awaiting completion do not reduce sales and are not part of this report.{' '}
              <Link to="/owner/refunds">See Refunds</Link>
            </dd>
          </div>
        </dl>
        {salesNote && <p className="luna-fp-explanation">{salesNote}</p>}
      </Panel>

      <Panel
        id="financial-digital"
        title="Digital transactions"
        description={revenue.digitalDisclosure}
      >
        <dl className="luna-fp-list">
          <FigureRow
            label="Original digital transactions"
            value={figure(revenue.digitalOriginalGrossCents, digital)}
          />
          <FigureRow
            label="Signed corrections"
            value={figure(revenue.digitalSignedCorrectionEffectsCents, digital)}
          />
          <FigureRow
            label="Less completed refunds"
            value={figure(revenue.digitalCompletedRefundPrincipalCents, digital)}
          />
          <FigureRow
            label="Digital transaction value"
            value={figure(revenue.digitalTransactionValueCents, digital)}
            emphasis
          />
          <div className="luna-fp-row">
            <dt>Digital cost</dt>
            <dd>
              <span className="luna-fp-value" data-state="UNAVAILABLE">
                Not recorded
              </span>
            </dd>
            <dd className="luna-fp-row-note">
              Digital costs and commissions are not available, so digital transactions are kept out
              of physical sales and gross profit.
            </dd>
          </div>
        </dl>
        {digitalNote && <p className="luna-fp-explanation">{digitalNote}</p>}
      </Panel>

      <Panel
        id="financial-cost"
        title="Cost of goods sold and gross profit"
        description="Physical products only, from recorded inventory movement costs. Costs are never estimated from selling prices."
      >
        <dl className="luna-fp-list">
          <FigureRow
            label="Physical net sales"
            value={figure(revenue.physicalNetRecognizedSalesCents, sales)}
          />
          <FigureRow label="Less physical cost of goods sold" value={cogsMetric.value} />
          <FigureRow label="Physical gross profit" value={grossMetric.value} emphasis />
          <div className="luna-fp-row">
            <dt>Cost coverage</dt>
            <dd>
              <span className="luna-fp-value">
                {cogs.coveredCostEventCount} of {cogs.requiredCostEventCount} stock movements costed
              </span>
            </dd>
            {cogs.missingCostEventCount > 0 && (
              <dd className="luna-fp-row-note">
                {cogs.missingCostEventCount} without a recorded cost.
              </dd>
            )}
          </div>
          <div className="luna-fp-row">
            <dt>Inventory costing</dt>
            <dd>
              <span className="luna-fp-value">
                {cogs.costActivatedAt
                  ? `Active since ${formatOwnerTime(cogs.costActivatedAt)}`
                  : 'Not active'}
              </span>
            </dd>
          </div>
        </dl>
        {cogsMetric.explanation && <p className="luna-fp-explanation">{cogsMetric.explanation}</p>}
        {grossMetric.explanation && grossMetric.explanation !== cogsMetric.explanation && (
          <p className="luna-fp-explanation">{grossMetric.explanation}</p>
        )}
      </Panel>

      <CoveredGrossProfitPanel covered={report.coveredGrossProfit} />

      <Panel
        id="financial-expenses"
        title="Operating expenses"
        description="Operating categories only, including expenses recorded outside a session. Purchase transport stays an operating expense and is not in cost of goods sold."
      >
        <dl className="luna-fp-list">
          <FigureRow
            label={`Recorded expenses (${expenses.originalExpenseCount})`}
            value={figure(expenses.originalCents, expenses.availability)}
          />
          <FigureRow
            label={`Corrections (${expenses.correctionCount})`}
            value={figure(
              expenses.correctionDeltaCents,
              expenses.correctionReconciliation === 'MISMATCH'
                ? 'INTEGRITY_ERROR'
                : expenses.availability,
            )}
            note="Each correction counts once, on its own accounting date."
          />
          <FigureRow
            label="Operating expenses"
            value={figure(expenses.totalCents, expenses.availability)}
            emphasis
          />
        </dl>
        {expenseNote && <p className="luna-fp-explanation">{expenseNote}</p>}
        <p className="luna-fp-note">
          LUNA does not yet report a profit after operating expenses. Gross profit and operating
          expenses are shown side by side and are not subtracted from each other.
        </p>
      </Panel>

      <Panel id="financial-losses" title="Inventory losses" description={losses.disclosure}>
        <dl className="luna-fp-list">
          <FigureRow label="Write-offs" value={figure(losses.writeOffCents, losses.availability)} />
          <FigureRow
            label="Negative stock count adjustments"
            value={figure(losses.negativeCountAdjustmentCents, losses.availability)}
          />
          <FigureRow
            label="Conversion losses"
            value={figure(losses.conversionLossCents, losses.availability)}
          />
          <div className="luna-fp-row">
            <dt>Losses without a cost</dt>
            <dd>
              <span className="luna-fp-value">
                {losses.unknownCostCount === null ? 'Unknown' : losses.unknownCostCount}
              </span>
            </dd>
          </div>
        </dl>
        {lossNote && <p className="luna-fp-explanation">{lossNote}</p>}
      </Panel>

      <Panel
        id="financial-collections"
        title="Payments and customer credit"
        description="How sales were settled, and credit repayments collected. These explain cash and credit movements; they are not additional revenue."
      >
        <h3>Sales settled by payment type (physical and digital)</h3>
        <dl className="luna-fp-list">
          <FigureRow
            label="Cash"
            value={figure(collections.cashTenderEffectCents, collections.tenderQuality)}
          />
          <FigureRow
            label="Card"
            value={figure(collections.cardTenderEffectCents, collections.tenderQuality)}
          />
          <FigureRow
            label="Sold on customer credit"
            value={figure(collections.customerCreditTenderEffectCents, collections.tenderQuality)}
            note="Already counted in sales when sold."
          />
        </dl>
        <p className="luna-fp-row-note">Net of corrections and completed refund payouts.</p>
        {tenderNote && <p className="luna-fp-explanation">{tenderNote}</p>}
        <h3>Customer credit</h3>
        <dl className="luna-fp-list">
          <FigureRow
            label="Credit repayments collected"
            value={figure(
              collections.creditRepaymentsCollectedCents,
              collections.creditRepaymentAvailability,
            )}
            note="Money customers paid towards what they owed. Not revenue, and not added to sales again."
          />
        </dl>
        {repaymentNote && <p className="luna-fp-explanation">{repaymentNote}</p>}
      </Panel>
    </div>
  );
}

/* ----------------------------------------------------------- completeness */

function availabilityState(availability: Availability): Figure {
  return figure(availability === 'AVAILABLE' ? '0' : null, availability);
}

function CompletenessPanel({ report }: { report: Report }) {
  const reconciliation = report.reconciliation;
  return (
    <Panel
      id="financial-completeness"
      title="Completeness and limitations"
      description={`Every figure comes from one database snapshot taken ${formatOwnerTime(report.asOf)}.`}
    >
      <div className="luna-fp-table-wrap">
        <table className="luna-fp-table">
          <caption className="sr-only">Completeness of each part of the report</caption>
          <thead>
            <tr>
              <th scope="col">Part of the report</th>
              <th scope="col">Completeness</th>
            </tr>
          </thead>
          <tbody>
            {completenessRows(report).map((row) => (
              <tr key={row.component}>
                <th scope="row">{row.component}</th>
                <td>
                  <StateBadge value={availabilityState(row.availability)} />{' '}
                  <span className="luna-fp-row-note">
                    Reported as {AVAILABILITY_LABEL[row.availability].toLowerCase()}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Reconciliation checks</h3>
      <dl className="luna-fp-list luna-fp-list-compact">
        {(
          [
            ['Sales', reconciliation.sales],
            ['Physical sales cross-check', reconciliation.physicalSalesCrossCheck],
            ['Expense corrections', reconciliation.expenseCorrections],
            ['Inventory cost', reconciliation.profitability],
            ['Customer credit', reconciliation.credit],
          ] as const
        ).map(([label, state]) => (
          <div className="luna-fp-row" key={label}>
            <dt>{label}</dt>
            <dd>
              <span className="luna-fp-value" data-recon={state}>
                {RECONCILIATION_COPY[state]}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      {report.limitations.length > 0 && (
        <>
          <h3>Limitations reported for this period</h3>
          <ul className="luna-fp-limitations">
            {report.limitations.map((limitation) => (
              <li key={limitation}>{limitation}</li>
            ))}
          </ul>
        </>
      )}
      <details className="luna-fp-details">
        <summary>How these figures are sourced</summary>
        <ul className="luna-fp-limitations">
          {report.provenance.map((item) => (
            <li key={`${item.component}-${item.source}`}>
              <strong>{item.component}</strong>: {item.rule} ({item.source} v{item.contractVersion})
            </li>
          ))}
        </ul>
      </details>
    </Panel>
  );
}

/* ------------------------------------------------------------------- page */

function ReportContext({
  report,
  period,
  priorPeriod,
  shopName,
  refreshing,
}: {
  report: Report | undefined;
  period: ReportPeriod;
  priorPeriod: ReportPeriod;
  shopName: string | undefined;
  refreshing: boolean;
}) {
  return (
    <div className="luna-fp-context">
      <p className="luna-fp-period">
        <span className="luna-fp-period-label">Reporting</span>{' '}
        <strong>{formatPeriod(period)}</strong>{' '}
        <span className="luna-fp-muted">· {formatDayCount(periodLength(period))}</span>
      </p>
      <p className="luna-fp-muted">
        {shopName ? `${shopName} · ` : ''}Business dates in Johannesburg time · Compared with{' '}
        {formatPeriod(priorPeriod)}
      </p>
      {report && (
        <p className="luna-fp-muted">
          <span className="luna-fp-chip" data-period-status={report.period.status}>
            {PERIOD_STATUS_COPY[report.period.status]}
          </span>{' '}
          {report.period.sessionCount === 1
            ? '1 trading session'
            : `${report.period.sessionCount} trading sessions`}{' '}
          · As of {formatOwnerTime(report.asOf)}
          {refreshing ? ' · Updating…' : ''}
        </p>
      )}
    </div>
  );
}

export default function OwnerFinancialPerformancePage() {
  const { account } = useAccess();
  const [search, setSearch] = useSearchParams();
  const today = johannesburgBusinessDate();
  const selection = selectionFromSearch(search, today);
  const period = selectedPeriod(selection);
  const priorPeriod = period ? precedingPeriod(period) : null;
  const current = useFinancialPerformance(period);
  const prior = useFinancialPerformance(priorPeriod);
  const periodText = period ? formatPeriod(period) : null;
  const choosePreset = (id: string) => {
    const next = new URLSearchParams(search);
    next.set('view', 'performance');
    next.set('period', id);
    next.delete('from');
    next.delete('to');
    setSearch(next);
  };
  const chooseCustom = (from: string, to: string) => {
    const next = new URLSearchParams(search);
    next.set('view', 'performance');
    next.set('period', 'custom');
    next.set('from', from);
    next.set('to', to);
    setSearch(next);
  };
  const retry = () => {
    void current.refetch();
    if (prior.isError) void prior.refetch();
  };

  // A server denial or expired sign-in on either read withholds every figure, including ones
  // loaded before the denial; they stay in memory only until the next successful read replaces them.
  const denial = isAccessDenial(current.error)
    ? current.error
    : isAccessDenial(prior.error)
      ? prior.error
      : null;
  const report = denial ? undefined : current.data;
  const offline = current.isPending && current.fetchStatus === 'paused';
  const announcement = !periodText
    ? ''
    : report
      ? `Financial performance loaded for ${periodText}.`
      : denial || current.isError
        ? `Financial performance for ${periodText} did not load.`
        : current.fetchStatus === 'fetching'
          ? `Loading financial performance for ${periodText}.`
          : '';

  const priorState: 'loading' | 'failed' | 'offline' | 'ready' = prior.data
    ? 'ready'
    : prior.isError
      ? 'failed'
      : prior.fetchStatus === 'paused'
        ? 'offline'
        : 'loading';
  const changes = report ? metricChanges(report, prior.data) : null;

  return (
    <div className="owner-page luna-fp">
      <OwnerPageTitle>Financial Performance</OwnerPageTitle>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      <section
        className="owner-card luna-panel luna-fp-head"
        aria-labelledby="financial-period-title"
      >
        <h2 id="financial-period-title">Period</h2>
        <PeriodControls
          selection={selection}
          today={today}
          onPreset={choosePreset}
          onCustom={chooseCustom}
        />
        {period && priorPeriod && (
          <ReportContext
            report={report}
            period={period}
            priorPeriod={priorPeriod}
            shopName={account?.shopName}
            refreshing={current.isFetching && !current.isPending}
          />
        )}
      </section>

      {!period && (
        <section className="owner-card luna-panel luna-fp-failure" role="status">
          <h2>Choose a valid period</h2>
          <p>Correct the custom range above to load financial performance.</p>
        </section>
      )}

      {period && offline && <OfflineNotice />}
      {period && denial !== null && <ReadFailure error={denial} onRetry={retry} />}
      {period && denial === null && current.isError && !report && (
        <ReadFailure error={current.error} onRetry={retry} />
      )}
      {period && current.isPending && !offline && (
        <section aria-busy="true" aria-label="Loading financial performance">
          <p className="luna-fp-inline-status" role="status">
            Loading figures for {formatPeriod(period)}…
          </p>
          <SummarySkeleton />
        </section>
      )}

      {period && priorPeriod && report && changes && (
        <>
          {current.isError && (
            <p className="luna-fp-inline-status" role="alert">
              The latest update did not load; figures shown are as of {formatOwnerTime(report.asOf)}
              .{' '}
              <button type="button" className="luna-fp-link-button" onClick={retry}>
                Try again
              </button>
            </p>
          )}
          <StatusBanner report={report} />
          <section aria-labelledby="financial-summary-title" className="luna-fp-summary">
            <h2 id="financial-summary-title" className="sr-only">
              Summary
            </h2>
            <div className="luna-fp-metrics">
              {headlineMetrics(report).map((metric) => (
                <MetricCard
                  key={metric.id}
                  metric={metric}
                  change={prior.data ? changes[metric.id] : null}
                />
              ))}
            </div>
          </section>
          <ComparisonPanel
            report={report}
            prior={prior.data}
            priorPeriod={priorPeriod}
            priorState={priorState}
            onRetry={() => void prior.refetch()}
          />
          <TrendPanel period={period} enabled={current.isSuccess || Boolean(report)} />
          <BreakdownPanels report={report} />
          <CompletenessPanel report={report} />
        </>
      )}
    </div>
  );
}
