import { Suspense, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { CircleAlert, CircleCheck, Clock, LayoutDashboard, UsersRound, Wallet } from 'lucide-react';
import type { OwnerCreditSummary } from '@avyl/sync-contracts';
import { getSupabaseClient } from '../../data/remote/client';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { OwnerPageTitle } from './OwnerPageTitle';
import { Money } from './OwnerMoney';
import { formatOwnerTime } from './owner-formatters';
import { useOwnerRead } from './use-owner-read';
import { creditCustomersSections } from './owner-navigation';
import {
  InfoRow,
  MetricCard,
  MetricSkeleton,
  StatePanel,
  WorkspacePanel,
} from './owner-workspace-ui';

/*
 * Credit Customers: customer registration, credit access and outstanding balances in one Owner
 * workspace. Each section reuses the existing readers and writers:
 *   Overview  – owner_credit_summary (current receivables position)
 *   Customers – owner_customer_management / owner_register_customer / set_customer_credit_access
 *   Credit    – owner_credit_customers_page_v1 (paged outstanding balances) + owner_credit_summary
 * Nothing here computes money: every amount and count is shown exactly as a reader returns it.
 */

function readClient() {
  const client = getSupabaseClient();
  if (client.kind !== 'ready') throw new Error('Owner information is unavailable.');
  return client.client;
}

const sectionIcons = { overview: LayoutDashboard, customers: UsersRound, credit: Wallet } as const;

export default function OwnerCreditCustomersPage() {
  return (
    <div className="owner-page luna-fp luna-credit-customers">
      <OwnerPageTitle>Credit Customers</OwnerPageTitle>
      <p className="luna-ws-intro">
        Manage customer registration, credit access and outstanding balances.
      </p>
      <nav className="luna-cc-tabs" aria-label="Credit Customers sections">
        <ul>
          {creditCustomersSections.map(({ id, label, path }) => {
            const Icon = sectionIcons[id];
            return (
              <li key={id}>
                <NavLink to={path} className="luna-cc-tab">
                  <Icon aria-hidden="true" />
                  {label}
                </NavLink>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="luna-cc-content">
        <Suspense
          fallback={
            <p className="luna-fp-inline-status" role="status">
              Loading…
            </p>
          }
        >
          <Outlet />
        </Suspense>
      </div>
    </div>
  );
}

const qualityCopy: Record<string, string> = {
  GOOD: 'Good',
  INCOMPLETE: 'Incomplete',
  NEEDS_ATTENTION: 'Needs attention',
  UNKNOWN: 'Unknown',
};

function useCreditSummary() {
  return useOwnerRead('credit', null, (shop) => ownerDashboardReads.credit(readClient(), shop));
}

function countText(value: number | null, singular: string, plural: string) {
  if (value === null) return 'Unavailable';
  return `${value} ${value === 1 ? singular : plural}`;
}

/** Shared states for the credit summary: never shows R0.00 for a failed or unavailable read. */
function SummaryStates({
  read,
  label,
}: {
  read: ReturnType<typeof useCreditSummary>;
  label: string;
}) {
  const offline = read.isPending && read.fetchStatus === 'paused';
  const retry = (
    <button type="button" className="luna-fp-button" onClick={() => void read.refresh()}>
      Try again
    </button>
  );
  if (offline)
    return (
      <StatePanel kind="offline" title="You are offline">
        <p>Credit information will load when this device is back online.</p>
      </StatePanel>
    );
  if (read.isLoading) return <MetricSkeleton count={3} label={label} />;
  if (read.isError && !read.data)
    return (
      <StatePanel kind="failure" title="Credit information could not be loaded" action={retry}>
        <p>
          LUNA couldn’t confirm the shop’s credit position. No amounts are shown rather than zero.
        </p>
      </StatePanel>
    );
  if (read.data?.status === 'UNAVAILABLE')
    return (
      <StatePanel kind="failure" title="Credit information unavailable" action={retry}>
        <p>
          LUNA couldn’t confirm the shop’s credit position. No amounts are shown rather than zero.
        </p>
      </StatePanel>
    );
  if (read.isError && read.data)
    return (
      <p className="luna-fp-inline-status" role="alert">
        The latest update did not load; credit shown is as of {formatOwnerTime(read.data.asOf)}.{' '}
        <button type="button" className="luna-fp-link-button" onClick={() => void read.refresh()}>
          Try again
        </button>
      </p>
    );
  return null;
}

function SummaryContext({ summary }: { summary: OwnerCreditSummary }) {
  return (
    <p className="luna-fp-muted luna-cc-context">
      <span className="luna-fp-chip">
        Data quality: {qualityCopy[summary.quality] ?? 'Unknown'}
      </span>{' '}
      Current balances as of {formatOwnerTime(summary.asOf)}
      {summary.asOfDate ? ` · business date ${summary.asOfDate}` : ''}
    </p>
  );
}

/** Overview: the shop's current customer-credit position. */
export function CreditOverviewSection() {
  const read = useCreditSummary();
  const summary = read.data?.status === 'AVAILABLE' ? read.data : null;
  return (
    <section className="luna-cc-section" aria-labelledby="cc-overview-title">
      <h2 id="cc-overview-title" className="sr-only">
        Overview
      </h2>
      <SummaryStates read={read} label="Loading credit position" />
      {summary && (
        <>
          <SummaryContext summary={summary} />
          <div className="luna-fp-metrics">
            <MetricCard
              id="cc-outstanding-title"
              label="Outstanding credit"
              value={<Money cents={summary.outstandingCents} />}
              definition="Recorded credit sales still owed, after recorded repayments."
            />
            <MetricCard
              id="cc-overdue-title"
              label="Overdue credit"
              value={<Money cents={summary.overdueCents} />}
              definition={`Past each sale’s due date · ${countText(summary.overdueCustomers, 'customer', 'customers')}.`}
            />
            <MetricCard
              id="cc-owing-title"
              label="Customers owing money"
              value={summary.customerCount ?? 'Unavailable'}
              definition="Customers with an outstanding balance."
            />
          </div>
          <div className="luna-ws-pair">
            <WorkspacePanel
              id="cc-position"
              title="Credit access"
              description="Who can buy on credit now. Available credit is the current limit less what is owed; it does not promise future approval."
            >
              <dl className="luna-fp-list">
                <InfoRow
                  label="Automatically restricted"
                  note="LUNA restricts new credit while a balance is overdue. This is not an Owner suspension."
                >
                  <span className="luna-fp-value">
                    {countText(summary.bannedCustomers, 'customer', 'customers')}
                  </span>
                </InfoRow>
                <InfoRow label="Customers with available credit">
                  <span className="luna-fp-value">
                    {countText(summary.customersWithHeadroom, 'customer', 'customers')}
                  </span>
                </InfoRow>
              </dl>
            </WorkspacePanel>
            <WorkspacePanel
              id="cc-repayments"
              title="Repayments"
              description="Workers record repayments in the Worker app. Repayments reduce what customers owe; they are not sales."
            >
              <dl className="luna-fp-list">
                <InfoRow
                  label="Recorded in the current session"
                  note={
                    summary.repaymentsCurrentSessionCents === null
                      ? 'Unavailable when no shop session is open.'
                      : undefined
                  }
                >
                  <span className="luna-fp-value">
                    {summary.repaymentsCurrentSessionCents === null ? (
                      'Unavailable'
                    ) : (
                      <Money cents={summary.repaymentsCurrentSessionCents} />
                    )}
                  </span>
                </InfoRow>
              </dl>
            </WorkspacePanel>
          </div>
          <nav className="luna-cc-next" aria-label="Go to">
            <Link to="/owner/credit-customers/customers" className="luna-cc-next-link">
              <strong>Customers</strong>
              <span>Register customers, approve credit and change limits.</span>
            </Link>
            <Link to="/owner/credit-customers/credit" className="luna-cc-next-link">
              <strong>Credit</strong>
              <span>See who owes money, overdue balances and recent credit sales.</span>
            </Link>
          </nav>
        </>
      )}
    </section>
  );
}

const eligibilityCopy: Record<string, string> = {
  eligible: 'Eligible for credit',
  banned: 'Credit restricted',
  limit_reached: 'No available credit',
  no_credit_limit: 'No credit limit',
  overdue_balance: 'Overdue balance',
  customer_inactive: 'Customer is inactive',
};

function isPositive(cents: string | null) {
  return cents !== null && /^[1-9][0-9]*$/u.test(cents);
}

/**
 * One customer's outstanding balance from the paged credit reader. Only the reader's
 * presentation fields are rendered; contact and identity details are never part of this view.
 */
export function OwnerCreditCustomerRows({
  customers,
}: {
  customers: NonNullable<OwnerCreditSummary['customers']>;
}) {
  return (
    <ul className="luna-cc-owing">
      {customers.map((c) => {
        const name = `${c.name ?? 'Name unavailable'} ${c.surname ?? ''}`.trim();
        const overdue = isPositive(c.overdueCents);
        return (
          <li
            key={c.customerRef}
            className="luna-cc-owing-item"
            data-tone={overdue ? 'bad' : undefined}
          >
            <div className="luna-cc-owing-head">
              <h3>{name}</h3>
              <span className="luna-cc-badges">
                {overdue && (
                  <span className="luna-ws-status" data-tone="bad">
                    <CircleAlert aria-hidden="true" /> Overdue
                  </span>
                )}
                {c.banActive && (
                  <span className="luna-ws-status" data-tone="bad">
                    Restricted{c.banUntilExclusive ? ` until ${c.banUntilExclusive}` : ''}
                  </span>
                )}
                <span
                  className="luna-ws-status"
                  data-tone={c.eligibilityReason === 'eligible' ? 'good' : 'neutral'}
                >
                  {c.eligibilityReason === 'eligible' && <CircleCheck aria-hidden="true" />}
                  {eligibilityCopy[c.eligibilityReason] ?? 'Credit eligibility unknown'}
                </span>
              </span>
            </div>
            <dl className="luna-fp-list luna-cc-owing-facts">
              <InfoRow label="Outstanding">
                <span className="luna-fp-value">
                  <Money cents={c.outstandingCents} />
                </span>
              </InfoRow>
              <InfoRow label="Overdue">
                <span className="luna-fp-value">
                  <Money cents={c.overdueCents} />
                </span>
              </InfoRow>
              <InfoRow label="Oldest open due date">
                <span className="luna-fp-value">{c.oldestOpenDueOn ?? 'None'}</span>
              </InfoRow>
              <InfoRow label="Available credit">
                <span className="luna-fp-value">
                  {c.availableHeadroomCents === null ? (
                    'Unavailable'
                  ) : (
                    <Money cents={c.availableHeadroomCents} />
                  )}
                </span>
              </InfoRow>
            </dl>
          </li>
        );
      })}
    </ul>
  );
}

function OutstandingCustomers() {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors[cursors.length - 1] ?? null;
  const data = useOwnerRead('credit-customers-page-v1', { limit: 50, cursor }, (shop) =>
    ownerDashboardReads.creditCustomersPageV1(readClient(), shop, 50, cursor),
  );
  const page = data.data;
  return (
    <WorkspacePanel
      id="cc-owing"
      title="Customers with outstanding credit"
      description="Each page lists up to 50 customers in a stable order. Overdue uses each credit sale’s recorded due date."
    >
      {data.isLoading && (
        <div className="luna-customers-loading" aria-busy="true">
          <p className="luna-fp-inline-status" role="status">
            Loading customers with outstanding credit…
          </p>
          <span className="luna-fp-skeleton-line" aria-hidden="true" />
          <span className="luna-fp-skeleton-line luna-fp-skeleton-short" aria-hidden="true" />
        </div>
      )}
      {data.isError && !page && (
        <div className="luna-ws-inline-state" data-kind="failure" role="alert">
          <h3>Outstanding balances could not be loaded</h3>
          <p>LUNA couldn’t load this list. This does not mean nobody owes money.</p>
          <button type="button" className="luna-fp-button" onClick={() => void data.refresh()}>
            Try again
          </button>
        </div>
      )}
      {data.isError && page && (
        <p className="luna-fp-inline-status" role="alert">
          The latest update did not load; balances shown are as of {formatOwnerTime(page.asOf)}.{' '}
          <button type="button" className="luna-fp-link-button" onClick={() => void data.refresh()}>
            Try again
          </button>
        </p>
      )}
      {page && page.items.length === 0 && (
        <div className="luna-ws-inline-state" data-kind="empty">
          <h3>No customers have an outstanding balance</h3>
          <p>Customers who buy on credit appear here until they have repaid what they owe.</p>
        </div>
      )}
      {page && page.items.length > 0 && <OwnerCreditCustomerRows customers={page.items} />}
      {(cursors.length > 1 || page?.hasMore) && (
        <div className="luna-fp-actions luna-cc-pager">
          {cursors.length > 1 && (
            <button
              type="button"
              className="luna-ws-button"
              onClick={() => setCursors((items) => items.slice(0, -1))}
            >
              Previous page
            </button>
          )}
          <span className="luna-fp-muted" aria-live="polite">
            Page {cursors.length}
          </span>
          <button
            type="button"
            className="luna-ws-button"
            disabled={!page?.hasMore || data.isLoading}
            onClick={() => {
              if (page?.nextCursor) setCursors((items) => [...items, page.nextCursor]);
            }}
          >
            Next customers
          </button>
        </div>
      )}
    </WorkspacePanel>
  );
}

/** Credit: who owes the shop money, how much, and what is overdue or restricted. */
export function CreditPortfolioSection() {
  const read = useCreditSummary();
  const summary = read.data?.status === 'AVAILABLE' ? read.data : null;
  return (
    <section className="luna-cc-section" aria-labelledby="cc-credit-title">
      <h2 id="cc-credit-title" className="sr-only">
        Credit
      </h2>
      <SummaryStates read={read} label="Loading credit balances" />
      {summary && (
        <>
          <SummaryContext summary={summary} />
          <p className="luna-fp-explanation">
            Outstanding is recorded credit obligations remaining after recorded repayments. Overdue
            uses each obligation’s recorded due date; available credit is the current limit less
            outstanding and does not promise future approval.
          </p>
        </>
      )}
      <OutstandingCustomers />
      {summary && (
        <WorkspacePanel
          id="cc-recent"
          title="Recent credit sales"
          description="The latest sales paid fully or partly on credit. Open a sale for its lines and payments."
        >
          {summary.recentCreditSales === null ? (
            <p className="luna-fp-muted">Recent credit sales are unavailable.</p>
          ) : summary.recentCreditSales.length === 0 ? (
            <p className="luna-fp-muted">No recent credit sales.</p>
          ) : (
            <ul className="luna-cc-recent">
              {summary.recentCreditSales.map((sale) => (
                <li key={sale.saleId} className="luna-cc-recent-item">
                  <span className="luna-cc-recent-icon" aria-hidden="true">
                    <Clock />
                  </span>
                  <div>
                    <strong>
                      <Money cents={sale.creditCents} /> on credit
                    </strong>
                    <span className="luna-fp-muted">
                      {formatOwnerTime(sale.recordedAt)} · sale total{' '}
                      <Money cents={sale.grossCents} />
                    </span>
                  </div>
                  <Link to={`/owner/reports/sale/${sale.saleId}`}>Sale details</Link>
                </li>
              ))}
            </ul>
          )}
          <p className="luna-fp-muted luna-cc-history">
            Credit for past periods is in <Link to="/owner/reports">Reports</Link>.
          </p>
        </WorkspacePanel>
      )}
    </section>
  );
}
