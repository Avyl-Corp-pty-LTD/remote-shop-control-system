import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { AttentionEnvelope } from '@avyl/sync-contracts';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import {
  deriveAttemptPresentation,
  listResolutionAttemptsForSubject,
  reconcileUnrecordedSends,
  ResolutionJournalRefusedError,
  type ResolutionCommandAttemptRecord,
} from '../../data/local/resolution-journal';
import { getSupabaseClient } from '../../data/remote/client';
import {
  invalidateOwnerModules,
  ownerDashboardReads,
  ownerQueryKey,
} from '../../data/remote/owner-dashboard';
import {
  operationResolutionReads,
  ResolutionApiError,
  type OwnerResolutionSubject,
} from '../../data/remote/operation-resolution';
import {
  frozenResolutionTransport,
  resolveResolutionAuthorization,
} from '../../data/remote/resolution-transport';
import { loadStockProducts } from '../../features/inventory/inventory-client';
import { loadStockReconciliation } from '../../features/inventory/stock-reconciliation-client';
import {
  ATTEMPT_ALARM_TITLE,
  attemptCopy,
  ownerAttemptAlarmText,
} from '../../features/resolution/attempt-copy';
import {
  discardNeverSentAttempt,
  frozenRequestSummary,
  NOTE_LIMIT,
  prepareOwnerDecision,
  sendOwnerAttempt,
  type OwnerDecision,
} from '../../features/resolution/owner-commands';
import {
  deriveResolutionState,
  dispositionWhy,
  effectLabel,
  ownerActionAvailability,
  proofLabel,
  reasonText,
  resolutionStateText,
  tierCopy,
  verifyReasonCopy,
  withdrawReasonCopy,
  type ActionAvailability,
} from '../../features/resolution/presentation';
import {
  deriveTabletReference,
  tabletReferenceSpokenLabel,
} from '../../features/resolution/tablet-reference';
import { operationTypeLabel } from '../../features/resolution/worker-presentation';
import {
  COUNT_CODES,
  findClaim,
  msUntil,
  resolutionSubjectOf,
  type CommandSettlement,
  type ResolutionClaim,
} from '../../features/resolution/resolution-subject';
import { formatOwnerTime } from './owner-formatters';

// Owner ResolutionPanel (design §7.2–§7.5, §8.2, §11.4). Every region is rendered from the
// canonical subject read; the device journal only adds the pending request region. Nothing here
// infers closure from the attention list, and no control clears a fault.

/**
 * The actor's attempts for one subject; SUBMITTED rows are reconciled first, as on every journal
 * read by the UI (design §11.2). An unreadable journal shows no pending request.
 */
async function readSubjectJournal(
  shopId: string,
  actorId: string,
  subjectKey: string,
): Promise<readonly ResolutionCommandAttemptRecord[]> {
  try {
    const rows = await listResolutionAttemptsForSubject(localDatabase, shopId, actorId, subjectKey);
    let reconciled = false;
    for (const row of rows)
      if (row.state === 'SUBMITTED')
        reconciled =
          (await reconcileUnrecordedSends(localDatabase, row).catch(() => false)) || reconciled;
    return reconciled
      ? await listResolutionAttemptsForSubject(localDatabase, shopId, actorId, subjectKey)
      : rows;
  } catch {
    return [];
  }
}

function OwnerDialog({
  title,
  children,
  onCancel,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
    else dialog.setAttribute('open', '');
    dialog.querySelector<HTMLElement>('h2')?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
    };
  }, []);
  return (
    <dialog
      aria-labelledby={titleId}
      className="owner-resolution-dialog"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onCancel();
        }
      }}
      ref={ref}
    >
      <h2 id={titleId} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </dialog>
  );
}

function ActionButton({
  availability,
  label,
  onClick,
}: {
  readonly availability: ActionAvailability;
  readonly label: string;
  /** Receives the clicked button so a dialog can return focus to it (design §7.4). */
  readonly onClick: (trigger: HTMLButtonElement) => void;
}) {
  if (availability.kind === 'hidden') return null;
  const text = availability.kind === 'enabled' ? (availability.label ?? label) : label;
  return (
    <button
      disabled={availability.kind === 'disabled'}
      onClick={(event) => onClick(event.currentTarget)}
      title={availability.kind === 'disabled' ? availability.reason : undefined}
      type="button"
    >
      {text}
    </button>
  );
}

/** design §7.4 dialog wording and order (first person; stored reason codes unchanged). */
const ACKNOWLEDGE_DIALOG_REASONS: Readonly<Record<string, string>> = {
  investigated_cause_unknown: 'I investigated; the cause is unknown',
  owner_believes_effect_occurred: 'I believe the effect happened',
  owner_believes_effect_did_not_occur: 'I believe the effect did not happen',
  awaiting_external_information: 'Waiting for outside information',
  other_reviewed: 'Other — reviewed',
  corrected_by_separate_command: 'Corrected by a separate entry',
};

type DialogState =
  | { readonly kind: 'acknowledge'; readonly seqAtOpen: number }
  | { readonly kind: 'withdraw'; readonly seqAtOpen: number }
  | { readonly kind: 'resend'; readonly attempt: ResolutionCommandAttemptRecord }
  | null;

function DecisionDialog({
  state,
  subject,
  openEffects,
  replacing,
  busy,
  onCancel,
  onSubmit,
}: {
  readonly state: Extract<DialogState, { kind: 'acknowledge' | 'withdraw' }>;
  readonly subject: OwnerResolutionSubject | null;
  readonly openEffects: readonly string[];
  readonly replacing: boolean;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (decision: OwnerDecision) => void;
}) {
  const [reason, setReason] = useState<string>('');
  const [note, setNote] = useState('');
  const changed = subject === null || subject.resolutionSeq !== state.seqAtOpen;
  const acknowledge = state.kind === 'acknowledge';
  const reasons = acknowledge ? ACKNOWLEDGE_DIALOG_REASONS : withdrawReasonCopy;
  const legendId = useId();
  return (
    <OwnerDialog
      onCancel={onCancel}
      title={acknowledge ? 'Acknowledge without verifying?' : 'Withdraw your acknowledgement?'}
    >
      {acknowledge ? (
        <>
          <p>
            This records your statement. It does not verify any effect and does not close the item.
            Effects that shop records cannot prove stay open:
          </p>
          <ul>
            {openEffects.map((effect, index) => (
              <li key={`${effect}:${index}`}>{effect}</li>
            ))}
          </ul>
          {replacing && (
            <p>This replaces your current acknowledgement. The earlier one stays in history.</p>
          )}
        </>
      ) : (
        <p>
          The acknowledgement stays in history. The item returns to &ldquo;Checked — still
          open&rdquo;.
        </p>
      )}
      <fieldset aria-labelledby={legendId}>
        <legend id={legendId}>Reason (required)</legend>
        {Object.entries(reasons).map(([code, label]) => {
          const linking = code === 'corrected_by_separate_command';
          return (
            <label key={code}>
              <input
                checked={reason === code}
                disabled={linking || busy}
                name="resolution-reason"
                onChange={() => setReason(code)}
                type="radio"
                value={code}
              />
              {label}
              {linking && <span> — Linking records is not available yet.</span>}
            </label>
          );
        })}
      </fieldset>
      <label>
        Note (optional, 200 characters)
        <textarea
          disabled={busy}
          maxLength={NOTE_LIMIT}
          onChange={(event) => setNote(event.target.value.slice(0, NOTE_LIMIT))}
          value={note}
        />
      </label>
      <p aria-live="polite">
        {note.length}/{NOTE_LIMIT}
      </p>
      {changed && <p role="alert">This item changed. Review it again.</p>}
      <div className="owner-dialog-actions">
        <button disabled={busy} onClick={onCancel} type="button">
          Cancel
        </button>
        <button
          disabled={busy || reason === '' || changed}
          onClick={() =>
            onSubmit({
              kind: state.kind,
              reasonCode: reason,
              note,
            } as OwnerDecision)
          }
          type="button"
        >
          {acknowledge ? 'Record acknowledgement' : 'Withdraw acknowledgement'}
        </button>
      </div>
    </OwnerDialog>
  );
}

function FrozenRequest({ attempt }: { readonly attempt: ResolutionCommandAttemptRecord }) {
  const summary = frozenRequestSummary(attempt);
  return (
    <dl className="owner-frozen-request">
      <dt>Request</dt>
      <dd>{summary.kind}</dd>
      <dt>Reason</dt>
      <dd>{reasonText(summary.reasonCode) ?? 'None'}</dd>
      <dt>Note</dt>
      <dd>{summary.note ?? 'None'}</dd>
    </dl>
  );
}

function ClaimFacts({
  claim,
  failed,
}: {
  readonly claim: ResolutionClaim | null;
  readonly failed: boolean;
}) {
  const [copied, setCopied] = useState(false);
  if (!claim || failed) return <p>Claim details are unavailable.</p>;
  const reference = deriveTabletReference(claim.deviceId, claim.originalLocalSequence);
  return (
    <section aria-labelledby="claim-facts-title" className="owner-claim-facts">
      <h3 id="claim-facts-title">Reported by a device — not a shop record</h3>
      <dl>
        <dt>Sent by</dt>
        <dd>{claim.submittedRole === 'owner' ? 'Owner' : 'Worker'}</dd>
        <dt>Received</dt>
        <dd>{formatOwnerTime(claim.recordedAt)}</dd>
        <dt>Entry type</dt>
        <dd>
          {operationTypeLabel(claim.operationType)} · version {claim.payloadVersion}
        </dd>
        <dt>Tablet position</dt>
        <dd>{claim.originalLocalSequence}</dd>
        <dt>Report</dt>
        <dd>
          {claim.parseStatus === 'parsed' ? 'Readable' : "The tablet's report could not be read."}
        </dd>
        <dt>Account on the tablet</dt>
        <dd>
          {claim.actorProvenanceStatus === 'enrollment_verified'
            ? 'Enrolled on this tablet'
            : 'Enrollment not proven'}
        </dd>
        <dt>Device</dt>
        <dd>
          {claim.deviceId.slice(0, 8)}
          <details>
            <summary>Full device id</summary>
            {claim.deviceId}
          </details>
        </dd>
        <dt>Tablet reference</dt>
        <dd>
          <span
            aria-label={tabletReferenceSpokenLabel(reference)}
            className="owner-tablet-reference"
          >
            {reference}
          </span>{' '}
          <button
            onClick={() => {
              setCopied(false);
              void navigator.clipboard
                ?.writeText(reference)
                .then(() => setCopied(true))
                .catch(() => setCopied(false));
            }}
            type="button"
          >
            Copy
          </button>
          {copied && <span role="status"> Copied</span>}
        </dd>
      </dl>
    </section>
  );
}

export function ResolutionPanel({
  item,
  onCommandSettled,
}: {
  readonly item: AttentionEnvelope;
  readonly onCommandSettled?: ((settlement: CommandSettlement) => void) | undefined;
}) {
  const subjectRef = resolutionSubjectOf(item);
  const { account, capabilities } = useAccess();
  const queryClient = useQueryClient();
  const shopId = account?.shopId ?? '';
  const generation = account?.authGeneration ?? -1;
  const clientState = getSupabaseClient();
  const enabled = Boolean(
    subjectRef && shopId && capabilities.canAccessOwnerOnlineRoutes && clientState.kind === 'ready',
  );
  const subjectKey = ownerQueryKey(shopId, generation, 'resolution-subject', subjectRef);
  const subjectQuery = useQuery({
    queryKey: subjectKey,
    enabled,
    queryFn: () => {
      if (clientState.kind !== 'ready' || !subjectRef) throw new Error('Review unavailable.');
      return operationResolutionReads.subject(
        clientState.client,
        shopId,
        subjectRef.subjectKind,
        subjectRef.subjectId,
      );
    },
    retry: (count, error) =>
      !(error instanceof ResolutionApiError && error.code === '42501') && count < 1,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    networkMode: 'online',
  });
  const subject = subjectQuery.data ?? null;
  const dispositions = subject?.dispositions ?? [];
  const needsNames = dispositions.some((row) => row.productId !== null);
  const namesQuery = useQuery({
    queryKey: ownerQueryKey(shopId, generation, 'resolution-product-names', null),
    enabled: enabled && needsNames,
    queryFn: () => {
      if (clientState.kind !== 'ready') throw new Error('Names unavailable.');
      return loadStockProducts(clientState.client, shopId);
    },
    retry: 1,
    networkMode: 'online',
  });
  const needsCounts = dispositions.some(
    (row) => row.tier === 'verified' && row.proofCountId !== null,
  );
  const countsQuery = useQuery({
    queryKey: ownerQueryKey(shopId, generation, 'resolution-count-labels', null),
    enabled: enabled && needsCounts,
    queryFn: () => {
      if (clientState.kind !== 'ready') throw new Error('Counts unavailable.');
      return loadStockReconciliation(clientState.client, shopId);
    },
    retry: 1,
    networkMode: 'online',
  });
  const claimQuery = useQuery({
    queryKey: ownerQueryKey(shopId, generation, 'resolution-claim', subjectRef?.subjectId ?? null),
    enabled: enabled && subjectRef?.subjectKind === 'local_claim',
    queryFn: () => {
      if (clientState.kind !== 'ready' || !subjectRef) throw new Error('Claim unavailable.');
      return findClaim(clientState.client, shopId, subjectRef.subjectId);
    },
    retry: 1,
    networkMode: 'online',
  });
  const sessionQuery = useQuery({
    queryKey: ownerQueryKey(shopId, generation, 'session', null),
    enabled,
    queryFn: () => {
      if (clientState.kind !== 'ready') throw new Error('Session unavailable.');
      return ownerDashboardReads.session(clientState.client, shopId);
    },
    retry: 1,
    networkMode: 'online',
  });
  const currentSession = sessionQuery.data?.currentSession ?? null;

  // Device journal for this subject (design §11.2): reconcile on every UI read.
  const [attempts, setAttempts] = useState<readonly ResolutionCommandAttemptRecord[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [sendingHere, setSendingHere] = useState(false);
  const subjectKind = subjectRef?.subjectKind;
  const subjectId = subjectRef?.subjectId;
  const journalSubjectKey = subjectKind && subjectId ? `${subjectKind}:${subjectId}` : null;
  const actorId = account?.userId;
  const reloadJournal = useCallback(async () => {
    if (!journalSubjectKey || !actorId || !shopId) return;
    const rows = await readSubjectJournal(shopId, actorId, journalSubjectKey);
    setAttempts(rows);
    setNow(Date.now());
  }, [actorId, journalSubjectKey, shopId]);
  useEffect(() => {
    const initial = window.setTimeout(() => void reloadJournal(), 0);
    return () => window.clearTimeout(initial);
  }, [reloadJournal]);
  const openAttempt =
    attempts.find((row) => row.state === 'SUBMITTED') ??
    attempts.find((row) => row.state === 'PREPARED') ??
    null;
  // While this tab is sending, the current send token is this tab's: "Sending…", not
  // "Sending on another screen…" (design §8.5.4).
  const openPresentation = openAttempt
    ? deriveAttemptPresentation(
        openAttempt,
        now,
        sendingHere ? `${openAttempt.attemptId}:${openAttempt.sendCount}` : null,
      )
    : null;
  useEffect(() => {
    // Re-read when another screen's send lease ends (design §11.3 "disabled until it expires").
    if (!openAttempt?.inFlightUntil) return;
    const remaining = msUntil(openAttempt.inFlightUntil);
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => void reloadJournal(), remaining + 50);
    return () => window.clearTimeout(timer);
  }, [openAttempt?.inFlightUntil, reloadJournal]);
  const faulted = attempts.filter(
    (row) => row.journalIntegrityFaults.length > 0 || row.journalIntegrityFaultOverflow > 0,
  );

  const [online, setOnline] = useState(typeof navigator === 'undefined' || navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  const denied =
    subjectQuery.error instanceof ResolutionApiError && subjectQuery.error.code === '42501';
  const reader: 'loading' | 'failed' | 'null' | 'ready' = subjectQuery.isPending
    ? 'loading'
    : subjectQuery.isError
      ? 'failed'
      : subject === null
        ? 'null'
        : 'ready';
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const actions = ownerActionAvailability({
    online,
    canSync: capabilities.canSync,
    reader,
    subject,
    latestSessionActive: currentSession?.state === 'ACTIVE',
    openAttempt: openAttempt ? (openAttempt.state as 'PREPARED' | 'SUBMITTED') : null,
    sendInFlight:
      busy || openPresentation?.key === 'sending' || openPresentation?.key === 'sending_elsewhere',
  });

  const productNames = new Map(
    (namesQuery.data ?? []).map((row) => [row.productId, row.name] as const),
  );
  const productName = (productId: string) =>
    productNames.get(productId) ?? 'Product (name unavailable)';
  const countLabel = (countId: string) => {
    const count = countsQuery.data?.find((row) => row.countId === countId);
    if (!count) return null;
    const date = new Intl.DateTimeFormat('en-ZA', {
      timeZone: 'Africa/Johannesburg',
      dateStyle: 'medium',
    }).format(new Date(count.recordedAt));
    return `Stock count #${count.countOrdinal} · ${date} · approved adjustment`;
  };

  const [dialog, setDialog] = useState<DialogState>(null);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);
  const lastTrigger = useRef<HTMLButtonElement | null>(null);
  const closeDialog = () => {
    setDialog(null);
    const element = lastTrigger.current;
    window.setTimeout(() => element?.focus(), 0);
  };
  const openDecision = (kind: 'acknowledge' | 'withdraw', trigger: HTMLButtonElement) => {
    if (!subject) return;
    lastTrigger.current = trigger;
    setDialog({ kind, seqAtOpen: subject.resolutionSeq });
    // Dialogs re-read on open; a changed sequence disables submit (design §11.4).
    void subjectQuery.refetch();
  };

  const transport = async () => {
    if (clientState.kind !== 'ready' || !account) return null;
    const authorization = await resolveResolutionAuthorization(clientState.client);
    if (!authorization || authorization.actorId !== account.userId) return null;
    return frozenResolutionTransport(clientState.client, authorization);
  };

  const afterSend = async (attempt: ResolutionCommandAttemptRecord | undefined) => {
    await reloadJournal();
    if (!attempt) return;
    const presentation = deriveAttemptPresentation(attempt, Date.now());
    const copy = attemptCopy(presentation, attempt, 'owner');
    if (attempt.state !== 'TERMINAL') {
      setLastResult(null);
      return;
    }
    await invalidateOwnerModules(queryClient, shopId, generation, [
      'attention',
      'home',
      'activity',
    ]);
    const refreshed = await subjectQuery.refetch();
    if (attempt.terminalOutcome === 'ACCEPTED') {
      setLastResult(null);
      const closes = refreshed.data?.closesSubject === true;
      // Closure is announced only from the subject read, never from list absence (§7.1).
      if (!closes) setAnnouncement('Review recorded. This item is still open.');
      onCommandSettled?.({ closesSubject: closes });
    } else {
      setLastResult(copy.text);
    }
  };

  const runSend = async (attempt: ResolutionCommandAttemptRecord) => {
    const send = await transport();
    if (!send) {
      // No session: nothing was sent; the attempt stays PREPARED ("Request not sent yet").
      setLastResult('Sign in again first.');
      return;
    }
    setSendingHere(true);
    // Show the persisted SUBMITTED row with this tab's lease while the request is in flight.
    const showSending = window.setTimeout(() => void reloadJournal(), 150);
    const result = await sendOwnerAttempt(localDatabase, attempt, send)
      .catch((error) => {
        if (error instanceof ResolutionJournalRefusedError) return undefined;
        throw error;
      })
      .finally(() => {
        window.clearTimeout(showSending);
        setSendingHere(false);
      });
    await afterSend(result);
  };

  const guarded = async (work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setAnnouncement(null);
    try {
      await work();
    } catch {
      setLastResult('We could not confirm whether this was saved. Send the same request again.');
      await reloadJournal();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const decide = (decision: OwnerDecision) =>
    guarded(async () => {
      if (!subject || !subjectRef || !account || !currentSession) return;
      const attempt = await prepareOwnerDecision(
        localDatabase,
        {
          shopId,
          actorId: account.userId,
          deviceId: account.deviceId,
          membershipId: account.membershipId,
          shopSessionId: currentSession.sessionId,
        },
        subjectRef,
        subject.resolutionSeq,
        decision,
      );
      setDialog(null);
      await runSend(attempt);
    });

  const verifyReasonDefault: keyof typeof verifyReasonCopy =
    subject?.resolutionSeq === 0
      ? 'initial_review'
      : dispositions.some(
            (row) => row.domain === 'goods' && COUNT_CODES.has(row.code ?? row.classificationCode),
          )
        ? 'recheck_after_count_decision'
        : 'recheck_other';
  const [verifyReason, setVerifyReason] = useState<keyof typeof verifyReasonCopy | null>(null);
  const chosenVerifyReason = verifyReason ?? verifyReasonDefault;

  if (!subjectRef) return null;
  const derived = deriveResolutionState(subject);
  const verifiedCount = dispositions.filter((row) => row.tier === 'verified').length;
  const openCount = dispositions.length - verifiedCount;
  const stateText = resolutionStateText(derived, openCount);
  const openEffects = dispositions
    .filter((row) => row.tier !== 'verified')
    .map((row) => effectLabel(row, productName));
  const pendingCopy =
    openAttempt && openPresentation ? attemptCopy(openPresentation, openAttempt, 'owner') : null;

  return (
    <section
      aria-busy={busy}
      aria-label={
        item.canonicalRef.kind === 'local_recovery_claim'
          ? 'Device recovery claim review'
          : 'Operation review'
      }
      className="owner-resolution-panel"
    >
      <div aria-live="polite" className="owner-resolution-status" role="status">
        {denied ? (
          <strong>Owner access is required.</strong>
        ) : reader === 'loading' ? (
          <strong>Loading review…</strong>
        ) : reader === 'failed' ? (
          <>
            <strong>Review details are unavailable.</strong>
            <p>Refresh to try again.</p>
            <button onClick={() => void subjectQuery.refetch()} type="button">
              Refresh
            </button>
          </>
        ) : (
          <>
            <strong>{stateText.label}</strong>
            {subject && subject.resolutionSeq > 0 && (
              <span> · Review #{subject.resolutionSeq}</span>
            )}
            <p>{stateText.copy}</p>
          </>
        )}
        {announcement && <p>{announcement}</p>}
      </div>

      {subject && dispositions.length > 0 && (
        <>
          <table className="owner-resolution-effects">
            <caption>Effects</caption>
            <thead>
              <tr>
                <th scope="col">Effect</th>
                <th scope="col">Status</th>
                <th scope="col">Why</th>
                <th scope="col">Proof</th>
              </tr>
            </thead>
            <tbody>
              {dispositions.map((row) => {
                const why = dispositionWhy(row);
                const proof = proofLabel(row, countLabel);
                return (
                  <tr key={row.lineNo}>
                    <th scope="row" data-label="Effect">
                      {effectLabel(row, productName)}
                    </th>
                    <td data-label="Status">
                      <span aria-hidden="true">
                        {row.tier === 'verified' ? '✓ ' : row.tier === 'acknowledged' ? '◐ ' : '○ '}
                      </span>
                      {tierCopy[row.tier]}
                    </td>
                    <td data-label="Why">
                      {why.why}
                      {why.classification && <span> {why.classification}</span>}
                    </td>
                    <td data-label="Proof">{proof ?? '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p>
            {subject.closesSubject
              ? 'All effects verified. This item is closed.'
              : `${verifiedCount} of ${dispositions.length} effects verified. ${openCount} still open.`}
          </p>
          {dispositions.some((row) => row.code === 'claim_tracked_by_operation') && (
            <p>This claim follows the original operation&apos;s review.</p>
          )}
        </>
      )}

      {subject && subject.recordKind && (
        <section aria-label="Latest review" className="owner-resolution-latest">
          <p>
            Latest review:{' '}
            {subject.recordKind === 'verify'
              ? 'Canonical check'
              : subject.recordKind === 'acknowledge'
                ? 'Acknowledged'
                : 'Acknowledgement withdrawn'}
            {subject.reasonCode && <> — {reasonText(subject.reasonCode)}</>}
          </p>
          {subject.note !== null && <p className="owner-resolution-note">{subject.note}</p>}
          <p>{subject.ackActive ? 'Acknowledgement active' : 'No active acknowledgement'}</p>
          {subject.links.length > 0 && <p>Linked entries: {subject.links.join(', ')}</p>}
        </section>
      )}

      {subjectRef.subjectKind === 'local_claim' && !claimQuery.isPending && (
        <ClaimFacts claim={claimQuery.data ?? null} failed={claimQuery.isError} />
      )}

      {faulted.map((attempt) => {
        const copy = attemptCopy(deriveAttemptPresentation(attempt, now), attempt, 'owner');
        return (
          <section
            aria-label={ATTEMPT_ALARM_TITLE}
            className="owner-resolution-alarm"
            key={attempt.attemptId}
            role="alert"
          >
            <h3>{ATTEMPT_ALARM_TITLE}</h3>
            <p>{ownerAttemptAlarmText(copy)}</p>
          </section>
        );
      })}

      {openAttempt && openPresentation && (
        <section aria-label="Pending request" className="owner-resolution-pending">
          <h3>
            {openAttempt.state === 'PREPARED' ? 'Request not sent yet' : 'Request not confirmed'}
          </h3>
          {openAttempt.state === 'PREPARED' ? (
            <p>A request was prepared on this device but never sent.</p>
          ) : openPresentation.key === 'ambiguous' && !openPresentation.alarm ? (
            <p>
              Your &ldquo;{frozenRequestSummary(openAttempt).kind}&rdquo; request
              {frozenRequestSummary(openAttempt).reasonCode
                ? ` (${reasonText(frozenRequestSummary(openAttempt).reasonCode)})`
                : ''}{' '}
              was sent but AVYL could not confirm the result. Sending the same request again is
              safe: if it was already saved, AVYL shows the saved result and saves nothing twice.
              {openPresentation.sessionCause ? ' Sign in again first.' : ''}
            </p>
          ) : (
            pendingCopy?.text && <p>{pendingCopy.text}</p>
          )}
          <FrozenRequest attempt={openAttempt} />
        </section>
      )}

      {lastResult && (
        <p className="owner-resolution-result" role="status">
          {lastResult}
        </p>
      )}

      <div className="owner-resolution-actions">
        {actions.check.kind !== 'hidden' && (
          <div>
            <label>
              Reason
              <select
                disabled={actions.check.kind === 'disabled' || subject?.resolutionSeq === 0}
                onChange={(event) =>
                  setVerifyReason(event.target.value as keyof typeof verifyReasonCopy)
                }
                value={chosenVerifyReason}
              >
                {(subject?.resolutionSeq === 0
                  ? (['initial_review'] as const)
                  : ([
                      'recheck_after_count_decision',
                      'recheck_after_new_operation',
                      'recheck_other',
                    ] as const)
                ).map((code) => (
                  <option key={code} value={code}>
                    {verifyReasonCopy[code]}
                  </option>
                ))}
              </select>
            </label>
            <ActionButton
              availability={actions.check}
              label="Record canonical check"
              onClick={() => void decide({ kind: 'verify', reasonCode: chosenVerifyReason })}
            />
            <p className="owner-muted">
              Adds a permanent review record using current shop records.
            </p>
          </div>
        )}
        <ActionButton
          availability={actions.acknowledge}
          label="Acknowledge without verifying…"
          onClick={(trigger) => openDecision('acknowledge', trigger)}
        />
        <ActionButton
          availability={actions.withdraw}
          label="Withdraw acknowledgement…"
          onClick={(trigger) => openDecision('withdraw', trigger)}
        />
        {openAttempt?.state === 'SUBMITTED' && (
          <ActionButton
            availability={actions.resend}
            label="Send the same request again"
            onClick={(trigger) => {
              lastTrigger.current = trigger;
              setDialog({ kind: 'resend', attempt: openAttempt });
            }}
          />
        )}
        {openAttempt?.state === 'PREPARED' && (
          <>
            <ActionButton
              availability={actions.resend}
              label="Send"
              onClick={() => void guarded(() => runSend(openAttempt))}
            />
            <ActionButton
              availability={actions.discard}
              label="Discard — never sent"
              onClick={() =>
                void guarded(async () => {
                  await discardNeverSentAttempt(localDatabase, openAttempt);
                  await reloadJournal();
                })
              }
            />
          </>
        )}
        {actions.message && actions.check.kind !== 'enabled' && !denied && (
          <p className="owner-muted">{actions.message}</p>
        )}
        {item.actionRoute === 'stock' &&
          dispositions.some(
            (row) => row.domain === 'goods' && COUNT_CODES.has(row.code ?? row.classificationCode),
          ) && <Link to="/owner/stock">Open stock reconciliation</Link>}
      </div>

      {subject && subject.resolutionSeq > 0 && (
        <p className="owner-muted">
          Review #{subject.resolutionSeq} is the latest. Earlier reviews:{' '}
          {subject.resolutionSeq - 1} (history view not yet available).
        </p>
      )}

      {dialog && dialog.kind !== 'resend' && (
        <DecisionDialog
          busy={busy}
          onCancel={closeDialog}
          onSubmit={(decision) => void decide(decision)}
          openEffects={openEffects}
          replacing={subject?.ackActive === true}
          state={dialog}
          subject={subject}
        />
      )}
      {dialog?.kind === 'resend' && (
        <OwnerDialog onCancel={closeDialog} title="Send the same request again?">
          <FrozenRequest attempt={dialog.attempt} />
          <p>
            This sends exactly the same request. If it was already saved, nothing is saved twice.
          </p>
          <div className="owner-dialog-actions">
            <button disabled={busy} onClick={closeDialog} type="button">
              Cancel
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void guarded(async () => {
                  const attempt = dialog.attempt;
                  setDialog(null);
                  await runSend(attempt);
                })
              }
              type="button"
            >
              Send again
            </button>
          </div>
        </OwnerDialog>
      )}
    </section>
  );
}
