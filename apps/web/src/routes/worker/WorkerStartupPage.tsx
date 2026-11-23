import { useEffect, useState } from 'react';
import { formatCents } from '@avyl/domain';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { readOwnWorkerSavedItems, type WorkerSavedItem } from './worker-home-data';
import { WorkerAccountAccess } from './WorkerAccountAccess';
import {
  AccessDeniedScreen,
  ErrorScreen,
  OfflineScreen,
  RecoveryScreen,
  StartupScreen,
  SystemButton,
  SystemLink,
} from '../../app/system/SystemScreen';

function browserLooksOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

export function WorkerStartupPage() {
  const { access, startupState, retry } = useAccess();
  const [savedItems, setSavedItems] = useState<readonly WorkerSavedItem[]>([]);

  useEffect(() => {
    let current = true;
    if (access.kind === 'needs_verification') {
      void readOwnWorkerSavedItems(localDatabase)
        .then((items) => {
          if (current) setSavedItems(items);
        })
        .catch(() => {
          if (current) setSavedItems([]);
        });
    }
    return () => {
      current = false;
    };
  }, [access.kind]);

  if (access.kind === 'loading') {
    const waitingForMembership = startupState === 'MEMBERSHIP_LOADING';
    return (
      <StartupScreen
        message="Checking this account and the saved shop information."
        title={waitingForMembership ? 'Getting the shop ready…' : 'Starting LUNA…'}
      />
    );
  }

  let title = 'LUNA could not start';
  let message = 'Something went wrong starting LUNA. Try again.';
  let retryable = false;
  let accountAction = false;
  let signInAction = false;

  switch (access.kind) {
    case 'configuration_error':
      title = 'LUNA is not ready';
      message = 'Contact the shop Owner or support for help.';
      break;
    case 'offline_blocked':
      title = 'Internet needed to sign in';
      message = 'Connect to the internet before signing in.';
      break;
    case 'auth_failure':
      title = 'Your session has expired';
      message = 'Sign in again to continue. Your saved work stays on this tablet.';
      signInAction = true;
      break;
    case 'account_changed':
      title = 'Checking this account';
      message = 'Wait while LUNA verifies access to this shop.';
      retryable = true;
      break;
    case 'needs_verification':
      if (browserLooksOnline()) {
        // The connection is fine, so asking for internet would send the Worker the wrong way.
        title = 'LUNA could not finish checking this tablet';
        message =
          'The shop information did not load. Try again. If it keeps happening, tell the Owner.';
      } else {
        title = 'Internet needed to verify this tablet';
        message =
          'Online verification is required before offline work. Connect to the internet, then try again.';
      }
      retryable = true;
      break;
    case 'no_active_membership':
    case 'revoked':
      title = 'Shop access has been removed';
      message = 'Contact the Owner if this is unexpected.';
      accountAction = true;
      break;
    case 'ambiguous':
      title = 'Shop access needs help';
      message = 'Contact the Owner to restore access.';
      retryable = true;
      accountAction = true;
      break;
    case 'local_state_incompatible':
      title = 'This tablet needs attention';
      message = 'LUNA cannot safely use the saved shop information. Contact the Owner or support.';
      break;
    case 'unsupported_browser':
      title = 'LUNA needs Chrome on this tablet';
      message = 'Open LUNA in a supported version of Chrome to continue.';
      break;
    case 'storage_unavailable':
      title = 'LUNA cannot safely save work';
      message = 'Free space on this tablet or contact the Owner for help.';
      break;
    case 'app_update_required':
      title = 'Update LUNA before continuing';
      message = 'Use the update button below when it is available.';
      break;
    case 'fatal_startup_error':
      title = 'Something went wrong starting LUNA';
      message = 'Try again. Your saved work remains on this tablet.';
      retryable = true;
      accountAction = true;
      break;
    case 'retryable_error':
      title = 'Could not check shop access';
      message = 'Check the connection and try again.';
      retryable = true;
      break;
    case 'offline_unverified':
      title = 'Internet needed to verify this tablet';
      message = 'Connect to the internet before continuing with shop work.';
      retryable = true;
      break;
    case 'owner_ready':
    case 'worker_ready':
    case 'unauthenticated':
      break;
  }

  const actions = (
    <>
      {access.kind === 'unauthenticated' && <SystemLink to="/sign-in">Go to sign in</SystemLink>}
      {signInAction && <SystemLink to="/sign-in">Sign in again</SystemLink>}
      {retryable && <SystemButton onClick={retry}>Try again</SystemButton>}
      {accountAction && <WorkerAccountAccess label="Account options" />}
    </>
  );
  const extra = (
    <>
      {access.kind === 'needs_verification' && savedItems.length > 0 && (
        <section aria-labelledby="startup-saved-items-title" className="worker-saved-items">
          <h2 id="startup-saved-items-title">Your saved items</h2>
          <ul>
            {savedItems.map((item, index) => (
              <li key={`${item.createdAt}:${item.type}:${index}`}>
                <div>
                  <strong>{item.type}</strong>
                  <span>{new Date(item.createdAt).toLocaleString()}</span>
                </div>
                <div>
                  <strong>
                    {item.totalCents === null ? 'Total unavailable' : formatCents(item.totalCents)}
                  </strong>
                  <span>{item.state}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {access.kind === 'app_update_required' && (
        <p className="worker-muted">
          Applying an update is available in the message at the bottom of this screen.
        </p>
      )}
    </>
  );

  switch (access.kind) {
    case 'needs_verification':
      if (browserLooksOnline())
        return (
          <ErrorScreen actions={actions} message={message} title={title}>
            {extra}
          </ErrorScreen>
        );
      return (
        <OfflineScreen actions={actions} message={message} title={title}>
          {extra}
        </OfflineScreen>
      );
    case 'offline_blocked':
    case 'offline_unverified':
      return (
        <OfflineScreen actions={actions} message={message} title={title}>
          {extra}
        </OfflineScreen>
      );
    case 'configuration_error':
    case 'local_state_incompatible':
    case 'unsupported_browser':
    case 'storage_unavailable':
    case 'fatal_startup_error':
    case 'retryable_error':
      return (
        <ErrorScreen actions={actions} message={message} title={title}>
          {extra}
        </ErrorScreen>
      );
    case 'revoked':
    case 'no_active_membership':
    case 'ambiguous':
    case 'auth_failure':
      return (
        <AccessDeniedScreen actions={actions} message={message} title={title}>
          {extra}
        </AccessDeniedScreen>
      );
    default:
      return (
        <RecoveryScreen actions={actions} message={message} title={title}>
          {extra}
        </RecoveryScreen>
      );
  }
}
