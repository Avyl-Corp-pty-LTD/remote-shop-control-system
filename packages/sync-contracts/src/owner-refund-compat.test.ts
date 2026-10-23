import { describe, expect, it } from 'vitest';
import {
  POSTGRES_BIGINT_MAX,
  REFUND_ATTENTION_EFFECT_RISKS,
  REFUND_ATTENTION_PARENT_REASON_CODES,
  REFUND_ATTENTION_CHILD_REASON_CODES,
  refundActivitySchema,
  refundAttentionSchema,
  refundLifecycleSchema,
} from './owner-refund-compat.ts';

const uuid = '2b000000-0000-4000-8000-000000000010';
const saleId = '2b000000-0000-4000-8000-000000000011';
const sessionId = '2b000000-0000-4000-8000-000000000012';
const timestamp = '2026-10-15T10:00:00.123456+02:00';

function attention(reasonCode: string, effectRisk: string = 'POSSIBLE_EXTERNAL_PAYMENT') {
  const childReason =
    reasonCode === 'refund_attempt_unresolved'
      ? 'refund_attempt_unresolved'
      : reasonCode === 'refund_financial_finalization_pending'
        ? 'refund_attempt_executed'
        : null;
  return {
    attentionId: `refund:${uuid}`,
    type: 'A1',
    severity: 'ACTION_REQUIRED',
    effectRisk,
    status: 'OPEN',
    openedAt: timestamp,
    canonicalRef: { kind: 'refund_authorization', id: uuid, saleId },
    titleCode: 'A1',
    params: { amountCents: POSTGRES_BIGINT_MAX, reasonCode },
    childReasons: childReason
      ? [
          {
            reasonCode: childReason,
            canonicalRef: { kind: 'refund_attempt', id: sessionId, sessionId },
            severity: 'ACTION_REQUIRED',
          },
        ]
      : [],
    actionRoute: 'refund',
    quality: 'NEEDS_ATTENTION',
    sourceLatestAt: timestamp,
  };
}

function activity(eventType: string, summaryCode: string, actorRole = 'owner') {
  return {
    eventType,
    actorRole,
    serverTime: timestamp,
    canonicalRef: { kind: 'refund_authorization', id: uuid },
    summaryCode,
  };
}

describe('Sprint 13.2B refund Attention SQL contract', () => {
  it('accepts exactly the emitted parent reasons, effect risks and child reasons', () => {
    expect(REFUND_ATTENTION_PARENT_REASON_CODES).toEqual([
      'refund_attempt_unresolved',
      'refund_financial_finalization_pending',
      'refund_authorizer_revoked',
    ]);
    expect(REFUND_ATTENTION_CHILD_REASON_CODES).toEqual([
      'refund_attempt_unresolved',
      'refund_attempt_executed',
    ]);
    for (const reason of REFUND_ATTENTION_PARENT_REASON_CODES) {
      for (const risk of REFUND_ATTENTION_EFFECT_RISKS) {
        expect(refundAttentionSchema.safeParse(attention(reason, risk)).success).toBe(true);
      }
    }
    expect(refundAttentionSchema.safeParse(attention('refund_attempt_not_executed')).success).toBe(
      false,
    );
    expect(
      refundAttentionSchema.safeParse({
        ...attention('refund_authorizer_revoked'),
        effectRisk: 'UNKNOWN_EFFECT',
      }).success,
    ).toBe(false);
  });

  it('enforces the SQL parent and child invariants with actionable validation paths', () => {
    expect(
      refundAttentionSchema.safeParse({
        ...attention('refund_attempt_unresolved'),
        childReasons: [],
      }).error?.issues,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ path: ['childReasons'] })]));
    expect(
      refundAttentionSchema.safeParse({
        ...attention('refund_financial_finalization_pending'),
        childReasons: [
          {
            reasonCode: 'refund_attempt_unresolved',
            canonicalRef: { kind: 'refund_attempt', id: uuid, sessionId },
            severity: 'ACTION_REQUIRED',
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      refundAttentionSchema.safeParse({
        ...attention('refund_authorizer_revoked'),
        childReasons: [
          {
            reasonCode: 'refund_attempt_executed',
            canonicalRef: { kind: 'refund_attempt', id: uuid, sessionId },
            severity: 'ACTION_REQUIRED',
          },
        ],
      }).success,
    ).toBe(false);
    for (const invalidChild of [
      {
        reasonCode: 'refund_attempt_not_executed',
        canonicalRef: { kind: 'refund_attempt', id: uuid, sessionId },
        severity: 'ACTION_REQUIRED',
      },
      {
        reasonCode: 'refund_attempt_executed',
        canonicalRef: { kind: 'refund_authorization', id: uuid, sessionId },
        severity: 'ACTION_REQUIRED',
      },
      {
        reasonCode: 'refund_attempt_executed',
        canonicalRef: { kind: 'refund_attempt', id: uuid, sessionId },
        severity: 'WARNING',
      },
    ]) {
      expect(
        refundAttentionSchema.safeParse({
          ...attention('refund_financial_finalization_pending'),
          childReasons: [invalidChild],
        }).success,
      ).toBe(false);
    }
  });

  it('validates UUIDs, sale reference, required fields, positive bigint cents and offset microsecond timestamps', () => {
    expect(refundAttentionSchema.parse(attention('refund_authorizer_revoked')).openedAt).toBe(
      timestamp,
    );
    for (const invalid of [
      {
        ...attention('refund_authorizer_revoked'),
        canonicalRef: { kind: 'refund_authorization', id: 'bad', saleId },
      },
      {
        ...attention('refund_authorizer_revoked'),
        canonicalRef: { kind: 'refund_authorization', id: uuid, saleId: 'bad' },
      },
      { ...attention('refund_authorizer_revoked'), openedAt: 'yesterday' },
      {
        ...attention('refund_authorizer_revoked'),
        params: { amountCents: '0', reasonCode: 'refund_authorizer_revoked' },
      },
      {
        ...attention('refund_authorizer_revoked'),
        params: { amountCents: '9223372036854775808', reasonCode: 'refund_authorizer_revoked' },
      },
      {
        ...attention('refund_authorizer_revoked'),
        params: { amountCents: 9007199254740992, reasonCode: 'refund_authorizer_revoked' },
      },
      { ...attention('refund_authorizer_revoked'), unsupported: true },
    ])
      expect(refundAttentionSchema.safeParse(invalid).success).toBe(false);
    expect(refundAttentionSchema.safeParse(attention('refund_authorizer_revoked')).success).toBe(
      true,
    );
    expect(POSTGRES_BIGINT_MAX).toBe('9223372036854775807');
  });
});

describe('Sprint 13.2B refund Activity SQL contract', () => {
  it('accepts each actual event with a complete canonical record and enforces event-summary pairings', () => {
    const events: Array<[string, string, string]> = [
      ['sale.refund.authorized', 'refund_state_changed', 'owner'],
      ['sale.refund.executing', 'refund_state_changed', 'worker'],
      ['sale.refund.executed', 'refund_state_changed', 'worker'],
      ['sale.refund.completed', 'refund_state_changed', 'worker'],
      ['sale.refund.cancelled', 'refund_state_changed', 'owner'],
      ['sale.refund.attempt_started', 'refund_attempt_started', 'owner'],
      ['sale.refund.attempt_started', 'refund_attempt_started', 'worker'],
      ['sale.refund.attempt_reported', 'refund_attempt_executed', 'owner'],
      ['sale.refund.attempt_reported', 'refund_attempt_not_executed', 'worker'],
      ['sale.refund.attempt_reported', 'refund_attempt_uncertain', 'owner'],
    ];
    for (const [eventType, summaryCode, role] of events) {
      expect(refundActivitySchema.safeParse(activity(eventType, summaryCode, role)).success).toBe(
        true,
      );
    }
    // DRIFT-T1: a Worker's not_executed report emits sale.refund.authorized (executing -> authorized).
    expect(
      refundActivitySchema.safeParse(
        activity('sale.refund.authorized', 'refund_state_changed', 'worker'),
      ).success,
    ).toBe(true);
    expect(
      refundActivitySchema.safeParse(
        activity('sale.refund.cancelled', 'refund_state_changed', 'worker'),
      ).success,
    ).toBe(false);
    expect(
      refundActivitySchema.safeParse(activity('sale.refund.authorized', 'refund_attempt_uncertain'))
        .success,
    ).toBe(false);
  });

  it('rejects incomplete or malformed real event fields instead of fabricating them', () => {
    const valid = activity('sale.refund.attempt_reported', 'refund_attempt_uncertain');
    expect(refundActivitySchema.safeParse({ ...valid, actorRole: 'system' }).success).toBe(false);
    expect(refundActivitySchema.safeParse({ ...valid, serverTime: 'bad time' }).success).toBe(
      false,
    );
    expect(
      refundActivitySchema.safeParse({
        ...valid,
        canonicalRef: { kind: 'refund_authorization', id: 'bad' },
      }).success,
    ).toBe(false);
    const missing = { ...valid };
    Reflect.deleteProperty(missing, 'summaryCode');
    expect(refundActivitySchema.safeParse(missing).success).toBe(false);
  });
});

describe('independent refundLifecycle contract', () => {
  it('accepts zero and nonzero canonical counts and rejects drifted data shapes', () => {
    const empty = {
      unresolvedAttempts: 0,
      executedNotCompleted: 0,
      revokedAuthorizerUntouched: 0,
      nearExpiry: 0,
    };
    expect(refundLifecycleSchema.parse(empty)).toEqual(empty);
    expect(refundLifecycleSchema.safeParse({ ...empty, unresolvedAttempts: 3 }).success).toBe(true);
    expect(refundLifecycleSchema.safeParse({ ...empty, surprise: 0 }).success).toBe(false);
    expect(refundLifecycleSchema.safeParse({ ...empty, nearExpiry: '0' }).success).toBe(false);
  });
});
