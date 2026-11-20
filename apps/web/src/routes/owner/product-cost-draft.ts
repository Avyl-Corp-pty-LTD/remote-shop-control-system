/** What the Owner has typed but not saved yet. Null fields show the saved (or default) value. */
export type ProductCostDraft = {
  readonly basis: 'known' | 'unknown' | null;
  readonly rands: string | null;
  readonly evidence: string | null;
  /**
   * The stock quantity and saved revision the entry was typed against. A draft whose context no
   * longer matches is never offered as current: the Owner must re-apply it or discard it.
   */
  readonly context: CostDraftContext | null;
};

export type CostDraftContext = {
  readonly quantityThousandths: string;
  readonly revisionId: string | null;
};

export const EMPTY_COST_DRAFT: ProductCostDraft = {
  basis: null,
  rands: null,
  evidence: null,
  context: null,
};

/** True when a draft was typed for a different quantity or saved revision than the current one. */
export function isCostDraftOutdated(
  draft: ProductCostDraft | undefined,
  current: CostDraftContext,
): boolean {
  return Boolean(
    draft?.context &&
    (draft.context.quantityThousandths !== current.quantityThousandths ||
      draft.context.revisionId !== current.revisionId),
  );
}

/** A draft has unsaved input once any field was touched. */
export function isCostDraftDirty(draft: ProductCostDraft | undefined): boolean {
  return Boolean(
    draft && (draft.basis !== null || draft.rands !== null || draft.evidence !== null),
  );
}
