import type {
  OwnerCashSummary,
  OwnerFreshnessSummary,
  OwnerHomeSummaryEnvelope,
  OwnerSalesReportV1,
  OwnerSalesSummary,
  OwnerSessionWindows,
  OwnerStockSummary,
} from '@avyl/sync-contracts';
import { formatOwnerMoney } from './owner-formatters';

/**
 * Pure derivations for the Owner Overview. Every value here comes from a server reader; when the
 * reader cannot establish a fact the result says so ("unknown"/"unavailable") instead of inventing
 * a zero, a trend or an "all clear".
 */

export type Tone = 'ok' | 'neutral' | 'warn' | 'alert' | 'unknown';

type CurrentSession = NonNullable<OwnerSessionWindows['currentSession']>;

// ---------------------------------------------------------------------------------------------
// Shop status

export function shopStatus(input: {
  readonly windows: OwnerSessionWindows | undefined;
  readonly failed: boolean;
}): { label: string; tone: Tone; session: CurrentSession | null } {
  if (input.failed) return { label: 'Unavailable', tone: 'unknown', session: null };
  if (!input.windows) return { label: 'Checking…', tone: 'unknown', session: null };
  const session = input.windows.currentSession;
  if (!session) return { label: 'No session yet', tone: 'neutral', session: null };
  switch (session.state) {
    case 'ACTIVE':
      return { label: 'Trading', tone: 'ok', session };
    case 'OPEN':
      return { label: 'Opening', tone: 'warn', session };
    case 'CLOSING':
      return { label: 'Closing', tone: 'warn', session };
    case 'CLOSED':
      return { label: 'Closed', tone: 'neutral', session };
  }
}

// ---------------------------------------------------------------------------------------------
// Last confirmed sale: newest server-accepted sale in the recent sessions window. Queued, failed or
// unsynced tablet work never appears in owner_sales_summary.recentSales.

export function lastConfirmedSale(input: {
  readonly summary: OwnerSalesSummary | undefined;
  readonly failed: boolean;
}):
  | { kind: 'unavailable' }
  | { kind: 'loading' }
  | { kind: 'none' }
  | { kind: 'sale'; recordedAt: string; grossCents: string; actorRole: 'owner' | 'worker' } {
  if (input.failed) return { kind: 'unavailable' };
  if (!input.summary) return { kind: 'loading' };
  if (input.summary.status === 'UNAVAILABLE') return { kind: 'unavailable' };
  const newest = input.summary.recentSales[0];
  if (!newest) return { kind: 'none' };
  return {
    kind: 'sale',
    recordedAt: newest.recordedAt,
    grossCents: newest.grossCents,
    actorRole: newest.actorRole,
  };
}

export function relativeTime(iso: string, now: number = Date.now()): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return 'Time not recorded';
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

// ---------------------------------------------------------------------------------------------
// Cash control

export type CashControl = {
  label: string;
  detail: string | null;
  tone: Tone;
};

export function cashControl(input: {
  readonly home: OwnerHomeSummaryEnvelope['cash'] | undefined;
  readonly summary: OwnerCashSummary | undefined;
  readonly sessionId: string | null;
  readonly failed: boolean;
  /** The separate cash-summary read failed; its counts are then unknown, never "none". */
  readonly summaryFailed?: boolean;
}): CashControl {
  if (input.failed) return { label: 'Unavailable', detail: null, tone: 'unknown' };
  const cash = input.home;
  if (!cash) return { label: 'Checking…', detail: null, tone: 'unknown' };
  if (cash.status === 'UNAVAILABLE') return { label: 'Unavailable', detail: null, tone: 'unknown' };
  if (cash.status === 'NO_CURRENT_BUSINESS_SESSION')
    return { label: 'No session', detail: 'Opens with the next session', tone: 'neutral' };
  if (cash.basisState !== 'ESTABLISHED')
    return {
      label: 'Opening cash unknown',
      detail: 'Expected cash cannot be worked out',
      tone: 'alert',
    };
  const summaryKnown =
    input.summary?.status === 'AVAILABLE' && input.summary.sessionId === input.sessionId;
  if (!summaryKnown) {
    // Without this session's cash summary the count is unknown. Home's own variance, when present,
    // is still a server fact and must not be hidden.
    if (cash.varianceCents != null && cash.varianceCents !== '0')
      return {
        label: 'Count difference',
        detail: differenceText(cash.varianceCents),
        tone: 'alert',
      };
    return {
      label: 'Basis established',
      detail:
        input.summaryFailed || input.summary !== undefined
          ? 'Count status unavailable'
          : 'Checking count…',
      tone: 'unknown',
    };
  }
  const count = input.summary?.status === 'AVAILABLE' ? (input.summary.latestCount ?? null) : null;
  if (count?.varianceCents != null && count.varianceCents !== '0') {
    const reviewed = count.review.disposition === 'REVIEWED';
    return {
      label: reviewed ? 'Difference reviewed' : 'Count difference',
      detail: differenceText(count.varianceCents),
      tone: reviewed ? 'neutral' : 'alert',
    };
  }
  if (count?.varianceCents === '0')
    return { label: 'Counted, no difference', detail: null, tone: 'ok' };
  if (cash.countState === 'SUBMITTED')
    return { label: 'Count submitted', detail: 'Difference not established', tone: 'warn' };
  return { label: 'Basis established', detail: 'No physical count yet', tone: 'ok' };
}

export function differenceText(varianceCents: string): string {
  if (!/^-?(0|[1-9]\d*)$/u.test(varianceCents)) return 'Difference unknown';
  const value = BigInt(varianceCents);
  const magnitude = formatOwnerMoney((value < 0n ? -value : value).toString()) ?? 'amount unknown';
  if (value < 0n) return `${magnitude} short`;
  if (value > 0n) return `${magnitude} over`;
  return 'No difference';
}

// ---------------------------------------------------------------------------------------------
// Sales context: the headline is the server's TODAY window, which is the latest session.

export function salesContext(session: CurrentSession | null): {
  label: string;
  live: boolean;
} | null {
  if (!session) return null;
  if (session.state === 'CLOSED') return { label: 'Last session (closed)', live: false };
  if (session.state === 'OPEN') return { label: 'Current session (not trading yet)', live: false };
  if (session.state === 'CLOSING') return { label: 'Current session (closing)', live: true };
  return { label: 'Current session', live: true };
}

/**
 * Net sales come from the DAY sales report for the session's business date. They are only shown when
 * that report covers exactly the headline session, so a day with several sessions is never mixed in.
 */
export function comparableNetSales(
  report: OwnerSalesReportV1 | undefined,
  sessionId: string | null,
): string | null {
  if (!report || !sessionId || report.status !== 'AVAILABLE' || !report.metrics) return null;
  const sessions = report.period.sessions;
  if (sessions.length !== 1 || sessions[0]?.sessionId !== sessionId) return null;
  return report.metrics.netCompletedSalesCents;
}

export type PaymentPart = {
  key: 'cash' | 'card' | 'credit' | 'unallocated';
  label: string;
  cents: string;
  share: number | null;
};

/**
 * Shares are of the recorded payment amounts only. When any part is negative (refunds can reverse
 * more than was taken in a window) no bar is drawn, because proportions would be meaningless.
 */
export function paymentMix(summary: OwnerSalesSummary | undefined): {
  parts: PaymentPart[];
  drawable: boolean;
} | null {
  if (!summary || summary.status !== 'AVAILABLE') return null;
  const raw = [
    ['cash', 'Cash', summary.cashCents],
    ['card', 'Card', summary.cardCents],
    ['credit', 'Credit (owed)', summary.creditCents],
    ['unallocated', 'Unallocated', summary.unallocatedTenderCents],
  ] as const;
  if (raw.some(([, , cents]) => cents === null || !/^-?(0|[1-9]\d*)$/u.test(cents))) return null;
  const values = raw.map(([, , cents]) => BigInt(cents as string));
  const negative = values.some((value) => value < 0n);
  const total = values.reduce((sum, value) => (value > 0n ? sum + value : sum), 0n);
  const drawable = !negative && total > 0n;
  const parts = raw
    .map(([key, label, cents], index) => ({
      key,
      label,
      cents: cents as string,
      share: drawable ? Number((values[index]! * 10_000n) / total) / 100 : null,
    }))
    // Unallocated is legacy-only; hide it when it is exactly zero.
    .filter((part) => !(part.key === 'unallocated' && part.cents === '0'));
  return { parts, drawable };
}

export type ChartBar = {
  sessionId: string;
  businessDate: string;
  cents: bigint | null;
  transactions: number;
  inProgress: boolean;
  heightPercent: number;
};

/** Real sessions only, oldest first. Nothing is interpolated or padded. */
export function sessionBars(summary: OwnerSalesSummary | undefined): {
  bars: ChartBar[];
  maxCents: bigint;
} {
  if (!summary || summary.status !== 'AVAILABLE') return { bars: [], maxCents: 0n };
  const indexed = summary.sessions.map((session, index) => ({ session, index }));
  indexed.sort(
    (a, b) =>
      a.session.businessDate.localeCompare(b.session.businessDate) ||
      Number(a.session.inProgress) - Number(b.session.inProgress) ||
      a.index - b.index,
  );
  const parsed = indexed.map(({ session }) => {
    let cents: bigint | null;
    try {
      cents = BigInt(session.grossSalesCents);
    } catch {
      cents = null;
    }
    return { session, cents };
  });
  const maxCents = parsed.reduce(
    (top, { cents }) => (cents !== null && cents > top ? cents : top),
    0n,
  );
  const bars = parsed.map(({ session, cents }) => ({
    sessionId: session.sessionId,
    businessDate: session.businessDate,
    cents,
    transactions: session.transactionCount,
    inProgress: session.inProgress,
    heightPercent:
      cents === null || cents <= 0n || maxCents === 0n
        ? 0
        : Math.max(3, Number((cents * 1000n) / maxCents) / 10),
  }));
  return { bars, maxCents };
}

// ---------------------------------------------------------------------------------------------
// Stock health

export function stockHealth(stock: OwnerStockSummary | undefined) {
  if (!stock || stock.status !== 'AVAILABLE' || !stock.counts) return null;
  const counts = stock.counts;
  const thresholdGap = counts.missingThreshold > 0;
  return {
    outOfStock: counts.outOfStock,
    lowStock: counts.lowStock,
    /** A zero low-stock count only means "none found" among products that have a low-stock level. */
    lowStockComplete: !thresholdGap,
    secondary: [
      {
        key: 'reconciliation',
        label: 'Reconciliation required',
        value: stock.reconciliationRequiredCount ?? 0,
        urgent: true,
      },
      {
        key: 'decisions',
        label: 'Pending stock decisions',
        value: stock.unresolvedDiscrepancyCount ?? 0,
        urgent: true,
      },
      {
        key: 'receiving',
        label: 'Receiving exceptions',
        value: stock.receivingExceptionCount ?? 0,
        urgent: true,
      },
      {
        key: 'uninitialised',
        label: 'Stock not recorded yet',
        value: counts.notInitialized,
        urgent: false,
      },
      {
        key: 'thresholds',
        label: 'No low-stock level set',
        value: counts.missingThreshold,
        urgent: false,
      },
    ],
    quality: stock.quality,
    possibleUnsynced: stock.possibleUnsynced === true,
  };
}

// ---------------------------------------------------------------------------------------------
// Setup readiness: only outstanding items are ever shown.

export type SetupReadiness = {
  products: number;
  missingPrices: number;
  openingStock: number;
  openingFloat: boolean;
  workers: number;
};

export type SetupTask = {
  key: string;
  label: string;
  to: string;
  action: string;
  required: boolean;
};

export function parseSetupReadiness(data: unknown): SetupReadiness | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const value = data as Record<string, unknown>;
  if (
    [
      value.activeProducts,
      value.fixedPriceProductsMissingPrice,
      value.productsWithOpeningStock,
      value.activeWorkers,
    ].some((entry) => typeof entry !== 'number')
  )
    return null;
  return {
    products: value.activeProducts as number,
    missingPrices: value.fixedPriceProductsMissingPrice as number,
    openingStock: value.productsWithOpeningStock as number,
    openingFloat: value.openingFloatRecorded === true,
    workers: value.activeWorkers as number,
  };
}

export function outstandingSetupTasks(readiness: SetupReadiness): SetupTask[] {
  const tasks: (SetupTask & { done: boolean })[] = [
    {
      key: 'products',
      label:
        readiness.products === 0
          ? 'Add at least one product'
          : `Set a price for ${readiness.missingPrices} ${readiness.missingPrices === 1 ? 'product' : 'products'}`,
      done: readiness.products > 0 && readiness.missingPrices === 0,
      to: '/owner/catalogue',
      action: 'Open Catalogue',
      required: true,
    },
    {
      key: 'opening-cash',
      label: 'Record the opening cash',
      done: readiness.openingFloat,
      to: '/owner/cash/movements',
      action: 'Open Cash movements',
      required: true,
    },
    {
      key: 'opening-stock',
      label: 'Record opening stock for the products you carry',
      done: readiness.openingStock > 0,
      to: '/owner/stock',
      action: 'Open Stock',
      required: false,
    },
    {
      key: 'workers',
      label: 'Invite the Workers who run the shop',
      done: readiness.workers > 0,
      to: '/owner/settings/workers',
      action: 'Manage Workers',
      required: false,
    },
  ];
  return tasks
    .filter((task) => !task.done)
    .map(({ key, label, to, action, required }) => ({ key, label, to, action, required }));
}

// ---------------------------------------------------------------------------------------------
// System health: what devices last reported. It never claims "all synced".

export function systemHealth(freshness: OwnerFreshnessSummary | undefined) {
  if (!freshness) return null;
  const devices = freshness.devices;
  const enrolled = devices.filter((device) => device.enrolled);
  const reporting = enrolled.filter((device) => device.freshness === 'CURRENT').length;
  const aging = enrolled.filter((device) => device.freshness === 'RECENT').length;
  const silent = enrolled.filter(
    (device) => device.freshness === 'STALE' || device.freshness === 'UNKNOWN',
  ).length;
  const reportedWaiting = enrolled.reduce(
    (sum, device) => sum + Number(device.reportedPendingCount ?? '0'),
    0,
  );
  const tone: Tone =
    enrolled.length === 0
      ? 'neutral'
      : reportedWaiting > 0 || silent > 0
        ? 'warn'
        : aging > 0
          ? 'neutral'
          : 'ok';
  return {
    tone,
    enrolled: enrolled.length,
    reporting,
    aging,
    silent,
    reportedWaiting,
    lastOperationAt: freshness.lastOperationAt,
    devices,
  };
}
