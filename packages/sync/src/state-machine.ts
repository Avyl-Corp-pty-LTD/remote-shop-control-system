import type { BusinessOutcome, DeliveryState } from './model';

export type SyncEvent =
  | { readonly type: 'claim' }
  | { readonly type: 'awaiting_dependencies' }
  | { readonly type: 'retryable_failure' }
  | { readonly type: 'terminal_result'; readonly outcome: Exclude<BusinessOutcome, 'NONE'> };

export interface SyncState {
  readonly deliveryState: DeliveryState;
  readonly businessOutcome: BusinessOutcome;
}

export function isLegalSyncState(state: SyncState): boolean {
  if (state.deliveryState === 'LOCAL_RECOVERY') return state.businessOutcome === 'NONE';
  if (state.deliveryState === 'DELIVERED') return state.businessOutcome !== 'NONE';
  return state.businessOutcome === 'NONE';
}

export function transitionSyncState(state: SyncState, event: SyncEvent): SyncState {
  if (!isLegalSyncState(state)) throw new TypeError('Illegal delivery/outcome combination.');
  if (state.deliveryState === 'DELIVERED' || state.deliveryState === 'LOCAL_RECOVERY')
    throw new TypeError('Terminal delivery cannot transition.');
  switch (event.type) {
    case 'claim':
      if (state.deliveryState !== 'QUEUED' && state.deliveryState !== 'AWAITING_DEPENDENCIES')
        throw new TypeError('Only queued or dependency-waiting work can be claimed.');
      return { deliveryState: 'LEASED', businessOutcome: 'NONE' };
    case 'awaiting_dependencies':
      if (state.deliveryState !== 'LEASED')
        throw new TypeError('Only a leased operation can await dependencies.');
      return { deliveryState: 'AWAITING_DEPENDENCIES', businessOutcome: 'NONE' };
    case 'retryable_failure':
      if (state.deliveryState !== 'LEASED')
        throw new TypeError('Only a leased operation can be retried.');
      return { deliveryState: 'QUEUED', businessOutcome: 'NONE' };
    case 'terminal_result':
      if (state.deliveryState !== 'LEASED')
        throw new TypeError('Only a leased operation can be delivered.');
      return { deliveryState: 'DELIVERED', businessOutcome: event.outcome };
  }
}
