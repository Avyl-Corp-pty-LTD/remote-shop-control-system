import { describe, expect, it, vi } from 'vitest';
import {
  mergeResolutionObservation,
  ownerResolutionSubjectSchema,
  RESOLUTION_COMMAND_TIMEOUT_MS,
  ResolutionApiError,
  submitOwnerResolution,
  workerResolutionObservationSchema,
} from './operation-resolution';

const prior = workerResolutionObservationSchema.parse({
  operationId: '00000000-0000-4000-8000-000000000001',
  subjectKind: 'operation',
  subjectId: '00000000-0000-4000-8000-000000000001',
  tier: 'verified',
  recordId: '00000000-0000-4000-8000-000000000011',
  resolutionSeq: 1,
  classifierVersion: 'rcss.resolution.exposure.v1',
  verifiedDomains: ['cash'],
  verifiedProducts: [],
});
const next = {
  ...prior,
  recordId: '00000000-0000-4000-8000-000000000012',
  resolutionSeq: 2,
  verifiedDomains: ['cash', 'inventory'] as ('cash' | 'inventory')[],
  verifiedProducts: ['00000000-0000-4000-8000-000000000021'],
};
const ownerVerifyCommand = {
  kind: 'verify' as const,
  envelope: {
    envelopeVersion: 1 as const,
    operationId: prior.operationId,
    operationType: 'resolution.verify' as const,
    payloadVersion: 1,
    shopId: '00000000-0000-4000-8000-000000000002',
    actorId: '00000000-0000-4000-8000-000000000003',
    actorMembershipId: '00000000-0000-4000-8000-000000000004',
    deviceId: '00000000-0000-4000-8000-000000000005',
    localSequence: 1,
    shopSessionId: '00000000-0000-4000-8000-000000000006',
    clientCreatedAt: '2026-10-22T08:00:00+00:00',
    timezone: 'Africa/Johannesburg' as const,
    dependencyIds: [],
    payload: {
      subjectKind: 'operation',
      subjectId: prior.operationId,
      expectedResolutionSeq: 0,
      reasonCode: 'initial_review',
    },
  },
  payload: {
    subjectKind: 'operation' as const,
    subjectId: prior.operationId,
    expectedResolutionSeq: 0,
    reasonCode: 'initial_review' as const,
  },
};

describe('operation resolution contracts', () => {
  it('classifies only the explicit concurrent-state signal as a safe same-envelope retry', () => {
    expect(
      new ResolutionApiError('40001', {
        provenance: 'database',
        databaseMessage: 'resolution_concurrent_canonical_state_changed',
      }),
    ).toMatchObject({
      code: '40001',
      kind: 'concurrent_state_changed',
      provenance: 'database',
      databaseMessage: 'resolution_concurrent_canonical_state_changed',
      canRetryWithSameEnvelope: true,
    });
    expect(new ResolutionApiError('resolution_seq_stale')).toMatchObject({
      kind: 'expected_sequence_conflict',
      canRetryWithSameEnvelope: false,
    });
    expect(new ResolutionApiError('57014')).toMatchObject({
      kind: 'cancelled_or_timed_out',
      canRetryWithSameEnvelope: true,
    });
    expect(new ResolutionApiError('55P03')).toMatchObject({
      kind: 'lock_wait_timeout',
      canRetryWithSameEnvelope: true,
    });
    expect(new ResolutionApiError('request_timeout')).toMatchObject({
      kind: 'cancelled_or_timed_out',
      canRetryWithSameEnvelope: true,
    });
    expect(
      new ResolutionApiError('23514', { databaseMessage: 'resolution_record_pre_finish_invalid' }),
    ).toMatchObject({
      code: '23514',
      provenance: 'database',
      databaseMessage: 'resolution_record_pre_finish_invalid',
      kind: 'request_failed',
      canRetryWithSameEnvelope: false,
    });
    expect(new ResolutionApiError('23514').message).toBe('Operation resolution is unavailable.');
  });

  it('applies the finite Owner request deadline and exposes the trusted retry signal', async () => {
    let capturedSignal: AbortSignal | undefined;
    const abortSignal = vi.fn((signal: AbortSignal) => {
      capturedSignal = signal;
      return Promise.resolve({
        data: null,
        error: { code: '40001', message: 'resolution_concurrent_canonical_state_changed' },
      });
    });
    const client = { rpc: vi.fn(() => ({ abortSignal })) } as never;
    await expect(submitOwnerResolution(client, ownerVerifyCommand)).rejects.toMatchObject({
      code: '40001',
      kind: 'concurrent_state_changed',
      provenance: 'database',
      databaseMessage: 'resolution_concurrent_canonical_state_changed',
      canRetryWithSameEnvelope: true,
    });
    expect(RESOLUTION_COMMAND_TIMEOUT_MS).toBe(7_000);
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(false);
  });

  it('turns client-side request abort into the typed timeout result without retrying', async () => {
    const abortSignal = vi.fn(() =>
      Promise.reject(new DOMException('deadline elapsed', 'TimeoutError')),
    );
    const client = { rpc: vi.fn(() => ({ abortSignal })) } as never;
    await expect(submitOwnerResolution(client, ownerVerifyCommand)).rejects.toMatchObject({
      code: 'request_timeout',
      kind: 'cancelled_or_timed_out',
      provenance: 'client',
      canRetryWithSameEnvelope: true,
    });
    expect(abortSignal).toHaveBeenCalledTimes(1);
  });
  it('accepts owner reader result and strict versioned observation shapes', () => {
    expect(
      ownerResolutionSubjectSchema.parse({
        subjectKind: 'operation',
        subjectId: prior.operationId,
        resolutionSeq: 1,
        recordId: prior.recordId,
        recordKind: 'verify',
        reasonCode: 'recheck_other',
        note: null,
        closesSubject: false,
        ackActive: false,
        classifierVersion: prior.classifierVersion,
        dispositions: [
          {
            lineNo: 1,
            domain: 'cash',
            productId: null,
            tier: 'verified',
            code: 'cash_count_proof',
            classificationCode: 'cash_count_proof',
            detail: null,
            proofCountId: null,
            proofDecisionLineId: null,
          },
        ],
        links: [],
      }).resolutionSeq,
    ).toBe(1);
    expect(
      ownerResolutionSubjectSchema.parse({
        subjectKind: 'operation',
        subjectId: prior.operationId,
        resolutionSeq: 2,
        recordId: prior.recordId,
        recordKind: 'verify',
        reasonCode: 'recheck_other',
        note: null,
        closesSubject: false,
        ackActive: false,
        classifierVersion: prior.classifierVersion,
        dispositions: [
          {
            lineNo: 2,
            domain: 'integrity',
            productId: null,
            tier: 'unresolved',
            code: 'canonical_residue_present',
            classificationCode: 'canonical_residue_present',
            detail: null,
            proofCountId: null,
            proofDecisionLineId: null,
          },
        ],
        links: [],
      }).dispositions[0]?.domain,
    ).toBe('integrity');
    expect(() => workerResolutionObservationSchema.parse({ ...prior, unexpected: true })).toThrow();
  });

  it('stores the first eligible observation and ignores stale or duplicate delivery', () => {
    expect(mergeResolutionObservation(null, prior)).toEqual({ kind: 'stored', value: prior });
    const newer = { ...prior, resolutionSeq: 2, recordId: next.recordId };
    expect(mergeResolutionObservation(newer, prior)).toMatchObject({
      kind: 'ignored',
      value: newer,
    });
    expect(mergeResolutionObservation(prior, prior)).toMatchObject({
      kind: 'ignored',
      value: prior,
    });
  });

  it('alarms on same-sequence record conflicts and refuses verified-set regression', () => {
    expect(mergeResolutionObservation(prior, { ...prior, recordId: next.recordId })).toMatchObject({
      kind: 'integrity_alarm',
      code: 'resolution_observation_conflict',
      value: prior,
    });
    expect(
      mergeResolutionObservation(next, {
        ...next,
        recordId: '00000000-0000-4000-8000-000000000013',
        resolutionSeq: 3,
        verifiedDomains: [],
        verifiedProducts: [],
      }),
    ).toMatchObject({
      kind: 'integrity_alarm',
      code: 'resolution_regression_observed',
      value: next,
    });
  });

  it('accepts only a higher-sequence superset of previously verified domains and products', () => {
    expect(mergeResolutionObservation(prior, next)).toEqual({ kind: 'stored', value: next });
    expect(
      mergeResolutionObservation(next, { ...next, resolutionSeq: 3, verifiedProducts: [] }),
    ).toMatchObject({
      kind: 'integrity_alarm',
      code: 'resolution_regression_observed',
    });
  });

  it('keeps sequence 1 observations for an operation and its claim under separate identities', () => {
    const claim = {
      ...prior,
      subjectKind: 'local_claim' as const,
      subjectId: '00000000-0000-4000-8000-000000000031',
      recordId: '00000000-0000-4000-8000-000000000032',
      verifiedDomains: ['inventory'] as ('cash' | 'inventory')[],
      verifiedProducts: ['00000000-0000-4000-8000-000000000021'],
    };
    expect(mergeResolutionObservation(null, prior)).toMatchObject({ kind: 'stored' });
    expect(mergeResolutionObservation(null, claim)).toMatchObject({ kind: 'stored' });
    expect(() => mergeResolutionObservation(prior, claim)).toThrow(
      'Observation subject identity mismatch',
    );
    expect(
      workerResolutionObservationSchema.safeParse({ ...claim, subjectId: undefined }).success,
    ).toBe(false);
    expect(
      workerResolutionObservationSchema.safeParse({
        ...prior,
        subjectId: '00000000-0000-4000-8000-000000000099',
      }).success,
    ).toBe(false);
    expect(
      workerResolutionObservationSchema.safeParse({ ...prior, tier: 'integrity_fault' }).success,
    ).toBe(false);
  });
});
