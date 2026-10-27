import type { SignOutWorkInspection } from '../data/local/sign-out-inspection';

/** Shared sign-out path: inspect durable local work, warn when needed, then sign out. */
export async function signOutAfterInspection(
  inspectSignOutWork: () => Promise<SignOutWorkInspection>,
  signOut: () => Promise<void>,
) {
  const inspection = await inspectSignOutWork();
  if (!inspection.inspectionAvailable || inspection.status !== 'CLEAR') {
    let warning: string;
    if (!inspection.inspectionAvailable) {
      warning =
        'AVYL could not check saved work for this account. Signing out keeps saved work on this device and bound to this account. Owner review may be required. Sign out anyway?';
    } else if (inspection.status === 'UNSAVED_DRAFT') {
      warning =
        'An expense is not saved yet. Do not take cash for it. Signing out keeps the draft on this device. Sign out?';
    } else if (inspection.status === 'PENDING_SYNC') {
      const count = inspection.pendingSyncCount ?? inspection.unresolvedCount ?? 0;
      warning = `There ${count === 1 ? 'is' : 'are'} ${count} saved operation${count === 1 ? '' : 's'} waiting to sync. They will remain on this device and bound to this account. Sign out?`;
    } else {
      const attentionCount = inspection.recoveryOrAttentionCount ?? 0;
      const pendingCount = inspection.pendingSyncCount ?? 0;
      const details = [
        `${attentionCount} operation${attentionCount === 1 ? '' : 's'} need local recovery or attention`,
      ];
      const approvedCardCount = inspection.unrecordedApprovedCardSaleCount ?? 0;
      if (approvedCardCount > 0)
        details.push(
          `${approvedCardCount} externally approved card sale${approvedCardCount === 1 ? ' is' : 's are'} not confirmed as recorded or reversed`,
        );
      if (pendingCount > 0)
        details.push(
          `${pendingCount} more operation${pendingCount === 1 ? '' : 's'} waiting to sync`,
        );
      warning = `Saved work needs attention: ${details.join('; ')}. Owner review may be required. These operations will remain on this device and bound to this account. Sign out?`;
    }
    if (!window.confirm(warning)) return;
  }
  await signOut();
}
