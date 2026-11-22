import { Suspense, useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  ArrowLeftRight,
  CircleAlert,
  ClipboardCheck,
  History,
  LayoutDashboard,
  RefreshCw,
} from 'lucide-react';
import type { OwnerSessionWindows } from '@avyl/sync-contracts';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { invalidateOwnerModules, ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { CashDepositCustodyPanel } from '../../features/cash/CashDepositCustodyPanel';
import { useShopSession } from '../../features/sessions/useShopSession';
import { ensureSetupSession } from '../../features/sessions/ensure-setup-session';
import { CashRecordGuide, OwnerOpeningCashPanel } from './OwnerCashMovementActions';
import { cashAlreadyStarted, type OpeningCashSession } from './opening-cash';
import { CashVarianceReview } from './CashVarianceReview';
import { OwnerPageTitle } from './OwnerPageTitle';
import { Money } from './OwnerMoney';
import { formatOwnerTime } from './owner-formatters';
import { cashSections } from './owner-navigation';
import { useOwnerRead } from './use-owner-read';
import { CashCutoverProvenance } from './CashCutoverProvenance';
import { formatBusinessDate } from './report-period';
import {
  InfoRow,
  MetricCard,
  MetricSkeleton,
  StatePanel,
  WorkspacePanel,
} from './owner-workspace-ui';
import {
  OwnerLastVerifiedCash,
  OwnerOffSessionOperatingExpenseForm,
  OwnerOperatingExpenseForm,
  OwnerSessionHistory,
} from './OwnerPages';
import {
  SESSION_STATE_COPY,
  cashBasisSourceLabel,
  cashDifference,
  hasNoCashBasis,
  signedMoney,
  tillEffectOfOutflow,
} from './cash-presentation';
import '../../styles/luna-owner-cash.css';

/*
 * Shop Cash: one Owner workspace for the till's cash position, its movements, count
 * reconciliation and history. Every figure comes from an existing reader, unchanged:
 *   Overview / Movements / Reconciliation – owner_cash_summary_v2 + owner_session_windows
 *   Reconciliation review                 – owner_cash_variance_subject, get_cash_variance_review_state,
 *                                           review_cash_variance (CashVarianceReview)
 *   Movements                             – the Owner expense writers and cash deposit custody
 *   History                               – owner_last_verified_cash_v1, owner_session_history_v1
 * Expected cash is the server's figure; nothing here adds amounts together.
 */

function readClient() {
  const client = getSupabaseClient();
  if (client.kind !== 'ready') throw new Error('Owner information is unavailable.');
  return client.client;
}

const sectionIcons = {
  overview: LayoutDashboard,
  movements: ArrowLeftRight,
  reconciliation: ClipboardCheck,
  history: History,
} as const;

export default function OwnerCashPage() {
  return (
    <div className="owner-page luna-fp luna-cash">
      <OwnerPageTitle>Shop Cash</OwnerPageTitle>
      <p className="luna-ws-intro">
        Monitor cash in the till, review movements, reconcile counts and manage cash custody.
      </p>
      <nav className="luna-cc-tabs luna-cash-tabs" aria-label="Shop Cash sections">
        <ul>
          {cashSections.map(({ id, label, path }) => {
            const Icon = sectionIcons[id];
            return (
              <li key={id}>
                <NavLink to={path} className="luna-cc-tab" preventScrollReset>
                  <Icon aria-hidden="true" />
                  {label}
                </NavLink>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="luna-cash-content">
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

/* ------------------------------------------------------------------ readers */

function useCashSummary() {
  return useOwnerRead('cash', null, (shop) => ownerDashboardReads.cash(readClient(), shop));
}

function useSessionWindows() {
  return useOwnerRead('session', null, (shop) => ownerDashboardReads.session(readClient(), shop));
}

type CashRead = ReturnType<typeof useCashSummary>;
type SessionRead = ReturnType<typeof useSessionWindows>;
/** The v2 cash summary as the reader returns it. */
type OwnerCashSummary = NonNullable<CashRead['data']>;
type CurrentSession = NonNullable<OwnerSessionWindows['currentSession']>;

/** The session the cash summary describes, only when the session reader names the same one. */
function matchSession(cash: OwnerCashSummary, session: SessionRead): CurrentSession | null {
  const current = session.data?.currentSession ?? null;
  return current && cash.sessionId && current.sessionId === cash.sessionId ? current : null;
}

/* ------------------------------------------------------------ shared pieces */

function Badge({ state, children }: { state: string; children: ReactNode }) {
  return (
    <span className="luna-fp-badge" data-state={state}>
      {children}
    </span>
  );
}

function Banner({
  status,
  title,
  children,
  action,
}: {
  status: 'OK' | 'INCOMPLETE' | 'NEEDS_ATTENTION' | 'INFO';
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className="owner-card luna-panel luna-fp-banner"
      data-status={status}
      role={status === 'NEEDS_ATTENTION' ? 'alert' : 'status'}
    >
      <p className="luna-fp-banner-title">{title}</p>
      <div className="luna-fp-muted luna-cash-banner-body">{children}</div>
      {action && <div className="luna-fp-actions">{action}</div>}
    </div>
  );
}

function Amount({ cents, missing }: { cents: string | null | undefined; missing: string }) {
  if (cents == null)
    return (
      <span className="luna-fp-value" data-state="UNAVAILABLE">
        {missing}
      </span>
    );
  return <Money cents={cents} />;
}

function Signed({ cents }: { cents: string }) {
  const value = signedMoney(cents);
  return (
    <span className="luna-fp-value luna-cash-signed" data-direction={value.direction}>
      <span aria-hidden="true">{value.text}</span>
      <span className="sr-only">{value.label}</span>
    </span>
  );
}

function Related({ children }: { children: ReactNode }) {
  return (
    <nav className="luna-cash-related" aria-label="Related pages">
      <span className="luna-fp-muted">Related:</span> {children}
    </nav>
  );
}

/**
 * Loading, failure, offline, unavailable and no-session states of the cash summary. Children
 * render only for an AVAILABLE summary; a failed read never looks like an empty or zero result.
 */
function CashSummaryFrame({
  read,
  name,
  children,
  noSession,
}: {
  read: CashRead;
  name: string;
  children: (cash: OwnerCashSummary) => ReactNode;
  noSession?: ReactNode;
}) {
  const retry = (
    <button type="button" className="luna-fp-button" onClick={() => void read.refresh()}>
      <RefreshCw aria-hidden="true" /> Try again
    </button>
  );
  const cash = read.data;
  if (!cash) {
    if (read.isError)
      return (
        <StatePanel kind="failure" title="Cash information couldn’t be loaded" action={retry}>
          <p>
            LUNA couldn’t load the {name}. This does not mean there is no cash activity. No amounts
            are shown rather than zero.
          </p>
        </StatePanel>
      );
    if (read.fetchStatus === 'paused')
      return (
        <StatePanel kind="offline" title="You are offline">
          <p>Shop Cash is read online. Connect to load the {name}.</p>
        </StatePanel>
      );
    return <MetricSkeleton count={4} label={`Loading the ${name}`} />;
  }
  if (cash.status === 'UNAVAILABLE')
    return (
      <StatePanel kind="failure" title="Cash information unavailable" action={retry}>
        <p>
          LUNA couldn’t confirm the till’s cash position. No amounts are shown rather than zero.
        </p>
      </StatePanel>
    );
  return (
    <>
      {read.isError && (
        <Banner status="INCOMPLETE" title="The latest update did not load" action={retry}>
          Showing cash as of {formatOwnerTime(cash.asOf)}. It may be out of date.
        </Banner>
      )}
      {cash.status === 'NO_CURRENT_BUSINESS_SESSION'
        ? (noSession ?? <NoSessionState />)
        : children(cash)}
    </>
  );
}

function NoSessionState() {
  return (
    <StatePanel
      kind="empty"
      title="No current business session"
      action={
        <Link className="luna-ws-button" to="/owner">
          Go to Shop Overview
        </Link>
      }
    >
      <p>
        No trading session has been opened for this shop yet, so there is no till position to show.
        Sessions are opened from Shop Overview. This is a confirmed result, not a failed read.
      </p>
    </StatePanel>
  );
}

/**
 * Which session the figures belong to: its business date and state, whether it is the current
 * session or the latest closed one, and how fresh each reader is.
 */
function SessionIdentity({
  cash,
  cashRead,
  session,
  compact = false,
}: {
  cash: OwnerCashSummary;
  cashRead: CashRead;
  session: SessionRead;
  compact?: boolean;
}) {
  const matched = matchSession(cash, session);
  const refreshing = cashRead.isFetching || session.isFetching;
  const refresh = (
    <button
      type="button"
      className="luna-fp-link-button luna-cash-refresh"
      disabled={refreshing}
      onClick={() => {
        void cashRead.refresh();
        void session.refresh();
      }}
    >
      Refresh
    </button>
  );
  const closed = matched?.state === 'CLOSED';
  return (
    <>
      <section
        className="owner-card luna-panel luna-cash-session"
        aria-labelledby="cash-session-title"
        data-compact={compact || undefined}
      >
        <div className="luna-cash-session-main">
          <h2 id="cash-session-title" className="luna-fp-period-label">
            {matched ? (closed ? 'Latest closed session' : 'Current session') : 'Session'}
          </h2>
          {matched ? (
            <p className="luna-fp-period">{formatBusinessDate(matched.businessDate)}</p>
          ) : (
            <p className="luna-fp-period" data-state="UNAVAILABLE">
              {session.isLoading ? 'Loading session…' : 'Session details unavailable'}
            </p>
          )}
          {matched && (
            <p className="luna-fp-muted luna-cash-session-times">
              Opened {formatOwnerTime(matched.openedAt)}
              {matched.closedAt ? ` · Closed ${formatOwnerTime(matched.closedAt)}` : ''}
              {matched.continuesPastMidnight ? ' · Continues past midnight' : ''}
            </p>
          )}
        </div>
        <div className="luna-cash-session-side">
          {matched && (
            <Badge state={closed ? 'NEUTRAL' : 'ACTIVE'}>
              {SESSION_STATE_COPY[matched.state]}
              {closed ? ' · not live' : ''}
            </Badge>
          )}
          <p className="luna-fp-muted luna-cash-asof" role="status">
            {refreshing ? 'Refreshing… ' : ''}Cash as of {formatOwnerTime(cash.asOf)}
          </p>
          {refresh}
        </div>
      </section>
      {!matched && !session.isLoading && (
        <Banner status="INCOMPLETE" title="LUNA couldn’t confirm which session this is">
          The session reader {session.isError ? 'didn’t load' : 'named a different session'}, so the
          date and status aren’t shown. The figures below are the shop’s latest cash position.{' '}
          {refresh}
        </Banner>
      )}
      {closed && !compact && (
        <Banner status="INFO" title="No session is open">
          These figures belong to the session that closed on{' '}
          {formatBusinessDate(matched.businessDate)}. They are that session’s final position, not
          live till cash.
        </Banner>
      )}
    </>
  );
}

const QUALITY_COPY: Record<
  OwnerCashSummary['quality'],
  {
    badge: 'CONFIRMED' | 'INCOMPLETE' | 'UNAVAILABLE';
    label: string;
    banner: 'OK' | 'INCOMPLETE' | 'NEEDS_ATTENTION';
  }
> = {
  GOOD: { badge: 'CONFIRMED', label: 'Complete', banner: 'OK' },
  INCOMPLETE: { badge: 'INCOMPLETE', label: 'Incomplete', banner: 'INCOMPLETE' },
  NEEDS_ATTENTION: { badge: 'UNAVAILABLE', label: 'Needs attention', banner: 'NEEDS_ATTENTION' },
  UNKNOWN: { badge: 'INCOMPLETE', label: 'Unknown', banner: 'INCOMPLETE' },
};

function cashWarnings(cash: OwnerCashSummary, matched: CurrentSession | null): string[] {
  const warnings: string[] = [];
  if (cash.possibleUnsynced)
    warnings.push(
      'A Worker device hasn’t checked in recently or has work it hasn’t sent, so some cash activity may not be included yet.',
    );
  if (cash.expectedCents == null)
    warnings.push(
      hasNoCashBasis(cash.basisState, cash.basisSource)
        ? 'Expected cash is unknown: no opening basis is recorded for this session.'
        : 'Expected cash is unknown.',
    );
  if (cash.countState === 'NOT_SUBMITTED' && matched?.state === 'CLOSING')
    warnings.push('Closing is in progress, but no cash count has been submitted.');
  if (cash.awaitingCashOperations)
    warnings.push(
      cash.awaitingCashOperations === 1
        ? '1 cash-affecting operation is waiting or needs attention.'
        : `${cash.awaitingCashOperations} cash-affecting operations are waiting or need attention.`,
    );
  const count = cash.latestCount;
  if (count?.varianceCents && BigInt(count.varianceCents) !== 0n && count.review.status === 'OPEN')
    warnings.push('A cash difference hasn’t been reviewed.');
  return warnings;
}

function QualityPanel({
  cash,
  matched,
}: {
  cash: OwnerCashSummary;
  matched: CurrentSession | null;
}) {
  const quality = QUALITY_COPY[cash.quality];
  const warnings = cashWarnings(cash, matched);
  return (
    <WorkspacePanel
      id="cash-quality"
      title="Cash record quality"
      className="luna-cash-quality"
      actions={<Badge state={quality.badge}>{quality.label}</Badge>}
      description="LUNA’s check that this session’s cash record is complete and consistent. It is not a physical count: “Complete” does not mean the cash was counted."
    >
      {warnings.length > 0 ? (
        <ul className="luna-cash-warnings">
          {warnings.map((warning) => (
            <li key={warning}>
              <CircleAlert aria-hidden="true" />
              {warning}
            </li>
          ))}
        </ul>
      ) : (
        <p className="luna-cash-ok">No cash issues reported for this session.</p>
      )}
      <p className="luna-fp-definition">
        LUNA can only see Worker devices that check in. A device that is switched off, offline or
        lost can’t report work it hasn’t sent.
      </p>
      {(cash.quality === 'NEEDS_ATTENTION' || Boolean(cash.awaitingCashOperations)) && (
        <div className="luna-fp-actions">
          <Link className="luna-ws-button" to="/owner/attention">
            Open Attention
          </Link>
        </div>
      )}
    </WorkspacePanel>
  );
}

function countStatus(
  cash: OwnerCashSummary,
  matched: CurrentSession | null,
): {
  state: 'CONFIRMED' | 'INCOMPLETE' | 'UNAVAILABLE' | 'NEUTRAL';
  label: string;
  detail: string;
} {
  const count = cash.latestCount;
  if (cash.countState === 'NOT_APPLICABLE')
    return {
      state: 'NEUTRAL',
      label: 'Not applicable',
      detail: 'Cash count not applicable for this session.',
    };
  if (count) {
    if (count.varianceCents == null)
      return {
        state: 'INCOMPLETE',
        label: 'Counted · expected unknown',
        detail: 'Cash was counted, but there was no expected amount to compare it with.',
      };
    if (count.review.status === 'NOT_APPLICABLE' || BigInt(count.varianceCents) === 0n)
      return {
        state: 'CONFIRMED',
        label: 'Counted · no difference',
        detail: 'Counted cash matched expected cash.',
      };
    if (count.review.status === 'CLOSED')
      return {
        state: 'CONFIRMED',
        label: 'Difference reviewed',
        detail: 'You reviewed this difference. It stays on record.',
      };
    return {
      state: 'UNAVAILABLE',
      label: count.review.disposition === 'REOPENED' ? 'Review reopened' : 'Difference to review',
      detail: 'Counted cash differs from expected cash and hasn’t been reviewed.',
    };
  }
  if (matched?.state === 'CLOSING')
    return {
      state: 'INCOMPLETE',
      label: 'Count expected',
      detail: 'Cash count not submitted. Closing is in progress.',
    };
  if (matched?.state === 'CLOSED')
    return {
      state: 'INCOMPLETE',
      label: 'Not counted',
      detail: 'This session closed without a recorded cash count.',
    };
  if (matched?.state === 'ACTIVE' || matched?.state === 'OPEN')
    return {
      state: 'NEUTRAL',
      label: 'Not counted yet',
      detail: 'No count yet — no closing in progress.',
    };
  return { state: 'NEUTRAL', label: 'Not counted', detail: 'Cash count not submitted.' };
}

/* ----------------------------------------------------------------- overview */

export function CashOverviewSection() {
  const cashRead = useCashSummary();
  const session = useSessionWindows();
  return (
    <section className="luna-cash-section" aria-label="Cash overview">
      <CashSummaryFrame read={cashRead} name="cash overview">
        {(cash) => {
          const matched = matchSession(cash, session);
          const closed = matched?.state === 'CLOSED';
          const count = cash.latestCount ?? null;
          const status = countStatus(cash, matched);
          const noBasis = hasNoCashBasis(cash.basisState, cash.basisSource);
          return (
            <>
              <SessionIdentity cash={cash} cashRead={cashRead} session={session} />
              <div className="luna-fp-metrics luna-cash-metrics">
                <MetricCard
                  id="cash-expected-title"
                  label={closed ? 'Expected cash at close' : 'Expected cash'}
                  value={<Amount cents={cash.expectedCents} missing="Unknown" />}
                  definition={
                    cash.expectedCents == null
                      ? noBasis
                        ? 'No opening basis is recorded, so LUNA can’t calculate expected cash.'
                        : 'LUNA can’t calculate expected cash for this session.'
                      : 'Opening basis plus accepted cash movements, calculated by LUNA. It is not a count of the till.'
                  }
                />
                <MetricCard
                  id="cash-counted-title"
                  label="Physical cash count"
                  value={
                    count ? (
                      <Money cents={count.countedCents} />
                    ) : (
                      <span className="luna-fp-value" data-state="UNAVAILABLE">
                        {cash.countState === 'NOT_APPLICABLE' ? 'Not applicable' : 'Not counted'}
                      </span>
                    )
                  }
                  definition={
                    count ? `Counted ${formatOwnerTime(count.recordedAt)}.` : status.detail
                  }
                />
                <MetricCard
                  id="cash-difference-title"
                  label="Cash difference"
                  value={
                    count?.varianceCents != null ? (
                      <span
                        className="luna-cash-difference"
                        data-kind={cashDifference(count.varianceCents).kind}
                      >
                        {cashDifference(count.varianceCents).text}
                      </span>
                    ) : (
                      <span className="luna-fp-value" data-state="UNAVAILABLE">
                        {count ? 'Unknown' : 'No count yet'}
                      </span>
                    )
                  }
                  definition={
                    count?.varianceCents != null
                      ? `Counted minus expected. ${status.label}.`
                      : count
                        ? 'There was no expected amount to compare the count with.'
                        : 'A difference is only known once cash is counted.'
                  }
                />
                <MetricCard
                  id="cash-basis-title"
                  label="Opening cash basis"
                  value={
                    <span
                      className="luna-cash-basis"
                      data-state={cash.basisState === 'ESTABLISHED' ? undefined : 'UNAVAILABLE'}
                    >
                      {noBasis ? 'Not established' : cashBasisSourceLabel(cash.basisSource)}
                    </span>
                  }
                  definition={
                    noBasis
                      ? 'No opening cash basis is recorded for this session.'
                      : cash.basisState === 'ESTABLISHED'
                        ? 'Where this session’s starting cash comes from.'
                        : 'A basis is recorded, but LUNA can’t calculate expected cash from it.'
                  }
                />
              </div>
              {noBasis && matched?.state === 'OPEN' && (
                <Banner
                  status="INCOMPLETE"
                  title="Opening cash is not set"
                  action={
                    <Link className="luna-ws-button" to="/owner/cash/movements#cash-opening">
                      Set opening cash
                    </Link>
                  }
                >
                  LUNA can’t calculate expected cash until opening cash is set. You set it on the
                  Movements tab, before trading starts.
                </Banner>
              )}
              <div className="luna-ws-pair">
                <QualityPanel cash={cash} matched={matched} />
                <WorkspacePanel
                  id="cash-operations"
                  title="Cash operations"
                  description="Context for this session’s cash."
                >
                  <dl className="luna-fp-list">
                    <InfoRow label="Count status">
                      <Badge state={status.state}>{status.label}</Badge>
                    </InfoRow>
                    <InfoRow
                      label="Expected to bank (estimate)"
                      note={
                        cash.expectedDepositCents != null
                          ? 'An estimate from the shop’s cash policy. Does not reduce cash and is not money deposited.'
                          : 'Needs a known expected cash amount and a cash policy.'
                      }
                    >
                      <Amount cents={cash.expectedDepositCents} missing="Unavailable" />
                    </InfoRow>
                    <InfoRow
                      label="With custodians, not yet reviewed"
                      note="Cash handed over for banking whose delivery evidence you haven’t reviewed."
                    >
                      <span className="luna-fp-value">
                        <Money cents={cash.custody.outstandingHandoverCents} />
                      </span>
                    </InfoRow>
                    <InfoRow label="Waiting cash operations">
                      <span className="luna-fp-value">
                        {cash.awaitingCashOperations ?? 'Not reported'}
                      </span>
                    </InfoRow>
                    <InfoRow
                      label="Open refunds (whole shop)"
                      note="Across the shop, not only this session. Pending refunds don’t reduce cash until paid out."
                    >
                      <span className="luna-fp-value">
                        {cash.openRefundLifecycleItems ?? 'Not reported'}
                      </span>
                    </InfoRow>
                  </dl>
                  <div className="luna-fp-actions">
                    <Link className="luna-ws-button" to="/owner/cash/movements">
                      Cash movements
                    </Link>
                    <Link className="luna-ws-button" to="/owner/cash/reconciliation">
                      Reconciliation
                    </Link>
                  </div>
                </WorkspacePanel>
              </div>
            </>
          );
        }}
      </CashSummaryFrame>
    </section>
  );
}

/* ---------------------------------------------------------------- movements */

function MovementBreakdown({ cash, closed }: { cash: OwnerCashSummary; closed: boolean }) {
  const totals = cash.movementTotals;
  if (!totals)
    return (
      <StatePanel kind="failure" title="Cash movements unavailable">
        <p>
          LUNA didn’t return this session’s cash movements. No amounts are shown rather than zero.
        </p>
      </StatePanel>
    );
  return (
    <WorkspacePanel
      id="cash-movements"
      title="Cash movements this session"
      description="How accepted cash activity changed expected till cash. + adds to expected cash; − removes it."
    >
      <div className="luna-fp-breakdown luna-cash-breakdown">
        <section aria-labelledby="cash-in-title">
          <h3 id="cash-in-title" className="luna-cash-group-title">
            Cash in
          </h3>
          <dl className="luna-fp-list">
            <InfoRow label="Cash sales">
              <Signed cents={totals.cashSalesCents} />
            </InfoRow>
            <InfoRow
              label="Credit repayments in cash"
              note="Money customers paid towards credit they already owed. Not new sales revenue."
            >
              <Signed cents={totals.repaymentsCents} />
            </InfoRow>
          </dl>
        </section>
        <section aria-labelledby="cash-out-title">
          <h3 id="cash-out-title" className="luna-cash-group-title">
            Cash out
          </h3>
          <dl className="luna-fp-list">
            <InfoRow label="Expenses paid from the till">
              <Signed cents={totals.cashExpensesCents} />
            </InfoRow>
            {totals.cashRefundsNetCents != null && (
              <InfoRow
                label="Cash refunds paid"
                note="Cash paid back to customers. It leaves the till; it isn’t deducted from sales a second time."
              >
                <Signed cents={tillEffectOfOutflow(totals.cashRefundsNetCents)} />
              </InfoRow>
            )}
            <InfoRow
              label="Cash removed for banking"
              note="Handed to a custodian for the bank. A custody transfer, not an expense."
            >
              <Signed cents={totals.depositsCents} />
            </InfoRow>
          </dl>
        </section>
      </div>
      <dl className="luna-fp-list luna-cash-totals">
        <InfoRow
          label="Cash corrections (net)"
          note="Sale corrections that changed cash, as one signed total."
        >
          <Signed cents={totals.cashCorrectionsNetCents} />
        </InfoRow>
        <InfoRow
          label="Net change from movements"
          note="LUNA’s total of this session’s accepted cash movements."
        >
          {cash.movementNetCents != null ? (
            <Signed cents={cash.movementNetCents} />
          ) : (
            <span className="luna-fp-value" data-state="UNAVAILABLE">
              Unavailable
            </span>
          )}
        </InfoRow>
        <InfoRow
          label={closed ? 'Expected cash at close' : 'Expected cash now'}
          emphasis
          note="Opening basis plus net movements, calculated by LUNA."
        >
          <span className="luna-fp-value">
            <Amount cents={cash.expectedCents} missing="Unknown" />
          </span>
        </InfoRow>
      </dl>
      <ul className="luna-fp-limitations luna-cash-notes">
        <li>Bookkeeping corrections to expenses don’t create cash movements.</li>
        <li>Pending refunds don’t reduce cash until the refund is paid out.</li>
        <li>
          Expenses paid outside the till are recorded as expenses only, not as cash movements.
        </li>
      </ul>
    </WorkspacePanel>
  );
}

function LegacyDeposits({ cash }: { cash: OwnerCashSummary }) {
  const deposits = cash.deposits ?? [];
  if (deposits.length === 0) return null;
  return (
    <WorkspacePanel
      id="cash-recorded-deposits"
      title="Recorded bank deposits"
      description="Deposits recorded directly for this session, outside the custody workflow."
    >
      <div className="luna-fp-table-wrap">
        <table className="luna-fp-table">
          <thead>
            <tr>
              <th scope="col">Banked on</th>
              <th scope="col" className="luna-ws-num">
                Expected
              </th>
              <th scope="col" className="luna-ws-num">
                Deposited
              </th>
              <th scope="col">Difference</th>
            </tr>
          </thead>
          <tbody>
            {deposits.map((deposit) => (
              <tr key={deposit.depositId}>
                <th scope="row">{formatBusinessDate(deposit.bankedOn)}</th>
                <td data-label="Expected" className="luna-ws-num">
                  <Money cents={deposit.expectedCents} />
                </td>
                <td data-label="Deposited" className="luna-ws-num">
                  <Money cents={deposit.actualCents} />
                </td>
                <td data-label="Difference">{cashDifference(deposit.varianceCents).text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </WorkspacePanel>
  );
}

export function CashMovementsSection() {
  const { account } = useAccess();
  const queryClient = useQueryClient();
  const location = useLocation();
  const cashRead = useCashSummary();
  const session = useSessionWindows();
  const shopSession = useShopSession({ includeClosed: true });
  const current = session.data?.currentSession ?? null;
  const owner = account?.role === 'owner' ? account : null;

  // A link such as /owner/cash/movements#cash-opening should land on that part of the page. The router
  // changes the URL but does not scroll to a hash, so do it here.
  useEffect(() => {
    const id = location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, [location.hash, owner?.shopId]);

  const openingSession: OpeningCashSession = session.isError
    ? { kind: 'failed' }
    : session.data === undefined
      ? { kind: 'loading' }
      : current
        ? { kind: 'state', state: current.state, sessionId: current.sessionId }
        : { kind: 'none' };

  // After the server accepts opening cash, re-read the figures. Resolves false if that re-read failed, so
  // a recorded amount is never reported as a failure just because the refresh did not land.
  async function refreshAfterOpeningCash(): Promise<boolean> {
    if (account?.shopId && account.authGeneration != null) {
      await invalidateOwnerModules(queryClient, account.shopId, account.authGeneration, [
        'home',
        'cash',
        'session',
      ]);
    }
    const [cash, windows] = await Promise.all([cashRead.refetch(), session.refetch()]);
    return !cash.isError && !windows.isError;
  }

  return (
    <section className="luna-cash-section" aria-label="Cash movements">
      {owner?.shopId && (
        <>
          <OwnerOpeningCashPanel
            key={owner.shopId}
            basisSource={cashRead.data?.basisSource}
            cashStarted={cashAlreadyStarted(cashRead.data)}
            ensureSession={() => ensureSetupSession(shopSession)}
            online={shopSession.isOnline && !shopSession.loading}
            onRecorded={refreshAfterOpeningCash}
            session={openingSession}
            shopId={owner.shopId}
          />
          <CashRecordGuide />
        </>
      )}
      <CashSummaryFrame read={cashRead} name="cash movements" noSession={null}>
        {(cash) => (
          <>
            <SessionIdentity cash={cash} cashRead={cashRead} session={session} compact />
            <MovementBreakdown
              cash={cash}
              closed={matchSession(cash, session)?.state === 'CLOSED'}
            />
            <LegacyDeposits cash={cash} />
          </>
        )}
      </CashSummaryFrame>
      {cashRead.data?.status === 'NO_CURRENT_BUSINESS_SESSION' && (
        <Banner status="INFO" title="No current business session">
          There are no session cash movements to show. You can still record an expense paid outside
          the till below.
        </Banner>
      )}
      {owner && (
        <div className="luna-cash-expenses">
          {current && (
            <div id="cash-till-expense">
              <OwnerOperatingExpenseForm
                account={owner}
                sessionId={current.sessionId}
                sessionState={current.state}
                businessDate={current.businessDate}
              />
            </div>
          )}
          <div id="cash-off-till-expense">
            <OwnerOffSessionOperatingExpenseForm account={owner} />
          </div>
        </div>
      )}
      {owner && (
        <div className="owner-card luna-panel luna-fp-panel luna-cash-custody" id="cash-custody">
          <CashDepositCustodyPanel sessionId={current?.sessionId ?? null} />
        </div>
      )}
    </section>
  );
}

/* ----------------------------------------------------------- reconciliation */

function useHistoryFirstPage() {
  return useOwnerRead('session-history-v1', { limit: 25, cursor: null }, (shop) =>
    ownerDashboardReads.sessionHistoryV1(readClient(), shop, 25, null),
  );
}

export function CashReconciliationSection() {
  const cashRead = useCashSummary();
  const session = useSessionWindows();
  const history = useHistoryFirstPage();
  return (
    <section className="luna-cash-section" aria-label="Cash reconciliation">
      <CashCutoverProvenance />
      <CashSummaryFrame read={cashRead} name="cash reconciliation">
        {(cash) => {
          const matched = matchSession(cash, session);
          const count = cash.latestCount ?? null;
          const status = countStatus(cash, matched);
          const closedRow =
            matched?.state === 'CLOSED'
              ? history.data?.items.find((row) => row.sessionId === matched.sessionId)
              : undefined;
          const exceptionClose = closedRow?.closeMode === 'exception';
          return (
            <>
              <SessionIdentity cash={cash} cashRead={cashRead} session={session} compact />
              <WorkspacePanel
                id="cash-count-status"
                title="Count status"
                actions={<Badge state={status.state}>{status.label}</Badge>}
              >
                <p className="luna-cash-status-detail">
                  {exceptionClose && !count
                    ? 'This session was closed through an exception, without a cash count. No difference can be calculated.'
                    : status.detail}
                </p>
                {!count && (
                  <p className="luna-fp-muted">
                    Without a count there is no difference to reconcile. This is not a matched or
                    reconciled session.
                  </p>
                )}
              </WorkspacePanel>
              {count && (
                <div className="luna-fp-metrics luna-cash-metrics">
                  <MetricCard
                    id="recon-expected-title"
                    label="Expected at count"
                    value={<Amount cents={count.expectedCents} missing="Unknown" />}
                    definition={
                      count.expectedCents == null
                        ? 'No expected amount was known when the cash was counted.'
                        : 'What LUNA expected in the till when the count was recorded.'
                    }
                  />
                  <MetricCard
                    id="recon-counted-title"
                    label="Counted cash"
                    value={<Money cents={count.countedCents} />}
                    definition={`Recorded ${formatOwnerTime(count.recordedAt)} · closing attempt ${count.attemptSeq}.`}
                  />
                  <MetricCard
                    id="recon-difference-title"
                    label="Difference"
                    value={
                      count.varianceCents != null ? (
                        <span
                          className="luna-cash-difference"
                          data-kind={cashDifference(count.varianceCents).kind}
                        >
                          {cashDifference(count.varianceCents).text}
                        </span>
                      ) : (
                        <span className="luna-fp-value" data-state="UNAVAILABLE">
                          Unknown
                        </span>
                      )
                    }
                    definition="Counted cash minus expected cash."
                  />
                </div>
              )}
              {count && cash.sessionId && (
                <WorkspacePanel
                  id="cash-owner-review"
                  title="Owner review"
                  className="luna-cash-review"
                  description="Marking a difference reviewed records that you have looked at it. It doesn’t change the count, expected cash or any ledger, and the difference stays on record. You can reopen a review."
                >
                  {count.review.status === 'NOT_APPLICABLE' ? (
                    <p className="luna-cash-ok">No review needed: counted cash matched expected.</p>
                  ) : (
                    <CashVarianceReview
                      countId={count.countId}
                      sessionId={cash.sessionId}
                      attemptSeq={count.attemptSeq}
                      referenceVarianceCents={count.varianceCents}
                    />
                  )}
                </WorkspacePanel>
              )}
              <WorkspacePanel id="cash-count-boundary" title="How cash is counted">
                <ul className="luna-fp-limitations">
                  <li>
                    Workers count the till during closing in the Worker app, without seeing the
                    expected amount.
                  </li>
                  <li>
                    Counts are submitted online and can’t be edited. A correction is a new count
                    that replaces the earlier one; both stay on record.
                  </li>
                  <li>You review counts and differences here. This page doesn’t record counts.</li>
                </ul>
              </WorkspacePanel>
            </>
          );
        }}
      </CashSummaryFrame>
    </section>
  );
}

/* ------------------------------------------------------------------ history */

export function CashHistorySection() {
  return (
    <section className="luna-cash-section" aria-label="Cash history">
      <Banner status="INFO" title="Session records">
        Each row belongs to its own session. Closed sessions show their final figures; a session
        that is still open is marked, and its live cash position is on Overview. Dates are shop
        business dates (Johannesburg time).
      </Banner>
      <CashCutoverProvenance />
      <OwnerLastVerifiedCash />
      <OwnerSessionHistory />
      <Related>
        <Link to="/owner/reports?view=cash">Shop Reports · Cash &amp; Expenses</Link> ·{' '}
        <Link to="/owner?view=performance">Financial Performance</Link> ·{' '}
        <Link to="/owner/activity">Shop Activity</Link> · <Link to="/owner/refunds">Refunds</Link>
      </Related>
    </section>
  );
}
