import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { formatCents } from '@avyl/domain';
import {
  ownerSaleRefundPreviewV1Schema,
  type OwnerSaleRefundPreviewV1,
} from '@avyl/sync-contracts';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import type { RefundExecutionTask } from '@avyl/sync-contracts';
import { useShopSession } from '../../features/sessions/useShopSession';
import {
  prepareWorkerRefundAction,
  readWorkerRefundAction,
  submitWorkerRefundAction,
  prepareWorkerRefundAuthorization,
  submitWorkerRefundAuthorization,
  type WorkerRefundActionDraft,
  type WorkerRefundActionResult,
} from '../../features/refunds/worker-refund-client';
import {
  refundManagementReaders,
  refundReaderMessage,
  type WorkerRefundPolicyReader,
  type WorkerRefundRequest,
  type WorkerReturnWindow,
} from '../../features/refunds/refund-management-readers';
import { WorkerShell } from './WorkerShell';
import { WorkerPageHeader } from './WorkerWorkspace';

function money(cents: string): string {
  try {
    return formatCents(BigInt(cents));
  } catch {
    return 'Amount unavailable';
  }
}

function methodLabel(method: RefundExecutionTask['method']): string {
  return method === 'cash' ? 'Cash' : 'Legacy card payout';
}

function taskOutcome(task: RefundExecutionTask): string {
  if (task.action === 'start') return 'Authorized; attempt not started';
  if (task.attemptOutcome === 'unresolved') return 'Started; outcome has not been reported';
  return 'Previous attempt reported not executed';
}

function requestStateLabel(state: WorkerRefundRequest['state']): string {
  switch (state) {
    case 'pending':
      return 'Waiting for Owner review';
    case 'approved':
      return 'Owner approved; submit again for final checks';
    case 'declined':
      return 'Owner declined this request';
    case 'expired':
      return 'Owner review period expired';
    case 'used':
      return 'Request used by the final authorization check';
  }
}

function requestTone(
  state: WorkerRefundRequest['state'],
): 'ok' | 'warn' | 'alert' | 'neutral' | 'purple' {
  switch (state) {
    case 'pending':
      return 'warn';
    case 'approved':
      return 'purple';
    case 'declined':
      return 'alert';
    case 'used':
      return 'ok';
    default:
      return 'neutral';
  }
}

function dayLabel(day: string): string {
  const date = new Date(`${day}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? day
    : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function escalationLabel(code: string): string {
  return code === 'outside_voluntary_return_window'
    ? 'Outside the shop’s return window'
    : code.replaceAll('_', ' ');
}

function resultMessage(result: WorkerRefundActionResult | null): string | null {
  if (!result) return null;
  if (result.kind === 'accepted' && result.recovered)
    return 'Saved action recovered. Do not pay again; check the canonical task and report what already happened.';
  if (result.kind === 'accepted')
    return 'Refund update recorded. Refreshing the canonical refund state.';
  if (result.kind === 'rejected')
    return `The refund action was rejected (${result.code}). Refresh the task before trying again.`;
  if (result.kind === 'uncertain')
    return 'The server response is uncertain. Do not hand money over again. Check the same saved action.';
  return result.message;
}

type WorkerRefundPlan = {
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

function workerCents(value: string): string {
  const trimmed = value.trim();
  if (!/^(0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/u.test(trimmed))
    throw new Error('Enter a non-negative cash amount with at most two decimals.');
  const [whole, fraction = ''] = trimmed.split('.');
  return (BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'))).toString();
}

function centsToRands(cents: string): string {
  if (!/^(0|[1-9][0-9]*)$/u.test(cents)) throw new Error('Invalid server amount.');
  const value = BigInt(cents);
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}

function thousandthsToQuantity(thousandths: string): string {
  const value = BigInt(thousandths);
  const whole = value / 1000n;
  const fraction = String(value % 1000n)
    .padStart(3, '0')
    .replace(/0+$/u, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

const refundReasonLabels: Record<string, string> = {
  customer_return: 'Customer changed their mind',
  faulty_product: 'Faulty or damaged item',
  wrong_item: 'Wrong item supplied',
  duplicate_payment: 'Duplicate payment',
  service_not_provided: 'Service was not provided',
  consumer_rights: 'Possible consumer rights issue',
  fraud: 'Suspected fraud',
};

const refundConditionLabels: Record<string, string> = {
  returned_sellable: 'Returned and suitable to sell',
  returned_damaged: 'Returned and damaged',
  returned_expired: 'Returned and expired',
  not_returned: 'Item not returned',
  digital: 'Digital or service item',
};

function reasonLabel(code: string): string {
  return refundReasonLabels[code] ?? code.replaceAll('_', ' ');
}

function conditionLabel(code: string): string {
  return refundConditionLabels[code] ?? code.replaceAll('_', ' ');
}

function refundCodeMessage(code: string): string {
  const messages: Record<string, string> = {
    refund_authorized:
      'Refund authorized under the current policy. Start the cash handover only from the authorized task below.',
    refund_approval_pending:
      'This request is waiting for Owner review. No refund is authorized and no cash should be handed over. If the Owner approves it, submit this same request again for final server checks.',
    card_cash_refund_not_permitted:
      'This sale cannot be reimbursed in cash under the current shop policy. Ask the Owner to review external card rules.',
    worker_refund_limit_exceeded: 'This request exceeds your delegated refund authority.',
    shop_refund_limit_exceeded: 'The shop refund limit for today has been reached.',
    cash_basis_unavailable:
      'The system cannot establish an available cash basis. Ask the Owner to follow the shop cash-control procedure.',
    expected_till_cash_insufficient:
      'The recorded expected till balance is below this payout. Do not assume cash is available.',
    refund_authorization_open:
      'This sale already has an unresolved refund. Refresh tasks before doing anything else.',
    refund_approval_no_longer_valid:
      'The approval is no longer usable. Refresh the sale and ask the Owner to review it again.',
    session_not_active: 'Refunds require an active shop session.',
  };
  return (
    messages[code] ??
    `The refund was not authorized (${code}). Refresh the sale and review the current policy.`
  );
}

export default function WorkerRefundPage() {
  const { account, startupState, capabilities } = useAccess();
  const sessionState = useShopSession({ includeClosed: true });
  const session = sessionState.session;
  const [searchParams] = useSearchParams();
  const onlineActive = Boolean(
    account?.role === 'worker' &&
    startupState === 'ONLINE_READY' &&
    capabilities.canCreateOfflineOperation &&
    session?.state === 'active' &&
    !sessionState.stale,
  );
  const [tasks, setTasks] = useState<readonly RefundExecutionTask[]>([]);
  const [approvalRequests, setApprovalRequests] = useState<WorkerRefundRequest[]>([]);
  const [approvalRequestsError, setApprovalRequestsError] = useState<string | null>(null);
  const [approvalRequestsLoading, setApprovalRequestsLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [payoutReferences, setPayoutReferences] = useState<Record<string, string>>({});
  const [confirmedStartKey, setConfirmedStartKey] = useState<string | null>(null);
  const [savedDrafts, setSavedDrafts] = useState<Record<string, WorkerRefundActionDraft | null>>(
    {},
  );
  const [saleInput, setSaleInput] = useState(searchParams.get('saleId') ?? '');
  const [saleId, setSaleId] = useState(searchParams.get('saleId') ?? '');
  const [salePreview, setSalePreview] = useState<OwnerSaleRefundPreviewV1 | null>(null);
  const [refundQuantities, setRefundQuantities] = useState<Record<string, string>>({});
  const [refundDispositions, setRefundDispositions] = useState<
    Record<string, WorkerRefundPlan['lines'][number]['returnDisposition']>
  >({});
  const [reasonCode, setReasonCode] = useState('customer_return');
  const [cashReversal, setCashReversal] = useState('0.00');
  const [cardReversal, setCardReversal] = useState('0.00');
  const [creditReversal, setCreditReversal] = useState('0.00');
  const [cashReimbursement, setCashReimbursement] = useState('0.00');
  const [planPreview, setPlanPreview] = useState<OwnerSaleRefundPreviewV1 | null>(null);
  const [candidate, setCandidate] = useState<{
    payload: WorkerRefundPlan;
    signature: string;
  } | null>(null);
  const [policyGuidance, setPolicyGuidance] = useState<string | null>(null);
  const [policyData, setPolicyData] = useState<WorkerRefundPolicyReader | null>(null);
  const [windowInfo, setWindowInfo] = useState<WorkerReturnWindow | null>(null);
  const [windowUnavailable, setWindowUnavailable] = useState(false);
  const [authorizationBusy, setAuthorizationBusy] = useState(false);
  const refreshSequence = useRef(0);
  const windowSequence = useRef(0);

  const currentPlan = useMemo((): WorkerRefundPlan | null => {
    if (!salePreview || !saleId || !Number.isSafeInteger(Number(salePreview.revision))) return null;
    try {
      const lines = salePreview.lines.flatMap((line) => {
        const value = refundQuantities[line.sourceLineId] ?? '';
        if (!value || Number(value) <= 0) return [];
        const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,3}))?$/u.exec(value.trim());
        if (!match) throw new Error('Enter item quantities to three decimal places.');
        const quantity = (
          BigInt(match[1]!) * 1000n +
          BigInt((match[2] ?? '').padEnd(3, '0') || '0')
        ).toString();
        return [
          {
            sourceType: line.sourceType,
            sourceLineId: line.sourceLineId,
            reverseQuantityThousandths: quantity,
            returnDisposition:
              refundDispositions[line.sourceLineId] ??
              (line.productKind === 'physical' ? 'not_returned' : 'digital'),
          },
        ];
      });
      if (!lines.length) return null;
      return {
        saleId,
        expectedRevision: Number(salePreview.revision),
        lines,
        tenderInstruction: {
          cashReversalCents: workerCents(cashReversal),
          cardReversalCents: workerCents(cardReversal),
          creditReversalCents: workerCents(creditReversal),
        },
        reimbursementInstruction: { cashCents: workerCents(cashReimbursement), cardCents: '0' },
        stockEffectAck: 'defer_to_count',
        reasonCode: reasonCode.trim(),
      };
    } catch {
      return null;
    }
  }, [
    salePreview,
    saleId,
    refundQuantities,
    refundDispositions,
    cashReversal,
    cardReversal,
    creditReversal,
    cashReimbursement,
    reasonCode,
  ]);

  /** The server decides whether the sale is inside the voluntary window; this only displays it. */
  async function readReturnWindow(id: string) {
    if (!account || account.role !== 'worker') return;
    const sequence = ++windowSequence.current;
    const clientState = getSupabaseClient();
    if (clientState.kind !== 'ready') return;
    try {
      const info = await refundManagementReaders.workerReturnWindow(
        clientState.client,
        account.shopId,
        id,
      );
      if (sequence !== windowSequence.current) return;
      setWindowInfo(info);
      setWindowUnavailable(false);
    } catch {
      if (sequence !== windowSequence.current) return;
      setWindowInfo(null);
      setWindowUnavailable(true);
    }
  }

  async function loadRefundSale(id = saleInput.trim()) {
    if (!account || account.role !== 'worker') return;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)) {
      setLookupError('Enter the sale reference from the customer receipt.');
      return;
    }
    const clientState = getSupabaseClient();
    if (clientState.kind !== 'ready') {
      setLookupError('Refund sale lookup requires an internet connection.');
      return;
    }
    setLoading(true);
    setLookupError(null);
    setMessage(null);
    windowSequence.current += 1;
    setSalePreview(null);
    setWindowInfo(null);
    setWindowUnavailable(false);
    setPlanPreview(null);
    setCandidate(null);
    try {
      const data = await ownerDashboardReads.workerSaleRefundPreviewV1(
        clientState.client,
        account.shopId,
        id,
      );
      const parsed = ownerSaleRefundPreviewV1Schema.parse(data);
      setSaleId(id);
      setSalePreview(parsed);
      void readReturnWindow(id);
      setSaleInput(id);
      setRefundQuantities({});
      setRefundDispositions(
        Object.fromEntries(
          parsed.lines.map((line) => [
            line.sourceLineId,
            line.productKind === 'physical' ? 'not_returned' : 'digital',
          ]),
        ) as typeof refundDispositions,
      );
      setCashReversal('0.00');
      setCardReversal('0.00');
      setCreditReversal('0.00');
      setCashReimbursement('0.00');
    } catch {
      setSalePreview(null);
      setLookupError(
        'No sale could be found for that reference in this shop, or the check could not finish. Confirm the reference (copy it from Past Sales) and the connection, then try again.',
      );
    } finally {
      setLoading(false);
    }
  }

  async function resumeApprovedRequest(request: WorkerRefundRequest) {
    if (!account || account.role !== 'worker' || request.state !== 'approved') return;
    if (request.payload.saleId !== request.saleId) {
      setLookupError(
        'This approved request does not match its original sale. Ask the Owner to review it.',
      );
      return;
    }
    const clientState = getSupabaseClient();
    if (clientState.kind !== 'ready') {
      setLookupError('Connect to the internet before reopening an approved refund request.');
      return;
    }
    setLoading(true);
    setLookupError(null);
    setMessage(null);
    try {
      const data = await ownerDashboardReads.workerSaleRefundPreviewV1(
        clientState.client,
        account.shopId,
        request.saleId,
      );
      const parsed = ownerSaleRefundPreviewV1Schema.parse(data);
      if (
        !parsed.saleId ||
        parsed.revision !== String(request.payload.expectedRevision) ||
        request.payload.lines.some(
          (requested) => !parsed.lines.some((line) => line.sourceLineId === requested.sourceLineId),
        )
      ) {
        setSalePreview(parsed);
        setSaleId(request.saleId);
        setSaleInput(request.saleId);
        setLookupError(
          'The original sale has changed since the Owner reviewed this request. Ask the Owner to review the current sale before continuing.',
        );
        return;
      }
      setSaleId(request.saleId);
      setSaleInput(request.saleId);
      windowSequence.current += 1;
      setSalePreview(parsed);
      setWindowInfo(null);
      setWindowUnavailable(false);
      setRefundQuantities(
        Object.fromEntries(
          request.payload.lines.map((line) => [
            line.sourceLineId,
            thousandthsToQuantity(line.reverseQuantityThousandths),
          ]),
        ),
      );
      setRefundDispositions(
        Object.fromEntries(
          request.payload.lines.map((line) => [line.sourceLineId, line.returnDisposition]),
        ) as typeof refundDispositions,
      );
      setCashReversal(centsToRands(request.payload.tenderInstruction.cashReversalCents));
      setCardReversal(centsToRands(request.payload.tenderInstruction.cardReversalCents));
      setCreditReversal(centsToRands(request.payload.tenderInstruction.creditReversalCents));
      setCashReimbursement(centsToRands(request.payload.reimbursementInstruction.cashCents));
      setReasonCode(request.payload.reasonCode);
      setPlanPreview(null);
      setCandidate(null);
      setMessage(
        'The Owner approved this exception. Review the saved return, then check it with LUNA again. Approval does not authorize a refund or cash payout.',
      );
    } catch {
      setLookupError(
        'The approved request could not be matched to the current sale. Retry or contact the Owner.',
      );
    } finally {
      setLoading(false);
    }
  }

  async function previewWorkerPlan() {
    if (!account || account.role !== 'worker' || !currentPlan) {
      setError(
        'Select an item quantity and enter its original tender allocation before previewing.',
      );
      return;
    }
    const clientState = getSupabaseClient();
    if (clientState.kind !== 'ready') {
      setError('Refund preview requires an internet connection.');
      return;
    }
    setLoading(true);
    setError(null);
    setMessage(null);
    void readReturnWindow(saleId);
    try {
      let plan = currentPlan;
      let result = await ownerDashboardReads.workerSaleRefundPreviewV1(
        clientState.client,
        account.shopId,
        saleId,
        plan,
      );
      let parsed = ownerSaleRefundPreviewV1Schema.parse(result);
      const cashOnlyOriginal =
        salePreview?.tenders.cashCents !== '0' &&
        salePreview?.tenders.cardCents === '0' &&
        salePreview?.tenders.creditCents === '0';
      if (
        cashOnlyOriginal &&
        parsed.planPreview?.denialReasonCode === 'refund_tender_allocation_invalid' &&
        BigInt(parsed.planPreview.refundAmountCents) > 0n
      ) {
        const cashReversalCents = parsed.planPreview.refundAmountCents;
        setCashReversal(centsToRands(cashReversalCents));
        plan = {
          ...plan,
          tenderInstruction: {
            ...plan.tenderInstruction,
            cashReversalCents,
          },
        };
        result = await ownerDashboardReads.workerSaleRefundPreviewV1(
          clientState.client,
          account.shopId,
          saleId,
          plan,
        );
        parsed = ownerSaleRefundPreviewV1Schema.parse(result);
      }
      setPlanPreview(parsed);
      setCandidate({ payload: plan, signature: JSON.stringify(plan) });
      if (parsed.planPreview?.denialReasonCode)
        setMessage(refundCodeMessage(parsed.planPreview.denialReasonCode));
    } catch {
      setPlanPreview(null);
      setCandidate(null);
      setError('The server could not validate this refund plan. Refresh the sale before retrying.');
    } finally {
      setLoading(false);
    }
  }

  async function authorizeWorkerPlan() {
    if (
      !account ||
      account.role !== 'worker' ||
      !session ||
      !onlineActive ||
      !candidate ||
      !planPreview?.planPreview?.eligible ||
      !currentPlan ||
      JSON.stringify(currentPlan) !== candidate.signature ||
      authorizationBusy
    )
      return;
    setAuthorizationBusy(true);
    setError(null);
    setMessage(null);
    try {
      const draft = await prepareWorkerRefundAuthorization({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        saleId,
        payload: candidate.payload,
      });
      const result = await submitWorkerRefundAuthorization({ account, startupState, draft });
      if (result.kind === 'accepted') setMessage(refundCodeMessage(result.code));
      else if (result.kind === 'rejected') setError(refundCodeMessage(result.code));
      else if (result.kind === 'uncertain')
        setError(
          'The result is uncertain. Do not pay the customer. Retry the same saved request after reconnecting.',
        );
      else setError(result.message);
      if (result.kind === 'accepted' || result.kind === 'rejected') await refresh();
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message === 'refund_recovery_exists'
          ? 'A saved refund request has an unresolved result. Reconnect and submit that same request before creating another.'
          : 'The refund request could not be prepared safely. No payment should be made.',
      );
    } finally {
      setAuthorizationBusy(false);
    }
  }

  const refresh = useCallback(async () => {
    if (!account || account.role !== 'worker') return;
    const sequence = ++refreshSequence.current;
    setRefreshing(true);
    setApprovalRequestsLoading(true);
    setError(null);
    const clientState = getSupabaseClient();
    if (clientState.kind !== 'ready') {
      setError('Refund tasks require an internet connection. No refund action was sent.');
      setLoading(false);
      setRefreshing(false);
      setApprovalRequestsLoading(false);
      return;
    }
    const [taskResult, requestResult] = await Promise.allSettled([
      ownerDashboardReads.refundTasks(clientState.client, account.shopId),
      refundManagementReaders.workerRequests(clientState.client, account.shopId),
    ]);
    if (sequence !== refreshSequence.current) return;
    if (taskResult.status === 'fulfilled') {
      setTasks(taskResult.value.tasks);
      const draftEntries = await Promise.all(
        taskResult.value.tasks.map(async (task) => {
          const draft = await readWorkerRefundAction(
            account,
            task.authorizationId,
            task.method,
            task.action === 'finalize' ? 'sale.refund.finalize' : undefined,
          );
          return [`${task.authorizationId}:${task.method}`, draft] as const;
        }),
      );
      setSavedDrafts(Object.fromEntries(draftEntries));
    } else {
      setTasks([]);
      setError('Refund tasks could not be checked. Do not make a payment based on an old screen.');
    }
    if (requestResult.status === 'fulfilled') {
      setApprovalRequests(requestResult.value);
      setApprovalRequestsError(null);
    } else {
      setApprovalRequests([]);
      setApprovalRequestsError(refundReaderMessage(requestResult.reason, 'requests'));
    }
    setLoading(false);
    setRefreshing(false);
    setApprovalRequestsLoading(false);
  }, [account]);

  /* eslint-disable react-hooks/set-state-in-effect -- Remove previous account's refund tasks and requests before fetching current Worker data. */
  useEffect(() => {
    setApprovalRequests([]);
    setApprovalRequestsError(null);
    setTasks([]);
    setSavedDrafts({});
    const timer = window.setTimeout(() => {
      void refresh();
    }, 0);
    return () => {
      refreshSequence.current += 1;
      window.clearTimeout(timer);
    };
  }, [refresh]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (!account || account.role !== 'worker') return;
    const clientState = getSupabaseClient();
    if (clientState.kind !== 'ready') return;
    let cancelled = false;
    void refundManagementReaders.workerPolicy(clientState.client, account.shopId).then(
      (value) => {
        if (cancelled) return;
        setPolicyData(value);
        if (!value.available) {
          setPolicyGuidance(
            'The Owner has not configured a refund policy. Ask them before promising a refund.',
          );
          return;
        }
        if (!value.delegated) {
          setPolicyGuidance(
            'The Owner has configured a policy but has not delegated refund authority to your account.',
          );
          return;
        }
        const reasons =
          value.allowedReasons.map(reasonLabel).join(', ') || 'as directed by the Owner';
        setPolicyGuidance(
          `Owner policy · up to ${money(value.perRefundCents)} per refund and ${money(value.dailyCents)} per day. Voluntary return window: ${value.returnWindowDays} days. Reasons Workers may handle: ${reasons}. Cash refund for a card-paid sale is ${value.allowCardFundedCash ? 'subject to this shop’s policy and external rules' : 'not allowed by this shop’s policy'}. LUNA checks the current rules again when submitted.`,
        );
      },
      (error: unknown) => {
        if (!cancelled) {
          setPolicyData(null);
          setPolicyGuidance(
            `${refundReaderMessage(error, 'policy')} Ask the Owner before promising a refund.`,
          );
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [account]);

  useEffect(() => {
    const id = searchParams.get('saleId');
    if (id && account?.role === 'worker') {
      queueMicrotask(() => void loadRefundSale(id));
    }
    // URL changes intentionally trigger a fresh server preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, account]);

  async function act(
    task: RefundExecutionTask,
    outcome?: 'executed' | 'not_executed' | 'uncertain',
  ) {
    if (
      !account ||
      account.role !== 'worker' ||
      task.method !== 'cash' ||
      !session ||
      !onlineActive ||
      busyKey
    )
      return;
    const key = `${task.authorizationId}:${task.method}`;
    setBusyKey(key);
    setMessage(null);
    setError(null);
    try {
      const draft = await prepareWorkerRefundAction({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        authorizationId: task.authorizationId,
        method: task.method,
        amountCents: task.amountToExecuteCents,
        taskAction: task.action,
        ...(task.action === 'report' && task.attemptId && outcome !== undefined
          ? {
              attemptId: task.attemptId,
              outcome,
              externalReference: payoutReferences[`${key}:${task.attemptId}`] ?? '',
            }
          : {}),
      });
      setSavedDrafts((current) => ({ ...current, [key]: draft }));
      const result = await submitWorkerRefundAction({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        draft,
      });
      setMessage(resultMessage(result));
      if (
        result.kind === 'accepted' &&
        result.code === 'refund_attempt_started' &&
        result.attemptId &&
        !result.recovered
      )
        setConfirmedStartKey(`${task.authorizationId}:${task.method}:${result.attemptId}`);
      if (result.kind === 'accepted' && draft.command === 'sale.refund.attempt_report')
        setConfirmedStartKey(null);
      if (result.kind === 'accepted' || result.kind === 'rejected') await refresh();
      else if (result.kind === 'uncertain') {
        const saved = await readWorkerRefundAction(
          account,
          task.authorizationId,
          task.method,
          task.action === 'finalize' ? 'sale.refund.finalize' : undefined,
        ).catch(() => null);
        setSavedDrafts((current) => ({ ...current, [key]: saved }));
      }
    } catch (caught) {
      const saved = await readWorkerRefundAction(
        account,
        task.authorizationId,
        task.method,
        task.action === 'finalize' ? 'sale.refund.finalize' : undefined,
      ).catch(() => null);
      setSavedDrafts((current) => ({ ...current, [key]: saved }));
      setError(
        caught instanceof Error && caught.message === 'refund_recovery_exists'
          ? 'A saved refund action needs recovery. Do not start another attempt.'
          : 'The refund action could not be prepared safely. No new payout instruction was created.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function recover(task: RefundExecutionTask) {
    if (
      !account ||
      account.role !== 'worker' ||
      task.method !== 'cash' ||
      !session ||
      !onlineActive ||
      busyKey
    )
      return;
    const key = `${task.authorizationId}:${task.method}`;
    setBusyKey(key);
    setError(null);
    setMessage(null);
    try {
      const saved = await readWorkerRefundAction(
        account,
        task.authorizationId,
        task.method,
        task.action === 'finalize' ? 'sale.refund.finalize' : undefined,
      );
      if (!saved) {
        setError('No saved action was found. Refresh the canonical task before continuing.');
        return;
      }
      const result = await submitWorkerRefundAction({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        draft: saved,
      });
      setMessage(resultMessage(result));
      if (result.kind === 'accepted' && saved.command === 'sale.refund.attempt_start')
        setConfirmedStartKey(null);
      if (result.kind === 'accepted' || result.kind === 'rejected') await refresh();
      const current = await readWorkerRefundAction(
        account,
        task.authorizationId,
        task.method,
        task.action === 'finalize' ? 'sale.refund.finalize' : undefined,
      ).catch(() => null);
      setSavedDrafts((items) => ({ ...items, [key]: current }));
    } catch {
      setError('The saved refund action could not be recovered. Do not hand money over again.');
    } finally {
      setBusyKey(null);
    }
  }

  const policyReady = Boolean(policyData?.available);
  const noPolicy = policyData !== null && !policyData.available;
  const refundableTasks = tasks.length;
  const unresolvedRequests = approvalRequests.filter((request) => request.state === 'pending');
  const shortId = (id: string) => id.slice(0, 8).toUpperCase();

  return (
    <WorkerShell>
      <div className="worker-luna-workspace worker-luna-refunds">
        <WorkerPageHeader eyebrow="CUSTOMER RETURNS" title="Refunds" titleId="worker-refunds-title">
          <p>
            Check the original sale and submit requests under the Owner’s current policy. Any payout
            is physical cash from the till, and the server must authorize it first.
          </p>
        </WorkerPageHeader>

        {!onlineActive && (
          <p className="worker-luna-notice worker-luna-notice-warn" role="status">
            <span>Refund execution is unavailable offline or outside an active shop session.</span>
          </p>
        )}
        {error && (
          <p className="worker-luna-notice worker-luna-notice-alert" role="alert">
            <span>{error}</span>
          </p>
        )}
        {message && (
          <p className="worker-luna-notice worker-refund-message" role="status">
            <span>{message}</span>
          </p>
        )}

        <section className="worker-luna-group" aria-labelledby="worker-refund-new-heading">
          <div className="worker-luna-group-head">
            <h2 id="worker-refund-new-heading">Start a refund</h2>
            <div className="worker-luna-group-intro">
              <p>
                Find the original sale, choose what is being returned and tell LUNA why. The server
                checks current policy and sale evidence again before anything is authorized.
              </p>
            </div>
          </div>
          <form
            className="worker-refund-find"
            onSubmit={(event) => {
              event.preventDefault();
              void loadRefundSale();
            }}
          >
            <label htmlFor="worker-refund-sale">Original sale reference</label>
            <div className="worker-refund-find-row">
              <input
                id="worker-refund-sale"
                value={saleInput}
                onChange={(event) => setSaleInput(event.target.value)}
                autoCapitalize="none"
                autoComplete="off"
                placeholder="Paste or select a sale reference"
                spellCheck={false}
              />
              <button
                className="worker-button worker-button-primary"
                type="submit"
                disabled={loading}
              >
                Find sale
              </button>
            </div>
            <p className="worker-refund-hint">
              Tip: in <Link to="/worker/past-sales">Past Sales</Link>, use Copy ref or open a sale
              and choose Refund sale.
            </p>
          </form>
          {lookupError && (
            <p className="worker-luna-notice worker-luna-notice-alert" role="alert">
              <span>{lookupError}</span>
            </p>
          )}
          {loading && !salePreview && <p role="status">Checking sale and refund evidence…</p>}
          {!salePreview && !loading && !saleId && (
            <p className="worker-luna-empty">No sale selected yet.</p>
          )}
          {salePreview && (
            <div className="worker-refund-sale">
              <div className="worker-refund-sale-head">
                <div>
                  <h3>Sale {salePreview.saleReference}</h3>
                  <p>
                    Server check:{' '}
                    <strong>
                      {salePreview.eligible ? 'sale can be reviewed' : 'not currently eligible'}
                    </strong>
                    . Maximum refundable value {money(salePreview.maximumRefundCents)}.
                  </p>
                </div>
                <span
                  className="worker-refund-chip"
                  data-tone={salePreview.eligible ? 'ok' : 'warn'}
                >
                  {salePreview.eligible ? 'Can be reviewed' : 'Not eligible'}
                </span>
              </div>
              {windowInfo?.available ? (
                windowInfo.protectedReasons.includes(reasonCode) ? (
                  <p className="worker-luna-notice" role="status">
                    <span>
                      The shop’s {windowInfo.windowDays}-day return window applies to ordinary
                      returns, not to this reason. LUNA still checks the policy, your limits and the
                      sale before anything is authorized.
                    </span>
                  </p>
                ) : windowInfo.withinWindow ? (
                  <p className="worker-luna-notice" role="status">
                    <span>
                      Inside the shop’s {windowInfo.windowDays}-day return window. Last day for an
                      ordinary return: {dayLabel(windowInfo.lastVoluntaryDay)}.
                    </span>
                  </p>
                ) : (
                  <p className="worker-luna-notice worker-luna-notice-warn" role="status">
                    <span>
                      This sale is outside the shop’s {windowInfo.windowDays}-day return window (the
                      last day for an ordinary return was {dayLabel(windowInfo.lastVoluntaryDay)}).
                      An ordinary change-of-mind return now needs the Owner’s approval, and the
                      Owner may decline it. For faulty goods or another legal consumer remedy,
                      choose the matching reason below. Nothing is paid until the server authorizes
                      it.
                    </span>
                  </p>
                )
              ) : windowUnavailable ? (
                <p className="worker-luna-notice worker-luna-notice-warn" role="status">
                  <span>
                    The return window could not be checked right now. LUNA will still check it when
                    you submit, so do not promise the customer a refund yet.
                  </span>
                </p>
              ) : null}
              {noPolicy && (
                <p className="worker-luna-notice worker-luna-notice-warn" role="status">
                  <span>
                    The Owner has not set a refund policy, so you cannot promise or pay a refund for
                    this sale yet. Ask the Owner first.
                  </span>
                </p>
              )}
              {salePreview.denialReasonCode && (
                <p className="worker-luna-notice worker-luna-notice-warn" role="status">
                  <span>{refundCodeMessage(salePreview.denialReasonCode)}</span>
                </p>
              )}
              <div className="worker-table-scroll">
                <table className="worker-refund-lines">
                  <caption>Items and quantities currently eligible for review</caption>
                  <thead>
                    <tr>
                      <th scope="col">Item</th>
                      <th scope="col">Remaining quantity</th>
                      <th scope="col">Maximum value</th>
                      <th scope="col">Return quantity</th>
                      <th scope="col">Condition</th>
                    </tr>
                  </thead>
                  <tbody>
                    {salePreview.lines.map((line) => (
                      <tr key={line.sourceLineId}>
                        <th scope="row">
                          {line.productName} ({line.unitCode})
                        </th>
                        <td>
                          {(Number(line.remainingEligibleQuantityThousandths) / 1000).toFixed(3)}
                        </td>
                        <td>{money(line.maximumRefundCents)}</td>
                        <td>
                          <input
                            aria-label={`Return quantity for ${line.productName}`}
                            inputMode="decimal"
                            type="number"
                            min="0"
                            max={Number(line.remainingEligibleQuantityThousandths) / 1000}
                            step="0.001"
                            value={refundQuantities[line.sourceLineId] ?? ''}
                            onChange={(event) => {
                              setRefundQuantities((current) => ({
                                ...current,
                                [line.sourceLineId]: event.target.value,
                              }));
                              setCandidate(null);
                              setPlanPreview(null);
                            }}
                          />
                        </td>
                        <td>
                          <select
                            aria-label={`Return condition for ${line.productName}`}
                            value={
                              refundDispositions[line.sourceLineId] ??
                              (line.productKind === 'physical' ? 'not_returned' : 'digital')
                            }
                            onChange={(event) => {
                              setRefundDispositions((current) => ({
                                ...current,
                                [line.sourceLineId]: event.target
                                  .value as WorkerRefundPlan['lines'][number]['returnDisposition'],
                              }));
                              setCandidate(null);
                              setPlanPreview(null);
                            }}
                          >
                            {line.returnDispositions.map((condition) => (
                              <option key={condition} value={condition}>
                                {conditionLabel(condition)}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <section className="worker-refund-original-tender" aria-label="Original payment">
                <h3>How the sale was paid</h3>
                <p>
                  These are the original payments recorded on the sale. A refund payout, if
                  authorized, is always physical cash from the till.
                </p>
                <dl>
                  <div>
                    <dt>Cash paid</dt>
                    <dd>{money(salePreview.tenders.cashCents)}</dd>
                  </div>
                  <div>
                    <dt>Card paid</dt>
                    <dd>{money(salePreview.tenders.cardCents)}</dd>
                  </div>
                  <div>
                    <dt>Customer credit</dt>
                    <dd>{money(salePreview.tenders.creditCents)}</dd>
                  </div>
                  {salePreview.creditConstraints.obligationExists && (
                    <div>
                      <dt>Credit still owed</dt>
                      <dd>
                        {money(salePreview.creditConstraints.remainingAfterRefundReservationsCents)}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>
              {salePreview.tenders.cardCents === '0' && salePreview.tenders.creditCents === '0' ? (
                <p className="worker-refund-hint" role="status">
                  LUNA will use its server-calculated refundable amount against the original cash
                  payment. You do not need to allocate the cash yourself.
                </p>
              ) : (
                <fieldset className="worker-refund-cash-inputs">
                  <legend>How much of each original payment is being reversed?</legend>
                  <p>
                    For a mixed payment or customer-credit sale, these amounts must match the
                    original tender and credit records. The server checks the exact total. This does
                    not choose the payout method: any authorized refund is paid in shop cash only.
                  </p>
                  <label>
                    Original cash portion reversed{' '}
                    <input
                      inputMode="decimal"
                      value={cashReversal}
                      onChange={(event) => {
                        setCashReversal(event.target.value);
                        setCandidate(null);
                        setPlanPreview(null);
                      }}
                    />
                  </label>
                  <label>
                    Original card portion reversed{' '}
                    <input
                      inputMode="decimal"
                      value={cardReversal}
                      onChange={(event) => {
                        setCardReversal(event.target.value);
                        setCandidate(null);
                        setPlanPreview(null);
                      }}
                    />
                  </label>
                  <label>
                    Original customer-credit portion reversed{' '}
                    <input
                      inputMode="decimal"
                      value={creditReversal}
                      onChange={(event) => {
                        setCreditReversal(event.target.value);
                        setCandidate(null);
                        setPlanPreview(null);
                      }}
                    />
                  </label>
                  <label>
                    Cash reimbursement for already-paid credit only{' '}
                    <input
                      inputMode="decimal"
                      value={cashReimbursement}
                      onChange={(event) => {
                        setCashReimbursement(event.target.value);
                        setCandidate(null);
                        setPlanPreview(null);
                      }}
                    />
                  </label>
                </fieldset>
              )}
              <label className="worker-refund-reason">
                Why is the customer asking for a refund?
                <select
                  value={reasonCode}
                  required
                  aria-label="Refund reason"
                  onChange={(event) => {
                    setReasonCode(event.target.value);
                    setCandidate(null);
                    setPlanPreview(null);
                  }}
                >
                  {[
                    ...new Set([
                      ...(policyData?.available
                        ? [
                            ...policyData.allowedReasons,
                            ...policyData.ownerApprovalReasons,
                            ...policyData.blockedReasons,
                          ]
                        : []),
                      reasonCode,
                    ]),
                  ].map((code) => (
                    <option key={code} value={code}>
                      {reasonLabel(code)}
                      {policyData?.available && policyData.ownerApprovalReasons.includes(code)
                        ? ' · Owner review may be needed'
                        : policyData?.available && policyData.blockedReasons.includes(code)
                          ? ' · Not accepted'
                          : ''}
                    </option>
                  ))}
                </select>
              </label>
              <div className="worker-refund-actions">
                <button
                  className="worker-button worker-button-primary"
                  type="button"
                  disabled={loading || !onlineActive || !currentPlan}
                  onClick={() => void previewWorkerPlan()}
                >
                  Check this refund with LUNA
                </button>
              </div>
              {planPreview?.planPreview && (
                <section className="worker-refund-decision" aria-label="Refund decision preview">
                  <h3>Server review</h3>
                  <p>
                    <strong>
                      {planPreview.planPreview.eligible
                        ? 'Eligible under current canonical checks'
                        : refundCodeMessage(
                            planPreview.planPreview.denialReasonCode ?? 'not_eligible',
                          )}
                    </strong>
                  </p>
                  <p>
                    Refund value {money(planPreview.planPreview.refundAmountCents)}. This preview
                    does not reserve authority or guarantee approval.
                  </p>
                  <p>
                    Cash payout requested{' '}
                    {money(
                      (
                        BigInt(workerCents(cashReversal)) +
                        BigInt(workerCents(cardReversal)) +
                        BigInt(workerCents(cashReimbursement))
                      ).toString(),
                    )}
                    .
                  </p>
                  <p>
                    Returned sellable goods are deferred to the shop count process. Cash is not paid
                    until the server authorizes the request and a cash attempt is reported.
                  </p>
                  <div className="worker-refund-actions">
                    <button
                      className="worker-button worker-button-primary"
                      type="button"
                      disabled={
                        !onlineActive ||
                        authorizationBusy ||
                        !candidate ||
                        !currentPlan ||
                        JSON.stringify(currentPlan) !== candidate.signature ||
                        !planPreview.planPreview.eligible
                      }
                      onClick={() => void authorizeWorkerPlan()}
                    >
                      {authorizationBusy ? 'Submitting…' : 'Submit refund request'}
                    </button>
                  </div>
                </section>
              )}
            </div>
          )}
        </section>

        <section className="worker-luna-group" aria-labelledby="worker-refund-policy-heading">
          <div className="worker-luna-group-head">
            <h2 id="worker-refund-policy-heading">Refund policy</h2>
          </div>
          {policyData?.available && policyData.delegated ? (
            <>
              <dl className="worker-refund-facts">
                <div>
                  <dt>Per refund</dt>
                  <dd>Up to {money(policyData.perRefundCents)}</dd>
                </div>
                <div>
                  <dt>Per day</dt>
                  <dd>Up to {money(policyData.dailyCents)}</dd>
                </div>
                <div>
                  <dt>Return window</dt>
                  <dd>{policyData.returnWindowDays} days</dd>
                </div>
                <div>
                  <dt>Card-paid sales</dt>
                  <dd>
                    {policyData.allowCardFundedCash
                      ? 'Cash refund subject to shop policy'
                      : 'No cash refund'}
                  </dd>
                </div>
              </dl>
              <p className="worker-refund-hint">
                Reasons Workers may handle:{' '}
                {policyData.allowedReasons.map(reasonLabel).join(', ') ||
                  'as directed by the Owner'}
                . LUNA checks the current rules again when a request is submitted.
              </p>
            </>
          ) : policyGuidance ? (
            <p
              className={`worker-luna-notice ${noPolicy || !policyReady ? 'worker-luna-notice-warn' : ''}`}
              role="status"
            >
              <span>{policyGuidance}</span>
            </p>
          ) : (
            <p className="worker-luna-empty" role="status">
              Checking the Owner’s refund policy…
            </p>
          )}
        </section>

        <section
          aria-labelledby="worker-refund-requests-heading"
          className="worker-luna-group worker-refund-request-status"
        >
          <div className="worker-luna-group-head">
            <h2 id="worker-refund-requests-heading">Your refund requests</h2>
            <div className="worker-luna-group-intro">
              <p>
                These statuses come from the server and follow you across devices. A request waiting
                for review is not approval to hand over cash.
                {unresolvedRequests.length > 0
                  ? ` ${unresolvedRequests.length} waiting for Owner review.`
                  : ''}
              </p>
            </div>
          </div>
          {approvalRequestsLoading || refreshing ? (
            <p role="status">Checking your refund requests…</p>
          ) : approvalRequestsError ? (
            <p className="worker-luna-notice worker-luna-notice-alert" role="alert">
              <span>{approvalRequestsError}</span>{' '}
              <button
                className="worker-text-button"
                type="button"
                onClick={() => void refresh()}
                disabled={refreshing}
              >
                Retry
              </button>
            </p>
          ) : approvalRequests.length === 0 ? (
            <p className="worker-luna-empty" role="status">
              No refund requests have been submitted from this Worker account.
            </p>
          ) : (
            <ul className="worker-refund-requests">
              {approvalRequests.map((request) => (
                <li key={request.requestId} data-state={request.state}>
                  <div className="worker-refund-request-head">
                    <h3>{requestStateLabel(request.state)}</h3>
                    <span className="worker-refund-chip" data-tone={requestTone(request.state)}>
                      Sale {shortId(request.saleId)}
                    </span>
                  </div>
                  <dl className="worker-refund-facts">
                    <div>
                      <dt>Cash requested</dt>
                      <dd>{money(request.cashAmountCents)}</dd>
                    </div>
                    <div>
                      <dt>Requested</dt>
                      <dd>
                        <time dateTime={request.createdAt}>
                          {new Date(request.createdAt).toLocaleString()}
                        </time>
                      </dd>
                    </div>
                    <div>
                      <dt>Shop date</dt>
                      <dd>{request.businessDate}</dd>
                    </div>
                    <div>
                      <dt>Owner review reason</dt>
                      <dd>{escalationLabel(request.escalationCode)}</dd>
                    </div>
                    <div>
                      <dt>Review by</dt>
                      <dd>
                        <time dateTime={request.expiresAt}>
                          {new Date(request.expiresAt).toLocaleString()}
                        </time>
                      </dd>
                    </div>
                  </dl>
                  {request.state === 'pending' && (
                    <p className="worker-refund-next">
                      Do not hand over cash while the Owner is reviewing this request.
                    </p>
                  )}
                  {request.state === 'approved' && (
                    <p className="worker-refund-next">
                      The Owner’s decision is not payout authorization. Reopen the sale, submit the
                      same return again, and wait for the server’s final decision.
                    </p>
                  )}
                  {request.state === 'approved' ? (
                    <button
                      className="worker-button worker-button-primary"
                      type="button"
                      disabled={loading || !onlineActive}
                      onClick={() => void resumeApprovedRequest(request)}
                    >
                      Review this approved return
                    </button>
                  ) : (
                    <Link
                      className="worker-button worker-button-secondary"
                      to={`/worker/refunds?saleId=${request.saleId}`}
                    >
                      Open this sale
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="worker-luna-group" aria-labelledby="worker-refund-tasks-heading">
          <div className="worker-luna-group-head worker-refund-tasks-head">
            <h2 id="worker-refund-tasks-heading">Authorized refund steps</h2>
            <button
              className="worker-button worker-button-secondary"
              type="button"
              onClick={() => void refresh()}
              disabled={refreshing}
            >
              Refresh tasks
            </button>
          </div>
          <p className="worker-refund-hint">
            {refreshing
              ? 'Checking current refund tasks…'
              : 'Refund task status is checked from the server.'}
          </p>
          {loading ? (
            <p role="status">Loading refund tasks…</p>
          ) : refundableTasks === 0 ? (
            <p className="worker-luna-empty" role="status">
              No authorized refund steps need Worker action.
            </p>
          ) : (
            <ul className="worker-refund-requests">
              {tasks.map((task) => {
                const key = `${task.authorizationId}:${task.method}`;
                const saved = savedDrafts[key];
                const activeStart =
                  confirmedStartKey?.startsWith(`${task.authorizationId}:${task.method}:`) &&
                  task.action === 'report';
                const uncertain = task.action === 'report' && task.attemptOutcome === 'unresolved';
                const canStart =
                  task.method === 'cash' &&
                  (task.action === 'start' ||
                    (task.action === 'report' && task.attemptOutcome === 'not_executed'));
                return (
                  <li
                    key={`${task.authorizationId}:${task.method}:${task.attemptId ?? 'start'}`}
                    className="worker-refund-card"
                    data-state="authorized"
                  >
                    <h3>{methodLabel(task.method)} refund</h3>
                    <dl className="worker-refund-facts">
                      <div>
                        <dt>Original transaction</dt>
                        <dd className="worker-refund-mono">{task.saleId}</dd>
                      </div>
                      <div>
                        <dt>Authorization</dt>
                        <dd>
                          {task.state === 'authorized'
                            ? 'Authorized'
                            : task.state === 'executing'
                              ? 'Attempt in progress'
                              : 'Execution reported'}
                        </dd>
                      </div>
                      <div>
                        <dt>Next cash action</dt>
                        <dd>
                          {task.action === 'finalize'
                            ? 'No additional payout'
                            : money(task.amountToExecuteCents)}
                        </dd>
                      </div>
                      <div>
                        <dt>Refund total</dt>
                        <dd>{money(task.amountCents)}</dd>
                      </div>
                      <div>
                        <dt>Attempt status</dt>
                        <dd>{taskOutcome(task)}</dd>
                      </div>
                      <div>
                        <dt>Authorization expires</dt>
                        <dd>
                          <time dateTime={task.expiresAt}>
                            {new Date(task.expiresAt).toLocaleString()}
                          </time>
                        </dd>
                      </div>
                    </dl>
                    <p className="worker-refund-hint">
                      Customer details are not included in the Worker refund task record. Confirm
                      the transaction with the customer using the shop’s existing process.
                    </p>
                    {task.method === 'cash' ? (
                      <p className="worker-refund-hint">
                        Cash leaves the till only when physically handed over. A saved or started
                        attempt does not prove that happened.
                      </p>
                    ) : (
                      <p className="worker-luna-notice worker-luna-notice-alert" role="alert">
                        This is an older card payout authorization. The current refund workflow
                        permits till cash only. Do not initiate or report a card or digital payout;
                        contact the Owner to resolve this authorization from its existing history.
                      </p>
                    )}
                    {task.method !== 'cash' ? null : task.action === 'finalize' ? (
                      <section aria-label="Finalize completed cash handover">
                        <p role="status">
                          You reported that the exact cash amount was handed to the customer.
                          Finalization records the refund and till outflow once. The report is your
                          statement; LUNA does not independently verify the handover.
                        </p>
                        <button
                          type="button"
                          disabled={!onlineActive || busyKey === key}
                          onClick={() => void act(task)}
                        >
                          {busyKey === key ? 'Finalizing…' : 'Finalize refund'}
                        </button>
                      </section>
                    ) : activeStart ? (
                      <section aria-label="New refund attempt instructions">
                        <p role="alert">
                          Attempt started. Complete this exact refund once, then report what
                          actually happened. Do not start another payout.
                        </p>
                        <RefundOutcomeButtons
                          disabled={!onlineActive || busyKey === key}
                          onChoose={(outcome) => void act(task, outcome)}
                          referenceId={`refund-reference-${task.attemptId ?? key}`}
                          reference={payoutReferences[`${key}:${task.attemptId}`] ?? ''}
                          onReference={(value) =>
                            setPayoutReferences((current) => ({
                              ...current,
                              [`${key}:${task.attemptId}`]: value,
                            }))
                          }
                        />
                      </section>
                    ) : task.action === 'report' && task.attemptId ? (
                      <section aria-label="Report refund attempt outcome">
                        {uncertain ? (
                          <p role="alert">
                            The physical outcome is uncertain. Do not hand over money again. Check
                            what happened and report the actual outcome for this same attempt.
                          </p>
                        ) : (
                          <p role="status">
                            This attempt was reported not executed. Start a new attempt only if no
                            money was handed over.
                          </p>
                        )}
                        {saved && ['submitted', 'uncertain'].includes(saved.state) && (
                          <button
                            type="button"
                            disabled={!onlineActive || busyKey === key}
                            onClick={() => void recover(task)}
                          >
                            Check the same saved action
                          </button>
                        )}
                        <RefundOutcomeButtons
                          disabled={!onlineActive || busyKey === key}
                          onChoose={(outcome) => void act(task, outcome)}
                          referenceId={`refund-reference-${task.attemptId ?? key}`}
                          reference={payoutReferences[`${key}:${task.attemptId}`] ?? ''}
                          onReference={(value) =>
                            setPayoutReferences((current) => ({
                              ...current,
                              [`${key}:${task.attemptId}`]: value,
                            }))
                          }
                        />
                        {canStart && (
                          <button
                            type="button"
                            disabled={!onlineActive || busyKey === key}
                            onClick={() => void act({ ...task, action: 'start' })}
                          >
                            Start a new {task.method} attempt
                          </button>
                        )}
                      </section>
                    ) : (
                      <>
                        {saved && ['submitted', 'uncertain'].includes(saved.state) && (
                          <p role="alert">
                            A saved start may have reached AVYL. Do not hand over money. Check the
                            same saved action or refresh tasks.
                          </p>
                        )}
                        <button
                          type="button"
                          disabled={!onlineActive || busyKey === key}
                          onClick={() =>
                            saved && ['submitted', 'uncertain'].includes(saved.state)
                              ? void recover(task)
                              : void act(task)
                          }
                        >
                          {saved && ['submitted', 'uncertain'].includes(saved.state)
                            ? 'Check the same saved start'
                            : 'Start cash refund attempt'}
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </WorkerShell>
  );
}

function RefundOutcomeButtons({
  disabled,
  onChoose,
  referenceId,
  reference,
  onReference,
}: {
  readonly disabled: boolean;
  readonly onChoose: (outcome: 'executed' | 'not_executed' | 'uncertain') => void;
  readonly referenceId: string;
  readonly reference: string;
  readonly onReference: (value: string) => void;
}) {
  return (
    <fieldset>
      <legend>What happened with this refund step?</legend>
      <div className="worker-refund-reference">
        <label htmlFor={referenceId}>External reference (optional)</label>
        <input
          id={referenceId}
          value={reference}
          maxLength={120}
          autoComplete="off"
          aria-describedby={`${referenceId}-hint`}
          onChange={(event) => onReference(event.target.value)}
        />
        <p id={`${referenceId}-hint`}>
          Record a relevant payout reference if one was provided. It is saved with your report as
          your note; LUNA does not verify it as proof of payment.
        </p>
      </div>
      <button type="button" disabled={disabled} onClick={() => onChoose('executed')}>
        Refund was executed
      </button>{' '}
      <button type="button" disabled={disabled} onClick={() => onChoose('not_executed')}>
        Refund was not executed
      </button>{' '}
      <button type="button" disabled={disabled} onClick={() => onChoose('uncertain')}>
        Outcome is uncertain
      </button>
    </fieldset>
  );
}
