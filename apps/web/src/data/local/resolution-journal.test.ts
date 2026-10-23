import 'fake-indexeddb/auto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { canonicalJsonText } from '@avyl/sync-contracts';
import { semanticHashGoldenVectors } from '../../../../../packages/sync-contracts/src/golden-vectors';
import { ShopLocalDatabase } from './database';
import {
  beginResolutionSend,
  closeNeverSentResolutionAttempt,
  deriveAttemptPresentation,
  getResolutionAttempt,
  inspectResolutionAttemptsForActor,
  JOURNAL_FAULT_CAP,
  listOpenResolutionAttempts,
  prepareResolutionAttempt,
  reconcileUnrecordedSends,
  recordResolutionSendResult,
  releaseResolutionSendLease,
  RESOLUTION_LEASE_MS,
  ResolutionJournalRefusedError,
  runResolutionSend,
  type PrepareResolutionAttemptInput,
  type ResolutionAttemptKey,
  type ResolutionCommandAttemptRecord,
} from './resolution-journal';
import {
  classifyResolutionOutcome,
  type RawTransportResult,
  type SendEvidence,
} from '../../features/resolution/outcome';
import { checkLocalIntegrity, LocalStateIncompatibleError } from './local-integrity';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import { testOnlyWriteResolutionAttempt } from '../../test/support/resolution-journal-writer';
import { inspectCurrentActorSignOutWork } from './sign-out-inspection';
import { sha256Hex } from './sha256';
import { prepareInventoryAttempt } from './inventory-attempts';

const shop = '51000000-0000-4000-8000-0000000000a1';
const actorA = '61000000-0000-4000-8000-0000000000a1';
const actorB = '61000000-0000-4000-8000-0000000000b2';
const membershipA = '71000000-0000-4000-8000-0000000000a1';
const session = '81000000-0000-4000-8000-0000000000a1';
const subjectId = '91000000-0000-4000-8000-0000000000a1';
const HASH = 'a'.repeat(64);
const T0 = Date.parse('2026-10-22T08:00:00.000Z');

// ---------------------------------------------------------------------------------------------
// Raw transport results → evidence through the real classifier (the production path).
// ---------------------------------------------------------------------------------------------
const outcomeBody = (
  operationId: string,
  state: string,
  code: string,
  replayed = false,
  payloadHash = HASH,
  metadata: unknown = {},
) =>
  JSON.stringify({
    kind: 'result',
    operationId,
    state,
    code,
    metadata,
    payloadHash,
    receivedAt: '2026-10-22T08:00:00.000Z',
    processedAt: '2026-10-22T08:00:01.000Z',
    replayed,
  });
const raw = {
  A: (
    operationId: string,
    replayed = false,
    payloadHash = HASH,
    metadata: unknown = {},
  ): RawTransportResult => ({
    kind: 'response',
    httpStatus: 200,
    bodyText: outcomeBody(
      operationId,
      'accepted',
      'resolution_recorded',
      replayed,
      payloadHash,
      metadata,
    ),
  }),
  B1: (
    operationId: string,
    code = 'resolution_seq_stale',
    replayed = false,
    state = 'rejected',
  ): RawTransportResult => ({
    kind: 'response',
    httpStatus: 200,
    bodyText: outcomeBody(operationId, state, code, replayed),
  }),
  B2: (operationId: string): RawTransportResult => ({
    kind: 'response',
    httpStatus: 200,
    bodyText: JSON.stringify({ kind: 'conflict', operationId, code: 'operation_id_conflict' }),
  }),
  C: (code = '42501', message = 'not_authorized'): RawTransportResult => ({
    kind: 'response',
    httpStatus: 400,
    bodyText: JSON.stringify({ code, message, details: null, hint: null }),
  }),
  D: (): RawTransportResult => ({
    kind: 'response',
    httpStatus: 409,
    bodyText: JSON.stringify({
      code: '40001',
      message: 'resolution_concurrent_canonical_state_changed',
      details: null,
      hint: null,
    }),
  }),
  E: (): RawTransportResult => ({ kind: 'network_error' }),
};
type Cls = 'A' | 'B1' | 'B2' | 'C' | 'D' | 'E';
const ev = (cls: Cls, operationId: string, variant = 0): SendEvidence => {
  const replayed = variant % 2 === 1;
  const source =
    cls === 'A'
      ? raw.A(operationId, replayed)
      : cls === 'B1'
        ? raw.B1(operationId, 'resolution_seq_stale', replayed)
        : cls === 'B2'
          ? raw.B2(operationId)
          : raw[cls]();
  return classifyResolutionOutcome(source, operationId);
};

let db: ShopLocalDatabase;
let deviceId = '';
const extra: ShopLocalDatabase[] = [];
const input = (
  overrides: Partial<PrepareResolutionAttemptInput> = {},
): PrepareResolutionAttemptInput => ({
  shopId: shop,
  actorId: actorA,
  attemptId: crypto.randomUUID(),
  subjectKey: `operation:${subjectId}`,
  deviceId,
  membershipId: membershipA,
  shopSessionId: session,
  operationType: 'resolution.verify',
  payload: {
    subjectKind: 'operation',
    subjectId,
    expectedResolutionSeq: 0,
    reasonCode: 'initial_review',
  },
  ...overrides,
});
async function prepared(overrides: Partial<PrepareResolutionAttemptInput> = {}) {
  const result = await prepareResolutionAttempt(db, input(overrides));
  const key: ResolutionAttemptKey = {
    shopId: shop,
    actorId: result.attempt.actorId,
    attemptId: result.attempt.attemptId,
  };
  return { key, attempt: result.attempt, operationId: result.attempt.operationId };
}
const row = async (key: ResolutionAttemptKey) => (await getResolutionAttempt(db, key))!;
const tok = (key: ResolutionAttemptKey, n: number) => `${key.attemptId}:${n}`;

beforeEach(async () => {
  db = new ShopLocalDatabase(`resolution-journal-${crypto.randomUUID()}`);
  const authorization = await seedTestEnqueueAuthority(db, {
    shopId: shop,
    actorId: actorA,
    membershipId: membershipA,
    shopSessionId: session,
    bindingRole: 'owner',
  });
  deviceId = authorization.deviceId;
});
afterEach(async () => {
  for (const other of extra.splice(0)) other.close();
  db.close();
  await db.delete();
});

describe('sha256 (journal fingerprints)', () => {
  it('matches the sync-contracts golden vectors and FIPS examples', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex('a'.repeat(1000))).toBe(
      '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3',
    );
    for (const vector of semanticHashGoldenVectors)
      expect(sha256Hex(vector.canonicalText)).toBe(vector.sha256);
  });
});

describe('J-T1…J-T8 prepare, begin and resend', () => {
  it('J-T1 prepare writes PREPARED with a frozen identity and consumes one device sequence', async () => {
    const before = (await db.deviceStates.get(`${shop}:${deviceId}`))!.nextLocalSequence;
    const { attempt } = await prepared();
    expect(attempt).toMatchObject({
      state: 'PREPARED',
      sendCount: 0,
      localSequence: before,
      shopSessionId: session,
    });
    expect(attempt.envelope).toMatchObject({
      operationId: attempt.operationId,
      localSequence: before,
      actorId: actorA,
    });
    expect((await db.deviceStates.get(`${shop}:${deviceId}`))!.nextLocalSequence).toBe(before + 1);
  });
  it('J-T2 the same attemptId and intent is existing; a different intent conflicts', async () => {
    const first = await prepareResolutionAttempt(db, input({ attemptId: subjectId }));
    expect((await prepareResolutionAttempt(db, input({ attemptId: subjectId }))).kind).toBe(
      'existing',
    );
    await expect(
      prepareResolutionAttempt(
        db,
        input({
          attemptId: subjectId,
          payload: { ...(first.attempt.envelope.payload as object), reasonCode: 'recheck_other' },
        }),
      ),
    ).rejects.toMatchObject({ reason: 'attempt_conflict' });
  });
  it('J-T3 a second open attempt for the same subject is refused with the open attempt', async () => {
    const { attempt } = await prepared();
    const refusal = await prepareResolutionAttempt(db, input()).catch(
      (error: ResolutionJournalRefusedError) => error,
    );
    expect(refusal).toMatchObject({ reason: 'subject_attempt_open' });
    expect((refusal as ResolutionJournalRefusedError).openAttempt?.attemptId).toBe(
      attempt.attemptId,
    );
  });
  it('J-T4 two tabs preparing concurrently for one subject create exactly one attempt', async () => {
    const tab2 = new ShopLocalDatabase(db.name);
    extra.push(tab2);
    const results = await Promise.allSettled([
      prepareResolutionAttempt(db, input()),
      prepareResolutionAttempt(tab2, input()),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await db.resolutionCommandAttempts.count()).toBe(1);
  });
  it('J-T5 a beginResolutionSend failure makes no transport call', async () => {
    const { key } = await prepared();
    let calls = 0;
    await closeNeverSentResolutionAttempt(db, key);
    await expect(
      runResolutionSend(db, key, () => ((calls += 1), { result: Promise.resolve(raw.E()) })),
    ).rejects.toMatchObject({
      reason: 'attempt_closed',
    });
    expect(calls).toBe(0);
  });
  it('J-T6 a PREPARED attempt is never sent; discard closes it and keeps the sequence consumed', async () => {
    const { key, attempt } = await prepared();
    expect(deriveAttemptPresentation(await row(key), T0).key).toBe('prepared');
    await closeNeverSentResolutionAttempt(db, key);
    expect((await row(key)).state).toBe('CANCELLED_NEVER_SENT');
    const next = await prepared({ subjectKey: 'operation:other' });
    expect(next.attempt.localSequence).toBe(attempt.localSequence + 1);
    await expect(closeNeverSentResolutionAttempt(db, key)).rejects.toMatchObject({
      reason: 'not_prepared',
    });
  });
  it('J-T7 a crash after beginResolutionSend leaves SUBMITTED; the lease blocks resend until expiry', async () => {
    const { key } = await prepared();
    await beginResolutionSend(db, key, T0);
    expect((await row(key)).state).toBe('SUBMITTED');
    await expect(beginResolutionSend(db, key, T0 + RESOLUTION_LEASE_MS - 1)).rejects.toMatchObject({
      reason: 'send_in_flight',
    });
    await expect(beginResolutionSend(db, key, T0 + RESOLUTION_LEASE_MS)).resolves.toMatchObject({
      sendToken: tok(key, 2),
    });
  });
  it('J-T8/J-T26/J-T31 every send carries the byte-identical frozen envelope', async () => {
    const { key, attempt } = await prepared();
    const sent: string[] = [];
    const transport = (envelope: Readonly<Record<string, unknown>>) => {
      sent.push(JSON.stringify(envelope));
      return { result: Promise.resolve(sent.length === 1 ? raw.E() : raw.D()) };
    };
    await runResolutionSend(db, key, transport, () => T0);
    await runResolutionSend(db, key, transport, () => T0 + 1);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(sent[1]);
    expect(sent[0]).toBe(JSON.stringify(attempt.envelope));
    expect(canonicalJsonText(JSON.parse(sent[1]!))).toBe(canonicalJsonText(attempt.envelope));
  });
});

describe('J-T9…J-T22 outcomes', () => {
  it('J-T9 timeout keeps SUBMITTED; the resend records the replayed acceptance', async () => {
    const { key, operationId } = await prepared();
    await runResolutionSend(
      db,
      key,
      () => ({ result: Promise.resolve<RawTransportResult>({ kind: 'aborted' }) }),
      () => T0,
    );
    expect(await row(key)).toMatchObject({ state: 'SUBMITTED', lastSignal: 'request_timeout' });
    await runResolutionSend(
      db,
      key,
      () => ({ result: Promise.resolve(raw.A(operationId, true)) }),
      () => T0 + 1,
    );
    expect(await row(key)).toMatchObject({
      state: 'TERMINAL',
      terminalOutcome: 'ACCEPTED',
      resultReplayed: true,
    });
  });
  it('J-T10 40001 keeps SUBMITTED with concurrent_state_changed; a resend is accepted', async () => {
    const { key, operationId } = await prepared();
    await runResolutionSend(
      db,
      key,
      () => ({ result: Promise.resolve(raw.D()) }),
      () => T0,
    );
    expect(await row(key)).toMatchObject({
      state: 'SUBMITTED',
      lastSignal: 'concurrent_state_changed',
    });
    await runResolutionSend(
      db,
      key,
      () => ({ result: Promise.resolve(raw.A(operationId)) }),
      () => T0 + 1,
    );
    expect((await row(key)).terminalOutcome).toBe('ACCEPTED');
  });
  it('J-T11/J-T12/J-T22 57014, 55P03, an unreadable body and a missing SQLSTATE keep SUBMITTED with their signal', async () => {
    const cases: [RawTransportResult, string][] = [
      [raw.C('57014', 'canceling statement'), 'cancelled_or_timed_out'],
      [raw.C('55P03', 'lock timeout'), 'lock_wait_timeout'],
      [{ kind: 'response', httpStatus: 200, bodyText: '{"kind":' }, 'response_unreadable'],
      [
        {
          kind: 'response',
          httpStatus: 400,
          bodyText: JSON.stringify({ code: '', message: 'x', details: null, hint: null }),
        },
        'missing_sqlstate',
      ],
    ];
    for (const [result, signal] of cases) {
      const { key } = await prepared({ subjectKey: `operation:${crypto.randomUUID()}` });
      await runResolutionSend(
        db,
        key,
        () => ({ result: Promise.resolve(result) }),
        () => T0,
      );
      expect(await row(key)).toMatchObject({
        state: 'SUBMITTED',
        lastSignal: signal,
        possiblyCommittedSends: 1,
      });
    }
  });
  it('J-T13/J-T14/J-T25 conclusive outcomes are terminal and never resendable', async () => {
    const outcomes: [(id: string) => RawTransportResult, string][] = [
      ...[
        'resolution_seq_stale',
        'resolution_session_stale',
        'resolution_closed',
        'resolution_unchanged',
        'not_authorized',
        'claim_already_registered',
        'claim_key_conflict',
      ].map((code): [(id: string) => RawTransportResult, string] => [
        (id) => raw.B1(id, code),
        'REJECTED',
      ]),
      [(id) => raw.B1(id, 'x', false, 'needs_attention'), 'NEEDS_ATTENTION'],
      [(id) => raw.B2(id), 'CONFLICT'],
      [() => raw.C('42501', 'not_authorized'), 'DB_REJECTED'],
      [() => raw.C('22023', 'invalid_envelope'), 'DB_REJECTED'],
      [() => raw.C('23514', 'resolution_record_commit_invalid'), 'DB_REJECTED'],
    ];
    for (const [result, terminal] of outcomes) {
      const { key, operationId } = await prepared({
        subjectKey: `operation:${crypto.randomUUID()}`,
      });
      await runResolutionSend(
        db,
        key,
        () => ({ result: Promise.resolve(result(operationId)) }),
        () => T0,
      );
      expect((await row(key)).terminalOutcome).toBe(terminal);
      await expect(beginResolutionSend(db, key, T0 + 1)).rejects.toMatchObject({
        reason: 'attempt_closed',
      });
    }
    // A new decision needs a new attempt id, a new operation id and a new expected sequence.
    const first = (await db.resolutionCommandAttempts.toArray())[0]!;
    const fresh = await prepared({
      subjectKey: first.subjectKey,
      payload: {
        subjectKind: 'operation',
        subjectId,
        expectedResolutionSeq: 1,
        reasonCode: 'recheck_other',
      },
    });
    expect(fresh.operationId).not.toBe(first.operationId);
  });
  it('J-T15 while SUBMITTED a new attempt for the subject is refused; the resend yields a conclusive result', async () => {
    const { key, operationId } = await prepared();
    await runResolutionSend(
      db,
      key,
      () => ({ result: Promise.resolve(raw.E()) }),
      () => T0,
    );
    await expect(
      prepareResolutionAttempt(
        db,
        input({
          payload: {
            subjectKind: 'operation',
            subjectId,
            expectedResolutionSeq: 1,
            reasonCode: 'recheck_other',
          },
        }),
      ),
    ).rejects.toMatchObject({
      reason: 'subject_attempt_open',
    });
    await runResolutionSend(
      db,
      key,
      () => ({ result: Promise.resolve(raw.B1(operationId, 'resolution_seq_stale')) }),
      () => T0 + RESOLUTION_LEASE_MS,
    );
    expect((await row(key)).terminalOutcome).toBe('REJECTED');
  });
  it('J-T18/J-T32 a local write failure after a server response stays SUBMITTED and the resend replays', async () => {
    const { key, operationId } = await prepared();
    const { sendToken } = await beginResolutionSend(db, key, T0);
    const failing = (() => {
      throw new Error('local write failed');
    }) as unknown as () => void;
    db.resolutionCommandAttempts.hook('updating', failing);
    await expect(
      recordResolutionSendResult(db, key, sendToken, ev('A', operationId), T0 + 10),
    ).rejects.toThrow();
    db.resolutionCommandAttempts.hook('updating').unsubscribe(failing as never);
    expect((await row(key)).state).toBe('SUBMITTED');
    await reconcileUnrecordedSends(db, key, T0 + RESOLUTION_LEASE_MS);
    expect(await row(key)).toMatchObject({
      lastSignal: 'result_not_recorded',
      possiblyCommittedSends: 1,
    });
    await runResolutionSend(
      db,
      key,
      () => ({ result: Promise.resolve(raw.A(operationId, true)) }),
      () => T0 + RESOLUTION_LEASE_MS + 1,
    );
    expect(await row(key)).toMatchObject({ terminalOutcome: 'ACCEPTED', resultReplayed: true });
  });
  it('J-T21 every class-E cause keeps SUBMITTED, the frozen envelope, possiblyCommitted evidence and no "nothing changed" state', async () => {
    const causes: RawTransportResult[] = [
      { kind: 'response', httpStatus: 502, bodyText: '<html>' },
      { kind: 'response', httpStatus: 504, bodyText: '{}' },
      raw.C('PGRST116', 'x'),
      {
        kind: 'response',
        httpStatus: 400,
        bodyText: JSON.stringify({ message: 'x', details: null, hint: null }),
      },
      { kind: 'network_error' },
      { kind: 'response', httpStatus: 200, bodyText: 'not json' },
      raw.C('PGRST301', 'JWT expired'),
      { kind: 'aborted' },
    ];
    for (const cause of causes) {
      const { key, attempt } = await prepared({ subjectKey: `operation:${crypto.randomUUID()}` });
      await runResolutionSend(
        db,
        key,
        () => ({ result: Promise.resolve(cause) }),
        () => T0,
      );
      const stored = await row(key);
      expect(stored.state).toBe('SUBMITTED');
      expect(stored.envelope).toEqual(attempt.envelope);
      expect(stored.sends[0]).toMatchObject({ evidence: 'E', possiblyCommitted: true });
      expect(stored.lastSignal).not.toBeNull();
      expect(deriveAttemptPresentation(stored, T0 + 1)).toMatchObject({
        key: 'ambiguous',
        mayResend: true,
      });
    }
  });
});

describe('J-T19, J-T23, J-T24, J-T29, J-T30, J-T33 durability and isolation', () => {
  it('J-T19 sign-out inspection reports SUBMITTED as unresolved and PREPARED as discardable', async () => {
    const { key } = await prepared();
    await prepared({ subjectKey: 'operation:second' });
    await beginResolutionSend(db, key, T0);
    expect(await inspectResolutionAttemptsForActor(db, actorA)).toEqual({
      prepared: 1,
      unresolved: 1,
      faulted: 0,
    });
    expect(await inspectCurrentActorSignOutWork(db)).toMatchObject({
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      resolutionRequestPendingCount: 1,
      resolutionDraftCount: 1,
    });
  });
  it('J-T24 another actor on a shared tablet cannot see, inspect, send or discard the attempts', async () => {
    const { key } = await prepared();
    await seedTestEnqueueAuthority(db, {
      shopId: shop,
      actorId: actorB,
      shopSessionId: session,
      bindingRole: 'worker',
    });
    expect(await listOpenResolutionAttempts(db, shop, actorB)).toEqual([]);
    expect(await inspectResolutionAttemptsForActor(db, actorB)).toEqual({
      prepared: 0,
      unresolved: 0,
      faulted: 0,
    });
    await expect(beginResolutionSend(db, key, T0)).rejects.toMatchObject({
      reason: 'not_signed_in',
    });
    await expect(closeNeverSentResolutionAttempt(db, key)).rejects.toMatchObject({
      reason: 'not_signed_in',
    });
    await seedTestEnqueueAuthority(db, {
      shopId: shop,
      actorId: actorA,
      membershipId: membershipA,
      shopSessionId: session,
      bindingRole: 'owner',
    });
    expect(await listOpenResolutionAttempts(db, shop, actorA)).toHaveLength(1);
  });
  it('J-T23 the v15 → v16 upgrade preserves every existing row and the device counter', async () => {
    const name = `journal-upgrade-${crypto.randomUUID()}`;
    const legacy = new Dexie(name);
    legacy.version(15).stores({
      outbox:
        'id, updatedAt, shopId, actorId, deviceId, localSequence, deliveryState, businessOutcome, &[shopId+operationId], &[shopId+deviceId+localSequence], [shopId+actorId+deliveryState]',
      deviceStates: 'id, &[shopId+deviceId]',
      operationResults: 'id, shopId, operationId, businessOutcome, &[shopId+operationId]',
      inventoryOperationAttempts:
        '[shopId+actorId+attemptId], [shopId+operationId], [shopId+deviceId+localSequence], [shopId+actorId+state]',
      stockCountDrafts:
        'id, shopId, actorId, sessionId, closingAttemptSeq, [shopId+actorId+sessionId+closingAttemptSeq]',
      snapshots: 'id, shopId, resourceType, fetchedAt, &[shopId+resourceType+id]',
    });
    await legacy.open();
    const seeded = {
      outbox: [
        {
          id: `${shop}:a`,
          shopId: shop,
          operationId: 'a',
          deviceId: 'd',
          localSequence: 1,
          deliveryState: 'QUEUED',
          businessOutcome: 'NONE',
          updatedAt: 'x',
          actorId: actorA,
        },
      ],
      deviceStates: [
        { id: `${shop}:d`, shopId: shop, deviceId: 'd', nextLocalSequence: 9, createdAt: 'x' },
      ],
      operationResults: [
        { id: `${shop}:a`, shopId: shop, operationId: 'a', businessOutcome: 'ACCEPTED' },
      ],
      inventoryOperationAttempts: [
        {
          shopId: shop,
          actorId: actorA,
          attemptId: 'x',
          operationId: 'o',
          deviceId: 'd',
          localSequence: 2,
          state: 'SUBMITTED',
        },
      ],
      stockCountDrafts: [
        { id: 'draft', shopId: shop, actorId: actorA, sessionId: session, closingAttemptSeq: 1 },
      ],
      snapshots: [
        {
          id: `${shop}:worker_projection`,
          shopId: shop,
          resourceType: 'worker_projection',
          fetchedAt: 'x',
        },
      ],
    };
    for (const [table, rows] of Object.entries(seeded)) await legacy.table(table).bulkAdd(rows);
    legacy.close();
    const upgraded = new ShopLocalDatabase(name);
    extra.push(upgraded);
    await upgraded.open();
    expect(upgraded.verno).toBe(16);
    for (const [table, rows] of Object.entries(seeded))
      expect(await upgraded.table(table).toArray()).toEqual(rows);
    expect(await upgraded.resolutionCommandAttempts.count()).toBe(0);
    upgraded.close();
    await Dexie.delete(name);
  });
  it('J-T29 interleaved allocations over two connections produce distinct sequences and a consistent counter', async () => {
    const tab2 = new ShopLocalDatabase(db.name);
    extra.push(tab2);
    const start = (await db.deviceStates.get(`${shop}:${deviceId}`))!.nextLocalSequence;
    const work = Array.from({ length: 12 }, (_, i) => {
      const connection = i % 2 ? tab2 : db;
      return i % 3 === 0
        ? prepareInventoryAttempt(connection, {
            shopId: shop,
            actorId: actorA,
            attemptId: crypto.randomUUID(),
            deviceId,
            membershipId: membershipA,
            shopSessionId: session,
            operationType: 'cash.count',
            payloadVersion: 1,
            payload: { n: i },
          }).then((result) => result.attempt.localSequence)
        : prepareResolutionAttempt(connection, input({ subjectKey: `operation:${i}` })).then(
            (result) => result.attempt.localSequence,
          );
    });
    const sequences = await Promise.all(work);
    expect(new Set(sequences).size).toBe(sequences.length);
    const next = (await db.deviceStates.get(`${shop}:${deviceId}`))!.nextLocalSequence;
    expect(next).toBe(start + sequences.length);
    expect(Math.max(...sequences)).toBeLessThan(next);
  });
  it('J-T30 a seeded duplicate sequence across outbox and journals fails closed without sensitive details', async () => {
    const { attempt } = await prepared();
    await expect(checkLocalIntegrity(db)).resolves.toBeUndefined();
    await testOnlyWriteResolutionAttempt(db, {
      ...attempt,
      attemptId: crypto.randomUUID(),
      subjectKey: 'operation:dup',
    });
    const failure = await checkLocalIntegrity(db).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LocalStateIncompatibleError);
    const text = `${(failure as Error).message} ${String((failure as Error).cause ?? '')}`;
    expect(text).not.toMatch(/initial_review|resolution\.verify|payload/u);
  });
  it('J-T33 closing and reopening the database preserves every immutable field', async () => {
    const { key, attempt } = await prepared();
    db.close();
    await db.open();
    const reopened = await row(key);
    for (const field of [
      'operationId',
      'localSequence',
      'shopSessionId',
      'envelope',
      'envelopeDigest',
      'intentDigest',
    ] as const)
      expect(reopened[field]).toEqual(attempt[field]);
  });
});

describe('J-T16, J-T36…J-T49, J-T51, J-T53…J-T73 send ledger, terminal matrix and faults', () => {
  async function submitted(sends: number) {
    const ctx = await prepared({ subjectKey: `operation:${crypto.randomUUID()}` });
    for (let n = 0; n < sends; n += 1)
      await beginResolutionSend(db, ctx.key, T0 + n * RESOLUTION_LEASE_MS);
    return ctx;
  }
  const record = (
    key: ResolutionAttemptKey,
    n: number,
    evidence: SendEvidence,
    at = T0 + 100_000,
  ) => recordResolutionSendResult(db, key, tok(key, n), evidence, at);

  it('J-T16/J-T65/J-T66 send evidence is write-once and identical re-records are idempotent', async () => {
    for (const cls of ['A', 'B1', 'B2', 'C', 'D', 'E'] as Cls[]) {
      const { key, operationId } = await submitted(1);
      await record(key, 1, ev(cls, operationId));
      const before = await row(key);
      expect(await record(key, 1, ev(cls, operationId))).toBe('no_change');
      expect(await row(key)).toEqual(before);
      const other: Cls = cls === 'E' ? 'D' : 'E';
      expect(await record(key, 1, ev(other, operationId))).toBe('fault_appended');
      const after = await row(key);
      expect(after.sends[0]).toEqual(before.sends[0]);
      expect(after.state).toBe(before.state);
      expect(after.journalIntegrityFaults.map((fault) => fault.code)).toEqual([
        'send_evidence_rewrite_conflict',
      ]);
    }
    // An incoming A for a token already classified E does not close the attempt; the resend does.
    const { key, operationId } = await submitted(1);
    await record(key, 1, ev('E', operationId));
    await record(key, 1, ev('A', operationId));
    expect((await row(key)).state).toBe('SUBMITTED');
    // UNRECORDED accepts exactly one own late authoritative result; a late E keeps it UNRECORDED.
    const second = await submitted(2);
    await record(second.key, 1, ev('E', second.operationId));
    expect((await row(second.key)).sends[0]!.evidence).toBe('UNRECORDED');
    await record(second.key, 1, ev('D', second.operationId));
    expect(await row(second.key)).toMatchObject({ possiblyCommittedSends: 0 });
    expect((await row(second.key)).sends[0]!.evidence).toBe('D');
  });

  it('J-T36…J-T39 a rollback after an uncertain prior send stays SUBMITTED and never says "not saved"', async () => {
    for (const late of [
      ev('C', ''),
      classifyResolutionOutcome(raw.C('22023', 'operation_type_mismatch'), ''),
      classifyResolutionOutcome(raw.C('22P02', 'x'), ''),
      classifyResolutionOutcome(raw.C('23514', 'resolution_record_pre_finish_invalid'), ''),
    ]) {
      const { key, operationId } = await submitted(1);
      await record(key, 1, ev('E', operationId));
      await beginResolutionSend(db, key, T0 + 200_000);
      await record(key, 2, late, T0 + 200_001);
      const stored = await row(key);
      expect(stored.state).toBe('SUBMITTED');
      const view = deriveAttemptPresentation(stored, T0 + 200_002);
      expect(['refused_after_uncertain_send', 'ambiguous']).toContain(view.key);
      expect(view.mayResend).toBe(true);
    }
  });

  it('J-T40 a prior proven rollback is distinct from uncertainty', async () => {
    const d = await submitted(1);
    await record(d.key, 1, ev('D', d.operationId));
    await beginResolutionSend(db, d.key, T0 + 200_000);
    await record(
      d.key,
      2,
      classifyResolutionOutcome(raw.C('42501', 'actor_mismatch'), ''),
      T0 + 200_001,
    );
    expect((await row(d.key)).terminalOutcome).toBe('DB_REJECTED');
    const n = await prepared({ subjectKey: `operation:${crypto.randomUUID()}` });
    const first = await beginResolutionSend(db, n.key, T0);
    await releaseResolutionSendLease(db, n.key, first.sendToken, T0 + 1);
    await beginResolutionSend(db, n.key, T0 + 2);
    await record(n.key, 2, ev('C', n.operationId), T0 + 3);
    expect((await row(n.key)).terminalOutcome).toBe('DB_REJECTED');
  });

  it('J-T44/J-T45/J-T46 stale results change only their own entry; canonical results close from any token', async () => {
    const a = await submitted(2);
    await record(a.key, 2, ev('D', a.operationId));
    await record(a.key, 1, ev('E', a.operationId));
    expect(await row(a.key)).toMatchObject({
      lastSignal: 'concurrent_state_changed',
      lastSignalToken: tok(a.key, 2),
      state: 'SUBMITTED',
    });
    const b = await submitted(2);
    await record(b.key, 2, ev('A', b.operationId));
    await record(b.key, 1, ev('C', b.operationId));
    expect(await row(b.key)).toMatchObject({
      terminalOutcome: 'ACCEPTED',
      journalIntegrityFaults: [],
    });
    const c = await submitted(2);
    await record(c.key, 2, ev('E', c.operationId));
    await record(c.key, 1, ev('A', c.operationId));
    expect(await row(c.key)).toMatchObject({
      terminalOutcome: 'ACCEPTED',
      terminalToken: tok(c.key, 1),
    });
  });

  it('J-T47/J-T59…J-T64 the terminal outcome matrix retains the first result and flags contradictions', async () => {
    const pair = async (first: SendEvidence, second: SendEvidence) => {
      const ctx = await submitted(2);
      await record(ctx.key, 1, first);
      await record(ctx.key, 2, second);
      return row(ctx.key);
    };
    const op = (await submitted(0)).operationId;
    void op;
    const identical = async (cls: 'A' | 'B1') => {
      const ctx = await submitted(2);
      await record(ctx.key, 1, ev(cls, ctx.operationId, 0));
      const before = await row(ctx.key);
      await record(ctx.key, 2, ev(cls, ctx.operationId, 1));
      const after = await row(ctx.key);
      expect(after.journalIntegrityFaults).toEqual([]);
      expect(after.resultCanonicalFingerprint).toBe(before.resultCanonicalFingerprint);
      expect(after.terminalToken).toBe(before.terminalToken);
    };
    await identical('A');
    await identical('B1');
    const differentHash = await (async () => {
      const ctx = await submitted(2);
      await record(ctx.key, 1, classifyResolutionOutcome(raw.A(ctx.operationId), ctx.operationId));
      await record(
        ctx.key,
        2,
        classifyResolutionOutcome(raw.A(ctx.operationId, true, 'b'.repeat(64)), ctx.operationId),
      );
      return row(ctx.key);
    })();
    expect(differentHash.journalIntegrityFaults.map((fault) => fault.code)).toEqual([
      'payload_hash_mismatch',
    ]);
    expect(differentHash.resultPayloadHash).toBe(HASH);
    for (const [first, second] of [
      ['A', 'B1'],
      ['A', 'B2'],
      ['B1', 'A'],
      ['B1', 'B2'],
      ['B2', 'A'],
      ['B2', 'B1'],
    ] as [Cls, Cls][]) {
      const ctx = await submitted(2);
      await record(ctx.key, 1, ev(first, ctx.operationId));
      const established = await row(ctx.key);
      await record(ctx.key, 2, ev(second, ctx.operationId));
      const after = await row(ctx.key);
      expect(after.terminalOutcome).toBe(established.terminalOutcome);
      expect(after.resultCanonicalFingerprint).toBe(established.resultCanonicalFingerprint);
      expect(after.journalIntegrityFaults.map((fault) => fault.code)).toEqual([
        'contradictory_canonical_result',
      ]);
      expect(deriveAttemptPresentation(after, T0).alarm).toBe(true);
      await expect(beginResolutionSend(db, ctx.key, T0 + 500_000)).rejects.toMatchObject({
        reason: 'attempt_closed',
      });
    }
    const b2b2 = await pair(ev('B2', (await submitted(0)).operationId), ev('B2', ''));
    void b2b2;
  });

  it('J-T48/J-T49/J-T51 only the lease owner releases; a resumed stale tab cannot touch the newer lease', async () => {
    const ctx = await prepared();
    const t1 = await beginResolutionSend(db, ctx.key, T0);
    await expect(beginResolutionSend(db, ctx.key, T0 + 1)).rejects.toMatchObject({
      reason: 'send_in_flight',
    });
    const t2 = await beginResolutionSend(db, ctx.key, T0 + RESOLUTION_LEASE_MS);
    await expect(releaseResolutionSendLease(db, ctx.key, t1.sendToken)).rejects.toMatchObject({
      reason: 'not_owner',
    });
    const before = await row(ctx.key);
    await record(ctx.key, 1, ev('D', ctx.operationId), T0 + RESOLUTION_LEASE_MS + 1);
    const after = await row(ctx.key);
    expect([after.leaseOwnerToken, after.inFlightUntil, after.lastSignal]).toEqual([
      before.leaseOwnerToken,
      before.inFlightUntil,
      null,
    ]);
    await expect(
      beginResolutionSend(db, ctx.key, T0 + RESOLUTION_LEASE_MS + 2),
    ).rejects.toMatchObject({ reason: 'send_in_flight' });
    expect(t2.sendToken).toBe(tok(ctx.key, 2));
    const tab2 = new ShopLocalDatabase(db.name);
    extra.push(tab2);
    const other = await prepared({ subjectKey: 'operation:concurrent' });
    const results = await Promise.allSettled([
      beginResolutionSend(db, other.key, T0),
      beginResolutionSend(tab2, other.key, T0),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  });

  it('J-T53/J-T56/J-T57/J-T58 crash, reload and stale callbacks never resurrect a "not saved" signal', async () => {
    const { key, operationId } = await submitted(1);
    await record(key, 1, ev('E', operationId), T0 + 1);
    await beginResolutionSend(db, key, T0 + 2);
    await record(key, 2, ev('D', operationId), T0 + 3);
    expect(deriveAttemptPresentation(await row(key), T0 + 4)).toMatchObject({
      key: 'retryable_conflict',
      earlierSendMayHaveSaved: true,
    });
    await beginResolutionSend(db, key, T0 + 5);
    let stored = await row(key);
    expect([stored.lastSignal, stored.lastSignalToken]).toEqual([null, null]);
    expect(deriveAttemptPresentation(stored, T0 + 6, tok(key, 3)).key).toBe('sending');
    // Duplicate and stale deliveries for t2 while t3 is in flight.
    expect(await record(key, 2, ev('D', operationId), T0 + 7)).toBe('no_change');
    expect(await record(key, 2, ev('E', operationId), T0 + 8)).toBe('fault_appended');
    expect(await reconcileUnrecordedSends(db, key, T0 + 9)).toBe(false);
    stored = await row(key);
    expect([stored.lastSignal, stored.leaseOwnerToken]).toEqual([null, tok(key, 3)]);
    // The page dies before t3 resolves; after the lease expires the reload reconciles t3.
    expect(await reconcileUnrecordedSends(db, key, T0 + 5 + RESOLUTION_LEASE_MS)).toBe(true);
    stored = await row(key);
    expect(stored).toMatchObject({
      lastSignal: 'result_not_recorded',
      lastSignalToken: tok(key, 3),
      possiblyCommittedSends: 2,
    });
    expect(deriveAttemptPresentation(stored, T0 + 5 + RESOLUTION_LEASE_MS).key).toBe('ambiguous');
    expect(await reconcileUnrecordedSends(db, key, T0 + 6 + RESOLUTION_LEASE_MS)).toBe(false);
    // Reverse ordering: t3's late D reclassifies only t3, and t1's late A closes the attempt.
    await record(key, 3, ev('D', operationId), T0 + 7 + RESOLUTION_LEASE_MS);
    stored = await row(key);
    expect(stored.possiblyCommittedSends).toBe(1);
    expect(stored.lastSignalToken).toBe(tok(key, 3));
    await record(key, 1, ev('A', operationId), T0 + 8 + RESOLUTION_LEASE_MS);
    expect((await row(key)).sends[0]!.evidence).toBe('E');
    expect((await row(key)).state).toBe('SUBMITTED');
  });

  it('J-T55/J-T73 presentation is derived from the persisted row and is conservative', async () => {
    const { key, operationId } = await submitted(1);
    await record(key, 1, ev('D', operationId));
    const d = await row(key);
    expect(deriveAttemptPresentation(d, T0 + 1)).toMatchObject({
      key: 'retryable_conflict',
      earlierSendMayHaveSaved: false,
    });
    expect(deriveAttemptPresentation({ ...d, lastSignalToken: 'other:9' }, T0 + 1).key).toBe(
      'ambiguous',
    );
    expect(
      deriveAttemptPresentation({ ...d, sends: [{ ...d.sends[0]!, evidence: 'E' }] }, T0 + 1).key,
    ).toBe('ambiguous');
    const faulted: ResolutionCommandAttemptRecord = {
      ...d,
      journalIntegrityFaults: [
        {
          faultNo: 1,
          code: 'contradictory_canonical_result',
          sendToken: null,
          establishedToken: null,
          establishedFingerprint: null,
          incomingFingerprint: null,
          incoming: null,
          observedAt: 'x',
        },
      ],
    };
    expect(deriveAttemptPresentation(faulted, T0 + 1)).toMatchObject({
      alarm: true,
      key: 'retryable_conflict',
    });
    const accepted = await submitted(1);
    await record(accepted.key, 1, ev('E', accepted.operationId));
    expect(deriveAttemptPresentation(await row(accepted.key), T0).key).not.toBe('accepted');
    await beginResolutionSend(db, accepted.key, T0 + 200_000);
    await record(accepted.key, 2, ev('A', accepted.operationId), T0 + 200_001);
    expect(deriveAttemptPresentation(await row(accepted.key), T0).key).toBe('accepted');
    const rejected = await submitted(1);
    await record(rejected.key, 1, ev('C', rejected.operationId));
    expect(deriveAttemptPresentation(await row(rejected.key), T0)).toMatchObject({
      key: 'db_rejected',
      alarm: false,
    });
  });

  it('J-T67 faults are append-only, first-fault-preserving, idempotent and capped with an overflow count', async () => {
    const { key, operationId } = await submitted(1);
    await record(key, 1, ev('A', operationId));
    const faultFor = async (i: number) => {
      const ctxRow = await row(key);
      const next = ctxRow.sendCount + 1;
      await testOnlyWriteResolutionAttempt(db, {
        ...ctxRow,
        sends: [
          ...ctxRow.sends,
          {
            ...ctxRow.sends[0]!,
            sendNo: next,
            evidence: null,
            evidenceFingerprint: null,
            canonicalFingerprint: null,
            possiblyCommitted: false,
          },
        ],
        sendCount: next,
      });
      await recordResolutionSendResult(
        db,
        key,
        tok(key, next),
        classifyResolutionOutcome(raw.B1(operationId, `code_${i}`), operationId),
        T0 + i,
      );
    };
    await faultFor(1);
    const first = (await row(key)).journalIntegrityFaults[0];
    await recordResolutionSendResult(
      db,
      key,
      tok(key, 2),
      classifyResolutionOutcome(raw.B1(operationId, 'code_1'), operationId),
      T0 + 1,
    );
    expect((await row(key)).journalIntegrityFaults).toHaveLength(1);
    for (let i = 2; i <= 40; i += 1) await faultFor(i);
    const stored = await row(key);
    expect(stored.journalIntegrityFaults).toHaveLength(JOURNAL_FAULT_CAP);
    expect(stored.journalIntegrityFaultOverflow).toBe(40 - JOURNAL_FAULT_CAP);
    expect(stored.journalIntegrityFaults[0]).toEqual(first);
    expect(stored.terminalOutcome).toBe('ACCEPTED');
  });

  it('J-T70 an invalid lowering of the uncertainty counter is refused with a fault', async () => {
    const { key, operationId } = await submitted(2);
    await record(key, 2, ev('E', operationId));
    const stored = await row(key);
    // Forced through the test-only writer: a stored count higher than the entries support.
    await testOnlyWriteResolutionAttempt(db, {
      ...stored,
      possiblyCommittedSends: stored.possiblyCommittedSends + 1,
      sends: stored.sends.map((entry) =>
        entry.sendNo === 2 ? entry : { ...entry, evidence: null, possiblyCommitted: false },
      ),
    });
    await record(key, 1, ev('D', operationId));
    const after = await row(key);
    expect(after.journalIntegrityFaults.map((fault) => fault.code)).toEqual([
      'uncertainty_counter_regression',
    ]);
    expect(after.sends[0]!.evidence).toBeNull();
  });

  it('J-T71 NOT_SENT only on a proven synchronous failure before submission', async () => {
    const thrown = await prepared();
    await runResolutionSend(
      db,
      thrown.key,
      () => {
        throw new TypeError('preconditions failed');
      },
      () => T0,
    );
    expect(await row(thrown.key)).toMatchObject({
      leaseOwnerToken: null,
      possiblyCommittedSends: 0,
    });
    expect((await row(thrown.key)).sends[0]!.evidence).toBe('NOT_SENT');
    const rejected = await prepared({ subjectKey: 'operation:typeerror' });
    await runResolutionSend(
      db,
      rejected.key,
      () => ({ result: Promise.reject(new TypeError('fetch failed')) }),
      () => T0,
    );
    expect((await row(rejected.key)).sends[0]).toMatchObject({
      evidence: 'E',
      possiblyCommitted: true,
      signal: 'network_unknown',
    });
    const unrecorded = await prepared({ subjectKey: 'operation:unrecorded' });
    const t1 = await beginResolutionSend(db, unrecorded.key, T0);
    await reconcileUnrecordedSends(db, unrecorded.key, T0 + RESOLUTION_LEASE_MS);
    await expect(
      releaseResolutionSendLease(db, unrecorded.key, t1.sendToken),
    ).rejects.toMatchObject({ reason: 'not_owner' });
  });

  it('J-T72 every transition is a single transaction: an injected failure persists nothing', async () => {
    const { key, operationId } = await submitted(1);
    const before = await row(key);
    let fail = true;
    const hook = (() => {
      if (fail) throw new Error('injected');
    }) as unknown as () => void;
    db.resolutionCommandAttempts.hook('updating', hook);
    await expect(record(key, 1, ev('A', operationId))).rejects.toThrow();
    expect(await row(key)).toEqual(before);
    fail = false;
    await record(key, 1, ev('A', operationId));
    expect((await row(key)).terminalOutcome).toBe('ACCEPTED');
    db.resolutionCommandAttempts.hook('updating').unsubscribe(hook as never);
  });
});

// ---------------------------------------------------------------------------------------------
// J-T50 / J-T54: an executable specification authored independently from §11.2.3 and §11.2.5.
// It is not generated by the implementation; it encodes the rules as written in the design.
// ---------------------------------------------------------------------------------------------
interface SpecEntry {
  evidence: Cls | 'UNRECORDED' | 'NOT_SENT' | null;
  pc: boolean;
}
interface Spec {
  state: 'SUBMITTED' | 'TERMINAL';
  sendCount: number;
  entries: SpecEntry[];
  terminal: null | { outcome: string; token: number; cls: Cls };
  lastSignal: string | null;
  lastSignalToken: number | null;
  lease: number | null;
  leaseUntil: number;
  faults: string[];
}
const specBegin = (s: Spec, now: number): boolean => {
  if (s.state === 'TERMINAL') return false;
  if (s.lease !== null && now < s.leaseUntil) return false;
  const prev = s.entries[s.sendCount - 1];
  if (prev && prev.evidence === null) Object.assign(prev, { evidence: 'UNRECORDED', pc: true });
  s.sendCount += 1;
  s.entries.push({ evidence: null, pc: false });
  s.lastSignal = null;
  s.lastSignalToken = null;
  s.lease = s.sendCount;
  s.leaseUntil = now + RESOLUTION_LEASE_MS;
  return true;
};
const specRecord = (s: Spec, token: number, cls: Cls) => {
  const entry = s.entries[token - 1]!;
  const auth = cls !== 'E';
  if (entry.evidence === null || (entry.evidence === 'UNRECORDED' && auth))
    Object.assign(entry, { evidence: cls, pc: cls === 'E' });
  else {
    // §11.2.3(c): an own late E keeps the entry UNRECORDED; a bound `result_not_recorded` signal on
    // the current send may be refined to the specific cause (same certainty).
    if (
      entry.evidence === 'UNRECORDED' &&
      token === s.sendCount &&
      s.lastSignal === 'result_not_recorded' &&
      s.lastSignalToken === token
    )
      s.lastSignal = 'network_unknown';
    return;
  }

  const current = token === s.sendCount;
  if (s.state === 'TERMINAL') {
    if (cls === 'A' || cls === 'B1' || cls === 'B2')
      if (s.terminal!.cls !== cls) s.faults.push('contradictory_canonical_result');
    return;
  }
  const release = () => {
    if (s.lease === token) s.lease = null;
  };
  if (cls === 'A' || cls === 'B1' || cls === 'B2') {
    s.state = 'TERMINAL';
    s.terminal = {
      outcome: cls === 'A' ? 'ACCEPTED' : cls === 'B1' ? 'REJECTED' : 'CONFLICT',
      token,
      cls,
    };
    s.lease = null;
    return;
  }
  if (cls === 'C') {
    const othersCertain = s.entries.every(
      (other, i) => i === token - 1 || ['C', 'D', 'NOT_SENT'].includes(String(other.evidence)),
    );
    if (current && (s.lease === token || s.lease === null) && othersCertain) {
      s.state = 'TERMINAL';
      s.terminal = { outcome: 'DB_REJECTED', token, cls };
      s.lease = null;
    } else if (current) {
      s.lastSignal = 'refused_after_uncertain_send';
      s.lastSignalToken = token;
      release();
    }
    return;
  }
  if (current) {
    s.lastSignal = cls === 'D' ? 'concurrent_state_changed' : 'network_unknown';
    s.lastSignalToken = token;
    release();
  }
};
const specReconcile = (s: Spec, now: number) => {
  if (s.state !== 'SUBMITTED') return;
  const live = s.lease !== null && now < s.leaseUntil;
  s.entries.forEach((entry, i) => {
    if (entry.evidence !== null || (live && s.lease === i + 1)) return;
    Object.assign(entry, { evidence: 'UNRECORDED', pc: true });
    if (i + 1 === s.sendCount && (s.lastSignalToken === null || s.lastSignalToken === i + 1)) {
      s.lastSignal = 'result_not_recorded';
      s.lastSignalToken = i + 1;
    }
  });
  if (!live) s.lease = null;
};

describe('J-T50 cross-tab event ordering (432 cases) and J-T54 no false terminal state', () => {
  const classes: Cls[] = ['A', 'B1', 'B2', 'C', 'D', 'E'];
  const events = ['b2', 'r1', 'r2', 'k'] as const;
  const orders: (typeof events)[number][][] = [];
  const permute = (rest: (typeof events)[number][], prefix: (typeof events)[number][]) => {
    if (!rest.length) return orders.push(prefix);
    rest.forEach((event, i) =>
      permute([...rest.slice(0, i), ...rest.slice(i + 1)], [...prefix, event]),
    );
  };
  permute([...events], []);
  const constrained = orders.filter((order) => order.indexOf('b2') < order.indexOf('r2'));

  it('enumerates exactly 12 constrained interleavings × 36 result pairs', () => {
    expect(constrained).toHaveLength(12);
  });

  for (const x of classes)
    for (const y of classes)
      it(`t1=${x}, t2=${y}: every interleaving matches the specification`, async () => {
        for (const order of constrained) {
          const tab2 = new ShopLocalDatabase(db.name);
          extra.push(tab2);
          const ctx = await prepared({ subjectKey: `operation:${crypto.randomUUID()}` });
          const spec: Spec = {
            state: 'SUBMITTED',
            sendCount: 0,
            entries: [],
            terminal: null,
            lastSignal: null,
            lastSignalToken: null,
            lease: null,
            leaseUntil: 0,
            faults: [],
          };
          let clock = T0;
          await beginResolutionSend(db, ctx.key, clock);
          specBegin(spec, clock);
          let b2Refused = false;
          for (const event of order) {
            if (event === 'b2') {
              clock += RESOLUTION_LEASE_MS + 1;
              const allowed = specBegin(spec, clock);
              const result = await beginResolutionSend(tab2, ctx.key, clock).then(
                () => true,
                (error: ResolutionJournalRefusedError) => error.reason,
              );
              expect(result, order.join(',')).toBe(allowed ? true : 'attempt_closed');
              b2Refused = !allowed;
            } else if (event === 'r1') {
              await recordResolutionSendResult(
                db,
                ctx.key,
                tok(ctx.key, 1),
                ev(x, ctx.operationId, 0),
                clock,
              );
              specRecord(spec, 1, x);
            } else if (event === 'r2') {
              if (b2Refused) continue;
              await recordResolutionSendResult(
                tab2,
                ctx.key,
                tok(ctx.key, 2),
                ev(y, ctx.operationId, 1),
                clock,
              );
              specRecord(spec, 2, y);
            } else {
              clock += RESOLUTION_LEASE_MS + 1;
              await reconcileUnrecordedSends(db, ctx.key, clock);
              specReconcile(spec, clock);
            }
          }
          const stored = await row(ctx.key);
          const label = `${x}/${y} ${order.join(',')}`;
          expect(stored.state, label).toBe(spec.state);
          expect(stored.terminalOutcome, label).toBe(spec.terminal?.outcome ?? null);
          expect(stored.terminalToken, label).toBe(
            spec.terminal ? tok(ctx.key, spec.terminal.token) : null,
          );
          expect(
            stored.sends.map((entry) => entry.evidence),
            label,
          ).toEqual(spec.entries.map((entry) => entry.evidence));
          expect(stored.possiblyCommittedSends, label).toBe(
            spec.entries.filter((entry) => entry.pc).length,
          );
          expect(stored.lastSignal, label).toBe(spec.lastSignal);
          expect(stored.lastSignalToken, label).toBe(
            spec.lastSignalToken === null ? null : tok(ctx.key, spec.lastSignalToken),
          );
          expect(stored.leaseOwnerToken, label).toBe(
            spec.lease === null ? null : tok(ctx.key, spec.lease),
          );
          expect(
            stored.journalIntegrityFaults.map((fault) => fault.code),
            label,
          ).toEqual(spec.faults);
          const view = deriveAttemptPresentation(stored, clock);
          if (spec.state === 'TERMINAL') expect(view.mayResend, label).toBe(false);
          if (view.key === 'retryable_conflict' || view.key === 'db_rejected')
            expect(['D', 'C'], label).toContain(view.key === 'db_rejected' ? 'C' : 'D');
        }
      });

  it('J-T54 random event sequences never produce a false terminal state or change an established one', async () => {
    let seed = 1337;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let run = 0; run < 40; run += 1) {
      const ctx = await prepared({ subjectKey: `operation:${crypto.randomUUID()}` });
      let clock = T0;
      let terminal: string | null = null;
      for (let step = 0; step < 14; step += 1) {
        const choice = rand();
        clock += Math.floor(rand() * 20_000);
        const before = await row(ctx.key);
        if (choice < 0.35) await beginResolutionSend(db, ctx.key, clock).catch(() => undefined);
        else if (choice < 0.9 && before.sendCount > 0) {
          const token = 1 + Math.floor(rand() * before.sendCount);
          const cls = classes[Math.floor(rand() * classes.length)]!;
          await recordResolutionSendResult(
            db,
            ctx.key,
            tok(ctx.key, token),
            ev(cls, ctx.operationId, step),
            clock,
          );
        } else await reconcileUnrecordedSends(db, ctx.key, clock);
        const after = await row(ctx.key);
        if (after.state === 'TERMINAL') {
          const proof = after.sends.find(
            (entry) => tok(ctx.key, entry.sendNo) === after.terminalToken,
          )!;
          expect(['A', 'B1', 'B2', 'C']).toContain(proof.evidence);
          if (proof.evidence === 'C')
            expect(
              after.sends.every(
                (entry) =>
                  entry === proof || ['C', 'D', 'NOT_SENT'].includes(String(entry.evidence)),
              ),
            ).toBe(true);
          const fingerprint = `${after.terminalOutcome}|${after.terminalToken}|${after.resultCanonicalFingerprint}|${after.resultCode}`;
          if (terminal !== null) expect(fingerprint).toBe(terminal);
          terminal = fingerprint;
        }
        if (after.possiblyCommittedSends < before.possiblyCommittedSends) {
          const reclassified = after.sends.filter(
            (entry, i) =>
              before.sends[i]?.evidence === 'UNRECORDED' && entry.evidence !== 'UNRECORDED',
          );
          expect(reclassified).toHaveLength(
            before.possiblyCommittedSends - after.possiblyCommittedSends,
          );
        }
      }
    }
  });
});

describe('BLD-T1 test-only writers are not reachable from production modules', () => {
  it('no production source imports test/support', () => {
    const root = join(__dirname, '..', '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== 'test') walk(path);
        } else if (/\.(ts|tsx)$/u.test(name) && !/\.test\.tsx?$/u.test(name)) files.push(path);
      }
    };
    walk(root);
    const offenders = files.filter((file) =>
      /from ['"][^'"]*test\/support/u.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
