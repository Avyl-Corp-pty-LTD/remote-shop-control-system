import { describe, expect, it } from 'vitest';
import type { OwnerResolutionSubject } from '../../data/remote/operation-resolution';
import {
  acknowledgeReasonCopy,
  codeCopy,
  deriveResolutionState,
  dispositionWhy,
  domainCopy,
  ownerActionAvailability,
  proofLabel,
  reasonText,
  resolutionStateCopy,
  resolutionStateText,
  tierCopy,
  UNKNOWN_CODE_COPY,
  verifyReasonCopy,
  withdrawReasonCopy,
  type OwnerActionInput,
} from './presentation';
import {
  deriveTabletReference,
  normaliseTabletReferenceInput,
  RECOVERY_CODE_PATTERN,
  tabletReferenceSpokenLabel,
} from './tablet-reference';

const id = '60000000-0000-4000-8000-000000000001';
function subject(patch: Partial<OwnerResolutionSubject> = {}): OwnerResolutionSubject {
  return {
    subjectKind: 'operation',
    subjectId: id,
    resolutionSeq: 1,
    recordId: id,
    recordKind: 'verify',
    reasonCode: 'initial_review',
    note: null,
    closesSubject: false,
    ackActive: false,
    classifierVersion: 'rcss.resolution.exposure.v1',
    dispositions: [],
    links: [],
    ...patch,
  };
}

describe('P-T1 deriveResolutionState', () => {
  it('maps every reachable subject shape exactly (design §8.2)', () => {
    expect(deriveResolutionState(null)).toEqual({
      state: 'INELIGIBLE',
      acknowledgementWithdrawn: false,
    });
    expect(
      deriveResolutionState(subject({ resolutionSeq: 0, recordId: null, recordKind: null })),
    ).toEqual({
      state: 'UNRESOLVED',
      acknowledgementWithdrawn: false,
    });
    expect(deriveResolutionState(subject({ closesSubject: true, ackActive: true }))).toEqual({
      state: 'CLOSED_VERIFIED',
      acknowledgementWithdrawn: false,
    });
    expect(deriveResolutionState(subject({ ackActive: true, recordKind: 'acknowledge' }))).toEqual({
      state: 'ACKNOWLEDGED',
      acknowledgementWithdrawn: false,
    });
    expect(deriveResolutionState(subject())).toEqual({
      state: 'CLASSIFIED',
      acknowledgementWithdrawn: false,
    });
    expect(deriveResolutionState(subject({ recordKind: 'withdraw' }))).toEqual({
      state: 'CLASSIFIED',
      acknowledgementWithdrawn: true,
    });
    expect(resolutionStateText(deriveResolutionState(subject()), 2).copy).toBe(
      '2 effects have no proof in shop records.',
    );
    expect(
      resolutionStateText(deriveResolutionState(subject({ recordKind: 'withdraw' })), 1).label,
    ).toBe('Acknowledgement withdrawn — still open');
  });
});

describe('P-T3 copy completeness', () => {
  const domains = [
    'none',
    'cash',
    'external_payment',
    'credit_receivable',
    'goods',
    'service',
    'unknown',
    'integrity',
  ] as const;
  const row = (patch: Partial<OwnerResolutionSubject['dispositions'][number]>) => ({
    lineNo: 1,
    domain: 'cash' as const,
    productId: null,
    tier: 'unresolved' as const,
    code: 'no_canonical_proof_available',
    classificationCode: 'no_canonical_proof_available',
    detail: null,
    proofCountId: null,
    proofDecisionLineId: null,
    ...patch,
  });
  it('has a label for every domain and an explanation for every v1-unprovable domain', () => {
    for (const domain of domains) expect(domainCopy[domain].label.length).toBeGreaterThan(0);
    for (const domain of [
      'cash',
      'external_payment',
      'credit_receivable',
      'service',
      'unknown',
      'integrity',
    ] as const)
      expect(dispositionWhy(row({ domain })).why).toBe(domainCopy[domain].unresolved);
  });
  it('explains every §8.7 code and falls back for unknown codes', () => {
    for (const code of Object.keys(codeCopy)) expect(codeCopy[code]!.length).toBeGreaterThan(0);
    expect(
      dispositionWhy(row({ code: 'future_code', classificationCode: 'future_code' })).why,
    ).toBe(UNKNOWN_CODE_COPY);
    expect(
      dispositionWhy(
        row({ domain: 'goods', code: 'no_valid_approved_count_decision', detail: 'rejected' }),
      ).why,
    ).toBe('The later count difference was not adjusted.');
    const acknowledged = dispositionWhy(
      row({
        tier: 'acknowledged',
        code: 'owner_acknowledged',
        classificationCode: 'no_later_count',
        domain: 'goods',
      }),
    );
    expect(acknowledged).toEqual({
      why: 'Owner acknowledged — not verified.',
      classification: 'No later stock count covers this product yet.',
    });
    expect(Object.values(tierCopy)).toHaveLength(3);
    for (const code of [
      ...Object.keys(verifyReasonCopy),
      ...Object.keys(acknowledgeReasonCopy),
      ...Object.keys(withdrawReasonCopy),
    ])
      expect(reasonText(code)).not.toBe(UNKNOWN_CODE_COPY);
    expect(reasonText('unknown_reason')).toBe(UNKNOWN_CODE_COPY);
  });
  it('shows proof for verified rows only (design §10.2)', () => {
    expect(proofLabel(row({ tier: 'unresolved' }), () => 'x')).toBeNull();
    expect(
      proofLabel(
        row({
          tier: 'verified',
          domain: 'goods',
          code: 'represented_by_count_adjustment',
          proofCountId: id,
        }),
        () => null,
      ),
    ).toBe('Stock count (details unavailable)');
    expect(
      proofLabel(row({ tier: 'verified', code: 'claim_matches_accepted_operation' }), () => null),
    ).toBe('Matches recorded entry');
    expect(
      proofLabel(
        row({ tier: 'verified', domain: 'none', code: 'no_external_effect_by_type' }),
        () => null,
      ),
    ).toBe('By entry type');
  });
});

describe('P-T4 Owner action availability (design §7.5)', () => {
  const base: OwnerActionInput = {
    online: true,
    canSync: true,
    reader: 'ready',
    subject: subject(),
    latestSessionActive: true,
    openAttempt: null,
    sendInFlight: false,
  };
  const kinds = (input: OwnerActionInput) => {
    const actions = ownerActionAvailability(input);
    return [
      actions.check.kind,
      actions.acknowledge.kind,
      actions.withdraw.kind,
      actions.resend.kind,
    ];
  };
  it('follows every row of the availability table', () => {
    expect(kinds({ ...base, online: false })).toEqual([
      'disabled',
      'disabled',
      'disabled',
      'hidden',
    ]);
    expect(ownerActionAvailability({ ...base, canSync: false }).message).toBe(
      'Connect to make this change.',
    );
    expect(kinds({ ...base, reader: 'failed' })).toEqual([
      'disabled',
      'disabled',
      'disabled',
      'hidden',
    ]);
    expect(ownerActionAvailability({ ...base, reader: 'loading' }).message).toBe(
      'Review details are unavailable.',
    );
    expect(kinds({ ...base, reader: 'null', subject: null })).toEqual([
      'hidden',
      'hidden',
      'hidden',
      'hidden',
    ]);
    expect(kinds({ ...base, subject: subject({ closesSubject: true }) })).toEqual([
      'hidden',
      'hidden',
      'hidden',
      'hidden',
    ]);
    expect(ownerActionAvailability({ ...base, latestSessionActive: false }).message).toBe(
      'Reviews can be recorded only while the shop is trading.',
    );
    expect(kinds(base)).toEqual(['enabled', 'enabled', 'hidden', 'hidden']);
    const ack = ownerActionAvailability({ ...base, subject: subject({ ackActive: true }) });
    expect(ack.acknowledge).toEqual({ kind: 'enabled', label: 'Replace acknowledgement…' });
    expect(ack.withdraw.kind).toBe('enabled');
  });
  it('replaces new decisions with the open attempt, even when offline, closed or ineligible', () => {
    for (const patch of [
      {},
      { reader: 'failed' as const },
      { reader: 'null' as const, subject: null },
      { subject: subject({ closesSubject: true }) },
      { latestSessionActive: false },
    ]) {
      const actions = ownerActionAvailability({ ...base, ...patch, openAttempt: 'SUBMITTED' });
      expect([actions.check.kind, actions.acknowledge.kind, actions.withdraw.kind]).toEqual([
        'hidden',
        'hidden',
        'hidden',
      ]);
      expect(actions.resend.kind).toBe('enabled');
    }
    expect(
      ownerActionAvailability({ ...base, openAttempt: 'SUBMITTED', sendInFlight: true }).resend,
    ).toEqual({
      kind: 'disabled',
      reason: 'Sending…',
    });
    const prepared = ownerActionAvailability({ ...base, openAttempt: 'PREPARED' });
    expect(prepared.resend).toEqual({ kind: 'enabled', label: 'Send' });
    expect(prepared.discard.kind).toBe('enabled');
    expect(
      ownerActionAvailability({ ...base, online: false, openAttempt: 'SUBMITTED' }).resend.kind,
    ).toBe('disabled');
  });
});

describe('REF-T1…T4 tablet reference (DQ-1)', () => {
  const device = '7f3a91c2-0000-4000-8000-000000000001';
  it('REF-T1 derivation vectors all match the server regex', () => {
    const vectors: [number, string][] = [
      [1, '7F3A91-000001'],
      [42, '7F3A91-000042'],
      [999999, '7F3A91-999999'],
      [1000000, '7F3A91-1000000'],
      [999999999999, '7F3A91-999999999999'],
      [2 ** 53 - 1, '7F3A91-9007-199254740991'],
    ];
    for (const [sequence, expected] of vectors) {
      expect(deriveTabletReference(device, sequence)).toBe(expected);
      expect(RECOVERY_CODE_PATTERN.test(expected)).toBe(true);
    }
    expect(() => deriveTabletReference(device, 0)).toThrow();
  });
  it('REF-T2 the Worker and Owner derivations agree for the same claim facts', () => {
    // Owner derives from the canonical claim's deviceId and originalLocalSequence; the Worker from
    // its own outbox row's original envelope. Both are the same fields.
    expect(deriveTabletReference(device.toUpperCase(), 42)).toBe(deriveTabletReference(device, 42));
  });
  it('REF-T3 normalises input', () => {
    expect(normaliseTabletReferenceInput(' 7f3a91–000042 ')).toBe('7F3A91-000042');
    expect(normaliseTabletReferenceInput('7F3A91 000042')).toBe('7F3A91-000042');
    expect(normaliseTabletReferenceInput('7f3a91000042')).toBe('7F3A91-000042');
    expect(normaliseTabletReferenceInput('7F3A91—9007—199254740991')).toBe(
      '7F3A91-9007-199254740991',
    );
    expect(normaliseTabletReferenceInput('abc')).toBeNull();
    expect(normaliseTabletReferenceInput('7F3A91-0000/42')).toBeNull();
  });
  it('spells the reference for screen readers', () => {
    expect(tabletReferenceSpokenLabel('7F-01')).toBe('Tablet reference 7 F dash 0 1');
  });
});

describe('COPY-T1 forbidden wording (design §10.1)', () => {
  it('never describes an acknowledgement, unresolved row or device clearing as resolved or confirmed', () => {
    const acknowledgementCopy = [
      resolutionStateCopy.ACKNOWLEDGED.label,
      resolutionStateCopy.ACKNOWLEDGED.copy,
      tierCopy.acknowledged,
      codeCopy.owner_acknowledged!,
    ];
    for (const text of acknowledgementCopy)
      expect(text).not.toMatch(/\b(resolved|approved|confirmed|cleared)\b/iu);
    const unresolved = [
      tierCopy.unresolved,
      resolutionStateCopy.CLASSIFIED.copy,
      ...Object.values(domainCopy).flatMap((entry) => (entry.unresolved ? [entry.unresolved] : [])),
    ];
    for (const text of unresolved) expect(text).not.toMatch(/pending evidence/iu);
    expect(tierCopy.verified).toBe('Verified by shop records');
    for (const text of Object.values(codeCopy)) expect(text).not.toMatch(/\bresolved\b/iu);
  });
});
