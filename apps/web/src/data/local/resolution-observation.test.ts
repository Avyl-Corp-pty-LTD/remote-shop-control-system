import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import {
  mergeWorkerResolutionObservations,
  recordLocalRecoveryClaimRegistration,
  ResolutionObservationScopeError,
} from './resolution-observation';
import type { OutboxRecord } from '@avyl/sync';
import type { WorkerResolutionObservation } from '../remote/operation-resolution';

const shopId = '10000000-0000-4000-8000-000000000001';
const userId = '20000000-0000-4000-8000-000000000001';
const deviceId = '30000000-0000-4000-8000-000000000001';
const operationId = '40000000-0000-4000-8000-000000000001';
const observation: WorkerResolutionObservation = {
  operationId,
  subjectKind: 'operation',
  subjectId: operationId,
  recordId: '50000000-0000-4000-8000-000000000001',
  resolutionSeq: 1,
  tier: 'verified',
  classifierVersion: 'rcss.resolution.exposure.v1',
  verifiedDomains: ['cash'],
  verifiedProducts: [],
};
const claimObservation: WorkerResolutionObservation = {
  ...observation,
  subjectKind: 'local_claim',
  subjectId: '90000000-0000-4000-8000-000000000001',
  recordId: '50000000-0000-4000-8000-000000000002',
  verifiedDomains: ['inventory'],
  verifiedProducts: ['70000000-0000-4000-8000-000000000001'],
};

describe('local Worker resolution observation storage', () => {
  const databases: ShopLocalDatabase[] = [];
  async function setup() {
    const db = new ShopLocalDatabase(`resolution-observation-${crypto.randomUUID()}`);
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
      membershipId: '60000000-0000-4000-8000-000000000001',
      role: 'worker',
      deviceId,
      enrollment: 'enrolled',
      verifiedAt: '2026-10-21T10:00:00+02:00',
      status: 'active',
      statusAt: '2026-10-21T10:00:00+02:00',
    });
    const row = {
      id: `${shopId}:${operationId}`,
      operationId,
      shopId,
      actorId: userId,
      deviceId,
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
    } as unknown as OutboxRecord;
    await db.outbox.put(row);
    return db;
  }
  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        if (!db.outdated) await db.delete();
      }),
    );
  });

  it('stores operation and claim sequence 1 separately without a false conflict', async () => {
    const db = await setup();
    expect(
      await mergeWorkerResolutionObservations(db, shopId, deviceId, 3, [
        observation,
        claimObservation,
      ]),
    ).toEqual([
      { operationId, subjectKey: `operation:${operationId}`, alarm: null },
      { operationId, subjectKey: `local_claim:${claimObservation.subjectId}`, alarm: null },
    ]);
    expect((await db.outbox.get(`${shopId}:${operationId}`))?.resolutionObservations).toEqual({
      [`operation:${operationId}`]: observation,
      [`local_claim:${claimObservation.subjectId}`]: claimObservation,
    });
  });

  it('handles a higher sequence on one subject, duplicate delivery and out-of-order delivery independently', async () => {
    const db = await setup();
    const newerOperation: WorkerResolutionObservation = {
      ...observation,
      recordId: '50000000-0000-4000-8000-000000000003',
      resolutionSeq: 2,
      verifiedDomains: ['cash', 'inventory'],
    };
    await mergeWorkerResolutionObservations(db, shopId, deviceId, 3, [
      observation,
      claimObservation,
    ]);
    expect(
      await mergeWorkerResolutionObservations(db, shopId, deviceId, 3, [
        claimObservation,
        observation,
        newerOperation,
      ]),
    ).toEqual([
      { operationId, subjectKey: `local_claim:${claimObservation.subjectId}`, alarm: null },
      { operationId, subjectKey: `operation:${operationId}`, alarm: null },
      { operationId, subjectKey: `operation:${operationId}`, alarm: null },
    ]);
    const stored = (await db.outbox.get(`${shopId}:${operationId}`))?.resolutionObservations;
    expect(stored?.[`operation:${operationId}`]?.resolutionSeq).toBe(2);
    expect(stored?.[`local_claim:${claimObservation.subjectId}`]?.resolutionSeq).toBe(1);
  });

  it('records genuine same-subject conflicts and regressions against only that subject', async () => {
    const db = await setup();
    await mergeWorkerResolutionObservations(db, shopId, deviceId, 3, [
      observation,
      claimObservation,
    ]);
    const conflict = { ...observation, recordId: '50000000-0000-4000-8000-000000000003' };
    expect(await mergeWorkerResolutionObservations(db, shopId, deviceId, 3, [conflict])).toEqual([
      {
        operationId,
        subjectKey: `operation:${operationId}`,
        alarm: 'resolution_observation_conflict',
      },
    ]);
    const regressed = {
      ...claimObservation,
      recordId: '50000000-0000-4000-8000-000000000004',
      resolutionSeq: 2,
      verifiedDomains: [] as ('cash' | 'inventory')[],
      verifiedProducts: [],
    };
    expect(await mergeWorkerResolutionObservations(db, shopId, deviceId, 3, [regressed])).toEqual([
      {
        operationId,
        subjectKey: `local_claim:${claimObservation.subjectId}`,
        alarm: 'resolution_regression_observed',
      },
    ]);
    // Sprint 13.4 §9.3: faults are stored as sticky structured faults; the codes are unchanged.
    const faults =
      (await db.outbox.get(`${shopId}:${operationId}`))?.resolutionObservationFaults ?? {};
    expect(
      Object.fromEntries(
        Object.entries(faults).map(([key, value]) => [
          key,
          typeof value === 'string' ? value : value?.code,
        ]),
      ),
    ).toEqual({
      [`operation:${operationId}`]: 'resolution_observation_conflict',
      [`local_claim:${claimObservation.subjectId}`]: 'resolution_regression_observed',
    });
  });

  it('rekeys a matching legacy operation observation and discards a nonmatching legacy value', async () => {
    const db = await setup();
    await db.outbox.update(`${shopId}:${operationId}`, {
      resolutionObservation: {
        operationId,
        recordId: observation.recordId,
        resolutionSeq: 1,
        verifiedDomains: ['cash'],
        verifiedProducts: [],
        classifierVersion: 'rcss.resolution.exposure.v1',
      },
    });
    await mergeWorkerResolutionObservations(db, shopId, deviceId, 3, [observation]);
    expect(
      (await db.outbox.get(`${shopId}:${operationId}`))?.resolutionObservations?.[
        `operation:${operationId}`
      ],
    ).toEqual(observation);
    expect(
      (await db.outbox.get(`${shopId}:${operationId}`))?.resolutionObservation,
    ).toBeUndefined();
    const db2 = await setup();
    await db2.outbox.update(`${shopId}:${operationId}`, {
      resolutionObservation: {
        ...observation,
        recordId: '50000000-0000-4000-8000-000000000099',
      } as never,
    });
    await mergeWorkerResolutionObservations(db2, shopId, deviceId, 3, [observation]);
    expect(
      (await db2.outbox.get(`${shopId}:${operationId}`))?.resolutionObservations?.[
        `operation:${operationId}`
      ],
    ).toEqual(observation);
    expect(
      (await db2.outbox.get(`${shopId}:${operationId}`))?.resolutionObservation,
    ).toBeUndefined();
  });

  it('keeps regression faults sticky and rejects stale identity generations', async () => {
    const db = await setup();
    const first: WorkerResolutionObservation = {
      ...observation,
      verifiedDomains: ['cash', 'inventory'],
      verifiedProducts: ['70000000-0000-4000-8000-000000000001'],
    };
    await mergeWorkerResolutionObservations(db, shopId, deviceId, 3, [first]);
    const regressed = {
      ...first,
      recordId: '50000000-0000-4000-8000-000000000002',
      resolutionSeq: 2,
      verifiedDomains: ['cash'] as ('cash' | 'inventory')[],
      verifiedProducts: [],
    };
    expect(
      await mergeWorkerResolutionObservations(db, shopId, deviceId, 3, [regressed]),
    ).toMatchObject([{ alarm: 'resolution_regression_observed' }]);
    expect(await mergeWorkerResolutionObservations(db, shopId, deviceId, 3, [first])).toMatchObject(
      [{ alarm: 'resolution_observation_faulted' }],
    );
    await expect(
      mergeWorkerResolutionObservations(db, shopId, deviceId, 2, [observation]),
    ).rejects.toBeInstanceOf(ResolutionObservationScopeError);
  });

  it('rejects unauthorized device scope and records claim registration without changing delivery state', async () => {
    const db = await setup();
    await expect(
      mergeWorkerResolutionObservations(db, shopId, '30000000-0000-4000-8000-000000000099', 3, [
        observation,
      ]),
    ).rejects.toBeInstanceOf(ResolutionObservationScopeError);
    await recordLocalRecoveryClaimRegistration(
      db,
      shopId,
      deviceId,
      3,
      operationId,
      '80000000-0000-4000-8000-000000000001',
    );
    const row = await db.outbox.get(`${shopId}:${operationId}`);
    expect(row?.claimRegisteredId).toBe('80000000-0000-4000-8000-000000000001');
    expect(row?.deliveryState).toBe('LOCAL_RECOVERY');
  });
});
