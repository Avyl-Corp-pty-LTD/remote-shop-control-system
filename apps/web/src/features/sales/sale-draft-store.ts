import type { SaleRecordResult } from './sale-client';
import type { SalePaymentMethod, SaleSubmission, SaleCartLine } from './sale-domain';
import type { PreparedCreditSaleSubmission } from './credit-domain';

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
