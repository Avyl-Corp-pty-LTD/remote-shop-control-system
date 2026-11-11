import { useMemo, useRef, useState } from 'react';
import { formatCents } from '@avyl/domain';
import { Link } from 'react-router-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';
import {
  createRecordContext,
  submitEmergency,
  type InventorySubmitResult,
  type StockProductRow,
} from '../../features/inventory/inventory-client';
import {
  EMERGENCY_REASONS,
  reviewEmergency,
  tillCashStatement,
  type EmergencyLineInput,
  type EmergencyReason,
  type PaymentSource,
} from '../../features/inventory/inventory-domain';

type Props = {
  readonly shopId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly membershipId: string;
  readonly shopSessionId: string | null;
  readonly sessionActive: boolean;
  readonly canSync: boolean;
  readonly client: SupabaseClient<Database>;
  readonly db: ShopLocalDatabase;
  readonly products: readonly StockProductRow[];
  readonly onValuationChange?: () => Promise<void>;
};

type DraftIdentity = {
  readonly key: string;
  readonly attemptId: string;
  readonly purchaseId: string;
  readonly receiptId: string;
  readonly lineIds: Record<string, { purchaseLineId: string; receiptLineId: string }>;
};

export function OwnerEmergencyPurchasePanel(props: Props) {
  const [lines, setLines] = useState<EmergencyLineInput[]>([]);
  const [supplierName, setSupplierName] = useState('');
  const [reason, setReason] = useState<EmergencyReason | null>(null);
  const [paymentSource, setPaymentSource] = useState<PaymentSource>('till_cash');
  const [paymentText, setPaymentText] = useState('');
  const [suggestPaidAmount, setSuggestPaidAmount] = useState(false);
  const [confirmedSuggestion, setConfirmedSuggestion] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<InventorySubmitResult | null>(null);
  const draft = useRef<DraftIdentity | null>(null);
  const initialized = useMemo(
    () => props.products.filter((row) => row.isInitialized),
    [props.products],
  );
  const reviewLines = useMemo(
    () =>
      lines.map((line) => ({
        ...line,
        costText: suggestPaidAmount && lines.length === 1 ? paymentText : line.costText,
      })),
    [lines, paymentText, suggestPaidAmount],
  );
  const review = reviewEmergency({
    supplierName,
    reason,
    paymentSource,
    paymentText,
    lines: reviewLines,
  });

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
    setSuggestPaidAmount(false);
    setConfirmedSuggestion(false);
  }

  function updateLine(productId: string, patch: Partial<EmergencyLineInput>) {
    setLines(lines.map((line) => (line.productId === productId ? { ...line, ...patch } : line)));
    setConfirmedSuggestion(false);
  }

  async function recordPurchase() {
    if (!review.ok || !props.shopSessionId || !props.sessionActive || !props.canSync) return;
    if (suggestPaidAmount && review.lines.length === 1 && !confirmedSuggestion) return;
    const key = JSON.stringify(review);
    if (!draft.current || draft.current.key !== key) {
      const lineIds: DraftIdentity['lineIds'] = {};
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
    try {
      const outcome = await submitEmergency(
        createRecordContext({
          db: props.db,
          client: props.client,
          shopId: props.shopId,
          actorId: props.actorId,
          deviceId: props.deviceId,
          membershipId: props.membershipId,
          shopSessionId: props.shopSessionId,
        }),
        {
          attemptId: current.attemptId,
          purchaseId: current.purchaseId,
          receiptId: current.receiptId,
          review,
          lineIds: current.lineIds,
        },
      );
      setResult(outcome);
      if (outcome.kind === 'recorded') {
        void props.onValuationChange?.().catch(() => undefined);
        draft.current = null;
        setLines([]);
        setSupplierName('');
        setReason(null);
        setPaymentText('');
        setSuggestPaidAmount(false);
        setConfirmedSuggestion(false);
        setReviewing(false);
      }
    } catch (error) {
      setResult({
        kind: 'not_sent',
        message: error instanceof Error ? error.message : 'Emergency purchase was not recorded.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section aria-labelledby="owner-emergency-purchase-title" className="owner-procurement">
      <h3 id="owner-emergency-purchase-title">Emergency purchase</h3>
      <p>
        Record the stock receipt and its actual payment. If a line's acquisition cost is
        unavailable, keep it unknown; LUNA will not estimate a value for it.
      </p>
      {!props.sessionActive || !props.shopSessionId ? (
        <p role="alert">Open a current Owner session before recording an emergency purchase.</p>
      ) : null}
      {!props.canSync ? (
        <p role="alert">Emergency purchases need a connection to be recorded.</p>
      ) : null}
      {!reviewing ? (
        <fieldset disabled={submitting || !props.canSync || !props.sessionActive}>
          <legend>Emergency purchase details</legend>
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
                    onChange={(event) =>
                      updateLine(line.productId, { quantityText: event.target.value })
                    }
                  />
                </label>
                {lines.length === 1 ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={suggestPaidAmount}
                      onChange={(event) => {
                        setSuggestPaidAmount(event.target.checked);
                        setConfirmedSuggestion(false);
                      }}
                    />{' '}
                    Propose the amount paid as this line's total acquisition cost
                  </label>
                ) : null}
                {!suggestPaidAmount || lines.length !== 1 ? (
                  <label className="inventory-field">
                    Recorded line cost (cents, leave empty if unknown)
                    <input
                      inputMode="numeric"
                      value={line.costText}
                      onChange={(event) =>
                        updateLine(line.productId, { costText: event.target.value })
                      }
                    />
                  </label>
                ) : (
                  <p>The paid amount is only a proposal; confirm it during final review.</p>
                )}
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
              onChange={(event) => {
                setPaymentText(event.target.value);
                setConfirmedSuggestion(false);
              }}
            />
          </label>
          <button
            type="button"
            className="inventory-touch inventory-primary"
            onClick={() => setReviewing(true)}
          >
            Review emergency purchase
          </button>
        </fieldset>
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
              <p>{tillCashStatement(review, formatCents)}</p>
              <p>
                {review.costsKnown
                  ? 'All line costs are explicitly recorded.'
                  : 'Cost is unknown for at least one line; no amount is inferred.'}
              </p>
              {suggestPaidAmount && review.lines.length === 1 ? (
                <label>
                  <input
                    type="checkbox"
                    checked={confirmedSuggestion}
                    onChange={(event) => setConfirmedSuggestion(event.target.checked)}
                  />{' '}
                  I confirm the amount paid is also the total acquisition cost for this line.
                </label>
              ) : null}
              <button
                type="button"
                className="inventory-touch inventory-primary"
                disabled={
                  submitting ||
                  result?.kind === 'unresolved' ||
                  !props.canSync ||
                  !props.sessionActive ||
                  (suggestPaidAmount && review.lines.length === 1 && !confirmedSuggestion)
                }
                onClick={() => void recordPurchase()}
              >
                {submitting ? 'Recording…' : 'Record emergency purchase'}
              </button>
            </div>
          )}
          {result?.kind === 'unresolved' ? (
            <p role="alert" className="inventory-alert">
              Do not change or submit this purchase again. Resolve its existing attempt in Stock →
              Reconciliation.{' '}
              <Link to="/owner/stock?view=reconciliation">Open inventory recovery</Link>
            </p>
          ) : null}
          <button
            type="button"
            className="inventory-touch"
            disabled={result?.kind === 'unresolved'}
            onClick={() => setReviewing(false)}
          >
            Change details
          </button>
        </section>
      )}
      {result ? (
        <p role="status">
          {result.kind === 'recorded'
            ? 'Emergency purchase recorded by the server.'
            : result.kind === 'unresolved'
              ? 'Purchase result is still being confirmed. Do not enter it again.'
              : result.kind === 'not_sent'
                ? result.message
                : `Emergency purchase was not recorded (${result.code}).`}
        </p>
      ) : null}
    </section>
  );
}
