import { useState } from 'react';
import { CircleUserRound } from 'lucide-react';
import { useAccess } from '../../auth/useAccess';
import type { SignOutWorkInspection } from '../../data/local/sign-out-inspection';

/** Plain operational copy. No identifiers, RPC or SQL terms, and no retry-semantics jargon. */
export const STOCK_PENDING_TITLE = 'A stock action is still being confirmed';
export const STOCK_PENDING_MESSAGE =
  'There is a stock action whose result is still being confirmed. It stays on this tablet and will not be sent again. Check again, or sign out anyway.';
export const STOCK_DRAFT_TITLE = 'A stock entry was not sent';
export const STOCK_DRAFT_MESSAGE =
  'A stock entry was started but not sent. Nothing was recorded and no stock moved. You can discard it, or sign out and keep it on this tablet.';

function warningCopy(inspection: SignOutWorkInspection) {
  if (!inspection.inspectionAvailable) {
    return {
      title: 'Check saved work before you leave',
      message:
        'AVYL could not check saved work. It will stay on this tablet, and the Owner may need to review it.',
    };
  }
  if ((inspection.stockResultPendingCount ?? 0) > 0) {
    return { title: STOCK_PENDING_TITLE, message: STOCK_PENDING_MESSAGE };
  }
  if (
    inspection.status === 'UNSAVED_DRAFT' &&
    (inspection.stockDraftCount ?? 0) > 0 &&
    (inspection.unsavedDraftCount ?? 0) === 0
  ) {
    return { title: STOCK_DRAFT_TITLE, message: STOCK_DRAFT_MESSAGE };
  }
  if (inspection.status === 'UNSAVED_DRAFT') {
    return {
      title: 'An expense is not saved yet',
      message:
        'An expense is not saved yet. Do not take cash from the till for it. The draft will stay on this tablet for you.',
    };
  }
  if (inspection.status === 'PENDING_SYNC') {
    const count = inspection.pendingSyncCount ?? inspection.unresolvedCount ?? 0;
    return {
      title: 'Work waiting to sync',
      message: `Some work is still waiting to sync (${count}). It will stay on this tablet and sync when the internet is available.`,
    };
  }
  const count = inspection.recoveryOrAttentionCount ?? 0;
  const pending = inspection.pendingSyncCount ?? 0;
  const unrecordedApprovedCardCount = inspection.unrecordedApprovedCardSaleCount ?? 0;
  if (unrecordedApprovedCardCount > 0) {
    return {
      title: 'An approved card sale is not confirmed as recorded',
      message: `There ${unrecordedApprovedCardCount === 1 ? 'is' : 'are'} ${unrecordedApprovedCardCount} externally approved card sale${unrecordedApprovedCardCount === 1 ? '' : 's'} not confirmed as recorded or reversed. Do not enter them again. Check the terminal receipt and Saved work. The warning stays on this tablet and bound to this account.${pending > 0 ? ` ${pending} other item${pending === 1 ? ' is' : 's are'} waiting to sync.` : ''}`,
    };
  }
  return {
    title: 'Work needs review',
    message: `Some work needs Owner review (${count}). Do not enter it again.${pending > 0 ? ` ${pending} other item${pending === 1 ? ' is' : 's are'} waiting to sync.` : ''}`,
  };
}

export function WorkerAccountAccess({ label = 'Account' }: { readonly label?: string }) {
  const {
    account,
    startupState,
    inspectSignOutWork,
    discardUnsentStockEntries,
    signOut,
    signOutError,
  } = useAccess();
  const [open, setOpen] = useState(false);
  const [inspection, setInspection] = useState<SignOutWorkInspection | null>(null);
  const [checking, setChecking] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [offlineSignOutWarning, setOfflineSignOutWarning] = useState(false);

  async function recheck(): Promise<SignOutWorkInspection> {
    const result = await inspectSignOutWork();
    setInspection(result);
    return result;
  }

  async function requestSignOut() {
    setChecking(true);
    try {
      const result = await recheck();
      if (result.inspectionAvailable && result.status === 'CLEAR') {
        if (startupState === 'OFFLINE_READY') {
          setOfflineSignOutWarning(true);
          return;
        }
        setSigningOut(true);
        await signOut();
        setOpen(false);
      }
    } finally {
      setChecking(false);
      setSigningOut(false);
    }
  }

  async function checkAgain() {
    setChecking(true);
    try {
      const result = await recheck();
      if (result.inspectionAvailable && result.status === 'CLEAR') setInspection(null);
    } finally {
      setChecking(false);
    }
  }

  async function discardDraft() {
    setChecking(true);
    try {
      await discardUnsentStockEntries();
      await recheck();
    } finally {
      setChecking(false);
    }
  }

  // The override signs out and leaves unresolved stock actions on this tablet. It deletes nothing, does not
  // mark them as not recorded, and does not hand them to another account.
  async function continueSignOut() {
    setSigningOut(true);
    try {
      await signOut();
      setInspection(null);
      setOfflineSignOutWarning(false);
      setOpen(false);
    } finally {
      setSigningOut(false);
    }
  }

  function close() {
    if (checking || signingOut) return;
    setInspection(null);
    setOpen(false);
  }

  const warning = offlineSignOutWarning
    ? {
        title: 'Cannot sign back in until connected',
        message:
          'This account will be signed out on this tablet. Connect to the internet before signing in again. Saved work will stay here.',
      }
    : inspection
      ? warningCopy(inspection)
      : null;
  const stockPending = (inspection?.stockResultPendingCount ?? 0) > 0;
  const stockDraftOnly =
    !stockPending &&
    inspection?.status === 'UNSAVED_DRAFT' &&
    (inspection?.stockDraftCount ?? 0) > 0 &&
    (inspection?.unsavedDraftCount ?? 0) === 0;

  return (
    <>
      <button className="worker-account-trigger" type="button" onClick={() => setOpen(true)}>
        <CircleUserRound aria-hidden="true" size={20} />
        {label}
      </button>
      {open && (
        <div className="worker-dialog-backdrop">
          <section
            aria-labelledby="worker-account-title"
            aria-modal="true"
            className="worker-dialog"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                close();
              }
            }}
            role="dialog"
          >
            <p className="worker-eyebrow">ACCOUNT</p>
            <h2 id="worker-account-title">{warning?.title ?? 'Your account'}</h2>
            {warning ? (
              <p>{warning.message}</p>
            ) : (
              <>
                <p>{account?.shopName ?? 'Shop account'}</p>
                <p className="worker-muted">
                  {account?.role === 'owner'
                    ? 'Owner access'
                    : account?.role === 'worker'
                      ? 'Worker access'
                      : 'Shop access'}
                </p>
              </>
            )}
            {signOutError && <p role="alert">AVYL could not finish signing out. Try again.</p>}
            {warning ? (
              <div className="worker-dialog-actions">
                <button
                  autoFocus
                  className="worker-button worker-button-secondary"
                  disabled={checking || signingOut}
                  onClick={close}
                  type="button"
                >
                  Stay signed in
                </button>
                {stockPending && !offlineSignOutWarning ? (
                  <button
                    className="worker-button worker-button-secondary"
                    disabled={checking || signingOut}
                    onClick={() => void checkAgain()}
                    type="button"
                  >
                    {checking ? 'Checking…' : 'Check again'}
                  </button>
                ) : null}
                {stockDraftOnly ? (
                  <button
                    className="worker-button worker-button-secondary"
                    disabled={checking || signingOut}
                    onClick={() => void discardDraft()}
                    type="button"
                  >
                    Discard entry
                  </button>
                ) : null}
                <button
                  className="worker-button worker-button-primary"
                  disabled={checking || signingOut}
                  onClick={() => void continueSignOut()}
                  type="button"
                >
                  {signingOut ? 'Signing out…' : 'Sign out anyway'}
                </button>
              </div>
            ) : (
              <div className="worker-dialog-actions">
                <button
                  autoFocus
                  className="worker-button worker-button-secondary"
                  disabled={checking || signingOut}
                  onClick={close}
                  type="button"
                >
                  Done
                </button>
                <button
                  className="worker-button worker-button-primary"
                  disabled={checking || signingOut}
                  onClick={() => void requestSignOut()}
                  type="button"
                >
                  {checking ? 'Checking saved work…' : 'Sign out'}
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
