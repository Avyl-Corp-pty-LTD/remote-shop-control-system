import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { UserPlus, UserRoundX } from 'lucide-react';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import '../../styles/luna-owner-operations.css';

type Worker = {
  membershipId: string;
  email: string;
  displayName: string;
  status: 'active' | 'revoked';
  createdAt: string;
};
type Invitation = {
  invitationId: string;
  email: string;
  status: 'pending' | 'accepted' | 'cancelled' | 'expired';
  deliveryStatus: string;
  expiresAt: string;
};
type Directory = { workers: Worker[]; invitations: Invitation[] };

function safeDirectory(value: unknown): Directory {
  if (!value || typeof value !== 'object') throw new Error('Worker list was not available.');
  const record = value as Record<string, unknown>;
  const workers = Array.isArray(record.workers)
    ? record.workers.filter(
        (row): row is Worker =>
          !!row &&
          typeof row === 'object' &&
          typeof (row as Worker).membershipId === 'string' &&
          typeof (row as Worker).email === 'string' &&
          ((row as Worker).status === 'active' || (row as Worker).status === 'revoked'),
      )
    : [];
  const invitations = Array.isArray(record.invitations)
    ? record.invitations.filter(
        (row): row is Invitation =>
          !!row &&
          typeof row === 'object' &&
          typeof (row as Invitation).invitationId === 'string' &&
          typeof (row as Invitation).email === 'string' &&
          typeof (row as Invitation).status === 'string',
      )
    : [];
  return { workers, invitations };
}

/** Settings → Workers: invitations, active access and revocation for this shop. */
export default function OwnerWorkersPage() {
  const { account } = useAccess();
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const clientState = useMemo(() => getSupabaseClient(), []);

  const refresh = useCallback(async () => {
    if (!account?.shopId || clientState.kind !== 'ready') return;
    const { data, error: readError } = await clientState.client.rpc(
      'luna_owner_worker_directory_v1',
      { p_shop_id: account.shopId },
    );
    if (readError) throw new Error('Worker access could not be loaded. Try again.');
    setDirectory(safeDirectory(data));
  }, [account, clientState]);
  useEffect(() => {
    // Initial directory loading is an asynchronous authoritative read; the effect reports its result.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh().catch((cause: unknown) =>
      setError(cause instanceof Error ? cause.message : 'Worker access could not be loaded.'),
    );
  }, [refresh]);

  async function invite(event: FormEvent) {
    event.preventDefault();
    if (!account?.shopId || clientState.kind !== 'ready') return;
    setBusy(true);
    setError('');
    setNotice('');
    const { data, error: inviteError } = await clientState.client.rpc(
      'luna_owner_create_worker_invitation_v1',
      { p_shop_id: account.shopId, p_email: email.trim() },
    );
    if (
      inviteError ||
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      typeof data.invitationId !== 'string'
    ) {
      setError(
        inviteError?.message.includes('user_has_active_shop_membership')
          ? 'This account already has access to a shop.'
          : 'The Worker invitation could not be created. Check the email and try again.',
      );
      setBusy(false);
      return;
    }
    const result = data as { invitationId: string; deliveryStatus?: string; replayed?: boolean };
    if (result.deliveryStatus === 'existing_account') {
      const delivery = await clientState.client.functions.invoke('deliver-worker-invitation', {
        body: { invitationId: result.invitationId, resend: true },
      });
      if (delivery.error || delivery.data?.deliveryStatus !== 'sent')
        setError(
          'This LUNA account was invited, but its sign-in email was not confirmed. Retry delivery or share the /worker/invitations page after they sign in.',
        );
      else setNotice(`A secure sign-in link was sent to ${email.trim()}.`);
    } else {
      const delivery = await clientState.client.functions.invoke('deliver-worker-invitation', {
        body: { invitationId: result.invitationId, resend: result.replayed === true },
      });
      if (delivery.error || delivery.data?.deliveryStatus !== 'sent')
        setError(
          'The invitation is saved, but email delivery was not confirmed. Retry delivery or cancel and invite again.',
        );
      else setNotice(`A secure invitation was sent to ${email.trim()}.`);
    }
    setEmail('');
    await refresh().catch(() =>
      setError('The invite was saved, but the Worker list could not be refreshed.'),
    );
    setBusy(false);
  }

  async function cancel(invitationId: string) {
    if (clientState.kind !== 'ready') return;
    setBusy(true);
    setError('');
    const { error: rpcError } = await clientState.client.rpc(
      'luna_owner_cancel_worker_invitation_v1',
      { p_invitation_id: invitationId },
    );
    if (rpcError) setError('The invitation could not be cancelled. Try again.');
    else setNotice('Invitation cancelled.');
    await refresh().catch(() => undefined);
    setBusy(false);
  }

  async function revoke(membershipId: string) {
    if (clientState.kind !== 'ready' || !account?.shopId) return;
    setBusy(true);
    setError('');
    const { error: rpcError } = await clientState.client.rpc('luna_owner_revoke_worker_v1', {
      p_shop_id: account.shopId,
      p_membership_id: membershipId,
    });
    if (rpcError) setError('Worker access could not be revoked. Try again while online.');
    else {
      setNotice(
        'Worker access revoked. Past records remain in the shop history. Offline work already recorded on a device may still need review.',
      );
      setRevokeId(null);
    }
    await refresh().catch(() => undefined);
    setBusy(false);
  }

  async function resend(invitationId: string) {
    if (clientState.kind !== 'ready') return;
    setBusy(true);
    setError('');
    const result = await clientState.client.functions.invoke('deliver-worker-invitation', {
      body: { invitationId, resend: true },
    });
    if (result.error || result.data?.deliveryStatus !== 'sent')
      setError(
        'The invitation email was not confirmed. Cancel this invitation and create a new one if needed.',
      );
    else setNotice('Invitation email sent.');
    await refresh().catch(() => undefined);
    setBusy(false);
  }

  return (
    <section
      className="luna-settings-section luna-worker-admin"
      aria-labelledby="settings-workers-title"
    >
      <header className="luna-settings-section-head">
        <h2 id="settings-workers-title">Workers</h2>
        <p>Manage who can use the Worker app for this shop.</p>
      </header>
      <article className="owner-card luna-settings-card">
        <div className="owner-card-heading">
          <h3>Invite a Worker</h3>
          <UserPlus aria-hidden="true" />
        </div>
        <p>
          Invitations are tied to an email address and expire after seven days. Access begins only
          after the person accepts.
        </p>
        <form className="luna-worker-invite-form" onSubmit={(event) => void invite(event)}>
          <label>
            Email address
            <input
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="worker@example.com"
            />
          </label>
          <button disabled={busy}>{busy ? 'Working…' : 'Invite Worker'}</button>
        </form>
      </article>
      {error && (
        <p role="alert" className="owner-inline-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="owner-pulse">
          {notice}
        </p>
      )}
      <article className="owner-card luna-settings-card">
        <div className="owner-card-heading">
          <h3>Active Workers</h3>
          <span>
            {directory?.workers.filter((worker) => worker.status === 'active').length ?? '—'}
          </span>
        </div>
        {!directory ? (
          <p role="status">Loading Workers…</p>
        ) : directory.workers.filter((worker) => worker.status === 'active').length === 0 ? (
          <p>No Workers have active access yet. Invite someone to give them secure access.</p>
        ) : (
          <ul className="luna-worker-list">
            {directory.workers
              .filter((worker) => worker.status === 'active')
              .map((worker) => (
                <li key={worker.membershipId}>
                  <div>
                    <strong>{worker.displayName}</strong>
                    <span>{worker.email}</span>
                  </div>
                  {revokeId === worker.membershipId ? (
                    <div className="luna-worker-actions">
                      <span>
                        They will lose future shop access. Previously recorded actions remain.
                      </span>
                      <button
                        className="luna-worker-danger"
                        disabled={busy}
                        onClick={() => void revoke(worker.membershipId)}
                      >
                        Confirm revoke
                      </button>
                      <button disabled={busy} onClick={() => setRevokeId(null)}>
                        Keep access
                      </button>
                    </div>
                  ) : (
                    <button
                      className="luna-worker-revoke"
                      disabled={busy}
                      onClick={() => setRevokeId(worker.membershipId)}
                    >
                      <UserRoundX size={17} aria-hidden="true" /> Revoke access
                    </button>
                  )}
                </li>
              ))}
          </ul>
        )}
      </article>
      <article className="owner-card luna-settings-card">
        <h3>Pending invitations</h3>
        {!directory ? (
          <p role="status">Loading invitations…</p>
        ) : directory.invitations.filter((invite) => invite.status === 'pending').length === 0 ? (
          <p>There are no pending invitations.</p>
        ) : (
          <ul className="luna-worker-list">
            {directory.invitations
              .filter((invite) => invite.status === 'pending')
              .map((invite) => (
                <li key={invite.invitationId}>
                  <div>
                    <strong>{invite.email}</strong>
                    <span>
                      {invite.deliveryStatus === 'sent'
                        ? 'Email sent'
                        : invite.deliveryStatus === 'existing_account'
                          ? 'Existing LUNA account · no email sent'
                          : `Email status: ${invite.deliveryStatus}`}{' '}
                      · expires {new Date(invite.expiresAt).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="luna-worker-actions">
                    <button disabled={busy} onClick={() => void resend(invite.invitationId)}>
                      {invite.deliveryStatus === 'existing_account'
                        ? 'Send sign-in link'
                        : 'Resend'}
                    </button>
                    <button disabled={busy} onClick={() => void cancel(invite.invitationId)}>
                      Cancel invite
                    </button>
                  </div>
                </li>
              ))}
          </ul>
        )}
      </article>
      <p className="luna-worker-footnote">
        Revocation is checked by LUNA’s server for future operations. If a Worker device is offline,
        already recorded work can arrive later and remains attributable in the audit history.
      </p>
    </section>
  );
}
