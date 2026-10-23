import { describe, expect, it } from 'vitest';
import type {
  AttemptPresentation,
  ResolutionCommandAttemptRecord,
} from '../../data/local/resolution-journal';
import {
  ATTEMPT_AMBIGUOUS_COPY,
  attemptCopy,
  ownerAttemptAlarmText,
  WORKER_CLAIM_AMBIGUOUS_COPY,
} from './attempt-copy';

const row = (possiblyCommittedSends = 0) =>
  ({ possiblyCommittedSends }) as unknown as ResolutionCommandAttemptRecord;
const p = (overrides: Partial<AttemptPresentation>): AttemptPresentation => ({
  key: 'ambiguous',
  alarm: false,
  resultCode: null,
  earlierSendMayHaveSaved: false,
  sessionCause: false,
  mayResend: true,
  ...overrides,
});

describe('attempt copy (design §8.5.1, §8.5.4)', () => {
  it('words acceptance per role', () => {
    expect(attemptCopy(p({ key: 'accepted' }), row(), 'owner').text).toBe('Review recorded.');
    expect(attemptCopy(p({ key: 'accepted' }), row(), 'worker').text).toBe('Sent to the Owner.');
  });

  it('words B1 codes, including role-specific authorisation copy', () => {
    expect(
      attemptCopy(p({ key: 'rejected', resultCode: 'resolution_seq_stale' }), row(), 'owner').text,
    ).toBe(
      'Someone else updated this item first. Your request was refused. Review the latest state before deciding again.',
    );
    expect(
      attemptCopy(p({ key: 'rejected', resultCode: 'claim_actor_not_authorized' }), row(), 'worker')
        .text,
    ).toBe('Only the person who made this entry can send it. Ask the Owner.');
    expect(
      attemptCopy(p({ key: 'rejected', resultCode: 'not_authorized' }), row(), 'owner').text,
    ).toBe('Owner access is required.');
    expect(attemptCopy(p({ key: 'rejected', resultCode: 'brand_new' }), row(), 'owner').text).toBe(
      'AVYL recorded that this request was refused.',
    );
  });

  it('words DB_REJECTED by SQLSTATE and keeps "not saved" only there and for a bound D', () => {
    expect(attemptCopy(p({ key: 'db_rejected', resultCode: '23514' }), row(), 'owner').text).toBe(
      'This request was not saved because shop records do not agree. Contact support.',
    );
    expect(attemptCopy(p({ key: 'retryable_conflict' }), row(0), 'owner').text).toBe(
      'Shop records changed while saving. This send was not saved. Send the same request again to apply it to the latest records.',
    );
    expect(attemptCopy(p({ key: 'retryable_conflict' }), row(1), 'owner').text).toContain(
      'An earlier send may still have been saved; sending again will show it.',
    );
    expect(attemptCopy(p({ key: 'ambiguous' }), row(1), 'owner').text).not.toMatch(/not saved/u);
  });

  it('uses the claim variant for the Worker and adds the session hint', () => {
    expect(attemptCopy(p({}), row(), 'owner').text).toBe(ATTEMPT_AMBIGUOUS_COPY);
    expect(attemptCopy(p({}), row(), 'worker').text).toBe(WORKER_CLAIM_AMBIGUOUS_COPY);
    expect(attemptCopy(p({ sessionCause: true }), row(), 'owner').text).toBe(
      `${ATTEMPT_AMBIGUOUS_COPY} Sign in again first.`,
    );
  });

  it('withholds certainty sentences while a journal integrity fault exists', () => {
    const notSaved = attemptCopy(
      p({ key: 'db_rejected', resultCode: '42501', alarm: true }),
      row(),
      'owner',
    );
    expect(notSaved.alarm).toBe(true);
    expect(notSaved.text).toBe('AVYL refused this request: access is required.');
    const ambiguous = attemptCopy(p({ alarm: true }), row(), 'owner');
    expect(ambiguous.text).toBe('We could not confirm whether this was saved.');
    expect(ownerAttemptAlarmText(ambiguous)).toBe(
      'AVYL returned answers for this request that do not agree. The first answer is kept: We could not confirm whether this was saved. Contact support.',
    );
  });

  it('shows the lease states without certainty', () => {
    expect(attemptCopy(p({ key: 'sending' }), row(), 'owner').text).toBe('Sending…');
    expect(attemptCopy(p({ key: 'sending_elsewhere' }), row(), 'worker').text).toBe(
      'Sending on another screen…',
    );
    expect(attemptCopy(p({ key: 'prepared' }), row(), 'owner').text).toBe('Request not sent yet');
  });
});
