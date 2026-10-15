import { canonicalizeUuid } from '@avyl/sync';
import { getRuntimeId } from '../../offline/browser-coordination';

export interface RuntimeOfflineCreationGrant {
  readonly runtimeId: string;
  readonly userId: string;
  readonly membershipId: string;
  readonly shopId: string;
  readonly deviceId: string;
  readonly role: 'owner' | 'worker';
  readonly generation: number;
  readonly verifiedAt: string;
}

let currentGrant: RuntimeOfflineCreationGrant | null = null;

/** Called only after the complete online membership and device verification transaction succeeds. */
export function grantRuntimeOfflineCreation(
  input: Omit<RuntimeOfflineCreationGrant, 'runtimeId'>,
): void {
  currentGrant = {
    ...input,
    userId: canonicalizeUuid(input.userId, 'grant.userId'),
    membershipId: canonicalizeUuid(input.membershipId, 'grant.membershipId'),
    shopId: canonicalizeUuid(input.shopId, 'grant.shopId'),
    deviceId: canonicalizeUuid(input.deviceId, 'grant.deviceId'),
    runtimeId: getRuntimeId(),
  };
}

export function revokeRuntimeOfflineCreation(): void {
  currentGrant = null;
}

export function runtimeOfflineCreationGrantMatches(
  expected: Omit<RuntimeOfflineCreationGrant, 'runtimeId'>,
): boolean {
  const grant = currentGrant;
  return (
    grant !== null &&
    grant.runtimeId === getRuntimeId() &&
    grant.userId === expected.userId &&
    grant.membershipId === expected.membershipId &&
    grant.shopId === expected.shopId &&
    grant.deviceId === expected.deviceId &&
    grant.role === expected.role &&
    grant.generation === expected.generation &&
    grant.verifiedAt === expected.verifiedAt
  );
}

/** Test seam models a new runtime; production never restores this process-local state. */
export function resetRuntimeOfflineCreationForTests(): void {
  currentGrant = null;
}
