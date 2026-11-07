import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { OwnerShopAnalyticsV1 } from '@avyl/sync-contracts';
import { OwnerPageTitle } from './OwnerPageTitle';
import {
  addDays,
  daysBetween,
  isIsoDate,
  johannesburgBusinessDate,
} from './financial-performance-periods';
import { OwnerShopAnalyticsReadError } from '../../data/remote/owner-shop-analytics';
import { useShopAnalytics } from './use-shop-analytics';
import '../../styles/luna-shop-analytics.css';

function money(value: string | null): string {
  if (value === null) return 'Unavailable';
  const cents = BigInt(value);
  const abs = cents < 0n ? -cents : cents;
  const whole = new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 0 }).format(abs / 100n);
  return `${cents < 0n ? '−' : ''}R\u00a0${whole}.${String(abs % 100n).padStart(2, '0')}`;
}

function quantity(value: string | null, unit?: string): string {
  if (value === null) return 'Unavailable';
  const formatted = new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 3 }).format(
    Number(value),
  );
  return unit ? `${formatted} ${unit}` : formatted;
}

function dayLabel(value: string): string {
  return new Intl.DateTimeFormat('en-ZA', {
    timeZone: 'Africa/Johannesburg',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(`${value}T12:00:00Z`));
}

function percent(value: string | null): string {
  if (value === null) return 'Not comparable';
  const bps = BigInt(value);
  return `${bps < 0n ? '−' : '+'}${(bps < 0n ? -bps : bps) / 100n}.${String((bps < 0n ? -bps : bps) % 100n).padStart(2, '0')}%`;
}

function contribution(value: string | null): string {
  if (value === null) return 'Unavailable';
  const bps = BigInt(value);
  return `${bps / 100n}.${String(bps % 100n).padStart(2, '0')}%`;
}

function Status({ value }: { value: string }) {
  const label = value[0] + value.slice(1).toLowerCase();
  return (
    <span className={`luna-analytics-status luna-analytics-status-${value.toLowerCase()}`}>
      {label}
    </span>
  );
}

function AnalyticsReport({ report }: { report: OwnerShopAnalyticsV1 }) {
  const chartMax = report.sales.trend.reduce((max, item) => {
    const amount = item.salesCents === null ? 0n : BigInt(item.salesCents);
    return amount > max ? amount : max;
  }, 0n);
  const tenderTotal = report.payments.tenders.reduce(
    (sum, item) => sum + BigInt(item.amountCents),
    0n,
  );
  const tenderBps = (amount: string) =>
    tenderTotal > 0n ? Number((BigInt(amount) * 10_000n) / tenderTotal) / 100 : 0;

  return (
    <>
      <section
        className="luna-analytics-completeness"
        aria-labelledby="analytics-completeness-title"
      >
        <div>
          <p className="luna-analytics-eyebrow">Data completeness</p>
          <h2 id="analytics-completeness-title">
            <Status value={report.completeness.classification} />
          </h2>
        </div>
        <ul>
          {report.completeness.reasons.length ? (
            report.completeness.reasons.map((reason) => <li key={reason}>{reason}</li>)
          ) : (
            <li>All displayed sections meet their current evidence checks.</li>
          )}
        </ul>
      </section>

      <section className="luna-analytics-summary" aria-label="Selected period summary">
        <article>
          <span>Net physical sales</span>
          <strong>{money(report.sales.salesCents)}</strong>
          <Status value={report.sales.status} />
        </article>
        <article>
          <span>Sales transactions</span>
          <strong>{report.sales.transactionCount ?? 'Unavailable'}</strong>
          <small>Original physical sales</small>
        </article>
        <article>
          <span>Average transaction</span>
          <strong>{money(report.sales.averageTransactionCents)}</strong>
          <small>Only when transaction count is above zero</small>
        </article>
        <article>
          <span>Reporting window</span>
          <strong>{report.period.sessionCount}</strong>
          <small>Trading sessions · Johannesburg dates</small>
        </article>
      </section>

      <section className="luna-analytics-panel" aria-labelledby="analytics-sales-title">
        <div className="luna-analytics-heading">
          <div>
            <p className="luna-analytics-eyebrow">Sales trends</p>
            <h2 id="analytics-sales-title">
              Net sales by {report.period.granularity.toLowerCase()}
            </h2>
          </div>
          <Status value={report.sales.status} />
        </div>
        <div
          className="luna-analytics-chart"
          role="img"
          aria-label={`Net physical sales chart with ${report.sales.trend.length} reporting buckets`}
        >
          {report.sales.trend.map((bucket) => {
            const value = bucket.salesCents === null ? 0n : BigInt(bucket.salesCents);
            const width =
              chartMax > 0n ? Number(((value > 0n ? value : 0n) * 10_000n) / chartMax) / 100 : 0;
            return (
              <div
                className="luna-analytics-chart-row"
                key={`${bucket.from}-${bucket.toExclusive}`}
              >
                <span>{dayLabel(bucket.from)}</span>
                <div className="luna-analytics-bar-track">
                  <div
                    className="luna-analytics-bar"
                    style={{ width: `${Math.min(width, 100)}%` }}
                  />
                </div>
                <strong>{money(bucket.salesCents)}</strong>
              </div>
            );
          })}
        </div>
        <div className="luna-analytics-table-wrap">
          <table>
            <caption>Accessible sales trend values</caption>
            <thead>
              <tr>
                <th scope="col">From</th>
                <th scope="col">Sales</th>
                <th scope="col">Transactions</th>
                <th scope="col">Average</th>
                <th scope="col">Evidence</th>
              </tr>
            </thead>
            <tbody>
              {report.sales.trend.map((bucket) => (
                <tr key={`${bucket.from}-summary`}>
                  <th scope="row">{dayLabel(bucket.from)}</th>
                  <td>{money(bucket.salesCents)}</td>
                  <td>{bucket.transactionCount ?? 'Unavailable'}</td>
                  <td>{money(bucket.averageTransactionCents)}</td>
                  <td>
                    <Status value={bucket.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="luna-analytics-panel" aria-labelledby="analytics-comparison-title">
        <div className="luna-analytics-heading">
          <div>
            <p className="luna-analytics-eyebrow">Period comparison</p>
            <h2 id="analytics-comparison-title">
              Compared with {dayLabel(report.comparison.priorPeriodFrom)} –{' '}
              {dayLabel(addDays(report.comparison.priorPeriodToExclusive, -1))}
            </h2>
          </div>
          <Status value={report.comparison.status} />
        </div>
        <dl className="luna-analytics-comparison">
          <div>
            <dt>Sales movement</dt>
            <dd>
              {money(report.comparison.salesDeltaCents)}
              <small>{percent(report.comparison.salesChangeBasisPoints)}</small>
            </dd>
          </div>
          <div>
            <dt>Transaction movement</dt>
            <dd>
              {report.comparison.transactionsDelta ?? 'Unavailable'}
              <small>Change in original physical sale count</small>
            </dd>
          </div>
          <div>
            <dt>Units movement</dt>
            <dd>
              {quantity(report.comparison.unitsSoldDelta)}
              <small>Unavailable when source evidence is not comparable</small>
            </dd>
          </div>
        </dl>
        {['INCOMPLETE', 'LIVE_REVISABLE'].includes(report.period.status) && (
          <p className="luna-analytics-note">
            This period is still trading or remains revisable. Figures can change as the business
            date is finalized.
          </p>
        )}
      </section>

      <section className="luna-analytics-panel" aria-labelledby="analytics-products-title">
        <div className="luna-analytics-heading">
          <div>
            <p className="luna-analytics-eyebrow">Product analysis</p>
            <h2 id="analytics-products-title">Physical product performance</h2>
          </div>
          <Status value={report.products.status} />
        </div>
        <p className="luna-analytics-note">
          Ranked by refund-adjusted sales value. Product identifiers remain stable when catalogue
          names change. Product cost and margin are not available.
        </p>
        <div className="luna-analytics-table-wrap">
          <table>
            <caption>Products ranked by net sales value</caption>
            <thead>
              <tr>
                <th scope="col">Rank</th>
                <th scope="col">Product</th>
                <th scope="col">Units</th>
                <th scope="col">Net sales</th>
                <th scope="col">Contribution</th>
                <th scope="col">Cost</th>
                <th scope="col">Catalogue</th>
              </tr>
            </thead>
            <tbody>
              {report.products.items.length ? (
                report.products.items.map((item) => (
                  <tr key={`${item.productId}-${item.unitCode}`}>
                    <td>{item.rank}</td>
                    <th scope="row">{item.name}</th>
                    <td>{quantity(item.unitsSold, item.unitCode)}</td>
                    <td>{money(item.salesCents)}</td>
                    <td>{contribution(item.contributionBps)}</td>
                    <td>Unavailable</td>
                    <td>{item.active ? 'Active' : 'Archived'}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={7}>No product sales are available for this period.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="luna-analytics-panel" aria-labelledby="analytics-payments-title">
        <div className="luna-analytics-heading">
          <div>
            <p className="luna-analytics-eyebrow">Payment mix</p>
            <h2 id="analytics-payments-title">Original sale tender</h2>
          </div>
          <Status value={report.payments.status} />
        </div>
        <p className="luna-analytics-note">
          Gross original tender basis. Cash and card come from recorded payment rows; customer
          credit comes from the checked credit ledger. Refunds, repayments, and digital transaction
          value are excluded.
        </p>
        <ul className="luna-analytics-payment-list">
          {report.payments.status === 'UNAVAILABLE' ? (
            <li>Recorded sale tender is unavailable for this period.</li>
          ) : report.payments.tenders.length ? (
            report.payments.tenders.map((tender) => (
              <li key={tender.method}>
                <span>{tender.method}</span>
                <div className="luna-analytics-bar-track">
                  <div
                    className="luna-analytics-bar"
                    style={{ width: `${tenderBps(tender.amountCents)}%` }}
                  />
                </div>
                <strong>{money(tender.amountCents)}</strong>
              </li>
            ))
          ) : (
            <li>Payment mix is unavailable for this period.</li>
          )}
        </ul>
      </section>

      <section className="luna-analytics-panel" aria-labelledby="analytics-inventory-title">
        <div className="luna-analytics-heading">
          <div>
            <p className="luna-analytics-eyebrow">Inventory movement</p>
            <h2 id="analytics-inventory-title">Recorded quantity events</h2>
          </div>
          <Status value={report.inventory.status} />
        </div>
        <p className="luna-analytics-note">
          Quantities use each product’s native unit. Receipts, sales, write-offs, count adjustments
          and other movement facts are separate. No purchase amount or shrinkage explanation is
          inferred.
        </p>
        <div className="luna-analytics-table-wrap">
          <table>
            <caption>Inventory movements and ledger-derived remaining quantity</caption>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">Received</th>
                <th scope="col">Sold</th>
                <th scope="col">Written off</th>
                <th scope="col">Count adjustment</th>
                <th scope="col">Other</th>
                <th scope="col">Remaining</th>
              </tr>
            </thead>
            <tbody>
              {report.inventory.items.length ? (
                report.inventory.items.map((item) => (
                  <tr key={item.productId}>
                    <th scope="row">{item.name}</th>
                    <td>{quantity(item.received, item.unitCode)}</td>
                    <td>{quantity(item.sold, item.unitCode)}</td>
                    <td>{quantity(item.writtenOff, item.unitCode)}</td>
                    <td>{quantity(item.countAdjustment, item.unitCode)}</td>
                    <td>{quantity(item.otherAdjustment, item.unitCode)}</td>
                    <td>{quantity(item.remainingQuantity, item.unitCode)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={7}>
                    No recorded inventory movements are available for this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {report.inventory.truncated && (
          <p className="luna-analytics-note">
            Showing the first 1,000 products by name. Inventory totals are incomplete.
          </p>
        )}
      </section>

      <p className="luna-analytics-footnote">
        Report snapshot:{' '}
        {new Intl.DateTimeFormat('en-ZA', {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: 'Africa/Johannesburg',
        }).format(new Date(report.asOf))}
        . Currency: {report.currency}. {report.limitations.join(' ')}
      </p>
    </>
  );
}

export default function OwnerShopAnalyticsPage() {
  const today = johannesburgBusinessDate();
  const [fromDate, setFromDate] = useState(() => addDays(today, -30));
  const [toDate, setToDate] = useState(() => addDays(today, -1));
  const [granularity, setGranularity] = useState<'DAY' | 'WEEK' | 'MONTH'>('DAY');
  const exclusiveEnd = useMemo(() => (isIsoDate(toDate) ? addDays(toDate, 1) : ''), [toDate]);
  const isValid =
    isIsoDate(fromDate) &&
    isIsoDate(toDate) &&
    fromDate <= toDate &&
    daysBetween(fromDate, exclusiveEnd) <= 366 &&
    toDate <= today;
  const period = isValid ? { fromDate, toDateExclusive: exclusiveEnd, granularity } : null;
  const query = useShopAnalytics(period);
  const readError =
    query.accessLoss ?? (query.error instanceof OwnerShopAnalyticsReadError ? query.error : null);

  return (
    <div className="owner-page luna-shop-analytics">
      <OwnerPageTitle>Shop analytics</OwnerPageTitle>
      <p className="luna-analytics-intro">
        Understand sales, product performance, tender and stock movement across trading dates.
      </p>
      <section className="luna-analytics-filters" aria-label="Reporting period controls">
        <label>
          From business date
          <input
            type="date"
            value={fromDate}
            max={today}
            onChange={(event) => setFromDate(event.currentTarget.value)}
          />
        </label>
        <label>
          Through business date
          <input
            type="date"
            value={toDate}
            max={today}
            onChange={(event) => setToDate(event.currentTarget.value)}
          />
        </label>
        <label>
          Trend buckets
          <select
            value={granularity}
            onChange={(event) => setGranularity(event.currentTarget.value as typeof granularity)}
          >
            <option value="DAY">Daily</option>
            <option value="WEEK">Weekly</option>
            <option value="MONTH">Monthly</option>
          </select>
        </label>
        <button
          type="button"
          onClick={() => void query.refetch()}
          disabled={!isValid || query.isFetching}
        >
          Refresh
        </button>
      </section>
      {!isValid && (
        <p role="alert" className="luna-analytics-alert">
          Choose valid Johannesburg business dates no more than 366 days apart, ending today or
          earlier.
        </p>
      )}
      {query.isPending && isValid && (
        <p role="status" className="luna-analytics-loading">
          Loading shop analytics…
        </p>
      )}
      {query.isFetching && !query.isPending && (
        <p role="status" className="luna-analytics-refreshing">
          Refreshing this report…
        </p>
      )}
      {readError && (
        <section className="luna-analytics-error" role="alert">
          <h2>
            {readError.code === 'NOT_AUTHORIZED'
              ? 'Shop access changed'
              : readError.code === 'AUTHENTICATION_EXPIRED'
                ? 'Sign-in expired'
                : readError.code === 'INVALID_PERIOD'
                  ? 'Reporting period unavailable'
                  : 'Analytics could not load'}
          </h2>
          <p>
            {readError.code === 'NOT_AUTHORIZED'
              ? 'Your Owner access to this shop is no longer available.'
              : readError.code === 'AUTHENTICATION_EXPIRED'
                ? 'Sign in again to view Owner analytics.'
                : readError.code === 'INVALID_PERIOD'
                  ? 'Choose dates within the supported reporting range.'
                  : 'The report is temporarily unavailable. Try again.'}
          </p>
          {readError.code === 'AUTHENTICATION_EXPIRED' && (
            <Link to="/sign-in">Return to sign in</Link>
          )}
          {readError.code !== 'NOT_AUTHORIZED' && (
            <button type="button" onClick={() => void query.refetch()}>
              Try again
            </button>
          )}
        </section>
      )}
      {!query.isPending && !readError && query.data && <AnalyticsReport report={query.data} />}
    </div>
  );
}
