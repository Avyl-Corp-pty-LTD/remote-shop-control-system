import { canonicalJsonText } from '@avyl/sync-contracts';
import {
  buildDeviceProjection,
  canonicalizeUuid,
  deriveCashDelta,
  DuplicateProjectionOperationError,
  MissingProjectionReferenceError,
  physicalProductIds,
  projectionProductReferenceIds,
  PROJECTION_SCOPE_LIMITS,
  selectProjectionRelevantOperations,
} from '@avyl/sync';
import type {
  CashProjection,
  DeviceSettlement,
  InventoryProjection,
  ProductKindReference,
  ProjectionOperation,
} from '@avyl/sync';
import type { ShopLocalDatabase } from '../data/local/database';
import { getSnapshot, putSnapshot } from '../data/local/outbox-repository';
import { authContextSchema } from '../data/local/auth-context';
import { accountBindingSchema } from '../data/local/account-binding';
import {
  parseWorkerPullSnapshotByVersion,
  pullWorkerSnapshot,
  snapshotContractVersion,
  WORKER_PULL_AUTH_TIMEOUT_MS,
  WorkerPullError,
} from '../data/remote/sync-pull';
import type {
  WorkerPullAuthorization,
  WorkerPullSource,
  WorkerPullSnapshot,
} from '../data/remote/sync-pull';
import { toSanitizedProjectionInput } from './projection-input-repository';
import { publishCoordinationEvent } from './browser-coordination';
import {
  mergeWorkerResolutionObservations,
  readEffectiveObservations,
} from '../data/local/resolution-observation';

export class RefreshRebaseError extends Error {
  readonly code:
    | 'remote_read_failed'
    | 'request_timeout'
    | 'malformed_remote_data'
    | 'authorization_denied'
    | 'auth_unavailable'
    | 'snapshot_persist_failed'
    | 'local_state_changed'
    | 'stale_pull_attempt'
    | 'coordinated_elsewhere'
    | 'projection_scope_exceeded'
    | 'missing_projection_reference'
    | 'invalid_local_projection_state';
  readonly status: number | undefined;
  readonly remoteCode: string | undefined;
  constructor(
    code: RefreshRebaseError['code'],
    details: { status?: number; remoteCode?: string } = {},
  ) {
    super(code);
    this.name = 'RefreshRebaseError';
    this.code = code;
    this.status = details.status;
    this.remoteCode = details.remoteCode;
  }
}
export interface RefreshRebaseResult {
  readonly snapshot: WorkerPullSnapshot;
  readonly inventory: InventoryProjection;
  readonly cash: CashProjection;
  /** The settlement instances the builders consumed (design §8.3.1 C-9); Worker detail reads these. */
  readonly settlements: ReadonlyMap<string, DeviceSettlement>;
}
type LocalOutbox = Record<string, unknown>;
interface CapturedLocalSet {
  readonly operations: readonly ProjectionOperation[];
}
interface PullLease {
  readonly owner: string;
  readonly attempt: number;
  readonly expiresAt: string;
}
export interface PullCoordinationOptions {
  readonly now?: () => number;
  readonly leaseMs?: number;
  readonly owner?: string;
  /** Internal: the single re-pull after an observation changed the reference scope. */
  readonly observationScopeRetried?: boolean;
}
const OBSERVATION_SCOPE_RETRY = Symbol('observation-scope-retry');
export const WORKER_PULL_LEASE_MS = 35_000;

/** Remaining delay before a currently held shop pull can be reclaimed. */
export async function pullLeaseRemainingMs(
  db: ShopLocalDatabase,
  shopId: string,
  now: () => number = Date.now,
): Promise<number> {
  const lease = parsePullLease((await db.syncMetadata.get(`pull_lease:${shopId}`))?.value);
  return lease ? Math.max(0, Date.parse(lease.expiresAt) - now()) : 0;
}

function parsePullLease(value: unknown): PullLease | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.owner !== 'string' ||
    !Number.isSafeInteger(raw.attempt) ||
    typeof raw.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(raw.expiresAt))
  )
    return null;
  return { owner: raw.owner, attempt: raw.attempt as number, expiresAt: raw.expiresAt };
}

async function acquirePullLease(
  db: ShopLocalDatabase,
  shopId: string,
  options: PullCoordinationOptions,
  expectedIdentity?: { readonly userId: string; readonly generation: number },
): Promise<PullLease | null> {
  const now = options.now ?? Date.now;
  const leaseMs = options.leaseMs ?? WORKER_PULL_LEASE_MS;
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 25_000 || leaseMs >= 60_000)
    throw new RangeError('Worker pull lease must be between 25 and 59 seconds.');
  const owner = options.owner ?? crypto.randomUUID();
  const stores = expectedIdentity ? [db.syncMetadata, db.authContexts] : [db.syncMetadata];
  return db.transaction('rw', stores, async () => {
    if (expectedIdentity) {
      const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
      if (
        !auth.success ||
        auth.data.status !== 'authenticated' ||
        auth.data.logoutIntent !== 'none' ||
        auth.data.userId !== expectedIdentity.userId ||
        auth.data.generation !== expectedIdentity.generation
      )
        throw new RefreshRebaseError('authorization_denied');
    }
    const leaseId = `pull_lease:${shopId}`;
    const attemptId = `pull_attempt:${shopId}`;
    const currentRecord = await db.syncMetadata.get(leaseId);
    const current = parsePullLease(currentRecord?.value);
    const nowMs = now();
    if (current && Date.parse(current.expiresAt) > nowMs) return null;
    const priorAttempt = Number((await db.syncMetadata.get(attemptId))?.value ?? 0);
    const attempt = priorAttempt + 1;
    if (!Number.isSafeInteger(attempt) || attempt < 1)
      throw new RefreshRebaseError('snapshot_persist_failed');
    const next: PullLease = { owner, attempt, expiresAt: new Date(nowMs + leaseMs).toISOString() };
    const updatedAt = new Date(nowMs).toISOString();
    await db.syncMetadata.put({ id: attemptId, shopId, updatedAt, value: attempt });
    await db.syncMetadata.put({ id: leaseId, shopId, updatedAt, value: next });
    return next;
  });
}

function withLogicalTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      timeoutId = setTimeout(() => reject(new RefreshRebaseError('auth_unavailable')), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timeoutId));
}

async function releasePullLease(
  db: ShopLocalDatabase,
  shopId: string,
  lease: PullLease,
): Promise<void> {
  await db.transaction('rw', db.syncMetadata, async () => {
    const key = `pull_lease:${shopId}`;
    const current = parsePullLease((await db.syncMetadata.get(key))?.value);
    if (current?.owner === lease.owner && current.attempt === lease.attempt)
      await db.syncMetadata.delete(key);
  });
}

function operationId(row: LocalOutbox): string | null {
  try {
    return canonicalizeUuid(String(row.operationId), 'operationId');
  } catch {
    return null;
  }
}
function references(
  snapshot: WorkerPullSnapshot | null,
): Map<string, ProductKindReference['productKind']> {
  return new Map(
    (snapshot?.projectionProductReferences ?? []).map((item) => [item.productId, item.productKind]),
  );
}
function relevance(
  operations: readonly ProjectionOperation[],
  snapshot: WorkerPullSnapshot | null,
) {
  return selectProjectionRelevantOperations(operations, snapshot, references(snapshot));
}
function consistencyToken(selected: readonly ProjectionOperation[]): string {
  const ids = new Set(
    selected.flatMap((item) => {
      const id = item.safeInput?.operationId ?? operationId(item.envelope as LocalOutbox);
      return id ? [id] : [];
    }),
  );
  return canonicalJsonText({
    operations: selected
      .map((item) => ({
        safeInput: item.safeInput,
        businessOutcome: item.businessOutcome,
        observedPhysicalDomains: [...(item.observedPhysicalDomains ?? [])].sort(),
        resolutionObservation: item.safeInput?.resolutionObservation ?? null,
      }))
      .sort((a, b) =>
        String(a.safeInput?.operationId ?? '') < String(b.safeInput?.operationId ?? '') ? -1 : 1,
      ),
    resultIds: [...ids].sort(),
  });
}
async function capture(db: ShopLocalDatabase, shopId: string): Promise<CapturedLocalSet> {
  return db.transaction('r', db.outbox, db.operationResults, async () => {
    const results = await db.operationResults.where('shopId').equals(shopId).toArray();
    const resultById = new Map(results.map((result) => [result.operationId, result]));
    const operations: ProjectionOperation[] = [];
    let invalidRow = false;
    await db.outbox
      .where('shopId')
      .equals(shopId)
      .each((row) => {
        try {
          const id = operationId(row as unknown as LocalOutbox);
          if (!id) throw new RefreshRebaseError('invalid_local_projection_state');
          const descriptor = toSanitizedProjectionInput(
            row as unknown as LocalOutbox,
            resultById.get(id),
          );
          if (descriptor) operations.push(descriptor);
        } catch {
          invalidRow = true;
        }
      });
    if (invalidRow) throw new RefreshRebaseError('invalid_local_projection_state');
    return { operations };
  });
}
function boundedScope(local: CapturedLocalSet, prior: WorkerPullSnapshot | null) {
  const selected = relevance(local.operations, prior);
  const ids = [
    ...new Set(
      selected.flatMap((operation) => {
        const id =
          operation.safeInput?.operationId ?? operationId(operation.envelope as LocalOutbox);
        return id ? [id] : [];
      }),
    ),
  ].sort();
  const sessions = [
    ...new Set(
      selected.flatMap((operation) => {
        try {
          return [
            canonicalizeUuid(
              operation.safeInput?.shopSessionId ??
                String((operation.envelope as LocalOutbox).shopSessionId),
              'sessionId',
            ),
          ];
        } catch {
          return [];
        }
      }),
    ),
  ].sort();
  const products = projectionProductReferenceIds(selected, prior);
  if (
    ids.length > PROJECTION_SCOPE_LIMITS.operationIds ||
    sessions.length > PROJECTION_SCOPE_LIMITS.sessionIds ||
    products.length > PROJECTION_SCOPE_LIMITS.productIds
  )
    throw new RefreshRebaseError('projection_scope_exceeded');
  return { selected, ids, sessions, products, token: consistencyToken(selected) };
}
function rebase(
  snapshot: WorkerPullSnapshot,
  operations: readonly ProjectionOperation[],
  options: { readonly selectRelevant: boolean } = { selectRelevant: false },
): RefreshRebaseResult {
  const projection = buildDeviceProjection(
    { shopId: snapshot.shopId, ...snapshot.inventory },
    { shopId: snapshot.shopId, ...snapshot.cash },
    operations,
    references(snapshot),
    options,
  );
  return {
    snapshot,
    inventory: projection.inventory,
    cash: projection.cash,
    settlements: projection.settlements,
  };
}
function applyObservedProofs(
  operations: readonly ProjectionOperation[],
  snapshot: WorkerPullSnapshot,
): ProjectionOperation[] {
  const inventoryIds = new Set(snapshot.inventory.movementOperationIds);
  const cashIds = new Set(snapshot.cash.movementOperationIds);
  return operations.map((operation) => {
    const input = operation.safeInput;
    if (!input) {
      const row = operation.envelope as LocalOutbox;
      const id = operationId(row);
      if (!id) return operation;
      const domains = new Set(operation.observedPhysicalDomains ?? []);
      if (physicalProductIds(row).length > 0 && inventoryIds.has(id)) domains.add('inventory');
      const cashDelta = deriveCashDelta(row);
      if (cashDelta !== null && cashDelta !== '0' && cashIds.has(id)) domains.add('cash');
      return {
        ...operation,
        observedPhysicalDomains: [...domains].sort() as ('inventory' | 'cash')[],
      };
    }
    const id = input.operationId;
    const domains = new Set(input.observedPhysicalDomains);
    if (input.inventoryLines.length > 0 && inventoryIds.has(id)) domains.add('inventory');
    const cashDelta = input.cashDeltaCents;
    if (cashDelta !== null && cashDelta !== '0' && cashIds.has(id)) domains.add('cash');
    const sorted = [...domains].sort() as ('inventory' | 'cash')[];
    return {
      ...operation,
      observedPhysicalDomains: sorted,
      safeInput: { ...input, observedPhysicalDomains: sorted },
    };
  });
}

/** Captures one local projection set, pulls for that exact set, validates it, and commits/rebases atomically. */
export async function refreshAndRebase(
  db: ShopLocalDatabase,
  source: WorkerPullSource,
  rawShopId: string,
  fetchedAt = new Date().toISOString(),
  startupIdentity?: { readonly userId: string; readonly generation: number },
  coordination: PullCoordinationOptions = {},
): Promise<RefreshRebaseResult> {
  // This is display/audit metadata only. Lease acquisition and fencing, never this
  // timestamp, establish which pull may commit.
  let shopId: string;
  try {
    shopId = canonicalizeUuid(rawShopId, 'shopId');
  } catch {
    throw new RefreshRebaseError('malformed_remote_data');
  }
  let pullIdentity = startupIdentity;
  if (!pullIdentity) {
    const [rawAuth, rawBinding] = await Promise.all([
      db.authContexts.get('current'),
      db.accountBindings.get('current'),
    ]);
    const auth = authContextSchema.safeParse(rawAuth);
    const binding = accountBindingSchema.safeParse(rawBinding);
    if (
      !auth.success ||
      auth.data.status !== 'authenticated' ||
      auth.data.logoutIntent !== 'none' ||
      !binding.success ||
      binding.data.status !== 'active' ||
      binding.data.userId !== auth.data.userId ||
      binding.data.shopId !== shopId
    )
      throw new RefreshRebaseError('authorization_denied');
    pullIdentity = { userId: auth.data.userId!, generation: auth.data.generation };
  }
  let authorization: WorkerPullAuthorization | undefined;
  if (source.resolveAuthorization) {
    let resolved: WorkerPullAuthorization | null;
    try {
      resolved = await withLogicalTimeout(
        Promise.resolve().then(() => source.resolveAuthorization!()),
        WORKER_PULL_AUTH_TIMEOUT_MS,
      );
    } catch (error) {
      if (error instanceof RefreshRebaseError) throw error;
      throw new RefreshRebaseError('auth_unavailable');
    }
    if (!resolved?.accessToken) throw new RefreshRebaseError('auth_unavailable');
    try {
      const actorId = canonicalizeUuid(resolved.actorId, 'pullAuthorization.actorId');
      if (actorId !== canonicalizeUuid(pullIdentity.userId, 'userId'))
        throw new RefreshRebaseError('authorization_denied');
      authorization = { actorId, accessToken: resolved.accessToken };
    } catch (error) {
      if (error instanceof RefreshRebaseError) throw error;
      throw new RefreshRebaseError('auth_unavailable');
    }
  }
  if (pullIdentity) {
    const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
    if (
      !auth.success ||
      auth.data.status !== 'authenticated' ||
      auth.data.logoutIntent !== 'none' ||
      auth.data.userId !== pullIdentity.userId ||
      auth.data.generation !== pullIdentity.generation
    )
      throw new RefreshRebaseError('authorization_denied');
  }
  const priorRecord = await getSnapshot(db, shopId, 'worker_projection');
  let prior: WorkerPullSnapshot | null = null;
  try {
    prior = priorRecord ? parseWorkerPullSnapshotByVersion(priorRecord.payload).snapshot : null;
  } catch {
    // A worker projection snapshot is derived cache data. Keep the bad row until
    // the authenticated pull/rebase transaction can replace it atomically.
    prior = null;
  }
  let captured: CapturedLocalSet;
  try {
    captured = await capture(db, shopId);
  } catch (error) {
    if (error instanceof RefreshRebaseError) throw error;
    throw new RefreshRebaseError('invalid_local_projection_state');
  }
  let scope: ReturnType<typeof boundedScope>;
  try {
    scope = boundedScope(captured, prior);
  } catch (error) {
    if (error instanceof RefreshRebaseError) throw error;
    if (error instanceof DuplicateProjectionOperationError)
      throw new RefreshRebaseError('invalid_local_projection_state');
    throw new RefreshRebaseError('projection_scope_exceeded');
  }
  const now = coordination.now ?? Date.now;
  const pullLease = await acquirePullLease(db, shopId, coordination, pullIdentity);
  if (!pullLease) throw new RefreshRebaseError('coordinated_elsewhere');
  let snapshot: WorkerPullSnapshot;
  let resolutionObservations: Awaited<
    ReturnType<NonNullable<WorkerPullSource['readResolutionObservations']>>
  > = [];
  try {
    snapshot = await pullWorkerSnapshot(
      source,
      shopId,
      scope.sessions,
      fetchedAt,
      scope.ids,
      scope.products,
      authorization,
    );
    if (pullIdentity && authorization && source.readResolutionObservations) {
      const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
      if (binding.success && binding.data.role === 'worker' && binding.data.deviceId) {
        for (let index = 0; index < scope.ids.length; index += 200) {
          resolutionObservations = resolutionObservations.concat(
            await source.readResolutionObservations(
              shopId,
              binding.data.deviceId,
              scope.ids.slice(index, index + 200),
              authorization,
            ),
          );
        }
      }
    }
  } catch (error) {
    await releasePullLease(db, shopId, pullLease);
    if (error instanceof WorkerPullError)
      throw new RefreshRebaseError(error.code, {
        ...(error.status === undefined ? {} : { status: error.status }),
        ...(error.remoteCode === undefined ? {} : { remoteCode: error.remoteCode }),
      });
    if (error && typeof error === 'object' && 'code' in error)
      throw new RefreshRebaseError(
        String((error as { code: unknown }).code) as RefreshRebaseError['code'],
      );
    throw new RefreshRebaseError('remote_read_failed');
  }
  try {
    let checkInPassSeq: number | null = null;
    const committed = await db.transaction(
      'rw',
      pullIdentity
        ? [
            db.outbox,
            db.operationResults,
            db.snapshots,
            db.sessions,
            db.catalogueProducts,
            db.authContexts,
            db.accountBindings,
            db.syncMetadata,
            db.deviceStates,
          ]
        : [
            db.outbox,
            db.operationResults,
            db.snapshots,
            db.sessions,
            db.catalogueProducts,
            db.syncMetadata,
            db.deviceStates,
          ],
      async () => {
        if (pullIdentity) {
          const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
          if (
            !auth.success ||
            auth.data.status !== 'authenticated' ||
            auth.data.logoutIntent !== 'none' ||
            auth.data.userId !== pullIdentity.userId ||
            auth.data.generation !== pullIdentity.generation
          )
            throw new RefreshRebaseError('authorization_denied');
          const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
          if (
            !binding.success ||
            binding.data.status !== 'active' ||
            binding.data.userId !== pullIdentity.userId ||
            binding.data.shopId !== shopId
          )
            throw new RefreshRebaseError('authorization_denied');
        }
        const leaseKey = `pull_lease:${shopId}`;
        const currentLease = parsePullLease((await db.syncMetadata.get(leaseKey))?.value);
        if (
          currentLease?.owner !== pullLease.owner ||
          currentLease.attempt !== pullLease.attempt ||
          Date.parse(currentLease.expiresAt) <= now()
        )
          throw new RefreshRebaseError('stale_pull_attempt');
        const committedKey = `pull_committed:${shopId}`;
        const priorCommit = await db.syncMetadata.get(committedKey);
        const lastCommittedAttempt = priorCommit === undefined ? 0 : Number(priorCommit.value);
        if (
          !Number.isSafeInteger(lastCommittedAttempt) ||
          pullLease.attempt <= lastCommittedAttempt
        )
          throw new RefreshRebaseError('stale_pull_attempt');
        const results = await db.operationResults.where('shopId').equals(shopId).toArray();
        const resultById = new Map(results.map((result) => [result.operationId, result]));
        const currentOperations: ProjectionOperation[] = [];
        let invalidCurrentRow = false;
        await db.outbox
          .where('shopId')
          .equals(shopId)
          .each((row) => {
            try {
              const id = operationId(row as unknown as LocalOutbox);
              if (!id) throw new RefreshRebaseError('invalid_local_projection_state');
              const descriptor = toSanitizedProjectionInput(
                row as unknown as LocalOutbox,
                resultById.get(id),
              );
              if (descriptor) currentOperations.push(descriptor);
            } catch {
              invalidCurrentRow = true;
            }
          });
        if (invalidCurrentRow) throw new RefreshRebaseError('invalid_local_projection_state');
        const current = { operations: currentOperations };
        const currentScope = boundedScope(current, prior);
        if (currentScope.token !== scope.token) throw new RefreshRebaseError('local_state_changed');
        const activeBinding = accountBindingSchema.safeParse(
          await db.accountBindings.get('current'),
        );
        if (
          pullIdentity &&
          (!activeBinding.success ||
            activeBinding.data.userId !== pullIdentity.userId ||
            activeBinding.data.shopId !== shopId ||
            activeBinding.data.status !== 'active')
        )
          throw new RefreshRebaseError('authorization_denied');
        const priorDomainsById = new Map(
          scope.selected.flatMap((operation) => {
            const input = operation.safeInput;
            return input ? [[input.operationId, input.observedPhysicalDomains] as const] : [];
          }),
        );
        let withProof = applyObservedProofs(scope.selected, snapshot);
        if (resolutionObservations.length > 0) {
          if (
            !pullIdentity ||
            !activeBinding.success ||
            activeBinding.data.role !== 'worker' ||
            !activeBinding.data.deviceId
          )
            throw new RefreshRebaseError('authorization_denied');
          let observationResults: readonly {
            operationId: string;
            subjectKey: string;
            alarm: string | null;
          }[];
          try {
            observationResults = await mergeWorkerResolutionObservations(
              db,
              shopId,
              activeBinding.data.deviceId,
              pullIdentity.generation,
              resolutionObservations,
            );
          } catch {
            throw new RefreshRebaseError('authorization_denied');
          }
          for (const item of observationResults) {
            if (item.alarm)
              console.warn('resolution_observation_ignored', {
                operationId: item.operationId,
                subjectKey: item.subjectKey,
                code: item.alarm,
              });
          }
          // Single merge, applied in this refresh (design §8.3.1 step 3, F-14): the post-merge
          // effective observation replaces the captured one before the builders run.
          const inScope = observationResults
            .filter((item) => item.alarm !== 'resolution_observation_out_of_scope')
            .map((item) => item.operationId);
          const effectiveById = await readEffectiveObservations(db, shopId, inScope);
          const mergedOperations: ProjectionOperation[] = [];
          for (const operation of withProof) {
            const input = operation.safeInput;
            const effective = input ? effectiveById.get(input.operationId) : undefined;
            if (!input || !effective) {
              mergedOperations.push(operation);
              continue;
            }
            const observation =
              effective.source === 'none'
                ? undefined
                : {
                    verifiedDomains: effective.verifiedDomains,
                    verifiedProducts: effective.verifiedProducts,
                  };
            const { resolutionObservation: _priorInput, ...restInput } = input;
            const { resolutionObservation: _prior, ...rest } = operation;
            void _priorInput;
            void _prior;
            mergedOperations.push({
              ...rest,
              safeInput: {
                ...restInput,
                ...(observation ? { resolutionObservation: observation } : {}),
              },
              ...(observation ? { resolutionObservation: observation } : {}),
            });
          }
          withProof = mergedOperations;
        }
        for (const operation of withProof) {
          const domains = operation.observedPhysicalDomains ?? [];
          const input = operation.safeInput;
          if (!input) continue;
          const previous = priorDomainsById.get(input.operationId) ?? [];
          if (
            domains.length !== previous.length ||
            domains.some((domain, index) => domain !== previous[index])
          ) {
            await db.outbox.update(`${input.shopId}:${input.operationId}`, {
              observedPhysicalDomains: domains,
            });
          }
        }
        let result: RefreshRebaseResult;
        try {
          result = rebase(snapshot, withProof);
        } catch (error) {
          // An observation merged in this refresh can un-verify a product whose kind reference was
          // not in the pre-merge scope (C-3 requests references for unverified products only).
          // Commit the merged observations and faults, keep the previous snapshot, and re-pull
          // once with the post-merge scope so the fault takes effect without being rolled back.
          if (error instanceof MissingProjectionReferenceError && resolutionObservations.length > 0)
            return OBSERVATION_SCOPE_RETRY;
          throw error;
        }
        await putSnapshot(db, {
          shopId,
          resourceType: 'worker_projection',
          payload: snapshot,
          fetchedAt: snapshot.fetchedAt,
          contractVersion: snapshotContractVersion(snapshot),
        });
        if (pullIdentity) {
          const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
          if (!binding.success) throw new RefreshRebaseError('authorization_denied');
          await db.syncMetadata.put({
            id: `snapshot_identity:${shopId}:worker_projection`,
            shopId,
            updatedAt: snapshot.fetchedAt,
            value: {
              userId: pullIdentity.userId,
              generation: pullIdentity.generation,
              role: binding.data.role,
              membershipId: binding.data.membershipId,
            },
          });
        }
        const catalogueRows = snapshot.catalogue.map((item) => ({
          id: item.productId,
          shopId,
          name: item.name,
          kind: item.kind,
          unitCode: item.unitCode,
          unitMaxDecimals: item.unitMaxDecimals,
          pricingMode: item.pricingMode,
          isActive: item.isActive,
          priceId: item.priceId,
          priceCents: item.priceCents,
          priceEffectiveFrom: item.priceEffectiveFrom,
          updatedAt: snapshot.fetchedAt,
          fetchedAt: snapshot.fetchedAt,
        }));
        await db.catalogueProducts.where('shopId').equals(shopId).delete();
        await db.catalogueProducts.bulkPut(catalogueRows);
        const cachedSessions = await db.sessions.where('shopId').equals(shopId).toArray();
        const activeReturned = new Set(snapshot.sessions.map((session) => session.id));
        for (const session of cachedSessions) {
          if (session.state !== 'closed' && !activeReturned.has(session.id))
            await db.sessions.delete(session.id);
        }
        await db.sessions.bulkPut(
          snapshot.sessions.map((session) => ({
            id: session.id,
            shopId,
            state: session.state,
            businessDate: session.businessDate,
            openedAt: session.openedAt,
            updatedAt: snapshot.fetchedAt,
            serverSyncedAt: snapshot.fetchedAt,
          })),
        );
        await db.syncMetadata.put({
          id: committedKey,
          shopId,
          updatedAt: snapshot.fetchedAt,
          value: pullLease.attempt,
        });
        await db.syncMetadata.delete(leaseKey);
        if (pullIdentity && authorization && source.recordCheckIn) {
          const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
          if (
            binding.success &&
            binding.data.role === 'worker' &&
            binding.data.status === 'active' &&
            binding.data.userId === pullIdentity.userId &&
            binding.data.shopId === shopId
          ) {
            const stateId = `${shopId}:${binding.data.deviceId}`;
            const deviceState = await db.deviceStates.get(stateId);
            if (
              deviceState &&
              Number.isSafeInteger(deviceState.nextSyncPass) &&
              deviceState.nextSyncPass! >= 1 &&
              deviceState.nextSyncPass! < Number.MAX_SAFE_INTEGER
            ) {
              checkInPassSeq = deviceState.nextSyncPass!;
              await db.deviceStates.update(stateId, { nextSyncPass: checkInPassSeq + 1 });
            }
          }
        }
        return result;
      },
    );
    if (committed === OBSERVATION_SCOPE_RETRY) {
      await releasePullLease(db, shopId, pullLease);
      if (coordination.observationScopeRetried)
        throw new RefreshRebaseError('missing_projection_reference');
      return refreshAndRebase(db, source, shopId, fetchedAt, startupIdentity, {
        ...coordination,
        observationScopeRetried: true,
      });
    }
    if (pullIdentity) {
      const current = authContextSchema.safeParse(await db.authContexts.get('current'));
      if (
        !current.success ||
        current.data.logoutIntent !== 'none' ||
        current.data.userId !== pullIdentity.userId ||
        current.data.generation !== pullIdentity.generation
      )
        throw new RefreshRebaseError('authorization_denied');
    }
    publishCoordinationEvent({ event: 'PROJECTION_CHANGED', shopId });
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('avyl:projection-changed'));
    // Freshness is recorded only after the canonical server pull has validated
    // and the local snapshot/rebase transaction has committed. It is a bounded
    // claim about this pass, never an authority input.
    if (pullIdentity && authorization && source.recordCheckIn && checkInPassSeq !== null) {
      const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
      const currentAuth = authContextSchema.safeParse(await db.authContexts.get('current'));
      if (
        binding.success &&
        binding.data.role === 'worker' &&
        binding.data.status === 'active' &&
        binding.data.userId === pullIdentity.userId &&
        binding.data.shopId === shopId &&
        currentAuth.success &&
        currentAuth.data.logoutIntent === 'none' &&
        currentAuth.data.userId === pullIdentity.userId &&
        currentAuth.data.generation === pullIdentity.generation
      ) {
        const pendingRows = await db.outbox.where('shopId').equals(shopId).toArray();
        const pendingCount = Math.min(
          10_000,
          pendingRows.filter((row) =>
            ['QUEUED', 'LEASED', 'AWAITING_DEPENDENCIES', 'LOCAL_RECOVERY'].includes(
              row.deliveryState,
            ),
          ).length,
        );
        try {
          await source.recordCheckIn({
            shopId,
            deviceId: binding.data.deviceId,
            passSeq: checkInPassSeq,
            checkInId: crypto.randomUUID(),
            pendingCount,
            authorization,
          });
        } catch {
          // The successful pull remains successful if the separate freshness
          // observation is unavailable; the server has no accepted head.
        }
      }
    }
    return committed;
  } catch (error) {
    await releasePullLease(db, shopId, pullLease);
    if (error instanceof RefreshRebaseError) throw error;
    if (error instanceof MissingProjectionReferenceError)
      throw new RefreshRebaseError('missing_projection_reference');
    if (error instanceof TypeError) throw new RefreshRebaseError('invalid_local_projection_state');
    throw new RefreshRebaseError('snapshot_persist_failed');
  }
}

export async function loadWorkerSnapshot(
  db: ShopLocalDatabase,
  rawShopId: string,
): Promise<WorkerPullSnapshot | null> {
  const shopId = canonicalizeUuid(rawShopId, 'shopId');
  const [auth, binding, identity] = await Promise.all([
    db.authContexts.get('current'),
    db.accountBindings.get('current'),
    db.syncMetadata.get(`snapshot_identity:${shopId}:worker_projection`),
  ]);
  const parsedAuth = authContextSchema.safeParse(auth);
  const parsedBinding = accountBindingSchema.safeParse(binding);
  const provenance = identity?.value as
    | { userId?: unknown; generation?: unknown; role?: unknown; membershipId?: unknown }
    | undefined;
  if (
    !parsedAuth.success ||
    parsedAuth.data.status !== 'authenticated' ||
    parsedAuth.data.logoutIntent !== 'none' ||
    !parsedBinding.success ||
    parsedBinding.data.status !== 'active' ||
    parsedBinding.data.userId !== parsedAuth.data.userId ||
    parsedBinding.data.shopId !== shopId ||
    provenance?.userId !== parsedAuth.data.userId ||
    provenance.generation !== parsedAuth.data.generation ||
    provenance.role !== parsedBinding.data.role ||
    provenance.membershipId !== parsedBinding.data.membershipId
  )
    return null;
  const record = await getSnapshot(db, shopId, 'worker_projection');
  return record ? parseWorkerPullSnapshotByVersion(record.payload).snapshot : null;
}

/**
 * Reads the cached canonical projection and reapplies the current sanitized local
 * physical operations. This is a read-only display path; it never exposes outbox
 * payloads or creates a second projection policy.
 */
export async function loadWorkerOperationalProjection(
  db: ShopLocalDatabase,
  rawShopId: string,
): Promise<RefreshRebaseResult | null> {
  const shopId = canonicalizeUuid(rawShopId, 'shopId');
  const snapshot = await loadWorkerSnapshot(db, shopId);
  if (!snapshot) return null;
  const local = await capture(db, shopId);
  // Every captured row is classified once; the builders consume the relevant instances and the
  // Worker detail reads the same instances, settled rows included (CLS-T8).
  return rebase(snapshot, local.operations, { selectRelevant: true });
}
