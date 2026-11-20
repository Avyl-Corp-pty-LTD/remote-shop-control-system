/** What the Owner has typed but not saved yet. Null fields show the saved (or default) value. */
export type ProductCostDraft = {
  readonly basis: 'known' | 'unknown' | null;
  readonly rands: string | null;
  readonly evidence: string | null;
};

export const EMPTY_COST_DRAFT: ProductCostDraft = { basis: null, rands: null, evidence: null };

/** A draft has unsaved input once any field was touched. */
export function isCostDraftDirty(draft: ProductCostDraft | undefined): boolean {
  return Boolean(
    draft && (draft.basis !== null || draft.rands !== null || draft.evidence !== null),
  );
}
