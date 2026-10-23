import {
  canonicalJsonText,
  containsIdLikeDigitSequence,
  isOfflineEligibleWithProductKinds,
  isOfflineEligibleOperation,
  operationEnvelopeV1Schema,
  operationResultSchema,
  saleCreatePayloadV2Schema,
} from '@avyl/sync-contracts';
import type { Table } from 'dexie';
import type { OutboxRecord } from '@avyl/sync';
import { evaluateDependencies, physicalResolutionPolicy } from '@avyl/sync';
import {
  canonicalizeUuid as canonicalUuid,
  isOfflineLeaseValid,
  startupCapabilities,
} from '@avyl/sync';
import type { StartupCapabilities, StartupState } from '@avyl/sync';
import { parseWorkerPullSnapshotByVersion } from '../remote/sync-pull';
import {
  canonicalizeUuid,
  canonicalizeUuidList,
  parseSnapshotInput,
  RFC_UUID_PATTERN,
  type SnapshotRecord,
} from '@avyl/sync';
import type {
  DependencyRecord,
  DeviceLaneMetadataRecord,
  DeviceStateRecord,
  LocalResultRecord,
  ShopLocalDatabase,
} from './database';
import { accountBindingSchema } from './account-binding';
import { deviceClockSchema } from './device-clock';
import { runtimeOfflineCreationGrantMatches } from './runtime-authority';
import { effectiveRuntimeOfflineAuthorityTime } from './runtime-clock';
import { authContextSchema, liveAuthIdentityMatches } from './auth-context';
import {
  beginLocalMutation,
  getBrowserCapabilities,
  isAppUpdateActivationPending,
  publishCoordinationEvent,
} from '../../offline/browser-coordination';
import {
  AppUpdateRequiredError,
  classifyLocalStorageError,
  LocalStateIncompatibleStorageError,
  StorageUnavailableError,
} from './storage-errors';

const SIGNED_QUERY_KEYS = new Set([
  'sig',
  'signature',
  'token',
  'x-amz-signature',
  'x-amz-credential',
  'x-goog-signature',
  'x-goog-credential',
  'se',
  'sp',
  'sv',
  'sr',
  'st',
  'spr',
]);
function isForbiddenSensitiveKey(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(Boolean);
  const hasPair = (a: string, b: string) =>
    words.some((word, index) => word === a && words[index + 1] === b);
  const hasAnyPair = (...pairs: readonly [string, string][]) =>
    pairs.some(([a, b]) => hasPair(a, b));
  return (
    hasAnyPair(['id', 'number'], ['identity', 'number'], ['national', 'id']) ||
    words.some((word) =>
      [
        'address',
        'email',
        'phone',
        'telephone',
        'cellphone',
        'credential',
        'credentials',
        'password',
        'passwords',
      ].includes(word),
    ) ||
    hasAnyPair(['access', 'instruction'], ['access', 'instructions'], ['access', 'code']) ||
    words.includes('ciphertext') ||
    (words.includes('blind') && (words.includes('index') || words.includes('identity'))) ||
    words.includes('token') ||
    words.includes('authtoken') ||
    words.includes('authorization') ||
    words.includes('evidence') ||
    hasPair('id', 'image') ||
    hasPair('signed', 'url') ||
    hasPair('evidence', 'url') ||
    hasPair('evidence', 'blob')
  );
}
function hasSignedQuery(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  for (const key of url.searchParams.keys())
    if (SIGNED_QUERY_KEYS.has(key.toLowerCase())) return true;
  return false;
}
function assertPrivatePayload(value: unknown, path = 'record', detectIdLikeValues = false): void {
  canonicalJsonText(value);
  const visit = (current: unknown, currentPath: string): void => {
    if (typeof current === 'string') {
      if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/iu.test(current))
        throw new TypeError(`Forbidden email address in ${currentPath}.`);
      if (
        !RFC_UUID_PATTERN.test(current) &&
        detectIdLikeValues &&
        !currentPath.endsWith('.payloadHash') &&
        !currentPath.endsWith('.id') &&
        !/^snapshot\.payload\.catalogue\[\d+\]\.name$/u.test(currentPath) &&
        containsIdLikeDigitSequence(current)
      )
        throw new TypeError(`Forbidden ID-like digit sequence in ${currentPath}.`);
      if (hasSignedQuery(current)) throw new TypeError(`Forbidden signed URL in ${currentPath}.`);
      return;
    }
    if (Array.isArray(current))
      return current.forEach((item, index) => visit(item, `${currentPath}[${index}]`));
    if (!current || typeof current !== 'object') return;
    for (const [key, child] of Object.entries(current)) {
      if (isForbiddenSensitiveKey(key)) throw new TypeError(`Forbidden sensitive field: ${key}.`);
      visit(child, `${currentPath}.${key}`);
    }
  };
  visit(value, path);
}

export interface EnqueueInput {
  readonly operationId: string;
  readonly operationType: string;
  readonly payloadVersion: number;
  readonly shopId: string;
  readonly actorId: string;
  readonly shopSessionId: string;
  readonly clientCreatedAt?: string;
  readonly timezone?: 'Africa/Johannesburg';
  readonly dependencyIds: readonly string[];
  readonly payload: unknown;
  /** Inert compatibility field: offline authorization always reads canonical persisted catalogue rows. */
  readonly catalogueProductKinds?: Readonly<Record<string, 'physical' | 'digital_service'>>;
  readonly clientAppVersion?: string;
  readonly authorization: OfflineEnqueueAuthorization;
}

export interface OfflineEnqueueAuthorization {
  readonly state: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly userId: string;
  readonly membershipId: string;
  readonly deviceId: string;
  /** Generation captured with the READY startup result, when available. */
  readonly authGeneration?: number;
}

/**
 * Fail-closed offline gate for physical sales (Sprint 11.4). Only a version 2 projection that marks
 * every physical product as initialized, active and sellable qualifies. A version 1 projection, a
 * missing or unparseable projection, or an expected quantity of zero never implies initialization.
 */
export function physicalSaleStockReady(
  record: SnapshotRecord | undefined,
  shopId: string,
  productIds: readonly string[],
): boolean {
  if (!record || record.contractVersion !== 2) return false;
  let parsed: ReturnType<typeof parseWorkerPullSnapshotByVersion>;
  try {
    parsed = parseWorkerPullSnapshotByVersion(record.payload);
  } catch {
    return false;
  }
  if (parsed.contractVersion !== 2 || parsed.snapshot.shopId !== shopId) return false;
  const entries = parsed.snapshot.inventory.initialization;
  return productIds.every((productId) => {
    const entry = entries.find((item) => item.productId === productId.toLowerCase());
    return entry !== undefined && entry.isInitialized && entry.isActive && entry.isSellable;
  });
}

export class OfflineEnqueueDeniedError extends Error {
  readonly code = 'OFFLINE_ENQUEUE_DENIED';
  readonly diagnostic: string | undefined;
  constructor(diagnostic?: string) {
    super('Current startup authorization does not permit offline enqueue.');
    this.name = 'OfflineEnqueueDeniedError';
    this.diagnostic = diagnostic;
  }
}

export class LocalResultConflictError extends Error {
  readonly code = 'LOCAL_RESULT_CONFLICT';
  constructor() {
    super('A contradictory terminal result is already stored for this operation.');
    this.name = 'LocalResultConflictError';
  }
}

export class StaleLeaseWriteError extends Error {
  readonly code = 'STALE_LEASE_WRITE';
  constructor() {
    super('The operation lease was reclaimed by a newer attempt.');
    this.name = 'StaleLeaseWriteError';
  }
}

export interface DeviceLaneRow {
  readonly operationId: string;
  readonly actorId: string;
  readonly actorMembershipId?: string;
  readonly localSequence: number;
  readonly deliveryState: OutboxRecord['deliveryState'];
  readonly businessOutcome: OutboxRecord['businessOutcome'];
  readonly leaseExpiresAt: string | null;
  readonly nextRetryAt: string | null;
  readonly supported: boolean;
  readonly lastTransportClass: string | null;
  readonly lastTransportMessageCode: string | null;
}

function laneMetadataFor(
  row: OutboxRecord,
  patch: Partial<DeviceLaneMetadataRecord> = {},
): DeviceLaneMetadataRecord {
  return {
    id: row.id,
    schemaVersion: 1,
    shopId: row.shopId,
    operationId: row.operationId,
    actorId: row.actorId,
    ...(row.actorMembershipId ? { actorMembershipId: row.actorMembershipId } : {}),
    deviceId: row.deviceId,
    localSequence: row.localSequence,
    operationType: row.operationType,
    payloadVersion: row.payloadVersion,
    attemptCount: row.attemptCount,
    deliveryState: row.deliveryState,
    businessOutcome: row.businessOutcome,
    leaseExpiresAt: row.leaseExpiresAt,
    nextRetryAt: row.nextRetryAt,
    supported: isClaimableTypedOutbox(row),
    localAttention: row.lastTransportClass === 'local_attention',
    lastTransportClass: row.lastTransportClass,
    lastTransportMessageCode: row.lastTransportMessageCode,
    ...patch,
  };
}

export type LaneClaimResult =
  | { readonly kind: 'claimed'; readonly operation: OutboxRecord }
  | { readonly kind: 'empty' }
  | { readonly kind: 'blocked_other_actor'; readonly localSequence: number }
  | { readonly kind: 'leased'; readonly localSequence: number }
  | { readonly kind: 'retry_wait'; readonly localSequence: number; readonly retryAt: string }
  | { readonly kind: 'local_attention'; readonly localSequence: number }
  | { readonly kind: 'unsupported'; readonly localSequence: number };

function recordId(shopId: string, operationId: string): string {
  return `${canonicalizeUuid(shopId, 'shopId')}:${canonicalizeUuid(operationId, 'operationId')}`;
}
function utcTimestamp(value: string, field: string): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new TypeError(`${field} must be a valid timestamp.`);
  return new Date(time).toISOString();
}
export function isRecognizableTypedOutbox(value: unknown): value is OutboxRecord {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const allowedFields = new Set([
    'id',
    'actorMembershipId',
    'authorityVerifiedAt',
    'envelopeVersion',
    'operationId',
    'operationType',
    'payloadVersion',
    'shopId',
    'actorId',
    'deviceId',
    'localSequence',
    'shopSessionId',
    'clientCreatedAt',
    'timezone',
    'dependencyIds',
    'payload',
    'clientAppVersion',
    'deliveryState',
    'businessOutcome',
    'leaseOwner',
    'leaseExpiresAt',
    'attemptCount',
    'nextRetryAt',
    'lastAttemptAt',
    'lastTransportClass',
    'lastTransportMessageCode',
    'createdAt',
    'observedPhysicalDomains',
    'resolutionObservations',
    'resolutionObservationFaults',
    'resolutionObservation',
    'resolutionObservationFault',
    'claimRegisteredId',
    // Sprint 13.4 F-13 (coordinated window, design §11.5): a refused conflicting claim id.
    'claimConflictId',
  ]);
  if (Object.keys(row).some((field) => !allowedFields.has(field))) return false;
  // Dexie v15 migrates every pre-capture row to explicit null. Missing is therefore
  // malformed after upgrade and must never be silently interpreted as legacy.
  if (!Object.hasOwn(row, 'authorityVerifiedAt')) return false;
  const envelope = {
    envelopeVersion: row.envelopeVersion,
    operationId: row.operationId,
    operationType: row.operationType,
    payloadVersion: row.payloadVersion,
    shopId: row.shopId,
    actorId: row.actorId,
    deviceId: row.deviceId,
    localSequence: row.localSequence,
    shopSessionId: row.shopSessionId,
    clientCreatedAt: row.clientCreatedAt,
    timezone: row.timezone,
    dependencyIds: row.dependencyIds,
    payload: row.payload,
    ...(typeof row.clientAppVersion === 'string' ? { clientAppVersion: row.clientAppVersion } : {}),
  };
  if (!operationEnvelopeV1Schema.safeParse(envelope).success) return false;
  if (
    row.authorityVerifiedAt !== undefined &&
    row.authorityVerifiedAt !== null &&
    (typeof row.authorityVerifiedAt !== 'string' ||
      !Number.isFinite(Date.parse(row.authorityVerifiedAt)))
  )
    return false;
  if (
    !['QUEUED', 'LEASED', 'AWAITING_DEPENDENCIES', 'DELIVERED', 'LOCAL_RECOVERY'].includes(
      String(row.deliveryState),
    )
  )
    return false;
  if (!['NONE', 'ACCEPTED', 'REJECTED', 'NEEDS_ATTENTION'].includes(String(row.businessOutcome)))
    return false;
  if (
    row.observedPhysicalDomains !== undefined &&
    (!Array.isArray(row.observedPhysicalDomains) ||
      row.observedPhysicalDomains.some((domain) => domain !== 'inventory' && domain !== 'cash') ||
      new Set(row.observedPhysicalDomains).size !== row.observedPhysicalDomains.length)
  )
    return false;
  if (
    row.actorMembershipId !== undefined &&
    (typeof row.actorMembershipId !== 'string' ||
      (() => {
        try {
          return canonicalizeUuid(row.actorMembershipId) !== row.actorMembershipId;
        } catch {
          return true;
        }
      })())
  )
    return false;
  if (!Number.isSafeInteger(row.attemptCount) || typeof row.createdAt !== 'string') return false;
  if (!Number.isFinite(Date.parse(row.createdAt)) || (row.attemptCount as number) < 0) return false;
  if (
    (row.deliveryState === 'DELIVERED') !== (row.businessOutcome !== 'NONE') ||
    (row.deliveryState !== 'LEASED' && (row.leaseOwner !== null || row.leaseExpiresAt !== null))
  )
    return false;
  for (const field of ['nextRetryAt', 'lastAttemptAt'])
    if (
      row[field] !== null &&
      (typeof row[field] !== 'string' || !Number.isFinite(Date.parse(row[field])))
    )
      return false;
  if (row.leaseOwner !== null && typeof row.leaseOwner !== 'string') return false;
  if (
    row.leaseExpiresAt !== null &&
    (typeof row.leaseExpiresAt !== 'string' || !Number.isFinite(Date.parse(row.leaseExpiresAt)))
  )
    return false;
  if (row.deliveryState === 'LEASED' && (!row.leaseOwner || !row.leaseExpiresAt)) return false;
  try {
    if (row.id !== recordId(String(row.shopId), String(row.operationId))) return false;
    for (const field of ['operationId', 'shopId', 'actorId', 'deviceId', 'shopSessionId'])
      if (canonicalizeUuid(String(row[field])) !== row[field]) return false;
    if ((row.dependencyIds as string[]).some((id) => canonicalizeUuid(id) !== id)) return false;
  } catch {
    return false;
  }
  return true;
}
function isClaimableTypedOutbox(value: unknown): boolean {
  return isRecognizableTypedOutbox(value) && isOfflineEligibleOperation(value);
}
export interface EnqueueClock {
  now(): number;
}

/**
 * Optional same-transaction participation used by flows that must change another
 * local store atomically with the outbox insert (Sprint 11.3 expense Confirm).
 * Hooks run inside the one Dexie read-write transaction; a throw rolls back the
 * outbox row, the allocated sequence and every hook write together.
 */
export interface EnqueueHooks {
  readonly extraTables: readonly Table<any, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Runs first. Returning an existing record short-circuits with no write. */
  readonly before?: (transactionTime: string) => Promise<OutboxRecord | undefined>;
  /** Runs after the outbox row, sequence and lane metadata are written. */
  readonly after?: (saved: OutboxRecord, transactionTime: string) => Promise<void>;
}

/** Clock injection is fixed at repository construction; callers cannot pass enqueue time. */
const productionClock: EnqueueClock = { now: () => Date.now() };

function makeEnqueueOperation(timeSource: EnqueueClock = productionClock) {
  return async function enqueueOperation(
    db: ShopLocalDatabase,
    input: EnqueueInput,
    hooks?: EnqueueHooks,
  ): Promise<OutboxRecord> {
    if (db.outdated) throw new AppUpdateRequiredError();
    const { authorization, catalogueProductKinds: _callerKinds, ...envelopeInput } = input;
    void _callerKinds;
    const userId = canonicalUuid(authorization.userId, 'authorization.userId');
    const membershipId = canonicalUuid(authorization.membershipId, 'authorization.membershipId');
    const authorizedDeviceId = canonicalUuid(authorization.deviceId, 'authorization.deviceId');
    const request: Omit<EnqueueInput, 'authorization'> = {
      ...envelopeInput,
      operationId: canonicalizeUuid(input.operationId, 'operationId'),
      shopId: canonicalizeUuid(input.shopId, 'shopId'),
      actorId: canonicalizeUuid(input.actorId, 'actorId'),
      shopSessionId: canonicalizeUuid(input.shopSessionId, 'shopSessionId'),
      dependencyIds: canonicalizeUuidList(input.dependencyIds, 'dependencyIds'),
    };
    if (request.dependencyIds.length > 16)
      throw new TypeError('At most 16 dependencies are allowed.');
    if (new Set(request.dependencyIds).size !== request.dependencyIds.length)
      throw new TypeError('Dependencies must be unique after UUID normalization.');
    assertPrivatePayload(request.payload);
    if (!isOfflineEligibleOperation(request))
      throw new TypeError('Operation is not eligible for offline queueing.');
    const transactionTables = [
      db.deviceStates,
      db.syncMetadata,
      db.outbox,
      db.dependencies,
      db.accountBindings,
      db.authContexts,
      db.deviceClock,
      db.sessions,
      db.catalogueProducts,
      db.snapshots,
      db.deviceLaneMetadata,
      ...(hooks?.extraTables ?? []),
    ];
    const browserCapabilities = getBrowserCapabilities();
    if (!browserCapabilities.workerOperationalSupported || isAppUpdateActivationPending())
      throw new OfflineEnqueueDeniedError(
        browserCapabilities.reasonCode ?? 'browser_coordination_unavailable',
      );
    let saved: OutboxRecord;
    let created = true;
    const finishMutation = beginLocalMutation();
    try {
      saved = await db.transaction('rw', transactionTables, async () => {
        const transactionTime = utcTimestamp(new Date(timeSource.now()).toISOString(), 'clock.now');
        const shortCircuit = await hooks?.before?.(transactionTime);
        if (shortCircuit) {
          created = false;
          return shortCircuit;
        }
        const expectedCapabilities = startupCapabilities(authorization.state, null);
        if (
          (authorization.state !== 'ONLINE_READY' && authorization.state !== 'OFFLINE_READY') ||
          !expectedCapabilities.canCreateOfflineOperation ||
          !authorization.capabilities.canCreateOfflineOperation ||
          userId !== request.actorId
        )
          throw new OfflineEnqueueDeniedError();
        const authContext = authContextSchema.safeParse(await db.authContexts.get('current'));
        if (
          !authContext.success ||
          authContext.data.logoutIntent !== 'none' ||
          authContext.data.status !== 'authenticated' ||
          authContext.data.operationalState !== 'ready' ||
          authContext.data.userId !== userId ||
          (authorization.authGeneration !== undefined &&
            authContext.data.generation !== authorization.authGeneration) ||
          userId !== request.actorId
        )
          throw new OfflineEnqueueDeniedError();
        if (!liveAuthIdentityMatches(userId)) throw new OfflineEnqueueDeniedError();
        const rawBinding: unknown = await db.accountBindings.get('current');
        const binding = accountBindingSchema.safeParse(rawBinding);
        const rawClock: unknown = await db.deviceClock.get(authorizedDeviceId);
        const clock = deviceClockSchema.safeParse(rawClock);
        const effectiveNow = clock.success
          ? effectiveRuntimeOfflineAuthorityTime(clock.data, Date.parse(transactionTime))
          : null;
        if (
          !clock.success ||
          !binding.success ||
          binding.data.status !== 'active' ||
          binding.data.enrollment !== 'enrolled' ||
          binding.data.verifiedAt === null ||
          binding.data.userId !== userId ||
          binding.data.shopId !== request.shopId ||
          binding.data.membershipId !== membershipId ||
          binding.data.deviceId !== authorizedDeviceId ||
          binding.data.role !== 'worker' ||
          effectiveNow === null ||
          !isOfflineLeaseValid(binding.data.verifiedAt, effectiveNow) ||
          !runtimeOfflineCreationGrantMatches({
            userId,
            membershipId,
            shopId: request.shopId,
            deviceId: authorizedDeviceId,
            role: binding.data.role,
            generation: authContext.data.generation,
            verifiedAt: binding.data.verifiedAt,
          })
        )
          throw new OfflineEnqueueDeniedError();
        if (effectiveNow > Date.parse(clock.data.lastObservedAt))
          await db.deviceClock.put({
            id: authorizedDeviceId,
            schemaVersion: 1,
            deviceId: authorizedDeviceId,
            lastObservedAt: new Date(effectiveNow).toISOString(),
          });
        const cachedSession = await db.sessions.get(request.shopSessionId);
        if (
          !cachedSession ||
          cachedSession.shopId !== request.shopId ||
          cachedSession.state !== 'active' ||
          !Number.isFinite(Date.parse(cachedSession.serverSyncedAt))
        )
          throw new OfflineEnqueueDeniedError();
        const kindMap = new Map<string, 'physical' | 'digital_service'>();
        if (request.operationType === 'sale.create' && request.payloadVersion === 2) {
          const sale = saleCreatePayloadV2Schema.safeParse(request.payload);
          if (!sale.success) throw new TypeError('Offline sales require a valid sale payload.');
          const productIds = [...new Set(sale.data.lines.map((line) => line.productId))];
          for (const productId of productIds) {
            const product = await db.catalogueProducts.get(productId);
            if (!product || product.shopId !== request.shopId || !product.isActive)
              throw new OfflineEnqueueDeniedError();
            kindMap.set(productId, product.kind);
          }
          // Offline physical stock needs the version 2 projection that proves each product is initialized.
          const physicalIds = productIds.filter((id) => kindMap.get(id) === 'physical');
          if (physicalIds.length > 0) {
            const projection = await db.snapshots.get(`${request.shopId}:worker_projection`);
            if (!physicalSaleStockReady(projection, request.shopId, physicalIds))
              throw new OfflineEnqueueDeniedError('stock_not_initialized_or_contract_unsupported');
          }
        }
        if (!isOfflineEligibleWithProductKinds({ ...request, role: binding.data.role }, kindMap))
          throw new TypeError(
            request.operationType === 'sale.create'
              ? 'Offline sales require known physical catalogue products.'
              : 'Offline operation is not eligible for this account.',
          );
        const deviceMeta = await db.syncMetadata.get(`device_identity:${request.shopId}`);
        if (deviceMeta?.value !== authorizedDeviceId) throw new OfflineEnqueueDeniedError();
        const priorRecord = (await db.outbox
          .where('[shopId+operationId]')
          .equals([request.shopId, request.operationId])
          .first()) as OutboxRecord | undefined;
        if (priorRecord) {
          const sameRequest =
            priorRecord.operationType === request.operationType &&
            priorRecord.payloadVersion === request.payloadVersion &&
            priorRecord.actorId === request.actorId &&
            priorRecord.actorMembershipId === membershipId &&
            priorRecord.shopSessionId === request.shopSessionId &&
            canonicalJsonText(priorRecord.dependencyIds) ===
              canonicalJsonText(request.dependencyIds) &&
            canonicalJsonText(priorRecord.payload) === canonicalJsonText(request.payload) &&
            (request.clientCreatedAt === undefined ||
              priorRecord.clientCreatedAt === request.clientCreatedAt) &&
            (request.clientAppVersion === undefined ||
              priorRecord.clientAppVersion === request.clientAppVersion);
          if (sameRequest) return priorRecord;
          throw new Error('Operation ID conflict: the stored semantic envelope differs.');
        }
        const deviceId = authorizedDeviceId;
        const stateId = `${request.shopId}:${deviceId}`;
        const deviceState = await db.deviceStates.get(stateId);
        if (!deviceState) {
          throw new OfflineEnqueueDeniedError();
        }
        if (
          !Number.isSafeInteger(deviceState.nextLocalSequence) ||
          deviceState.nextLocalSequence < 1 ||
          deviceState.nextLocalSequence >= Number.MAX_SAFE_INTEGER
        )
          throw new RangeError('Local operation sequence is exhausted or corrupt.');
        const sequence = deviceState.nextLocalSequence;
        const envelopeCandidate = {
          envelopeVersion: 1 as const,
          ...request,
          deviceId,
          localSequence: sequence,
          clientCreatedAt: request.clientCreatedAt ?? transactionTime,
          timezone: request.timezone ?? ('Africa/Johannesburg' as const),
        };
        const parsed = operationEnvelopeV1Schema.safeParse(envelopeCandidate);
        if (!parsed.success)
          throw new TypeError(
            `Invalid operation envelope: ${parsed.error.issues[0]?.message ?? 'invalid envelope'}`,
          );
        // Eligibility is repeated inside the transaction as a guard immediately before persistence.
        // The binding role makes it role-aware: a Worker binding requires the Worker v2 policy.
        if (!isOfflineEligibleOperation({ ...parsed.data, role: binding.data.role }))
          throw new TypeError('Operation is not eligible for offline queueing.');
        if (
          !isOfflineEligibleWithProductKinds({ ...parsed.data, role: binding.data.role }, kindMap)
        )
          throw new TypeError(
            request.operationType === 'sale.create'
              ? 'Offline sales require known physical catalogue products.'
              : 'Offline operation is not eligible for this account.',
          );
        assertPrivatePayload(parsed.data.payload);
        const id = recordId(parsed.data.shopId, parsed.data.operationId);
        const next: OutboxRecord = {
          ...parsed.data,
          id,
          actorMembershipId: membershipId,
          authorityVerifiedAt: binding.data.verifiedAt,
          deliveryState: 'QUEUED',
          businessOutcome: 'NONE',
          leaseOwner: null,
          leaseExpiresAt: null,
          attemptCount: 0,
          nextRetryAt: null,
          lastAttemptAt: null,
          lastTransportClass: null,
          lastTransportMessageCode: null,
          createdAt: transactionTime,
        };
        assertPrivatePayload(next);
        await db.deviceStates.update(stateId, { nextLocalSequence: sequence + 1 });
        await db.syncMetadata.put({
          id: `local_sequence:${request.shopId}:${deviceId}`,
          shopId: request.shopId,
          updatedAt: transactionTime,
          value: sequence,
        });
        await db.outbox.add(next);
        await db.deviceLaneMetadata.put(laneMetadataFor(next));
        const edges: DependencyRecord[] = parsed.data.dependencyIds.map((dependsOnOperationId) => ({
          id: `${parsed.data.shopId}:${parsed.data.operationId}:${dependsOnOperationId}`,
          shopId: parsed.data.shopId,
          operationId: parsed.data.operationId,
          dependsOnOperationId,
        }));
        if (edges.length) await db.dependencies.bulkAdd(edges);
        await hooks?.after?.(next, transactionTime);
        return next;
      });
    } catch (error) {
      const storageCode = classifyLocalStorageError(error);
      if (storageCode === 'storage_unavailable')
        throw new StorageUnavailableError({ cause: error });
      if (storageCode === 'app_update_required' || db.outdated)
        throw new AppUpdateRequiredError({ cause: error });
      if (storageCode === 'local_state_incompatible')
        throw new LocalStateIncompatibleStorageError({ cause: error });
      throw error;
    } finally {
      finishMutation();
    }
    if (created) {
      publishCoordinationEvent({
        event: 'OPERATION_ENQUEUED',
        operationId: saved.operationId,
        shopId: saved.shopId,
        deviceId: saved.deviceId,
      });
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('avyl:operation-enqueued'));
    }
    return saved;
  };
}

export const enqueueOperation = makeEnqueueOperation();

/** Reserves a durable device-wide operation sequence without storing a credit payload. */
export async function reserveOnlineOperationSequence(input: {
  readonly db: ShopLocalDatabase;
  readonly shopId: string;
  readonly sessionId: string;
  readonly role: 'worker';
  readonly authorization: OfflineEnqueueAuthorization;
}): Promise<number> {
  const { db, authorization } = input;
  if (db.outdated) throw new AppUpdateRequiredError();
  const shopId = canonicalizeUuid(input.shopId, 'shopId');
  const sessionId = canonicalizeUuid(input.sessionId, 'sessionId');
  const userId = canonicalUuid(authorization.userId, 'authorization.userId');
  const membershipId = canonicalUuid(authorization.membershipId, 'authorization.membershipId');
  const deviceId = canonicalUuid(authorization.deviceId, 'authorization.deviceId');
  const browserCapabilities = getBrowserCapabilities();
  if (!browserCapabilities.workerOperationalSupported || isAppUpdateActivationPending())
    throw new OfflineEnqueueDeniedError(
      browserCapabilities.reasonCode ?? 'browser_coordination_unavailable',
    );
  if (
    authorization.state !== 'ONLINE_READY' ||
    !startupCapabilities('ONLINE_READY', null).canCreateOfflineOperation ||
    !authorization.capabilities.canCreateOfflineOperation ||
    input.role !== 'worker'
  )
    throw new OfflineEnqueueDeniedError();

  const finishMutation = beginLocalMutation();
  try {
    return await db.transaction(
      'rw',
      [
        db.deviceStates,
        db.syncMetadata,
        db.accountBindings,
        db.authContexts,
        db.deviceClock,
        db.sessions,
      ],
      async () => {
        const transactionTime = utcTimestamp(new Date().toISOString(), 'clock.now');
        const authContext = authContextSchema.safeParse(await db.authContexts.get('current'));
        if (
          !authContext.success ||
          authContext.data.logoutIntent !== 'none' ||
          authContext.data.status !== 'authenticated' ||
          authContext.data.operationalState !== 'ready' ||
          authContext.data.userId !== userId ||
          (authorization.authGeneration !== undefined &&
            authContext.data.generation !== authorization.authGeneration) ||
          !liveAuthIdentityMatches(userId)
        )
          throw new OfflineEnqueueDeniedError();

        const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
        const clock = deviceClockSchema.safeParse(await db.deviceClock.get(deviceId));
        const effectiveNow = clock.success
          ? effectiveRuntimeOfflineAuthorityTime(clock.data, Date.parse(transactionTime))
          : null;
        if (
          !clock.success ||
          !binding.success ||
          binding.data.status !== 'active' ||
          binding.data.enrollment !== 'enrolled' ||
          binding.data.verifiedAt === null ||
          binding.data.userId !== userId ||
          binding.data.shopId !== shopId ||
          binding.data.membershipId !== membershipId ||
          binding.data.deviceId !== deviceId ||
          effectiveNow === null ||
          !isOfflineLeaseValid(binding.data.verifiedAt, effectiveNow)
        )
          throw new OfflineEnqueueDeniedError();

        if (effectiveNow > Date.parse(clock.data.lastObservedAt))
          await db.deviceClock.put({
            id: deviceId,
            schemaVersion: 1,
            deviceId,
            lastObservedAt: new Date(effectiveNow).toISOString(),
          });

        const session = await db.sessions.get(sessionId);
        if (
          !session ||
          session.shopId !== shopId ||
          session.state !== 'active' ||
          !Number.isFinite(Date.parse(session.serverSyncedAt))
        )
          throw new OfflineEnqueueDeniedError();
        const deviceIdentity = await db.syncMetadata.get(`device_identity:${shopId}`);
        if (deviceIdentity?.value !== deviceId) throw new OfflineEnqueueDeniedError();

        const stateId = `${shopId}:${deviceId}`;
        const deviceState = await db.deviceStates.get(stateId);
        if (
          !deviceState ||
          deviceState.shopId !== shopId ||
          deviceState.deviceId !== deviceId ||
          !Number.isSafeInteger(deviceState.nextLocalSequence) ||
          deviceState.nextLocalSequence < 1 ||
          deviceState.nextLocalSequence >= Number.MAX_SAFE_INTEGER
        )
          throw new OfflineEnqueueDeniedError();

        const sequence = deviceState.nextLocalSequence;
        await db.deviceStates.update(stateId, { nextLocalSequence: sequence + 1 });
        await db.syncMetadata.put({
          id: `local_sequence:${shopId}:${deviceId}`,
          shopId,
          updatedAt: transactionTime,
          value: sequence,
        });
        return sequence;
      },
    );
  } catch (error) {
    const storageCode = classifyLocalStorageError(error);
    if (storageCode === 'storage_unavailable') throw new StorageUnavailableError({ cause: error });
    if (storageCode === 'app_update_required' || db.outdated)
      throw new AppUpdateRequiredError({ cause: error });
    if (storageCode === 'local_state_incompatible')
      throw new LocalStateIncompatibleStorageError({ cause: error });
    throw error;
  } finally {
    finishMutation();
  }
}

export interface ActorLocalWorkSummary {
  readonly pendingSyncCount: number;
  readonly recoveryOrAttentionCount: number;
}

/** Payload-free summary for the current actor's durable unresolved operation rows. */
export async function summarizeActorUnresolvedOperations(
  db: ShopLocalDatabase,
  rawActorId: string,
): Promise<ActorLocalWorkSummary> {
  const actorId = canonicalizeUuid(rawActorId, 'actorId');
  const rows = await db.outbox.where('actorId').equals(actorId).toArray();
  let pendingSyncCount = 0;
  let recoveryOrAttentionCount = 0;
  for (const row of rows) {
    if (!isRecognizableTypedOutbox(row)) {
      recoveryOrAttentionCount++;
      continue;
    }
    if (
      row.deliveryState === 'LOCAL_RECOVERY' ||
      row.businessOutcome === 'NEEDS_ATTENTION' ||
      physicalResolutionPolicy(row.operationType, row.businessOutcome, null) ===
        'unresolved_physical'
    ) {
      recoveryOrAttentionCount++;
      continue;
    }
    if (row.deliveryState !== 'DELIVERED' || row.businessOutcome === 'NONE') pendingSyncCount++;
  }
  return { pendingSyncCount, recoveryOrAttentionCount };
}

export async function getUnresolvedOperations(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
): Promise<OutboxRecord[]> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  actorId = canonicalizeUuid(actorId, 'actorId');
  const rows = await db.outbox
    .where('[shopId+actorId+deliveryState]')
    .anyOf(
      ['QUEUED', 'LEASED', 'AWAITING_DEPENDENCIES', 'DELIVERED', 'LOCAL_RECOVERY'].map((state) => [
        shopId,
        actorId,
        state,
      ]),
    )
    .toArray();
  return rows.filter(
    (row): row is OutboxRecord =>
      isRecognizableTypedOutbox(row) &&
      (row.deliveryState === 'LOCAL_RECOVERY' ||
        row.deliveryState !== 'DELIVERED' ||
        (row.businessOutcome !== 'ACCEPTED' && row.businessOutcome !== 'REJECTED')),
  );
}
export async function countUnresolvedOperations(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
): Promise<number> {
  return (await getUnresolvedOperations(db, shopId, actorId)).length;
}
export async function hasUnresolvedOperations(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
): Promise<boolean> {
  return (await countUnresolvedOperations(db, shopId, actorId)) > 0;
}

export async function getActorOperation(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  operationId: string,
): Promise<OutboxRecord | undefined> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  actorId = canonicalizeUuid(actorId, 'actorId');
  operationId = canonicalizeUuid(operationId, 'operationId');
  const row = await db.outbox.where('[shopId+operationId]').equals([shopId, operationId]).first();
  return row?.actorId === actorId ? row : undefined;
}
export async function getActorResult(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  operationId: string,
): Promise<LocalResultRecord | undefined> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  actorId = canonicalizeUuid(actorId, 'actorId');
  operationId = canonicalizeUuid(operationId, 'operationId');
  if (!(await getActorOperation(db, shopId, actorId, operationId))) return undefined;
  return db.operationResults.where('[shopId+operationId]').equals([shopId, operationId]).first();
}

export async function putSnapshot(
  db: ShopLocalDatabase,
  snapshot: unknown,
): Promise<SnapshotRecord> {
  const parsed = parseSnapshotInput(snapshot);
  const row: SnapshotRecord = { ...parsed, id: `${parsed.shopId}:${parsed.resourceType}` };
  assertPrivatePayload(row, 'snapshot', true);
  await db.snapshots.put(row);
  return row;
}
export async function getSnapshot(
  db: ShopLocalDatabase,
  shopId: string,
  resourceType: SnapshotRecord['resourceType'],
): Promise<SnapshotRecord | undefined> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  if (
    ![
      'catalogue',
      'session',
      'inventory',
      'cash',
      'operational_reference',
      'worker_projection',
    ].includes(resourceType)
  )
    throw new TypeError('Unsupported snapshot resource type.');
  return db.snapshots.get(`${shopId}:${resourceType}`);
}

export async function getDeviceState(
  db: ShopLocalDatabase,
  shopId: string,
  deviceId: string,
): Promise<DeviceStateRecord | undefined> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  deviceId = canonicalizeUuid(deviceId, 'deviceId');
  return db.deviceStates.where('[shopId+deviceId]').equals([shopId, deviceId]).first();
}

/** Returns only lane metadata; callers cannot read another actor's envelope through this shape. */
export async function getDeviceLaneRows(
  db: ShopLocalDatabase,
  shopId: string,
  deviceId: string,
): Promise<DeviceLaneRow[]> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  deviceId = canonicalizeUuid(deviceId, 'deviceId');
  const rows = await db.deviceLaneMetadata
    .where('[shopId+deviceId+localSequence]')
    .between([shopId, deviceId, 0], [shopId, deviceId, Number.MAX_SAFE_INTEGER])
    .toArray();
  return rows
    .sort((a, b) => a.localSequence - b.localSequence)
    .map((row) => ({
      operationId: row.operationId,
      actorId: row.actorId,
      ...(row.actorMembershipId ? { actorMembershipId: row.actorMembershipId } : {}),
      localSequence: row.localSequence,
      deliveryState: row.deliveryState,
      businessOutcome: row.businessOutcome,
      leaseExpiresAt: row.leaseExpiresAt,
      nextRetryAt: row.nextRetryAt,
      supported: row.supported,
      localAttention: row.localAttention,
      lastTransportClass: row.lastTransportClass,
      lastTransportMessageCode: row.lastTransportMessageCode,
    }));
}

/** Transactional lane-head claim. The transaction is the cross-tab sender lock. */
export async function claimDeviceLaneHead(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  deviceId: string,
  owner: string,
  now: string,
  leaseMs: number,
  authority?: {
    readonly expectedGeneration?: number;
    readonly membershipId?: string;
    readonly membershipIds?: readonly string[];
    readonly revokedActorDrain?: boolean;
  },
): Promise<LaneClaimResult> {
  if (
    db.outdated ||
    !getBrowserCapabilities().workerOperationalSupported ||
    isAppUpdateActivationPending()
  )
    return { kind: 'unsupported', localSequence: 0 };
  shopId = canonicalizeUuid(shopId, 'shopId');
  actorId = canonicalizeUuid(actorId, 'actorId');
  deviceId = canonicalizeUuid(deviceId, 'deviceId');
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs) || !Number.isSafeInteger(leaseMs) || leaseMs < 1)
    throw new TypeError('Invalid claim clock or lease duration.');
  const nowIso = new Date(nowMs).toISOString();
  return db.transaction(
    'rw',
    [
      db.outbox,
      db.dependencies,
      db.deviceLaneMetadata,
      db.authContexts,
      db.accountBindings,
      db.deviceStates,
      db.deviceClock,
      db.syncMetadata,
    ],
    async () => {
      const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
      const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
      const clock = deviceClockSchema.safeParse(await db.deviceClock.get(deviceId));
      const effectiveNow = clock.success
        ? effectiveRuntimeOfflineAuthorityTime(clock.data, nowMs)
        : null;
      const authAuthorized =
        auth.success &&
        auth.data.status === 'authenticated' &&
        auth.data.logoutIntent === 'none' &&
        auth.data.userId === actorId &&
        (authority?.expectedGeneration === undefined ||
          auth.data.generation === authority.expectedGeneration);
      const bindingAuthorized = authority?.revokedActorDrain
        ? true
        : binding.success &&
          binding.data.userId === actorId &&
          binding.data.shopId === shopId &&
          binding.data.deviceId === deviceId &&
          binding.data.enrollment === 'enrolled' &&
          binding.data.status === 'active' &&
          binding.data.verifiedAt !== null &&
          effectiveNow !== null &&
          isOfflineLeaseValid(binding.data.verifiedAt, effectiveNow) &&
          (!authority?.membershipId || binding.data.membershipId === authority.membershipId);
      const deviceState = await db.deviceStates.get(`${shopId}:${deviceId}`);
      const deviceIdentity = await db.syncMetadata.get(`device_identity:${shopId}`);
      if (
        !authAuthorized ||
        !bindingAuthorized ||
        !deviceState ||
        (!authority?.revokedActorDrain && (!clock.success || effectiveNow === null)) ||
        deviceIdentity?.value !== deviceId ||
        (authority?.revokedActorDrain !== true &&
          auth.success &&
          auth.data.operationalState !== 'ready' &&
          !authority?.membershipId)
      )
        return { kind: 'unsupported', localSequence: 0 };
      if (
        clock.success &&
        effectiveNow !== null &&
        effectiveNow > Date.parse(clock.data.lastObservedAt)
      )
        await db.deviceClock.put({
          id: deviceId,
          schemaVersion: 1,
          deviceId,
          lastObservedAt: new Date(effectiveNow).toISOString(),
        });
      const rows = await db.deviceLaneMetadata
        .where('[shopId+deviceId+localSequence]')
        .between([shopId, deviceId, 0], [shopId, deviceId, Number.MAX_SAFE_INTEGER])
        .toArray();
      const typed = rows.sort((a, b) => a.localSequence - b.localSequence);
      const head = typed.find(
        (row) => row.deliveryState !== 'DELIVERED' && row.deliveryState !== 'LOCAL_RECOVERY',
      );
      if (!head) return { kind: 'empty' };
      if (head.actorId !== actorId)
        return { kind: 'blocked_other_actor', localSequence: head.localSequence };
      if (
        authority?.revokedActorDrain &&
        authority.membershipIds !== undefined &&
        (!head.actorMembershipId || !authority.membershipIds.includes(head.actorMembershipId))
      )
        return { kind: 'unsupported', localSequence: head.localSequence };
      if (!head.supported) return { kind: 'unsupported', localSequence: head.localSequence };
      // This marker is reserved for a real local conflict/corruption that the
      // normal shared offline eligibility policy could not have enqueued.
      if (head.localAttention)
        return { kind: 'local_attention', localSequence: head.localSequence };
      if (
        head.deliveryState === 'LEASED' &&
        head.leaseExpiresAt !== null &&
        Date.parse(head.leaseExpiresAt) > nowMs
      )
        return { kind: 'leased', localSequence: head.localSequence };
      if (head.nextRetryAt !== null && Date.parse(head.nextRetryAt) > nowMs)
        return { kind: 'retry_wait', localSequence: head.localSequence, retryAt: head.nextRetryAt };

      const operation = (await db.outbox.get(head.id)) as OutboxRecord | undefined;
      if (
        !operation ||
        !isClaimableTypedOutbox(operation) ||
        operation.actorId !== actorId ||
        operation.actorMembershipId !== head.actorMembershipId ||
        operation.localSequence !== head.localSequence ||
        operation.deviceId !== deviceId ||
        operation.attemptCount !== head.attemptCount ||
        operation.deliveryState !== head.deliveryState
      )
        return { kind: 'unsupported', localSequence: head.localSequence };
      const leaseExpiresAt = new Date(nowMs + leaseMs).toISOString();
      await db.outbox.update(head.id, {
        deliveryState: 'LEASED',
        leaseOwner: owner,
        leaseExpiresAt,
        attemptCount: head.attemptCount + 1,
        lastAttemptAt: nowIso,
        nextRetryAt: null,
        lastTransportClass: null,
        lastTransportMessageCode: null,
      });
      await db.deviceLaneMetadata.put(
        laneMetadataFor(operation, {
          deliveryState: 'LEASED',
          leaseExpiresAt,
          attemptCount: head.attemptCount + 1,
          nextRetryAt: null,
          localAttention: false,
          lastTransportClass: null,
          lastTransportMessageCode: null,
        }),
      );
      return {
        kind: 'claimed',
        operation: {
          ...operation,
          deliveryState: 'LEASED',
          leaseOwner: owner,
          leaseExpiresAt,
          attemptCount: head.attemptCount + 1,
          lastAttemptAt: nowIso,
          nextRetryAt: null,
          lastTransportClass: null,
          lastTransportMessageCode: null,
        },
      };
    },
  );
}

export async function setAwaitingDependencies(
  db: ShopLocalDatabase,
  shopId: string,
  operationId: string,
  owner: string,
  attemptCount: number,
): Promise<boolean> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  operationId = canonicalizeUuid(operationId, 'operationId');
  return db.transaction('rw', [db.outbox, db.deviceLaneMetadata], async () => {
    const row = await db.outbox.where('[shopId+operationId]').equals([shopId, operationId]).first();
    if (
      !row ||
      row.deliveryState !== 'LEASED' ||
      row.leaseOwner !== owner ||
      row.attemptCount !== attemptCount
    )
      return false;
    await db.outbox.update(row.id, {
      deliveryState: 'AWAITING_DEPENDENCIES',
      leaseOwner: null,
      leaseExpiresAt: null,
      nextRetryAt: null,
      lastTransportClass: null,
      lastTransportMessageCode: null,
    });
    await db.deviceLaneMetadata.put(
      laneMetadataFor(row, {
        deliveryState: 'AWAITING_DEPENDENCIES',
        leaseExpiresAt: null,
        nextRetryAt: null,
        localAttention: false,
        lastTransportClass: null,
        lastTransportMessageCode: null,
      }),
    );
    return true;
  });
}

export async function persistTransportFailure(
  db: ShopLocalDatabase,
  shopId: string,
  operationId: string,
  owner: string,
  attemptCount: number,
  input: {
    readonly retryAt: string | null;
    readonly failureClass: string;
    readonly messageCode: string;
    readonly retryable: boolean;
  },
): Promise<boolean> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  operationId = canonicalizeUuid(operationId, 'operationId');
  const retryAt = input.retryAt === null ? null : new Date(Date.parse(input.retryAt)).toISOString();
  return db.transaction('rw', [db.outbox, db.deviceLaneMetadata], async () => {
    const row = await db.outbox.where('[shopId+operationId]').equals([shopId, operationId]).first();
    if (
      !row ||
      row.deliveryState !== 'LEASED' ||
      row.leaseOwner !== owner ||
      row.attemptCount !== attemptCount
    )
      return false;
    await db.outbox.update(row.id, {
      deliveryState: 'QUEUED',
      leaseOwner: null,
      leaseExpiresAt: null,
      nextRetryAt: input.retryable ? retryAt : null,
      lastTransportClass: input.failureClass,
      lastTransportMessageCode: input.messageCode,
    });
    await db.deviceLaneMetadata.put(
      laneMetadataFor(row, {
        deliveryState: 'QUEUED',
        leaseExpiresAt: null,
        nextRetryAt: input.retryable ? retryAt : null,
        localAttention: input.failureClass === 'local_attention',
        lastTransportClass: input.failureClass,
        lastTransportMessageCode: input.messageCode,
      }),
    );
    return true;
  });
}

/** Preserves the physical claim while removing an unprovable row from the schedulable lane. */
export async function classifyLocalRecovery(
  db: ShopLocalDatabase,
  shopId: string,
  operationId: string,
  owner: string,
  attemptCount: number,
  code: string,
): Promise<boolean> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  operationId = canonicalizeUuid(operationId, 'operationId');
  if (!/^[a-z][a-z0-9_]{0,63}$/u.test(code)) throw new TypeError('Invalid recovery code.');
  return db.transaction('rw', [db.outbox, db.deviceLaneMetadata], async () => {
    const row = await db.outbox.where('[shopId+operationId]').equals([shopId, operationId]).first();
    if (
      !row ||
      row.deliveryState !== 'LEASED' ||
      row.leaseOwner !== owner ||
      row.attemptCount !== attemptCount
    )
      return false;
    await db.outbox.update(row.id, {
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
      leaseOwner: null,
      leaseExpiresAt: null,
      nextRetryAt: null,
      lastTransportClass: 'local_attention',
      lastTransportMessageCode: code,
    });
    await db.deviceLaneMetadata.put(
      laneMetadataFor(row, {
        deliveryState: 'LOCAL_RECOVERY',
        businessOutcome: 'NONE',
        leaseExpiresAt: null,
        nextRetryAt: null,
        localAttention: true,
        lastTransportClass: 'local_attention',
        lastTransportMessageCode: code,
      }),
    );
    return true;
  });
}

/** Classifies only the exact payload-free device head after server Owner authorization. */
export async function classifyOwnerRevokedHead(
  db: ShopLocalDatabase,
  expected: Pick<
    DeviceLaneRow,
    'operationId' | 'actorId' | 'actorMembershipId' | 'localSequence'
  > & {
    readonly shopId: string;
    readonly deviceId: string;
  },
  now = new Date().toISOString(),
): Promise<boolean> {
  const shopId = canonicalizeUuid(expected.shopId, 'shopId');
  const deviceId = canonicalizeUuid(expected.deviceId, 'deviceId');
  const operationId = canonicalizeUuid(expected.operationId, 'operationId');
  const actorId = canonicalizeUuid(expected.actorId, 'actorId');
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new TypeError('now must be a valid timestamp.');
  const membershipId = expected.actorMembershipId
    ? canonicalizeUuid(expected.actorMembershipId, 'actorMembershipId')
    : undefined;
  const finishMutation = beginLocalMutation();
  try {
    return await db.transaction('rw', [db.deviceLaneMetadata, db.outbox], async () => {
      const rows = await db.deviceLaneMetadata
        .where('[shopId+deviceId+localSequence]')
        .between([shopId, deviceId, 0], [shopId, deviceId, Number.MAX_SAFE_INTEGER])
        .toArray();
      const head = rows
        .filter(
          (row) => row.deliveryState !== 'DELIVERED' && row.deliveryState !== 'LOCAL_RECOVERY',
        )
        .sort((a, b) => a.localSequence - b.localSequence)[0];
      if (
        !head ||
        head.operationId !== operationId ||
        head.actorId !== actorId ||
        head.actorMembershipId !== membershipId ||
        head.localSequence !== expected.localSequence
      )
        return false;
      if (
        head.deliveryState === 'LEASED' &&
        head.leaseExpiresAt !== null &&
        Date.parse(head.leaseExpiresAt) > nowMs
      )
        return false;
      const code = 'revoked_actor_unavailable_owner_verified';
      const changed = await db.outbox.update(head.id, {
        deliveryState: 'LOCAL_RECOVERY',
        businessOutcome: 'NONE',
        leaseOwner: null,
        leaseExpiresAt: null,
        nextRetryAt: null,
        lastTransportClass: 'local_attention',
        lastTransportMessageCode: code,
      });
      if (changed !== 1) return false;
      await db.deviceLaneMetadata.put({
        ...head,
        deliveryState: 'LOCAL_RECOVERY',
        businessOutcome: 'NONE',
        leaseExpiresAt: null,
        nextRetryAt: null,
        localAttention: true,
        lastTransportClass: 'local_attention',
        lastTransportMessageCode: code,
      });
      return true;
    });
  } finally {
    finishMutation();
  }
}

export async function getDependencies(
  db: ShopLocalDatabase,
  shopId: string,
  operationId: string,
): Promise<DependencyRecord[]> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  operationId = canonicalizeUuid(operationId, 'operationId');
  return db.dependencies.where('[shopId+operationId]').equals([shopId, operationId]).toArray();
}

export async function getDependents(
  db: ShopLocalDatabase,
  shopId: string,
  prerequisiteOperationId: string,
): Promise<DependencyRecord[]> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  prerequisiteOperationId = canonicalizeUuid(prerequisiteOperationId, 'prerequisiteOperationId');
  return db.dependencies
    .where('[shopId+dependsOnOperationId]')
    .equals([shopId, prerequisiteOperationId])
    .toArray();
}

export async function listLegacyOutboxRowsForMigrationAttention(
  db: ShopLocalDatabase,
): Promise<unknown[]> {
  const rows = await db.outbox.toArray();
  return rows.filter((row) => !isClaimableTypedOutbox(row));
}

export async function recoverExpiredLeases(
  db: ShopLocalDatabase,
  now = new Date().toISOString(),
): Promise<number> {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new TypeError('now must be a valid timestamp.');
  return db.transaction('rw', [db.outbox, db.deviceLaneMetadata], async () => {
    const rows = await db.outbox.where('deliveryState').equals('LEASED').toArray();
    let count = 0;
    for (const row of rows)
      if (
        isRecognizableTypedOutbox(row) &&
        row.leaseExpiresAt !== null &&
        Date.parse(row.leaseExpiresAt) <= nowMs
      ) {
        const current = (await db.outbox.get(row.id)) as OutboxRecord | undefined;
        if (
          !current ||
          current.deliveryState !== 'LEASED' ||
          current.leaseOwner !== row.leaseOwner ||
          current.attemptCount !== row.attemptCount ||
          current.leaseExpiresAt === null ||
          Date.parse(current.leaseExpiresAt) > nowMs
        )
          continue;
        await db.outbox.update(row.id, {
          deliveryState: 'QUEUED',
          leaseOwner: null,
          leaseExpiresAt: null,
        });
        await db.deviceLaneMetadata.put(
          laneMetadataFor(row, {
            deliveryState: 'QUEUED',
            leaseExpiresAt: null,
          }),
        );
        count++;
      }
    return count;
  });
}
export async function releaseLease(
  db: ShopLocalDatabase,
  shopId: string,
  operationId: string,
  owner: string,
  attemptCount: number,
): Promise<void> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  operationId = canonicalizeUuid(operationId, 'operationId');
  await db.transaction('rw', [db.outbox, db.deviceLaneMetadata], async () => {
    const row = (await db.outbox
      .where('[shopId+operationId]')
      .equals([shopId, operationId])
      .first()) as OutboxRecord | undefined;
    if (
      !row ||
      row.deliveryState !== 'LEASED' ||
      row.leaseOwner !== owner ||
      row.attemptCount !== attemptCount
    )
      return;
    await db.outbox.update(row.id, {
      deliveryState: 'QUEUED',
      leaseOwner: null,
      leaseExpiresAt: null,
    });
    await db.deviceLaneMetadata.put(
      laneMetadataFor(row, {
        deliveryState: 'QUEUED',
        leaseExpiresAt: null,
      }),
    );
  });
}

export async function persistResult(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  operationId: string,
  response: unknown,
  leaseFence?: { readonly leaseOwner: string; readonly attemptCount: number },
): Promise<{ kind: 'persisted' | 'replay'; result: LocalResultRecord }> {
  const parsed = operationResultSchema.parse(response);
  if (parsed.state === 'awaiting_dependencies')
    throw new TypeError('Awaiting dependency receipts are not terminal results.');
  const canonicalShopId = canonicalizeUuid(shopId, 'shopId');
  const canonicalActorId = canonicalizeUuid(actorId, 'actorId');
  const canonicalOperationId = canonicalizeUuid(operationId, 'operationId');
  if (canonicalizeUuid(parsed.operationId, 'result.operationId') !== canonicalOperationId)
    throw new TypeError('Result operation ID does not match the local operation.');
  if (!/^[a-z][a-z0-9_]{0,127}$/u.test(parsed.code))
    throw new TypeError('Result code must be a bounded stable code.');
  const entityRefs = parsed.metadata.entity_refs?.map((ref) => ({
    type: ref.type,
    id: canonicalizeUuid(ref.id, 'result.entityRefs.id'),
  }));
  const result: LocalResultRecord = {
    id: recordId(canonicalShopId, canonicalOperationId),
    shopId: canonicalShopId,
    operationId: canonicalOperationId,
    businessOutcome: parsed.state.toUpperCase() as Exclude<OutboxRecord['businessOutcome'], 'NONE'>,
    resultCode: parsed.code,
    replayed: parsed.replayed,
    serverReceivedAt: utcTimestamp(parsed.receivedAt, 'result.receivedAt'),
    serverProcessedAt: utcTimestamp(parsed.processedAt, 'result.processedAt'),
    payloadHash: parsed.payloadHash.toLowerCase(),
    ...(entityRefs ? { entityRefs } : {}),
  };
  assertPrivatePayload(result);
  const finishMutation = beginLocalMutation();
  try {
    return await db.transaction(
      'rw',
      [db.outbox, db.operationResults, db.deviceLaneMetadata],
      async () => {
        const row = (await db.outbox
          .where('[shopId+operationId]')
          .equals([canonicalShopId, canonicalOperationId])
          .first()) as OutboxRecord | undefined;
        if (!row || row.actorId !== canonicalActorId)
          throw new Error('Operation not found in this actor/shop scope.');
        const prior = await db.operationResults
          .where('[shopId+operationId]')
          .equals([canonicalShopId, canonicalOperationId])
          .first();
        if (
          leaseFence &&
          (row.deliveryState !== 'LEASED' ||
            row.leaseOwner !== leaseFence.leaseOwner ||
            row.attemptCount !== leaseFence.attemptCount)
        )
          throw new StaleLeaseWriteError();
        if (prior) {
          const canonicalIdentity = (value: LocalResultRecord) => ({
            shopId: value.shopId,
            operationId: value.operationId,
            businessOutcome: value.businessOutcome,
            resultCode: value.resultCode,
            payloadHash: value.payloadHash ?? null,
            serverReceivedAt: value.serverReceivedAt,
            serverProcessedAt: value.serverProcessedAt,
            entityRefs: value.entityRefs ?? [],
          });
          if (
            canonicalJsonText(canonicalIdentity(prior)) ===
            canonicalJsonText(canonicalIdentity(result))
          )
            return { kind: 'replay', result: prior };
          throw new LocalResultConflictError();
        }
        if (
          row.deliveryState !== 'LEASED' ||
          !leaseFence ||
          row.leaseOwner !== leaseFence.leaseOwner ||
          row.attemptCount !== leaseFence.attemptCount
        )
          throw new StaleLeaseWriteError();
        if (row.businessOutcome !== 'NONE') throw new LocalResultConflictError();
        await db.operationResults.put(result);
        await db.outbox.update(row.id, {
          deliveryState: 'DELIVERED',
          businessOutcome: result.businessOutcome,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextRetryAt: null,
          lastTransportClass: null,
          lastTransportMessageCode: null,
        });
        await db.deviceLaneMetadata.put(
          laneMetadataFor(row, {
            deliveryState: 'DELIVERED',
            businessOutcome: result.businessOutcome,
            leaseExpiresAt: null,
            nextRetryAt: null,
            localAttention: false,
            lastTransportClass: null,
            lastTransportMessageCode: null,
          }),
        );
        return { kind: 'persisted', result };
      },
    );
  } finally {
    finishMutation();
  }
}

export async function dependencyState(
  db: ShopLocalDatabase,
  shopId: string,
  operationId: string,
): Promise<'ALL_ACCEPTED' | 'REJECTED' | 'NEEDS_ATTENTION' | 'UNRESOLVED'> {
  shopId = canonicalizeUuid(shopId, 'shopId');
  operationId = canonicalizeUuid(operationId, 'operationId');
  const edges = await db.dependencies
    .where('[shopId+operationId]')
    .equals([shopId, operationId])
    .toArray();
  if (!edges.length) return 'ALL_ACCEPTED';
  const statuses: Array<'accepted' | 'rejected' | 'needs_attention' | 'unresolved'> = [];
  for (const edge of edges) {
    const prerequisite = (await db.outbox
      .where('[shopId+operationId]')
      .equals([shopId, edge.dependsOnOperationId])
      .first()) as OutboxRecord | undefined;
    statuses.push(
      prerequisite?.businessOutcome === 'ACCEPTED'
        ? 'accepted'
        : prerequisite?.businessOutcome === 'REJECTED'
          ? 'rejected'
          : prerequisite?.businessOutcome === 'NEEDS_ATTENTION'
            ? 'needs_attention'
            : 'unresolved',
    );
  }
  const decision = evaluateDependencies(statuses);
  if (decision === 'failed') return statuses.includes('rejected') ? 'REJECTED' : 'NEEDS_ATTENTION';
  return decision === 'wait' ? 'UNRESOLVED' : 'ALL_ACCEPTED';
}
