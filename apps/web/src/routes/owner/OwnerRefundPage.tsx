import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { formatCents, parseRandsToCents } from '@avyl/domain';
import { ownerSaleRefundPreviewV1Schema, type OwnerSaleRefundPreviewV1 } from '@avyl/sync-contracts';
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
  lines: Array<{ sourceType: 'sale_line' | 'replacement_line'; sourceLineId: string; reverseQuantityThousandths: string;
    returnDisposition: 'returned_sellable' | 'returned_damaged' | 'returned_expired' | 'not_returned' | 'digital' }>;
  tenderInstruction: { cashReversalCents: string; cardReversalCents: string; creditReversalCents: string };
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
    sale_revision_conflict: 'The sale changed since this review. Refresh the preview and review the plan again.',
    refund_authorization_open: 'An existing refund authorization reserves this sale. Review its attempts below.',
    refund_line_not_effective: 'One or more selected lines no longer have refundable quantity.',
    refund_line_invalid: 'The selected return disposition does not match the product type.',
    refund_line_amount_invalid: 'The selected quantity does not have a valid canonical refund amount.',
    refund_duplicate_source_line: 'Each original sale line can appear only once in the plan.',
    refund_tender_allocation_invalid: 'Tender amounts must equal the selected refund amount and stay within original tender limits.',
    credit_obligation_not_found: 'The original sale has no eligible credit obligation for this credit reversal.',
    debt_first_violation: 'Credit must first reduce the remaining obligation before any excess is reimbursed.',
    credit_reimbursement_invalid: 'Credit excess reimbursement exceeds the permitted cash or card amount.',
    stock_effect_ack_required: 'A sellable physical return requires stock restoration to be deferred to a count.',
    sale_financial_state_invalid: 'The original sale has an invalid tender balance. Ask an Owner administrator to review the source records.',
    invalid_payload: 'Some plan values are invalid. Review the fields and preview again.',
    amount_out_of_range: 'The amount exceeds the supported range.',
  };
  return messages[code] ?? `The canonical refund policy returned ${code}. Refresh the sale before continuing.`;
}

function operationMessage(action: OwnerRefundActionDraft['action'], result: OwnerRefundActionResult): string {
  if (result.kind === 'blocked' || result.kind === 'uncertain')
    return result.kind === 'uncertain'
      ? 'The server response is uncertain. Recover this same saved operation before starting another action.'
      : result.message;
  if (result.kind === 'rejected') return denialMessage(result.code);
  if (action === 'sale.refund.authorize') return 'Authorization accepted. This is not proof that money was paid out.';
  if (action === 'sale.refund.cancel') return 'Authorization cancelled by the server. No payout was recorded by this cancellation.';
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
  const [dispositions, setDispositions] = useState<Record<string, PlanPayload['lines'][number]['returnDisposition']>>({});
  const [cash, setCash] = useState('0.00');
  const [card, setCard] = useState('0.00');
  const [credit, setCredit] = useState('0.00');
  const [reimbCash, setReimbCash] = useState('0.00');
  const [reimbCard, setReimbCard] = useState('0.00');
  const [reasonCode, setReasonCode] = useState('customer_return');
  const [cancelReasonCode, setCancelReasonCode] = useState('owner_requested');
  const [stockAck, setStockAck] = useState<'none' | 'defer_to_count'>('none');
  const [candidate, setCandidate] = useState<{ payload: PlanPayload; signature: string } | null>(null);
  const [savedAction, setSavedAction] = useState<OwnerRefundActionDraft | null>(null);

  const currentPayload = useMemo((): PlanPayload | null => {
    if (!preview || !saleId || !Number.isSafeInteger(Number(preview.revision))) return null;
    try {
      const lines = preview.lines.flatMap((line) => {
        const qty = quantities[line.sourceLineId] ?? '';
        if (!qty || Number(qty) === 0) return [];
        return [{
          sourceType: line.sourceType,
          sourceLineId: line.sourceLineId,
          reverseQuantityThousandths: quantityThousandths(qty),
          returnDisposition: dispositions[line.sourceLineId] ?? (line.productKind === 'physical' ? 'not_returned' : 'digital'),
        }];
      });
      if (lines.length === 0) return null;
      return {
        saleId,
        expectedRevision: Number(preview.revision),
        lines,
        tenderInstruction: { cashReversalCents: centsInput(cash), cardReversalCents: centsInput(card), creditReversalCents: centsInput(credit) },
        reimbursementInstruction: { cashCents: centsInput(reimbCash), cardCents: centsInput(reimbCard) },
        stockEffectAck: stockAck,
        reasonCode: reasonCode.trim(),
      };
    } catch {
      return null;
    }
  }, [preview, saleId, quantities, dispositions, cash, card, credit, reimbCash, reimbCard, stockAck, reasonCode]);

  const refreshPreview = useCallback(async (targetSaleId: string, plan: unknown = null) => {
    if (!account || account.role !== 'owner') return;
    setLoading(true);
    setError(null);
    try {
      await rememberOwnerRefundSale(account, targetSaleId);
      const client = getSupabaseClient();
      if (client.kind !== 'ready') throw new Error('Connect to review or manage refunds.');
      const data = await ownerDashboardReads.saleRefundPreviewV1(client.client, account.shopId, targetSaleId, plan);
      const parsed = ownerSaleRefundPreviewV1Schema.parse(data);
      setPreview(parsed);
      if (!plan) {
        setQuantities({});
        setDispositions(Object.fromEntries(parsed.lines.map((line) => [line.sourceLineId,
          line.productKind === 'physical' ? 'not_returned' : 'digital'])) as typeof dispositions);
        setCandidate(null);
        const authorizationDraft = await reconcileOwnerRefundAuthorizationDraft({ account, saleId: targetSaleId, preview: parsed });
        const authorizationNeedsRecovery = authorizationDraft && ['ready', 'submitted', 'uncertain'].includes(authorizationDraft.state);
        if (authorizationNeedsRecovery) setSavedAction(authorizationDraft);
        else {
          const action = parsed.existingAuthorization ? 'sale.refund.cancel' : 'sale.refund.authorize';
          const targetId = parsed.existingAuthorization?.authorizationId ?? targetSaleId;
          setSavedAction(action === 'sale.refund.authorize' ? authorizationDraft
            : await readOwnerRefundAction({ account, action, targetId }));
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Refund information could not be loaded.');
      setPreview(null);
    } finally {
      setLoading(false);
    }
  }, [account]);

  useEffect(() => {
    const initial = searchParams.get('saleId');
    const timer = window.setTimeout(() => {
      void (async () => {
        const remembered = initial && /^[0-9a-f-]{36}$/iu.test(initial)
          ? initial : account?.role === 'owner' ? await readLastOwnerRefundSale(account) : null;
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
    if (!currentPayload) { setError('Choose a valid quantity and complete the plan fields before previewing.'); return; }
    setLoading(true);
    setError(null);
    try {
      const client = getSupabaseClient();
      if (client.kind !== 'ready' || !account) throw new Error('Connect to preview the plan.');
      const value = await ownerDashboardReads.saleRefundPreviewV1(client.client, account.shopId, saleId, currentPayload);
      const parsed = ownerSaleRefundPreviewV1Schema.parse(value);
      setPreview(parsed);
      setCandidate({ payload: currentPayload, signature: JSON.stringify(currentPayload) });
      setMessage(parsed.planPreview ? denialMessage(parsed.planPreview.denialReasonCode) : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The plan preview failed.');
      setCandidate(null);
    } finally { setLoading(false); }
  }

  async function runAction(action: OwnerRefundActionDraft['action'], targetId: string, payload: unknown) {
    if (!account || account.role !== 'owner' || !session || busy) return;
    setBusy(true); setError(null); setMessage(null);
    try {
      const draft = await prepareOwnerRefundAction({ account, startupState,
        session: { id: session.id, state: session.state, stale: sessionState.stale }, action, targetId, payload });
      setSavedAction(draft);
      const result = await submitOwnerRefundAction({ account, startupState,
        session: { id: session.id, state: session.state, stale: sessionState.stale }, draft });
      setMessage(operationMessage(action, result));
      const saved = await readOwnerRefundAction({ account, action, targetId });
      setSavedAction(saved);
      if (result.kind === 'accepted' || result.kind === 'rejected') await refreshPreview(saleId);
    } catch (cause) {
      setError(cause instanceof Error && cause.message === 'refund_recovery_exists'
        ? 'A saved operation has a different payload. Recover the original action first.'
        : cause instanceof Error && cause.message === 'refund_authorization_still_resolved'
          ? 'The prior authorization outcome is still current or unresolved. Refresh canonical state before authorizing again.'
        : 'Refund action could not be prepared safely. Refresh canonical state before retrying.');
    } finally { setBusy(false); }
  }

  async function recoverAction() {
    if (!account || !savedAction || !session || busy) return;
    setBusy(true); setError(null); setMessage(null);
    try {
      const result = await submitOwnerRefundAction({ account, startupState,
        session: { id: session.id, state: session.state, stale: sessionState.stale }, draft: savedAction });
      setMessage(operationMessage(savedAction.action, result));
      setSavedAction(await readOwnerRefundAction({ account, action: savedAction.action, targetId: savedAction.targetId }));
      if (result.kind === 'accepted' || result.kind === 'rejected') await refreshPreview(saleId);
    } catch { setError('Saved refund operation could not be recovered. Do not create another operation.'); }
    finally { setBusy(false); }
  }

  const existing = preview?.existingAuthorization ?? null;
  const currentSignature = currentPayload ? JSON.stringify(currentPayload) : null;
  const planUnchanged = Boolean(candidate && currentSignature === candidate.signature);
  const sessionOnline = Boolean(account?.role === 'owner' && startupState === 'ONLINE_READY' && session?.state === 'active' && !sessionState.stale);

  return (
    <div className="owner-page">
      <Link to="/owner/sales">Back to Sales</Link>
      <h1>Refund review</h1>
      <p>Review the original sale and the current server eligibility before authorizing. Authorization is not proof of payout.</p>
      <form onSubmit={loadSale} className="owner-refund-search">
        <label htmlFor="refund-sale-id">Original sale reference</label>
        <div><input id="refund-sale-id" value={saleInput} onChange={(event) => setSaleInput(event.target.value)} autoComplete="off" />
          <button type="submit" disabled={loading}>Find sale</button></div>
      </form>
      {!sessionOnline && <p role="status">Refund authorization, cancellation, and finalization require an online Owner and an active shop session.</p>}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {savedAction && ['submitted', 'uncertain'].includes(savedAction.state) && (
        <section aria-label="Saved refund operation recovery" className="owner-refund-action">
          <p>A saved refund operation may have reached AVYL. Recover its existing identity before starting another action.</p>
          <button type="button" disabled={!sessionOnline || busy} onClick={() => void recoverAction()}>Recover same operation</button>
        </section>
      )}
      {savedAction?.action === 'sale.refund.authorize' && savedAction.state === 'accepted' && !preview?.existingAuthorization && (
        <p role="status">A prior authorization was accepted. Its server state is not yet resolved in this preview, so a new authorization is blocked.</p>
      )}
      {loading && <p role="status">Checking current sale and refund eligibility…</p>}
      {preview && !loading && (
        <>
          <section className="owner-refund-summary" aria-label="Refund eligibility">
            <h2>{preview.saleReference ? `Sale ${preview.saleReference}` : 'Sale not found in this shop'}</h2>
            <dl>
              <dt>Sale revision</dt><dd>{preview.revision}</dd>
              <dt>Current plan eligibility</dt><dd>{preview.eligible ? 'Eligible for a new plan' : denialMessage(preview.denialReasonCode)}</dd>
              <dt>Maximum permitted refund</dt><dd>{formatCents(BigInt(preview.maximumRefundCents))}</dd>
              <dt>Potential after existing reservation is resolved</dt><dd>{formatCents(BigInt(preview.potentialAfterReservationReleaseCents))}</dd>
              <dt>Original tender capacities</dt><dd>Cash {formatCents(BigInt(preview.tenders.cashCents))} · Card {formatCents(BigInt(preview.tenders.cardCents))} · Credit {formatCents(BigInt(preview.tenders.creditCents))}</dd>
              <dt>Credit obligation</dt><dd>{preview.creditConstraints.obligationExists
                ? `${formatCents(BigInt(preview.creditConstraints.remainingAfterRefundReservationsCents))} available after existing refund reservations`
                : 'No credit obligation is linked to this sale'}</dd>
              <dt>Card reimbursement capacity</dt><dd>{formatCents(BigInt(preview.creditConstraints.cardReimbursementCapacityCents))}</dd>
            </dl>
          </section>
          {existing ? (
            <section className="owner-refund-summary" aria-label="Existing refund authorization">
              <h2>Existing authorization</h2>
              <p>Status: <strong>{existing.state}</strong> · {formatCents(BigInt(existing.refundAmountCents))} authorized. This is not a completed payout.</p>
              <p>Expires <time dateTime={existing.expiresAt}>{new Date(existing.expiresAt).toLocaleString()}</time>.</p>
              <h3>Reserved lines</h3>
              <ul>{existing.reservedLines.map((line) => <li key={line.sourceLineId}>{line.sourceType} {line.sourceLineId} · {line.quantityThousandths} thousandths · {formatCents(BigInt(line.amountCents))}</li>)}</ul>
              <h3>Refund legs and attempt outcomes</h3>
              <ul>{existing.legs.map((leg) => <li key={leg.method}>{leg.method}: {formatCents(BigInt(leg.amountCents))} authorized</li>)}</ul>
              {existing.attempts.length === 0 ? <p>No physical attempt has started.</p> : (
                <ul>{existing.attempts.map((attempt) => <li key={attempt.attemptId}>{attempt.method} attempt {attempt.attemptId}: {attempt.outcome}.</li>)}</ul>
              )}
              {existing.cancelPermitted ? (
                <div className="owner-refund-action"><label htmlFor="refund-cancel-reason">Cancellation reason code</label>
                  <input id="refund-cancel-reason" value={cancelReasonCode} onChange={(event) => setCancelReasonCode(event.target.value)} />
                  <button type="button" disabled={!sessionOnline || busy} onClick={() => void runAction('sale.refund.cancel', existing.authorizationId,
                    { authorizationId: existing.authorizationId, reasonCode: cancelReasonCode.trim() })}>Cancel authorization</button></div>
              ) : <p role="status">Cancellation is blocked because a payout attempt is unresolved or executed.</p>}
              {existing.finalizePermitted && (
                <button type="button" disabled={!sessionOnline || busy} onClick={() => void runAction('sale.refund.finalize', existing.authorizationId,
                  { authorizationId: existing.authorizationId })}>Finalize reported refund</button>
              )}
              {!existing.finalizePermitted && existing.state === 'executed' && <p role="status">Finalization is unavailable until each required leg has exactly one executed report and no unresolved attempt.</p>}
            </section>
          ) : (
            <section className="owner-refund-plan" aria-label="Proposed refund plan">
              <h2>Refundable items</h2>
              <div className="owner-table-scroll"><table><caption>Server-calculated refundable quantities and values</caption>
                <thead><tr><th scope="col">Product</th><th scope="col">Remaining quantity</th><th scope="col">Already refunded</th><th scope="col">Reserved</th><th scope="col">Maximum value</th><th scope="col">Select quantity</th><th scope="col">Return disposition</th></tr></thead>
                <tbody>{preview.lines.map((line) => <tr key={line.sourceLineId}>
                  <th scope="row">{line.productName} · {line.unitCode}</th>
                  <td>{(Number(line.remainingEligibleQuantityThousandths) / 1000).toFixed(3)}</td>
                  <td>{(Number(line.refundedQuantityThousandths) / 1000).toFixed(3)}</td>
                  <td>{(Number(line.reservedQuantityThousandths) / 1000).toFixed(3)}</td>
                  <td>{formatCents(BigInt(line.maximumRefundCents))}</td>
                  <td><input aria-label={`Quantity to refund: ${line.productName}`} inputMode="decimal" type="number" min="0" max={Number(line.remainingEligibleQuantityThousandths) / 1000} step="0.001" value={quantities[line.sourceLineId] ?? ''} onChange={(event) => { setQuantities((value) => ({ ...value, [line.sourceLineId]: event.target.value })); setCandidate(null); }} /></td>
                  <td><select aria-label={`Return disposition: ${line.productName}`} value={dispositions[line.sourceLineId] ?? line.returnDispositions[0]}
                    onChange={(event) => { setDispositions((value) => ({ ...value, [line.sourceLineId]: event.target.value as PlanPayload['lines'][number]['returnDisposition'] })); setCandidate(null); }}>
                    {line.returnDispositions.map((option) => <option key={option} value={option}>{option.replaceAll('_', ' ')}</option>)}
                  </select></td>
                </tr>)}</tbody>
              </table></div>
              <h3>Tender and reimbursement instruction</h3>
              <p>Enter amounts in rand. The server checks exact integer cents, original tender limits, credit debt-first treatment, and any permitted reimbursement.</p>
              <div className="owner-refund-money-grid">
                <label>Cash tender reversal (R)<input inputMode="decimal" value={cash} onChange={(e) => { setCash(e.target.value); setCandidate(null); }} /></label>
                <label>Card tender reversal (R)<input inputMode="decimal" value={card} onChange={(e) => { setCard(e.target.value); setCandidate(null); }} /></label>
                <label>Credit tender reversal (R)<input inputMode="decimal" value={credit} onChange={(e) => { setCredit(e.target.value); setCandidate(null); }} /></label>
                <label>Cash reimbursement (R)<input inputMode="decimal" value={reimbCash} onChange={(e) => { setReimbCash(e.target.value); setCandidate(null); }} /></label>
                <label>Card reimbursement (R)<input inputMode="decimal" value={reimbCard} onChange={(e) => { setReimbCard(e.target.value); setCandidate(null); }} /></label>
                <label>Reason code<input value={reasonCode} onChange={(e) => { setReasonCode(e.target.value); setCandidate(null); }} /></label>
                <label>Stock effect
                  <select value={stockAck} onChange={(e) => { setStockAck(e.target.value as typeof stockAck); setCandidate(null); }}>
                    <option value="none">No sellable stock restoration</option>
                    <option value="defer_to_count">Defer stock restoration to a count</option>
                  </select>
                </label>
              </div>
              <button type="button" disabled={loading || !sessionOnline || !currentPayload} onClick={() => void previewPlan()}>Preview exact refund plan</button>
              {preview.planPreview && <section aria-label="Refund plan preview">
                <h3>Final plan preview</h3>
                <p>Calculated refund: {formatCents(BigInt(preview.planPreview.refundAmountCents))}</p>
                <p>{denialMessage(preview.planPreview.denialReasonCode)}</p>
                <p>Authorization is a separate server operation. No payout is complete until physical attempts are reported and the canonical refund is finalized.</p>
              </section>}
              <button type="button" disabled={!sessionOnline || busy || !candidate || !planUnchanged || !preview.planPreview?.eligible
                || Boolean(savedAction?.action === 'sale.refund.authorize' && ['submitted', 'uncertain', 'accepted'].includes(savedAction.state))}
                onClick={() => candidate && void runAction('sale.refund.authorize', saleId, candidate.payload)}>
                Confirm refund authorization
              </button>
            </section>
          )}
          {preview.saleId && <p><Link to={`/owner/reports/sale/${preview.saleId}`}>Open original sale and completed refund history</Link></p>}
        </>
      )}
    </div>
  );
}
