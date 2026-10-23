import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { OutboxRecord, StructuredFault } from '@avyl/sync';
import { ShopLocalDatabase } from './database';
import {
  mergeWorkerResolutionObservations,
  readEffectiveObservations,
  recordLocalRecoveryClaimConflict,
  recordLocalRecoveryClaimRegistration,
  ResolutionObservationScopeError,
} from './resolution-observation';
import type { WorkerResolutionObservation } from '../remote/operation-resolution';

const shopId = '12000000-0000-4000-8000-000000000001';
const userId = '22000000-0000-4000-8000-000000000001';
const deviceId = '32000000-0000-4000-8000-000000000001';
const operationId = '42000000-0000-4000-8000-000000000001';
const claimId = '92000000-0000-4000-8000-000000000001';
const productA = '72000000-0000-4000-8000-00000000000a';
const productB = '72000000-0000-4000-8000-00000000000b';
const record = (n: number) => `52000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const op = (
  seq: number,
  recordNo: number,
  domains: ('cash' | 'inventory')[],
  products: string[],
): WorkerResolutionObservation => ({
  operationId,
  subjectKind: 'operation',
  subjectId: operationId,
  recordId: record(recordNo),
  resolutionSeq: seq,
  tier: 'verified',
  classifierVersion: 'rcss.resolution.exposure.v1',
  verifiedDomains: domains,
  verifiedProducts: products,
});
const claim = (
  seq: number,
  recordNo: number,
  domains: ('cash' | 'inventory')[],
  products: string[],
): WorkerResolutionObservation => ({
  ...op(seq, recordNo, domains, products),
  subjectKind: 'local_claim',
  subjectId: claimId,
});
const opKey = `operation:${operationId}`;
const claimKey = `local_claim:${claimId}`;

describe('Sprint 13.4 Phase 3 sticky faults and subject observations', () => {
  const databases: ShopLocalDatabase[] = [];
  async function setup(
    name = `observation-faults-${crypto.randomUUID()}`,
    delivery: OutboxRecord['deliveryState'] = 'DELIVERED',
  ) {
    const db = new ShopLocalDatabase(name);
    databases.push(db);
    await db.open();
    await db.authContexts.put({
      id: 'current',
      schemaVersion: 1,
      userId,
      status: 'authenticated',
      generation: 3,
      operationalState: 'ready',
      logoutIntent: 'none',
      signInAttempt: null,
    });
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId,
      shopId,
      membershipId: '62000000-0000-4000-8000-000000000001',
      role: 'worker',
      deviceId,
      enrollment: 'enrolled',
      verifiedAt: '2026-10-21T10:00:00+02:00',
      status: 'active',
      statusAt: '2026-10-21T10:00:00+02:00',
    });
    await db.outbox.put({
      id: `${shopId}:${operationId}`,
      operationId,
      shopId,
      actorId: userId,
      deviceId,
      deliveryState: delivery,
      businessOutcome: delivery === 'DELIVERED' ? 'NEEDS_ATTENTION' : 'NONE',
    } as unknown as OutboxRecord);
    return db;
  }
  const merge = (db: ShopLocalDatabase, batch: WorkerResolutionObservation[]) =>
    mergeWorkerResolutionObservations(db, shopId, deviceId, 3, batch, '2026-10-22T08:00:00.000Z');
  const effective = async (db: ShopLocalDatabase) =>
    (await readEffectiveObservations(db, shopId, [operationId])).get(operationId)!;
  const row = async (db: ShopLocalDatabase) => (await db.outbox.get(`${shopId}:${operationId}`))!;
  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        if (!db.outdated) await db.delete();
      }),
    );
  });

  it('FLT-T1 a conflict persists a structured fault that survives reload', async () => {
    const db = await setup();
    await merge(db, [op(1, 1, ['inventory'], [productA])]);
    expect(await merge(db, [op(1, 2, ['inventory'], [productA])])).toEqual([
      { operationId, subjectKey: opKey, alarm: 'resolution_observation_conflict' },
    ]);
    db.close();
    await db.open();
    expect((await row(db)).resolutionObservationFaults?.[opKey]).toEqual({
      code: 'resolution_observation_conflict',
      subjectKind: 'operation',
      storedRecordId: record(1),
      storedSeq: 1,
      incomingRecordId: record(2),
      incomingSeq: 1,
      firstObservedAt: '2026-10-22T08:00:00.000Z',
    } satisfies StructuredFault);
  });

  it('FLT-T2/FLT-T4 a regression stays; a later superset is rejected and never clears it', async () => {
    const db = await setup();
    await merge(db, [op(1, 1, ['inventory'], [productA])]);
    await merge(db, [op(2, 2, [], [])]);
    expect(await merge(db, [op(3, 3, ['cash', 'inventory'], [productA, productB])])).toEqual([
      { operationId, subjectKey: opKey, alarm: 'resolution_observation_faulted' },
    ]);
    expect((await row(db)).resolutionObservations?.[opKey]?.resolutionSeq).toBe(1);
    expect((await row(db)).resolutionObservationFaults?.[opKey]).toMatchObject({
      code: 'resolution_regression_observed',
      storedSeq: 1,
      incomingSeq: 2,
    });
  });

  it('F-11 a legacy row-level fault is sticky: merges are refused and nothing clears it', async () => {
    const db = await setup();
    await db.outbox.update(`${shopId}:${operationId}`, {
      resolutionObservationFault: 'resolution_regression_observed',
    });
    expect(await merge(db, [claim(1, 1, ['cash'], [])])).toEqual([
      { operationId, subjectKey: claimKey, alarm: 'resolution_observation_faulted' },
    ]);
    expect((await row(db)).resolutionObservationFault).toBe('resolution_regression_observed');
    expect(await effective(db)).toMatchObject({ source: 'none', verifiedDomains: [] });
  });

  it('FLT-T3 conflict keeps the stored clearing; regression counts every effect', async () => {
    const conflicted = await setup();
    await merge(conflicted, [op(1, 1, ['inventory'], [productA])]);
    await merge(conflicted, [op(1, 2, [], [])]);
    expect(await effective(conflicted)).toMatchObject({ verifiedProducts: [productA] });
    const regressed = await setup();
    await merge(regressed, [op(1, 1, ['inventory'], [productA])]);
    await merge(regressed, [op(2, 2, [], [])]);
    expect(await effective(regressed)).toMatchObject({ source: 'none', verifiedProducts: [] });
  });

  it('FLT-T9 a fault on one device does not affect another device database', async () => {
    const first = await setup();
    const second = await setup();
    await merge(first, [op(1, 1, ['inventory'], [productA])]);
    await merge(first, [op(2, 2, [], [])]);
    await merge(second, [op(1, 1, ['inventory'], [productA])]);
    expect((await row(second)).resolutionObservationFaults).toBeUndefined();
    expect(await effective(second)).toMatchObject({ verifiedProducts: [productA] });
  });

  it('FLT-T10/CLS-D1 a regression on the operation subject suppresses clearing the claim subject verified', async () => {
    const db = await setup();
    await merge(db, [op(1, 1, ['inventory'], [productA]), claim(1, 2, ['cash'], [])]);
    await merge(db, [op(2, 3, [], [])]);
    expect(await effective(db)).toMatchObject({
      source: 'none',
      verifiedDomains: [],
      verifiedProducts: [],
    });
  });

  it('OBS-T1/OBS-T2 subjects sharing an operationId are stored separately; their sequences are never compared', async () => {
    const db = await setup();
    expect(
      await merge(db, [op(3, 1, ['inventory'], [productA]), claim(1, 2, ['cash'], [])]),
    ).toEqual([
      { operationId, subjectKey: opKey, alarm: null },
      { operationId, subjectKey: claimKey, alarm: null },
    ]);
    expect(Object.keys((await row(db)).resolutionObservations ?? {}).sort()).toEqual(
      [claimKey, opKey].sort(),
    );
    expect((await row(db)).resolutionObservationFaults).toBeUndefined();
  });

  it('OBS-T3 an equal sequence with a different record faults only that subject', async () => {
    const db = await setup();
    await merge(db, [op(1, 1, ['inventory'], [productA]), claim(1, 2, ['cash'], [])]);
    await merge(db, [claim(1, 3, ['cash'], [])]);
    expect(Object.keys((await row(db)).resolutionObservationFaults ?? {})).toEqual([claimKey]);
    expect(await merge(db, [op(2, 4, ['inventory', 'cash'], [productA])])).toEqual([
      { operationId, subjectKey: opKey, alarm: null },
    ]);
  });

  it("OBS-T4/J-T35 union: an operation-subject superset keeps the claim subject's cash clearing", async () => {
    const db = await setup();
    await merge(db, [op(1, 1, ['inventory'], [productA]), claim(1, 2, ['cash'], [])]);
    expect(await effective(db)).toMatchObject({
      verifiedDomains: ['cash', 'inventory'],
      verifiedProducts: [productA],
    });
    await merge(db, [op(2, 3, ['inventory'], [productA, productB])]);
    expect(await effective(db)).toMatchObject({
      verifiedDomains: ['cash', 'inventory'],
      verifiedProducts: [productA, productB],
    });
  });

  it('OBS-T5 a regression on one subject suppresses all clearing for the row (no bypass)', async () => {
    const db = await setup();
    await merge(db, [op(1, 1, ['inventory'], [productA]), claim(1, 2, ['cash'], [])]);
    await merge(db, [claim(2, 3, [], [])]);
    expect((await effective(db)).source).toBe('none');
  });

  it('OBS-T6 a legacy single observation is re-keyed on identity or discarded with no fault', async () => {
    const legacy = {
      operationId,
      recordId: record(1),
      resolutionSeq: 1,
      verifiedDomains: ['cash'] as const,
      verifiedProducts: [],
      classifierVersion: 'rcss.resolution.exposure.v1' as const,
    };
    const rekeyed = await setup();
    await rekeyed.outbox.update(`${shopId}:${operationId}`, {
      resolutionObservation: { ...legacy, verifiedDomains: ['cash'] },
    });
    await merge(rekeyed, [op(1, 1, ['cash'], [])]);
    expect((await row(rekeyed)).resolutionObservations?.[opKey]?.recordId).toBe(record(1));
    expect((await row(rekeyed)).resolutionObservation).toBeUndefined();
    const discarded = await setup();
    await discarded.outbox.update(`${shopId}:${operationId}`, {
      resolutionObservation: { ...legacy, verifiedDomains: ['cash'], recordId: record(9) },
    });
    expect(await effective(discarded)).toMatchObject({ verifiedDomains: ['cash'] });
    await merge(discarded, [claim(1, 2, ['inventory'], [productA])]);
    expect((await row(discarded)).resolutionObservation).toBeUndefined();
    expect((await row(discarded)).resolutionObservationFaults).toBeUndefined();
    expect(await effective(discarded)).toMatchObject({
      verifiedDomains: ['inventory'],
      verifiedProducts: [productA],
    });
  });

  it('CLS-D2 a conflict freezes the stored observation: a later addition on that subject stays counted', async () => {
    const db = await setup();
    await merge(db, [op(1, 1, ['inventory'], [productA]), claim(1, 2, ['cash'], [])]);
    await merge(db, [op(1, 3, ['inventory'], [productA])]);
    expect(await merge(db, [op(2, 4, ['inventory'], [productA, productB])])).toEqual([
      { operationId, subjectKey: opKey, alarm: 'resolution_observation_faulted' },
    ]);
    expect(await effective(db)).toMatchObject({
      verifiedDomains: ['cash', 'inventory'],
      verifiedProducts: [productA],
    });
  });

  it('J-T34 per-subject sequence disagreement produces no fault', async () => {
    const db = await setup();
    await merge(db, [claim(1, 2, ['cash'], [])]);
    await merge(db, [op(3, 1, ['inventory'], [productA])]);
    expect((await row(db)).resolutionObservationFaults).toBeUndefined();
  });

  it('F-13 claim registration requires an own LOCAL_RECOVERY row and never overwrites a different claim', async () => {
    const notRecovery = await setup();
    await expect(
      recordLocalRecoveryClaimRegistration(notRecovery, shopId, deviceId, 3, operationId, claimId),
    ).rejects.toBeInstanceOf(ResolutionObservationScopeError);
    const db = await setup(undefined, 'LOCAL_RECOVERY');
    await expect(
      recordLocalRecoveryClaimRegistration(db, shopId, deviceId, 3, operationId, 'NOT-A-UUID'),
    ).rejects.toBeInstanceOf(ResolutionObservationScopeError);
    expect(
      await recordLocalRecoveryClaimRegistration(db, shopId, deviceId, 3, operationId, claimId),
    ).toEqual({ kind: 'registered' });
    expect(
      await recordLocalRecoveryClaimRegistration(db, shopId, deviceId, 3, operationId, claimId),
    ).toEqual({ kind: 'already_registered' });
    const other = '92000000-0000-4000-8000-000000000002';
    expect(
      await recordLocalRecoveryClaimRegistration(db, shopId, deviceId, 3, operationId, other),
    ).toEqual({ kind: 'conflict', claimConflictId: other });
    expect(await row(db)).toMatchObject({
      claimRegisteredId: claimId,
      claimConflictId: other,
      deliveryState: 'LOCAL_RECOVERY',
    });
    const conflict = await setup(undefined, 'LOCAL_RECOVERY');
    await recordLocalRecoveryClaimConflict(conflict, shopId, deviceId, 3, operationId, other);
    expect((await row(conflict)).claimConflictId).toBe(other);
    expect((await row(conflict)).claimRegisteredId).toBeUndefined();
  });
});
