import type { AttentionEnvelope } from '@avyl/sync-contracts';
import {
  operationResolutionReads,
  type LocalRecoveryClaimsPage,
} from '../../data/remote/operation-resolution';
import type { ResolutionSubjectRef } from './owner-commands';

// Owner resolution subject helpers (design §7.1 panels, §7.3 claim facts).

export const CLAIM_PAGE_SIZE = 100;
export const CLAIM_PAGE_BUDGET = 5;

/** Goods codes that tie a row to a stock count decision (design §5, §7.4 verify reason). */
export const COUNT_CODES: ReadonlySet<string> = new Set([
  'count_decision_pending',
  'no_valid_approved_count_decision',
  'zero_difference_no_inference',
  'count_evidence_incomplete',
  'session_order_unknown',
  'no_later_count',
]);

/** C1/A1 operations and device claims open the ResolutionPanel; everything else does not. */
export function resolutionSubjectOf(item: AttentionEnvelope): ResolutionSubjectRef | null {
  if (item.canonicalRef.kind === 'local_recovery_claim')
    return { subjectKind: 'local_claim', subjectId: item.canonicalRef.id };
  if (item.canonicalRef.kind === 'operation' && (item.type === 'C1' || item.type === 'A1'))
    return { subjectKind: 'operation', subjectId: item.canonicalRef.id };
  return null;
}

export type CommandSettlement = { readonly closesSubject: boolean };

export type ResolutionClaim = LocalRecoveryClaimsPage['claims'][number];

/** Bounded claim-facts lookup: at most five pages of 100 (design §7.3). */
export async function findClaim(
  client: Parameters<typeof operationResolutionReads.claims>[0],
  shopId: string,
  claimId: string,
): Promise<ResolutionClaim | null> {
  let cursor: LocalRecoveryClaimsPage['nextCursor'] = null;
  for (let page = 0; page < CLAIM_PAGE_BUDGET; page++) {
    const result = await operationResolutionReads.claims(client, shopId, CLAIM_PAGE_SIZE, cursor);
    const found = result.claims.find((claim) => claim.claimId === claimId);
    if (found) return found;
    if (!result.hasMore || !result.nextCursor) return null;
    cursor = result.nextCursor;
  }
  return null;
}

/** Milliseconds until a stored lease timestamp; read at effect time, never during render. */
export function msUntil(iso: string): number {
  return Date.parse(iso) - Date.now();
}
