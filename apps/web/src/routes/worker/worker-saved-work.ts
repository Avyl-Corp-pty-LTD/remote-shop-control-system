import type { WorkerSavedItemStatus } from './saved-item-data';

/** Saved rows the Worker can act on: kept-on-tablet, faulted, unconfirmed claims, Owner review. */
export function isWorkerActionable(item: WorkerSavedItemStatus): boolean {
  return (
    item.countedAsAttention ||
    item.fault !== null ||
    item.claimConflict ||
    item.journalFault ||
    item.headline === 'claim_unconfirmed' ||
    item.headline === 'rejected'
  );
}
