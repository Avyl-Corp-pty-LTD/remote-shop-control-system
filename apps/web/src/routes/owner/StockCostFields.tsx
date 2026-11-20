import type { OpeningCostChoice, OpeningCostDraft } from './opening-stock-cost';
import { OPENING_EVIDENCE_MAX_LENGTH } from './opening-stock-cost';

/**
 * The one cost question LUNA asks whenever stock enters the shop (Add product, Receive stock): what did this stock
 * cost in total? Three explicit answers, no default, and the same words whether or not costing has been activated:
 * the Owner never needs to know about the accounting regime behind it.
 */
export function StockCostFields({
  idPrefix,
  quantityText,
  unitLabel,
  draft,
  error,
  disabled,
  allowKnown = true,
  onChange,
}: {
  readonly idPrefix: string;
  /** The quantity the cost covers, for the "total paid for all …" label. */
  readonly quantityText: string;
  readonly unitLabel: string;
  readonly draft: OpeningCostDraft;
  readonly error?: string | undefined;
  readonly disabled?: boolean | undefined;
  /** A Worker cannot state a cost; only "Cost unknown" is offered. */
  readonly allowKnown?: boolean | undefined;
  readonly onChange: (patch: Partial<OpeningCostDraft>) => void;
}) {
  const choiceId = `${idPrefix}-choice`;
  const errorId = `${idPrefix}-error`;
  return (
    <fieldset className="luna-stock-cost" disabled={disabled}>
      <legend>What did this stock cost?</legend>
      <label htmlFor={choiceId}>Cost of this stock</label>
      <select
        aria-describedby={error ? errorId : undefined}
        aria-invalid={error ? true : undefined}
        id={choiceId}
        onChange={(event) => onChange({ choice: event.target.value as OpeningCostChoice })}
        value={draft.choice}
      >
        <option value="">Choose…</option>
        {allowKnown ? <option value="known">I know the total I paid</option> : null}
        {allowKnown ? <option value="free">It was free (R0.00)</option> : null}
        <option value="unknown">Cost unknown</option>
      </select>
      {draft.choice === 'known' ? (
        <>
          <label htmlFor={`${idPrefix}-amount`}>
            Total paid for all {quantityText.trim()} {unitLabel} (R)
          </label>
          <input
            autoComplete="off"
            id={`${idPrefix}-amount`}
            inputMode="decimal"
            onChange={(event) => onChange({ amount: event.target.value })}
            placeholder="e.g. 250.00"
            value={draft.amount}
          />
        </>
      ) : null}
      {draft.choice === 'known' || draft.choice === 'free' ? (
        <>
          <label htmlFor={`${idPrefix}-evidence`}>
            {draft.choice === 'free' ? 'Why was it free?' : 'Where does this cost come from?'}
          </label>
          <input
            autoComplete="off"
            id={`${idPrefix}-evidence`}
            maxLength={OPENING_EVIDENCE_MAX_LENGTH}
            onChange={(event) => onChange({ evidence: event.target.value })}
            placeholder={
              draft.choice === 'free'
                ? 'e.g. free sample from the supplier'
                : 'e.g. supplier invoice 1042'
            }
            value={draft.evidence}
          />
        </>
      ) : null}
      {draft.choice === 'unknown' ? (
        <small>
          Profit on these units stays unavailable until their cost is known. You can add the cost
          later with Resolve unknown stock cost.
        </small>
      ) : null}
      {error ? (
        <span className="luna-opening-error" id={errorId} role="alert">
          {error}
        </span>
      ) : null}
    </fieldset>
  );
}
