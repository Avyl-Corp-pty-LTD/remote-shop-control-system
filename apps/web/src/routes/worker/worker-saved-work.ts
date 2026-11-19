import type { WorkerHeadlineKey } from '../../features/resolution/worker-presentation';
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

export type SavedWorkGroupId =
  | 'review'
  | 'uncertain'
  | 'rejected'
  | 'checking'
  | 'waiting'
  | 'recorded';

export interface SavedWorkGroupDefinition {
  readonly id: SavedWorkGroupId;
  readonly title: string;
  /** One line for the whole group, so rows stay compact. */
  readonly summary: string;
  /** Shown where entering the same work again could record it twice. */
  readonly doNotRepeat: boolean;
  readonly headlines: readonly WorkerHeadlineKey[];
}

/**
 * Device-sync groups, most urgent first. Every headline belongs to exactly one group; the headline
 * itself still comes from the settlement classifier (deriveWorkerHeadline), never from this file.
 * "Recorded" means the server accepted the operation; it is not a sales-history entry.
 */
export const savedWorkGroups: readonly SavedWorkGroupDefinition[] = [
  {
    id: 'review',
    title: 'Needs recovery or review',
    summary: 'Kept on this tablet or waiting for the Owner. Open an item to see what to do.',
    doNotRepeat: true,
    headlines: [
      'integrity_alarm',
      'claim_envelope_unreadable',
      'needs_attention',
      'local_recovery',
      'claim_submitted',
    ],
  },
  {
    id: 'uncertain',
    title: 'Outcome uncertain',
    summary: 'AVYL could not confirm whether these reached the Owner.',
    doNotRepeat: true,
    headlines: ['claim_unconfirmed'],
  },
  {
    id: 'rejected',
    title: 'Not recorded',
    summary: 'The server did not record these. Tell the Owner.',
    doNotRepeat: true,
    headlines: ['rejected'],
  },
  {
    id: 'checking',
    title: 'Checking with the server',
    summary: 'Sent and being confirmed now.',
    doNotRepeat: true,
    headlines: ['pending_check'],
  },
  {
    id: 'waiting',
    title: 'Waiting to sync',
    summary: 'Saved on this tablet and waiting to be sent.',
    doNotRepeat: true,
    headlines: ['pending_sync', 'awaiting_dependency'],
  },
  {
    id: 'recorded',
    title: 'Recorded by the server',
    summary: 'Accepted into the shop records.',
    doNotRepeat: false,
    headlines: ['accepted', 'confirmed_by_shop_records'],
  },
];

export function savedWorkGroupFor(headline: WorkerHeadlineKey): SavedWorkGroupId {
  const group = savedWorkGroups.find((candidate) => candidate.headlines.includes(headline));
  // Unknown headlines fail towards review, never towards "recorded".
  return group?.id ?? 'review';
}

export function groupSavedWork(items: readonly WorkerSavedItemStatus[]): readonly {
  readonly group: SavedWorkGroupDefinition;
  readonly items: WorkerSavedItemStatus[];
}[] {
  const byGroup = new Map<SavedWorkGroupId, WorkerSavedItemStatus[]>();
  for (const item of items) {
    // An integrity alarm or claim conflict always needs review, whatever the delivery state says.
    const id =
      item.fault !== null || item.claimConflict || item.journalFault
        ? 'review'
        : savedWorkGroupFor(item.headline);
    byGroup.set(id, [...(byGroup.get(id) ?? []), item]);
  }
  return savedWorkGroups
    .map((group) => ({ group, items: byGroup.get(group.id) ?? [] }))
    .filter((entry) => entry.items.length > 0);
}
