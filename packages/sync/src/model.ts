import type { OperationEnvelopeV1 } from '@avyl/sync-contracts';
import type { StructuredFault } from './settlement';

export const DELIVERY_STATES = [
  'QUEUED',
  'LEASED',
  'AWAITING_DEPENDENCIES',
  'DELIVERED',
  'LOCAL_RECOVERY',
] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];
export const BUSINESS_OUTCOMES = ['NONE', 'ACCEPTED', 'REJECTED', 'NEEDS_ATTENTION'] as const;
export type BusinessOutcome = (typeof BUSINESS_OUTCOMES)[number];
export type ResolutionSubjectKind = 'operation' | 'local_claim';
export type ResolutionSubjectKey = `${ResolutionSubjectKind}:${string}`;
export interface ResolutionObservation {
  readonly operationId: string;
  readonly subjectKind: ResolutionSubjectKind;
  readonly subjectId: string;
  readonly recordId: string;
  readonly resolutionSeq: number;
  readonly tier: 'verified' | 'acknowledged' | 'unresolved';
  readonly verifiedDomains: readonly ('inventory' | 'cash')[];
  readonly verifiedProducts: readonly string[];
  readonly classifierVersion: 'rcss.resolution.exposure.v1';
}
export interface EffectiveResolutionObservation {
  readonly verifiedDomains: readonly ('inventory' | 'cash')[];
  readonly verifiedProducts: readonly string[];
}

export interface OutboxRecord extends OperationEnvelopeV1 {
  readonly id: string;
  /** Local provenance only; deliberately excluded from the immutable server envelope. */
  readonly actorMembershipId?: string;
  /**
   * Local-only authority provenance. New rows require the verified binding timestamp;
   * legacy rows preserve an unavailable value as null after the local upgrade.
   */
  readonly authorityVerifiedAt: string | null;
  deliveryState: DeliveryState;
  businessOutcome: BusinessOutcome;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  attemptCount: number;
  nextRetryAt: string | null;
  lastAttemptAt: string | null;
  lastTransportClass: string | null;
  lastTransportMessageCode: string | null;
  readonly createdAt: string;
  /** Local projection inclusion proof; never part of the immutable server envelope/result. */
  observedPhysicalDomains?: readonly ('inventory' | 'cash')[];
  /** Per-subject observations; the legacy singular value is migrated on first keyed delivery. */
  resolutionObservations?: Readonly<Partial<Record<ResolutionSubjectKey, ResolutionObservation>>>;
  /**
   * Sticky per-subject faults (design §9.3). 13.4 writes structured faults; a 13.3 string code is
   * read as the structured fault with null identities. No action, observation or timer clears one.
   */
  resolutionObservationFaults?: Readonly<
    Partial<
      Record<
        ResolutionSubjectKey,
        StructuredFault | 'resolution_observation_conflict' | 'resolution_regression_observed'
      >
    >
  >;
  /** Legacy v1 fields retained so old rows can be migrated conservatively. */
  resolutionObservation?: Omit<ResolutionObservation, 'subjectKind' | 'subjectId' | 'tier'>;
  /** Legacy row-level fault: read as a regression fault for every subject; never cleared (F-11). */
  resolutionObservationFault?: 'resolution_regression_observed' | StructuredFault;
  /** Claim registration is administrative metadata; it never clears projected effects. */
  claimRegisteredId?: string;
  /** A different canonical claim refused registration over `claimRegisteredId` (F-13). */
  claimConflictId?: string;
}

export interface OperationResultRecord {
  readonly shopId: string;
  readonly operationId: string;
  readonly businessOutcome: Exclude<BusinessOutcome, 'NONE'>;
  readonly resultCode: string;
  readonly replayed: boolean;
  readonly serverReceivedAt: string;
  readonly serverProcessedAt: string;
  readonly payloadHash?: string;
  readonly entityRefs?: readonly { type: string; id: string }[];
}

export const SNAPSHOT_RESOURCE_TYPES = [
  'catalogue',
  'session',
  'inventory',
  'cash',
  'operational_reference',
  'worker_projection',
] as const;
export interface SnapshotRecord {
  readonly id: string;
  readonly shopId: string;
  readonly resourceType: (typeof SNAPSHOT_RESOURCE_TYPES)[number];
  readonly payload: unknown;
  readonly fetchedAt: string;
  readonly operationIds?: readonly string[];
  /** Explicit snapshot contract version; a record without it is a version 1 (legacy) snapshot. */
  readonly contractVersion?: 1 | 2;
}
