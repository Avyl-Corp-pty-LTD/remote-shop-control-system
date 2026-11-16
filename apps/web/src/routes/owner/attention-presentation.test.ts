import { describe, expect, it } from 'vitest';
import {
  parseOwnerAttentionItem,
  parseOwnerAttentionItemsPage,
  type OwnerAttentionQualityTotalsV1,
} from '@avyl/sync-contracts';
import {
  assessAttention,
  attentionDestinations,
  attentionEntries,
  attentionKeyFact,
  attentionStatus,
  groupAttentionEntries,
  hasOwnerDecisionHere,
  qualityDegraded,
} from './attention-presentation';

const id = (n: number) => `3a000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = {
  status: 'OPEN',
  openedAt: '2026-11-16T08:00:00.000Z',
  childReasons: [],
  quality: 'NEEDS_ATTENTION',
  sourceLatestAt: null,
  effectRisk: null,
};
const operation = (n: number, type = 'C1') => ({
  ...base,
  attentionId: `operation:${id(n)}`,
  type,
  titleCode: type,
  severity: type === 'W7' ? 'WARNING' : 'CRITICAL',
  effectRisk: 'POSSIBLE_CASH_CUSTODY',
  canonicalRef: { kind: 'operation', id: id(n), sessionId: id(90) },
  params: { reasonCode: 'operation_needs_attention' },
  actionRoute: 'attention',
});
const cashVariance = (n: number, attemptSeq?: number) => ({
  ...base,
  attentionId: `cash_variance:${id(n)}`,
  type: 'A4',
  titleCode: 'A4',
  severity: 'ACTION_REQUIRED',
  canonicalRef: {
    kind: 'cash_count',
    id: id(n),
    sessionId: id(90),
    ...(attemptSeq ? { attemptSeq } : {}),
  },
  params: { amountCents: '-5000', reasonCode: 'cash_variance_unreviewed' },
  actionRoute: 'cash',
});
const lowStock = (n: number) => ({
  ...base,
  attentionId: `stock_level:${id(n)}:low`,
  type: 'W2',
  titleCode: 'W2',
  severity: 'WARNING',
  canonicalRef: { kind: 'product', id: id(n) },
  params: { quantityThousandths: '2000', reasonCode: 'low_stock', productName: 'Bread' },
  actionRoute: 'stock',
});
const refund = (n: number, saleId?: string) => ({
  ...base,
  attentionId: `refund:${id(n)}`,
  type: 'A1',
  titleCode: 'A1',
  severity: 'ACTION_REQUIRED',
  effectRisk: 'POSSIBLE_CASH_CUSTODY',
  canonicalRef: { kind: 'refund_authorization', id: id(n), ...(saleId ? { saleId } : {}) },
  params: { amountCents: '4500', reasonCode: 'refund_attempt_unresolved' },
  actionRoute: 'refund',
});
const claim = (n: number) => ({
  ...operation(n, 'A1'),
  attentionId: `local_claim:${id(n)}`,
  canonicalRef: { kind: 'local_recovery_claim', id: id(n) },
  params: { reasonCode: 'device_claim_registered' },
});
const device = (pending: number | null) => ({
  ...base,
  attentionId: `device_freshness:${id(70)}`,
  type: 'W5',
  titleCode: 'W5',
  severity: 'WARNING',
  canonicalRef: { kind: 'device', id: id(70) },
  params: { reasonCode: 'worker_pending_work', smallInteger: pending },
  actionRoute: 'system',
});
const envelope = (value: unknown) => {
  const parsed = parseOwnerAttentionItem(value);
  if (parsed.kind !== 'envelope') throw new Error('fixture did not parse');
  return parsed.value;
};
const totals = {
  openParents: 0,
  critical: 0,
  actionRequired: 0,
  warning: 0,
  informational: 0,
  actionable: 0,
  categories: {
    cashIntegrity: 0,
    stockIntegrity: 0,
    unresolvedOperations: 0,
    credit: 0,
    stockLevel: 0,
    freshness: 0,
  },
  effectRisk: {
    NO_EXTERNAL_EFFECT: 0,
    POSSIBLE_CASH_CUSTODY: 0,
    POSSIBLE_EXTERNAL_PAYMENT: 0,
    POSSIBLE_PHYSICAL_GOODS: 0,
    POSSIBLE_COMBINED: 0,
    UNKNOWN_EFFECT: 0,
  },
};
const page = (items: unknown[], open = items.length) =>
  parseOwnerAttentionItemsPage({
    asOf: '2026-11-16T08:05:00.000Z',
    status: 'AVAILABLE',
    items,
    count: items.length,
    totals: { ...totals, openParents: open },
    hasMore: false,
    nextCursor: null,
  });
const quality = (
  overrides: Partial<OwnerAttentionQualityTotalsV1> = {},
): OwnerAttentionQualityTotalsV1 => ({
  definitionVersion: 1,
  asOf: '2026-11-16T08:05:00.000Z',
  status: 'AVAILABLE',
  freshness: 'CURRENT',
  openParents: 0,
  assessedCount: 0,
  couldNotBeFullyAssessed: 0,
  qualityCounts: { GOOD: 0, INCOMPLETE: 0, NEEDS_ATTENTION: 0, UNKNOWN: 0 },
  severityCounts: { critical: 0, actionRequired: 0, warning: 0, informational: 0, actionable: 0 },
  categoryCounts: totals.categories,
  allClear: true,
  itemsTruncated: false,
  ...overrides,
});

describe('Needs Owner Action grouping', () => {
  it('holds only items with an existing review control on this page, in server order', () => {
    const entries = attentionEntries([
      page([
        operation(1),
        refund(2, id(80)),
        cashVariance(3, 4),
        lowStock(4),
        claim(5),
        cashVariance(6),
        operation(7, 'W7'),
        { surprise: true },
      ]),
    ]);
    const groups = groupAttentionEntries(entries);
    expect(groups.decisions.map((entry) => entry.key)).toEqual([
      `operation:${id(1)}`,
      `cash_variance:${id(3)}`,
      `local_claim:${id(5)}`,
    ]);
    // Refunds are decided in Refunds; an A4 without its closing attempt has no review here;
    // W7 waits for related work; an unparsed item never offers an action.
    expect(groups.issues.map((entry) => entry.key)).toEqual([
      `refund:${id(2)}`,
      `stock_level:${id(4)}:low`,
      `cash_variance:${id(6)}`,
      `operation:${id(7)}`,
      'unparsed:0:7',
    ]);
    expect(groups.ordered).toHaveLength(entries.length);
  });

  it('never infers a decision from severity alone', () => {
    const critical = parseOwnerAttentionItem({ ...lowStock(1), severity: 'CRITICAL' });
    expect(hasOwnerDecisionHere(critical)).toBe(false);
  });

  it('drops a repeated attention id across appended pages', () => {
    const entries = attentionEntries([page([operation(1), lowStock(2)]), page([lowStock(2)])]);
    expect(entries.map((entry) => entry.key)).toEqual([
      `operation:${id(1)}`,
      `stock_level:${id(2)}:low`,
    ]);
  });
});

describe('authoritative destinations', () => {
  it('sends each item to the workspace that owns it, never back to Attention', () => {
    expect(attentionDestinations(envelope(refund(1, id(80))))).toEqual([
      { to: `/owner/refunds?saleId=${id(80)}`, label: 'Open in Refunds' },
      { to: `/owner/reports/sale/${id(80)}`, label: 'Open original sale and refund history' },
    ]);
    expect(attentionDestinations(envelope(refund(1)))).toEqual([
      { to: '/owner/refunds?view=exceptions', label: 'Open Refunds' },
    ]);
    expect(attentionDestinations(envelope(cashVariance(1, 2)))[0]?.to).toBe(
      '/owner/cash/reconciliation',
    );
    expect(attentionDestinations(envelope(lowStock(1)))[0]?.to).toBe('/owner/stock?view=products');
    expect(attentionDestinations(envelope(device(0)))[0]?.to).toBe('/owner#system');
    expect(attentionDestinations(envelope(operation(1)))).toEqual([]);
    expect(attentionDestinations(envelope(claim(1)))).toEqual([]);
  });
});

describe('row facts and status', () => {
  it('reports what the reader returned and nothing else', () => {
    expect(attentionKeyFact(envelope(lowStock(1)))).toBe('Bread · 2 units');
    expect(attentionKeyFact(envelope(refund(1)))).toBe('Authorised R45.00');
    expect(attentionKeyFact(envelope(device(3)))).toBe('3 waiting on the tablet');
    expect(attentionKeyFact(envelope(device(0)))).toBeNull();
    expect(attentionKeyFact(envelope(device(null)))).toBeNull();
  });

  it('keeps acknowledged distinct from resolved', () => {
    const acknowledged = envelope({
      ...operation(1),
      params: { reasonCode: 'owner_acknowledged' },
    });
    expect(attentionStatus(acknowledged)).toEqual({
      text: 'Acknowledged — not verified',
      tone: 'warn',
    });
    expect(attentionStatus(envelope(cashVariance(1, 2))).text).toBe('Not reviewed');
    expect(
      attentionStatus(
        envelope({ ...cashVariance(1, 2), params: { reasonCode: 'cash_variance_reopened' } }),
      ).text,
    ).toBe('Review reopened');
  });
});

describe('guarded all-clear assessment', () => {
  const empty = page([]);
  it('declares all-clear only for a current, complete, empty assessment', () => {
    expect(
      assessAttention({
        page: empty,
        snapshotAge: 'CURRENT',
        online: true,
        quality: quality(),
        qualityFailed: false,
      }).kind,
    ).toBe('ALL_CLEAR');
  });

  it.each([
    ['offline', { online: false }, 'STALE'],
    ['stale snapshot', { snapshotAge: 'STALE' as const }, 'STALE'],
    ['unknown freshness', { snapshotAge: 'UNKNOWN' as const }, 'FRESHNESS_UNKNOWN'],
    ['recent snapshot', { snapshotAge: 'RECENT' as const }, 'RECENT'],
    ['quality loading', { quality: undefined }, 'QUALITY_LOADING'],
    ['quality failed', { quality: undefined, qualityFailed: true }, 'QUALITY_UNAVAILABLE'],
    ['partial quality', { quality: quality({ status: 'PARTIAL', allClear: false }) }, 'PARTIAL'],
    ['stale quality', { quality: quality({ freshness: 'STALE' }) }, 'PARTIAL'],
    [
      'unknown item quality',
      {
        quality: quality({
          qualityCounts: { GOOD: 0, INCOMPLETE: 0, NEEDS_ATTENTION: 0, UNKNOWN: 1 },
        }),
      },
      'PARTIAL',
    ],
    ['unassessed items', { quality: quality({ couldNotBeFullyAssessed: 2 }) }, 'PARTIAL'],
    ['server says not clear', { quality: quality({ allClear: false }) }, 'COMPLETE'],
  ])('%s is not an all-clear', (_label, overrides, expected) => {
    expect(
      assessAttention({
        page: empty,
        snapshotAge: 'CURRENT',
        online: true,
        quality: quality(),
        qualityFailed: false,
        ...overrides,
      }).kind,
    ).toBe(expected);
  });

  it('never calls a shop with open items clear', () => {
    expect(
      assessAttention({
        page: page([lowStock(1)]),
        snapshotAge: 'CURRENT',
        online: true,
        quality: quality({ openParents: 1, assessedCount: 1, allClear: false }),
        qualityFailed: false,
      }).kind,
    ).toBe('COMPLETE');
  });

  it('treats truncated quality totals as degraded', () => {
    expect(qualityDegraded(quality({ itemsTruncated: true }))).toBe(true);
    expect(qualityDegraded(quality())).toBe(false);
  });
});
