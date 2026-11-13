import { describe, expect, it } from 'vitest';
import { groupByJohannesburgDay, presentActivity } from './activity-presentation';
import type { OwnerActivityFeedV2 } from '@avyl/sync-contracts';

function item(eventType: string, summaryCode: string, effectStatus: string) {
  return {
    eventType,
    summaryCode,
    effectStatus,
    canonicalRef: { kind: 'sale', id: '84000000-0000-4000-8000-000000000001' },
  } as OwnerActivityFeedV2['items'][number];
}

describe('presentActivity', () => {
  it('uses titles only for known event semantics and translates supported statuses', () => {
    expect(
      presentActivity(item('sale.recorded', 'sale_recorded', 'BUSINESS_EFFECT_RECORDED')),
    ).toMatchObject({
      title: 'Sale recorded',
      status: 'Completed',
      detail: '',
    });
    expect(
      presentActivity(item('session.active', 'session_state_changed', 'RECORDED_EVENT')).title,
    ).toBe('Trading started');
    expect(
      presentActivity(
        item('cash.custody_handed_over', 'cash_custody_handed_over', 'BUSINESS_EFFECT_RECORDED'),
      ).title,
    ).toBe('Cash handed to custodian');
    expect(
      presentActivity(item('deposit.recorded', 'deposit_recorded', 'BUSINESS_EFFECT_RECORDED'))
        .title,
    ).toBe('Bank deposit recorded');
  });

  it('keeps unknown event types visible with a safe fallback', () => {
    expect(
      presentActivity(item('future.unknown_event', 'future_unknown_event', 'FUTURE_STATUS')),
    ).toEqual({
      title: 'Future Unknown Event',
      detail: 'Event type: future.unknown_event',
      status: 'Status unavailable',
      eventTypeLabel: 'future unknown event',
      referenceLabel: 'sale',
      amountCents: null,
      actorUserId: null,
    });
  });

  it('retains custody amount and actor identity while using the handover label', () => {
    const event = {
      ...item('cash.custody_handed_over', 'cash_custody_handed_over', 'BUSINESS_EFFECT_RECORDED'),
      amountCents: '25000',
      actorUserId: '60000000-0000-4000-8000-000000000001',
    } as OwnerActivityFeedV2['items'][number];
    expect(presentActivity(event)).toMatchObject({
      title: 'Cash handed to custodian',
      amountCents: '25000',
      actorUserId: '60000000-0000-4000-8000-000000000001',
    });
  });

  it('does not describe command acceptance as a completed effect', () => {
    expect(
      presentActivity(
        item('operation.accepted', 'operation_accepted', 'COMMAND_ACCEPTED_EFFECT_NOT_IMPLIED'),
      ).status,
    ).toBe('Command accepted; effect not confirmed');
  });
});

describe('activity day grouping', () => {
  const at = (eventId: string, serverTime: string) =>
    ({ eventId, serverTime }) as OwnerActivityFeedV2['items'][number];

  it('groups by the Johannesburg calendar day, not the browser’s, and keeps server order', () => {
    // 22:30 UTC on 12 Nov is 00:30 on 13 Nov in Johannesburg (UTC+2).
    const groups = groupByJohannesburgDay([
      at('c', '2026-11-13T08:00:00.000Z'),
      at('b', '2026-11-12T22:30:00.000Z'),
      at('a', '2026-11-12T21:59:00.000Z'),
    ]);
    expect(groups.map((group) => [group.key, group.events.map((event) => event.eventId)])).toEqual([
      ['2026-11-13', ['c', 'b']],
      ['2026-11-12', ['a']],
    ]);
    expect(groups[0]?.label).toBe('Friday, 13 November 2026');
  });

  it('never reorders: a day that reappears in server order starts a new run', () => {
    const groups = groupByJohannesburgDay([
      at('x', '2026-11-13T08:00:00.000Z'),
      at('y', '2026-11-12T08:00:00.000Z'),
      at('z', '2026-11-13T07:00:00.000Z'),
    ]);
    expect(groups.map((group) => group.events.map((event) => event.eventId))).toEqual([
      ['x'],
      ['y'],
      ['z'],
    ]);
  });

  it('keeps events with an unreadable time instead of inventing one', () => {
    const groups = groupByJohannesburgDay([at('q', 'not-a-time')]);
    expect(groups).toEqual([
      { key: 'unknown', label: 'Time not recorded', events: [at('q', 'not-a-time')] },
    ]);
  });
});

describe('activity titles for feed event types', () => {
  it('names refund, threshold, exception-close and recovery events in plain words', () => {
    const named = [
      ['sale.refund.payout_recorded', 'Refund payout recorded'],
      ['sale.refund.attempt_started', 'Refund started'],
      ['session.exception_closed', 'Shop closed with missing evidence'],
      ['catalogue.threshold_changed', 'Low-stock level changed'],
      ['local_recovery.claim_registered', 'Offline work submitted for review'],
    ] as const;
    for (const [type, title] of named)
      expect(presentActivity(item(type, 'x_y', 'RECORDED_EVENT'))).toMatchObject({
        title,
        detail: '',
      });
    expect(
      presentActivity(
        item('sale.refund.transition.approved', 'refund_state_changed', 'LIFECYCLE_STEP_RECORDED'),
      ).status,
    ).toBe('Step recorded');
  });
});
