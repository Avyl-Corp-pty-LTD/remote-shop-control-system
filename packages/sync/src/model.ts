import type { OperationEnvelopeV1 } from '@avyl/sync-contracts';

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
