import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import {
  AttentionDetailFallback,
  AttentionPagePresentation,
  RefundActivityFeed,
  RefundDetailPanel,
  RefundLifecycleTile,
} from './RefundPresentation.tsx';
import {
  formatRefundActivity,
  formatRefundAmount,
  parseAttentionPage,
  parseRefundActivity,
  refundReasonRowCopy,
} from './RefundPresentation.helpers.ts';

const id = '2b000000-0000-4000-8000-000000000010';
const saleId = '2b000000-0000-4000-8000-000000000011';
const attemptId = '2b000000-0000-4000-8000-000000000012';
const sessionId = '2b000000-0000-4000-8000-000000000013';
const timestamp = '2026-10-15T10:00:00.123456+02:00';

afterEach(cleanup);

function refundItem(reasonCode = 'refund_attempt_unresolved') {
  const childReason =
    reasonCode === 'refund_attempt_unresolved'
      ? 'refund_attempt_unresolved'
      : reasonCode === 'refund_financial_finalization_pending'
        ? 'refund_attempt_executed'
        : null;
  return {
    attentionId: `refund:${id}`,
    type: 'A1',
    severity: 'ACTION_REQUIRED',
    effectRisk: 'POSSIBLE_EXTERNAL_PAYMENT',
    status: 'OPEN',
    openedAt: timestamp,
    canonicalRef: { kind: 'refund_authorization', id, saleId },
    titleCode: 'A1',
    params: { amountCents: '9007199254740993', reasonCode },
    childReasons: childReason
      ? [
          {
            reasonCode: childReason,
            canonicalRef: { kind: 'refund_attempt', id: attemptId, sessionId },
            severity: 'ACTION_REQUIRED',
          },
        ]
      : [],
    actionRoute: 'refund',
    quality: 'NEEDS_ATTENTION',
    sourceLatestAt: timestamp,
  };
}

function page(items: unknown[], openParents = 22) {
  return {
    asOf: timestamp,
    status: 'AVAILABLE',
    items,
    count: items.length,
    totals: {
      openParents,
      critical: 2,
      actionRequired: 11,
      warning: 8,
      informational: 1,
      actionable: 13,
      categories: {
        cashIntegrity: 1,
        stockIntegrity: 2,
        unresolvedOperations: 3,
        credit: 4,
        stockLevel: 1,
        freshness: 2,
      },
      effectRisk: {
        NO_EXTERNAL_EFFECT: 0,
        POSSIBLE_CASH_CUSTODY: 1,
        POSSIBLE_EXTERNAL_PAYMENT: 1,
        POSSIBLE_PHYSICAL_GOODS: 0,
        POSSIBLE_COMBINED: 0,
        UNKNOWN_EFFECT: 0,
      },
    },
    hasMore: false,
    nextCursor: null,
  };
}

function event(eventType: string, summaryCode: string, actorRole = 'owner') {
  return {
    eventType,
    summaryCode,
    actorRole,
    serverTime: timestamp,
    canonicalRef: { kind: 'refund_authorization', id },
  };
}

describe('safe Attention page boundary', () => {
  it('keeps valid neighbours and server totals when an individual record has an unknown route', () => {
    const result = parseAttentionPage(
      page([
        refundItem(),
        { ...refundItem(), attentionId: 'future:item', actionRoute: 'refund_v2' },
      ]),
    );
    expect(result.kind).toBe('available');
    if (result.kind !== 'available') return;
    expect(result.totals.openParents).toBe(22);
    expect(result.items).toHaveLength(2);
    expect(result.items[0]?.kind).toBe('refund');
    expect(result.items[1]).toMatchObject({ kind: 'unsupported', attentionId: 'future:item' });
    render(
      <AttentionPagePresentation
        value={page([
          refundItem(),
          { ...refundItem(), attentionId: 'future:item', actionRoute: 'refund_v2' },
        ])}
      />,
    );
    expect(screen.getByText('22 open Attention items')).toBeInTheDocument();
    expect(screen.getByText(/still open/i)).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('retains an individually malformed record as a generic warning without unsafe content', () => {
    const malformed = {
      attentionId: '../../unsafe',
      type: 'A1',
      severity: 'SECRET',
      openedAt: 'not a date',
      instruction: 'Do this now',
    };
    const result = parseAttentionPage(page([malformed, refundItem()]));
    expect(result.kind).toBe('available');
    if (result.kind !== 'available') return;
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({
      kind: 'unsupported',
      attentionId: null,
      severity: 'Unknown',
    });
    render(<AttentionPagePresentation value={page([malformed, refundItem()])} />);
    expect(screen.getByText('22 open Attention items')).toBeInTheDocument();
    expect(screen.getByText(/can't show yet/i)).toBeInTheDocument();
    expect(screen.queryByText('Do this now')).not.toBeInTheDocument();
  });

  it('reports unavailable metadata safely and preserves safe records without totals or actions', () => {
    const invalid = { ...page([refundItem()]), asOf: 'bad timestamp' };
    const result = parseAttentionPage(invalid);
    expect(result).toMatchObject({ kind: 'unavailable', items: [{ kind: 'refund' }] });
    render(<AttentionPagePresentation value={invalid} />);
    expect(screen.getByText('Attention status unavailable')).toBeInTheDocument();
    expect(screen.getByText('Refund started; outcome not reported')).toBeInTheDocument();
    expect(screen.queryByText('Refund steps are unavailable.')).not.toBeInTheDocument();
    expect(screen.queryByText(/22 open Attention items/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('rejects unknown totals fields without trusting the count and keeps parseable items', () => {
    const invalid = page([refundItem()]);
    (invalid.totals as Record<string, unknown>).futureCount = 999;
    expect(parseAttentionPage(invalid).kind).toBe('unavailable');
    render(<AttentionPagePresentation value={invalid} />);
    expect(screen.getByText('Attention status unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/999/)).not.toBeInTheDocument();
    expect(screen.queryByText(/open Attention items/)).not.toBeInTheDocument();
  });

  it('handles missing and malformed envelopes as unavailable, never as empty or resolved', () => {
    for (const value of [undefined, null, {}, { items: 'broken' }]) {
      expect(parseAttentionPage(value).kind).toBe('unavailable');
    }
    const { rerender } = render(<AttentionPagePresentation value={undefined} />);
    expect(screen.getByText('Attention status unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No open attention items.')).not.toBeInTheDocument();
    rerender(<AttentionPagePresentation value={{ items: 'broken' }} />);
    expect(
      screen.getByText('Attention items could not be loaded. Their status is not known.'),
    ).toBeInTheDocument();
  });

  it('shows a genuine empty state only when canonical totals say there are no open items', () => {
    const { rerender } = render(<AttentionPagePresentation value={page([], 22)} />);
    expect(screen.getByText('22 open Attention items')).toBeInTheDocument();
    expect(screen.getByText('Attention items have not loaded yet.')).toBeInTheDocument();
    expect(screen.queryByText('No open attention items.')).not.toBeInTheDocument();
    rerender(<AttentionPagePresentation value={page([], 0)} />);
    expect(screen.getByText('0 open Attention items')).toBeInTheDocument();
    expect(screen.getByText('No open attention items.')).toBeInTheDocument();
  });

  it('keeps malformed detail records visible without identifiers, routes, or action controls', () => {
    render(
      <AttentionDetailFallback value={{ type: 'A1', params: { instruction: 'untrusted' } }} />,
    );
    expect(screen.getByText('Attention status unavailable')).toBeInTheDocument();
    expect(screen.getByText(/still open/i)).toBeInTheDocument();
    expect(screen.queryByText('untrusted')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('read-only refund detail and lifecycle', () => {
  it('shows exact validated sale, amount, attempt, uncertainty and finalisation facts', () => {
    render(<RefundDetailPanel value={refundItem('refund_attempt_unresolved')} />);
    expect(screen.getByText(saleId)).toBeInTheDocument();
    expect(screen.getByText('R90,071,992,547,409.93')).toBeInTheDocument();
    expect(screen.getByText('Execution outcome')).toBeInTheDocument();
    expect(screen.getByText('Uncertain; outcome not reported')).toBeInTheDocument();
    expect(screen.getByText('Refund started; outcome not reported')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Approval is not proof that a refund happened. Only a reported and finalised refund changes cash, card or credit records.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Refund steps are unavailable.')).not.toBeInTheDocument();
    expect(screen.queryByText(/money returned/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows finalisation pending and reported-attempt caveats without upgrading a report to payout proof', () => {
    render(<RefundDetailPanel value={refundItem('refund_financial_finalization_pending')} />);
    expect(screen.getByText('Financial finalisation')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText('Attempt reported done; payout not confirmed')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Approval is not proof that a refund happened. Only a reported and finalised refund changes cash, card or credit records.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Refund steps are unavailable.')).not.toBeInTheDocument();
  });

  it('restores the approved revoked-authoriser banner and does not infer execution', () => {
    render(<RefundDetailPanel value={refundItem('refund_authorizer_revoked')} />);
    expect(
      screen.getByText(
        'The Owner who approved this refund no longer has access. Cancel it or let it expire, then approve again if needed.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('No attempt has started')).toBeInTheDocument();
    expect(screen.queryByText('Refund steps are unavailable.')).not.toBeInTheDocument();
  });

  it('uses the malformed-detail fallback without claiming a task-reader failure', () => {
    render(<RefundDetailPanel value={{ ...refundItem(), params: { amountCents: 1 } }} />);
    expect(screen.getByText('Refund details could not be shown.')).toBeInTheDocument();
    expect(screen.queryByText(/Refund steps/)).not.toBeInTheDocument();
    expect(screen.queryByText(saleId)).not.toBeInTheDocument();
  });

  it('keeps malformed refundLifecycle isolated and renders zero and nonzero server summaries', () => {
    const empty = {
      unresolvedAttempts: 0,
      executedNotCompleted: 0,
      revokedAuthorizerUntouched: 0,
      nearExpiry: 0,
    };
    const { rerender } = render(
      <MemoryRouter>
        <RefundLifecycleTile value={empty} />
      </MemoryRouter>,
    );
    expect(screen.getByText('No refunds need action.')).toBeInTheDocument();
    rerender(
      <MemoryRouter>
        <RefundLifecycleTile value={{ ...empty, unresolvedAttempts: 1 }} />
      </MemoryRouter>,
    );
    expect(screen.getByText('1 unresolved attempt')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Attention' })).toHaveAttribute(
      'href',
      '/owner/attention',
    );
    rerender(<RefundLifecycleTile value={{ ...empty, unexpected: 2 }} />);
    expect(screen.getByText('Refund status unavailable.')).toBeInTheDocument();
  });

  it('formats PostgreSQL bigint cents without converting through an unsafe JavaScript number', () => {
    expect(formatRefundAmount('9223372036854775807')).toBe('R92,233,720,368,547,758.07');
  });
});

describe('canonical refund Activity presentation', () => {
  it('validates and presents all seven SQL event kinds using the frozen short row copy', () => {
    const rows = [
      [
        event('sale.refund.authorized', 'refund_state_changed'),
        'Refund approved (not yet carried out)',
      ],
      [
        event('sale.refund.executing', 'refund_state_changed', 'worker'),
        'Refund being carried out',
      ],
      [
        event('sale.refund.executed', 'refund_state_changed', 'worker'),
        'Refund steps reported done',
      ],
      [event('sale.refund.completed', 'refund_state_changed', 'worker'), 'Refund completed'],
      [event('sale.refund.cancelled', 'refund_state_changed'), 'Refund cancelled'],
      [
        event('sale.refund.attempt_started', 'refund_attempt_started', 'worker'),
        'Refund step started',
      ],
      [
        event('sale.refund.attempt_reported', 'refund_attempt_executed', 'worker'),
        'Refund step reported: done',
      ],
      [
        event('sale.refund.attempt_reported', 'refund_attempt_not_executed'),
        'Refund step reported: not done',
      ],
      [
        event('sale.refund.attempt_reported', 'refund_attempt_uncertain'),
        'Refund step reported: unsure',
      ],
    ] as const;
    for (const [record, copy] of rows) {
      const parsed = parseRefundActivity(record);
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(formatRefundActivity(parsed.data)).toBe(copy);
    }
    expect(refundReasonRowCopy.refund_attempt_unresolved).toBe(
      'Refund started; outcome not reported',
    );
    expect(refundReasonRowCopy.refund_financial_finalization_pending).toBe(
      'Refund steps done; not yet finalised',
    );
  });

  it('renders complete real event metadata and leaves unsupported events generic and non-actionable', () => {
    render(
      <RefundActivityFeed
        value={[
          event('sale.refund.attempt_reported', 'refund_attempt_uncertain', 'worker'),
          {
            ...event('sale.refund.future', 'unknown_summary'),
            actorRole: 'owner',
            detail: 'do not trust',
          },
        ]}
      />,
    );
    expect(screen.getByText('Refund step reported: unsure')).toBeInTheDocument();
    expect(screen.getByText('worker')).toBeInTheDocument();
    expect(screen.getByText('owner')).toBeInTheDocument();
    expect(screen.getAllByText(timestamp)).toHaveLength(2);
    expect(screen.getByText('Shop activity recorded')).toBeInTheDocument();
    expect(screen.queryByText('do not trust')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('rejects Owner-only event spoofing and unsupported event records', () => {
    // DRIFT-T1: a Worker's not_executed report legitimately emits sale.refund.authorized.
    expect(
      parseRefundActivity(event('sale.refund.authorized', 'refund_state_changed', 'worker'))
        .success,
    ).toBe(true);
    expect(
      parseRefundActivity(event('sale.refund.cancelled', 'refund_state_changed', 'worker')).success,
    ).toBe(false);
    render(
      <RefundActivityFeed
        value={[event('sale.refund.cancelled', 'refund_state_changed', 'worker')]}
      />,
    );
    expect(screen.getByText('Shop activity recorded')).toBeInTheDocument();
    expect(screen.queryByText('Refund cancelled')).not.toBeInTheDocument();
  });
});
