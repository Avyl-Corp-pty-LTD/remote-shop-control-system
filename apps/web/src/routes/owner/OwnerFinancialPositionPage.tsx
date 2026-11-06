import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import type { OwnerFinancialPositionV1 } from '@avyl/sync-contracts';
import { useAccess } from '../../auth/useAccess';
import { OwnerPageTitle } from './OwnerPageTitle';
import {
  isPositionAccessDenial,
  isValidBusinessDate,
  readErrorCode,
  useFinancialPosition,
} from './use-financial-position';

type Classification = OwnerFinancialPositionV1['completeness']['classification'];

function johannesburgToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function formatBusinessDate(value: string): string {
  if (!isValidBusinessDate(value, '9999-12-31')) return value;
  return new Intl.DateTimeFormat('en-ZA', {
    timeZone: 'Africa/Johannesburg',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${value}T12:00:00Z`));
}

function formatCents(value: string): string {
  const cents = BigInt(value);
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const whole = absolute / 100n;
  const fraction = String(absolute % 100n).padStart(2, '0');
  const grouped = new Intl.NumberFormat('en-ZA', { maximumFractionDigits: 0 }).format(whole);
  return `${negative ? '\u2212' : ''}R\u00a0${grouped}.${fraction}`;
}

function ClassificationBadge({ value }: { value: Classification }) {
  const label = value[0] + value.slice(1).toLowerCase();
  return (
    <span className={`luna-position-status luna-position-status-${value.toLowerCase()}`}>
      {label}
    </span>
  );
}

function AmountRow({ label, amount }: { label: string; amount: string | null }) {
  return (
    <div className="luna-position-row">
      <dt>{label}</dt>
      <dd>
        {amount === null ? (
          <span className="luna-position-unknown">Not reported</span>
        ) : (
          formatCents(amount)
        )}
      </dd>
    </div>
  );
}

function CountRow({ label, count }: { label: string; count: number | null }) {
  return (
    <div className="luna-position-row">
      <dt>{label}</dt>
      <dd>
        {count === null ? <span className="luna-position-unknown">Not reported</span> : count}
      </dd>
    </div>
  );
}

function PositionSection({
  id,
  title,
  classification,
  reasons,
  children,
}: {
  id: string;
  title: string;
  classification: Classification;
  reasons: readonly string[];
  children: React.ReactNode;
}) {
  return (
    <section className="luna-position-panel" aria-labelledby={`${id}-title`}>
      <div className="luna-position-section-heading">
        <h2 id={`${id}-title`}>{title}</h2>
        <ClassificationBadge value={classification} />
      </div>
      {children}
      {reasons.length > 0 && (
        <ul className="luna-position-explanations" aria-label={`${title} completeness explanation`}>
          {reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PositionReport({ report }: { report: OwnerFinancialPositionV1 }) {
  const cash = report.cash;
  const credit = report.customerReceivables;
  const inventory = report.inventory;
  const obligations = report.recordedObligations;
  const countStatus = {
    NOT_COUNTED: 'No verified count recorded',
    NOT_APPLICABLE: 'Count not applicable',
    OPEN: 'Count review open',
    CLOSED: 'Count review closed',
  }[cash.verifiedCountReviewStatus];

  return (
    <>
      <section
        className={`luna-position-completeness luna-position-completeness-${report.completeness.classification.toLowerCase()}`}
        aria-labelledby="position-completeness-title"
      >
        <div>
          <p className="luna-position-eyebrow">Overall completeness</p>
          <h2 id="position-completeness-title">
            <ClassificationBadge value={report.completeness.classification} />
          </h2>
        </div>
        {report.completeness.reasons.length > 0 ? (
          <ul>
            {report.completeness.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : (
          <p>All reported components meet their current completeness criteria.</p>
        )}
      </section>

      <div className="luna-position-grid">
        <PositionSection
          id="position-cash"
          title="Cash and custody"
          classification={cash.classification}
          reasons={cash.reasons}
        >
          <dl className="luna-position-rows">
            <AmountRow label="Recorded receipts" amount={cash.recordedReceiptsCents} />
            <AmountRow label="Recorded outflows" amount={cash.recordedOutflowsCents} />
            <AmountRow label="Recorded net movement" amount={cash.recordedNetMovementCents} />
            <AmountRow label="Cash handed to custody" amount={cash.handedOverToCustodyCents} />
            <AmountRow label="Unreviewed custody" amount={cash.unreviewedCustodyCents} />
            <AmountRow label="Physical cash on hand" amount={cash.physicalCashOnHandCents} />
            <AmountRow label="Verified count expected" amount={cash.verifiedCountExpectedCents} />
            <AmountRow label="Verified count variance" amount={cash.verifiedCountVarianceCents} />
          </dl>
          <p className="luna-position-context">
            {countStatus}
            {cash.verifiedCountAt
              ? ` · ${new Intl.DateTimeFormat('en-ZA', { timeZone: 'Africa/Johannesburg', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(cash.verifiedCountAt))}`
              : ''}
          </p>
        </PositionSection>

        <PositionSection
          id="position-receivables"
          title="Customer receivables"
          classification={credit.classification}
          reasons={credit.reasons}
        >
          <dl className="luna-position-rows">
            <AmountRow label="Outstanding customer credit" amount={credit.outstandingCents} />
            <CountRow label="Open obligations" count={credit.openObligationCount} />
            <CountRow label="Customers with balances" count={credit.customerCount} />
          </dl>
          <p className="luna-position-context">
            Recorded customer obligations as of the selected business date.
          </p>
        </PositionSection>

        <PositionSection
          id="position-inventory"
          title="Inventory carrying value"
          classification={inventory.classification}
          reasons={inventory.reasons}
        >
          <dl className="luna-position-rows">
            <AmountRow label="Historical carrying value" amount={inventory.carryingValueCents} />
            <AmountRow label="Known-cost subtotal" amount={inventory.knownCostSubtotalCents} />
            <CountRow label="Products without known cost" count={inventory.uncostedProductCount} />
          </dl>
          {!inventory.historicalValuationSupported && (
            <p className="luna-position-context">
              Historical carrying value is unavailable for this date.
            </p>
          )}
        </PositionSection>

        <PositionSection
          id="position-obligations"
          title="Recorded obligations"
          classification={obligations.classification}
          reasons={obligations.reasons}
        >
          <dl className="luna-position-rows">
            <AmountRow label="Recorded total" amount={obligations.totalCents} />
          </dl>
          {obligations.categories.length > 0 ? (
            <div className="luna-position-categories">
              <h3>Included categories</h3>
              <ul>
                {obligations.categories.map((category) => (
                  <li key={category}>{category}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="luna-position-context">
              No recorded obligation categories are available.
            </p>
          )}
        </PositionSection>
      </div>

      <section className="luna-position-limitations" aria-labelledby="position-limitations-title">
        <h2 id="position-limitations-title">What this view covers</h2>
        {report.limitations.length > 0 ? (
          <ul>
            {report.limitations.map((limitation) => (
              <li key={limitation}>{limitation}</li>
            ))}
          </ul>
        ) : (
          <p>This is an operational position view, not a balance sheet.</p>
        )}
        <p className="luna-position-context">
          This screen does not calculate net worth, owner equity, or a complete balance sheet.
        </p>
      </section>
    </>
  );
}

function PositionFailure({ error, retry }: { error: unknown; retry: () => void }) {
  if (readErrorCode(error) === 'AUTHENTICATION_EXPIRED')
    return (
      <section className="luna-position-message" role="alert">
        <h2>Sign-in expired</h2>
        <p>Sign in again to verify Owner access before viewing financial information.</p>
        <Link to="/sign-in">Sign in again</Link>
      </section>
    );
  if (readErrorCode(error) === 'NOT_AUTHORIZED')
    return (
      <section className="luna-position-message" role="alert">
        <h2>Owner access could not be confirmed</h2>
        <p>
          No financial position figures are shown. Check this account’s shop access, then try again.
        </p>
        <button type="button" onClick={retry}>
          Retry
        </button>
      </section>
    );
  if (readErrorCode(error) === 'INVALID_AS_OF_DATE')
    return (
      <section className="luna-position-message" role="alert">
        <h2>Choose a valid business date</h2>
        <p>Select a date no later than today in Africa/Johannesburg.</p>
      </section>
    );
  return (
    <section className="luna-position-message" role="alert">
      <h2>Financial position unavailable</h2>
      <p>
        The reader could not return a validated position for this shop and date. No unverified
        figures are shown.
      </p>
      <button type="button" onClick={retry}>
        Retry
      </button>
    </section>
  );
}

export default function OwnerFinancialPositionPage() {
  const { account } = useAccess();
  const [search, setSearch] = useSearchParams();
  const today = useMemo(() => johannesburgToday(), []);
  const asOf = search.get('asOf') ?? today;
  const validDate = isValidBusinessDate(asOf, today);
  const query = useFinancialPosition(validDate ? asOf : null);
  const denial = isPositionAccessDenial(query.error);
  const report = denial ? undefined : query.data;
  const retry = () => void query.refetch();
  const updateDate = (value: string) => {
    const next = new URLSearchParams(search);
    if (value) next.set('asOf', value);
    else next.delete('asOf');
    setSearch(next);
  };

  return (
    <div className="owner-page luna-financial-position">
      <OwnerPageTitle>Financial Position</OwnerPageTitle>
      <section className="luna-position-toolbar" aria-labelledby="position-date-heading">
        <div>
          <p className="luna-position-eyebrow">Owner view · ZAR</p>
          <h2 id="position-date-heading">
            Position as at {validDate ? formatBusinessDate(asOf) : 'selected date'}
          </h2>
        </div>
        <label htmlFor="position-as-of">As-of business date</label>
        <input
          id="position-as-of"
          type="date"
          value={asOf}
          max={today}
          onChange={(event) => updateDate(event.currentTarget.value)}
        />
        <button
          type="button"
          className="luna-position-refresh"
          onClick={retry}
          disabled={!validDate || query.isFetching}
        >
          <RefreshCw aria-hidden="true" />
          {query.isFetching && !query.isPending ? 'Updating…' : 'Refresh'}
        </button>
      </section>

      {!validDate && (
        <section className="luna-position-message" role="alert">
          <h2>Choose a valid business date</h2>
          <p>Select a real date no later than today in Africa/Johannesburg.</p>
        </section>
      )}
      {validDate && query.fetchStatus === 'paused' && query.isPending && (
        <section className="luna-position-message" role="status">
          <h2>Internet connection needed</h2>
          <p>Connect to the internet, then retry this Owner-only read.</p>
          <button type="button" onClick={retry}>
            Retry
          </button>
        </section>
      )}
      {validDate && denial && <PositionFailure error={query.error} retry={retry} />}
      {validDate && !denial && query.isError && !report && (
        <PositionFailure error={query.error} retry={retry} />
      )}
      {validDate && query.isPending && query.fetchStatus !== 'paused' && (
        <section
          className="luna-position-loading"
          aria-busy="true"
          aria-label="Loading financial position"
        >
          <p role="status">Loading the recorded position for {formatBusinessDate(asOf)}…</p>
          <div />
          <div />
          <div />
        </section>
      )}
      {validDate && report && (
        <>
          {query.isError && (
            <p className="luna-position-stale" role="status">
              The latest refresh failed. The last validated figures remain dated{' '}
              {formatBusinessDate(report.asOfBusinessDate)}.{' '}
              <button type="button" onClick={retry}>
                Try again
              </button>
            </p>
          )}
          <p className="luna-position-report-meta">
            {account?.shopName ?? 'Your shop'} · Snapshot recorded{' '}
            {new Intl.DateTimeFormat('en-ZA', {
              timeZone: 'Africa/Johannesburg',
              dateStyle: 'medium',
              timeStyle: 'short',
            }).format(new Date(report.snapshotAt))}
          </p>
          <PositionReport report={report} />
        </>
      )}
      <p className="sr-only" aria-live="polite">
        {report
          ? `Financial position loaded for ${formatBusinessDate(report.asOfBusinessDate)}.`
          : query.isError
            ? 'Financial position did not load.'
            : ''}
      </p>
    </div>
  );
}
