import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { formatCents, parseRandsToCents } from '@avyl/domain';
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

const refundSections = ['overview', 'exceptions', 'activity', 'policy', 'search'] as const;
type RefundSection = (typeof refundSections)[number];
const refundSectionLabels: Record<RefundSection, string> = {
  overview: 'Overview',
  exceptions: 'Exceptions',
  activity: 'Activity',
  policy: 'Policy',
  search: 'Search a sale',
};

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
  const requestedSection = searchParams.get('view');
  const section: RefundSection = refundSections.includes(requestedSection as RefundSection)
    ? (requestedSection as RefundSection)
    : searchParams.get('saleId')
      ? 'search'
      : 'overview';

  /* eslint-disable react-hooks/set-state-in-effect -- Clear confidential refund detail immediately when the active shop identity changes. */
  useEffect(() => {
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
    [account],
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
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)) {
      setError('Enter the original sale reference from Owner Sales or the sale detail page.');
      return;
    }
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

  return (
    <div className="owner-page owner-refund-page">
      <p className="owner-refund-eyebrow">SHOP OPERATIONS</p>
      <h1>Refunds</h1>
      <p className="owner-refund-intro">
        Workers can handle refunds that fit your policy. Use this area to resolve exceptions, check
        activity and keep your shop rules up to date. Refund payouts are physical till cash.
      </p>
      <nav className="owner-refund-sections" aria-label="Refund management sections">
        {refundSections.map((item) => {
          const params = new URLSearchParams(searchParams);
          params.set('view', item);
          if (item !== 'search') params.delete('saleId');
          return (
            <Link
              aria-current={section === item ? 'page' : undefined}
              className={section === item ? 'is-active' : undefined}
              key={item}
              to={`/owner/refunds?${params.toString()}`}
            >
              {refundSectionLabels[item]}
            </Link>
          );
        })}
      </nav>
      {account?.role === 'owner' && (
        <OwnerRefundControlPanel shopId={account.shopId} view={section} />
      )}
      {section === 'search' && (
        <section className="owner-refund-search-panel" aria-labelledby="refund-search-heading">
          <h2 id="refund-search-heading">Find a sale</h2>
          <p>Use the sale reference from the receipt or open refund details from a sale report.</p>
          <form onSubmit={loadSale} className="owner-refund-search">
            <label htmlFor="refund-sale-id">Original sale reference</label>
            <div>
              <input
                id="refund-sale-id"
                value={saleInput}
                onChange={(event) => setSaleInput(event.target.value)}
                autoComplete="off"
              />
              <button type="submit" disabled={loading}>
                Find sale
              </button>
            </div>
          </form>
          {!sessionOnline && (
            <p role="status">
              Refund authorization, cancellation, and finalization require an online Owner and an
              active shop session.
            </p>
          )}
          {error && <p role="alert">{error}</p>}
          {message && <p role="status">{message}</p>}
          {savedAction && ['submitted', 'uncertain'].includes(savedAction.state) && (
            <section aria-label="Saved refund operation recovery" className="owner-refund-action">
              <p>
                A saved refund operation may have reached AVYL. Recover its existing identity before
                starting another action.
              </p>
              <button
                type="button"
                disabled={!sessionOnline || busy}
                onClick={() => void recoverAction()}
              >
                Recover same operation
              </button>
            </section>
          )}
          {savedAction?.action === 'sale.refund.authorize' &&
            savedAction.state === 'accepted' &&
            !preview?.existingAuthorization && (
              <p role="status">
                A prior authorization was accepted. Its server state is not yet resolved in this
                preview, so a new authorization is blocked.
              </p>
            )}
          {loading && <p role="status">Checking current sale and refund eligibility…</p>}
          {preview && !loading && (
            <>
              <section className="owner-refund-summary" aria-label="Refund eligibility">
                <h2>
                  {preview.saleReference
                    ? `Sale ${preview.saleReference}`
                    : 'Sale not found in this shop'}
                </h2>
                <dl>
                  <dt>Sale revision</dt>
                  <dd>{preview.revision}</dd>
                  <dt>Current plan eligibility</dt>
                  <dd>
                    {preview.eligible
                      ? 'Eligible for a new plan'
                      : denialMessage(preview.denialReasonCode)}
                  </dd>
                  <dt>Maximum permitted refund</dt>
                  <dd>{formatCents(BigInt(preview.maximumRefundCents))}</dd>
                  <dt>Potential after existing reservation is resolved</dt>
                  <dd>{formatCents(BigInt(preview.potentialAfterReservationReleaseCents))}</dd>
                  <dt>Original tender capacities</dt>
                  <dd>
                    Cash {formatCents(BigInt(preview.tenders.cashCents))} · Card{' '}
                    {formatCents(BigInt(preview.tenders.cardCents))} · Credit{' '}
                    {formatCents(BigInt(preview.tenders.creditCents))}
                  </dd>
                  <dt>Credit obligation</dt>
                  <dd>
                    {preview.creditConstraints.obligationExists
                      ? `${formatCents(BigInt(preview.creditConstraints.remainingAfterRefundReservationsCents))} available after existing refund reservations`
                      : 'No credit obligation is linked to this sale'}
                  </dd>
                  <dt>Card reimbursement capacity</dt>
                  <dd>
                    {formatCents(BigInt(preview.creditConstraints.cardReimbursementCapacityCents))}
                  </dd>
                </dl>
              </section>
              {existing ? (
                <section
                  className="owner-refund-summary"
                  aria-label="Existing refund authorization"
                >
                  <h2>Existing authorization</h2>
                  <p>
                    Status: <strong>{existing.state}</strong> ·{' '}
                    {formatCents(BigInt(existing.refundAmountCents))} authorized. This is not a
                    completed payout.
                  </p>
                  <p>
                    Expires{' '}
                    <time dateTime={existing.expiresAt}>
                      {new Date(existing.expiresAt).toLocaleString()}
                    </time>
                    .
                  </p>
                  <h3>Reserved lines</h3>
                  <ul>
                    {existing.reservedLines.map((line) => (
                      <li key={line.sourceLineId}>
                        {line.sourceType} {line.sourceLineId} · {line.quantityThousandths}{' '}
                        thousandths · {formatCents(BigInt(line.amountCents))}
                      </li>
                    ))}
                  </ul>
                  <h3>Refund legs and attempt outcomes</h3>
                  <ul>
                    {existing.legs.map((leg) => (
                      <li key={leg.method}>
                        {leg.method}: {formatCents(BigInt(leg.amountCents))} authorized
                      </li>
                    ))}
                  </ul>
                  {existing.attempts.length === 0 ? (
                    <p>No physical attempt has started.</p>
                  ) : (
                    <ul>
                      {existing.attempts.map((attempt) => (
                        <li key={attempt.attemptId}>
                          {attempt.method} attempt {attempt.attemptId}: {attempt.outcome}.
                        </li>
                      ))}
                    </ul>
                  )}
                  {existing.cancelPermitted ? (
                    <div className="owner-refund-action">
                      <label htmlFor="refund-cancel-reason">Cancellation reason code</label>
                      <input
                        id="refund-cancel-reason"
                        value={cancelReasonCode}
                        onChange={(event) => setCancelReasonCode(event.target.value)}
                      />
                      <button
                        type="button"
                        disabled={!sessionOnline || busy}
                        onClick={() =>
                          void runAction('sale.refund.cancel', existing.authorizationId, {
                            authorizationId: existing.authorizationId,
                            reasonCode: cancelReasonCode.trim(),
                          })
                        }
                      >
                        Cancel authorization
                      </button>
                    </div>
                  ) : (
                    <p role="status">
                      Cancellation is blocked because a payout attempt is unresolved or executed.
                    </p>
                  )}
                  {existing.finalizePermitted && (
                    <button
                      type="button"
                      disabled={!sessionOnline || busy}
                      onClick={() =>
                        void runAction('sale.refund.finalize', existing.authorizationId, {
                          authorizationId: existing.authorizationId,
                        })
                      }
                    >
                      Finalize reported refund
                    </button>
                  )}
                  {!existing.finalizePermitted && existing.state === 'executed' && (
                    <p role="status">
                      Finalization is unavailable until each required leg has exactly one executed
                      report and no unresolved attempt.
                    </p>
                  )}
                </section>
              ) : (
                <section className="owner-refund-plan" aria-label="Proposed refund plan">
                  <h2>Refundable items</h2>
                  <div className="owner-table-scroll">
                    <table>
                      <caption>Server-calculated refundable quantities and values</caption>
                      <thead>
                        <tr>
                          <th scope="col">Product</th>
                          <th scope="col">Remaining quantity</th>
                          <th scope="col">Already refunded</th>
                          <th scope="col">Reserved</th>
                          <th scope="col">Maximum value</th>
                          <th scope="col">Select quantity</th>
                          <th scope="col">Return disposition</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.lines.map((line) => (
                          <tr key={line.sourceLineId}>
                            <th scope="row">
                              {line.productName} · {line.unitCode}
                            </th>
                            <td>
                              {(Number(line.remainingEligibleQuantityThousandths) / 1000).toFixed(
                                3,
                              )}
                            </td>
                            <td>{(Number(line.refundedQuantityThousandths) / 1000).toFixed(3)}</td>
                            <td>{(Number(line.reservedQuantityThousandths) / 1000).toFixed(3)}</td>
                            <td>{formatCents(BigInt(line.maximumRefundCents))}</td>
                            <td>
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
                            <td>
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
                                    {option.replaceAll('_', ' ')}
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
                  <p>
                    Original sale tender is accounting evidence. The customer payout is physical
                    till cash only. The server checks exact integer cents, original tender limits,
                    credit debt-first treatment and reimbursement capacity.
                  </p>
                  <div className="owner-refund-money-grid">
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
                  <button
                    type="button"
                    disabled={loading || !sessionOnline || !currentPayload}
                    onClick={() => void previewPlan()}
                  >
                    Preview exact refund plan
                  </button>
                  {preview.planPreview && (
                    <section aria-label="Refund plan preview">
                      <h3>Final plan preview</h3>
                      <p>
                        Calculated refund:{' '}
                        {formatCents(BigInt(preview.planPreview.refundAmountCents))}
                      </p>
                      <p>{denialMessage(preview.planPreview.denialReasonCode)}</p>
                      <p>
                        Authorization is a separate server operation. No payout is complete until
                        physical attempts are reported and the canonical refund is finalized.
                      </p>
                    </section>
                  )}
                  <button
                    type="button"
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
                </section>
              )}
              {preview.saleId && (
                <p>
                  <Link to={`/owner/reports/sale/${preview.saleId}`}>
                    Open original sale and completed refund history
                  </Link>
                </p>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

type RefundPolicyForm = {
  returnWindowDays: string;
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
        ? (Number(item.quantityThousandths) / 1000).toFixed(3)
        : 'quantity unavailable';
      return `${item.productName} · ${quantity} ${item.unitCode} · ${item.returnDisposition.replaceAll('_', ' ')}`;
    });
  const payload = request.payload;
  if (!Array.isArray(payload.lines)) return [];
  return payload.lines.map((item, index) => {
    const line = recordValue(item);
    const quantity = line.reverseQuantityThousandths;
    const condition =
      typeof line.returnDisposition === 'string'
        ? line.returnDisposition.replaceAll('_', ' ')
        : 'condition unavailable';
    const quantityLabel =
      typeof quantity === 'string' && /^\d+$/u.test(quantity)
        ? (Number(quantity) / 1000).toFixed(3)
        : 'quantity unavailable';
    return `Item ${index + 1} · ${quantityLabel} units · ${condition}`;
  });
}
function refundRequestTender(payload: Record<string, unknown>): string {
  const tender = recordValue(payload.tenderInstruction);
  const amount = (value: unknown) =>
    typeof value === 'string' && /^\d+$/u.test(value) ? formatCents(BigInt(value)) : 'unknown';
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

const refundReasonLabels: Record<string, string> = {
  customer_return: 'Customer return',
  faulty_product: 'Faulty or damaged item',
  wrong_item: 'Wrong item supplied',
  duplicate_payment: 'Duplicate payment',
  service_not_provided: 'Service not provided',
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
function refundPolicyLabel(code: string, labels: Record<string, string>) {
  return labels[code] ?? code.replaceAll('_', ' ');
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
      return formatCents(BigInt(value));
    if (Array.isArray(value))
      return (
        value.map((entry) => refundPolicyLabel(String(entry), refundReasonLabels)).join(', ') ||
        'none'
      );
    if (typeof value === 'boolean') return value ? 'yes' : 'no';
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
  const [saving, setSaving] = useState(false);
  const [cardRulesConfirmed, setCardRulesConfirmed] = useState(false);
  const [workerId, setWorkerId] = useState('');
  const [workerPerRefund, setWorkerPerRefund] = useState('0.00');
  const [workerDaily, setWorkerDaily] = useState('0.00');
  const [activity, setActivity] = useState<Awaited<
    ReturnType<typeof ownerDashboardReads.activityFeedV2>
  > | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [activityLoading, setActivityLoading] = useState(true);
  const requestSequence = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = ++requestSequence.current;
    const current = getSupabaseClient();
    if (current.kind !== 'ready') {
      setPolicyError(
        'Refund controls need an internet connection. Retry when you are back online.',
      );
      setQueueError(
        'Pending decisions need an internet connection. Retry when you are back online.',
      );
      setPolicyLoading(false);
      setQueueLoading(false);
      setTaskLoading(false);
      setActivityLoading(false);
      return;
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
    if (requestId !== requestSequence.current) return;
    if (policyResult.error || !policyResult.value) {
      setPolicyError(refundReaderMessage(policyResult.error, 'policy'));
      setPolicyData(null);
    } else {
      const data = policyResult.value;
      setPolicyData(data);
      if (data.available) {
        setPolicy({
          returnWindowDays: String(data.returnWindowDays ?? 0),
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
          returnWindowDays: '0',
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
  }, [shopId]);
  /* eslint-disable react-hooks/set-state-in-effect -- Clear prior-shop policy and queue data before loading the newly selected shop. */
  useEffect(() => {
    setPolicy(null);
    setPolicyData(null);
    setRequests([]);
    setTasks([]);
    setActivity(null);
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => {
      requestSequence.current += 1;
      window.clearTimeout(timer);
    };
  }, [refresh]);
  /* eslint-enable react-hooks/set-state-in-effect */

  async function savePolicy(event: React.FormEvent) {
    event.preventDefault();
    if (!policy) return;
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

  async function saveWorkerAuthority(event: React.FormEvent) {
    event.preventDefault();
    const current = getSupabaseClient();
    if (current.kind !== 'ready') {
      setPolicyError('Connect to change Worker delegation.');
      return;
    }
    setSaving(true);
    setPolicyError(null);
    setPanelMessage(null);
    try {
      const result = await current.client.rpc('owner_set_refund_worker_authority_v1', {
        p_shop_id: shopId,
        p_worker_user_id: workerId.trim(),
        p_per_refund_cents: centsInput(workerPerRefund),
        p_daily_cents: centsInput(workerDaily),
        p_enabled: true,
      });
      if (result.error) throw result.error;
      const outcome = result.data as { ok?: boolean; code?: string };
      if (!outcome.ok) throw new Error(outcome.code ?? 'delegation_rejected');
      setPanelMessage('Worker delegation was updated.');
      await refresh();
    } catch {
      setPolicyError(
        'Worker authority was not changed. Check the active Worker reference and limits.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function decide(requestId: string, decision: 'approved' | 'declined') {
    const current = getSupabaseClient();
    if (current.kind !== 'ready') {
      setQueueError('Connect to review this exception.');
      return;
    }
    setQueueError(null);
    setPanelMessage(null);
    setSaving(true);
    try {
      const result = await current.client.rpc('owner_decide_refund_approval_v1', {
        p_shop_id: shopId,
        p_request_id: requestId,
        p_decision: decision,
        p_note: '',
      });
      if (result.error) throw result.error;
      const outcome = result.data as { ok?: boolean; code?: string };
      if (!outcome.ok) throw new Error(outcome.code ?? 'decision_rejected');
      setPanelMessage(
        decision === 'approved'
          ? 'Exception approved for Worker resubmission. No payout is authorized until the Worker submits the same request and the server revalidates it.'
          : 'Exception declined.',
      );
      await refresh();
    } catch {
      setQueueError(
        'The exception decision failed. Refresh and confirm its current state before retrying.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="owner-refund-control" aria-label="Refund management">
      {view === 'overview' && (
        <>
          <div className="owner-refund-panel-heading">
            <div>
              <p className="owner-refund-eyebrow">SHOP REFUND STATUS</p>
              <h2>What needs attention?</h2>
            </div>
            <button
              type="button"
              className="owner-refund-secondary-button"
              onClick={() => void refresh()}
            >
              Refresh
            </button>
          </div>
          <div className="owner-refund-metric-grid">
            <article>
              <span>Owner decisions</span>
              <strong>
                {queueLoading
                  ? '…'
                  : queueError
                    ? 'Unavailable'
                    : requests.filter((item) => item.state === 'pending').length}
              </strong>
            </article>
            <article>
              <span>Unfinished cash refunds</span>
              <strong>{taskLoading ? '…' : taskError ? 'Unavailable' : tasks.length}</strong>
            </article>
            <article>
              <span>Current policy</span>
              <strong>
                {policyLoading
                  ? '…'
                  : policyError
                    ? 'Unavailable'
                    : policyData?.available
                      ? `Version ${policyData.version}`
                      : 'Not set'}
              </strong>
            </article>
            <article>
              <span>Recent completed refunds</span>
              <strong>
                {activityLoading
                  ? '…'
                  : activityError
                    ? 'Unavailable'
                    : (activity?.items.filter(
                        (item) =>
                          isRefundActivity(item) && item.eventType === 'sale.refund.completed',
                      ).length ?? 0)}
              </strong>
            </article>
          </div>
          {(queueError || taskError || policyError || activityError) && (
            <p role="alert" className="owner-refund-note">
              Some refund information could not be confirmed. The unavailable numbers above are not
              zero.
              <button
                type="button"
                className="owner-refund-inline-button"
                onClick={() => void refresh()}
              >
                Retry reads
              </button>
            </p>
          )}
          <div className="owner-refund-overview-grid">
            <section>
              <h3>Needs a decision</h3>
              {queueLoading ? (
                <p role="status">Checking pending requests…</p>
              ) : queueError ? (
                <p role="alert">{queueError}</p>
              ) : requests.filter((item) => item.state === 'pending').length ? (
                <ul className="owner-refund-compact-list">
                  {requests
                    .filter((item) => item.state === 'pending')
                    .slice(0, 3)
                    .map((item) => (
                      <li key={item.requestId}>
                        <Link to={`/owner/refunds?view=exceptions&saleId=${item.saleId}`}>
                          Sale ending {item.saleId.slice(-6)} ·{' '}
                          {formatCents(BigInt(item.cashAmountCents))}
                        </Link>
                        <span>{item.escalationCode.replaceAll('_', ' ')}</span>
                      </li>
                    ))}
                </ul>
              ) : (
                <p role="status">No requests are waiting for a decision.</p>
              )}
              <Link className="owner-refund-text-link" to="/owner/refunds?view=exceptions">
                Review exceptions
              </Link>
            </section>
            <section>
              <h3>Recent refunds</h3>
              {activityLoading ? (
                <p role="status">Loading recent refund activity…</p>
              ) : activityError ? (
                <p role="alert">{activityError}</p>
              ) : activity?.items.some(isRefundActivity) ? (
                <ul className="owner-refund-compact-list">
                  {activity.items
                    .filter(isRefundActivity)
                    .slice(0, 4)
                    .map((item) => (
                      <li key={item.eventId}>
                        <span>{refundActivityLabel(item.eventType, item.summaryCode)}</span>
                        <time dateTime={item.serverTime}>
                          {new Date(item.serverTime).toLocaleString()}
                        </time>
                      </li>
                    ))}
                </ul>
              ) : (
                <p role="status">No refund activity has been recorded for this shop.</p>
              )}
              <Link className="owner-refund-text-link" to="/owner/refunds?view=activity">
                View refund activity
              </Link>
            </section>
          </div>
          {policyLoading ? (
            <p role="status">Checking the current refund policy…</p>
          ) : policyError ? (
            <p role="alert">
              {policyError}
              <button
                type="button"
                className="owner-refund-inline-button"
                onClick={() => void refresh()}
              >
                Retry
              </button>
            </p>
          ) : policyData?.available ? (
            <p className="owner-refund-policy-summary">
              Workers may refund up to {formatCents(BigInt(policyData.workerPerRefundCents))} per
              transaction, within the shop’s daily authority of{' '}
              {formatCents(BigInt(policyData.shopDailyCents))}. Policy changes affect new requests
              only. <Link to="/owner/refunds?view=policy">Manage policy</Link>
            </p>
          ) : (
            <p role="status" className="owner-refund-policy-summary">
              No refund policy is active. Workers cannot process refunds until an Owner sets one.{' '}
              <Link to="/owner/refunds?view=policy">Set up policy</Link>
            </p>
          )}
        </>
      )}
      {view === 'policy' && (
        <>
          <h2>Shop refund policy</h2>
          {policyLoading ? (
            <p role="status">Loading refund policy…</p>
          ) : policyError ? (
            <p role="alert">{policyError}</p>
          ) : (
            policy && (
              <>
                <p>
                  {policy.version === null
                    ? 'No refund policy is configured. Save conservative limits before delegating refunds.'
                    : `Version ${policy.version} effective now. Changes apply prospectively to new requests.`}
                </p>
                <form
                  onSubmit={(event) => void savePolicy(event)}
                  className="owner-refund-policy-form"
                >
                  <label>
                    Voluntary return review window (days)
                    <input
                      type="number"
                      min="0"
                      max="3650"
                      value={policy.returnWindowDays}
                      onChange={(event) =>
                        setPolicy({ ...policy, returnWindowDays: event.target.value })
                      }
                    />
                  </label>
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
                      onChange={(event) => setPolicy({ ...policy, shopDaily: event.target.value })}
                    />
                  </label>
                  <fieldset className="owner-refund-policy-checks">
                    <legend>Reasons Workers may handle without Owner review</legend>
                    <span className="owner-refund-policy-options">
                      {[
                        ...new Set([
                          ...Object.keys(refundReasonLabels),
                          ...listValue(policy.allowedReasons),
                        ]),
                      ].map((code) => (
                        <label key={`allowed-${code}`}>
                          <input
                            type="checkbox"
                            checked={listValue(policy.allowedReasons).includes(code)}
                            onChange={(event) =>
                              setPolicy({
                                ...policy,
                                allowedReasons: togglePolicyCode(
                                  policy.allowedReasons,
                                  code,
                                  event.target.checked,
                                ),
                              })
                            }
                          />
                          {refundPolicyLabel(code, refundReasonLabels)}
                        </label>
                      ))}
                    </span>
                  </fieldset>
                  <fieldset className="owner-refund-policy-checks">
                    <legend>Returned item conditions Workers can record</legend>
                    <span className="owner-refund-policy-options">
                      {[
                        ...new Set([
                          ...Object.keys(refundConditionLabels),
                          ...listValue(policy.allowedConditions),
                        ]),
                      ].map((code) => (
                        <label key={`condition-${code}`}>
                          <input
                            type="checkbox"
                            checked={listValue(policy.allowedConditions).includes(code)}
                            onChange={(event) =>
                              setPolicy({
                                ...policy,
                                allowedConditions: togglePolicyCode(
                                  policy.allowedConditions,
                                  code,
                                  event.target.checked,
                                ),
                              })
                            }
                          />
                          {refundPolicyLabel(code, refundConditionLabels)}
                        </label>
                      ))}
                    </span>
                  </fieldset>
                  <fieldset className="owner-refund-policy-checks">
                    <legend>Reasons that should go to you for review</legend>
                    <span className="owner-refund-policy-options">
                      {[
                        ...new Set([
                          ...Object.keys(refundReasonLabels),
                          ...listValue(policy.ownerApprovalReasons),
                        ]),
                      ].map((code) => (
                        <label key={`review-${code}`}>
                          <input
                            type="checkbox"
                            checked={listValue(policy.ownerApprovalReasons).includes(code)}
                            onChange={(event) =>
                              setPolicy({
                                ...policy,
                                ownerApprovalReasons: togglePolicyCode(
                                  policy.ownerApprovalReasons,
                                  code,
                                  event.target.checked,
                                ),
                              })
                            }
                          />
                          {refundPolicyLabel(code, refundReasonLabels)}
                        </label>
                      ))}
                    </span>
                  </fieldset>
                  <fieldset className="owner-refund-policy-checks">
                    <legend>Reasons that must be declined</legend>
                    <span className="owner-refund-policy-options">
                      {[
                        ...new Set([
                          ...Object.keys(refundReasonLabels),
                          ...listValue(policy.blockedReasons),
                        ]),
                      ].map((code) => (
                        <label key={`blocked-${code}`}>
                          <input
                            type="checkbox"
                            checked={listValue(policy.blockedReasons).includes(code)}
                            onChange={(event) =>
                              setPolicy({
                                ...policy,
                                blockedReasons: togglePolicyCode(
                                  policy.blockedReasons,
                                  code,
                                  event.target.checked,
                                ),
                              })
                            }
                          />
                          {refundPolicyLabel(code, refundReasonLabels)}
                        </label>
                      ))}
                    </span>
                  </fieldset>
                  <label>
                    Repeat-refund review threshold
                    <input
                      type="number"
                      min="1"
                      max="20"
                      value={policy.repeatRefundThreshold}
                      onChange={(event) =>
                        setPolicy({ ...policy, repeatRefundThreshold: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={policy.requireReturn}
                      onChange={(event) =>
                        setPolicy({ ...policy, requireReturn: event.target.checked })
                      }
                    />{' '}
                    Require a returned item for physical product refunds
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={policy.allowCardFundedCash}
                      onChange={(event) =>
                        setPolicy({ ...policy, allowCardFundedCash: event.target.checked })
                      }
                    />{' '}
                    Permit cash reimbursement for card-funded sales when external rules allow
                  </label>
                  {policy.allowCardFundedCash && (
                    <label>
                      <input
                        type="checkbox"
                        checked={cardRulesConfirmed}
                        onChange={(event) => setCardRulesConfirmed(event.target.checked)}
                      />{' '}
                      I have checked the applicable consumer and card-acquirer rules and confirm
                      this cash reimbursement is permitted for this shop
                    </label>
                  )}
                  <button type="submit" disabled={saving}>
                    {policy.version === null ? 'Save shop policy' : 'Save new policy version'}
                  </button>
                </form>
                <p>
                  Legal consumer remedies are assessed separately. A voluntary return window does
                  not determine statutory entitlement. Card-rule confirmation is recorded by the
                  server and cannot be supplied by a Worker.
                </p>
                {policy.history.length > 0 && (
                  <details>
                    <summary>Policy change history</summary>
                    <ol>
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
                          <li key={`${row.version ?? 'change'}-${row.recordedAt ?? index}`}>
                            <strong>{refundChangeKindLabel(row.kind)}</strong> ·{' '}
                            {row.subjectUserId
                              ? (worker?.workerDisplayName ?? 'Worker on prior account')
                              : 'Shop policy'}
                            {' · changed by an authorized Owner · '}
                            {row.recordedAt
                              ? new Date(row.recordedAt).toLocaleString()
                              : 'time unavailable'}
                            <p>{refundChangeSummary(row.snapshot ?? {}, before?.snapshot)}</p>
                          </li>
                        );
                      })}
                    </ol>
                  </details>
                )}
                <form
                  onSubmit={(event) => void saveWorkerAuthority(event)}
                  className="owner-refund-delegation-form"
                >
                  <h3>Worker delegation</h3>
                  <label>
                    Choose a Worker
                    <select
                      value={workerId}
                      onChange={(event) => setWorkerId(event.target.value)}
                      required
                    >
                      <option value="">Select a current Worker</option>
                      {(policyData?.available ? policyData.workers : []).map((worker) => (
                        <option key={worker.workerUserId} value={worker.workerUserId}>
                          {worker.workerDisplayName ?? `Worker ${worker.workerUserId.slice(-4)}`}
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
                  <button type="submit" disabled={saving}>
                    Save Worker authority
                  </button>
                </form>
                {policyData?.available && policyData.workers.length > 0 && (
                  <div className="owner-table-scroll">
                    <table>
                      <caption>Current Worker refund authority</caption>
                      <thead>
                        <tr>
                          <th scope="col">Worker</th>
                          <th scope="col">Per refund</th>
                          <th scope="col">Per day</th>
                          <th scope="col">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {policyData.workers.map((worker) => (
                          <tr key={worker.workerUserId}>
                            <th scope="row">
                              {worker.workerDisplayName ??
                                `Worker ${worker.workerUserId.slice(-4)}`}
                            </th>
                            <td>{formatCents(BigInt(worker.perRefundCents))}</td>
                            <td>{formatCents(BigInt(worker.dailyCents))}</td>
                            <td>{worker.enabled ? 'Active' : 'Not delegated'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )
          )}
          {panelMessage && <p role="status">{panelMessage}</p>}
        </>
      )}
      {view === 'exceptions' && (
        <>
          <h2>Owner exception review</h2>
          {queueLoading ? (
            <p role="status">Loading refund exceptions…</p>
          ) : queueError ? (
            <p role="alert">
              {queueError}
              <button type="button" onClick={() => void refresh()}>
                Retry
              </button>
            </p>
          ) : requests.length === 0 ? (
            <p role="status">No refund exceptions to review.</p>
          ) : (
            <ul className="owner-refund-approval-list">
              {requests.map((request) => (
                <li key={request.requestId}>
                  <h3>
                    {request.state === 'approved'
                      ? 'Approved — awaiting Worker resubmission'
                      : request.state === 'expired'
                        ? 'Approval expired'
                        : request.state === 'declined'
                          ? 'Request declined'
                          : request.state === 'used'
                            ? 'Request completed through authorization'
                            : 'Owner review needed'}
                  </h3>
                  <dl>
                    <dt>Original sale</dt>
                    <dd>
                      <Link to={`/owner/reports/sale/${request.saleId}`}>{request.saleId}</Link>
                    </dd>
                    <dt>Worker account reference</dt>
                    <dd>
                      {request.workerDisplayName ?? `Worker ${request.workerUserId.slice(-4)}`}
                    </dd>
                    <dt>Requested cash</dt>
                    <dd>{formatCents(BigInt(request.cashAmountCents))}</dd>
                    <dt>Policy version and date</dt>
                    <dd>
                      {request.policyVersion} · {request.businessDate}
                    </dd>
                    <dt>Approval deadline</dt>
                    <dd>
                      <time dateTime={request.expiresAt}>
                        {new Date(request.expiresAt).toLocaleString()}
                      </time>
                    </dd>
                    <dt>Why Owner review is required</dt>
                    <dd>{request.escalationCode.replaceAll('_', ' ')}</dd>
                    <dt>Requested items and quantities</dt>
                    <dd>
                      {refundRequestItems(request).length ? (
                        <ul>
                          {refundRequestItems(request).map((item, index) => (
                            <li key={`${request.requestId}:${index}`}>{item}</li>
                          ))}
                        </ul>
                      ) : (
                        'See the original sale details.'
                      )}
                    </dd>
                    <dt>Reason</dt>
                    <dd>
                      {typeof request.payload.reasonCode === 'string'
                        ? request.payload.reasonCode.replaceAll('_', ' ')
                        : 'Not provided'}
                    </dd>
                    <dt>Original sale tender being reversed</dt>
                    <dd>{refundRequestTender(request.payload)}</dd>
                    <dt>Return condition and item names</dt>
                    <dd>
                      Check the linked original sale and requested item details before deciding.
                      This review does not confirm cash handover.
                    </dd>
                  </dl>
                  {request.state === 'pending' && (
                    <div>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void decide(request.requestId, 'approved')}
                      >
                        Approve eligible exception
                      </button>{' '}
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void decide(request.requestId, 'declined')}
                      >
                        Decline request
                      </button>
                    </div>
                  )}
                  {request.state === 'approved' && (
                    <p role="status">
                      Approval does not create a refund authorization or prove cash payout. The
                      Worker must submit the same request again for canonical revalidation.
                    </p>
                  )}
                  {request.state === 'expired' && (
                    <p role="status">
                      This request expired before it became a refund authorization. Its reserved
                      Worker and till cash allowance has been released. A new request is required.
                    </p>
                  )}
                  {request.state === 'declined' && request.decisionNote && (
                    <p>Owner’s note: {request.decisionNote}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
          <h2>Authorized refunds awaiting payout or resolution</h2>
          {taskLoading ? (
            <p role="status">Checking authorized refund steps…</p>
          ) : taskError ? (
            <p role="alert">
              {taskError}
              <button type="button" onClick={() => void refresh()}>
                Retry
              </button>
            </p>
          ) : tasks.length === 0 ? (
            <p role="status">No authorized refund payout steps are awaiting resolution.</p>
          ) : (
            <ul className="owner-refund-approval-list">
              {tasks.map((task) => (
                <li key={`${task.authorizationId}:${task.method}`}>
                  <h3>
                    {task.method === 'cash'
                      ? 'Shop-cash refund'
                      : 'Legacy card refund needs Owner review'}
                  </h3>
                  <p>
                    {task.state === 'authorized'
                      ? 'Authorized; no payout has been reported'
                      : task.attemptOutcome === 'unresolved'
                        ? 'Outcome uncertain or unresolved'
                        : 'Attempt reported not executed'}
                  </p>
                  <p>
                    Sale {task.saleId} · {formatCents(BigInt(task.amountToExecuteCents))} ·
                    initiated by {task.authorizedRole === 'worker' ? 'Worker' : 'Owner'}
                  </p>
                  {task.method === 'cash' ? (
                    <p>
                      Cash must be physically handed over by an authorized Worker. The system
                      records the Worker’s reported result; it does not independently verify
                      handover.
                    </p>
                  ) : (
                    <p role="alert">
                      New refunds are cash-only. Do not initiate a card or digital payout for this
                      older authorization; resolve it with the Owner using the original
                      authorization history.
                    </p>
                  )}
                  <Link to={`/owner/refunds?saleId=${task.saleId}`}>
                    Review this sale and refund
                  </Link>
                </li>
              ))}
            </ul>
          )}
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
        previous ? { ...older, items: [...previous.items, ...older.items] } : older,
      );
    } catch (error) {
      if (requestId === requestSequence.current)
        setActivityError(refundReaderMessage(error, 'activity'));
    } finally {
      if (requestId === requestSequence.current) setActivityLoading(false);
    }
  }
}

function refundActivityLabel(eventType: string, summaryCode: string): string {
  const labels: Record<string, string> = {
    'sale.refund.completed': 'Refund completed',
    'sale.refund.authorized': 'Refund authorized',
    'sale.refund.attempt_started': 'Cash handover started',
    'sale.refund.attempt_reported': 'Cash outcome reported',
    'sale.refund.cancelled': 'Refund authorization cancelled',
  };
  return labels[eventType] ?? summaryCode.replaceAll('_', ' ');
}

function refundRequestStateLabel(state: OwnerRefundApprovalRequest['state']): string {
  switch (state) {
    case 'pending':
      return 'Waiting for Owner decision';
    case 'approved':
      return 'Approved for Worker resubmission';
    case 'declined':
      return 'Declined';
    case 'expired':
      return 'Expired';
    case 'used':
      return 'Used by final authorization';
  }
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
  activity: Awaited<ReturnType<typeof ownerDashboardReads.activityFeedV2>> | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onLoadOlder: () => void;
  requests: readonly OwnerRefundApprovalRequest[];
  requestsLoading: boolean;
  requestsError: string | null;
}) {
  const refundItems = activity?.items.filter(isRefundActivity) ?? [];
  return (
    <section aria-labelledby="refund-activity-heading" className="owner-refund-activity">
      <div className="owner-refund-panel-heading">
        <div>
          <p className="owner-refund-eyebrow">AUDIT TRAIL</p>
          <h2 id="refund-activity-heading">Refund activity</h2>
        </div>
        <button type="button" className="owner-refund-secondary-button" onClick={onRetry}>
          Refresh
        </button>
      </div>
      <p>
        Events come from the shop activity reader. A cash outcome is reported by the Worker; it is
        not an independent physical till check.
      </p>
      <section aria-labelledby="refund-request-history-heading">
        <h3 id="refund-request-history-heading">Owner approval requests</h3>
        {requestsLoading ? (
          <p role="status">Loading refund request history…</p>
        ) : requestsError ? (
          <p role="alert">
            {requestsError}
            <button type="button" className="owner-refund-inline-button" onClick={onRetry}>
              Retry
            </button>
          </p>
        ) : requests.length ? (
          <ul className="owner-refund-compact-list">
            {requests.map((request) => (
              <li key={request.requestId}>
                <span>
                  {refundRequestStateLabel(request.state)} ·{' '}
                  {request.workerDisplayName ?? `Worker ${request.workerUserId.slice(-4)}`} ·{' '}
                  {formatCents(BigInt(request.cashAmountCents))}
                </span>
                <time dateTime={request.createdAt}>
                  {new Date(request.createdAt).toLocaleString()}
                </time>
                <Link to={`/owner/reports/sale/${request.saleId}`}>Open sale</Link>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">No Owner approval requests have been recorded.</p>
        )}
      </section>
      {loading ? (
        <p role="status">Loading refund activity…</p>
      ) : error ? (
        <p role="alert">
          {error}
          <button type="button" className="owner-refund-inline-button" onClick={onRetry}>
            Retry
          </button>
        </p>
      ) : refundItems.length ? (
        <>
          {activity?.quality === 'PARTIAL' && (
            <p role="status">
              Some shop activity is not available in this feed. Approval requests above use their
              separate current request reader.
            </p>
          )}
          <div className="owner-table-scroll">
            <table>
              <caption>Refund events recorded for this shop</caption>
              <thead>
                <tr>
                  <th scope="col">Event</th>
                  <th scope="col">Time</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Recorded state</th>
                  <th scope="col">Sale</th>
                </tr>
              </thead>
              <tbody>
                {refundItems.map((item) => (
                  <tr key={item.eventId}>
                    <th scope="row">{refundActivityLabel(item.eventType, item.summaryCode)}</th>
                    <td>
                      <time dateTime={item.serverTime}>
                        {new Date(item.serverTime).toLocaleString()}
                      </time>
                    </td>
                    <td>
                      {item.actorRole === 'worker'
                        ? 'Worker'
                        : item.actorRole === 'owner'
                          ? 'Owner'
                          : 'System'}
                    </td>
                    <td>{item.effectStatus.replaceAll('_', ' ').toLowerCase()}</td>
                    <td>
                      {item.canonicalRef.kind === 'sale' ? (
                        <Link to={`/owner/reports/sale/${item.canonicalRef.id}`}>Open sale</Link>
                      ) : item.detailRoute.startsWith('/owner/reports/sale/') ? (
                        <Link to={item.detailRoute}>Open sale</Link>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {activity?.hasMore && (
            <button
              type="button"
              className="owner-refund-secondary-button"
              onClick={onLoadOlder}
              disabled={loading}
            >
              {loading ? 'Loading…' : 'Load older activity'}
            </button>
          )}
        </>
      ) : activity?.hasMore ? (
        <>
          <p role="status">
            No refunds appear in this activity page. Load older activity to continue searching.
          </p>
          <button
            type="button"
            className="owner-refund-secondary-button"
            onClick={onLoadOlder}
            disabled={loading}
          >
            {loading ? 'Loading…' : 'Load older activity'}
          </button>
        </>
      ) : (
        <p role="status">No refund events have been recorded for this shop.</p>
      )}
    </section>
  );
}
