import type { WorkerSavedItemStatus } from '../../routes/worker/saved-item-data';

/** Test-only Worker saved-item status with safe defaults (a queued, never-sent sale). */
export function savedItemStatusForTest(
  overrides: Partial<WorkerSavedItemStatus> = {},
): WorkerSavedItemStatus {
  return {
    operationId: '40000000-0000-4000-8000-000000000001',
    operationType: 'sale.create',
    typeLabel: 'Sale',
    createdAt: '2026-10-14T08:00:00.000Z',
    deliveryState: 'QUEUED',
    businessOutcome: 'NONE',
    headline: 'pending_sync',
    settlement: null,
    projectionAvailable: true,
    fault: null,
    claimConflict: false,
    journalFault: false,
    claimRegistered: false,
    envelopeReadable: true,
    openClaimAttempt: null,
    pendingRegistration: null,
    lastTransportMessageCode: null,
    tabletReference: '7F3A91-000042',
    countedAsAttention: false,
    totalCents: '1200',
    ...overrides,
  };
}
