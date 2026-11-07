import { useCallback, useEffect, useMemo, useState } from 'react';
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
    <div className="owner-page">
      <Link to="/owner/sales">Back to Sales</Link>
      <h1>Refund control centre</h1>
      <p>
        Workers handle refunds within the current policy. Use this workspace to manage policy and
        review exceptions. Any payout recorded here is physical shop cash only; authorization is not
        proof of handover.
      </p>
      {account?.role === 'owner' && <OwnerRefundControlPanel shopId={account.shopId} />}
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
          Refund authorization, cancellation, and finalization require an online Owner and an active
          shop session.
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
            <section className="owner-refund-summary" aria-label="Existing refund authorization">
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
                    {line.sourceType} {line.sourceLineId} · {line.quantityThousandths} thousandths ·{' '}
                    {formatCents(BigInt(line.amountCents))}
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
                          {(Number(line.remainingEligibleQuantityThousandths) / 1000).toFixed(3)}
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
                            value={dispositions[line.sourceLineId] ?? line.returnDispositions[0]}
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
                Original sale tender is accounting evidence. The customer payout is physical till
                cash only. The server checks exact integer cents, original tender limits, credit
                debt-first treatment and reimbursement capacity.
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
                    Calculated refund: {formatCents(BigInt(preview.planPreview.refundAmountCents))}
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
                  candidate && void runAction('sale.refund.authorize', saleId, candidate.payload)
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
  decisionNote: string | null;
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

function OwnerRefundControlPanel({ shopId }: { shopId: string }) {
  const [policy, setPolicy] = useState<RefundPolicyForm | null>(null);
  const [requests, setRequests] = useState<RefundApprovalRequest[]>([]);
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

  const refresh = useCallback(async () => {
    const current = getSupabaseClient();
    if (current.kind !== 'ready') {
      setPolicyError('Connect to read Owner refund controls.');
      setQueueError('Connect to read pending exceptions.');
      setPolicyLoading(false);
      setQueueLoading(false);
      return;
    }
    setPolicyLoading(true);
    setQueueLoading(true);
    setTaskLoading(true);
    setPolicyError(null);
    setQueueError(null);
    setTaskError(null);
    const [policyResult, queueResult, taskResult] = await Promise.all([
      current.client.rpc('owner_refund_policy_v1', { p_shop_id: shopId }),
      current.client.rpc('owner_refund_approval_queue_v1', { p_shop_id: shopId }),
      ownerDashboardReads.refundTasks(current.client, shopId).then(
        (value) => ({ tasks: value.tasks, error: null as Error | null }),
        (error: unknown) => ({
          tasks: [] as readonly RefundExecutionTask[],
          error: error instanceof Error ? error : new Error('reader_failed'),
        }),
      ),
    ]);
    if (policyResult.error || !policyResult.data)
      setPolicyError('Refund policy and audit history could not be loaded.');
    else {
      const data = policyResult.data as {
        available?: boolean;
        code?: string;
        version?: number;
        returnWindowDays?: number;
        workerPerRefundCents?: string;
        workerDailyCents?: string;
        shopDailyCents?: string;
        allowedReasons?: unknown;
        allowedConditions?: unknown;
        requireReturn?: boolean;
        allowCardFundedCash?: boolean;
        ownerApprovalReasons?: unknown;
        blockedReasons?: unknown;
        repeatRefundThreshold?: number;
        history?: unknown[];
      };
      if (data.available) {
        setPolicy({
          returnWindowDays: String(data.returnWindowDays ?? 0),
          workerPerRefund: centsToInput(data.workerPerRefundCents),
          workerDaily: centsToInput(data.workerDailyCents),
          shopDaily: centsToInput(data.shopDailyCents),
          allowedReasons: listInput(data.allowedReasons),
          allowedConditions: listInput(data.allowedConditions),
          requireReturn: Boolean(data.requireReturn),
          allowCardFundedCash: Boolean(data.allowCardFundedCash),
          ownerApprovalReasons: listInput(data.ownerApprovalReasons),
          blockedReasons: listInput(data.blockedReasons),
          repeatRefundThreshold: String(data.repeatRefundThreshold ?? 2),
          version: data.version ?? null,
          history: Array.isArray(data.history) ? data.history : [],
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
    if (queueResult.error || !Array.isArray(queueResult.data))
      setQueueError('Pending exception requests could not be loaded.');
    else setRequests(queueResult.data as RefundApprovalRequest[]);
    if (taskResult.error) {
      setTaskError('Authorized refunds could not be checked. Refresh before taking action.');
      setTasks([]);
    } else setTasks(taskResult.tasks);
    setPolicyLoading(false);
    setQueueLoading(false);
    setTaskLoading(false);
  }, [shopId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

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
    <section className="owner-refund-control" aria-label="Refund policy and exception controls">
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
            <form onSubmit={(event) => void savePolicy(event)} className="owner-refund-policy-form">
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
                  onChange={(event) => setPolicy({ ...policy, workerDaily: event.target.value })}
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
              <label>
                Allowed reason codes, comma separated
                <input
                  value={policy.allowedReasons}
                  onChange={(event) => setPolicy({ ...policy, allowedReasons: event.target.value })}
                />
              </label>
              <label>
                Supported return conditions, comma separated
                <input
                  value={policy.allowedConditions}
                  onChange={(event) =>
                    setPolicy({ ...policy, allowedConditions: event.target.value })
                  }
                />
              </label>
              <label>
                Owner approval reasons, comma separated
                <input
                  value={policy.ownerApprovalReasons}
                  onChange={(event) =>
                    setPolicy({ ...policy, ownerApprovalReasons: event.target.value })
                  }
                />
              </label>
              <label>
                Reasons that block refunds, comma separated
                <input
                  value={policy.blockedReasons}
                  onChange={(event) => setPolicy({ ...policy, blockedReasons: event.target.value })}
                />
              </label>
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
                  I have checked the applicable consumer and card-acquirer rules and confirm this
                  cash reimbursement is permitted for this shop
                </label>
              )}
              <button type="submit" disabled={saving}>
                {policy.version === null ? 'Save shop policy' : 'Save new policy version'}
              </button>
            </form>
            <p>
              Legal consumer remedies are assessed separately. A voluntary return window does not
              determine statutory entitlement. Card-rule confirmation is recorded by the server and
              cannot be supplied by a Worker.
            </p>
            {policy.history.length > 0 && (
              <details>
                <summary>Policy change history</summary>
                <ol>
                  {policy.history.map((item, index) => {
                    const row = item as {
                      version?: number;
                      kind?: string;
                      actorUserId?: string;
                      recordedAt?: string;
                    };
                    return (
                      <li key={`${row.version ?? 'change'}-${row.recordedAt ?? index}`}>
                        Version {row.version ?? '—'} · {row.kind ?? 'change'} ·{' '}
                        {row.actorUserId ?? 'Owner'} · {row.recordedAt ?? 'time unavailable'}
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
                Active Worker user reference
                <input
                  value={workerId}
                  onChange={(event) => setWorkerId(event.target.value)}
                  required
                />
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
          </>
        )
      )}
      {panelMessage && <p role="status">{panelMessage}</p>}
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
        <p role="status">No pending, approved or expired refund exceptions.</p>
      ) : (
        <ul className="owner-refund-approval-list">
          {requests.map((request) => (
            <li key={request.requestId}>
              <h3>
                {request.state === 'approved'
                  ? 'Approved — awaiting Worker resubmission'
                  : request.state === 'expired'
                    ? 'Approval expired'
                    : 'Owner review needed'}
              </h3>
              <dl>
                <dt>Original sale</dt>
                <dd>
                  <Link to={`/owner/reports/sale/${request.saleId}`}>{request.saleId}</Link>
                </dd>
                <dt>Worker account reference</dt>
                <dd>{request.workerUserId}</dd>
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
                  Check the linked original sale and requested item details before deciding. This
                  review does not confirm cash handover.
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
                  Approval does not create a refund authorization or prove cash payout. The Worker
                  must submit the same request again for canonical revalidation.
                </p>
              )}
              {request.state === 'expired' && (
                <p role="status">
                  This request expired before it became a refund authorization. Its reserved Worker
                  and till cash allowance has been released. A new request is required.
                </p>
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
                Sale {task.saleId} · {formatCents(BigInt(task.amountToExecuteCents))} · initiated by{' '}
                {task.authorizedRole === 'worker' ? 'Worker' : 'Owner'}
              </p>
              {task.method === 'cash' ? (
                <p>
                  Cash must be physically handed over by an authorized Worker. The system records
                  the Worker’s reported result; it does not independently verify handover.
                </p>
              ) : (
                <p role="alert">
                  New refunds are cash-only. Do not initiate a card or digital payout for this older
                  authorization; resolve it with the Owner using the original authorization history.
                </p>
              )}
              <Link to={`/owner/refunds?saleId=${task.saleId}`}>Review this sale and refund</Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
