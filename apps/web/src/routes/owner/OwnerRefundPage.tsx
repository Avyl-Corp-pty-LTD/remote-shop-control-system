import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Ban,
  Check,
  CircleAlert,
  Clock,
  HandCoins,
  History,
  LayoutDashboard,
  Receipt,
  RefreshCw,
  ScrollText,
  Search,
  Undo2,
  UserCheck,
} from 'lucide-react';
import { parseRandsToCents } from '@avyl/domain';
import {
  ownerSaleRefundPreviewV1Schema,
  type OwnerSaleRefundPreviewV1,
  type RefundExecutionTask,
} from '@avyl/sync-contracts';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { useShopSession } from '../../features/sessions/useShopSession';
import {
  prepareOwnerRefundAction,
  reconcileOwnerRefundAuthorizationDraft,
  readLastOwnerRefundSale,
  rememberOwnerRefundSale,
  readOwnerRefundAction,
  submitOwnerRefundAction,
  type OwnerRefundActionDraft,
  type OwnerRefundActionResult,
} from '../../features/refunds/owner-refund-client';
import {
  refundManagementReaders,
  refundReaderMessage,
  type OwnerRefundApprovalRequest,
  type OwnerRefundPolicyReader,
} from '../../features/refunds/refund-management-readers';
import { OwnerPageTitle } from './OwnerPageTitle';
import { InfoRow, MetricCard, StatePanel, WorkspacePanel } from './owner-workspace-ui';
import { formatOwnerTime } from './owner-formatters';
import {
  APPROVAL_HEADING,
  APPROVAL_STATUS,
  ATTEMPT_OUTCOME,
  AUTHORIZATION_STATUS,
  DECISION_NOTE_MAX,
  REFUND_REASON_LABELS,
  RETURN_CONDITION_LABELS,
  TASK_STAGE_COPY,
  authorityFailureMessage,
  codeLabel,
  decisionFailureMessage,
  escalationLabel,
  isPastExpiry,
  mergeActivityItems,
  money,
  reachedStage,
  refundTaskStage,
  sentence,
  shortRef,
} from './refund-presentation';
import {
  AuthorizationHistory,
  RefundBadge,
  SettlementDetail,
  StageExplainer,
  StageTrack,
  type SettlementRead,
} from './RefundWorkspaceParts';
import '../../styles/luna-owner-refunds.css';

const refundSections = ['overview', 'exceptions', 'activity', 'policy', 'search'] as const;
type RefundSection = (typeof refundSections)[number];
const refundSectionLabels: Record<RefundSection, string> = {
  overview: 'Overview',
  exceptions: 'Exceptions',
  activity: 'Activity',
  policy: 'Policy',
  search: 'Search a sale',
};
const refundSectionIcons = {
  overview: LayoutDashboard,
  exceptions: CircleAlert,
  activity: History,
  policy: ScrollText,
  search: Search,
} as const;

type PlanPayload = {
  saleId: string;
  expectedRevision: number;
  lines: Array<{
    sourceType: 'sale_line' | 'replacement_line';
    sourceLineId: string;
    reverseQuantityThousandths: string;
    returnDisposition:
      | 'returned_sellable'
      | 'returned_damaged'
      | 'returned_expired'
      | 'not_returned'
      | 'digital';
  }>;
  tenderInstruction: {
    cashReversalCents: string;
    cardReversalCents: string;
    creditReversalCents: string;
  };
  reimbursementInstruction: { cashCents: string; cardCents: string };
  stockEffectAck: 'none' | 'defer_to_count';
  reasonCode: string;
};

function centsInput(value: string): string {
  if (/^0(?:\.0{1,2})?$/u.test(value.trim())) return '0';
  return parseRandsToCents(value).toString();
}

function quantityThousandths(value: string): string {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,3}))?$/u.exec(value.trim());
  if (!match) throw new Error('Enter a quantity with at most three decimal places.');
  return (BigInt(match[1]!) * 1000n + BigInt((match[2] ?? '').padEnd(3, '0') || '0')).toString();
}

/** Exact thousandths as a three-decimal quantity, without floating point. */
function quantityText(thousandths: string): string {
  if (!/^\d+$/u.test(thousandths)) return 'quantity unavailable';
  const value = BigInt(thousandths);
  return `${value / 1000n}.${(value % 1000n).toString().padStart(3, '0')}`;
}

function denialMessage(code: string | null | undefined): string {
  if (!code) return 'The plan is currently eligible. Authorization will revalidate it.';
  const messages: Record<string, string> = {
    sale_not_found: 'Sale not found in this shop.',
    sale_revision_conflict:
      'The sale changed since this review. Refresh the preview and review the plan again.',
    refund_authorization_open:
      'An existing refund authorization reserves this sale. Review its attempts below.',
    refund_line_not_effective: 'One or more selected lines no longer have refundable quantity.',
    refund_line_invalid: 'The selected return disposition does not match the product type.',
    refund_line_amount_invalid:
      'The selected quantity does not have a valid canonical refund amount.',
    refund_duplicate_source_line: 'Each original sale line can appear only once in the plan.',
    refund_tender_allocation_invalid:
      'Tender amounts must equal the selected refund amount and stay within original tender limits.',
    credit_obligation_not_found:
      'The original sale has no eligible credit obligation for this credit reversal.',
    debt_first_violation:
      'Credit must first reduce the remaining obligation before any excess is reimbursed.',
    credit_reimbursement_invalid:
      'Credit excess reimbursement exceeds the permitted cash or card amount.',
    stock_effect_ack_required:
      'A sellable physical return requires stock restoration to be deferred to a count.',
    sale_financial_state_invalid:
      'The original sale has an invalid tender balance. Ask an Owner administrator to review the source records.',
    invalid_payload: 'Some plan values are invalid. Review the fields and preview again.',
    amount_out_of_range: 'The amount exceeds the supported range.',
  };
  return (
    messages[code] ??
    `The canonical refund policy returned ${code}. Refresh the sale before continuing.`
  );
}

function operationMessage(
  action: OwnerRefundActionDraft['action'],
  result: OwnerRefundActionResult,
): string {
  if (result.kind === 'blocked' || result.kind === 'uncertain')
    return result.kind === 'uncertain'
      ? 'The server response is uncertain. Recover this same saved operation before starting another action.'
      : result.message;
  if (result.kind === 'rejected') return denialMessage(result.code);
  if (action === 'sale.refund.authorize')
    return 'Authorization accepted. This is not proof that money was paid out.';
  if (action === 'sale.refund.cancel')
    return 'Authorization cancelled by the server. No payout was recorded by this cancellation.';
  return 'Refund completion accepted by the server. The refund is now completed in canonical records.';
}

function methodLabel(method: 'cash' | 'card'): string {
  return method === 'cash' ? 'Cash' : 'Card';
}

const SALE_REFERENCE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export default function OwnerRefundPage() {
  const { account, startupState } = useAccess();
  const sessionState = useShopSession({ includeClosed: true });
  const session = sessionState.session;
  const [searchParams] = useSearchParams();
  const [saleInput, setSaleInput] = useState(searchParams.get('saleId') ?? '');
  const [saleId, setSaleId] = useState(searchParams.get('saleId') ?? '');
  const [preview, setPreview] = useState<OwnerSaleRefundPreviewV1 | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [dispositions, setDispositions] = useState<
    Record<string, PlanPayload['lines'][number]['returnDisposition']>
  >({});
  const [cash, setCash] = useState('0.00');
  const [card, setCard] = useState('0.00');
  const [credit, setCredit] = useState('0.00');
  const [reimbCash, setReimbCash] = useState('0.00');
  const [reasonCode, setReasonCode] = useState('customer_return');
  const [cancelReasonCode, setCancelReasonCode] = useState('owner_requested');
  const [stockAck, setStockAck] = useState<'none' | 'defer_to_count'>('none');
  const [candidate, setCandidate] = useState<{ payload: PlanPayload; signature: string } | null>(
    null,
  );
  const [savedAction, setSavedAction] = useState<OwnerRefundActionDraft | null>(null);
  const [settlement, setSettlement] = useState<SettlementRead>({ status: 'idle' });
  const settlementSequence = useRef(0);
  const requestedSection = searchParams.get('view');
  const section: RefundSection = refundSections.includes(requestedSection as RefundSection)
    ? (requestedSection as RefundSection)
    : searchParams.get('saleId')
      ? 'search'
      : 'overview';

  /* eslint-disable react-hooks/set-state-in-effect -- Clear confidential refund detail immediately when the active shop identity changes. */
  useEffect(() => {
    settlementSequence.current += 1;
    setSettlement({ status: 'idle' });
    if (!account || account.role !== 'owner') {
      setPreview(null);
      setSavedAction(null);
      setError(null);
      setMessage(null);
      return;
    }
    setPreview(null);
    setSavedAction(null);
  }, [account]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const currentPayload = useMemo((): PlanPayload | null => {
    if (!preview || !saleId || !Number.isSafeInteger(Number(preview.revision))) return null;
    try {
      const lines = preview.lines.flatMap((line) => {
        const qty = quantities[line.sourceLineId] ?? '';
        if (!qty || Number(qty) === 0) return [];
        return [
          {
            sourceType: line.sourceType,
            sourceLineId: line.sourceLineId,
            reverseQuantityThousandths: quantityThousandths(qty),
            returnDisposition:
              dispositions[line.sourceLineId] ??
              (line.productKind === 'physical' ? 'not_returned' : 'digital'),
          },
        ];
      });
      if (lines.length === 0) return null;
      return {
        saleId,
        expectedRevision: Number(preview.revision),
        lines,
        tenderInstruction: {
          cashReversalCents: centsInput(cash),
          cardReversalCents: centsInput(card),
          creditReversalCents: centsInput(credit),
        },
        reimbursementInstruction: { cashCents: centsInput(reimbCash), cardCents: '0' },
        stockEffectAck: stockAck,
        reasonCode: reasonCode.trim(),
      };
    } catch {
      return null;
    }
  }, [
    preview,
    saleId,
    quantities,
    dispositions,
    cash,
    card,
    credit,
    reimbCash,
    stockAck,
    reasonCode,
  ]);

  /**
   * Completed refunds for the sale, from the Owner sale detail reader. It is read separately from
   * the refund preview: a failure here never hides the preview or reads as "no refunds".
   */
  const loadSettlement = useCallback(
    async (targetSaleId: string) => {
      if (!account || account.role !== 'owner') return;
      const sequence = ++settlementSequence.current;
      setSettlement({ status: 'loading' });
      try {
        const client = getSupabaseClient();
        if (client.kind !== 'ready') throw new Error('offline');
        const detail = await ownerDashboardReads.saleDetailV2(
          client.client,
          account.shopId,
          targetSaleId,
        );
        if (sequence === settlementSequence.current) setSettlement({ status: 'ready', detail });
      } catch {
        if (sequence === settlementSequence.current) setSettlement({ status: 'error' });
      }
    },
    [account],
  );

  const refreshPreview = useCallback(
    async (targetSaleId: string, plan: unknown = null) => {
      if (!account || account.role !== 'owner') return;
      setLoading(true);
      setError(null);
      try {
        await rememberOwnerRefundSale(account, targetSaleId);
        const client = getSupabaseClient();
        if (client.kind !== 'ready') throw new Error('Connect to review or manage refunds.');
        const data = await ownerDashboardReads.saleRefundPreviewV1(
          client.client,
          account.shopId,
          targetSaleId,
          plan,
        );
        const parsed = ownerSaleRefundPreviewV1Schema.parse(data);
        setPreview(parsed);
        if (parsed.saleId) void loadSettlement(parsed.saleId);
        else {
          settlementSequence.current += 1;
          setSettlement({ status: 'idle' });
        }
        if (!plan) {
          setQuantities({});
          setDispositions(
            Object.fromEntries(
              parsed.lines.map((line) => [
                line.sourceLineId,
                line.productKind === 'physical' ? 'not_returned' : 'digital',
              ]),
            ) as typeof dispositions,
          );
          setCandidate(null);
          const authorizationDraft = await reconcileOwnerRefundAuthorizationDraft({
            account,
            saleId: targetSaleId,
            preview: parsed,
          });
          const authorizationNeedsRecovery =
            authorizationDraft &&
            ['ready', 'submitted', 'uncertain'].includes(authorizationDraft.state);
          if (authorizationNeedsRecovery) setSavedAction(authorizationDraft);
          else {
            const action = parsed.existingAuthorization
              ? 'sale.refund.cancel'
              : 'sale.refund.authorize';
            const targetId = parsed.existingAuthorization?.authorizationId ?? targetSaleId;
            setSavedAction(
              action === 'sale.refund.authorize'
                ? authorizationDraft
                : await readOwnerRefundAction({ account, action, targetId }),
            );
          }
        }
      } catch (cause) {
        setError(
          cause instanceof Error ? cause.message : 'Refund information could not be loaded.',
        );
        setPreview(null);
      } finally {
        setLoading(false);
      }
    },
    [account, loadSettlement],
  );

  useEffect(() => {
    const initial = searchParams.get('saleId');
    const timer = window.setTimeout(() => {
      void (async () => {
        const remembered =
          initial && /^[0-9a-f-]{36}$/iu.test(initial)
            ? initial
            : account?.role === 'owner'
              ? await readLastOwnerRefundSale(account)
              : null;
        if (!remembered) return;
        setSaleInput(remembered);
        setSaleId(remembered);
        await refreshPreview(remembered);
      })();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [searchParams, refreshPreview, account]);

  function loadSale(event: React.FormEvent) {
    event.preventDefault();
    const id = saleInput.trim();
    if (!id) {
      setInputError('Enter the original sale reference.');
      return;
    }
    if (!SALE_REFERENCE.test(id)) {
      setInputError(
        'That isn’t a valid sale reference. Copy it from the receipt, Owner Sales or the sale details page.',
      );
      return;
    }
    setInputError(null);
    setMessage(null);
    setSaleId(id);
    void refreshPreview(id);
  }

  async function previewPlan() {
    if (!currentPayload) {
      setError('Choose a valid quantity and complete the plan fields before previewing.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const client = getSupabaseClient();
      if (client.kind !== 'ready' || !account) throw new Error('Connect to preview the plan.');
      const value = await ownerDashboardReads.saleRefundPreviewV1(
        client.client,
        account.shopId,
        saleId,
        currentPayload,
      );
      const parsed = ownerSaleRefundPreviewV1Schema.parse(value);
      setPreview(parsed);
      setCandidate({ payload: currentPayload, signature: JSON.stringify(currentPayload) });
      setMessage(parsed.planPreview ? denialMessage(parsed.planPreview.denialReasonCode) : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The plan preview failed.');
      setCandidate(null);
    } finally {
      setLoading(false);
    }
  }

  async function runAction(
    action: OwnerRefundActionDraft['action'],
    targetId: string,
    payload: unknown,
  ) {
    if (!account || account.role !== 'owner' || !session || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const draft = await prepareOwnerRefundAction({
        account,
        startupState,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        action,
        targetId,
        payload,
      });
      setSavedAction(draft);
      const result = await submitOwnerRefundAction({
        account,
        startupState,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        draft,
      });
      setMessage(operationMessage(action, result));
      const saved = await readOwnerRefundAction({ account, action, targetId });
      setSavedAction(saved);
      if (result.kind === 'accepted' || result.kind === 'rejected') await refreshPreview(saleId);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message === 'refund_recovery_exists'
          ? 'A saved operation has a different payload. Recover the original action first.'
          : cause instanceof Error && cause.message === 'refund_authorization_still_resolved'
            ? 'The prior authorization outcome is still current or unresolved. Refresh canonical state before authorizing again.'
            : 'Refund action could not be prepared safely. Refresh canonical state before retrying.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function recoverAction() {
    if (!account || !savedAction || !session || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await submitOwnerRefundAction({
        account,
        startupState,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        draft: savedAction,
      });
      setMessage(operationMessage(savedAction.action, result));
      setSavedAction(
        await readOwnerRefundAction({
          account,
          action: savedAction.action,
          targetId: savedAction.targetId,
        }),
      );
      if (result.kind === 'accepted' || result.kind === 'rejected') await refreshPreview(saleId);
    } catch {
      setError('Saved refund operation could not be recovered. Do not create another operation.');
    } finally {
      setBusy(false);
    }
  }

  const existing = preview?.existingAuthorization ?? null;
  const currentSignature = currentPayload ? JSON.stringify(currentPayload) : null;
  const planUnchanged = Boolean(candidate && currentSignature === candidate.signature);
  const sessionOnline = Boolean(
    account?.role === 'owner' &&
    startupState === 'ONLINE_READY' &&
    session?.state === 'active' &&
    !sessionState.stale,
  );
  const lineNames = new Map(
    (preview?.lines ?? []).map((line) => [line.sourceLineId, `${line.productName}`]),
  );

  return (
    <div className="owner-page luna-fp luna-refunds">
      <OwnerPageTitle>Refunds</OwnerPageTitle>
      <div className="luna-refunds-intro">
        <p className="luna-ws-intro">
          Manage refund requests, payout activity, shop policy and refund history.
        </p>
        <details className="luna-refunds-about">
          <summary>How refunds and payouts work</summary>
          <p>
            Workers can handle refunds that fit your policy; anything outside it comes to you as an
            exception. Refund payouts are physical till cash. An authorization reserves the refund
            but does not pay the customer, and a Worker’s payout report is their statement — LUNA
            does not independently verify the cash handover. A refund is final only once it is
            completed.
          </p>
        </details>
      </div>
      <nav className="luna-cc-tabs luna-refunds-tabs" aria-label="Refund management sections">
        <ul>
          {refundSections.map((item) => {
            const params = new URLSearchParams(searchParams);
            params.set('view', item);
            if (item !== 'search') params.delete('saleId');
            const Icon = refundSectionIcons[item];
            return (
              <li key={item}>
                <Link
                  aria-current={section === item ? 'page' : undefined}
                  className="luna-cc-tab"
                  to={`/owner/refunds?${params.toString()}`}
                  preventScrollReset
                >
                  <Icon aria-hidden="true" />
                  {refundSectionLabels[item]}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      {account?.role === 'owner' && (
        <OwnerRefundControlPanel shopId={account.shopId} view={section} />
      )}
      {section === 'search' && (
        <div className="luna-refunds-section">
          <section
            className="owner-card luna-panel luna-fp-panel luna-refunds-search"
            aria-labelledby="refund-search-heading"
          >
            <div className="luna-ws-panel-head">
              <h2 id="refund-search-heading">Find an original sale</h2>
            </div>
            <p className="luna-fp-panel-description">
              Enter the sale reference from the receipt or sale details.
            </p>
            <form onSubmit={loadSale} className="luna-refunds-search-form" noValidate>
              <label htmlFor="refund-sale-id">Original sale reference</label>
              <div className="luna-refunds-search-row">
                <input
                  id="refund-sale-id"
                  value={saleInput}
                  onChange={(event) => {
                    setSaleInput(event.target.value);
                    setInputError(null);
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={inputError ? true : undefined}
                  aria-describedby={
                    inputError ? 'refund-sale-hint refund-sale-error' : 'refund-sale-hint'
                  }
                />
                <button
                  type="submit"
                  className="luna-ws-button luna-ws-button-primary"
                  disabled={loading}
                >
                  <Search aria-hidden="true" />
                  Find sale
                </button>
              </div>
              <p id="refund-sale-hint" className="luna-fp-definition">
                Search works by sale reference only — not by customer name, date or amount.
              </p>
              {inputError && (
                <p id="refund-sale-error" role="alert" className="luna-refunds-field-error">
                  {inputError}
                </p>
              )}
            </form>
            {!sessionOnline && (
              <p role="status" className="luna-refunds-note">
                Refund authorization, cancellation, and finalization require an online Owner and an
                active shop session.
              </p>
            )}
            {error && (
              <p role="alert" className="luna-refunds-inline-alert">
                {error}
              </p>
            )}
            {message && (
              <p role="status" className="luna-refunds-message">
                {message}
              </p>
            )}
            {!saleId && !preview && !loading && !inputError && (
              <p className="luna-fp-muted luna-refunds-empty-hint">
                No sale selected yet. You can also open refunds from a sale’s details in Shop
                Reports.
              </p>
            )}
          </section>
          {savedAction && ['submitted', 'uncertain'].includes(savedAction.state) && (
            <section
              aria-label="Saved refund operation recovery"
              className="owner-card luna-panel luna-fp-banner luna-refunds-recovery"
              data-status="NEEDS_ATTENTION"
            >
              <p className="luna-fp-banner-title">A saved refund operation needs checking</p>
              <p>
                A saved refund operation may have reached AVYL. Recover its existing identity before
                starting another action.
              </p>
              <div className="luna-fp-actions">
                <button
                  type="button"
                  className="luna-ws-button luna-ws-button-primary"
                  disabled={!sessionOnline || busy}
                  onClick={() => void recoverAction()}
                >
                  Recover same operation
                </button>
              </div>
            </section>
          )}
          {savedAction?.action === 'sale.refund.authorize' &&
            savedAction.state === 'accepted' &&
            !preview?.existingAuthorization && (
              <p role="status" className="luna-refunds-note">
                A prior authorization was accepted. Its server state is not yet resolved in this
                preview, so a new authorization is blocked.
              </p>
            )}
          {loading && (
            <p role="status" className="luna-fp-inline-status">
              Checking current sale and refund eligibility…
            </p>
          )}
          {preview && !loading && !preview.saleId && (
            <section
              className="owner-card luna-panel luna-fp-panel"
              aria-label="Refund eligibility"
            >
              <div className="luna-ws-panel-head">
                <h2>Sale not found in this shop</h2>
                <RefundBadge state="UNAVAILABLE">Not found</RefundBadge>
              </div>
              <p>{denialMessage(preview.denialReasonCode)}</p>
              <p className="luna-fp-definition">
                Check the reference. Sales from another shop can’t be refunded here.
              </p>
            </section>
          )}
          {preview && !loading && preview.saleId && (
            <>
              <section
                className="owner-card luna-panel luna-fp-panel"
                aria-label="Refund eligibility"
              >
                <div className="luna-ws-panel-head">
                  <h2>
                    {preview.saleReference
                      ? `Sale ${preview.saleReference}`
                      : 'Sale not found in this shop'}
                  </h2>
                  {preview.eligible ? (
                    <RefundBadge state="CONFIRMED">
                      <Check aria-hidden="true" /> Available for refund
                    </RefundBadge>
                  ) : existing ? (
                    <RefundBadge state="INCOMPLETE">Refund already in progress</RefundBadge>
                  ) : (
                    <RefundBadge state="UNAVAILABLE">Not eligible now</RefundBadge>
                  )}
                </div>
                <dl className="luna-fp-list">
                  <InfoRow label="Current plan eligibility">
                    {preview.eligible
                      ? 'Eligible for a new plan'
                      : denialMessage(preview.denialReasonCode)}
                  </InfoRow>
                  <InfoRow
                    label="Maximum permitted refund"
                    note="Calculated by the server from what remains refundable."
                  >
                    {money(preview.maximumRefundCents)}
                  </InfoRow>
                  <InfoRow label="Potential after existing reservation is resolved">
                    {money(preview.potentialAfterReservationReleaseCents)}
                  </InfoRow>
                  <InfoRow
                    label="Original tender capacities"
                    note="How the customer originally paid. Refund payouts are till cash."
                  >
                    Cash {money(preview.tenders.cashCents)} · Card{' '}
                    {money(preview.tenders.cardCents)} · Credit {money(preview.tenders.creditCents)}
                  </InfoRow>
                  <InfoRow label="Credit obligation">
                    {preview.creditConstraints.obligationExists
                      ? `${money(preview.creditConstraints.remainingAfterRefundReservationsCents)} available after existing refund reservations`
                      : 'No credit obligation is linked to this sale'}
                  </InfoRow>
                  <InfoRow label="Card reimbursement capacity">
                    {money(preview.creditConstraints.cardReimbursementCapacityCents)}
                  </InfoRow>
                  <InfoRow label="Sale revision">{preview.revision}</InfoRow>
                </dl>
                <p className="luna-fp-definition">
                  Checked {formatOwnerTime(preview.asOf)}.{' '}
                  <Link to={`/owner/reports/sale/${preview.saleId}`}>
                    Open original sale and completed refund history
                  </Link>
                </p>
              </section>
              {existing ? (
                <section
                  className="owner-card luna-panel luna-fp-panel luna-refunds-authorization"
                  aria-label="Existing refund authorization"
                >
                  <div className="luna-ws-panel-head">
                    <h2>Existing authorization</h2>
                    <RefundBadge state={AUTHORIZATION_STATUS[existing.state].badge}>
                      {AUTHORIZATION_STATUS[existing.state].text}
                    </RefundBadge>
                  </div>
                  <p className="luna-refunds-lead">
                    {money(existing.refundAmountCents)} authorized. This is not a completed payout.
                  </p>
                  <StageTrack
                    label="Progress of this refund"
                    reached={reachedStage({
                      state: existing.state,
                      hasAttempt: existing.attempts.length > 0,
                    })}
                  />
                  <dl className="luna-fp-list">
                    <InfoRow label="Status">{sentence(existing.state)}</InfoRow>
                    <InfoRow label="Authorization expiry">
                      <span className="luna-refunds-inline">
                        <time dateTime={existing.expiresAt}>
                          {formatOwnerTime(existing.expiresAt)}
                        </time>
                        {existing.state === 'authorized' && isPastExpiry(existing.expiresAt) && (
                          <RefundBadge state="UNAVAILABLE">Authorization expired</RefundBadge>
                        )}
                      </span>
                    </InfoRow>
                    <InfoRow label="Reverses original cash tender">
                      {money(existing.cashAmountCents)}
                    </InfoRow>
                    {existing.cardAmountCents !== '0' && (
                      <InfoRow label="Reverses original card tender">
                        {money(existing.cardAmountCents)}
                      </InfoRow>
                    )}
                    {existing.creditAmountCents !== '0' && (
                      <InfoRow
                        label="Reduces customer credit"
                        note="Lowers what the customer owes. No cash moves for this part."
                      >
                        {money(existing.creditAmountCents)}
                      </InfoRow>
                    )}
                  </dl>
                  <div className="luna-refunds-two">
                    <div>
                      <h3>Reserved items</h3>
                      {existing.reservedLines.length === 0 ? (
                        <p className="luna-fp-muted">No item quantities are reserved.</p>
                      ) : (
                        <ul className="luna-refunds-lines">
                          {existing.reservedLines.map((line) => (
                            <li key={line.sourceLineId}>
                              <span>
                                {lineNames.get(line.sourceLineId) ??
                                  (line.sourceType === 'replacement_line'
                                    ? 'Replacement item'
                                    : 'Sale item')}{' '}
                                · {quantityText(line.quantityThousandths)} reserved
                              </span>
                              <span>{money(line.amountCents)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div>
                      <h3>Refund legs and attempt outcomes</h3>
                      <ul className="luna-refunds-lines">
                        {existing.legs.map((leg) => (
                          <li key={leg.method}>
                            <span>
                              {methodLabel(leg.method)}: {money(leg.amountCents)} authorized
                            </span>
                            {leg.reimbursementCents !== '0' && (
                              <span className="luna-fp-muted">
                                includes {money(leg.reimbursementCents)} reimbursing paid credit
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                      {existing.attempts.length === 0 ? (
                        <p className="luna-fp-muted">No physical attempt has started.</p>
                      ) : (
                        <ul className="luna-refunds-lines" aria-label="Payout attempts">
                          {existing.attempts.map((attempt) => (
                            <li key={attempt.attemptId}>
                              <span>
                                {`${methodLabel(attempt.method)} attempt started ${formatOwnerTime(attempt.startedAt)}`}
                              </span>
                              <span className="luna-refunds-inline">
                                <RefundBadge state={ATTEMPT_OUTCOME[attempt.outcome].badge}>
                                  {ATTEMPT_OUTCOME[attempt.outcome].text}
                                </RefundBadge>
                                <span className="luna-fp-muted">
                                  {session && attempt.executionSessionId === session.id
                                    ? 'in the current trading session'
                                    : 'in an earlier trading session'}
                                </span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="luna-fp-definition">
                        The reader doesn’t return report times or payout references.
                      </p>
                    </div>
                  </div>
                  <StageExplainer />
                  <div className="luna-refunds-actions">
                    {existing.cancelPermitted ? (
                      <div className="luna-refunds-action-row">
                        <label htmlFor="refund-cancel-reason">Cancellation reason code</label>
                        <input
                          id="refund-cancel-reason"
                          value={cancelReasonCode}
                          onChange={(event) => setCancelReasonCode(event.target.value)}
                        />
                        <button
                          type="button"
                          className="luna-ws-button"
                          disabled={!sessionOnline || busy}
                          onClick={() =>
                            void runAction('sale.refund.cancel', existing.authorizationId, {
                              authorizationId: existing.authorizationId,
                              reasonCode: cancelReasonCode.trim(),
                            })
                          }
                        >
                          <Ban aria-hidden="true" />
                          Cancel authorization
                        </button>
                      </div>
                    ) : (
                      <p role="status" className="luna-refunds-note">
                        Cancellation is blocked because a payout attempt is unresolved or executed.
                      </p>
                    )}
                    {existing.finalizePermitted && (
                      <button
                        type="button"
                        className="luna-ws-button luna-ws-button-primary"
                        disabled={!sessionOnline || busy}
                        onClick={() =>
                          void runAction('sale.refund.finalize', existing.authorizationId, {
                            authorizationId: existing.authorizationId,
                          })
                        }
                      >
                        <Check aria-hidden="true" />
                        Finalize reported refund
                      </button>
                    )}
                    {!existing.finalizePermitted && existing.state === 'executed' && (
                      <p role="status" className="luna-refunds-note">
                        Finalization is unavailable until each required leg has exactly one executed
                        report and no unresolved attempt.
                      </p>
                    )}
                  </div>
                </section>
              ) : (
                <section
                  className="owner-card luna-panel luna-fp-panel luna-refunds-plan"
                  aria-label="Proposed refund plan"
                >
                  <div className="luna-ws-panel-head">
                    <h2>Refundable items</h2>
                  </div>
                  <p className="luna-fp-panel-description">
                    Choose what to refund and how each returned item came back. The server
                    recalculates every amount.
                  </p>
                  <div className="luna-fp-table-wrap">
                    <table className="luna-fp-table luna-refunds-table">
                      <caption className="sr-only">
                        Server-calculated refundable quantities and values
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col">Product</th>
                          <th scope="col" className="luna-ws-num">
                            Remaining
                          </th>
                          <th scope="col" className="luna-ws-num">
                            Already refunded
                          </th>
                          <th scope="col" className="luna-ws-num">
                            Reserved
                          </th>
                          <th scope="col" className="luna-ws-num">
                            Maximum value
                          </th>
                          <th scope="col">Quantity to refund</th>
                          <th scope="col">Return condition</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.lines.map((line) => (
                          <tr key={line.sourceLineId}>
                            <th scope="row">
                              {line.productName} · {line.unitCode}
                            </th>
                            <td data-label="Remaining" className="luna-ws-num">
                              {quantityText(line.remainingEligibleQuantityThousandths)}
                            </td>
                            <td data-label="Already refunded" className="luna-ws-num">
                              {quantityText(line.refundedQuantityThousandths)}
                            </td>
                            <td data-label="Reserved" className="luna-ws-num">
                              {quantityText(line.reservedQuantityThousandths)}
                            </td>
                            <td data-label="Maximum value" className="luna-ws-num">
                              {money(line.maximumRefundCents)}
                            </td>
                            <td data-label="Quantity to refund">
                              <input
                                aria-label={`Quantity to refund: ${line.productName}`}
                                inputMode="decimal"
                                type="number"
                                min="0"
                                max={Number(line.remainingEligibleQuantityThousandths) / 1000}
                                step="0.001"
                                value={quantities[line.sourceLineId] ?? ''}
                                onChange={(event) => {
                                  setQuantities((value) => ({
                                    ...value,
                                    [line.sourceLineId]: event.target.value,
                                  }));
                                  setCandidate(null);
                                }}
                              />
                            </td>
                            <td data-label="Return condition">
                              <select
                                aria-label={`Return disposition: ${line.productName}`}
                                value={
                                  dispositions[line.sourceLineId] ?? line.returnDispositions[0]
                                }
                                onChange={(event) => {
                                  setDispositions((value) => ({
                                    ...value,
                                    [line.sourceLineId]: event.target
                                      .value as PlanPayload['lines'][number]['returnDisposition'],
                                  }));
                                  setCandidate(null);
                                }}
                              >
                                {line.returnDispositions.map((option) => (
                                  <option key={option} value={option}>
                                    {codeLabel(option, RETURN_CONDITION_LABELS)}
                                  </option>
                                ))}
                              </select>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <h3>Original sale allocation and cash reimbursement</h3>
                  <p className="luna-fp-muted">
                    Original sale tender is accounting evidence. The customer payout is physical
                    till cash only. The server checks exact integer cents, original tender limits,
                    credit debt-first treatment and reimbursement capacity.
                  </p>
                  <div className="luna-refunds-field-grid">
                    <label>
                      Cash tender reversal (R)
                      <input
                        inputMode="decimal"
                        value={cash}
                        onChange={(e) => {
                          setCash(e.target.value);
                          setCandidate(null);
                        }}
                      />
                    </label>
                    <label>
                      Card tender reversal (R)
                      <input
                        inputMode="decimal"
                        value={card}
                        onChange={(e) => {
                          setCard(e.target.value);
                          setCandidate(null);
                        }}
                      />
                    </label>
                    <label>
                      Credit tender reversal (R)
                      <input
                        inputMode="decimal"
                        value={credit}
                        onChange={(e) => {
                          setCredit(e.target.value);
                          setCandidate(null);
                        }}
                      />
                    </label>
                    <label>
                      Cash reimbursement for paid credit (R)
                      <input
                        inputMode="decimal"
                        value={reimbCash}
                        onChange={(e) => {
                          setReimbCash(e.target.value);
                          setCandidate(null);
                        }}
                      />
                    </label>
                    <label>
                      Reason code
                      <input
                        value={reasonCode}
                        onChange={(e) => {
                          setReasonCode(e.target.value);
                          setCandidate(null);
                        }}
                      />
                    </label>
                    <label>
                      Stock effect
                      <select
                        value={stockAck}
                        onChange={(e) => {
                          setStockAck(e.target.value as typeof stockAck);
                          setCandidate(null);
                        }}
                      >
                        <option value="none">No sellable stock restoration</option>
                        <option value="defer_to_count">Defer stock restoration to a count</option>
                      </select>
                    </label>
                  </div>
                  <p className="luna-fp-definition">
                    Damaged, expired and not-returned items never go back into sellable stock. A
                    sellable return is restored only through a stock count.
                  </p>
                  <div className="luna-refunds-actions">
                    <button
                      type="button"
                      className="luna-ws-button"
                      disabled={loading || !sessionOnline || !currentPayload}
                      onClick={() => void previewPlan()}
                    >
                      Preview exact refund plan
                    </button>
                  </div>
                  {preview.planPreview && (
                    <section
                      aria-label="Refund plan preview"
                      className="luna-refunds-plan-preview"
                      data-eligible={preview.planPreview.eligible ? 'true' : 'false'}
                    >
                      <h3>Final plan preview</h3>
                      <p className="luna-refunds-lead">
                        Calculated refund: {money(preview.planPreview.refundAmountCents)}
                      </p>
                      <p>{denialMessage(preview.planPreview.denialReasonCode)}</p>
                      <p className="luna-fp-muted">
                        Authorization is a separate server operation. No payout is complete until
                        physical attempts are reported and the canonical refund is finalized.
                      </p>
                    </section>
                  )}
                  <div className="luna-refunds-actions">
                    <button
                      type="button"
                      className="luna-ws-button luna-ws-button-primary"
                      disabled={
                        !sessionOnline ||
                        busy ||
                        !candidate ||
                        !planUnchanged ||
                        !preview.planPreview?.eligible ||
                        Boolean(
                          savedAction?.action === 'sale.refund.authorize' &&
                          ['submitted', 'uncertain', 'accepted'].includes(savedAction.state),
                        )
                      }
                      onClick={() =>
                        candidate &&
                        void runAction('sale.refund.authorize', saleId, candidate.payload)
                      }
                    >
                      Confirm refund authorization
                    </button>
                  </div>
                </section>
              )}
              <section
                className="owner-card luna-panel luna-fp-panel"
                aria-labelledby="refund-auth-history-heading"
              >
                <div className="luna-ws-panel-head">
                  <h2 id="refund-auth-history-heading">Authorizations for this sale</h2>
                </div>
                <AuthorizationHistory
                  history={preview.authorizationHistory}
                  openAuthorizationId={existing?.authorizationId ?? null}
                />
              </section>
              <section
                className="owner-card luna-panel luna-fp-panel"
                aria-labelledby="refund-settlement-heading"
              >
                <div className="luna-ws-panel-head">
                  <h2 id="refund-settlement-heading">Completed refund settlement</h2>
                </div>
                <p className="luna-fp-panel-description">
                  What completed refunds actually settled, from the sale’s refund records. Read
                  separately from the eligibility check above.
                </p>
                <SettlementDetail
                  read={settlement}
                  onRetry={() => preview.saleId && void loadSettlement(preview.saleId)}
                />
              </section>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The only voluntary return windows the server accepts for a new policy version. */
const RETURN_WINDOW_OPTIONS = ['3', '7', '10'] as const;

type RefundPolicyForm = {
  /** '3' | '7' | '10', or '' when the Owner has not chosen one for this version yet. */
  returnWindowDays: string;
  /** A window saved before the 3/7/10 options existed; it stays in force until a new version is saved. */
  legacyReturnWindowDays: number | null;
  workerPerRefund: string;
  workerDaily: string;
  shopDaily: string;
  allowedReasons: string;
  allowedConditions: string;
  requireReturn: boolean;
  allowCardFundedCash: boolean;
  ownerApprovalReasons: string;
  blockedReasons: string;
  repeatRefundThreshold: string;
  version: number | null;
  history: unknown[];
};
type RefundApprovalRequest = {
  requestId: string;
  saleId: string;
  workerUserId: string;
  policyVersion: number;
  businessDate: string;
  payload: Record<string, unknown>;
  items?: Array<{
    productName: string;
    unitCode: string;
    quantityThousandths: string;
    returnDisposition: string;
  }>;
  cashAmountCents: string;
  escalationCode: string;
  createdAt: string;
  expiresAt: string;
  state: string;
  decisionNote?: string | null | undefined;
};

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function refundRequestItems(request: RefundApprovalRequest): string[] {
  if (request.items?.length)
    return request.items.map((item) => {
      const quantity = /^\d+$/u.test(item.quantityThousandths)
        ? quantityText(item.quantityThousandths)
        : 'quantity unavailable';
      return `${item.productName} · ${quantity} ${item.unitCode} · ${codeLabel(item.returnDisposition, RETURN_CONDITION_LABELS)}`;
    });
  const payload = request.payload;
  if (!Array.isArray(payload.lines)) return [];
  return payload.lines.map((item, index) => {
    const line = recordValue(item);
    const quantity = line.reverseQuantityThousandths;
    const condition =
      typeof line.returnDisposition === 'string'
        ? codeLabel(line.returnDisposition, RETURN_CONDITION_LABELS)
        : 'condition unavailable';
    const quantityLabel =
      typeof quantity === 'string' && /^\d+$/u.test(quantity)
        ? quantityText(quantity)
        : 'quantity unavailable';
    return `Item ${index + 1} · ${quantityLabel} units · ${condition}`;
  });
}
function refundRequestTender(payload: Record<string, unknown>): string {
  const tender = recordValue(payload.tenderInstruction);
  const amount = (value: unknown) =>
    typeof value === 'string' && /^\d+$/u.test(value) ? money(value) : 'unknown';
  return `Cash ${amount(tender.cashReversalCents)} · Card ${amount(tender.cardReversalCents)} · Customer credit ${amount(tender.creditReversalCents)}`;
}

function centsToInput(value: string | undefined): string {
  if (!value || !/^\d+$/u.test(value)) return '0.00';
  const cents = BigInt(value);
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}
function listInput(value: unknown): string {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string').join(', ')
    : '';
}
function listValue(value: string): string[] {
  return [
    ...new Set(
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function refundChangeKindLabel(kind: string | undefined): string {
  if (kind === 'policy_created' || kind === 'policy_updated') return 'Shop refund rules changed';
  if (kind === 'worker_authority_set') return 'Worker authority changed';
  return 'Refund settings changed';
}

function refundChangeSummary(
  snapshot: Record<string, unknown>,
  before?: Record<string, unknown>,
): string {
  const ignored = ['shop_id', 'created_by', 'recorded_at', 'effective_at'];
  const after = Object.fromEntries(
    Object.entries(snapshot).filter(([key]) => !ignored.includes(key)),
  );
  const previous = before
    ? Object.fromEntries(Object.entries(before).filter(([key]) => !ignored.includes(key)))
    : null;
  const changed = Object.keys(after).filter(
    (key) => JSON.stringify(after[key]) !== JSON.stringify(previous?.[key]),
  );
  const fields = changed.length > 0 ? changed : Object.keys(after);
  const labels: Record<string, string> = {
    return_window_days: 'return window',
    returnWindowDays: 'return window',
    worker_per_refund_cents: 'Worker per-refund limit',
    workerPerRefundCents: 'Worker per-refund limit',
    worker_daily_cents: 'Worker daily limit',
    workerDailyCents: 'Worker daily limit',
    shop_daily_cents: 'shop daily limit',
    shopDailyCents: 'shop daily limit',
    allowed_reasons: 'reasons Workers may handle',
    allowedReasons: 'reasons Workers may handle',
    allowed_conditions: 'return conditions',
    allowedConditions: 'return conditions',
    owner_approval_reasons: 'reasons requiring Owner review',
    ownerApprovalReasons: 'reasons requiring Owner review',
    blocked_reasons: 'declined reasons',
    blockedReasons: 'declined reasons',
    allow_card_funded_cash: 'cash for card-paid sales',
    allowCardFundedCash: 'cash for card-paid sales',
    require_return: 'returned-item requirement',
    requireReturn: 'returned-item requirement',
    repeat_refund_threshold: 'repeat-refund review threshold',
    repeatRefundThreshold: 'repeat-refund review threshold',
    perRefundCents: 'Worker per-refund limit',
    dailyCents: 'Worker daily limit',
    enabled: 'Worker authority',
  };
  const formatValue = (key: string, value: unknown) => {
    if (key.toLowerCase().includes('cents') && typeof value === 'string' && /^\d+$/u.test(value))
      return money(value);
    if (Array.isArray(value))
      return (
        value
          .map((entry) =>
            codeLabel(String(entry), { ...REFUND_REASON_LABELS, ...RETURN_CONDITION_LABELS }),
          )
          .join(', ') || 'none'
      );
    if (typeof value === 'boolean')
      return key === 'enabled' ? (value ? 'active' : 'disabled') : value ? 'yes' : 'no';
    return String(value);
  };
  if (fields.length === 0) return 'No setting values were changed.';
  return fields
    .map((key) => {
      const label = labels[key] ?? key.replaceAll('_', ' ');
      return previous && key in previous
        ? `${label}: ${formatValue(key, previous[key])} → ${formatValue(key, after[key])}`
        : `${label}: ${formatValue(key, after[key])}`;
    })
    .join(' · ');
}
function togglePolicyCode(value: string, code: string, checked: boolean) {
  const values = new Set(listValue(value));
  if (checked) values.add(code);
  else values.delete(code);
  return [...values].join(', ');
}

type ActivityFeed = Awaited<ReturnType<typeof ownerDashboardReads.activityFeedV2>>;
type ActivityItem = ActivityFeed['items'][number];

function Unavailable({ children = 'Unavailable' }: { children?: ReactNode }) {
  return (
    <span className="luna-fp-value" data-state="UNAVAILABLE">
      {children}
    </span>
  );
}

function RetryButton({ onClick, label = 'Try again' }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" className="luna-fp-button" onClick={onClick}>
      <RefreshCw aria-hidden="true" /> {label}
    </button>
  );
}

function workerName(worker: { workerDisplayName?: string | undefined; workerUserId: string }) {
  return worker.workerDisplayName ?? `Worker ${worker.workerUserId.slice(-4)}`;
}

function OwnerRefundControlPanel({ shopId, view }: { shopId: string; view: RefundSection }) {
  const [policy, setPolicy] = useState<RefundPolicyForm | null>(null);
  const [policyData, setPolicyData] = useState<OwnerRefundPolicyReader | null>(null);
  const [requests, setRequests] = useState<OwnerRefundApprovalRequest[]>([]);
  const [policyLoading, setPolicyLoading] = useState(true);
  const [queueLoading, setQueueLoading] = useState(true);
  const [taskLoading, setTaskLoading] = useState(true);
  const [tasks, setTasks] = useState<readonly RefundExecutionTask[]>([]);
  const [taskError, setTaskError] = useState<string | null>(null);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [panelMessage, setPanelMessage] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [delegationError, setDelegationError] = useState<string | null>(null);
  const [delegationMessage, setDelegationMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [cardRulesConfirmed, setCardRulesConfirmed] = useState(false);
  const [workerId, setWorkerId] = useState('');
  const [workerPerRefund, setWorkerPerRefund] = useState('0.00');
  const [workerDaily, setWorkerDaily] = useState('0.00');
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  const [activity, setActivity] = useState<ActivityFeed | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [activityLoading, setActivityLoading] = useState(true);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const requestSequence = useRef(0);
  const confirmHeading = useRef<HTMLHeadingElement>(null);
  const returnWindowRef = useRef<HTMLSelectElement>(null);

  const refresh = useCallback(async (): Promise<OwnerRefundPolicyReader | null> => {
    const requestId = ++requestSequence.current;
    const current = getSupabaseClient();
    if (current.kind !== 'ready') {
      setPolicyError(
        'Refund controls need an internet connection. Retry when you are back online.',
      );
      setQueueError(
        'Pending decisions need an internet connection. Retry when you are back online.',
      );
      setTaskError(
        'Authorized refunds need an internet connection. Retry when you are back online.',
      );
      setActivityError(
        'Refund history needs an internet connection. Retry when you are back online.',
      );
      setPolicyLoading(false);
      setQueueLoading(false);
      setTaskLoading(false);
      setActivityLoading(false);
      return null;
    }
    setPolicyLoading(true);
    setQueueLoading(true);
    setTaskLoading(true);
    setPolicyError(null);
    setQueueError(null);
    setTaskError(null);
    setActivityError(null);
    setActivityLoading(true);
    const [policyResult, queueResult, taskResult, activityResult] = await Promise.all([
      refundManagementReaders.ownerPolicy(current.client, shopId).then(
        (value) => ({ value, error: null as unknown }),
        (error: unknown) => ({ value: null, error }),
      ),
      refundManagementReaders.ownerApprovals(current.client, shopId).then(
        (value) => ({ value, error: null as unknown }),
        (error: unknown) => ({ value: null, error }),
      ),
      ownerDashboardReads.refundTasks(current.client, shopId).then(
        (value) => ({ tasks: value.tasks, error: null as Error | null }),
        (error: unknown) => ({
          tasks: [] as readonly RefundExecutionTask[],
          error: error instanceof Error ? error : new Error('reader_failed'),
        }),
      ),
      // v2 accepts taxonomy classes rather than legacy event names. Read the
      // bounded page and select refund events from the validated response.
      ownerDashboardReads.activityFeedV2(current.client, shopId, 50, null, null).then(
        (value) => ({ value, error: null as unknown }),
        (error: unknown) => ({ value: null, error }),
      ),
    ]);
    if (requestId !== requestSequence.current) return null;
    if (policyResult.error || !policyResult.value) {
      setPolicyError(refundReaderMessage(policyResult.error, 'policy'));
      setPolicyData(null);
    } else {
      const data = policyResult.value;
      setPolicyData(data);
      if (data.available) {
        setPolicy({
          returnWindowDays: (RETURN_WINDOW_OPTIONS as readonly string[]).includes(
            String(data.returnWindowDays),
          )
            ? String(data.returnWindowDays)
            : '',
          legacyReturnWindowDays: (RETURN_WINDOW_OPTIONS as readonly string[]).includes(
            String(data.returnWindowDays),
          )
            ? null
            : (data.returnWindowDays ?? null),
          workerPerRefund: centsToInput(data.workerPerRefundCents),
          workerDaily: centsToInput(data.workerDailyCents),
          shopDaily: centsToInput(data.shopDailyCents),
          allowedReasons: listInput(data.allowedReasons),
          allowedConditions: listInput(data.allowedConditions),
          requireReturn: data.requireReturn,
          allowCardFundedCash: data.allowCardFundedCash,
          ownerApprovalReasons: listInput(data.ownerApprovalReasons),
          blockedReasons: listInput(data.blockedReasons),
          repeatRefundThreshold: String(data.repeatRefundThreshold),
          version: data.version,
          history: data.history,
        });
      } else
        setPolicy({
          returnWindowDays: '',
          legacyReturnWindowDays: null,
          workerPerRefund: '0.00',
          workerDaily: '0.00',
          shopDaily: '0.00',
          allowedReasons: 'customer_return',
          allowedConditions: 'returned_sellable, returned_damaged, returned_expired, not_returned',
          requireReturn: false,
          allowCardFundedCash: false,
          ownerApprovalReasons: '',
          blockedReasons: 'fraud',
          repeatRefundThreshold: '2',
          version: null,
          history: [],
        });
    }
    if (queueResult.error || !queueResult.value) {
      setQueueError(refundReaderMessage(queueResult.error, 'exceptions'));
      setRequests([]);
    } else setRequests(queueResult.value);
    if (taskResult.error) {
      setTaskError('Authorized refunds could not be checked. Refresh before taking action.');
      setTasks([]);
    } else setTasks(taskResult.tasks);
    if (activityResult.error || !activityResult.value) {
      setActivityError(refundReaderMessage(activityResult.error, 'activity'));
      setActivity(null);
    } else setActivity(activityResult.value);
    setPolicyLoading(false);
    setQueueLoading(false);
    setTaskLoading(false);
    setActivityLoading(false);
    setCheckedAt(new Date().toISOString());
    return policyResult.value ?? null;
  }, [shopId]);
  /* eslint-disable react-hooks/set-state-in-effect -- Clear prior-shop policy and queue data before loading the newly selected shop. */
  useEffect(() => {
    setPolicy(null);
    setPolicyData(null);
    setRequests([]);
    setTasks([]);
    setActivity(null);
    setDecisionNotes({});
    setWorkerId('');
    setConfirmDisable(false);
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => {
      requestSequence.current += 1;
      window.clearTimeout(timer);
    };
  }, [refresh]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (confirmDisable) confirmHeading.current?.focus();
  }, [confirmDisable]);

  async function savePolicy(event: React.FormEvent) {
    event.preventDefault();
    if (!policy) return;
    if (!(RETURN_WINDOW_OPTIONS as readonly string[]).includes(policy.returnWindowDays)) {
      setPolicyError('Choose a return window of 3, 7 or 10 days before saving.');
      returnWindowRef.current?.focus();
      return;
    }
    if (policy.allowCardFundedCash && !cardRulesConfirmed) {
      setPolicyError(
        'Confirm applicable card-acquirer and consumer rules before enabling cash reimbursement for card-funded sales.',
      );
      return;
    }
    const current = getSupabaseClient();
    if (current.kind !== 'ready') {
      setPolicyError('Connect to save refund policy.');
      return;
    }
    setSaving(true);
    setPolicyError(null);
    setPanelMessage(null);
    try {
      const result = await current.client.rpc('owner_set_refund_policy_v2', {
        p_shop_id: shopId,
        p_return_window_days: Number(policy.returnWindowDays),
        p_worker_per_refund_cents: centsInput(policy.workerPerRefund),
        p_worker_daily_cents: centsInput(policy.workerDaily),
        p_shop_daily_cents: centsInput(policy.shopDaily),
        p_allowed_reasons: listValue(policy.allowedReasons),
        p_allowed_conditions: listValue(policy.allowedConditions),
        p_require_return: policy.requireReturn,
        p_allow_card_funded_cash: policy.allowCardFundedCash,
        p_owner_approval_reasons: listValue(policy.ownerApprovalReasons),
        p_blocked_reasons: listValue(policy.blockedReasons),
        p_repeat_refund_threshold: Number(policy.repeatRefundThreshold),
        p_card_rules_confirmed: policy.allowCardFundedCash && cardRulesConfirmed,
      });
      if (result.error) throw result.error;
      const outcome = result.data as { ok?: boolean; code?: string; version?: number };
      if (!outcome.ok) throw new Error(outcome.code ?? 'policy_rejected');
      setPanelMessage(
        `Policy version ${outcome.version} is now effective for new refund requests.`,
      );
      setCardRulesConfirmed(false);
      await refresh();
    } catch {
      setPolicyError(
        'The policy was not saved. Check amounts, reason codes and required card-rule confirmation.',
      );
    } finally {
      setSaving(false);
    }
  }

  const workers = policyData?.available ? policyData.workers : [];
  const selectedWorker = workers.find((worker) => worker.workerUserId === workerId) ?? null;

  function chooseWorker(id: string) {
    setWorkerId(id);
    setConfirmDisable(false);
    setDelegationError(null);
    setDelegationMessage(null);
    const worker = workers.find((candidate) => candidate.workerUserId === id);
    setWorkerPerRefund(centsToInput(worker?.perRefundCents));
    setWorkerDaily(centsToInput(worker?.dailyCents));
  }

  /**
   * Save one Worker's delegated refund authority through the Owner-only writer. Disabling sends the
   * Worker's saved limits unchanged, so only the authority switch changes. The confirmation shown
   * afterwards comes from a fresh policy read, not from the request.
   */
  async function saveWorkerAuthority(enabled: boolean) {
    const target = workerId.trim();
    if (!target) {
      setDelegationError('Choose a current Worker first.');
      return;
    }
    const current = getSupabaseClient();
    if (current.kind !== 'ready') {
      setDelegationError('Connect to change Worker delegation.');
      return;
    }
    let perRefundCents: string;
    let dailyCents: string;
    try {
      perRefundCents =
        !enabled && selectedWorker ? selectedWorker.perRefundCents : centsInput(workerPerRefund);
      dailyCents = !enabled && selectedWorker ? selectedWorker.dailyCents : centsInput(workerDaily);
    } catch {
      setDelegationError(authorityFailureMessage('invalid_authority_amount'));
      return;
    }
    setSaving(true);
    setDelegationError(null);
    setDelegationMessage(null);
    try {
      const result = await current.client.rpc('owner_set_refund_worker_authority_v1', {
        p_shop_id: shopId,
        p_worker_user_id: target,
        p_per_refund_cents: perRefundCents,
        p_daily_cents: dailyCents,
        p_enabled: enabled,
      });
      if (result.error) throw new Error('delegation_failed');
      const outcome = result.data as { ok?: boolean; code?: string };
      if (!outcome.ok) {
        setDelegationError(authorityFailureMessage(outcome.code));
        return;
      }
      setConfirmDisable(false);
      const latest = await refresh();
      const saved = latest?.available
        ? latest.workers.find((worker) => worker.workerUserId === target)
        : undefined;
      if (saved) {
        setWorkerPerRefund(centsToInput(saved.perRefundCents));
        setWorkerDaily(centsToInput(saved.dailyCents));
      }
      setDelegationMessage(
        saved
          ? saved.enabled
            ? `${workerName(saved)} now has delegated refund authority: up to ${money(saved.perRefundCents)} per refund and ${money(saved.dailyCents)} per day.`
            : `${workerName(saved)}’s delegated refund authority is disabled. Their refunds now need your approval. Refunds already authorized are not cancelled by this change.`
          : 'The change was accepted, but the current status couldn’t be confirmed. Refresh to check.',
      );
    } catch {
      setDelegationError(authorityFailureMessage(undefined));
    } finally {
      setSaving(false);
    }
  }

  async function decide(requestId: string, decision: 'approved' | 'declined') {
    if (saving) return;
    const current = getSupabaseClient();
    if (current.kind !== 'ready') {
      setDecisionError('Connect to review this exception.');
      return;
    }
    const note = (decisionNotes[requestId] ?? '').trim();
    if (note.length > DECISION_NOTE_MAX) {
      setDecisionError(decisionFailureMessage('invalid_decision'));
      return;
    }
    setDecisionError(null);
    setPanelMessage(null);
    setSaving(true);
    try {
      const result = await current.client.rpc('owner_decide_refund_approval_v1', {
        p_shop_id: shopId,
        p_request_id: requestId,
        p_decision: decision,
        p_note: note,
      });
      if (result.error) throw new Error('decision_failed');
      const outcome = result.data as { ok?: boolean; code?: string };
      if (!outcome.ok) {
        // Show the request's current server state, then say why this decision wasn't saved.
        await refresh();
        setDecisionError(decisionFailureMessage(outcome.code));
        return;
      }
      setDecisionNotes((notes) => {
        const next = { ...notes };
        delete next[requestId];
        return next;
      });
      setPanelMessage(
        decision === 'approved'
          ? 'Exception approved for Worker resubmission. No payout is authorized until the Worker submits the same request and the server revalidates it.'
          : 'Exception declined.',
      );
      await refresh();
    } catch {
      setDecisionError(decisionFailureMessage(undefined));
    } finally {
      setSaving(false);
    }
  }

  async function loadOlderActivity() {
    if (!activity?.nextCursor) return;
    const current = getSupabaseClient();
    if (current.kind !== 'ready') {
      setActivityError(
        'Refund history needs an internet connection. Retry when you are back online.',
      );
      return;
    }
    const requestId = ++requestSequence.current;
    setActivityLoading(true);
    setActivityError(null);
    try {
      const older = await ownerDashboardReads.activityFeedV2(
        current.client,
        shopId,
        50,
        activity.nextCursor,
        null,
      );
      if (requestId !== requestSequence.current) return;
      setActivity((previous) =>
        previous ? { ...older, items: mergeActivityItems(previous.items, older.items) } : older,
      );
    } catch (error) {
      if (requestId === requestSequence.current)
        setActivityError(refundReaderMessage(error, 'activity'));
    } finally {
      if (requestId === requestSequence.current) setActivityLoading(false);
    }
  }

  const pending = requests.filter((item) => item.state === 'pending');
  const refundEvents = activity?.items.filter(isRefundActivity) ?? [];
  const completedInLoaded = refundEvents.filter(
    (item) => item.eventType === 'sale.refund.completed',
  ).length;
  const anyFailure = queueError || taskError || policyError || activityError;

  const refreshButton = (
    <button
      type="button"
      className="luna-fp-link-button luna-refunds-refresh"
      onClick={() => void refresh()}
    >
      <RefreshCw aria-hidden="true" /> Refresh
    </button>
  );

  return (
    <section className="luna-refunds-section" aria-label="Refund management">
      {view === 'overview' && (
        <>
          <div className="luna-refunds-toolbar">
            <h2 className="luna-refunds-toolbar-title">What needs attention?</h2>
            <span className="luna-fp-muted luna-refunds-checked" role="status">
              {checkedAt ? `Checked ${formatOwnerTime(checkedAt)}` : 'Checking…'}
            </span>
            {refreshButton}
          </div>
          <div className="luna-fp-metrics luna-refunds-metrics">
            <MetricCard
              id="refund-metric-decisions"
              label="Owner decisions"
              value={
                queueLoading ? (
                  <Unavailable>…</Unavailable>
                ) : queueError ? (
                  <Unavailable />
                ) : (
                  pending.length
                )
              }
              definition="Worker refund requests waiting for you to approve or decline."
            />
            <MetricCard
              id="refund-metric-unfinished"
              label="Unfinished cash refunds"
              value={
                taskLoading ? (
                  <Unavailable>…</Unavailable>
                ) : taskError ? (
                  <Unavailable />
                ) : (
                  tasks.length
                )
              }
              definition="Authorized refund payouts not yet completed."
            />
            <MetricCard
              id="refund-metric-policy"
              label="Current policy"
              value={
                policyLoading ? (
                  <Unavailable>…</Unavailable>
                ) : policyError ? (
                  <Unavailable />
                ) : policyData?.available ? (
                  `Version ${policyData.version}`
                ) : (
                  'Not set'
                )
              }
              definition={
                policyData?.available
                  ? `Effective since ${formatOwnerTime(policyData.effectiveAt)}.`
                  : policyLoading || policyError
                    ? 'The shop’s refund rules for Workers.'
                    : 'Workers can’t process refunds until you set one.'
              }
            />
            <MetricCard
              id="refund-metric-completed"
              label="Completed in recent activity"
              value={
                activityLoading && !activity ? (
                  <Unavailable>…</Unavailable>
                ) : activityError && !activity ? (
                  <Unavailable />
                ) : (
                  completedInLoaded
                )
              }
              definition={
                activity
                  ? `Found in the ${activity.items.length} most recent shop events loaded. Not a lifetime or period total.`
                  : 'Counted from recent shop activity only. Not a total.'
              }
            />
          </div>
          {anyFailure && (
            <div
              className="owner-card luna-panel luna-fp-banner"
              data-status="NEEDS_ATTENTION"
              role="alert"
            >
              <p className="luna-fp-banner-title">Some refund information couldn’t be confirmed</p>
              <p className="luna-fp-muted">
                Some refund information could not be confirmed. The unavailable numbers above are
                not zero.
              </p>
              <div className="luna-fp-actions">
                <RetryButton onClick={() => void refresh()} label="Retry reads" />
              </div>
            </div>
          )}
          <div className="luna-ws-pair luna-refunds-pair">
            <WorkspacePanel
              id="refund-overview-decisions"
              title="Needs a decision"
              description="Worker requests outside your policy."
            >
              {queueLoading ? (
                <p role="status" className="luna-fp-inline-status">
                  Checking pending requests…
                </p>
              ) : queueError ? (
                <p role="alert" className="luna-refunds-inline-alert">
                  {queueError}
                </p>
              ) : pending.length ? (
                <ul className="luna-refunds-list">
                  {pending.slice(0, 3).map((item) => (
                    <li key={item.requestId} className="luna-refunds-row">
                      <div className="luna-refunds-row-head">
                        <Link to={`/owner/refunds?view=exceptions&saleId=${item.saleId}`}>
                          Sale ending {item.saleId.slice(-6)} · {money(item.cashAmountCents)}
                        </Link>
                        <RefundBadge state="INCOMPLETE">Waiting</RefundBadge>
                      </div>
                      <span className="luna-fp-muted">{escalationLabel(item.escalationCode)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p role="status" className="luna-refunds-empty">
                  No requests are waiting for a decision.
                </p>
              )}
              <div className="luna-fp-actions">
                <Link className="luna-ws-button" to="/owner/refunds?view=exceptions">
                  Review exceptions
                </Link>
              </div>
            </WorkspacePanel>
            <WorkspacePanel
              id="refund-overview-recent"
              title="Recent refunds"
              description="Refund events from the latest shop activity."
            >
              {activityLoading && !activity ? (
                <p role="status" className="luna-fp-inline-status">
                  Loading recent refund activity…
                </p>
              ) : activityError && !activity ? (
                <p role="alert" className="luna-refunds-inline-alert">
                  {activityError}
                </p>
              ) : refundEvents.length ? (
                <ul className="luna-refunds-list">
                  {refundEvents.slice(0, 4).map((item) => (
                    <li key={item.eventId} className="luna-refunds-row luna-refunds-row-inline">
                      <span>{refundActivityLabel(item.eventType, item.summaryCode)}</span>
                      <time className="luna-fp-muted" dateTime={item.serverTime}>
                        {formatOwnerTime(item.serverTime)}
                      </time>
                    </li>
                  ))}
                </ul>
              ) : (
                <p role="status" className="luna-refunds-empty">
                  No refund activity has been recorded for this shop.
                </p>
              )}
              <div className="luna-fp-actions">
                <Link className="luna-ws-button" to="/owner/refunds?view=activity">
                  View refund activity
                </Link>
              </div>
            </WorkspacePanel>
          </div>
          <WorkspacePanel id="refund-overview-policy" title="Refund policy">
            {policyLoading ? (
              <p role="status" className="luna-fp-inline-status">
                Checking the current refund policy…
              </p>
            ) : policyError ? (
              <div role="alert" className="luna-refunds-inline-alert">
                <p>{policyError}</p>
                <RetryButton onClick={() => void refresh()} label="Retry" />
              </div>
            ) : policyData?.available ? (
              <>
                <dl className="luna-fp-list">
                  <InfoRow label="Worker limit per refund">
                    {money(policyData.workerPerRefundCents)}
                  </InfoRow>
                  <InfoRow label="Shop refund authority per day">
                    {money(policyData.shopDailyCents)}
                  </InfoRow>
                  <InfoRow label="Workers with delegated authority">
                    {policyData.workers.filter((worker) => worker.enabled).length} of{' '}
                    {policyData.workers.length}
                  </InfoRow>
                </dl>
                <p className="luna-fp-definition">
                  Workers may refund up to {money(policyData.workerPerRefundCents)} per transaction,
                  within the shop’s daily authority of {money(policyData.shopDailyCents)}. Policy
                  changes affect new requests only.
                </p>
                <div className="luna-fp-actions">
                  <Link className="luna-ws-button" to="/owner/refunds?view=policy">
                    Manage policy
                  </Link>
                </div>
              </>
            ) : (
              <>
                <p role="status">
                  No refund policy is active. Workers cannot process refunds until an Owner sets
                  one.
                </p>
                <div className="luna-fp-actions">
                  <Link className="luna-ws-button" to="/owner/refunds?view=policy">
                    Set up policy
                  </Link>
                </div>
              </>
            )}
          </WorkspacePanel>
          <p className="luna-fp-definition">
            Each figure comes from its own reader and may reflect a slightly different moment.
          </p>
        </>
      )}
      {view === 'policy' && (
        <>
          {policyLoading && !policy ? (
            <p role="status" className="luna-fp-inline-status">
              Loading refund policy…
            </p>
          ) : policyError && !policy ? (
            <StatePanel
              kind="failure"
              title="Refund policy couldn’t be loaded"
              action={<RetryButton onClick={() => void refresh()} />}
            >
              <p>{policyError}</p>
            </StatePanel>
          ) : (
            policy && (
              <>
                <div
                  className="owner-card luna-panel luna-fp-banner"
                  data-status={policy.version === null ? 'INCOMPLETE' : 'OK'}
                  role="status"
                >
                  <p className="luna-fp-banner-title">
                    {policy.version === null
                      ? 'No refund policy is set'
                      : `Policy version ${policy.version} is active`}
                  </p>
                  <p className="luna-fp-muted">
                    {policy.version === null
                      ? 'No refund policy is configured. Save conservative limits before delegating refunds.'
                      : `Version ${policy.version} effective now. Changes apply prospectively to new requests.`}
                  </p>
                </div>
                <form onSubmit={(event) => void savePolicy(event)} className="luna-refunds-policy">
                  <h2 className="sr-only">Shop refund policy</h2>
                  <fieldset className="owner-card luna-panel luna-fp-panel luna-refunds-group">
                    <legend>General refund limits</legend>
                    <p className="luna-fp-panel-description">
                      How much Workers can refund without you.
                    </p>
                    <div className="luna-refunds-field-grid">
                      <label>
                        Maximum Worker refund per transaction (R)
                        <input
                          inputMode="decimal"
                          value={policy.workerPerRefund}
                          onChange={(event) =>
                            setPolicy({ ...policy, workerPerRefund: event.target.value })
                          }
                        />
                      </label>
                      <label>
                        Worker refunds per business day (R)
                        <input
                          inputMode="decimal"
                          value={policy.workerDaily}
                          onChange={(event) =>
                            setPolicy({ ...policy, workerDaily: event.target.value })
                          }
                        />
                      </label>
                      <label>
                        Shop refund authority per business day (R)
                        <input
                          inputMode="decimal"
                          value={policy.shopDaily}
                          onChange={(event) =>
                            setPolicy({ ...policy, shopDaily: event.target.value })
                          }
                        />
                      </label>
                    </div>
                  </fieldset>
                  <fieldset className="owner-card luna-panel luna-fp-panel luna-refunds-group">
                    <legend>Refund reasons</legend>
                    <p className="luna-fp-panel-description">
                      Which reasons Workers can handle, which come to you, and which are always
                      declined.
                    </p>
                    <div className="luna-refunds-check-grid">
                      <PolicyCheckGroup
                        legend="Reasons Workers may handle without Owner review"
                        idPrefix="allowed"
                        labels={REFUND_REASON_LABELS}
                        value={policy.allowedReasons}
                        onChange={(next) => setPolicy({ ...policy, allowedReasons: next })}
                      />
                      <PolicyCheckGroup
                        legend="Reasons that should go to you for review"
                        idPrefix="review"
                        labels={REFUND_REASON_LABELS}
                        value={policy.ownerApprovalReasons}
                        onChange={(next) => setPolicy({ ...policy, ownerApprovalReasons: next })}
                      />
                      <PolicyCheckGroup
                        legend="Reasons that must be declined"
                        idPrefix="blocked"
                        labels={REFUND_REASON_LABELS}
                        value={policy.blockedReasons}
                        onChange={(next) => setPolicy({ ...policy, blockedReasons: next })}
                      />
                    </div>
                  </fieldset>
                  <fieldset className="owner-card luna-panel luna-fp-panel luna-refunds-group">
                    <legend>Returned-item conditions</legend>
                    <p className="luna-fp-panel-description">
                      The conditions a Worker can record for a returned item. Damaged and expired
                      items never go back into sellable stock.
                    </p>
                    <PolicyCheckGroup
                      legend="Returned item conditions Workers can record"
                      idPrefix="condition"
                      labels={RETURN_CONDITION_LABELS}
                      value={policy.allowedConditions}
                      onChange={(next) => setPolicy({ ...policy, allowedConditions: next })}
                      wide
                    />
                  </fieldset>
                  <fieldset className="owner-card luna-panel luna-fp-panel luna-refunds-group">
                    <legend>Additional controls</legend>
                    <div className="luna-refunds-field-grid luna-refunds-field-single">
                      <label>
                        Return window
                        <select
                          ref={returnWindowRef}
                          value={policy.returnWindowDays}
                          aria-describedby="refund-window-hint"
                          aria-invalid={policy.returnWindowDays === '' ? true : undefined}
                          onChange={(event) =>
                            setPolicy({ ...policy, returnWindowDays: event.target.value })
                          }
                        >
                          {policy.returnWindowDays === '' && (
                            <option value="">Choose a window…</option>
                          )}
                          {RETURN_WINDOW_OPTIONS.map((days) => (
                            <option key={days} value={days}>
                              {days} days
                            </option>
                          ))}
                        </select>
                      </label>
                      <p id="refund-window-hint" className="luna-fp-definition">
                        {policy.legacyReturnWindowDays !== null
                          ? `This shop’s current window is ${policy.legacyReturnWindowDays} days, set before these options existed. It stays in force until you choose one and save. `
                          : ''}
                        Counted in shop calendar days from the day of the sale. An ordinary
                        change-of-mind return after the window comes to you for approval. Faulty
                        goods and other legal consumer remedies are assessed separately and are not
                        blocked by it.
                      </p>
                      <label>
                        Repeat-refund review threshold
                        <input
                          type="number"
                          min="1"
                          max="20"
                          value={policy.repeatRefundThreshold}
                          aria-describedby="refund-repeat-hint"
                          onChange={(event) =>
                            setPolicy({ ...policy, repeatRefundThreshold: event.target.value })
                          }
                        />
                      </label>
                    </div>
                    <p id="refund-repeat-hint" className="luna-fp-definition">
                      How many refunds on the same sale before further refunds come to you.
                    </p>
                    <div className="luna-refunds-checks">
                      <label className="luna-refunds-check">
                        <input
                          type="checkbox"
                          checked={policy.requireReturn}
                          onChange={(event) =>
                            setPolicy({ ...policy, requireReturn: event.target.checked })
                          }
                        />
                        <span>Require a returned item for physical product refunds</span>
                      </label>
                      <label className="luna-refunds-check">
                        <input
                          type="checkbox"
                          checked={policy.allowCardFundedCash}
                          onChange={(event) =>
                            setPolicy({ ...policy, allowCardFundedCash: event.target.checked })
                          }
                        />
                        <span>
                          Permit cash reimbursement for card-funded sales when external rules allow
                        </span>
                      </label>
                      {policy.allowCardFundedCash && (
                        <label className="luna-refunds-check luna-refunds-check-confirm">
                          <input
                            type="checkbox"
                            checked={cardRulesConfirmed}
                            onChange={(event) => setCardRulesConfirmed(event.target.checked)}
                          />
                          <span>
                            I have checked the applicable consumer and card-acquirer rules and
                            confirm this cash reimbursement is permitted for this shop
                          </span>
                        </label>
                      )}
                    </div>
                  </fieldset>
                  <div className="owner-card luna-panel luna-fp-panel luna-refunds-save">
                    <p className="luna-fp-muted">
                      Legal consumer remedies are assessed separately. A voluntary return window
                      does not determine statutory entitlement. Card-rule confirmation is recorded
                      by the server and cannot be supplied by a Worker.
                    </p>
                    {policyError && (
                      <p role="alert" className="luna-refunds-inline-alert">
                        {policyError}
                      </p>
                    )}
                    {panelMessage && (
                      <p role="status" className="luna-refunds-message">
                        {panelMessage}
                      </p>
                    )}
                    <div className="luna-fp-actions">
                      <button
                        type="submit"
                        className="luna-ws-button luna-ws-button-primary"
                        disabled={saving}
                      >
                        {policy.version === null ? 'Save shop policy' : 'Save new policy version'}
                      </button>
                    </div>
                  </div>
                </form>
                <section
                  className="owner-card luna-panel luna-fp-panel luna-refunds-delegation"
                  aria-labelledby="refund-delegation-heading"
                >
                  <div className="luna-ws-panel-head">
                    <h2 id="refund-delegation-heading">Worker delegation</h2>
                  </div>
                  <p className="luna-fp-panel-description">
                    Give a Worker their own refund limits, or turn their delegated authority off.
                    This changes refund authority only — not their access to the shop.
                  </p>
                  {workers.length > 0 ? (
                    <ul
                      className="luna-refunds-workers"
                      aria-label="Current Worker refund authority"
                    >
                      {workers.map((worker) => (
                        <li key={worker.workerUserId} className="luna-refunds-row">
                          <div className="luna-refunds-row-head">
                            <strong>{workerName(worker)}</strong>
                            <RefundBadge state={worker.enabled ? 'CONFIRMED' : 'NEUTRAL'}>
                              {worker.enabled ? 'Delegated' : 'Not delegated'}
                            </RefundBadge>
                          </div>
                          <span className="luna-fp-muted">
                            {money(worker.perRefundCents)} per refund · {money(worker.dailyCents)}{' '}
                            per day
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="luna-fp-muted" role="status">
                      {policy.version === null
                        ? 'Save a shop policy before delegating refunds.'
                        : 'No current Workers are listed for this shop.'}
                    </p>
                  )}
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void saveWorkerAuthority(true);
                    }}
                    className="luna-refunds-delegation-form"
                  >
                    <div className="luna-refunds-field-grid">
                      <label>
                        Choose a Worker
                        <select
                          value={workerId}
                          onChange={(event) => chooseWorker(event.target.value)}
                          required
                        >
                          <option value="">Select a current Worker</option>
                          {workers.map((worker) => (
                            <option key={worker.workerUserId} value={worker.workerUserId}>
                              {workerName(worker)}
                              {worker.enabled ? ' · authority active' : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Per-refund limit (R)
                        <input
                          inputMode="decimal"
                          value={workerPerRefund}
                          onChange={(event) => setWorkerPerRefund(event.target.value)}
                        />
                      </label>
                      <label>
                        Daily limit (R)
                        <input
                          inputMode="decimal"
                          value={workerDaily}
                          onChange={(event) => setWorkerDaily(event.target.value)}
                        />
                      </label>
                    </div>
                    {selectedWorker && (
                      <p className="luna-refunds-inline" role="status">
                        <span>Current status:</span>
                        <RefundBadge state={selectedWorker.enabled ? 'CONFIRMED' : 'NEUTRAL'}>
                          {selectedWorker.enabled
                            ? 'Delegated refund authority active'
                            : 'No delegated refund authority'}
                        </RefundBadge>
                      </p>
                    )}
                    {delegationError && (
                      <p role="alert" className="luna-refunds-inline-alert">
                        {delegationError}
                      </p>
                    )}
                    {delegationMessage && (
                      <p role="status" className="luna-refunds-message">
                        {delegationMessage}
                      </p>
                    )}
                    {confirmDisable && selectedWorker ? (
                      <div
                        className="luna-refunds-confirm"
                        role="group"
                        aria-labelledby="refund-disable-title"
                      >
                        <h3 id="refund-disable-title" tabIndex={-1} ref={confirmHeading}>
                          Disable this Worker’s delegated refund authority?
                        </h3>
                        <p>
                          {workerName(selectedWorker)} will no longer be able to authorize refunds
                          on their own; their refund requests will need your approval. Refunds
                          already authorized are not cancelled by this change, and their access to
                          the shop is not affected.
                        </p>
                        <div className="luna-fp-actions">
                          <button
                            type="button"
                            className="luna-ws-button luna-ws-button-danger"
                            disabled={saving}
                            onClick={() => void saveWorkerAuthority(false)}
                          >
                            Disable delegation
                          </button>
                          <button
                            type="button"
                            className="luna-ws-button"
                            disabled={saving}
                            onClick={() => setConfirmDisable(false)}
                          >
                            Keep delegation
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="luna-fp-actions">
                        <button
                          type="submit"
                          className="luna-ws-button luna-ws-button-primary"
                          disabled={saving || policy.version === null}
                        >
                          <UserCheck aria-hidden="true" />
                          Save Worker authority
                        </button>
                        {selectedWorker?.enabled && (
                          <button
                            type="button"
                            className="luna-ws-button"
                            disabled={saving}
                            onClick={() => {
                              setDelegationMessage(null);
                              setDelegationError(null);
                              setConfirmDisable(true);
                            }}
                          >
                            Disable delegated authority…
                          </button>
                        )}
                      </div>
                    )}
                  </form>
                </section>
                <section
                  className="owner-card luna-panel luna-fp-panel"
                  aria-labelledby="refund-policy-history-heading"
                >
                  <div className="luna-ws-panel-head">
                    <h2 id="refund-policy-history-heading">Policy history</h2>
                  </div>
                  {policy.history.length === 0 ? (
                    <p className="luna-fp-muted">No policy changes have been recorded yet.</p>
                  ) : (
                    <details className="luna-refunds-disclosure">
                      <summary>
                        Policy change history{' '}
                        <span className="luna-fp-muted">({policy.history.length} changes)</span>
                      </summary>
                      <ol className="luna-refunds-history">
                        {policy.history.map((item, index) => {
                          const row = item as {
                            version?: number;
                            kind?: string;
                            subjectUserId?: string | null;
                            recordedAt?: string;
                            snapshot?: Record<string, unknown>;
                          };
                          const before = policy.history
                            .slice(index + 1)
                            .map((candidate) => candidate as typeof row)
                            .find(
                              (candidate) =>
                                candidate.kind === row.kind &&
                                candidate.subjectUserId === row.subjectUserId,
                            );
                          const worker =
                            row.subjectUserId && policyData?.available
                              ? policyData.workers.find(
                                  (candidate) => candidate.workerUserId === row.subjectUserId,
                                )
                              : undefined;
                          return (
                            <li
                              key={`${row.version ?? 'change'}-${row.recordedAt ?? index}`}
                              className="luna-refunds-row"
                            >
                              <div className="luna-refunds-row-head">
                                <strong>{refundChangeKindLabel(row.kind)}</strong>
                                <span className="luna-fp-muted">
                                  {row.subjectUserId
                                    ? (worker?.workerDisplayName ?? 'Worker on prior account')
                                    : 'Shop policy'}
                                  {row.version ? ` · version ${row.version}` : ''}
                                </span>
                              </div>
                              <span className="luna-fp-muted">
                                Changed by an authorized Owner ·{' '}
                                {row.recordedAt
                                  ? formatOwnerTime(row.recordedAt)
                                  : 'time unavailable'}
                              </span>
                              <p>{refundChangeSummary(row.snapshot ?? {}, before?.snapshot)}</p>
                            </li>
                          );
                        })}
                      </ol>
                    </details>
                  )}
                </section>
              </>
            )
          )}
        </>
      )}
      {view === 'exceptions' && (
        <>
          <div className="luna-refunds-toolbar">
            <h2 className="luna-refunds-toolbar-title">Exceptions and unfinished refunds</h2>
            {refreshButton}
          </div>
          {panelMessage && (
            <p role="status" className="luna-refunds-message">
              {panelMessage}
            </p>
          )}
          {decisionError && (
            <p role="alert" className="luna-refunds-inline-alert">
              {decisionError}
            </p>
          )}
          <WorkspacePanel
            id="refund-requests"
            title="Owner exception review"
            description="Worker refund requests outside your policy, and the decisions on them."
          >
            {queueLoading && requests.length === 0 ? (
              <p role="status" className="luna-fp-inline-status">
                Loading refund exceptions…
              </p>
            ) : queueError && requests.length === 0 ? (
              <div role="alert" className="luna-refunds-inline-alert">
                <p>{queueError}</p>
                <RetryButton onClick={() => void refresh()} label="Retry" />
              </div>
            ) : requests.length === 0 ? (
              <p role="status" className="luna-refunds-empty">
                No refund exceptions to review.
              </p>
            ) : (
              <>
                {queueError && (
                  <p role="alert" className="luna-refunds-inline-alert">
                    {queueError}
                  </p>
                )}
                <ul className="luna-refunds-cards">
                  {orderedRequests(requests).map((request) => (
                    <ApprovalRequestCard
                      key={request.requestId}
                      request={request}
                      note={decisionNotes[request.requestId] ?? ''}
                      onNote={(value) =>
                        setDecisionNotes((notes) => ({ ...notes, [request.requestId]: value }))
                      }
                      saving={saving}
                      onDecide={(decision) => void decide(request.requestId, decision)}
                      policyVersion={policyData?.available ? policyData.version : null}
                    />
                  ))}
                </ul>
              </>
            )}
          </WorkspacePanel>
          <WorkspacePanel
            id="refund-tasks"
            title="Authorized refunds awaiting payout or resolution"
            description="Refunds that are authorized but not yet completed. Authorization alone does not pay the customer."
          >
            {taskLoading && tasks.length === 0 ? (
              <p role="status" className="luna-fp-inline-status">
                Checking authorized refund steps…
              </p>
            ) : taskError ? (
              <div role="alert" className="luna-refunds-inline-alert">
                <p>{taskError}</p>
                <RetryButton onClick={() => void refresh()} label="Retry" />
              </div>
            ) : tasks.length === 0 ? (
              <p role="status" className="luna-refunds-empty">
                No authorized refund payout steps are awaiting resolution.
              </p>
            ) : (
              <ul className="luna-refunds-cards">
                {tasks.map((task) => (
                  <RefundTaskCard key={`${task.authorizationId}:${task.method}`} task={task} />
                ))}
              </ul>
            )}
            <StageExplainer />
          </WorkspacePanel>
        </>
      )}
      {view === 'activity' && (
        <RefundActivityView
          activity={activity}
          loading={activityLoading}
          error={activityError}
          onRetry={() => void refresh()}
          onLoadOlder={() => void loadOlderActivity()}
          requests={requests}
          requestsLoading={queueLoading}
          requestsError={queueError}
        />
      )}
    </section>
  );
}

/** Requests waiting for a decision first, then the rest newest first. Presentation order only. */
function orderedRequests(requests: readonly OwnerRefundApprovalRequest[]) {
  return [...requests].sort(
    (a, b) =>
      Number(b.state === 'pending') - Number(a.state === 'pending') ||
      Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
}

function PolicyCheckGroup({
  legend,
  idPrefix,
  labels,
  value,
  onChange,
  wide = false,
}: {
  legend: string;
  idPrefix: string;
  labels: Record<string, string>;
  value: string;
  onChange: (next: string) => void;
  wide?: boolean;
}) {
  const selected = listValue(value);
  return (
    <fieldset className={`luna-refunds-checkgroup${wide ? ' luna-refunds-checkgroup-wide' : ''}`}>
      <legend>{legend}</legend>
      <div className="luna-refunds-checks">
        {[...new Set([...Object.keys(labels), ...selected])].map((code) => (
          <label key={`${idPrefix}-${code}`} className="luna-refunds-check">
            <input
              type="checkbox"
              checked={selected.includes(code)}
              onChange={(event) => onChange(togglePolicyCode(value, code, event.target.checked))}
            />
            <span>{codeLabel(code, labels)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function ApprovalRequestCard({
  request,
  note,
  onNote,
  saving,
  onDecide,
  policyVersion,
}: {
  request: OwnerRefundApprovalRequest;
  note: string;
  onNote: (value: string) => void;
  saving: boolean;
  onDecide: (decision: 'approved' | 'declined') => void;
  policyVersion: number | null;
}) {
  const status = APPROVAL_STATUS[request.state];
  const items = refundRequestItems(request);
  const noteId = `refund-note-${request.requestId}`;
  const reason =
    typeof request.payload.reasonCode === 'string'
      ? codeLabel(request.payload.reasonCode, REFUND_REASON_LABELS)
      : 'Not provided';
  const pending = request.state === 'pending';
  const details = (
    <>
      <InfoRow label="Requested cash">{money(request.cashAmountCents)}</InfoRow>
      <InfoRow label="Reason">{reason}</InfoRow>
      <InfoRow label="Why Owner review is required">
        {escalationLabel(request.escalationCode)}
      </InfoRow>
      <InfoRow label="Requested">{formatOwnerTime(request.createdAt)}</InfoRow>
      <InfoRow label={request.state === 'expired' ? 'Expired' : 'Approval deadline'}>
        <time dateTime={request.expiresAt}>{formatOwnerTime(request.expiresAt)}</time>
      </InfoRow>
      <InfoRow
        label="Policy version and date"
        note={
          policyVersion !== null && policyVersion !== request.policyVersion
            ? `Your policy is now version ${policyVersion}. The request was checked against version ${request.policyVersion}.`
            : undefined
        }
      >
        {request.policyVersion} · {request.businessDate}
      </InfoRow>
    </>
  );
  return (
    <li className="luna-refunds-card" data-state={request.state}>
      <div className="luna-refunds-card-head">
        <h3>{APPROVAL_HEADING[request.state]}</h3>
        <RefundBadge state={status.badge}>{status.text}</RefundBadge>
      </div>
      <p className="luna-refunds-lead">
        {money(request.cashAmountCents)} requested in cash ·{' '}
        {escalationLabel(request.escalationCode)}
      </p>
      <dl className="luna-fp-list luna-refunds-compact-rows">
        <InfoRow label="Original sale">
          <Link to={`/owner/reports/sale/${request.saleId}`}>{request.saleId}</Link>
        </InfoRow>
        <InfoRow label="Worker account reference">
          {request.workerDisplayName ?? `Worker ${request.workerUserId.slice(-4)}`}
        </InfoRow>
        {pending ? (
          details
        ) : (
          <InfoRow label="Decided">
            {request.decidedAt ? formatOwnerTime(request.decidedAt) : 'Not recorded'}
          </InfoRow>
        )}
      </dl>
      <details className="luna-refunds-disclosure">
        <summary>{pending ? 'Requested items and tender' : 'Request details'}</summary>
        {!pending && <dl className="luna-fp-list luna-refunds-compact-rows">{details}</dl>}
        {items.length ? (
          <ul className="luna-refunds-lines">
            {items.map((item, index) => (
              <li key={`${request.requestId}:${index}`}>{item}</li>
            ))}
          </ul>
        ) : (
          <p className="luna-fp-muted">See the original sale details.</p>
        )}
        <p className="luna-fp-muted">
          Original sale tender being reversed: {refundRequestTender(request.payload)}
        </p>
        <p className="luna-fp-definition">
          Check the linked original sale and requested item details before deciding. This review
          does not confirm cash handover.
        </p>
      </details>
      {request.decisionNote && (
        <p className="luna-refunds-decision-note">Owner’s note: {request.decisionNote}</p>
      )}
      {request.state === 'pending' && (
        <div className="luna-refunds-decision">
          <label htmlFor={noteId}>Decision note</label>
          <p id={`${noteId}-hint`} className="luna-fp-definition">
            Record why you approved or declined this request. Optional · saved with your decision in
            the approval history.
          </p>
          <textarea
            id={noteId}
            rows={2}
            maxLength={DECISION_NOTE_MAX}
            value={note}
            aria-describedby={`${noteId}-hint ${noteId}-count`}
            onChange={(event) => onNote(event.target.value)}
          />
          <span id={`${noteId}-count`} className="luna-fp-definition luna-refunds-count">
            {note.length}/{DECISION_NOTE_MAX} characters
          </span>
          <div className="luna-fp-actions">
            <button
              type="button"
              className="luna-ws-button luna-ws-button-primary"
              disabled={saving}
              onClick={() => onDecide('approved')}
            >
              <Check aria-hidden="true" />
              Approve eligible exception
            </button>
            <button
              type="button"
              className="luna-ws-button"
              disabled={saving}
              onClick={() => onDecide('declined')}
            >
              <Ban aria-hidden="true" />
              Decline request
            </button>
          </div>
        </div>
      )}
      {request.state === 'approved' && (
        <p role="status" className="luna-refunds-note">
          Approval does not create a refund authorization or prove cash payout. The Worker must
          submit the same request again for canonical revalidation.
        </p>
      )}
      {request.state === 'expired' && (
        <p role="status" className="luna-refunds-note">
          This request expired before it became a refund authorization. Its reserved Worker and till
          cash allowance has been released. A new request is required.
        </p>
      )}
    </li>
  );
}

function RefundTaskCard({ task }: { task: RefundExecutionTask }) {
  const stage = refundTaskStage(task);
  const copy = TASK_STAGE_COPY[stage];
  const expired = stage === 'START' && isPastExpiry(task.expiresAt);
  return (
    <li className="luna-refunds-card" data-method={task.method}>
      <div className="luna-refunds-card-head">
        <h3>
          {task.method === 'cash' ? (
            <>
              <HandCoins aria-hidden="true" className="luna-fp-heading-icon" />
              Shop-cash refund
            </>
          ) : (
            'Legacy card refund needs Owner review'
          )}
        </h3>
        <RefundBadge state={copy.badge}>{copy.status}</RefundBadge>
        {expired && <RefundBadge state="UNAVAILABLE">Authorization expiry passed</RefundBadge>}
      </div>
      <StageTrack
        label="Progress of this refund"
        reached={
          stage === 'FINALIZE' || stage === 'NOT_EXECUTED'
            ? 'reported'
            : stage === 'UNCERTAIN'
              ? 'started'
              : 'authorized'
        }
      />
      <p className="luna-refunds-lead">{copy.next}</p>
      <dl className="luna-fp-list luna-refunds-compact-rows">
        <InfoRow label="Original sale">
          <Link to={`/owner/refunds?saleId=${task.saleId}`}>
            Sale ending {task.saleId.slice(-6)}
          </Link>
        </InfoRow>
        <InfoRow label="Refund authorized">{money(task.amountCents)}</InfoRow>
        <InfoRow label="Next payout amount">
          {task.action === 'finalize' ? 'No additional payout' : money(task.amountToExecuteCents)}
        </InfoRow>
        <InfoRow label="Authorized">
          {formatOwnerTime(task.authorizedAt)} · by{' '}
          {task.authorizedRole === 'worker' ? 'a Worker' : 'the Owner'}
        </InfoRow>
        <InfoRow label="Authorization expiry">{formatOwnerTime(task.expiresAt)}</InfoRow>
        <InfoRow label="Attempt status">
          {task.attemptOutcome === 'unresolved'
            ? ATTEMPT_OUTCOME.unresolved.text
            : task.attemptOutcome === 'not_executed'
              ? ATTEMPT_OUTCOME.not_executed.text
              : task.action === 'finalize'
                ? 'Reported paid out'
                : 'No attempt started'}
        </InfoRow>
      </dl>
      {task.method === 'cash' ? (
        <p className="luna-fp-definition">
          Cash must be physically handed over by an authorized Worker. The system records the
          Worker’s reported result; it does not independently verify handover.
        </p>
      ) : (
        <p role="alert" className="luna-refunds-inline-alert">
          New refunds are cash-only. Do not initiate a card or digital payout for this older
          authorization; resolve it with the Owner using the original authorization history.
        </p>
      )}
      <details className="luna-refunds-disclosure">
        <summary>References</summary>
        <dl className="luna-fp-list luna-refunds-compact-rows">
          <InfoRow label="Authorization">{shortRef(task.authorizationId)}</InfoRow>
          {task.attemptId && <InfoRow label="Payout attempt">{shortRef(task.attemptId)}</InfoRow>}
          {task.executionSessionId && (
            <InfoRow label="Attempt’s trading session">{shortRef(task.executionSessionId)}</InfoRow>
          )}
        </dl>
        <p className="luna-fp-definition">
          This reader doesn’t return attempt start or report times. Open the sale for the attempt
          detail it holds.
        </p>
      </details>
      <div className="luna-fp-actions">
        <Link className="luna-ws-button" to={`/owner/refunds?saleId=${task.saleId}`}>
          Review this sale and refund
        </Link>
      </div>
    </li>
  );
}

function refundActivityLabel(eventType: string, summaryCode: string): string {
  const bySummary: Record<string, string> = {
    refund_attempt_executed: 'Cash payout reported as handed over',
    refund_attempt_not_executed: 'Cash payout reported as not handed over',
    refund_attempt_uncertain: 'Cash payout outcome reported uncertain',
  };
  if (bySummary[summaryCode]) return bySummary[summaryCode];
  const labels: Record<string, string> = {
    'sale.refund.completed': 'Refund completed',
    'sale.refund.authorized': 'Refund authorized',
    'sale.refund.attempt_started': 'Cash handover started',
    'sale.refund.attempt_reported': 'Cash outcome reported',
    'sale.refund.cancelled': 'Refund authorization cancelled',
  };
  return labels[eventType] ?? sentence(summaryCode);
}

function refundActivityIcon(eventType: string) {
  if (eventType === 'sale.refund.completed') return Check;
  if (eventType === 'sale.refund.cancelled') return Ban;
  if (eventType.startsWith('sale.refund.attempt')) return HandCoins;
  if (eventType === 'sale.refund.authorized') return Receipt;
  return Undo2;
}

const EFFECT_STATUS_COPY: Record<string, string> = {
  FINANCIAL_EFFECT_FINALISED: 'Financial effect final',
  FINANCIAL_EFFECT_RECORDED: 'Financial effect recorded',
  BUSINESS_EFFECT_RECORDED: 'Recorded',
  LIFECYCLE_STEP_RECORDED: 'Step recorded',
  OWNER_DECISION_RECORDED: 'Decision recorded',
  COMMAND_ACCEPTED_EFFECT_NOT_IMPLIED: 'Accepted · no money moved yet',
  COMMAND_REJECTED_EFFECT_NOT_IMPLIED: 'Rejected · nothing changed',
  EFFECT_UNRESOLVED: 'Outcome unresolved',
  RECORDED_EVENT: 'Recorded',
};

function effectStatusLabel(status: string): string {
  return EFFECT_STATUS_COPY[status] ?? sentence(status.toLowerCase());
}

function isRefundActivity(item: {
  eventType: string;
  summaryCode: string;
  source: { table: string };
}): boolean {
  return (
    item.eventType.startsWith('sale.refund.') ||
    item.summaryCode.toLowerCase().includes('refund') ||
    item.source.table.startsWith('sale_refund_')
  );
}

function actorLabel(role: string): string {
  return role === 'worker' ? 'Worker' : role === 'owner' ? 'Owner' : 'System';
}

function RefundActivityView({
  activity,
  loading,
  error,
  onRetry,
  onLoadOlder,
  requests,
  requestsLoading,
  requestsError,
}: {
  activity: ActivityFeed | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onLoadOlder: () => void;
  requests: readonly OwnerRefundApprovalRequest[];
  requestsLoading: boolean;
  requestsError: string | null;
}) {
  const refundItems = activity?.items.filter(isRefundActivity) ?? [];
  const loadOlder = activity?.hasMore ? (
    <button type="button" className="luna-ws-button" onClick={onLoadOlder} disabled={loading}>
      <Clock aria-hidden="true" />
      {loading ? 'Loading…' : 'Load older activity'}
    </button>
  ) : null;
  return (
    <section aria-labelledby="refund-activity-heading" className="luna-refunds-section">
      <div className="luna-refunds-toolbar">
        <h2 id="refund-activity-heading" className="luna-refunds-toolbar-title">
          Refund activity
        </h2>
        <button
          type="button"
          className="luna-fp-link-button luna-refunds-refresh"
          onClick={onRetry}
        >
          <RefreshCw aria-hidden="true" /> Refresh
        </button>
      </div>
      <p className="luna-ws-intro luna-refunds-section-intro">
        Requests, decisions and refund events recorded for this shop. A cash outcome is reported by
        the Worker; it is not an independent physical till check.
      </p>
      <WorkspacePanel
        id="refund-request-history"
        title="Approval history"
        description="Worker requests that needed your decision, newest first."
      >
        {requestsLoading && requests.length === 0 ? (
          <p role="status" className="luna-fp-inline-status">
            Loading refund request history…
          </p>
        ) : requestsError ? (
          <div role="alert" className="luna-refunds-inline-alert">
            <p>{requestsError}</p>
            <RetryButton onClick={onRetry} label="Retry" />
          </div>
        ) : requests.length ? (
          <ul className="luna-refunds-list">
            {[...requests]
              .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
              .map((request) => (
                <li key={request.requestId} className="luna-refunds-row">
                  <div className="luna-refunds-row-head">
                    <strong>
                      {request.workerDisplayName ?? `Worker ${request.workerUserId.slice(-4)}`} ·{' '}
                      {money(request.cashAmountCents)}
                    </strong>
                    <RefundBadge state={APPROVAL_STATUS[request.state].badge}>
                      {APPROVAL_STATUS[request.state].text}
                    </RefundBadge>
                  </div>
                  <span className="luna-fp-muted">
                    Requested{' '}
                    <time dateTime={request.createdAt}>{formatOwnerTime(request.createdAt)}</time> ·{' '}
                    {escalationLabel(request.escalationCode)}
                    {request.decidedAt ? ` · decided ${formatOwnerTime(request.decidedAt)}` : ''}
                  </span>
                  {request.decisionNote && (
                    <span className="luna-refunds-decision-note">
                      Owner’s note: {request.decisionNote}
                    </span>
                  )}
                  <Link to={`/owner/reports/sale/${request.saleId}`}>Open sale</Link>
                </li>
              ))}
          </ul>
        ) : (
          <p role="status" className="luna-refunds-empty">
            No Owner approval requests have been recorded.
          </p>
        )}
        <p className="luna-fp-definition">
          Shows open requests and the 100 most recently decided, expired or used ones.
        </p>
      </WorkspacePanel>
      <WorkspacePanel
        id="refund-events"
        title="Refund events"
        description="Authorizations, payout attempts, cancellations and completions from the shop activity feed."
      >
        {loading && !activity ? (
          <p role="status" className="luna-fp-inline-status">
            Loading refund activity…
          </p>
        ) : error && !activity ? (
          <div role="alert" className="luna-refunds-inline-alert">
            <p>{error}</p>
            <RetryButton onClick={onRetry} label="Retry" />
          </div>
        ) : refundItems.length ? (
          <>
            {activity?.quality === 'PARTIAL' && (
              <p role="status" className="luna-refunds-note">
                Some shop activity is not available in this feed. Approval requests above use their
                separate current request reader.
              </p>
            )}
            <ol className="luna-refunds-events" aria-label="Refund events recorded for this shop">
              {refundItems.map((item) => {
                const Icon = refundActivityIcon(item.eventType);
                return (
                  <RefundEventRow
                    key={item.eventId}
                    item={item}
                    icon={<Icon aria-hidden="true" />}
                  />
                );
              })}
            </ol>
            {error && (
              <p role="alert" className="luna-refunds-inline-alert">
                {error}
              </p>
            )}
            <div className="luna-refunds-load">
              <p className="luna-fp-definition" role="status">
                {refundItems.length} refund {refundItems.length === 1 ? 'event' : 'events'} in the{' '}
                {activity?.items.length ?? 0} shop events loaded
                {activity?.hasMore
                  ? '. Older activity is available.'
                  : '. This is the start of the recorded activity.'}
              </p>
              {loadOlder}
            </div>
          </>
        ) : activity?.hasMore ? (
          <div className="luna-refunds-load">
            <p role="status" className="luna-refunds-empty">
              No refunds appear in this activity page. Load older activity to continue searching.
            </p>
            {error && (
              <p role="alert" className="luna-refunds-inline-alert">
                {error}
              </p>
            )}
            {loadOlder}
          </div>
        ) : (
          <p role="status" className="luna-refunds-empty">
            No refund events have been recorded for this shop.
          </p>
        )}
      </WorkspacePanel>
    </section>
  );
}

function RefundEventRow({ item, icon }: { item: ActivityItem; icon: ReactNode }) {
  const saleLink =
    item.canonicalRef.kind === 'sale'
      ? `/owner/reports/sale/${item.canonicalRef.id}`
      : item.detailRoute.startsWith('/owner/reports/sale/')
        ? item.detailRoute
        : null;
  return (
    <li className="luna-refunds-event">
      <span className="luna-refunds-event-icon">{icon}</span>
      <div className="luna-refunds-event-body">
        <div className="luna-refunds-row-head">
          <strong>{refundActivityLabel(item.eventType, item.summaryCode)}</strong>
          <RefundBadge
            state={
              item.effectStatus === 'FINANCIAL_EFFECT_FINALISED'
                ? 'CONFIRMED'
                : item.effectStatus === 'EFFECT_UNRESOLVED' ||
                    item.effectStatus === 'COMMAND_REJECTED_EFFECT_NOT_IMPLIED'
                  ? 'UNAVAILABLE'
                  : 'NEUTRAL'
            }
          >
            {effectStatusLabel(item.effectStatus)}
          </RefundBadge>
        </div>
        <span className="luna-fp-muted">
          <time dateTime={item.serverTime}>{formatOwnerTime(item.serverTime)}</time> ·{' '}
          {actorLabel(item.actorRole)}
          {item.amountCents && /^\d+$/u.test(item.amountCents)
            ? ` · ${money(item.amountCents)}`
            : ''}
          {saleLink ? (
            <>
              {' · '}
              <Link to={saleLink}>Open sale</Link>
            </>
          ) : null}
        </span>
        <details className="luna-refunds-disclosure luna-refunds-event-details">
          <summary>Details</summary>
          <dl className="luna-fp-list luna-refunds-compact-rows">
            <InfoRow label="Recorded state">{effectStatusLabel(item.effectStatus)}</InfoRow>
            <InfoRow label="Event">{sentence(item.summaryCode)}</InfoRow>
            <InfoRow label="Actor">{actorLabel(item.actorRole)} (role only)</InfoRow>
            <InfoRow label="Recorded by the server">{formatOwnerTime(item.serverTime)}</InfoRow>
            {item.clientCreatedAt && (
              <InfoRow label="Created on the device">
                {formatOwnerTime(item.clientCreatedAt)}
              </InfoRow>
            )}
          </dl>
        </details>
      </div>
    </li>
  );
}
