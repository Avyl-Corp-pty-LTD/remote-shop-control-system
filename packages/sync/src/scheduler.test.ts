import { describe, expect, it } from 'vitest';
import { evaluateDependencies } from './dependencies';
import { retryDelayMs, classifyTransportFailure, parseRetryAfter } from './retry';
import { selectLaneHead } from './scheduler';
import { isLegalSyncState, transitionSyncState } from './state-machine';

describe('pure sync policies', () => {
  it('never skips a lower unresolved sequence and reports cross-actor block without payload', () => {
    const rows = [
      {
        localSequence: 3,
        actorId: 'actor-a',
        deliveryState: 'QUEUED',
        businessOutcome: 'NONE',
        leaseExpiresAt: null,
        nextRetryAt: null,
        supported: true,
      },
      {
        localSequence: 1,
        actorId: 'actor-a',
        deliveryState: 'QUEUED',
        businessOutcome: 'NONE',
        leaseExpiresAt: null,
        nextRetryAt: null,
        supported: true,
      },
      {
        localSequence: 2,
        actorId: 'actor-b',
        deliveryState: 'QUEUED',
        businessOutcome: 'NONE',
        leaseExpiresAt: null,
        nextRetryAt: null,
        supported: true,
      },
    ] as const;
    expect(selectLaneHead(rows, 'actor-b', 0)).toEqual({
      kind: 'blocked_other_actor',
      localSequence: 1,
    });
    const afterFirstTerminal = rows.map((row) =>
      row.localSequence === 1
        ? { ...row, deliveryState: 'DELIVERED' as const, businessOutcome: 'ACCEPTED' as const }
        : row,
    );
    expect(selectLaneHead(afterFirstTerminal, 'actor-b', 0)).toEqual({
      kind: 'dispatch',
      localSequence: 2,
    });
  });

  it('allows a different device lane independently and advances after any delivered terminal result', () => {
    expect(
      selectLaneHead(
        [
          {
            localSequence: 1,
            actorId: 'a',
            deliveryState: 'DELIVERED',
            businessOutcome: 'NEEDS_ATTENTION',
            leaseExpiresAt: null,
            nextRetryAt: null,
            supported: true,
          },
          {
            localSequence: 2,
            actorId: 'a',
            deliveryState: 'QUEUED',
            businessOutcome: 'NONE',
            leaseExpiresAt: null,
            nextRetryAt: null,
            supported: true,
          },
        ],
        'a',
        0,
      ),
    ).toEqual({ kind: 'dispatch', localSequence: 2 });
    expect(
      selectLaneHead(
        [
          {
            localSequence: 1,
            actorId: 'b',
            deliveryState: 'QUEUED',
            businessOutcome: 'NONE',
            leaseExpiresAt: null,
            nextRetryAt: null,
            supported: true,
          },
        ],
        'b',
        0,
      ),
    ).toEqual({ kind: 'dispatch', localSequence: 1 });
  });

  it('classifies dependencies deterministically', () => {
    expect(evaluateDependencies(['accepted', 'accepted'])).toBe('ready');
    expect(evaluateDependencies(['accepted', 'unresolved'])).toBe('wait');
    expect(evaluateDependencies(['rejected'])).toBe('failed');
    expect(evaluateDependencies(['needs_attention'])).toBe('failed');
  });

  it('enforces legal delivery/outcome transitions and terminality', () => {
    const queued = { deliveryState: 'QUEUED', businessOutcome: 'NONE' } as const;
    const leased = transitionSyncState(queued, { type: 'claim' });
    expect(transitionSyncState(leased, { type: 'awaiting_dependencies' })).toEqual({
      deliveryState: 'AWAITING_DEPENDENCIES',
      businessOutcome: 'NONE',
    });
    expect(transitionSyncState(leased, { type: 'retryable_failure' })).toEqual(queued);
    for (const outcome of ['ACCEPTED', 'REJECTED', 'NEEDS_ATTENTION'] as const) {
      const delivered = transitionSyncState(leased, { type: 'terminal_result', outcome });
      expect(isLegalSyncState(delivered)).toBe(true);
      expect(() => transitionSyncState(delivered, { type: 'claim' })).toThrow('Terminal');
    }
    expect(isLegalSyncState({ deliveryState: 'QUEUED', businessOutcome: 'ACCEPTED' })).toBe(false);
  });

  it('bounds exponential backoff, injects deterministic jitter, and honors Retry-After', () => {
    expect(retryDelayMs(1, 0)).toBe(7_500);
    expect(retryDelayMs(1, 1)).toBe(12_500);
    expect(retryDelayMs(100, 0.5)).toBe(15 * 60_000);
    expect(retryDelayMs(100, 1)).toBeLessThanOrEqual(15 * 60_000);
    expect(retryDelayMs(100, 1, undefined, 'protocol')).toBe(60 * 60_000);
    expect(retryDelayMs(100, 0.5, undefined, 'protocol')).toBe(60 * 60_000);
    expect(retryDelayMs(2, 0.5, 30_000)).toBe(30_000);
    expect(parseRetryAfter('15', 0)).toBe(15_000);
    expect(parseRetryAfter('invalid', 0)).toBeUndefined();
    expect(classifyTransportFailure({ status: 429 })).toMatchObject({
      retryable: true,
      failureClass: 'rate_limited',
    });
    expect(classifyTransportFailure({ status: 401 })).toMatchObject({ refreshAuth: true });
    expect(classifyTransportFailure({ status: 403 })).toMatchObject({
      retryable: true,
      failureClass: 'authorization',
    });
    expect(classifyTransportFailure({ status: 400 })).toMatchObject({
      retryable: true,
      failureClass: 'protocol',
    });
    expect(
      classifyTransportFailure({ status: 409, messageCode: 'local_sequence_conflict' }),
    ).toEqual({
      retryable: false,
      failureClass: 'local_conflict',
      refreshAuth: false,
    });
  });
});
