import { canonicalJsonText, operationEnvelopeV1Schema } from '@avyl/sync-contracts';
import { canonicalizeUuid } from '@avyl/sync';
import type { ShopLocalDatabase } from './database';
import { authContextSchema, liveAuthIdentityMatches } from './auth-context';
import { allocateDeviceLocalSequence, DeviceSequenceAllocationError } from './device-sequence';
import { sha256Hex } from './sha256';
import { classifyLocalStorageError, StorageUnavailableError } from './storage-errors';
import {
  classifyResolutionOutcome,
  type RawTransportResult,
  type SendClass,
  type SendEvidence,
  type SendProvenance,
  type SendSignal,
} from '../../features/resolution/outcome';

// Durable resolution command journal (design §11.2, RV-01, R3-01, R3-02, R4-01, R4-02).
// Every state change runs in exactly one Dexie read-write transaction that awaits only Dexie
// operations; each function re-reads the row and decides only from persisted state and its
// arguments. There is deliberately no API to abandon a SUBMITTED attempt, replace its envelope,
// decrement a counter, reclassify a classified entry, change terminal evidence, or remove a fault.

export const RESOLUTION_LEASE_MS = 15_000;
export const RESOLUTION_SEND_LIMIT = 100;
export const JOURNAL_FAULT_CAP = 32;

export type ResolutionOperationType =
  | 'resolution.verify'
  | 'resolution.acknowledge'
  | 'resolution.withdraw'
  | 'recovery.claim_submit';
export type EntryEvidence = SendClass | 'UNRECORDED' | 'NOT_SENT';
export type AttemptSignal = SendSignal | 'refused_after_uncertain_send' | 'result_not_recorded';

export interface ResolutionSendEntry {
  readonly sendNo: number;
  readonly startedAt: string;
  readonly envelopeDigest: string;
  readonly classifiedAt: string | null;
  readonly evidence: EntryEvidence | null;
  readonly possiblyCommitted: boolean;
  readonly code: string | null;
  readonly message: string | null;
  readonly provenance: SendProvenance | null;
  readonly httpStatus: number | null;
  readonly signal: SendSignal | null;
  readonly outcomeState: 'accepted' | 'rejected' | 'needs_attention' | null;
  readonly payloadHash: string | null;
  readonly metadataHash: string | null;
  readonly replayed: boolean | null;
  readonly entityId: string | null;
  readonly canonicalFingerprint: string | null;
  readonly evidenceFingerprint: string | null;
}

export type JournalFaultCode =
  | 'contradictory_canonical_result'
  | 'payload_hash_mismatch'
  | 'send_evidence_rewrite_conflict'
  | 'uncertainty_counter_regression'
  | 'send_limit_reached';

export interface JournalIntegrityFault {
  readonly faultNo: number;
  readonly code: JournalFaultCode;
  readonly sendToken: string | null;
  readonly establishedToken: string | null;
  readonly establishedFingerprint: string | null;
  readonly incomingFingerprint: string | null;
  readonly incoming: null | {
    readonly sendClass: string;
    readonly code: string | null;
    readonly provenance: string | null;
    readonly httpStatus: number | null;
  };
  readonly observedAt: string;
}

export type TerminalOutcome =
  | 'ACCEPTED'
  | 'REJECTED'
  | 'NEEDS_ATTENTION'
  | 'CONFLICT'
  | 'DB_REJECTED';

export interface ResolutionCommandAttemptRecord {
  readonly shopId: string;
  readonly actorId: string;
  readonly attemptId: string;
  /** 'operation:<id>' | 'local_claim:<id>' | 'claim_source:<operationId>' */
  readonly subjectKey: string;
  readonly intentDigest: string;
  readonly envelopeDigest: string;
  readonly operationId: string;
  readonly operationType: ResolutionOperationType;
  readonly payloadVersion: 1;
  readonly deviceId: string;
  readonly localSequence: number;
  readonly shopSessionId: string;
  readonly membershipId: string;
  readonly envelope: Readonly<Record<string, unknown>>;
  readonly state: 'PREPARED' | 'SUBMITTED' | 'TERMINAL' | 'CANCELLED_NEVER_SENT';
  readonly sendCount: number;
  readonly leaseOwnerToken: string | null;
  readonly leaseStartedAt: string | null;
  readonly inFlightUntil: string | null;
  readonly sends: readonly ResolutionSendEntry[];
  readonly possiblyCommittedSends: number;
  readonly rollbackCertainSends: number;
  readonly lastSignal: AttemptSignal | null;
  readonly lastSignalToken: string | null;
  readonly terminalOutcome: TerminalOutcome | null;
  readonly terminalToken: string | null;
  readonly terminalSendClass: 'A' | 'B1' | 'B2' | 'C' | null;
  readonly resultCode: string | null;
  readonly resultMessage: string | null;
  readonly resultState: 'accepted' | 'rejected' | 'needs_attention' | null;
  readonly resultPayloadHash: string | null;
  readonly resultMetadataHash: string | null;
  readonly resultEntityId: string | null;
  readonly resultReplayed: boolean | null;
  readonly resultCanonicalFingerprint: string | null;
  readonly resultProvenance: null | {
    readonly sendToken: string;
    readonly sendNo: number;
    readonly provenance: string;
    readonly httpStatus: number | null;
    readonly recordedAt: string;
  };
  readonly journalIntegrityFaults: readonly JournalIntegrityFault[];
  readonly journalIntegrityFaultOverflow: number;
  readonly createdAt: string;
  readonly submittedAt: string | null;
  readonly closedAt: string | null;
}

export interface ResolutionAttemptKey {
  readonly shopId: string;
  readonly actorId: string;
  readonly attemptId: string;
}

export type ResolutionJournalRefusal =
  | 'not_signed_in'
  | 'device_not_enrolled'
  | 'sequence_exhausted'
  | 'attempt_conflict'
  | 'subject_attempt_open'
  | 'envelope_invalid'
  | 'attempt_missing'
  | 'attempt_closed'
  | 'send_in_flight'
  | 'envelope_digest_mismatch'
  | 'send_limit_reached'
  | 'unknown_token'
  | 'not_owner'
  | 'not_unclassified'
  | 'not_prepared';

export class ResolutionJournalRefusedError extends Error {
  readonly code = 'RESOLUTION_JOURNAL_REFUSED';
  readonly reason: ResolutionJournalRefusal;
  readonly openAttempt: ResolutionCommandAttemptRecord | null;
  constructor(
    reason: ResolutionJournalRefusal,
    openAttempt: ResolutionCommandAttemptRecord | null = null,
  ) {
    super(`Resolution journal refused: ${reason}.`);
    this.name = 'ResolutionJournalRefusedError';
    this.reason = reason;
    this.openAttempt = openAttempt;
  }
}

const digest = (value: unknown) => sha256Hex(canonicalJsonText(value));
const keyOf = (key: ResolutionAttemptKey): [string, string, string] => [
  key.shopId,
  key.actorId,
  key.attemptId,
];
const tokenFor = (attemptId: string, sendNo: number) => `${attemptId}:${sendNo}`;
const currentToken = (row: ResolutionCommandAttemptRecord) =>
  row.sendCount > 0 ? tokenFor(row.attemptId, row.sendCount) : null;

function canonicalKey(key: ResolutionAttemptKey): ResolutionAttemptKey {
  return {
    shopId: canonicalizeUuid(key.shopId, 'shopId'),
    actorId: canonicalizeUuid(key.actorId, 'actorId'),
    attemptId: canonicalizeUuid(key.attemptId, 'attemptId'),
  };
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (classifyLocalStorageError(error) === 'storage_unavailable')
      throw new StorageUnavailableError({ cause: error });
    throw error;
  }
}

async function requireSignedInActor(db: ShopLocalDatabase, actorId: string) {
  const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
  if (
    !auth.success ||
    auth.data.status !== 'authenticated' ||
    auth.data.userId !== actorId ||
    !liveAuthIdentityMatches(actorId)
  )
    throw new ResolutionJournalRefusedError('not_signed_in');
}

function counters(sends: readonly ResolutionSendEntry[]) {
  return {
    possiblyCommittedSends: sends.filter((entry) => entry.possiblyCommitted).length,
    rollbackCertainSends: sends.filter(
      (entry) => entry.evidence === 'C' || entry.evidence === 'D' || entry.evidence === 'NOT_SENT',
    ).length,
  };
}

function leaseFree(row: ResolutionCommandAttemptRecord, nowMs: number): boolean {
  if (row.leaseOwnerToken === null || row.inFlightUntil === null || row.leaseStartedAt === null)
    return true;
  if (nowMs < Date.parse(row.leaseStartedAt)) return true; // the device clock moved backwards
  return nowMs >= Date.parse(row.inFlightUntil);
}

function appendFault(
  row: ResolutionCommandAttemptRecord,
  fault: Omit<JournalIntegrityFault, 'faultNo'>,
): Pick<
  ResolutionCommandAttemptRecord,
  'journalIntegrityFaults' | 'journalIntegrityFaultOverflow'
> | null {
  const duplicate = row.journalIntegrityFaults.some(
    (existing) =>
      existing.code === fault.code &&
      existing.sendToken === fault.sendToken &&
      existing.incomingFingerprint === fault.incomingFingerprint,
  );
  if (duplicate) return null;
  if (row.journalIntegrityFaults.length >= JOURNAL_FAULT_CAP)
    return {
      journalIntegrityFaults: row.journalIntegrityFaults,
      journalIntegrityFaultOverflow: row.journalIntegrityFaultOverflow + 1,
    };
  return {
    journalIntegrityFaults: [
      ...row.journalIntegrityFaults,
      {
        ...fault,
        faultNo: row.journalIntegrityFaults.length + row.journalIntegrityFaultOverflow + 1,
      },
    ],
    journalIntegrityFaultOverflow: row.journalIntegrityFaultOverflow,
  };
}

// ---------------------------------------------------------------------------------------------
// Prepare
// ---------------------------------------------------------------------------------------------

export interface PrepareResolutionAttemptInput extends ResolutionAttemptKey {
  readonly subjectKey: string;
  readonly deviceId: string;
  readonly membershipId: string;
  readonly shopSessionId: string;
  readonly operationType: ResolutionOperationType;
  /** Semantic payload only; identity, sequence, session and provenance are frozen here. */
  readonly payload: Record<string, unknown>;
  readonly createdAt?: string;
}

export type PrepareResolutionAttemptResult =
  | { readonly kind: 'prepared'; readonly attempt: ResolutionCommandAttemptRecord }
  | { readonly kind: 'existing'; readonly attempt: ResolutionCommandAttemptRecord };

export async function prepareResolutionAttempt(
  db: ShopLocalDatabase,
  rawInput: PrepareResolutionAttemptInput,
): Promise<PrepareResolutionAttemptResult> {
  const key = canonicalKey(rawInput);
  const deviceId = canonicalizeUuid(rawInput.deviceId, 'deviceId');
  const membershipId = canonicalizeUuid(rawInput.membershipId, 'membershipId');
  const shopSessionId = canonicalizeUuid(rawInput.shopSessionId, 'shopSessionId');
  const intentDigest = digest({ operationType: rawInput.operationType, payload: rawInput.payload });
  return guarded(() =>
    db.transaction(
      'rw',
      [db.resolutionCommandAttempts, db.deviceStates, db.syncMetadata, db.authContexts],
      async () => {
        await requireSignedInActor(db, key.actorId);
        const existing = await db.resolutionCommandAttempts.get(keyOf(key));
        if (existing) {
          if (existing.intentDigest !== intentDigest)
            throw new ResolutionJournalRefusedError('attempt_conflict');
          return { kind: 'existing' as const, attempt: existing };
        }
        const open = await db.resolutionCommandAttempts
          .where('[shopId+actorId+subjectKey]')
          .equals([key.shopId, key.actorId, rawInput.subjectKey])
          .filter((row) => row.state === 'PREPARED' || row.state === 'SUBMITTED')
          .first();
        if (open) throw new ResolutionJournalRefusedError('subject_attempt_open', open);
        const createdAt = rawInput.createdAt ?? new Date().toISOString();
        let localSequence: number;
        try {
          localSequence = await allocateDeviceLocalSequence(db, key.shopId, deviceId, createdAt);
        } catch (error) {
          if (error instanceof DeviceSequenceAllocationError)
            throw new ResolutionJournalRefusedError(error.reason);
          throw error;
        }
        const operationId = crypto.randomUUID();
        const envelope = {
          envelopeVersion: 1,
          operationId,
          operationType: rawInput.operationType,
          payloadVersion: 1,
          shopId: key.shopId,
          actorId: key.actorId,
          actorMembershipId: membershipId,
          deviceId,
          localSequence,
          shopSessionId,
          clientCreatedAt: createdAt,
          timezone: 'Africa/Johannesburg',
          dependencyIds: [],
          payload: rawInput.payload,
        };
        if (!operationEnvelopeV1Schema.safeParse(envelope).success)
          throw new ResolutionJournalRefusedError('envelope_invalid');
        const attempt: ResolutionCommandAttemptRecord = {
          ...key,
          subjectKey: rawInput.subjectKey,
          intentDigest,
          envelopeDigest: digest(envelope),
          operationId,
          operationType: rawInput.operationType,
          payloadVersion: 1,
          deviceId,
          localSequence,
          shopSessionId,
          membershipId,
          envelope,
          state: 'PREPARED',
          sendCount: 0,
          leaseOwnerToken: null,
          leaseStartedAt: null,
          inFlightUntil: null,
          sends: [],
          possiblyCommittedSends: 0,
          rollbackCertainSends: 0,
          lastSignal: null,
          lastSignalToken: null,
          terminalOutcome: null,
          terminalToken: null,
          terminalSendClass: null,
          resultCode: null,
          resultMessage: null,
          resultState: null,
          resultPayloadHash: null,
          resultMetadataHash: null,
          resultEntityId: null,
          resultReplayed: null,
          resultCanonicalFingerprint: null,
          resultProvenance: null,
          journalIntegrityFaults: [],
          journalIntegrityFaultOverflow: 0,
          createdAt,
          submittedAt: null,
          closedAt: null,
        };
        await db.resolutionCommandAttempts.add(attempt);
        return { kind: 'prepared' as const, attempt };
      },
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// Send ownership (§11.2.2)
// ---------------------------------------------------------------------------------------------

/** The only path to a network send. Returns the stored envelope exactly as persisted. */
export async function beginResolutionSend(
  db: ShopLocalDatabase,
  rawKey: ResolutionAttemptKey,
  nowMs: number = Date.now(),
): Promise<{ readonly sendToken: string; readonly envelope: Readonly<Record<string, unknown>> }> {
  const key = canonicalKey(rawKey);
  const outcome = await guarded(() =>
    db.transaction('rw', [db.resolutionCommandAttempts, db.authContexts], async () => {
      await requireSignedInActor(db, key.actorId);
      const row = await db.resolutionCommandAttempts.get(keyOf(key));
      if (!row) throw new ResolutionJournalRefusedError('attempt_missing');
      if (row.state !== 'PREPARED' && row.state !== 'SUBMITTED')
        throw new ResolutionJournalRefusedError('attempt_closed');
      if (digest(row.envelope) !== row.envelopeDigest)
        throw new ResolutionJournalRefusedError('envelope_digest_mismatch');
      if (!leaseFree(row, nowMs)) throw new ResolutionJournalRefusedError('send_in_flight');
      if (row.sendCount >= RESOLUTION_SEND_LIMIT) {
        const fault = appendFault(row, {
          code: 'send_limit_reached',
          sendToken: null,
          establishedToken: null,
          establishedFingerprint: null,
          incomingFingerprint: null,
          incoming: null,
          observedAt: new Date(nowMs).toISOString(),
        });
        if (fault) await db.resolutionCommandAttempts.put({ ...row, ...fault });
        return { refused: 'send_limit_reached' as const };
      }
      const now = new Date(nowMs).toISOString();
      // (1) An unclassified previous send is no longer current: it may have committed.
      const sends = row.sends.map((entry) =>
        entry.sendNo === row.sendCount && entry.evidence === null
          ? { ...entry, evidence: 'UNRECORDED' as const, possiblyCommitted: true }
          : entry,
      );
      // (2) Increment the send count and append a new unclassified entry.
      const sendNo = row.sendCount + 1;
      sends.push({
        sendNo,
        startedAt: now,
        envelopeDigest: row.envelopeDigest,
        classifiedAt: null,
        evidence: null,
        possiblyCommitted: false,
        code: null,
        message: null,
        provenance: null,
        httpStatus: null,
        signal: null,
        outcomeState: null,
        payloadHash: null,
        metadataHash: null,
        replayed: null,
        entityId: null,
        canonicalFingerprint: null,
        evidenceFingerprint: null,
      });
      const sendToken = tokenFor(row.attemptId, sendNo);
      await db.resolutionCommandAttempts.put({
        ...row,
        sends,
        ...counters(sends),
        sendCount: sendNo,
        // (3) A new send never inherits an earlier send's status (R4-01).
        lastSignal: null,
        lastSignalToken: null,
        // (4) Take the lease.
        leaseOwnerToken: sendToken,
        leaseStartedAt: now,
        inFlightUntil: new Date(nowMs + RESOLUTION_LEASE_MS).toISOString(),
        state: 'SUBMITTED',
        submittedAt: row.submittedAt ?? now,
      });
      return { sendToken, envelope: row.envelope };
    }),
  );
  if ('refused' in outcome) throw new ResolutionJournalRefusedError(outcome.refused);
  return outcome;
}

// ---------------------------------------------------------------------------------------------
// Result recording (§11.2.3, §11.2.5, §11.2.6)
// ---------------------------------------------------------------------------------------------

function canonicalFingerprintOf(evidence: SendEvidence, operationId: string): string | null {
  if (evidence.sendClass === 'B2')
    return digest({ kind: 'conflict', operationId, code: 'operation_id_conflict' });
  if ((evidence.sendClass === 'A' || evidence.sendClass === 'B1') && evidence.outcome)
    return digest({
      kind: 'result',
      operationId,
      state: evidence.outcome.state,
      code: evidence.outcome.code,
      payloadHash: evidence.outcome.payloadHash,
      metadataHash: digest(evidence.outcome.metadata),
    });
  return null;
}

function evidenceFingerprintOf(evidence: SendEvidence, operationId: string): string {
  return digest({
    class: evidence.sendClass,
    code: evidence.code,
    message: evidence.message,
    provenance: evidence.provenance,
    httpStatus: evidence.httpStatus,
    operationId,
    outcomeState: evidence.outcome?.state ?? null,
    payloadHash: evidence.outcome?.payloadHash ?? null,
    metadataHash: evidence.outcome ? digest(evidence.outcome.metadata) : null,
    replayed: evidence.outcome?.replayed ?? null,
    signal: evidence.signal,
  });
}

function classifiedEntry(
  entry: ResolutionSendEntry,
  evidence: SendEvidence,
  operationId: string,
  at: string,
): ResolutionSendEntry {
  return {
    ...entry,
    classifiedAt: at,
    evidence: evidence.sendClass,
    possiblyCommitted: evidence.sendClass === 'E',
    code: evidence.code,
    message: evidence.message,
    provenance: evidence.provenance,
    httpStatus: evidence.httpStatus,
    signal: evidence.signal,
    outcomeState: evidence.outcome?.state ?? null,
    payloadHash: evidence.outcome?.payloadHash ?? null,
    metadataHash: evidence.outcome ? digest(evidence.outcome.metadata) : null,
    replayed: evidence.outcome?.replayed ?? null,
    entityId: evidence.outcome?.entityId ?? null,
    canonicalFingerprint: canonicalFingerprintOf(evidence, operationId),
    evidenceFingerprint: evidenceFingerprintOf(evidence, operationId),
  };
}

export type RecordResultEffect =
  | 'classified'
  | 'reclassified'
  | 'no_change'
  | 'fault_appended'
  | 'terminal'
  | 'signal'
  | 'stale';

/**
 * Single entry point for every response handler (§11.2.3). Applies the write-once entry rule, then
 * the attempt rules and the terminal outcome matrix, and appends any fault, in one transaction.
 */
export async function recordResolutionSendResult(
  db: ShopLocalDatabase,
  rawKey: ResolutionAttemptKey,
  sendToken: string,
  incoming: SendEvidence,
  nowMs: number = Date.now(),
): Promise<RecordResultEffect> {
  const key = canonicalKey(rawKey);
  return guarded(() =>
    db.transaction('rw', [db.resolutionCommandAttempts], async () => {
      const row = await db.resolutionCommandAttempts.get(keyOf(key));
      if (!row) throw new ResolutionJournalRefusedError('attempt_missing');
      const index = row.sends.findIndex(
        (entry) => tokenFor(row.attemptId, entry.sendNo) === sendToken,
      );
      if (index < 0) throw new ResolutionJournalRefusedError('unknown_token');
      const at = new Date(nowMs).toISOString();
      const existing = row.sends[index]!;
      // (1) Bind authoritative results to the frozen envelope (defence in depth).
      let evidence = incoming;
      if (
        (evidence.sendClass === 'A' || evidence.sendClass === 'B1') &&
        (evidence.outcome?.operationId !== row.operationId ||
          existing.envelopeDigest !== row.envelopeDigest)
      )
        evidence = { ...evidence, sendClass: 'E', signal: 'response_unreadable', outcome: null };
      if (evidence.sendClass === 'B2' && existing.envelopeDigest !== row.envelopeDigest)
        evidence = { ...evidence, sendClass: 'E', signal: 'response_unreadable' };
      const incomingFingerprint = evidenceFingerprintOf(evidence, row.operationId);
      const authoritative = evidence.sendClass !== 'E';
      const current = currentToken(row) === sendToken;

      // (2) Entry rule: send evidence is write-once (R4-02).
      let transition: 'a' | 'b';
      if (existing.evidence === null) transition = 'a';
      else if (existing.evidence === 'UNRECORDED' && authoritative) transition = 'b';
      else if (existing.evidence === 'UNRECORDED') {
        // (c) Own late E: still unknown. Refine only an equally uncertain bound signal.
        if (
          current &&
          row.lastSignal === 'result_not_recorded' &&
          row.lastSignalToken === sendToken &&
          evidence.signal
        ) {
          await db.resolutionCommandAttempts.put({ ...row, lastSignal: evidence.signal });
          return 'signal';
        }
        return 'no_change';
      } else if (existing.evidenceFingerprint === incomingFingerprint) return 'no_change';
      else {
        const fault = appendFault(row, {
          code: 'send_evidence_rewrite_conflict',
          sendToken,
          establishedToken: sendToken,
          establishedFingerprint: existing.evidenceFingerprint,
          incomingFingerprint,
          incoming: {
            sendClass: evidence.sendClass,
            code: evidence.code,
            provenance: evidence.provenance,
            httpStatus: evidence.httpStatus,
          },
          observedAt: at,
        });
        if (!fault) return 'no_change';
        await db.resolutionCommandAttempts.put({ ...row, ...fault });
        return 'fault_appended';
      }
      const sends = row.sends.map((entry, i) =>
        i === index ? classifiedEntry(entry, evidence, row.operationId, at) : entry,
      );
      const nextCounters = counters(sends);
      if (nextCounters.possiblyCommittedSends < row.possiblyCommittedSends && transition !== 'b') {
        const fault = appendFault(row, {
          code: 'uncertainty_counter_regression',
          sendToken,
          establishedToken: null,
          establishedFingerprint: null,
          incomingFingerprint,
          incoming: null,
          observedAt: at,
        });
        if (fault) await db.resolutionCommandAttempts.put({ ...row, ...fault });
        return 'fault_appended';
      }
      let next: ResolutionCommandAttemptRecord = { ...row, sends, ...nextCounters };
      const effect: RecordResultEffect = transition === 'b' ? 'reclassified' : 'classified';
      const entry = sends[index]!;

      // (3) Already TERMINAL: the terminal outcome matrix (§11.2.5). Never change the outcome.
      if (row.state === 'TERMINAL') {
        if (
          authoritative &&
          (evidence.sendClass === 'A' || evidence.sendClass === 'B1' || evidence.sendClass === 'B2')
        ) {
          const established = row.terminalSendClass;
          const sameFingerprint =
            entry.canonicalFingerprint !== null &&
            entry.canonicalFingerprint === row.resultCanonicalFingerprint;
          let code: JournalFaultCode | null = null;
          if (established === 'C') code = 'send_evidence_rewrite_conflict';
          else if (!sameFingerprint) {
            const onlyHashDiffers =
              established === evidence.sendClass &&
              evidence.sendClass !== 'B2' &&
              entry.payloadHash !== row.resultPayloadHash &&
              entry.outcomeState === row.resultState &&
              entry.code === row.resultCode &&
              entry.metadataHash === row.resultMetadataHash;
            code = onlyHashDiffers ? 'payload_hash_mismatch' : 'contradictory_canonical_result';
          }
          if (code) {
            const fault = appendFault(next, {
              code,
              sendToken,
              establishedToken: row.terminalToken,
              establishedFingerprint: row.resultCanonicalFingerprint,
              incomingFingerprint: entry.canonicalFingerprint,
              incoming: {
                sendClass: evidence.sendClass,
                code: evidence.code,
                provenance: evidence.provenance,
                httpStatus: evidence.httpStatus,
              },
              observedAt: at,
            });
            if (fault) next = { ...next, ...fault };
          }
        }
        await db.resolutionCommandAttempts.put(next);
        return effect;
      }

      const releaseLease =
        row.leaseOwnerToken === sendToken
          ? { leaseOwnerToken: null, leaseStartedAt: null, inFlightUntil: null }
          : {};
      const terminal = (
        outcome: TerminalOutcome,
        sendClass: 'A' | 'B1' | 'B2' | 'C',
      ): ResolutionCommandAttemptRecord => ({
        ...next,
        state: 'TERMINAL',
        terminalOutcome: outcome,
        terminalToken: sendToken,
        terminalSendClass: sendClass,
        resultCode: entry.code,
        resultMessage: sendClass === 'C' ? entry.message : null,
        resultState: entry.outcomeState,
        resultPayloadHash: sendClass === 'B2' || sendClass === 'C' ? null : entry.payloadHash,
        resultMetadataHash: sendClass === 'A' || sendClass === 'B1' ? entry.metadataHash : null,
        resultEntityId: entry.entityId,
        resultReplayed: entry.replayed,
        resultCanonicalFingerprint: sendClass === 'C' ? null : entry.canonicalFingerprint,
        resultProvenance: {
          sendToken,
          sendNo: entry.sendNo,
          provenance: entry.provenance ?? 'unknown',
          httpStatus: entry.httpStatus,
          recordedAt: at,
        },
        leaseOwnerToken: null,
        leaseStartedAt: null,
        inFlightUntil: null,
        closedAt: at,
      });

      // (4) A from any token while SUBMITTED.
      if (evidence.sendClass === 'A') {
        await db.resolutionCommandAttempts.put(terminal('ACCEPTED', 'A'));
        return 'terminal';
      }
      // (5) B from any token while SUBMITTED.
      if (evidence.sendClass === 'B1' || evidence.sendClass === 'B2') {
        const outcome =
          evidence.sendClass === 'B2'
            ? 'CONFLICT'
            : entry.outcomeState === 'needs_attention'
              ? 'NEEDS_ATTENTION'
              : 'REJECTED';
        await db.resolutionCommandAttempts.put(terminal(outcome, evidence.sendClass));
        return 'terminal';
      }
      // (6) C: terminal only for the current send with every other send rollback-certain.
      if (evidence.sendClass === 'C') {
        const othersCertain = sends.every(
          (other, i) =>
            i === index ||
            other.evidence === 'C' ||
            other.evidence === 'D' ||
            other.evidence === 'NOT_SENT',
        );
        const ownsLease = row.leaseOwnerToken === sendToken || row.leaseOwnerToken === null;
        if (current && ownsLease && othersCertain) {
          await db.resolutionCommandAttempts.put(terminal('DB_REJECTED', 'C'));
          return 'terminal';
        }
        if (current) {
          await db.resolutionCommandAttempts.put({
            ...next,
            ...releaseLease,
            lastSignal: 'refused_after_uncertain_send',
            lastSignalToken: sendToken,
          });
          return 'signal';
        }
        await db.resolutionCommandAttempts.put(next);
        return 'stale';
      }
      // (7) D / E: signal only for the current send; a stale token changes only its own entry.
      if (current) {
        await db.resolutionCommandAttempts.put({
          ...next,
          ...releaseLease,
          lastSignal: evidence.sendClass === 'D' ? 'concurrent_state_changed' : evidence.signal,
          lastSignalToken: sendToken,
        });
        return 'signal';
      }
      await db.resolutionCommandAttempts.put(next);
      return 'stale';
    }),
  );
}

/**
 * Releases the lease of a send that provably never reached the transport (R4-N3): the adapter
 * threw synchronously before submission. Only the lease owner may release, and only an
 * unclassified entry becomes NOT_SENT; an UNRECORDED entry stays possibly committed.
 */
export async function releaseResolutionSendLease(
  db: ShopLocalDatabase,
  rawKey: ResolutionAttemptKey,
  sendToken: string,
  nowMs: number = Date.now(),
): Promise<void> {
  const key = canonicalKey(rawKey);
  await guarded(() =>
    db.transaction('rw', [db.resolutionCommandAttempts], async () => {
      const row = await db.resolutionCommandAttempts.get(keyOf(key));
      if (!row) throw new ResolutionJournalRefusedError('attempt_missing');
      if (row.leaseOwnerToken !== sendToken) throw new ResolutionJournalRefusedError('not_owner');
      const index = row.sends.findIndex(
        (entry) => tokenFor(row.attemptId, entry.sendNo) === sendToken,
      );
      if (index < 0 || row.sends[index]!.evidence !== null)
        throw new ResolutionJournalRefusedError('not_unclassified');
      const sends = row.sends.map((entry, i) =>
        i === index
          ? {
              ...entry,
              evidence: 'NOT_SENT' as const,
              possiblyCommitted: false,
              classifiedAt: new Date(nowMs).toISOString(),
            }
          : entry,
      );
      await db.resolutionCommandAttempts.put({
        ...row,
        sends,
        ...counters(sends),
        leaseOwnerToken: null,
        leaseStartedAt: null,
        inFlightUntil: null,
      });
    }),
  );
}

/**
 * Run on mount, reload and each journal read: any unclassified entry that is not the current
 * unexpired lease owner becomes UNRECORDED (possibly committed). Only the current send receives
 * `result_not_recorded`, and never over a newer signal. A second call writes nothing.
 */
export async function reconcileUnrecordedSends(
  db: ShopLocalDatabase,
  rawKey: ResolutionAttemptKey,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const key = canonicalKey(rawKey);
  return guarded(() =>
    db.transaction('rw', [db.resolutionCommandAttempts], async () => {
      const row = await db.resolutionCommandAttempts.get(keyOf(key));
      if (!row || row.state !== 'SUBMITTED') return false;
      const leaseLive = !leaseFree(row, nowMs);
      let changed = false;
      let markedCurrent: string | null = null;
      const sends = row.sends.map((entry) => {
        const token = tokenFor(row.attemptId, entry.sendNo);
        if (entry.evidence !== null) return entry;
        if (leaseLive && row.leaseOwnerToken === token) return entry;
        changed = true;
        if (entry.sendNo === row.sendCount) markedCurrent = token;
        return { ...entry, evidence: 'UNRECORDED' as const, possiblyCommitted: true };
      });
      let next: ResolutionCommandAttemptRecord = { ...row, sends, ...counters(sends) };
      if (
        markedCurrent &&
        (row.lastSignalToken === null || row.lastSignalToken === markedCurrent)
      ) {
        next = { ...next, lastSignal: 'result_not_recorded', lastSignalToken: markedCurrent };
      }
      if (!leaseLive && row.leaseOwnerToken !== null) {
        next = { ...next, leaseOwnerToken: null, leaseStartedAt: null, inFlightUntil: null };
        changed = true;
      }
      if (!changed) return false;
      await db.resolutionCommandAttempts.put(next);
      return true;
    }),
  );
}

/** Proved never-sent closure: requires PREPARED; the device sequence stays consumed. */
export async function closeNeverSentResolutionAttempt(
  db: ShopLocalDatabase,
  rawKey: ResolutionAttemptKey,
): Promise<void> {
  const key = canonicalKey(rawKey);
  await guarded(() =>
    db.transaction('rw', [db.resolutionCommandAttempts, db.authContexts], async () => {
      await requireSignedInActor(db, key.actorId);
      const row = await db.resolutionCommandAttempts.get(keyOf(key));
      if (!row) throw new ResolutionJournalRefusedError('attempt_missing');
      if (row.state !== 'PREPARED') throw new ResolutionJournalRefusedError('not_prepared');
      await db.resolutionCommandAttempts.put({
        ...row,
        state: 'CANCELLED_NEVER_SENT',
        closedAt: new Date().toISOString(),
      });
    }),
  );
}

/** Actor-scoped reads: another actor's attempts are never returned on a shared tablet. */
export async function getResolutionAttempt(db: ShopLocalDatabase, rawKey: ResolutionAttemptKey) {
  return db.resolutionCommandAttempts.get(keyOf(canonicalKey(rawKey)));
}

export async function listResolutionAttemptsForSubject(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  subjectKey: string,
): Promise<ResolutionCommandAttemptRecord[]> {
  const rows = await db.resolutionCommandAttempts
    .where('[shopId+actorId+subjectKey]')
    .equals([canonicalizeUuid(shopId, 'shopId'), canonicalizeUuid(actorId, 'actorId'), subjectKey])
    .toArray();
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function listOpenResolutionAttempts(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  subjectKey?: string,
): Promise<ResolutionCommandAttemptRecord[]> {
  const shop = canonicalizeUuid(shopId, 'shopId');
  const actor = canonicalizeUuid(actorId, 'actorId');
  const rows = [
    ...(await db.resolutionCommandAttempts
      .where('[shopId+actorId+state]')
      .equals([shop, actor, 'PREPARED'])
      .toArray()),
    ...(await db.resolutionCommandAttempts
      .where('[shopId+actorId+state]')
      .equals([shop, actor, 'SUBMITTED'])
      .toArray()),
  ];
  return rows
    .filter((row) => subjectKey === undefined || row.subjectKey === subjectKey)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Sign-out inspection: PREPARED is discardable, SUBMITTED is unresolved, faults need attention. */
export async function inspectResolutionAttemptsForActor(
  db: ShopLocalDatabase,
  rawActorId: string,
): Promise<{ readonly prepared: number; readonly unresolved: number; readonly faulted: number }> {
  const actorId = canonicalizeUuid(rawActorId, 'actorId');
  const rows = await db.resolutionCommandAttempts
    .filter((row) => row.actorId === actorId)
    .toArray();
  return {
    prepared: rows.filter((row) => row.state === 'PREPARED').length,
    unresolved: rows.filter((row) => row.state === 'SUBMITTED').length,
    faulted: rows.filter((row) => row.journalIntegrityFaults.length > 0).length,
  };
}

// ---------------------------------------------------------------------------------------------
// Send orchestration
// ---------------------------------------------------------------------------------------------

/**
 * A frozen-envelope transport (design §11.5). It runs its preconditions synchronously and calls
 * the network immediately; throwing synchronously proves the request never left the client.
 */
export type FrozenTransport = (envelope: Readonly<Record<string, unknown>>) => {
  readonly result: Promise<RawTransportResult>;
};

export async function runResolutionSend(
  db: ShopLocalDatabase,
  key: ResolutionAttemptKey,
  transport: FrozenTransport,
  now: () => number = Date.now,
): Promise<ResolutionCommandAttemptRecord | undefined> {
  const { sendToken, envelope } = await beginResolutionSend(db, key, now());
  let started: { readonly result: Promise<RawTransportResult> };
  try {
    // No await between beginResolutionSend resolving and the submission call (R4-N3).
    started = transport(envelope);
  } catch {
    await releaseResolutionSendLease(db, key, sendToken, now());
    return getResolutionAttempt(db, key);
  }
  let raw: RawTransportResult;
  try {
    raw = await started.result;
  } catch {
    raw = { kind: 'network_error' };
  }
  const operationId = String(envelope.operationId);
  await recordResolutionSendResult(
    db,
    key,
    sendToken,
    classifyResolutionOutcome(raw, operationId),
    now(),
  );
  return getResolutionAttempt(db, key);
}

// ---------------------------------------------------------------------------------------------
// Presentation derivation (§8.5.4, R4-01) — pure, from the persisted row only
// ---------------------------------------------------------------------------------------------

export type AttemptPresentationKey =
  | 'prepared'
  | 'cancelled'
  | 'sending'
  | 'sending_elsewhere'
  | 'accepted'
  | 'rejected'
  | 'needs_attention'
  | 'conflict'
  | 'db_rejected'
  | 'retryable_conflict'
  | 'refused_after_uncertain_send'
  | 'ambiguous';

export interface AttemptPresentation {
  readonly key: AttemptPresentationKey;
  /** Journal integrity alarm; `key` is then the first recorded result, without certainty wording. */
  readonly alarm: boolean;
  readonly resultCode: string | null;
  readonly earlierSendMayHaveSaved: boolean;
  readonly sessionCause: boolean;
  readonly mayResend: boolean;
}

export function deriveAttemptPresentation(
  row: ResolutionCommandAttemptRecord,
  nowMs: number,
  thisTabToken: string | null = null,
): AttemptPresentation {
  const alarm = row.journalIntegrityFaults.length > 0 || row.journalIntegrityFaultOverflow > 0;
  const base = {
    alarm,
    resultCode: row.resultCode,
    earlierSendMayHaveSaved: false,
    sessionCause: false,
  };
  if (row.state === 'CANCELLED_NEVER_SENT') return { ...base, key: 'cancelled', mayResend: false };
  if (row.state === 'PREPARED') return { ...base, key: 'prepared', mayResend: true };
  if (row.state === 'TERMINAL') {
    const key: AttemptPresentationKey =
      row.terminalOutcome === 'ACCEPTED'
        ? 'accepted'
        : row.terminalOutcome === 'NEEDS_ATTENTION'
          ? 'needs_attention'
          : row.terminalOutcome === 'CONFLICT'
            ? 'conflict'
            : row.terminalOutcome === 'DB_REJECTED'
              ? 'db_rejected'
              : 'rejected';
    return { ...base, key, mayResend: false };
  }
  const token = currentToken(row);
  const current = row.sends.find((entry) => entry.sendNo === row.sendCount);
  if (
    current &&
    current.evidence === null &&
    row.leaseOwnerToken === token &&
    !leaseFree(row, nowMs)
  )
    return {
      ...base,
      key: thisTabToken === token ? 'sending' : 'sending_elsewhere',
      mayResend: false,
    };
  const bound = row.lastSignal !== null && row.lastSignalToken === token;
  const earlierSendMayHaveSaved =
    row.sends.filter((entry) => entry.sendNo !== row.sendCount && entry.possiblyCommitted).length >
    0;
  if (bound && current?.evidence === 'D' && row.lastSignal === 'concurrent_state_changed')
    return { ...base, key: 'retryable_conflict', earlierSendMayHaveSaved, mayResend: true };
  if (bound && current?.evidence === 'C' && row.lastSignal === 'refused_after_uncertain_send')
    return {
      ...base,
      key: 'refused_after_uncertain_send',
      earlierSendMayHaveSaved: true,
      mayResend: true,
    };
  return {
    ...base,
    key: 'ambiguous',
    sessionCause: bound && row.lastSignal === 'session_expired',
    mayResend: true,
  };
}
