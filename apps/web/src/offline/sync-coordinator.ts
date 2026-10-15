import { canonicalizeUuid } from '@avyl/sync';
import type { OutboxRecord } from '@avyl/sync';
import { membershipProvenanceMode } from '@avyl/sync-contracts';
import { readHistoricalMembershipIds } from '../data/local/historical-memberships';
import {
  claimDeviceLaneHead,
  classifyLocalRecovery,
  getDeviceLaneRows,
  persistResult,
  persistTransportFailure,
  recoverExpiredLeases,
  releaseLease,
  setAwaitingDependencies,
  StaleLeaseWriteError,
} from '../data/local/outbox-repository';
import type { ShopLocalDatabase } from '../data/local/database';
import type {
  OperationTransport,
  TransportAuthorization,
} from '../data/remote/operation-transport';
import { retryDelayMs } from '@avyl/sync';
import { selectLaneHead } from '@avyl/sync';
import {
  getBrowserCapabilities,
  isAppUpdateActivationPending,
  publishCoordinationEvent,
} from './browser-coordination';

const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_MAX_OPERATIONS = 20;
export const SYNC_AUTH_LOOKUP_TIMEOUT_MS = 5_000;

export type SyncBlockReason =
  | 'empty'
  | 'blocked_other_actor'
  | 'leased'
  | 'retry_wait'
  | 'local_attention'
  | 'unsupported'
  | 'actor_mismatch'
  | 'awaiting_dependencies'
  | 'max_operations'
  | 'superseded'
  | 'coordinated_elsewhere'
  | 'unsupported_browser'
  | 'app_update_required'
  | 'auth_unavailable'
  | 'auth_reverification_required'
  | 'attempt_superseded';

export interface SyncPassResult {
  readonly processed: number;
  readonly blockReason: SyncBlockReason;
  readonly blockedSequence?: number;
}

export interface SyncCoordinatorOptions {
  readonly db: ShopLocalDatabase;
  readonly transport: OperationTransport;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly leaseMs?: number;
  readonly maxOperationsPerPass?: number;
  readonly ownerId?: string;
  readonly isCurrent?: () => Promise<boolean> | boolean;
  readonly revokedActorDrain?: boolean;
  readonly expectedAuthGeneration?: number;
}

function errorClassCode(value: string): string {
  return /^[a-z][a-z0-9_]{0,63}$/u.test(value) ? value : 'transport_error';
}

export async function syncShopActorOnce(
  options: Omit<SyncCoordinatorOptions, 'maxOperationsPerPass'> & {
    readonly maxOperationsPerPass?: 1;
  },
  scope: {
    readonly shopId: string;
    readonly actorId: string;
    readonly deviceId: string;
    readonly membershipId?: string;
    readonly membershipIds?: readonly string[];
  },
): Promise<SyncPassResult> {
  return syncUntilBlocked(options, scope);
}

let inFlightSyncPasses = 0;

function publishSyncActivity(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('avyl:sync-activity-changed'));
}

export function isSyncPassInFlight(): boolean {
  return inFlightSyncPasses > 0;
}

/** A bounded explicit sync pass. It never starts itself or depends on online hints. */
export async function syncUntilBlocked(
  options: SyncCoordinatorOptions,
  scope: {
    readonly shopId: string;
    readonly actorId: string;
    readonly deviceId: string;
    readonly membershipId?: string;
    readonly membershipIds?: readonly string[];
  },
): Promise<SyncPassResult> {
  if (options.db.outdated) return { processed: 0, blockReason: 'app_update_required' };
  const capabilities = getBrowserCapabilities();
  if (!capabilities.workerOperationalSupported)
    return { processed: 0, blockReason: 'unsupported_browser' };
  if (isAppUpdateActivationPending()) return { processed: 0, blockReason: 'app_update_required' };
  inFlightSyncPasses++;
  publishSyncActivity();
  try {
    const result = await syncUntilBlockedWithDurableFences(options, scope);
    publishCoordinationEvent({
      event: 'SYNC_COMPLETED',
      shopId: scope.shopId,
      deviceId: scope.deviceId,
    });
    return result;
  } catch (error) {
    if (error instanceof StaleLeaseWriteError)
      return { processed: 0, blockReason: 'attempt_superseded' };
    throw error;
  } finally {
    inFlightSyncPasses--;
    publishSyncActivity();
  }
}

async function syncUntilBlockedWithDurableFences(
  options: SyncCoordinatorOptions,
  scope: {
    readonly shopId: string;
    readonly actorId: string;
    readonly deviceId: string;
    readonly membershipId?: string;
    readonly membershipIds?: readonly string[];
  },
): Promise<SyncPassResult> {
  const shopId = canonicalizeUuid(scope.shopId, 'shopId');
  const actorId = canonicalizeUuid(scope.actorId, 'actorId');
  const deviceId = canonicalizeUuid(scope.deviceId, 'deviceId');
  const membershipId = scope.membershipId
    ? canonicalizeUuid(scope.membershipId, 'membershipId')
    : undefined;
  const membershipIds = scope.membershipIds?.map((value) =>
    canonicalizeUuid(value, 'membershipId'),
  );
  const now = options.now ?? Date.now;
  const maxOperations = options.maxOperationsPerPass ?? DEFAULT_MAX_OPERATIONS;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  if (!Number.isSafeInteger(maxOperations) || maxOperations < 1)
    throw new RangeError('maxOperationsPerPass must be a positive integer.');
  let authorization: TransportAuthorization | null;
  try {
    authorization = await withLogicalTimeout(
      options.transport.resolveAuthorization(),
      SYNC_AUTH_LOOKUP_TIMEOUT_MS,
    );
  } catch {
    return { processed: 0, blockReason: 'auth_unavailable' };
  }
  const authenticatedActorMatches = (() => {
    if (!authorization?.actorId) return false;
    try {
      return canonicalizeUuid(authorization.actorId, 'authenticatedActor') === actorId;
    } catch {
      return false;
    }
  })();
  if (!authorization || !authenticatedActorMatches)
    return { processed: 0, blockReason: 'actor_mismatch' };
  if (options.isCurrent && !(await options.isCurrent()))
    return { processed: 0, blockReason: 'superseded' };

  await recoverExpiredLeases(options.db, new Date(now()).toISOString());
  let processed = 0;
  const ownerId = options.ownerId ?? crypto.randomUUID();
  while (processed < maxOperations) {
    if (options.isCurrent && !(await options.isCurrent()))
      return { processed, blockReason: 'superseded' };
    const nowMs = now();
    const lane = await getDeviceLaneRows(options.db, shopId, deviceId);
    const decision = selectLaneHead(lane, actorId, nowMs);
    if (decision.kind === 'empty' || decision.kind === 'terminal')
      return { processed, blockReason: 'empty' };
    if (decision.kind !== 'dispatch')
      return {
        processed,
        blockReason:
          decision.kind === 'blocked_other_actor' ? 'blocked_other_actor' : decision.kind,
        ...('localSequence' in decision ? { blockedSequence: decision.localSequence } : {}),
      };

    const claim = await claimDeviceLaneHead(
      options.db,
      shopId,
      actorId,
      deviceId,
      ownerId,
      new Date(nowMs).toISOString(),
      leaseMs,
      {
        ...(options.expectedAuthGeneration === undefined
          ? {}
          : { expectedGeneration: options.expectedAuthGeneration }),
        ...(membershipId ? { membershipId } : {}),
        ...(membershipIds ? { membershipIds } : {}),
        ...(options.revokedActorDrain === undefined
          ? {}
          : { revokedActorDrain: options.revokedActorDrain }),
      },
    );
    if (claim.kind !== 'claimed') {
      const reason = claim.kind === 'empty' ? 'empty' : claim.kind;
      return {
        processed,
        blockReason: reason,
        ...('localSequence' in claim ? { blockedSequence: claim.localSequence } : {}),
      };
    }

    const operation = claim.operation;
    if (options.isCurrent && !(await options.isCurrent())) {
      await releaseLease(
        options.db,
        shopId,
        operation.operationId,
        ownerId,
        operation.attemptCount,
      );
      return { processed, blockReason: 'superseded', blockedSequence: operation.localSequence };
    }
    // Sprint 11.3: an operation whose type enforces membership provenance on the
    // server (Expense v2) may carry a verified HISTORICAL membership of this same
    // actor. It is submitted unchanged in preservation mode and the server never
    // executes it under the replacement membership. Every other operation (Sale
    // included, deferred D-1) keeps the client fence below.
    const preservation =
      Boolean(membershipId) &&
      operation.actorMembershipId !== membershipId &&
      !options.revokedActorDrain &&
      operation.actorMembershipId !== undefined &&
      membershipProvenanceMode(operation.operationType, operation.payloadVersion) === 'required' &&
      (await readHistoricalMembershipIds(options.db, shopId, actorId)).includes(
        operation.actorMembershipId,
      );
    if (
      (membershipId && operation.actorMembershipId !== membershipId && !preservation) ||
      (options.revokedActorDrain &&
        membershipIds &&
        (!operation.actorMembershipId || !membershipIds.includes(operation.actorMembershipId)))
    ) {
      await classifyLocalRecovery(
        options.db,
        shopId,
        operation.operationId,
        ownerId,
        operation.attemptCount,
        operation.actorMembershipId
          ? 'membership_provenance_unavailable'
          : 'legacy_membership_provenance_missing',
      );
      processed++;
      continue;
    }
    const sendResult = await options.transport.submit(operation, authorization);
    if (options.isCurrent && !(await options.isCurrent())) {
      await releaseLease(
        options.db,
        shopId,
        operation.operationId,
        ownerId,
        operation.attemptCount,
      );
      return { processed, blockReason: 'superseded', blockedSequence: operation.localSequence };
    }
    if (sendResult.kind === 'blocked_actor') {
      // Actor mismatch is scoped to this invocation. Keep the original row
      // immediately re-evaluable when its owner authenticates again.
      await releaseLease(
        options.db,
        shopId,
        operation.operationId,
        ownerId,
        operation.attemptCount,
      );
      return { processed, blockReason: 'actor_mismatch', blockedSequence: operation.localSequence };
    }
    if (sendResult.kind === 'unsupported') {
      await persistTransportFailure(
        options.db,
        shopId,
        operation.operationId,
        ownerId,
        operation.attemptCount,
        {
          retryAt: null,
          failureClass: 'local_attention',
          messageCode: 'unsupported_operation',
          retryable: false,
        },
      );
      return {
        processed,
        blockReason: 'local_attention',
        blockedSequence: operation.localSequence,
      };
    }
    if (sendResult.kind === 'failure') {
      if (sendResult.messageCode === 'local_sequence_conflict') {
        const classified = await classifyLocalRecovery(
          options.db,
          shopId,
          operation.operationId,
          ownerId,
          operation.attemptCount,
          'local_sequence_conflict',
        );
        if (!classified) return { processed, blockReason: 'attempt_superseded' };
        processed++;
        continue;
      }
      if (
        (options.revokedActorDrain || preservation) &&
        sendResult.failureClass === 'authorization'
      ) {
        await classifyLocalRecovery(
          options.db,
          shopId,
          operation.operationId,
          ownerId,
          operation.attemptCount,
          'revoked_preservation_unavailable',
        );
        processed++;
        continue;
      }
      const retryable =
        sendResult.retryable ||
        ['auth', 'authorization', 'protocol'].includes(sendResult.failureClass);
      const retryAt = retryable
        ? new Date(
            now() +
              retryDelayMs(
                operation.attemptCount,
                (options.random ?? Math.random)(),
                sendResult.retryAfterMs,
                sendResult.failureClass,
              ),
          ).toISOString()
        : null;
      await persistTransportFailure(
        options.db,
        shopId,
        operation.operationId,
        ownerId,
        operation.attemptCount,
        {
          retryAt,
          failureClass: sendResult.failureClass,
          messageCode: errorClassCode(sendResult.messageCode),
          retryable,
        },
      );
      return {
        processed,
        blockReason:
          sendResult.failureClass === 'auth'
            ? 'auth_reverification_required'
            : retryable
              ? 'retry_wait'
              : 'local_attention',
        blockedSequence: operation.localSequence,
      };
    }

    const outcome = sendResult.outcome;
    if (outcome.kind === 'conflict') {
      const classified = await classifyLocalRecovery(
        options.db,
        shopId,
        operation.operationId,
        ownerId,
        operation.attemptCount,
        'operation_id_conflict',
      );
      if (!classified) return { processed, blockReason: 'attempt_superseded' };
      processed++;
      continue;
    }
    if (outcome.state === 'awaiting_dependencies') {
      await setAwaitingDependencies(
        options.db,
        shopId,
        operation.operationId,
        ownerId,
        operation.attemptCount,
      );
      return {
        processed,
        blockReason: 'awaiting_dependencies',
        blockedSequence: operation.localSequence,
      };
    }
    if (options.isCurrent && !(await options.isCurrent())) {
      await releaseLease(
        options.db,
        shopId,
        operation.operationId,
        ownerId,
        operation.attemptCount,
      );
      return { processed, blockReason: 'superseded', blockedSequence: operation.localSequence };
    }
    await persistResult(options.db, shopId, actorId, operation.operationId, outcome, {
      leaseOwner: ownerId,
      attemptCount: operation.attemptCount,
    });
    processed++;
  }
  return { processed, blockReason: 'max_operations' };
}

function withLogicalTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('auth_lookup_timeout')), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

/** Bounded preservation/replay for the authenticated revoked actor's own device lane. */
export async function revokedActorDrain(
  options: SyncCoordinatorOptions,
  scope: {
    readonly shopId: string;
    readonly actorId: string;
    readonly deviceId: string;
    readonly membershipId?: string;
    readonly membershipIds?: readonly string[];
  },
): Promise<SyncPassResult> {
  return syncUntilBlocked(
    {
      ...options,
      revokedActorDrain: true,
      maxOperationsPerPass: options.maxOperationsPerPass ?? 20,
    },
    scope,
  );
}

export function immutableEnvelope(operation: OutboxRecord) {
  return {
    envelopeVersion: operation.envelopeVersion,
    operationId: operation.operationId,
    operationType: operation.operationType,
    payloadVersion: operation.payloadVersion,
    shopId: operation.shopId,
    actorId: operation.actorId,
    deviceId: operation.deviceId,
    localSequence: operation.localSequence,
    shopSessionId: operation.shopSessionId,
    clientCreatedAt: operation.clientCreatedAt,
    timezone: operation.timezone,
    dependencyIds: operation.dependencyIds,
    payload: operation.payload,
    ...(operation.actorMembershipId ? { actorMembershipId: operation.actorMembershipId } : {}),
    ...(operation.clientAppVersion === undefined
      ? {}
      : { clientAppVersion: operation.clientAppVersion }),
  };
}
