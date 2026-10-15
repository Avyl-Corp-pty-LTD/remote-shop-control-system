import type { WorkerExpenseCategoryCode } from '@avyl/sync-contracts';
import type { ExpenseRecordResult } from './expense-client';

export type ExpenseStep = 'category' | 'amount' | 'note' | 'review' | 'saving' | 'result';

/**
 * In-memory working draft per shop and Worker. It has no durable effect: the
 * durable PREPARED row is created only when review starts, and nothing here is
 * projected or queued.
 */
export interface ExpensePageDraft {
  readonly step: ExpenseStep;
  readonly categoryCode: WorkerExpenseCategoryCode | null;
  readonly amountText: string;
  readonly note: string;
  readonly attemptId: string | null;
  readonly result: ExpenseRecordResult | null;
}

const DRAFTS = new Map<string, ExpensePageDraft>();

export function emptyExpenseDraft(): ExpensePageDraft {
  return {
    step: 'category',
    categoryCode: null,
    amountText: '',
    note: '',
    attemptId: null,
    result: null,
  };
}
export function expenseDraftKey(shopId: string, actorId: string): string {
  return `${shopId}:${actorId}`;
}
export function readExpenseDraft(key: string): ExpensePageDraft {
  return DRAFTS.get(key) ?? emptyExpenseDraft();
}
export function writeExpenseDraft(key: string, draft: ExpensePageDraft): void {
  DRAFTS.set(key, draft);
}
export function clearExpenseDraft(key: string): void {
  DRAFTS.delete(key);
}

export function clearAllExpenseDrafts(): void {
  DRAFTS.clear();
}
