import { describe, expect, it } from 'vitest';
import {
  authorityFailureMessage,
  decisionFailureMessage,
  escalationLabel,
  isPastExpiry,
  mergeActivityItems,
  reachedStage,
  refundTaskStage,
  shortRef,
} from './refund-presentation';

describe('refund presentation helpers', () => {
  it('names the backend escalation codes and keeps unknown ones readable', () => {
    expect(escalationLabel('worker_refund_not_delegated')).toBe(
      'The Worker has no delegated refund authority',
    );
    expect(escalationLabel('outside_voluntary_return_window')).toBe(
      'Outside the voluntary return window',
    );
    expect(escalationLabel('some_new_code')).toBe('Some new code');
  });

  it('maps refund tasks to their stage without inventing progress', () => {
    expect(refundTaskStage({ action: 'start', attemptOutcome: null })).toBe('START');
    expect(refundTaskStage({ action: 'report', attemptOutcome: 'unresolved' })).toBe('UNCERTAIN');
    expect(refundTaskStage({ action: 'report', attemptOutcome: 'not_executed' })).toBe(
      'NOT_EXECUTED',
    );
    expect(refundTaskStage({ action: 'finalize', attemptOutcome: null })).toBe('FINALIZE');
  });

  it('marks only the stage the authorization has recorded', () => {
    expect(reachedStage({ state: 'authorized', hasAttempt: false })).toBe('authorized');
    expect(reachedStage({ state: 'authorized', hasAttempt: true })).toBe('started');
    expect(reachedStage({ state: 'executing', hasAttempt: true })).toBe('started');
    expect(reachedStage({ state: 'executed', hasAttempt: true })).toBe('reported');
    expect(reachedStage({ state: 'completed', hasAttempt: true })).toBe('completed');
  });

  it('merges older activity pages in order without repeating an event', () => {
    expect(
      mergeActivityItems(
        [{ eventId: 'a' }, { eventId: 'b' }],
        [{ eventId: 'b' }, { eventId: 'c' }, { eventId: 'c' }],
      ).map((item) => item.eventId),
    ).toEqual(['a', 'b', 'c']);
  });

  it('treats only a passed instant as an expired authorization', () => {
    const now = Date.parse('2026-11-16T10:00:00.000Z');
    expect(isPastExpiry('2026-11-16T09:59:59.000Z', now)).toBe(true);
    expect(isPastExpiry('2026-11-16T10:00:01.000Z', now)).toBe(false);
    expect(isPastExpiry('not a date', now)).toBe(false);
  });

  it('explains writer codes and falls back safely', () => {
    expect(decisionFailureMessage('refund_approval_expired')).toMatch(/expired/);
    expect(decisionFailureMessage(undefined)).toMatch(/Refresh and confirm/);
    expect(authorityFailureMessage('invalid_authority_limits')).toBe(
      'The daily limit must be at least the per-refund limit.',
    );
    expect(authorityFailureMessage('anything_else')).toMatch(/was not changed/);
    expect(shortRef('60000000-0000-4000-8000-000000abcdef')).toBe('…abcdef');
  });
});
