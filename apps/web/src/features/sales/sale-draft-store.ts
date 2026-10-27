import type { SaleRecordResult } from './sale-client';
import type { SalePaymentMethod, SaleSubmission, SaleCartLine } from './sale-domain';
import type { PreparedCreditSaleSubmission } from './credit-domain';
import { localDatabase } from '../../data/local/database';
import type { ShopLocalDatabase } from '../../data/local/database';
import { canonicalJsonText, saleCreatePayloadV2Schema } from '@avyl/sync-contracts';
import { getActorOperation } from '../../data/local/outbox-repository';

export type SaleStep =
  | 'cart'
  | 'cash'
  | 'card'
  | 'card_approval'
  | 'credit'
  | 'credit_review'
  | 'credit_checking'
  | 'submitting'
  | 'result'
  | 'review'
  | 'not_saved';

export interface SalePageDraft {
  readonly cart: readonly SaleCartLine[];
  readonly sessionId: string | null;
  readonly step: SaleStep;
  readonly submission: SaleSubmission | PreparedCreditSaleSubmission | null;
  readonly recordResult: SaleRecordResult | null;
  readonly paymentMethod: SalePaymentMethod | null;
}

const DRAFTS = new Map<string, SalePageDraft>();

export interface PersistedWorkerSaleRecovery {
  readonly shopId: string;
  readonly actorId: string;
  readonly cart: readonly SaleCartLine[];
  readonly sessionId: string;
  readonly submission: SaleSubmission;
  /** Worker attestation only; RCSS does not independently verify the terminal outcome. Future Owner-visible audit design should retain this distinction. */
  readonly externalTerminalResolutionAt?: string;
}

function saleRecoveryPrefix(shopId: string, actorId: string) {
  return `worker_sale_recovery:${shopId}:${actorId}:`;
}

export async function saveWorkerSaleRecovery(recovery: PersistedWorkerSaleRecovery): Promise<void> {
  await localDatabase.syncMetadata.put({
    id: `${saleRecoveryPrefix(recovery.shopId, recovery.actorId)}${recovery.submission.operationId}`,
    shopId: recovery.shopId,
    updatedAt: new Date().toISOString(),
    value: recovery,
  });
}

export async function readWorkerSaleRecovery(
  shopId: string,
  actorId: string,
  operationId?: string,
): Promise<PersistedWorkerSaleRecovery | null> {
  const rows = await localDatabase.syncMetadata.toArray();
  const prefix = saleRecoveryPrefix(shopId, actorId);
  const legacyId = `worker_sale_recovery:${shopId}:${actorId}`;
  const candidates = rows.filter(
    (candidate) =>
      (candidate.id.startsWith(prefix) || candidate.id === legacyId) &&
      (!operationId ||
        candidate.id.endsWith(operationId) ||
        (candidate.value as PersistedWorkerSaleRecovery | undefined)?.submission?.operationId ===
          operationId),
  );
  const row =
    candidates.find(
      (candidate) =>
        !(candidate.value as PersistedWorkerSaleRecovery | undefined)?.externalTerminalResolutionAt,
    ) ?? candidates[0];
  if (!row || !row.value || typeof row.value !== 'object') return null;
  const value = row.value as Partial<PersistedWorkerSaleRecovery>;
  const submission = value.submission;
  if (
    value.shopId !== shopId ||
    value.actorId !== actorId ||
    (operationId !== undefined && submission?.operationId !== operationId) ||
    typeof value.sessionId !== 'string' ||
    !Array.isArray(value.cart) ||
    !submission ||
    (submission.paymentMethod !== 'card' && submission.paymentMethod !== 'cash') ||
    typeof submission.operationId !== 'string' ||
    typeof submission.clientCreatedAt !== 'string' ||
    typeof submission.totalCents !== 'string' ||
    !saleCreatePayloadV2Schema.safeParse(submission.payload).success
  )
    return null;
  return value as PersistedWorkerSaleRecovery;
}

export async function clearWorkerSaleRecovery(
  shopId: string,
  actorId: string,
  operationId: string,
): Promise<void> {
  await localDatabase.syncMetadata.delete(`${saleRecoveryPrefix(shopId, actorId)}${operationId}`);
  // Clear the pre-Batch-1 key only when its payload identifies the same operation.
  const legacyId = `worker_sale_recovery:${shopId}:${actorId}`;
  const legacy = await localDatabase.syncMetadata.get(legacyId);
  if (
    legacy?.value &&
    typeof legacy.value === 'object' &&
    (legacy.value as PersistedWorkerSaleRecovery).submission?.operationId === operationId
  )
    await localDatabase.syncMetadata.delete(legacyId);
}

export async function markWorkerCardRecoveryExternallyResolved(
  shopId: string,
  actorId: string,
  operationId: string,
): Promise<void> {
  const recovery = await readWorkerSaleRecovery(shopId, actorId, operationId);
  if (!recovery || recovery.submission.paymentMethod !== 'card')
    throw new Error('Approved card recovery is unavailable.');
  await saveWorkerSaleRecovery({
    ...recovery,
    externalTerminalResolutionAt: new Date().toISOString(),
  });
}

export async function countUnresolvedApprovedCardRecoveries(
  db: ShopLocalDatabase,
  actorId: string,
): Promise<number> {
  const rows = await db.syncMetadata.toArray();
  let unresolved = 0;
  for (const row of rows) {
    if (!row.id.startsWith('worker_sale_recovery:') || !row.value || typeof row.value !== 'object')
      continue;
    const recovery = row.value as Partial<PersistedWorkerSaleRecovery>;
    if (
      recovery.actorId !== actorId ||
      recovery.submission?.paymentMethod !== 'card' ||
      recovery.externalTerminalResolutionAt
    )
      continue;
    const submission = recovery.submission;
    let matchingDurableSale = false;
    if (
      typeof recovery.shopId === 'string' &&
      typeof submission.operationId === 'string' &&
      saleCreatePayloadV2Schema.safeParse(submission.payload).success
    ) {
      try {
        const operation = await getActorOperation(
          db,
          recovery.shopId,
          actorId,
          submission.operationId,
        );
        matchingDurableSale = Boolean(
          operation &&
          operation.operationId === submission.operationId &&
          operation.shopId === recovery.shopId &&
          operation.actorId === actorId &&
          operation.operationType === 'sale.create' &&
          operation.payloadVersion === 2 &&
          canonicalJsonText(operation.payload) === canonicalJsonText(submission.payload),
        );
      } catch {
        // Keep the warning when the journal cannot be read or validated.
      }
    }
    if (!matchingDurableSale) unresolved += 1;
  }
  return unresolved;
}

export function saleDraftKey(shopId: string, actorId: string): string {
  return `${shopId}:${actorId}`;
}

export function readSaleDraft(key: string): SalePageDraft {
  return (
    DRAFTS.get(key) ?? {
      cart: [],
      sessionId: null,
      step: 'cart',
      submission: null,
      recordResult: null,
      paymentMethod: null,
    }
  );
}

export function writeSaleDraft(key: string, draft: SalePageDraft): void {
  DRAFTS.set(key, draft);
}

export function writePreparedSaleSubmission(
  key: string,
  draft: SalePageDraft,
  submission: SaleSubmission | PreparedCreditSaleSubmission,
): SalePageDraft {
  const prepared: SalePageDraft = {
    ...draft,
    step: 'submitting',
    submission,
    recordResult: null,
    paymentMethod: submission.paymentMethod,
  };
  writeSaleDraft(key, prepared);
  return prepared;
}

export function clearSaleDraft(key: string): void {
  DRAFTS.delete(key);
}

export function clearAllSaleDrafts(): void {
  DRAFTS.clear();
}
