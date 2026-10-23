import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronLeft, LoaderCircle } from 'lucide-react';
import { formatCents, formatQuantity, type UnitCode } from '@avyl/domain';
import { Link, useParams } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import {
  deriveAttemptPresentation,
  reconcileUnrecordedSends,
} from '../../data/local/resolution-journal';
import { getSupabaseClient } from '../../data/remote/client';
import {
  frozenResolutionTransport,
  resolveResolutionAuthorization,
} from '../../data/remote/resolution-transport';
import { attemptCopy } from '../../features/resolution/attempt-copy';
import { tabletReferenceSpokenLabel } from '../../features/resolution/tablet-reference';
import { sendRecoveryClaim } from '../../features/resolution/worker-claim';
import {
  localRecoveryReasonLine,
  WORKER_INTEGRITY_NOTICE,
  WORKER_JOURNAL_INTEGRITY_NOTICE,
  WORKER_OFFLINE_SEND,
  workerDomainLines,
  workerHeadlineCopy,
  workerModifiers,
} from '../../features/resolution/worker-presentation';
import { useShopSession } from '../../features/sessions/useShopSession';
import { readOwnWorkerSavedItemStatuses, type WorkerSavedItemStatus } from './saved-item-data';
import { SavedItemChip } from './SavedItemChip';
import { WorkerShell, type WorkerConnectionState } from './WorkerShell';

export const NOT_ON_THIS_TABLET = 'This item is not on this tablet for your account.';

function connectionState(startupState: string): WorkerConnectionState {
  if (startupState === 'ONLINE_READY') return 'online';
  if (startupState === 'OFFLINE_READY') return 'offline';
  return 'checking';
}

function quantityText(quantityThousandths: string, unitCode: string | null): string {
  try {
    return formatQuantity(BigInt(quantityThousandths), (unitCode ?? 'each') as UnitCode);
  } catch {
    return (Number(quantityThousandths) / 1000).toString();
  }
}

function paymentLabel(method: string): string {
  return method === 'cash' ? 'Cash' : method === 'card' ? 'Card' : 'Other';
}

function LocalView({ item }: { readonly item: WorkerSavedItemStatus }) {
  const view = item.localView;
  return (
    <section aria-labelledby="saved-item-local-title" className="worker-saved-local">
      <h2 className="worker-eyebrow" id="saved-item-local-title">
        On this tablet only — not a shop record
      </h2>
      {view?.kind === 'sale' ? (
        <>
          <ul>
            {view.lines.map((line, index) => (
              <li key={index}>
                <span>
                  {quantityText(line.quantityThousandths, line.unitCode)} × {line.productName}
                </span>
                <span>{formatCents(line.totalCents)}</span>
              </li>
            ))}
          </ul>
          {view.payments.length > 0 && (
            <p>
              Paid:{' '}
              {view.payments
                .map(
                  (payment) =>
                    `${paymentLabel(payment.method)} ${formatCents(payment.amountCents)}`,
                )
                .join(' · ')}
            </p>
          )}
        </>
      ) : view?.kind === 'expense' ? (
        <p>
          {formatCents(view.amountCents)} ·{' '}
          {view.paymentSource === 'till_cash' ? 'Till cash' : 'Not from till'}
        </p>
      ) : (
        <p>Details for this kind of entry are not shown on this tablet.</p>
      )}
    </section>
  );
}

type DialogKind = 'send' | 'resend' | null;

function SendDialog({
  kind,
  sending,
  onCancel,
  onConfirm,
}: {
  readonly kind: Exclude<DialogKind, null>;
  readonly sending: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="worker-dialog-backdrop">
      <div
        aria-labelledby="saved-item-send-title"
        aria-modal="true"
        className="worker-dialog"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !sending) {
            event.preventDefault();
            onCancel();
          }
        }}
        role="dialog"
      >
        <h2 id="saved-item-send-title" ref={heading} tabIndex={-1}>
          {kind === 'send' ? 'Send this entry to the Owner?' : 'Send the same request again?'}
        </h2>
        <p>
          {kind === 'send'
            ? "The Owner will see what this tablet saved. This does not record it and does not change cash or stock. Keep this tablet's saved items."
            : 'This sends exactly the same report. If it already arrived, nothing is sent twice.'}
        </p>
        {sending && <p role="status">Sending…</p>}
        <div className="worker-dialog-actions">
          <button
            className="worker-button worker-button-secondary"
            disabled={sending}
            onClick={onCancel}
            type="button"
          >
            Cancel
          </button>
          <button
            className="worker-button worker-button-primary"
            disabled={sending}
            onClick={onConfirm}
            type="button"
          >
            {kind === 'send' ? 'Send' : 'Send again'}
          </button>
        </div>
      </div>
    </div>
  );
}

function SavedItemContent({
  operationId,
  shopId,
  shopName,
}: {
  readonly operationId: string;
  readonly shopId: string;
  readonly shopName: string;
}) {
  const { account, startupState, capabilities } = useAccess();
  const session = useShopSession({ includeClosed: true });
  const [item, setItem] = useState<WorkerSavedItemStatus | null | 'loading'>('loading');
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [sending, setSending] = useState(false);
  const [online, setOnline] = useState(typeof navigator === 'undefined' || navigator.onLine);
  const [now, setNow] = useState(() => Date.now());
  const [notice, setNotice] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const sendingRef = useRef(false);
  const actorId = account?.userId;

  const reload = useCallback(async () => {
    if (!actorId) return;
    try {
      let [next] = await readOwnWorkerSavedItemStatuses(
        localDatabase,
        shopId,
        actorId,
        operationId,
      );
      const open = next?.openClaimAttempt;
      if (open?.state === 'SUBMITTED') {
        // design §11.2 reconcileUnrecordedSends runs on every journal read by the UI.
        if (await reconcileUnrecordedSends(localDatabase, open).catch(() => false))
          [next] = await readOwnWorkerSavedItemStatuses(
            localDatabase,
            shopId,
            actorId,
            operationId,
          );
      }
      setItem(next ?? null);
      setNow(Date.now());
    } catch {
      setItem(null);
    }
  }, [actorId, operationId, shopId]);

  useEffect(() => {
    const initial = window.setTimeout(() => void reload(), 0);
    const onChanged = () => void reload();
    const onOnline = () => setOnline(navigator.onLine);
    window.addEventListener('avyl:projection-changed', onChanged);
    window.addEventListener('avyl:sync-activity-changed', onChanged);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOnline);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener('avyl:projection-changed', onChanged);
      window.removeEventListener('avyl:sync-activity-changed', onChanged);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOnline);
    };
  }, [reload]);

  const closeDialog = () => {
    setDialog(null);
    window.setTimeout(() => trigger.current?.focus(), 0);
  };

  const send = async () => {
    if (sendingRef.current || !account || item === 'loading' || !item) return;
    const sessionId = session.session?.state === 'active' ? session.session.id : null;
    const client = getSupabaseClient();
    if (!sessionId || client.kind !== 'ready') return;
    sendingRef.current = true;
    setSending(true);
    setNotice(null);
    try {
      const authorization = await resolveResolutionAuthorization(client.client);
      // Without a live session nothing is prepared or sent (design §8.5.1 session cause).
      if (!authorization || authorization.actorId !== account.userId)
        setNotice('Sign in again first.');
      else
        await sendRecoveryClaim(
          localDatabase,
          {
            shopId,
            actorId: account.userId,
            deviceId: account.deviceId,
            membershipId: account.membershipId,
            authGeneration: account.authGeneration,
            shopSessionId: sessionId,
          },
          operationId,
          frozenResolutionTransport(client.client, authorization),
        );
    } finally {
      sendingRef.current = false;
      setSending(false);
      setDialog(null);
      await reload();
      window.setTimeout(() => trigger.current?.focus(), 0);
    }
  };

  const connection = connectionState(startupState);
  const shell = (children: ReactNode) => (
    <WorkerShell
      connection={connection}
      sessionLabel={session.session?.state === 'active' ? 'Shop open' : 'Shop closed'}
      shopName={shopName}
    >
      <div className="worker-saved-detail">
        <Link className="worker-text-button" to="/worker">
          <ChevronLeft aria-hidden="true" size={18} /> Home
        </Link>
        {children}
      </div>
    </WorkerShell>
  );

  if (item === 'loading')
    return shell(
      <p role="status">
        <LoaderCircle aria-hidden="true" className="worker-spin" size={18} /> Checking this tablet…
      </p>,
    );
  if (!item)
    return shell(
      <section className="worker-saved-status">
        <h1>{NOT_ON_THIS_TABLET}</h1>
        <Link className="worker-button worker-button-secondary" to="/worker">
          Home
        </Link>
      </section>,
    );

  const headline = workerHeadlineCopy[item.headline];
  const accepted = item.deliveryState === 'DELIVERED' && item.businessOutcome === 'ACCEPTED';
  const lines = item.projectionAvailable
    ? workerDomainLines(item.settlement, {
        accepted,
        productName: (productId) => item.productNames?.[productId] ?? 'Product',
        formatAmount: formatCents,
      })
    : [];
  const attempt = item.pendingRegistration ?? item.openClaimAttempt;
  const presentation =
    item.openClaimAttempt && !item.pendingRegistration
      ? deriveAttemptPresentation(item.openClaimAttempt, now)
      : null;
  const copy = presentation && attempt ? attemptCopy(presentation, attempt, 'worker') : null;
  const sessionActive = session.session?.state === 'active';
  const canSendNow = online && capabilities.canSync && sessionActive;
  const firstSend = item.headline === 'local_recovery';
  // design §11.3: a SUBMITTED claim is resent only by explicit confirmation; while another screen
  // holds the send lease the control stays visible but disabled until the lease ends.
  const resend =
    item.headline === 'claim_unconfirmed' &&
    (item.pendingRegistration !== null || item.openClaimAttempt?.state === 'SUBMITTED');
  const resendBlocked = presentation !== null && !presentation.mayResend;
  const status =
    item.headline === 'claim_unconfirmed' && copy?.text && presentation?.key !== 'ambiguous'
      ? copy.text
      : headline.copy;

  return shell(
    <>
      <header className="worker-saved-header">
        <h1>
          {[
            item.typeLabel,
            item.totalCents === null ? null : formatCents(item.totalCents),
            new Date(item.createdAt).toLocaleString(),
          ]
            .filter(Boolean)
            .join(' · ')}
        </h1>
      </header>

      <section aria-label="Status" aria-live="polite" className="worker-saved-status" role="status">
        <SavedItemChip headline={item.headline} />
        <p>{status}</p>
        {item.deliveryState === 'LOCAL_RECOVERY' && (
          <p className="worker-muted">{localRecoveryReasonLine(item.lastTransportMessageCode)}</p>
        )}
        {workerModifiers(item.settlement).map((modifier) => (
          <span className="worker-saved-modifier" key={modifier}>
            {modifier}
          </span>
        ))}
      </section>

      {notice && (
        <p className="worker-muted" role="status">
          {notice}
        </p>
      )}

      {(item.fault !== null || item.claimConflict || item.journalFault) && (
        <section className="worker-saved-alert" role="alert">
          <AlertTriangle aria-hidden="true" size={20} />
          <p>
            {item.fault !== null || item.claimConflict
              ? WORKER_INTEGRITY_NOTICE
              : WORKER_JOURNAL_INTEGRITY_NOTICE}
          </p>
        </section>
      )}

      <LocalView item={item} />

      {lines.length > 0 && (
        <section aria-labelledby="saved-item-totals-title" className="worker-saved-totals">
          <h2 id="saved-item-totals-title">This tablet&apos;s totals</h2>
          <ul>
            {lines.map((line, index) => (
              <li key={`${line.domain}:${index}`}>{line.text}</li>
            ))}
          </ul>
        </section>
      )}

      {item.deliveryState === 'LOCAL_RECOVERY' && item.tabletReference && (
        <section aria-labelledby="saved-item-reference-title" className="worker-saved-reference">
          <h2 id="saved-item-reference-title">Tablet reference</h2>
          <p
            aria-label={tabletReferenceSpokenLabel(item.tabletReference)}
            className="worker-tablet-reference"
          >
            {item.tabletReference}
          </p>
          <p className="worker-muted">
            Tell the Owner this reference if they ask. It only helps them find this report.
          </p>
        </section>
      )}

      {(firstSend || resend) && (
        <section className="worker-saved-action">
          <button
            className="worker-button worker-button-primary"
            disabled={!canSendNow || sending || (resend && resendBlocked)}
            onClick={() => setDialog(firstSend ? 'send' : 'resend')}
            ref={trigger}
            type="button"
          >
            {firstSend ? 'Send to Owner for review' : 'Send the same request again'}
          </button>
          {!online || !capabilities.canSync ? (
            <p className="worker-muted">{WORKER_OFFLINE_SEND}</p>
          ) : !sessionActive ? (
            <p className="worker-muted">Sending is available only while the shop is trading.</p>
          ) : null}
        </section>
      )}

      {dialog && (
        <SendDialog
          kind={dialog}
          onCancel={closeDialog}
          onConfirm={() => void send()}
          sending={sending}
        />
      )}
    </>,
  );
}

export default function WorkerSavedItemPage() {
  const { account } = useAccess();
  const { operationId } = useParams();
  if (!account?.shopId || !operationId)
    return (
      <section aria-live="polite" className="worker-startup-screen" role="status">
        <LoaderCircle aria-hidden="true" className="worker-spin" size={24} />
        <h1>Loading shop…</h1>
      </section>
    );
  return (
    <SavedItemContent
      key={`${account.shopId}:${account.userId}:${operationId}`}
      operationId={operationId.toLowerCase()}
      shopId={account.shopId}
      shopName={account.shopName || 'Your shop'}
    />
  );
}
