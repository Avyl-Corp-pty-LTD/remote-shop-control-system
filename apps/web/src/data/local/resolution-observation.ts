import {
  selectEffectiveObservation,
  type EffectiveObservation,
  type StructuredFault,
} from '@avyl/sync';
import type { WorkerResolutionObservation } from '../remote/operation-resolution';
import { mergeResolutionObservation, resolutionSubjectKey } from '../remote/operation-resolution';
import type { ShopLocalDatabase } from './database';
import { accountBindingSchema } from './account-binding';
import { authContextSchema } from './auth-context';

export class ResolutionObservationScopeError extends Error {
  constructor() {
    super('Resolution observations are outside the active Worker device scope.');
    this.name = 'ResolutionObservationScopeError';
  }
}

export interface ObservationMergeResult {
  readonly operationId: string;
  readonly subjectKey: string;
  readonly alarm: string | null;
}

/**
 * Persists canonical observations atomically with the active Worker identity fence (design §9.3,
 * §9.4). Faults are structured, per subject and sticky: a faulted subject — or a row carrying a
 * legacy row-level fault — rejects further merges, and no write here ever clears a fault (F-11).
 */
export async function mergeWorkerResolutionObservations(
  db: ShopLocalDatabase,
  shopId: string,
  deviceId: string,
  generation: number,
  observations: readonly WorkerResolutionObservation[],
  observedAt: string = new Date().toISOString(),
): Promise<readonly ObservationMergeResult[]> {
  return db.transaction('rw', db.outbox, db.authContexts, db.accountBindings, async () => {
    const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
    const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
    if (
      !auth.success ||
      !binding.success ||
      auth.data.status !== 'authenticated' ||
      auth.data.operationalState !== 'ready' ||
      auth.data.generation !== generation ||
      auth.data.userId !== binding.data.userId ||
      binding.data.role !== 'worker' ||
      binding.data.status !== 'active' ||
      binding.data.shopId !== shopId ||
      binding.data.deviceId !== deviceId
    )
      throw new ResolutionObservationScopeError();
    const results: ObservationMergeResult[] = [];
    for (const observation of observations) {
      const subjectKey = resolutionSubjectKey(observation);
      const key = `${shopId}:${observation.operationId}`;
      const row = await db.outbox.get(key);
      if (
        !row ||
        row.shopId !== shopId ||
        row.deviceId !== deviceId ||
        row.actorId !== auth.data.userId
      ) {
        results.push({
          operationId: observation.operationId,
          subjectKey,
          alarm: 'resolution_observation_out_of_scope',
        });
        continue;
      }
      const observationsBySubject = { ...(row.resolutionObservations ?? {}) };
      const faultsBySubject = { ...(row.resolutionObservationFaults ?? {}) };
      if (
        faultsBySubject[subjectKey] !== undefined ||
        row.resolutionObservationFault !== undefined
      ) {
        results.push({
          operationId: observation.operationId,
          subjectKey,
          alarm: 'resolution_observation_faulted',
        });
        continue;
      }
      const legacy = row.resolutionObservation;
      let migratedLegacy = false;
      if (!Object.keys(observationsBySubject).length && legacy) {
        // A legacy value is re-keyed only on provable canonical identity; otherwise it is discarded
        // with no fault once keyed data arrives (design §9.4 client contract 5).
        if (observation.subjectKind === 'operation' && legacy.recordId === observation.recordId) {
          observationsBySubject[subjectKey] = {
            ...observation,
            subjectKind: 'operation',
            subjectId: observation.operationId,
          };
          migratedLegacy = true;
        }
      }
      const merged = mergeResolutionObservation(
        observationsBySubject[subjectKey] ?? null,
        observation,
      );
      if (merged.kind === 'stored') {
        observationsBySubject[subjectKey] = merged.value;
        await db.outbox.update(key, {
          resolutionObservations: observationsBySubject,
          resolutionObservation: undefined,
        });
        results.push({ operationId: observation.operationId, subjectKey, alarm: null });
      } else if (merged.kind === 'integrity_alarm') {
        const stored = merged.value;
        const fault: StructuredFault = {
          code: merged.code,
          subjectKind: observation.subjectKind,
          storedRecordId: stored?.recordId ?? null,
          storedSeq: stored?.resolutionSeq ?? null,
          incomingRecordId: observation.recordId,
          incomingSeq: observation.resolutionSeq,
          firstObservedAt: observedAt,
        };
        faultsBySubject[subjectKey] = fault;
        await db.outbox.update(key, {
          resolutionObservations: observationsBySubject,
          resolutionObservationFaults: faultsBySubject,
          resolutionObservation: undefined,
        });
        results.push({ operationId: observation.operationId, subjectKey, alarm: merged.code });
      } else {
        if (migratedLegacy)
          await db.outbox.update(key, {
            resolutionObservations: observationsBySubject,
            resolutionObservation: undefined,
          });
        results.push({ operationId: observation.operationId, subjectKey, alarm: null });
      }
    }
    return results;
  });
}

/**
 * The single merge result (design §8.3.1 step 3, F-14): the effective observation of each
 * post-merge row, read inside the caller's refresh transaction so the coordinator applies a new
 * verification, regression or conflict in the same refresh. No second merge runs.
 */
export async function readEffectiveObservations(
  db: ShopLocalDatabase,
  shopId: string,
  operationIds: readonly string[],
): Promise<ReadonlyMap<string, EffectiveObservation>> {
  const effective = new Map<string, EffectiveObservation>();
  for (const operationId of new Set(operationIds)) {
    const row = await db.outbox.get(`${shopId}:${operationId}`);
    if (row) effective.set(operationId, selectEffectiveObservation(row));
  }
  return effective;
}

export type ClaimRegistrationResult =
  | { readonly kind: 'registered' }
  | { readonly kind: 'already_registered' }
  | { readonly kind: 'conflict'; readonly claimConflictId: string };

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/**
 * Claim registration is metadata only; it deliberately leaves projection and outbox facts intact.
 * Guard (F-13): requires a LOCAL_RECOVERY own row and a lower-case UUID; a different existing
 * registration is never overwritten — the new id is recorded as `claimConflictId` instead.
 */
export async function recordLocalRecoveryClaimRegistration(
  db: ShopLocalDatabase,
  shopId: string,
  deviceId: string,
  generation: number,
  operationId: string,
  claimId: string,
): Promise<ClaimRegistrationResult> {
  if (!LOWER_UUID.test(claimId)) throw new ResolutionObservationScopeError();
  return db.transaction('rw', db.outbox, db.authContexts, db.accountBindings, async () => {
    const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
    const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
    const key = `${shopId}:${operationId}`;
    const row = await db.outbox.get(key);
    if (
      !auth.success ||
      !binding.success ||
      auth.data.status !== 'authenticated' ||
      auth.data.operationalState !== 'ready' ||
      auth.data.generation !== generation ||
      auth.data.userId !== binding.data.userId ||
      binding.data.role !== 'worker' ||
      binding.data.status !== 'active' ||
      binding.data.shopId !== shopId ||
      binding.data.deviceId !== deviceId ||
      !row ||
      row.shopId !== shopId ||
      row.deviceId !== deviceId ||
      row.actorId !== auth.data.userId ||
      row.deliveryState !== 'LOCAL_RECOVERY'
    )
      throw new ResolutionObservationScopeError();
    if (row.claimRegisteredId === claimId) return { kind: 'already_registered' };
    if (row.claimRegisteredId !== undefined) {
      if (row.claimConflictId !== claimId)
        await db.outbox.update(key, { claimConflictId: claimId });
      return { kind: 'conflict', claimConflictId: claimId };
    }
    await db.outbox.update(key, { claimRegisteredId: claimId });
    return { kind: 'registered' };
  });
}

/** Records a conflicting canonical claim (claim_key_conflict) for an own LOCAL_RECOVERY row. */
export async function recordLocalRecoveryClaimConflict(
  db: ShopLocalDatabase,
  shopId: string,
  deviceId: string,
  generation: number,
  operationId: string,
  claimId: string,
): Promise<void> {
  if (!LOWER_UUID.test(claimId)) throw new ResolutionObservationScopeError();
  await db.transaction('rw', db.outbox, db.authContexts, db.accountBindings, async () => {
    const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
    const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
    const key = `${shopId}:${operationId}`;
    const row = await db.outbox.get(key);
    if (
      !auth.success ||
      !binding.success ||
      auth.data.status !== 'authenticated' ||
      auth.data.operationalState !== 'ready' ||
      auth.data.generation !== generation ||
      binding.data.status !== 'active' ||
      binding.data.shopId !== shopId ||
      binding.data.deviceId !== deviceId ||
      !row ||
      row.actorId !== auth.data.userId ||
      row.deviceId !== deviceId ||
      row.deliveryState !== 'LOCAL_RECOVERY'
    )
      throw new ResolutionObservationScopeError();
    if (row.claimConflictId === undefined)
      await db.outbox.update(key, { claimConflictId: claimId });
  });
}
