export type DependencyStatus = 'accepted' | 'rejected' | 'needs_attention' | 'unresolved';
export type DependencyDecision = 'ready' | 'wait' | 'failed';

/** Pure dependency propagation rule shared by scheduler and tests. */
export function evaluateDependencies(statuses: readonly DependencyStatus[]): DependencyDecision {
  if (statuses.some((status) => status === 'rejected' || status === 'needs_attention'))
    return 'failed';
  if (statuses.some((status) => status === 'unresolved')) return 'wait';
  return 'ready';
}
