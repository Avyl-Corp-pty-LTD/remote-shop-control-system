import { useId, useState, type ComponentType } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  BookOpen,
  ChevronDown,
  CircleHelp,
  Info,
  CreditCard,
  PackageCheck,
  RotateCcw,
  ShieldCheck,
  ShoppingCart,
  Store,
  Truck,
  UsersRound,
  Wallet,
  Workflow,
} from 'lucide-react';
import type { OwnerActivityFeedV2 } from '@avyl/sync-contracts';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { OwnerPageTitle } from './OwnerPageTitle';
import { groupByJohannesburgDay, presentActivity } from './activity-presentation';
import { formatOwnerMoney, formatOwnerTime } from './owner-formatters';
import { useOwnerRead } from './use-owner-read';
import { InfoRow, StatePanel, WorkspacePanel } from './owner-workspace-ui';

type ActivityEvent = OwnerActivityFeedV2['items'][number];

function readClient() {
  const client = getSupabaseClient();
  if (client.kind !== 'ready') throw new Error('Owner information is unavailable.');
  return client.client;
}

/** Server-side event classes (owner_activity_event_class_v1), in the existing filter order. */
const eventClasses = [
  { value: 'ALL', label: 'All activity' },
  { value: 'BUSINESS_EVENT', label: 'Shop activity' },
  { value: 'OWNER_DECISION', label: 'Owner decisions' },
  { value: 'LIFECYCLE_STEP', label: 'Process updates' },
  { value: 'EXCEPTION_SIGNAL', label: 'Needs attention' },
  { value: 'INTEGRITY', label: 'Record integrity' },
] as const;

/** The operational area an event comes from (its source class), shown in words and an icon. */
const areas: Record<ActivityEvent['sourceClass'], { label: string; icon: ComponentType }> = {
  sale: { label: 'Sales', icon: ShoppingCart },
  refund: { label: 'Refunds', icon: RotateCcw },
  cash: { label: 'Cash', icon: Wallet },
  inventory: { label: 'Stock', icon: PackageCheck },
  purchase: { label: 'Stock purchases', icon: Truck },
  catalogue: { label: 'Catalogue', icon: BookOpen },
  credit: { label: 'Credit', icon: CreditCard },
  customer: { label: 'Customers', icon: UsersRound },
  session: { label: 'Shop session', icon: Store },
  operation: { label: 'Operations', icon: Workflow },
  resolution: { label: 'Reviews', icon: ShieldCheck },
};

const routeLabels: Record<string, string> = {
  '/owner': 'Open Home',
  '/owner/sales': 'Open Sales',
  '/owner/cash': 'Open Cash',
  '/owner/stock': 'Open Stock',
  '/owner/credit': 'Open Credit',
  '/owner/customers': 'Open Customers',
  '/owner/catalogue': 'Open Catalogue',
  '/owner/attention': 'Open Attention',
};

/** Restrained emphasis: only outcomes that are not plainly recorded get a tone. */
function statusTone(status: ActivityEvent['effectStatus']): 'good' | 'warn' | 'bad' | 'neutral' {
  if (status === 'COMMAND_REJECTED_EFFECT_NOT_IMPLIED' || status === 'EFFECT_UNRESOLVED')
    return 'bad';
  if (status === 'COMMAND_ACCEPTED_EFFECT_NOT_IMPLIED') return 'warn';
  if (
    status === 'RECORDED_EVENT' ||
    status === 'OBSERVATION_RECORDED' ||
    status === 'LIFECYCLE_STEP_RECORDED'
  )
    return 'neutral';
  return 'good';
}

function actorText(role: ActivityEvent['actorRole']) {
  return role === 'owner' ? 'Owner' : role === 'worker' ? 'Worker' : 'Actor not recorded';
}

const clockFormat = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg',
  hour: '2-digit',
  minute: '2-digit',
});

function shortRef(value: string) {
  return value.length > 8 ? `…${value.slice(-8)}` : value;
}

/** datetime-local value for an instant, in this device's time zone (the existing filter basis). */
function activityFilterInput(iso: string) {
  const instant = new Date(iso);
  if (!Number.isFinite(instant.valueOf())) return '';
  const local = new Date(instant.valueOf() - instant.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function ActivityItem({ event }: { event: ActivityEvent }) {
  const presentation = presentActivity(event);
  const area = areas[event.sourceClass] ?? { label: 'Shop record', icon: CircleHelp };
  const Icon = area.icon;
  const tone = statusTone(event.effectStatus);
  const amount =
    event.amountCents === undefined || event.amountCents === null
      ? null
      : (formatOwnerMoney(event.amountCents) ?? 'Amount unavailable');
  const recordedAt = new Date(event.serverTime);
  const clock = Number.isFinite(recordedAt.valueOf()) ? clockFormat.format(recordedAt) : null;
  const titleId = useId();
  const destination = event.detailRoute.startsWith('/owner/reports/sale/')
    ? 'Open sale details'
    : (routeLabels[event.detailRoute] ?? 'Open related page');
  return (
    <li className="luna-activity-item" data-tone={tone} aria-labelledby={titleId}>
      <span className="luna-activity-icon" aria-hidden="true">
        <Icon />
      </span>
      <div className="luna-activity-main">
        <p className="luna-activity-title">
          <Link id={titleId} to={event.detailRoute}>
            {presentation.title}
          </Link>
          <span className="luna-ws-status" data-tone={tone}>
            {presentation.status}
          </span>
        </p>
        <p className="luna-activity-meta">
          {clock ? <time dateTime={event.serverTime}>{clock}</time> : 'Time not recorded'} ·{' '}
          {actorText(event.actorRole)} · {area.label}
        </p>
        {presentation.detail && <p className="luna-activity-meta">{presentation.detail}</p>}
      </div>
      {amount && <span className="luna-activity-amount luna-fp-value">{amount}</span>}
      <details className="luna-activity-details">
        <summary>
          Details<span className="sr-only"> for {presentation.title}</span>
        </summary>
        <dl className="luna-fp-list">
          <InfoRow label="What happened">{presentation.title}</InfoRow>
          <InfoRow label="Status">{presentation.status}</InfoRow>
          <InfoRow label="Recorded by LUNA">
            <time dateTime={event.serverTime}>{formatOwnerTime(event.serverTime)}</time>
          </InfoRow>
          {event.clientCreatedAt && (
            <InfoRow
              label="Device time"
              note="When the device created the record. LUNA orders activity by the time above."
            >
              <time dateTime={event.clientCreatedAt}>{formatOwnerTime(event.clientCreatedAt)}</time>
            </InfoRow>
          )}
          <InfoRow label="Recorded by">
            {actorText(event.actorRole)}
            {event.actorUserId ? ` · account ${shortRef(event.actorUserId)}` : ''}
          </InfoRow>
          <InfoRow label="Shop session">
            {event.eventSessionId
              ? `Session ${event.eventSessionId.slice(0, 8)}`
              : 'No session recorded'}
          </InfoRow>
          {amount && <InfoRow label="Amount">{amount}</InfoRow>}
          <InfoRow label="Area">{area.label}</InfoRow>
          <InfoRow label="Event type">{presentation.eventTypeLabel}</InfoRow>
          <InfoRow label="Reference">
            {presentation.referenceLabel} · Record {event.sourceId.slice(-8)}
          </InfoRow>
        </dl>
        <Link className="luna-activity-open" to={event.detailRoute}>
          {destination}
        </Link>
      </details>
    </li>
  );
}

type DayGroup = ReturnType<typeof groupByJohannesburgDay>[number];

/** Stable identity for a day group; a day repeated by the server order gets an occurrence suffix. */
function dayIds(groups: readonly DayGroup[]) {
  const seen = new Map<string, number>();
  return groups.map((group) => {
    const occurrence = seen.get(group.key) ?? 0;
    seen.set(group.key, occurrence + 1);
    return occurrence === 0 ? group.key : `${group.key}#${occurrence}`;
  });
}

/**
 * One day of activity. The count only describes events this page has loaded: the oldest loaded
 * day may continue on an older page, so it says "loaded so far" until no older page exists.
 */
function ActivityDay({
  group,
  complete,
  matching,
  expanded,
  onToggle,
}: {
  group: DayGroup;
  complete: boolean;
  matching: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const baseId = useId();
  const dateId = `${baseId}-date`;
  const panelId = `${baseId}-events`;
  const count = group.events.length;
  const noun = `${matching ? 'matching ' : ''}${count === 1 ? 'event' : 'events'}`;
  const countText = complete ? `${count} ${noun}` : `${count} ${noun} loaded so far`;
  const list = (
    <ol className="luna-activity-list">
      {group.events.map((event) => (
        <ActivityItem key={event.eventId} event={event} />
      ))}
    </ol>
  );
  const heading = (
    <span className="luna-activity-day-text">
      <span id={dateId} className="luna-activity-day-date">
        {group.label}
      </span>
      <span className="luna-activity-day-count">{countText}</span>
    </span>
  );
  // A complete one-event day is already fully shown; it needs no expand control.
  if (count === 1 && complete)
    return (
      <section className="luna-activity-day" data-static="" aria-labelledby={dateId}>
        <h3 className="luna-activity-day-head">{heading}</h3>
        <div className="luna-activity-day-panel">{list}</div>
      </section>
    );
  return (
    <section
      className="luna-activity-day"
      data-expanded={expanded ? '' : undefined}
      aria-labelledby={dateId}
    >
      <h3 className="luna-activity-day-heading">
        <button
          type="button"
          className="luna-activity-day-head"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={onToggle}
        >
          <ChevronDown className="luna-activity-chevron" aria-hidden="true" />
          {heading}
          <span className="luna-activity-day-action" aria-hidden="true">
            {expanded ? 'Hide events' : 'View events'}
          </span>
        </button>
      </h3>
      <div id={panelId} className="luna-activity-day-panel" hidden={!expanded}>
        {list}
      </div>
    </section>
  );
}

export function OwnerActivityV2Page() {
  const { account } = useAccess();
  const fieldId = useId();
  const [params, setParams] = useSearchParams();
  const [pages, setPages] = useState<
    { scope: string; values: OwnerActivityFeedV2[] } | undefined
  >();
  const [firstSnapshot, setFirstSnapshot] = useState<
    { scope: string; value: OwnerActivityFeedV2 } | undefined
  >();
  const [olderState, setOlderState] = useState<{
    scope: string;
    state: 'loading' | 'failed';
  } | null>(null);
  const [classChoice, setClassChoice] = useState<{ from: string; to: string } | null>(null);
  // Days the Owner opened or closed, per filter scope. Unchosen days follow the default: the
  // newest day open, older days closed. Older pages merge into existing days, keeping the choice.
  const [dayChoices, setDayChoices] = useState<{
    scope: string;
    open: Readonly<Record<string, boolean>>;
  }>({ scope: '', open: {} });
  const eventClass = params.get('class') ?? 'ALL';
  const sessionId = params.get('session') ?? '';
  const fromText = params.get('from') ?? '';
  const toText = params.get('to') ?? '';
  const classFilter = eventClass === 'ALL' ? null : eventClass;
  const validSession = /^[0-9a-f-]{36}$/i.test(sessionId) ? sessionId : null;
  const parsedFrom =
    fromText && Number.isFinite(Date.parse(fromText)) ? new Date(fromText).toISOString() : null;
  const parsedTo =
    toText && Number.isFinite(Date.parse(toText)) ? new Date(toText).toISOString() : null;
  const filtersValid =
    (!sessionId || Boolean(validSession)) && !(parsedFrom && parsedTo && parsedFrom >= parsedTo);
  const filters = {
    eventClass: classFilter,
    sessionId: validSession,
    from: parsedFrom,
    to: parsedTo,
  };
  const filterScope = JSON.stringify([classFilter, validSession, parsedFrom, parsedTo]);
  const filtered = Boolean(classFilter || sessionId || fromText || toText);
  const data = useOwnerRead('activity-v2', filters, (shop) => {
    if (!filtersValid) throw new Error('Activity filters are invalid.');
    return ownerDashboardReads.activityFeedV2(
      readClient(),
      shop,
      50,
      null,
      classFilter,
      validSession,
      parsedFrom,
      parsedTo,
    );
  });
  const sessions = useOwnerRead('session', null, (shop) =>
    ownerDashboardReads.session(readClient(), shop),
  );
  // The same read (and cache entry) the Owner shell uses for its Attention badge.
  const attention = useOwnerRead('attention', { limit: 5 }, (shop) =>
    ownerDashboardReads.attention(readClient(), shop, 5),
  );
  const displayedFirst = firstSnapshot?.scope === filterScope ? firstSnapshot.value : data.data;
  const scopedPages = pages?.scope === filterScope ? pages.values : [];
  const loaded = [displayedFirst, ...scopedPages].filter((page): page is OwnerActivityFeedV2 =>
    Boolean(page),
  );
  const last = loaded.at(-1);
  // Cursor pages should never overlap; if one ever repeats an event, it is shown once.
  const seenEvents = new Set<string>();
  const events: ActivityEvent[] = [];
  for (const event of loaded.flatMap((page) => page.items)) {
    if (seenEvents.has(event.eventId)) continue;
    seenEvents.add(event.eventId);
    events.push(event);
  }
  const groups = groupByJohannesburgDay(events);
  const groupIds = dayIds(groups);
  const chosenDays = dayChoices.scope === filterScope ? dayChoices.open : {};
  const dayExpanded = (index: number) => chosenDays[groupIds[index]!] ?? index === 0;
  function toggleDay(index: number) {
    setDayChoices({
      scope: filterScope,
      open: { ...chosenDays, [groupIds[index]!]: !dayExpanded(index) },
    });
  }
  const olderNow = olderState?.scope === filterScope ? olderState.state : null;
  const chosenClass = classChoice?.from === eventClass ? classChoice.to : eventClass;
  const offline = data.isPending && data.fetchStatus === 'paused';

  // Router updates are rendered as transitions, so `params` can lag the address bar when two
  // filters change in quick succession. Each change starts from the current address instead.
  function currentParams() {
    return new URLSearchParams(window.location.search);
  }
  function updateFilter(name: 'class' | 'session' | 'from' | 'to', value: string) {
    const next = currentParams();
    if (value) next.set(name, value);
    else next.delete(name);
    next.delete('cursor');
    setParams(next, { replace: true });
  }
  function clearFilters() {
    const next = currentParams();
    for (const name of ['class', 'session', 'from', 'to', 'cursor']) next.delete(name);
    setParams(next, { replace: true });
  }
  async function older() {
    if (!last?.nextCursor || !account?.shopId || !filtersValid) return;
    if (firstSnapshot?.scope !== filterScope && displayedFirst)
      setFirstSnapshot({ scope: filterScope, value: displayedFirst });
    setOlderState({ scope: filterScope, state: 'loading' });
    const next = await ownerDashboardReads
      .activityFeedV2(
        readClient(),
        account.shopId,
        50,
        last.nextCursor,
        classFilter,
        validSession,
        parsedFrom,
        parsedTo,
      )
      .catch(() => null);
    if (next) {
      setPages((current) => ({
        scope: filterScope,
        values: [...(current?.scope === filterScope ? current.values : []), next],
      }));
      setOlderState(null);
    } else setOlderState({ scope: filterScope, state: 'failed' });
  }

  const sessionOptions = Array.from(
    new Set([
      ...(sessions.data?.currentSession ? [sessions.data.currentSession.sessionId] : []),
      ...(sessions.data?.windows.TODAY?.sessionIds ?? []),
      ...(sessions.data?.windows['7_TRADING_SESSIONS']?.sessionIds ?? []),
      ...(sessions.data?.windows['30_TRADING_SESSIONS']?.sessionIds ?? []),
    ]),
  );
  const actionable = attention.data?.totals.actionable;

  return (
    <div className="owner-page luna-fp luna-activity">
      <OwnerPageTitle>Shop Activity</OwnerPageTitle>
      <div className="luna-activity-intro">
        <p className="luna-ws-intro">Review recorded shop events and decisions.</p>
        <details className="luna-activity-about">
          <summary>
            <Info aria-hidden="true" />
            How activity is recorded
          </summary>
          <p>
            Recorded events from sales, refunds, cash, stock, credit, customers and shop sessions,
            newest first. Times are when LUNA’s server recorded each event. An accepted command does
            not prove its business effect.
          </p>
        </details>
      </div>

      <section
        className="owner-card luna-panel luna-fp-head"
        aria-labelledby="activity-filter-title"
      >
        <div className="luna-ws-panel-head">
          <h2 id="activity-filter-title">Filter activity</h2>
          {filtered && (
            <button type="button" className="luna-ws-button" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
        <div className="luna-fp-controls">
          <fieldset className="luna-fp-presets">
            <legend>Event type</legend>
            {eventClasses.map((item) => (
              <label key={item.value} className="luna-fp-preset">
                <input
                  type="radio"
                  name="activity-class"
                  value={item.value}
                  checked={chosenClass === item.value}
                  onChange={() => {
                    setClassChoice({ from: eventClass, to: item.value });
                    updateFilter('class', item.value === 'ALL' ? '' : item.value);
                  }}
                />
                <span>{item.label}</span>
              </label>
            ))}
          </fieldset>
          <div className="luna-activity-fields">
            <div className="luna-fp-field">
              <label htmlFor={`${fieldId}-session`}>Shop session</label>
              <select
                id={`${fieldId}-session`}
                value={sessionId}
                onChange={(event) => updateFilter('session', event.target.value)}
              >
                <option value="">All sessions</option>
                {sessionId && !sessionOptions.includes(sessionId) && (
                  <option value={sessionId}>Session {sessionId.slice(0, 8)}</option>
                )}
                {sessionOptions.map((id) => (
                  <option key={id} value={id}>
                    {sessions.data?.currentSession?.sessionId === id
                      ? `Current session · ${sessions.data.currentSession.businessDate}`
                      : `Earlier session · ${id.slice(0, 8)}`}
                  </option>
                ))}
              </select>
            </div>
            <div className="luna-fp-field">
              <label htmlFor={`${fieldId}-from`}>From (inclusive)</label>
              <input
                id={`${fieldId}-from`}
                type="datetime-local"
                value={parsedFrom ? activityFilterInput(parsedFrom) : ''}
                onChange={(event) =>
                  updateFilter(
                    'from',
                    event.target.value ? new Date(event.target.value).toISOString() : '',
                  )
                }
              />
            </div>
            <div className="luna-fp-field">
              <label htmlFor={`${fieldId}-to`}>To (exclusive)</label>
              <input
                id={`${fieldId}-to`}
                type="datetime-local"
                value={parsedTo ? activityFilterInput(parsedTo) : ''}
                onChange={(event) =>
                  updateFilter(
                    'to',
                    event.target.value ? new Date(event.target.value).toISOString() : '',
                  )
                }
              />
            </div>
          </div>
          <p className="luna-fp-hint">
            Filters are applied by LUNA’s server across all recorded activity. Enter times as they
            appear on this device.
          </p>
          {sessions.isError && (
            <p className="luna-fp-inline-status" role="status">
              Session choices are unavailable; clear the session filter or retry them.{' '}
              <button
                type="button"
                className="luna-fp-link-button"
                onClick={() => void sessions.refresh()}
              >
                Retry session choices
              </button>
            </p>
          )}
        </div>
        <div className="luna-fp-context">
          {displayedFirst && filtersValid && (
            <p className="luna-fp-muted" role="status">
              <span className="luna-fp-chip">
                Data quality: {displayedFirst.quality === 'COMPLETE' ? 'Complete' : 'Partial'}
              </span>{' '}
              Showing {events.length} {events.length === 1 ? 'event' : 'events'}, newest first
              {last?.hasMore ? ' · older activity available' : ''} · As of{' '}
              {formatOwnerTime(displayedFirst.asOf)}
              {data.isFetching ? ' · Updating…' : ''}
            </p>
          )}
          {actionable !== undefined && (
            <p className="luna-fp-muted">
              {actionable === 0
                ? 'Nothing needs action in Attention.'
                : `${actionable} ${actionable === 1 ? 'item needs' : 'items need'} action in Attention.`}{' '}
              <Link to="/owner/attention" className="luna-ws-jump">
                Open Attention
              </Link>
            </p>
          )}
        </div>
      </section>

      {!filtersValid && (
        <StatePanel kind="failure" title="Check the filters">
          <p>Enter a valid session UUID and an increasing time range.</p>
        </StatePanel>
      )}
      {filtersValid && offline && (
        <StatePanel kind="offline" title="You are offline">
          <p>Activity will load when this device is back online.</p>
        </StatePanel>
      )}
      {filtersValid && data.isLoading && !offline && (
        <section className="owner-card luna-panel luna-activity-loading" aria-busy="true">
          <p className="luna-fp-inline-status" role="status">
            Loading activity…
          </p>
          {[0, 1, 2, 3].map((row) => (
            <span key={row} className="luna-fp-skeleton-line" aria-hidden="true" />
          ))}
        </section>
      )}
      {filtersValid && data.isError && !displayedFirst && (
        <StatePanel
          kind="failure"
          title="Activity could not be loaded"
          action={
            <button type="button" className="luna-fp-button" onClick={() => void data.refresh()}>
              Retry loading Activity
            </button>
          }
        >
          <p>LUNA couldn’t load recorded activity. This is not an empty history.</p>
        </StatePanel>
      )}
      {filtersValid && data.isError && displayedFirst && (
        <p className="luna-fp-inline-status" role="alert">
          The latest update did not load; activity shown is as of{' '}
          {formatOwnerTime(displayedFirst.asOf)}.{' '}
          <button type="button" className="luna-fp-link-button" onClick={() => void data.refresh()}>
            Retry loading Activity
          </button>
        </p>
      )}

      {displayedFirst && filtersValid && events.length === 0 && (
        <StatePanel
          kind="empty"
          title={filtered ? 'No activity matches these filters' : 'No activity recorded yet'}
          action={
            filtered ? (
              <button type="button" className="luna-fp-button" onClick={clearFilters}>
                Clear filters
              </button>
            ) : undefined
          }
        >
          <p>
            {filtered
              ? 'No recorded activity matches these filters. Change or clear them to see more.'
              : 'Sales, stock, cash, credit and shop session events will appear here as your shop records them.'}
          </p>
        </StatePanel>
      )}

      {displayedFirst && filtersValid && events.length > 0 && (
        <WorkspacePanel
          id="activity-history"
          title="Activity history"
          description="Grouped by the day LUNA recorded each event (Johannesburg time). Open a day to see its events, and Details for times, session and reference."
        >
          <div className="luna-activity-days">
            {groups.map((group, index) => (
              <ActivityDay
                key={groupIds[index]}
                group={group}
                complete={
                  // A date the server order returns to is split; neither part is a full count.
                  groups.filter((other) => other.key === group.key).length === 1 &&
                  (index < groups.length - 1 || !last?.hasMore)
                }
                matching={filtered}
                expanded={dayExpanded(index)}
                onToggle={() => toggleDay(index)}
              />
            ))}
          </div>
          {last?.hasMore && (
            <div className="luna-activity-more">
              <button
                type="button"
                className="luna-ws-button"
                disabled={olderNow === 'loading'}
                onClick={() => void older()}
              >
                {olderNow === 'loading' ? 'Loading older activity…' : 'Show older activity'}
              </button>
              {olderNow === 'failed' && (
                <p className="luna-fp-inline-status" role="alert">
                  Older activity couldn’t be loaded. Try again.
                </p>
              )}
            </div>
          )}
          {!last?.hasMore && (
            <p className="luna-fp-muted luna-activity-end">
              End of recorded activity for these filters.
            </p>
          )}
        </WorkspacePanel>
      )}
    </div>
  );
}
