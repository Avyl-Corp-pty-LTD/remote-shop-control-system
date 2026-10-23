import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { OutboxRecord } from '@avyl/sync';
import {
  ORACLE_IDS,
  SUBJECT_MERGE_V1_SCENARIOS,
  SUBJECT_SELECTION_V1_SCENARIOS,
  type SubjectMergeScenario,
  type SubjectObservationFact,
  type SubjectSelectionScenario,
} from '../../../../packages/sync/src/__fixtures__/projection-oracle-v1';
import { ShopLocalDatabase } from '../data/local/database';
import {
  mergeWorkerResolutionObservations,
  ResolutionObservationScopeError,
} from '../data/local/resolution-observation';
import { toSanitizedProjectionInputs } from './projection-input-repository';

// Adapters bind the frozen scenarios to the accepted Sprint 13.3 modules. A Phase 3 refactor
// may change these adapters (for example to read a structured fault's `code`). It may not change
// the scenarios or their expected values without a re-issued G3 manifest.

const I = ORACLE_IDS;
const userId = '20000000-0000-4000-8000-000000000001';
const otherUserId = '20000000-0000-4000-8000-000000000002';
const deviceId = '30000000-0000-4000-8000-000000000001';
const membershipId = '60000000-0000-4000-8000-000000000001';

function observation(fact: SubjectObservationFact) {
  return {
    operationId: I.op1,
    subjectKind: fact.subjectKind,
    subjectId: fact.subjectId,
    recordId: fact.recordId,
    resolutionSeq: fact.resolutionSeq,
    tier: fact.tier,
    classifierVersion: 'rcss.resolution.exposure.v1' as const,
    verifiedDomains: [...fact.verifiedDomains],
    verifiedProducts: [...fact.verifiedProducts],
  };
}

function storedRow(row: SubjectSelectionScenario['storedRow']): Record<string, unknown> {
  return {
    id: `${I.shop}:${I.op1}`,
    envelopeVersion: 1,
    operationId: I.op1,
    operationType: 'expense.record',
    payloadVersion: 2,
    shopId: I.shop,
    actorId: userId,
    actorMembershipId: membershipId,
    deviceId,
    localSequence: 1,
    shopSessionId: I.currentSession,
    clientCreatedAt: '2026-10-20T10:00:00.000Z',
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      expenseId: '80000000-0000-4000-8000-000000000001',
      categoryCode: 'supplies',
      description: 'Oracle',
      amountCents: '500',
      paymentSource: 'till_cash',
    },
    authorityVerifiedAt: null,
    deliveryState: 'DELIVERED',
    businessOutcome: 'NEEDS_ATTENTION',
    leaseOwner: null,
    leaseExpiresAt: null,
    attemptCount: 1,
    nextRetryAt: null,
    lastAttemptAt: null,
    lastTransportClass: null,
    lastTransportMessageCode: null,
    createdAt: '2026-10-20T10:00:00.000Z',
    ...(row.subjects.length
      ? {
          resolutionObservations: Object.fromEntries(
            row.subjects.map((fact) => [
              `${fact.subjectKind}:${fact.subjectId}`,
              observation(fact),
            ]),
          ),
        }
      : {}),
    ...(row.subjectFaults ? { resolutionObservationFaults: row.subjectFaults } : {}),
    ...(row.legacyObservation ? { resolutionObservation: row.legacyObservation } : {}),
    ...(row.legacyRegressionFault
      ? { resolutionObservationFault: 'resolution_regression_observed' }
      : {}),
  };
}

/** Accepted 13.3 selection: `toSanitizedProjectionInput`'s effective observation. */
function selectVerifiedSets(row: SubjectSelectionScenario['storedRow']) {
  const [operation] = toSanitizedProjectionInputs([storedRow(row)], []);
  const effective = operation?.safeInput?.resolutionObservation;
  return {
    verifiedDomains: [...(effective?.verifiedDomains ?? [])].sort(),
    verifiedProducts: [...(effective?.verifiedProducts ?? [])].sort(),
  };
}

describe('projection oracle v1 — subject selection (F-10, accepted contract)', () => {
  for (const scenario of SUBJECT_SELECTION_V1_SCENARIOS) {
    it(scenario.id, () => {
      expect(selectVerifiedSets(scenario.storedRow)).toEqual({
        verifiedDomains: [...scenario.expected.verifiedDomains].sort(),
        verifiedProducts: [...scenario.expected.verifiedProducts].sort(),
      });
    });
  }
});

describe('projection oracle v1 — subject merge (F-10, accepted contract)', () => {
  const databases: ShopLocalDatabase[] = [];
  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        if (!db.outdated) await db.delete();
      }),
    );
  });

  async function setup(scenario: SubjectMergeScenario) {
    const db = new ShopLocalDatabase(`projection-oracle-subjects-${crypto.randomUUID()}`);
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
      shopId: I.shop,
      membershipId,
      role: 'worker',
      deviceId,
      enrollment: 'enrolled',
      verifiedAt: '2026-10-21T10:00:00+02:00',
      status: scenario.binding === 'revoked' ? 'revoked' : 'active',
      statusAt: '2026-10-21T10:00:00+02:00',
    });
    const row = {
      id: `${I.shop}:${I.op1}`,
      operationId: I.op1,
      shopId: I.shop,
      actorId: scenario.binding === 'other_actor_row' ? otherUserId : userId,
      deviceId,
      deliveryState: 'DELIVERED',
      businessOutcome: 'NEEDS_ATTENTION',
      ...(scenario.initialLegacyObservation
        ? { resolutionObservation: scenario.initialLegacyObservation }
        : {}),
    } as unknown as OutboxRecord;
    await db.outbox.put(row);
    return db;
  }

  for (const scenario of SUBJECT_MERGE_V1_SCENARIOS) {
    it(scenario.id, async () => {
      const db = await setup(scenario);
      const expected = scenario.expected;
      if (expected.kind === 'refused') {
        const attempt = mergeWorkerResolutionObservations(
          db,
          I.shop,
          deviceId,
          3,
          scenario.deliveries[0]!.map(observation),
        );
        if (expected.reason === 'scope')
          await expect(attempt).rejects.toBeInstanceOf(ResolutionObservationScopeError);
        else await expect(attempt).rejects.toThrow();
        const row = await db.outbox.get(`${I.shop}:${I.op1}`);
        expect(row?.resolutionObservations).toBeUndefined();
        expect(row?.resolutionObservationFaults).toBeUndefined();
        return;
      }
      const alarms: (string | null)[][] = [];
      for (const delivery of scenario.deliveries) {
        const results = await mergeWorkerResolutionObservations(
          db,
          I.shop,
          deviceId,
          3,
          delivery.map(observation),
        );
        alarms.push(results.map((result) => result.alarm));
      }
      expect(alarms).toEqual(expected.alarms);
      const row = await db.outbox.get(`${I.shop}:${I.op1}`);
      const stored = Object.fromEntries(
        Object.entries(row?.resolutionObservations ?? {}).map(([key, value]) => [
          key,
          { resolutionSeq: value!.resolutionSeq, recordId: value!.recordId },
        ]),
      );
      expect(stored).toEqual(expected.stored);
      // Adapter (Phase 3, design §9.3): structured faults are compared by their code.
      const faults = Object.fromEntries(
        Object.entries(row?.resolutionObservationFaults ?? {}).map(([subject, fault]) => [
          subject,
          typeof fault === 'string' ? fault : fault?.code,
        ]),
      );
      expect(faults).toEqual(expected.faults);
      expect(row?.resolutionObservation !== undefined).toBe(expected.legacyRetained);
    });
  }
});
