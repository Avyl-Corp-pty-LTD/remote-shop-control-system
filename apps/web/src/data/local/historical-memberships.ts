import { canonicalizeUuid } from '@avyl/sync';
import type { ShopLocalDatabase } from './database';

/**
 * Durable record of this actor's REVOKED memberships in this shop, written by an
 * online membership verification. It only tells the scheduler which old
 * membership provenance may be submitted for server-side preservation; it never
 * grants authority (the server derives and enforces origin/current itself).
 */
function metadataId(shopId: string, userId: string): string {
  return `historical_memberships:${canonicalizeUuid(shopId, 'shopId')}:${canonicalizeUuid(userId, 'userId')}`;
}

export function historicalMembershipRecord(
  shopId: string,
  userId: string,
  membershipIds: readonly string[],
  updatedAt: string,
) {
  return {
    id: metadataId(shopId, userId),
    shopId: canonicalizeUuid(shopId, 'shopId'),
    updatedAt,
    value: [...new Set(membershipIds.map((id) => canonicalizeUuid(id, 'membershipId')))].sort(),
  };
}

export async function readHistoricalMembershipIds(
  db: ShopLocalDatabase,
  shopId: string,
  userId: string,
): Promise<readonly string[]> {
  const row = await db.syncMetadata.get(metadataId(shopId, userId));
  if (!row || !Array.isArray(row.value)) return [];
  const ids: string[] = [];
  for (const value of row.value) {
    try {
      if (typeof value === 'string') ids.push(canonicalizeUuid(value, 'membershipId'));
    } catch {
      // A malformed stored entry grants nothing.
    }
  }
  return ids;
}
