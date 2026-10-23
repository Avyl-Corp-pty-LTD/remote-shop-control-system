import { describe, expect, it } from 'vitest';
import { classifyResolutionOutcome, type RawTransportResult } from './outcome';

const frozen = '50000000-0000-4000-8000-000000000001';
const other = '50000000-0000-4000-8000-000000000002';
const hash = 'a'.repeat(64);
const result = (state: string, code: string, operationId = frozen, replayed = false) => ({
  kind: 'result',
  operationId,
  state,
  code,
  metadata: {},
  payloadHash: hash,
  receivedAt: '2026-10-22T08:00:00.000Z',
  processedAt: '2026-10-22T08:00:00.000Z',
  replayed,
});
const ok = (body: unknown): RawTransportResult => ({
  kind: 'response',
  httpStatus: 200,
  bodyText: typeof body === 'string' ? body : JSON.stringify(body),
});
const err = (httpStatus: number, code: unknown, message: unknown = null): RawTransportResult => ({
  kind: 'response',
  httpStatus,
  bodyText: JSON.stringify({ code, message, details: null, hint: null }),
});

// P-T5: hand-written expected classes (design §8.5.1–§8.5.3), not derived from the implementation.
const table: readonly [string, RawTransportResult, string][] = [
  ['2xx accepted (fresh)', ok(result('accepted', 'resolution_recorded')), 'A'],
  ['2xx accepted (replayed)', ok(result('accepted', 'resolution_recorded', frozen, true)), 'A'],
  [
    '2xx accepted with another operationId',
    ok(result('accepted', 'resolution_recorded', other)),
    'E',
  ],
  ...[
    'not_authorized',
    'invalid_payload',
    'resolution_session_stale',
    'resolution_subject_not_found',
    'resolution_subject_ineligible',
    'resolution_seq_stale',
    'resolution_closed',
    'resolution_unchanged',
    'acknowledgement_not_active',
    'linked_operation_invalid',
    'claim_shop_mismatch',
    'claim_device_mismatch',
    'claim_actor_not_authorized',
    'claim_already_registered',
    'claim_key_conflict',
  ].map((code): [string, RawTransportResult, string] => [
    `2xx rejected ${code}`,
    ok(result('rejected', code)),
    'B1',
  ]),
  ['2xx needs_attention', ok(result('needs_attention', 'x')), 'B1'],
  [
    '2xx conflict',
    ok({ kind: 'conflict', operationId: frozen, code: 'operation_id_conflict' }),
    'B2',
  ],
  ['42501 not_authorized', err(400, '42501', 'not_authorized'), 'C'],
  ['42501 actor_mismatch', err(400, '42501', 'actor_mismatch'), 'C'],
  ['22023 invalid_envelope', err(400, '22023', 'invalid_envelope'), 'C'],
  ['22023 operation_type_mismatch', err(400, '22023', 'operation_type_mismatch'), 'C'],
  ['22023 unsupported_operation_type', err(400, '22023', 'unsupported_operation_type'), 'C'],
  ['22023 payload_version_unsupported', err(400, '22023', 'payload_version_unsupported'), 'C'],
  [
    '23514 resolution_record_pre_finish_invalid',
    err(400, '23514', 'resolution_record_pre_finish_invalid'),
    'C',
  ],
  [
    '23514 resolution_record_commit_invalid',
    err(400, '23514', 'resolution_record_commit_invalid'),
    'C',
  ],
  [
    '23514 resolution_record_link_missing',
    err(400, '23514', 'resolution_record_link_missing'),
    'C',
  ],
  [
    '42501 resolution_writer_role_required',
    err(400, '42501', 'resolution_writer_role_required'),
    'E',
  ],
  [
    '23514 resolution_records_are_immutable',
    err(400, '23514', 'resolution_records_are_immutable'),
    'E',
  ],
  ['22P02 trusted', err(400, '22P02', 'invalid input syntax'), 'E'],
  [
    '40001 RC-4 exact message',
    err(409, '40001', 'resolution_concurrent_canonical_state_changed'),
    'D',
  ],
  ['40001 other message', err(409, '40001', 'could not serialize access'), 'E'],
  [
    '40001 without database provenance',
    { kind: 'response', httpStatus: 409, bodyText: '40001' },
    'E',
  ],
  ['23505 local_sequence_conflict', err(409, '23505', 'local_sequence_conflict'), 'E'],
  ['502 HTML', { kind: 'response', httpStatus: 502, bodyText: '<html>Bad gateway</html>' }, 'E'],
  ['504 JSON', err(504, '57014', 'canceling statement'), 'E'],
  ['PGRST116', err(406, 'PGRST116', 'JSON object requested'), 'E'],
  ['PGRST202', err(404, 'PGRST202', 'Could not find the function'), 'E'],
  ['PGRST301', err(401, 'PGRST301', 'JWT expired'), 'E'],
  ['PGRST303', err(401, 'PGRST303', 'JWT claims invalid'), 'E'],
  ['401 session', err(401, '42501', 'not_authorized'), 'E'],
  ['403 with a PostgREST 42501 body', err(403, '42501', 'not_authorized'), 'C'],
  [
    '403 without a PostgREST body',
    { kind: 'response', httpStatus: 403, bodyText: 'Forbidden' },
    'E',
  ],
  [
    'error without code',
    {
      kind: 'response',
      httpStatus: 400,
      bodyText: JSON.stringify({ message: 'x', details: null, hint: null }),
    },
    'E',
  ],
  ['error with empty code', err(400, '', 'x'), 'E'],
  ['error with non-SQLSTATE code', err(400, 'bad', 'x'), 'E'],
  ['request_failed / fetch TypeError', { kind: 'network_error' }, 'E'],
  ['2xx malformed', ok('{"kind":"res'), 'E'],
  ['2xx truncated', ok('{}'), 'E'],
  ['AbortError / TimeoutError', { kind: 'aborted' }, 'E'],
  ['57014 trusted', err(400, '57014', 'canceling statement due to statement timeout'), 'E'],
  ['55P03 trusted', err(400, '55P03', 'lock timeout'), 'E'],
  ['40P01 trusted', err(400, '40P01', 'deadlock detected'), 'E'],
  ['P0001 resolution_boundary_changed', err(400, 'P0001', 'resolution_boundary_changed'), 'E'],
];

describe('P-T5 classifyResolutionOutcome per-send classes', () => {
  for (const [label, raw, expected] of table)
    it(`${label} → ${expected}`, () => {
      expect(classifyResolutionOutcome(raw, frozen).sendClass).toBe(expected);
    });

  it('binds A/B evidence to the frozen operation and keeps 401 and 403 distinct', () => {
    const accepted = classifyResolutionOutcome(
      ok(result('accepted', 'resolution_recorded', frozen, true)),
      frozen,
    );
    expect(accepted.outcome).toMatchObject({
      operationId: frozen,
      replayed: true,
      payloadHash: hash,
    });
    expect(classifyResolutionOutcome(err(401, 'PGRST301', 'JWT expired'), frozen)).toMatchObject({
      sendClass: 'E',
      signal: 'session_expired',
      provenance: 'session',
    });
    expect(classifyResolutionOutcome(err(403, '42501', 'not_authorized'), frozen)).toMatchObject({
      sendClass: 'C',
      provenance: 'database',
      httpStatus: 403,
    });
    expect(classifyResolutionOutcome({ kind: 'aborted' }, frozen)).toMatchObject({
      signal: 'request_timeout',
    });
    expect(classifyResolutionOutcome(err(400, '57014', 'x'), frozen).signal).toBe(
      'cancelled_or_timed_out',
    );
    expect(classifyResolutionOutcome(err(400, '55P03', 'x'), frozen).signal).toBe(
      'lock_wait_timeout',
    );
    expect(
      classifyResolutionOutcome(
        err(409, '40001', 'resolution_concurrent_canonical_state_changed'),
        frozen,
      ),
    ).toMatchObject({
      sendClass: 'D',
      signal: 'concurrent_state_changed',
      message: 'resolution_concurrent_canonical_state_changed',
    });
  });
});
