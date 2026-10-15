import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { formatCents } from '@avyl/domain';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { readOwnWorkerSavedItems, type WorkerSavedItem } from './worker-home-data';
import { WorkerAccountAccess } from './WorkerAccountAccess';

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
      <section aria-live="polite" className="worker-startup-screen" role="status">
        <LoaderCircle aria-hidden="true" className="worker-spin" size={24} />
        <h1>{waitingForMembership ? 'Getting the shop ready…' : 'Starting AVYL…'}</h1>
        <p>Checking this account and the saved shop information.</p>
      </section>
    );
  }

  let title = 'AVYL could not start';
  let message = 'Something went wrong starting AVYL. Try again.';
  let retryable = false;
  let accountAction = false;
  let signInAction = false;

  switch (access.kind) {
    case 'configuration_error':
      title = 'AVYL is not ready';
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
      message = 'Wait while AVYL verifies access to this shop.';
      retryable = true;
      break;
    case 'needs_verification':
      title = 'Internet needed to verify this tablet';
      message =
        'Online verification is required before offline work. Connect to the internet, then try again.';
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
      message = 'AVYL cannot safely use the saved shop information. Contact the Owner or support.';
      break;
    case 'unsupported_browser':
      title = 'AVYL needs Chrome on this tablet';
      message = 'Open AVYL in a supported version of Chrome to continue.';
      break;
    case 'storage_unavailable':
      title = 'AVYL cannot safely save work';
      message = 'Free space on this tablet or contact the Owner for help.';
      break;
    case 'app_update_required':
      title = 'Update AVYL before continuing';
      message = 'Use the update button below when it is available.';
      break;
    case 'fatal_startup_error':
      title = 'Something went wrong starting AVYL';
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

  return (
    <section className="worker-startup-screen">
      <p className="worker-eyebrow">AVYL · SHOP ACCESS</p>
      <h1>{title}</h1>
      <p>{message}</p>
      {access.kind === 'unauthenticated' && (
        <Link className="worker-button worker-button-primary" to="/sign-in">
          Go to sign in
        </Link>
      )}
      {signInAction && (
        <Link className="worker-button worker-button-primary" to="/sign-in">
          Sign in again
        </Link>
      )}
      {retryable && (
        <button className="worker-button worker-button-primary" onClick={retry} type="button">
          Try again
        </button>
      )}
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
      {accountAction && <WorkerAccountAccess label="Account options" />}
    </section>
  );
}
