import { useEffect, useRef, useState } from 'react';
import { formatCents } from '@avyl/domain';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { getSupabaseClient } from '../../data/remote/client';
import { useShopSession } from '../../features/sessions/useShopSession';
import {
  createRecordContext,
  loadStockProducts,
  NOT_SENT_MESSAGE,
  submitEmergency,
  UNRESOLVED_MESSAGE,
  type InventorySubmitResult,
  type StockProductRow,
} from '../../features/inventory/inventory-client';
import {
  EMERGENCY_REASONS,
  refusalCopy,
  reviewEmergency,
  tillCashStatement,
  type EmergencyLineInput,
  type EmergencyReason,
  type PaymentSource,
} from '../../features/inventory/inventory-domain';
import { useOnline } from '../../features/inventory/use-online';
import { WorkerShell } from './WorkerShell';

export default function WorkerEmergencyPage() {
  const { account } = useAccess();
  const sessionState = useShopSession({ includeClosed: false });
  const session = sessionState.session;
  const online = useOnline();
  const [products, setProducts] = useState<StockProductRow[] | null>(null);
  const [lines, setLines] = useState<EmergencyLineInput[]>([]);
  const [supplierName, setSupplierName] = useState('');
  const [reason, setReason] = useState<EmergencyReason | null>(null);
  const [paymentSource, setPaymentSource] = useState<PaymentSource>('till_cash');
  const [paymentText, setPaymentText] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<InventorySubmitResult | null>(null);
  const draft = useRef<{
    key: string;
    attemptId: string;
    purchaseId: string;
    receiptId: string;
    lineIds: Record<string, { purchaseLineId: string; receiptLineId: string }>;
  } | null>(null);

  useEffect(() => {
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready') return;
    loadStockProducts(state.client, account.shopId)
      .then(setProducts)
      .catch(() => setProducts([]));
  }, [account]);

  const review = reviewEmergency({ supplierName, reason, paymentSource, paymentText, lines });

  function addProduct(row: StockProductRow) {
    if (lines.some((line) => line.productId === row.productId)) return;
    setLines([
      ...lines,
      {
        productId: row.productId,
        productName: row.name,
        unitMaxDecimals: row.unitMaxDecimals,
        quantityText: '',
        costText: '',
      },
    ]);
  }

  function updateLine(productId: string, patch: Partial<EmergencyLineInput>) {
    setLines(lines.map((line) => (line.productId === productId ? { ...line, ...patch } : line)));
  }

  async function confirm() {
    if (!review.ok || !account || !session) return;
    const state = getSupabaseClient();
    if (state.kind !== 'ready') return setResult({ kind: 'not_sent', message: NOT_SENT_MESSAGE });
    const key = JSON.stringify(review);
    if (!draft.current || draft.current.key !== key) {
      const lineIds: Record<string, { purchaseLineId: string; receiptLineId: string }> = {};
      for (const line of review.lines)
        lineIds[line.productId] = {
          purchaseLineId: crypto.randomUUID(),
          receiptLineId: crypto.randomUUID(),
        };
      draft.current = {
        key,
        attemptId: crypto.randomUUID(),
        purchaseId: crypto.randomUUID(),
        receiptId: crypto.randomUUID(),
        lineIds,
      };
    }
    const current = draft.current;
    setSubmitting(true);
    setResult(null);
    const outcome = await submitEmergency(
      createRecordContext({
        db: localDatabase,
        client: state.client,
        shopId: account.shopId,
        actorId: account.userId,
        deviceId: account.deviceId,
        membershipId: account.membershipId,
        shopSessionId: session.id,
      }),
      {
        attemptId: current.attemptId,
        purchaseId: current.purchaseId,
        receiptId: current.receiptId,
        review,
        lineIds: current.lineIds,
      },
    );
    setSubmitting(false);
    setResult(outcome);
    if (outcome.kind === 'recorded') {
      draft.current = null;
      setLines([]);
      setSupplierName('');
      setReason(null);
      setPaymentText('');
      setReviewing(false);
    }
  }

  const initialized = (products ?? []).filter((row) => row.isInitialized);

  return (
    <WorkerShell
      shopName={account?.shopName ?? 'Your shop'}
      sessionLabel="Emergency purchase"
      connection={online ? 'online' : 'offline'}
    >
      <main className="inventory-page" aria-labelledby="emergency-title">
        <h1 id="emergency-title">Emergency purchase</h1>
        <p className="inventory-caption">
          For stock bought locally with no expected delivery. Not for Owner deliveries.
        </p>
        {!online ? (
          <p role="alert" className="inventory-alert">
            Emergency purchases need a connection. Nothing is saved while offline.
          </p>
        ) : null}
        {result?.kind === 'recorded' ? (
          <p role="status" className="inventory-success">
            Emergency purchase recorded.
          </p>
        ) : null}
        {result && result.kind !== 'recorded' ? (
          <p role="alert" className="inventory-alert">
            {result.kind === 'unresolved'
              ? UNRESOLVED_MESSAGE
              : result.kind === 'not_sent'
                ? result.message
                : refusalCopy(result.code)}
          </p>
        ) : null}

        {!reviewing ? (
          <form
            className="inventory-form"
            onSubmit={(event) => {
              event.preventDefault();
              setReviewing(true);
            }}
          >
            <label className="inventory-field">
              Supplier name
              <input
                value={supplierName}
                maxLength={120}
                onChange={(event) => setSupplierName(event.target.value)}
              />
            </label>
            <fieldset className="inventory-choice">
              <legend>Reason</legend>
              {EMERGENCY_REASONS.map((option) => (
                <button
                  key={option.code}
                  type="button"
                  className="inventory-touch"
                  aria-pressed={reason === option.code}
                  onClick={() => setReason(option.code)}
                >
                  {option.label}
                </button>
              ))}
            </fieldset>
            <fieldset>
              <legend>Products (initialized stock only)</legend>
              <div className="inventory-choice">
                {initialized.map((row) => (
                  <button
                    key={row.productId}
                    type="button"
                    className="inventory-touch"
                    onClick={() => addProduct(row)}
                  >
                    Add {row.name}
                  </button>
                ))}
              </div>
              {lines.map((line) => (
                <div key={line.productId} className="inventory-line">
                  <strong>{line.productName}</strong>
                  <label className="inventory-field">
                    Quantity
                    <input
                      inputMode="decimal"
                      value={line.quantityText}
                      onChange={(e) => updateLine(line.productId, { quantityText: e.target.value })}
                    />
                  </label>
                  <label className="inventory-field">
                    Recorded cost (cents, leave empty if unknown)
                    <input
                      inputMode="numeric"
                      value={line.costText}
                      onChange={(e) => updateLine(line.productId, { costText: e.target.value })}
                    />
                  </label>
                </div>
              ))}
            </fieldset>
            <fieldset className="inventory-choice">
              <legend>Payment</legend>
              <button
                type="button"
                className="inventory-touch"
                aria-pressed={paymentSource === 'till_cash'}
                onClick={() => setPaymentSource('till_cash')}
              >
                Till cash
              </button>
              <button
                type="button"
                className="inventory-touch"
                aria-pressed={paymentSource === 'non_till'}
                onClick={() => setPaymentSource('non_till')}
              >
                Not from till
              </button>
            </fieldset>
            <label className="inventory-field">
              Amount paid (cents)
              <input
                inputMode="numeric"
                value={paymentText}
                onChange={(e) => setPaymentText(e.target.value)}
              />
            </label>
            <button type="submit" className="inventory-touch inventory-primary">
              Review purchase
            </button>
          </form>
        ) : (
          <section aria-label="Review emergency purchase">
            {!review.ok ? (
              <ul role="alert" className="inventory-alert">
                {review.problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            ) : (
              <div className="inventory-review">
                <p>
                  <strong>{review.supplierName}</strong> · {review.lines.length} product
                  {review.lines.length === 1 ? '' : 's'}
                </p>
                <p>{tillCashStatement(review, (cents) => formatCents(cents))}</p>
                <p>
                  {review.costsKnown
                    ? 'All line costs recorded.'
                    : 'Some line costs are unknown. The stock is still recorded.'}
                </p>
                <button
                  type="button"
                  className="inventory-touch inventory-primary"
                  disabled={submitting || !online || !session}
                  onClick={confirm}
                >
                  {submitting ? 'Recording…' : 'Record emergency purchase'}
                </button>
              </div>
            )}
            <button type="button" className="inventory-touch" onClick={() => setReviewing(false)}>
              Change details
            </button>
          </section>
        )}
      </main>
    </WorkerShell>
  );
}
