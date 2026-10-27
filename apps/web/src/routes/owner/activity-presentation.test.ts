import { describe, expect, it } from 'vitest';
import { presentActivity } from './activity-presentation';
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
