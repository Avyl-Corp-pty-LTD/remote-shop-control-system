import { canonicalizeUuid } from '@avyl/sync';
import type {
  InventoryAttemptRecoveryRecord,
  InventoryOperationAttemptRecord,
  ShopLocalDatabase,
} from './database';
import { authContextSchema, liveAuthIdentityMatches } from './auth-context';
import { classifyLocalStorageError, StorageUnavailableError } from './storage-errors';

export type InventoryAttemptState = InventoryOperationAttemptRecord['state'];

export class InventoryAttemptRefusedError extends Error {
  readonly code = 'INVENTORY_ATTEMPT_REFUSED';
  readonly reason: InventoryAttemptRefusalReason;
  constructor(reason: InventoryAttemptRefusalReason) {
    super(`Inventory attempt refused: ${reason}.`);
    this.name = 'InventoryAttemptRefusedError';
    this.reason = reason;
  }
}

export type InventoryAttemptRefusalReason =
  | 'not_signed_in'
  | 'device_not_enrolled'
  | 'sequence_exhausted'
  | 'attempt_missing'
  | 'not_prepared'
  | 'not_submitted'
  | 'attempt_conflict'
  | 'not_permitted';

/** Key for an actor-scoped attempt. Another actor's attempt is never addressed by this key. */
export interface InventoryAttemptKey {
  readonly shopId: string;
  readonly actorId: string;
  readonly attemptId: string;
}

export interface PrepareInventoryAttemptInput extends InventoryAttemptKey {
  readonly deviceId: string;
  readonly membershipId: string;
  readonly shopSessionId: string;
  readonly operationType: InventoryOperationAttemptRecord['operationType'];
  readonly payloadVersion: 1 | 2;
  /** Semantic payload only. Identity, sequence, session and provenance are frozen by this engine. */
  readonly payload: Record<string, unknown>;
  readonly createdAt?: string;
}

export type PrepareInventoryAttemptResult =
  | { readonly kind: 'prepared'; readonly attempt: InventoryOperationAttemptRecord }
  | { readonly kind: 'existing'; readonly attempt: InventoryOperationAttemptRecord };

function keyOf(input: InventoryAttemptKey): [string, string, string] {
  return [input.shopId, input.actorId, input.attemptId];
}

function canonicalKey(input: InventoryAttemptKey): InventoryAttemptKey {
  return {
    shopId: canonicalizeUuid(input.shopId, 'shopId'),
    actorId: canonicalizeUuid(input.actorId, 'actorId'),
    attemptId: canonicalizeUuid(input.attemptId, 'attemptId'),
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

function sameSemanticPayload(
  attempt: InventoryOperationAttemptRecord,
  input: PrepareInventoryAttemptInput,
): boolean {
  return (
    attempt.operationType === input.operationType &&
    attempt.payloadVersion === input.payloadVersion &&
    attempt.membershipId === input.membershipId &&
    attempt.shopSessionId === input.shopSessionId &&
    attempt.deviceId === input.deviceId &&
    JSON.stringify(attempt.envelope.payload) === JSON.stringify(input.payload)
  );
}

/**
 * Creates the durable PREPARED attempt before any network activity. One Dexie read-write transaction
 * re-checks the signed-in actor, allocates the device-wide sequence (shared with the outbox), and writes the
 * attempt plus its Owner recovery index entry. A repeated attemptId with the same frozen payload returns the
 * stored attempt; a different payload under the same identity is a conflict, never an overwrite.
 */
export async function prepareInventoryAttempt(
  db: ShopLocalDatabase,
  rawInput: PrepareInventoryAttemptInput,
): Promise<PrepareInventoryAttemptResult> {
  const key = canonicalKey(rawInput);
  const input = {
    ...rawInput,
    ...key,
    deviceId: canonicalizeUuid(rawInput.deviceId, 'deviceId'),
    membershipId: canonicalizeUuid(rawInput.membershipId, 'membershipId'),
    shopSessionId: canonicalizeUuid(rawInput.shopSessionId, 'shopSessionId'),
  };
  return guarded(() =>
    db.transaction(
      'rw',
      [
        db.inventoryOperationAttempts,
        db.inventoryAttemptRecoveryIndex,
        db.deviceStates,
        db.syncMetadata,
        db.authContexts,
      ],
      async () => {
        const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
        if (
          !auth.success ||
          auth.data.status !== 'authenticated' ||
          auth.data.userId !== input.actorId ||
          !liveAuthIdentityMatches(input.actorId)
        )
          throw new InventoryAttemptRefusedError('not_signed_in');
        const existing = await db.inventoryOperationAttempts.get(keyOf(input));
        if (existing) {
          if (!sameSemanticPayload(existing, input))
            throw new InventoryAttemptRefusedError('attempt_conflict');
          return { kind: 'existing' as const, attempt: existing };
        }
        const stateId = `${input.shopId}:${input.deviceId}`;
        const deviceState = await db.deviceStates.get(stateId);
        if (!deviceState) throw new InventoryAttemptRefusedError('device_not_enrolled');
        if (
          !Number.isSafeInteger(deviceState.nextLocalSequence) ||
          deviceState.nextLocalSequence < 1 ||
          deviceState.nextLocalSequence >= Number.MAX_SAFE_INTEGER
        )
          throw new InventoryAttemptRefusedError('sequence_exhausted');
        const localSequence = deviceState.nextLocalSequence;
        const operationId = crypto.randomUUID();
        const createdAt = input.createdAt ?? new Date().toISOString();
        const envelope: Record<string, unknown> = {
          envelopeVersion: 1,
          operationId,
          operationType: input.operationType,
          payloadVersion: input.payloadVersion,
          shopId: input.shopId,
          actorId: input.actorId,
          actorMembershipId: input.membershipId,
          deviceId: input.deviceId,
          localSequence,
          shopSessionId: input.shopSessionId,
          clientCreatedAt: createdAt,
          timezone: 'Africa/Johannesburg',
          dependencyIds: [],
          payload: input.payload,
        };
        const attempt: InventoryOperationAttemptRecord = {
          shopId: input.shopId,
          actorId: input.actorId,
          attemptId: input.attemptId,
          operationId,
          operationType: input.operationType,
          payloadVersion: input.payloadVersion,
          deviceId: input.deviceId,
          localSequence,
          shopSessionId: input.shopSessionId,
          membershipId: input.membershipId,
          envelope,
          state: 'PREPARED',
          terminalOutcome: null,
          resultCode: null,
          createdAt,
          submittedAt: null,
          closedAt: null,
        };
        // The device sequence is consumed by this commit and is never reused, even if the attempt is cancelled.
        await db.deviceStates.update(stateId, { nextLocalSequence: localSequence + 1 });
        await db.syncMetadata.put({
          id: `local_sequence:${input.shopId}:${input.deviceId}`,
          shopId: input.shopId,
          updatedAt: createdAt,
          value: localSequence,
        });
        await db.inventoryOperationAttempts.add(attempt);
        await db.inventoryAttemptRecoveryIndex.add(recoveryFor(attempt, 'open', null));
        return { kind: 'prepared' as const, attempt };
      },
    ),
  );
}

function recoveryFor(
  attempt: InventoryOperationAttemptRecord,
  ownerState: InventoryAttemptRecoveryRecord['ownerState'],
  safeStatusCode: string | null,
): InventoryAttemptRecoveryRecord {
  return {
    shopId: attempt.shopId,
    attemptId: attempt.attemptId,
    operationId: attempt.operationId,
    operationType: attempt.operationType,
    originActorId: attempt.actorId,
    deviceId: attempt.deviceId,
    state: attempt.state,
    ownerState,
    createdAt: attempt.createdAt,
    submittedAt: attempt.submittedAt,
    safeStatusCode,
  };
}

/** Actor-scoped read. Another actor's attempt is unreachable through this key. */
export async function getInventoryAttempt(
  db: ShopLocalDatabase,
  rawKey: InventoryAttemptKey,
): Promise<InventoryOperationAttemptRecord | undefined> {
  return db.inventoryOperationAttempts.get(keyOf(canonicalKey(rawKey)));
}

/**
 * The last local write before the first irreversible send. Re-reads the attempt inside its own transaction:
 * only PREPARED may move to SUBMITTED, so a concurrent never-sent closure in another tab wins or loses
 * exactly once. If this throws, the caller must not send.
 */
export async function markInventoryAttemptSubmitted(
  db: ShopLocalDatabase,
  rawKey: InventoryAttemptKey,
): Promise<InventoryOperationAttemptRecord> {
  const key = canonicalKey(rawKey);
  return guarded(() =>
    db.transaction(
      'rw',
      [db.inventoryOperationAttempts, db.inventoryAttemptRecoveryIndex],
      async () => {
        const row = await db.inventoryOperationAttempts.get(keyOf(key));
        if (!row) throw new InventoryAttemptRefusedError('attempt_missing');
        if (row.state !== 'PREPARED') throw new InventoryAttemptRefusedError('not_prepared');
        const submittedAt = new Date().toISOString();
        const submitted: InventoryOperationAttemptRecord = {
          ...row,
          state: 'SUBMITTED',
          submittedAt,
        };
        await db.inventoryOperationAttempts.put(submitted);
        await db.inventoryAttemptRecoveryIndex.put(recoveryFor(submitted, 'open', null));
        return submitted;
      },
    ),
  );
}

/** A canonical committed or refused result: the attempt becomes terminal and its recovery entry closes. */
export async function recordInventoryAttemptTerminal(
  db: ShopLocalDatabase,
  rawKey: InventoryAttemptKey,
  outcome: NonNullable<InventoryOperationAttemptRecord['terminalOutcome']>,
  resultCode: string,
): Promise<void> {
  const key = canonicalKey(rawKey);
  await guarded(() =>
    db.transaction(
      'rw',
      [db.inventoryOperationAttempts, db.inventoryAttemptRecoveryIndex],
      async () => {
        const row = await db.inventoryOperationAttempts.get(keyOf(key));
        if (!row) throw new InventoryAttemptRefusedError('attempt_missing');
        if (row.state !== 'SUBMITTED') throw new InventoryAttemptRefusedError('not_submitted');
        const closedAt = new Date().toISOString();
        const terminal: InventoryOperationAttemptRecord = {
          ...row,
          state: 'TERMINAL',
          terminalOutcome: outcome,
          resultCode,
          closedAt,
        };
        await db.inventoryOperationAttempts.put(terminal);
        await db.inventoryAttemptRecoveryIndex.put(recoveryFor(terminal, 'closed', resultCode));
      },
    ),
  );
}

/**
 * Outcome genuinely unknown (lost response, transient or uncertain failure): the attempt stays SUBMITTED with
 * the same identity and remains Owner-visible. Nothing is closed and no replacement identity is minted.
 */
export async function recordInventoryAttemptUnresolved(
  db: ShopLocalDatabase,
  rawKey: InventoryAttemptKey,
  statusCode: string,
): Promise<void> {
  const key = canonicalKey(rawKey);
  await guarded(() =>
    db.transaction(
      'rw',
      [db.inventoryOperationAttempts, db.inventoryAttemptRecoveryIndex],
      async () => {
        const row = await db.inventoryOperationAttempts.get(keyOf(key));
        if (!row) throw new InventoryAttemptRefusedError('attempt_missing');
        if (row.state !== 'SUBMITTED') throw new InventoryAttemptRefusedError('not_submitted');
        await db.inventoryAttemptRecoveryIndex.put(recoveryFor(row, 'open', statusCode));
      },
    ),
  );
}

/**
 * Proved never-sent closure. One read-write transaction re-reads the attempt as PREPARED, cancels it, closes
 * its Owner recovery entry, and keeps its sequence consumed. A SUBMITTED or terminal attempt is refused.
 * `closedByOwner` is true when a same-shop Owner (checked by the caller against the current membership)
 * closes another actor's attempt; the original actor may discard only their own.
 */
export async function closeNeverSentInventoryAttempt(
  db: ShopLocalDatabase,
  rawKey: InventoryAttemptKey,
  closer: { readonly userId: string; readonly isSameShopOwner: boolean },
): Promise<void> {
  const key = canonicalKey(rawKey);
  const closerId = canonicalizeUuid(closer.userId, 'closerId');
  await guarded(() =>
    db.transaction(
      'rw',
      [db.inventoryOperationAttempts, db.inventoryAttemptRecoveryIndex],
      async () => {
        const row = await db.inventoryOperationAttempts.get(keyOf(key));
        if (!row) throw new InventoryAttemptRefusedError('attempt_missing');
        if (closerId !== row.actorId && !closer.isSameShopOwner)
          throw new InventoryAttemptRefusedError('not_permitted');
        if (row.state !== 'PREPARED') throw new InventoryAttemptRefusedError('not_prepared');
        const closedAt = new Date().toISOString();
        const cancelled: InventoryOperationAttemptRecord = {
          ...row,
          state: 'CANCELLED_NEVER_SENT',
          resultCode: 'never_sent_cancelled',
          closedAt,
        };
        await db.inventoryOperationAttempts.put(cancelled);
        await db.inventoryAttemptRecoveryIndex.put(
          recoveryFor(cancelled, 'closed', 'never_sent_cancelled'),
        );
      },
    ),
  );
}

/** Owner discovery: safe identifiers and state only; the envelope and payload are never returned. */
export async function listOpenInventoryAttemptRecovery(
  db: ShopLocalDatabase,
  rawShopId: string,
): Promise<InventoryAttemptRecoveryRecord[]> {
  const shopId = canonicalizeUuid(rawShopId, 'shopId');
  const rows = await db.inventoryAttemptRecoveryIndex
    .where('[shopId+ownerState]')
    .equals([shopId, 'open'])
    .toArray();
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Sign-out inspection for the actor's own attempts: PREPARED may be discarded, SUBMITTED is unresolved. */
export async function inspectInventoryAttemptsForSignOut(
  db: ShopLocalDatabase,
  rawShopId: string,
  rawActorId: string,
): Promise<{ readonly prepared: number; readonly unresolved: number }> {
  const shopId = canonicalizeUuid(rawShopId, 'shopId');
  const actorId = canonicalizeUuid(rawActorId, 'actorId');
  const rows = await db.inventoryOperationAttempts
    .where('[shopId+actorId+state]')
    .equals([shopId, actorId, 'PREPARED'])
    .count();
  const submitted = await db.inventoryOperationAttempts
    .where('[shopId+actorId+state]')
    .equals([shopId, actorId, 'SUBMITTED'])
    .count();
  return { prepared: rows, unresolved: submitted };
}

/** Sign-out inspection by actor (the inspection has no shop context): PREPARED is discardable, SUBMITTED is unresolved. */
export async function inspectInventoryAttemptsForActor(
  db: ShopLocalDatabase,
  rawActorId: string,
): Promise<{ readonly prepared: number; readonly unresolved: number }> {
  const actorId = canonicalizeUuid(rawActorId, 'actorId');
  const rows = await db.inventoryOperationAttempts
    .filter((row) => row.actorId === actorId)
    .toArray();
  return {
    prepared: rows.filter((row) => row.state === 'PREPARED').length,
    unresolved: rows.filter((row) => row.state === 'SUBMITTED').length,
  };
}

export type InventoryTransportOutcome =
  | {
      readonly kind: 'canonical';
      readonly outcome: 'ACCEPTED' | 'REJECTED' | 'NEEDS_ATTENTION';
      readonly code: string;
    }
  | { readonly kind: 'no_commit'; readonly code: string }
  | { readonly kind: 'unknown'; readonly code: string };

/**
 * Runs one online inventory operation: PREPARED, then SUBMITTED (no send if that write fails), then the
 * transport, then the classified terminal or unresolved state. The identity is never regenerated.
 */
export async function runInventoryAttempt(
  db: ShopLocalDatabase,
  input: PrepareInventoryAttemptInput,
  transport: (envelope: Record<string, unknown>) => Promise<InventoryTransportOutcome>,
): Promise<InventoryOperationAttemptRecord> {
  const { attempt } = await prepareInventoryAttempt(db, input);
  const key = { shopId: attempt.shopId, actorId: attempt.actorId, attemptId: attempt.attemptId };
  const submitted = await markInventoryAttemptSubmitted(db, key);
  let outcome: InventoryTransportOutcome;
  try {
    outcome = await transport(submitted.envelope);
  } catch {
    outcome = { kind: 'unknown', code: 'transport_outcome_unknown' };
  }
  if (outcome.kind === 'canonical') {
    await recordInventoryAttemptTerminal(db, key, outcome.outcome, outcome.code);
  } else if (outcome.kind === 'no_commit') {
    await recordInventoryAttemptTerminal(db, key, 'NOT_RECORDED', outcome.code);
  } else {
    await recordInventoryAttemptUnresolved(db, key, outcome.code);
  }
  return (await getInventoryAttempt(db, key)) ?? submitted;
}

/**
 * The actor discards their own never-sent stock entries at sign-out. Each entry is closed by the same atomic
 * never-sent closure used everywhere else (PREPARED re-read inside the transaction; sequence stays consumed).
 * SUBMITTED entries are never touched here.
 */
export async function discardActorPreparedInventoryAttempts(
  db: ShopLocalDatabase,
  rawActorId: string,
): Promise<number> {
  const actorId = canonicalizeUuid(rawActorId, 'actorId');
  const rows = await db.inventoryOperationAttempts
    .filter((row) => row.actorId === actorId && row.state === 'PREPARED')
    .toArray();
  let closed = 0;
  for (const row of rows) {
    try {
      await closeNeverSentInventoryAttempt(
        db,
        { shopId: row.shopId, actorId: row.actorId, attemptId: row.attemptId },
        { userId: actorId, isSameShopOwner: false },
      );
      closed += 1;
    } catch (error) {
      // A row that stopped being PREPARED in the meantime is left as it is; any other failure is surfaced.
      if (!(error instanceof InventoryAttemptRefusedError) || error.reason !== 'not_prepared')
        throw error;
    }
  }
  return closed;
}
