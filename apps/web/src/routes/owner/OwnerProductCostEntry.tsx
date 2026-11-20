import { useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';
import type { StockProductRow } from '../../features/inventory/inventory-client';
import {
  createRecordContext,
  submitOpeningCostDeclaration,
  type OpeningCostDeclarationInput,
} from '../../features/inventory/inventory-client';
import { formatThousandths } from '../../features/inventory/inventory-domain';
import { declarationCondition, type CostingSetupState } from './ownerCostingSetupState';
import { Money } from './OwnerMoney';
import { randsToCents } from './product-cost-amount';
import {
  EMPTY_COST_DRAFT,
  isCostDraftDirty,
  isCostDraftOutdated,
  type CostDraftContext,
  type ProductCostDraft,
} from './product-cost-draft';

/** Everything the Owner needs to save one opening cost declaration from a product's Details. */
export type ProductCostWriter = {
  readonly shopId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly membershipId: string;
  readonly shopSessionId: string | null;
  /**
   * True when setup can use a session without trading (a current open/active one, or none to open).
   * Used by the costing banner; saving itself does not depend on it.
   */
  readonly sessionActive: boolean;
  /**
   * Returns the current open or active session, or opens one that is not trading yet. Costs may be
   * saved before trading starts (migration 20261120100000); trading is never started here.
   */
  readonly ensureSession?: () => Promise<
    | { readonly ok: true; readonly sessionId: string }
    | { readonly ok: false; readonly message: string }
  >;
  readonly canSync: boolean;
  readonly client: SupabaseClient<Database>;
  readonly db: ShopLocalDatabase;
  readonly rows: readonly StockProductRow[];
  readonly setup: CostingSetupState;
  readonly onValuationChange?: () => Promise<void>;
  /** Shared with the Activate costing card so one unresolved write blocks every cost write. */
  readonly unresolved: boolean;
  readonly onUnresolvedChange: (value: boolean) => void;
};

/** Says why the server refused a cost, so the Owner is not sent to re-check a correct amount. */
function refusalText(code: string): string {
  switch (code) {
    case 'session_not_active':
      return 'The cost was not saved: the shop is not open for setup right now (for example it is closing). Your entry is kept.';
    case 'costing_already_active':
      return 'The cost was not saved: costing is already active, so opening costs are locked.';
    case 'declaration_revision_conflict':
      return 'The cost was not saved: a newer cost was saved for this product meanwhile. Use Refresh, check it, then save again. Your entry is kept.';
    case 'product_not_found':
      return 'The cost was not saved: this product is no longer available for costing. Use Refresh.';
    case 'connection':
      return 'The cost was not saved because LUNA could not be reached. Check the connection and try again. Your entry is kept.';
    default:
      return 'The cost was not saved. Check the amount and note, then try again.';
  }
}

function centsToRands(cents: string): string {
  const padded = cents.padStart(3, '0');
  return `${padded.slice(0, -2)}.${padded.slice(-2)}`;
}

/**
 * Opening cost for one product, entered from its Details row. It uses the same server writer and
 * revision rules as the Activate costing card: a declaration is a TOTAL for the whole quantity on
 * hand, a changed quantity makes it outdated, and unknown cost stays unknown.
 */
export function OwnerProductCostEntry({
  productId,
  writer,
  draft,
  onDraftChange,
}: {
  readonly productId: string;
  readonly writer: ProductCostWriter | null;
  /** When given, the unsaved entry is kept by the caller, so it survives this form closing. */
  readonly draft?: ProductCostDraft;
  readonly onDraftChange?: (draft: ProductCostDraft) => void;
}) {
  const [localDraft, setLocalDraft] = useState<ProductCostDraft>(EMPTY_COST_DRAFT);
  const stored = draft ?? localDraft;
  // Set below once the current quantity and saved revision are known; edits stamp the draft with it.
  let editContext: CostDraftContext | null = null;
  const writeDraft = (next: ProductCostDraft) => {
    if (onDraftChange) onDraftChange(next);
    else setLocalDraft(next);
  };
  const updateDraft = (patch: Partial<ProductCostDraft>) =>
    writeDraft({ ...stored, ...patch, context: stored.context ?? editContext });
  let current = stored;
  const setBasis = (value: 'known' | 'unknown') => updateDraft({ basis: value });
  const setRands = (value: string) => updateDraft({ rands: value });
  const setEvidence = (value: string) => updateDraft({ evidence: value });
  const clearDraft = () => {
    if (onDraftChange) onDraftChange(EMPTY_COST_DRAFT);
    else setLocalDraft(EMPTY_COST_DRAFT);
  };
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean; code?: string } | null>(
    null,
  );
  // A failed re-read after a confirmed write is reported beside the result, never instead of it.
  const [refreshFailed, setRefreshFailed] = useState(false);

  if (!writer) return null;
  const { unresolved, onUnresolvedChange: setUnresolved } = writer;
  const status = writer.setup.status;
  if (!status)
    return (
      <>
        {/* A confirmed save must stay visible even if the status re-read that followed it failed. */}
        {message ? (
          <div role={message.error ? 'alert' : 'status'} className="costing-message">
            <p className={message.error ? 'costing-inline-error' : undefined}>{message.text}</p>
          </div>
        ) : null}
        {refreshFailed ? (
          <p role="status" className="costing-inline-error" data-testid="refresh-failed">
            The result above is confirmed by the server. LUNA could not refresh this page
            afterwards, so the figures shown may be out of date. Use Refresh.
          </p>
        ) : null}
        <p className="costing-secondary" role="status">
          {writer.setup.loadState === 'loading'
            ? 'Checking costing status…'
            : 'Costing status is unavailable right now, so a cost cannot be entered here. Use Refresh.'}
        </p>
      </>
    );
  if (status.state === 'NOT_RELEASED')
    return (
      <p className="costing-secondary">
        Costing has not been released for this shop yet, so a cost cannot be entered here.
      </p>
    );
  if (status.state === 'ACTIVE')
    return (
      <>
        <p className="costing-secondary">
          Costing is active. Opening costs are locked; new stock takes its cost from purchase
          receipts.
        </p>
        {isCostDraftDirty(stored) ? (
          <p className="costing-cost-outdated" role="status">
            An opening cost you typed was not saved before costing became active, and it can no
            longer be saved.{' '}
            <button className="costing-text-button" onClick={clearDraft} type="button">
              Discard it
            </button>
          </p>
        ) : null}
      </>
    );
  const row = writer.rows.find((item) => item.productId === productId);
  if (!row || BigInt(row.expectedQuantityThousandths) <= 0n)
    return (
      <p className="costing-secondary">
        This product has no stock on hand, so there is no opening cost to enter.
      </p>
    );

  const latest = writer.setup.revisions
    .filter((item) => item.productId === productId)
    .reduce<
      (typeof writer.setup.revisions)[number] | undefined
    >((best, item) => (!best || item.revisionNumber > best.revisionNumber ? item : best), undefined);
  const condition = declarationCondition(row.expectedQuantityThousandths, latest);
  editContext = {
    quantityThousandths: row.expectedQuantityThousandths,
    revisionId: latest?.revisionId ?? null,
  };
  // An entry typed for another quantity or saved revision is never used as if it were current.
  const outdated = isCostDraftOutdated(stored, editContext);
  if (outdated) current = EMPTY_COST_DRAFT;
  const { basis, rands, evidence } = current;
  const loaded = writer.setup.declarationsState === 'loaded';
  const quantity = `${formatThousandths(row.expectedQuantityThousandths, row.unitMaxDecimals)} ${row.unitCode}`;
  const savedRands =
    latest?.basis === 'known' && latest.valueMinor !== null && condition !== 'stale'
      ? centsToRands(latest.valueMinor)
      : '';
  const shownBasis = basis ?? (condition === 'stale' ? 'known' : (latest?.basis ?? 'known'));
  const shownRands = rands ?? savedRands;
  const shownEvidence = evidence ?? (condition === 'stale' ? '' : (latest?.evidence ?? ''));
  const cents = shownBasis === 'known' ? randsToCents(shownRands) : null;
  const evidenceOk = shownEvidence.trim().length >= 1 && shownEvidence.length <= 500;
  const amountOk = shownBasis === 'unknown' || cents !== null;
  // Save is available as soon as the entry is valid. Anything that still prevents saving (no
  // connection, saved costs not readable yet, shop closing) is explained when it is pressed, and the
  // entry is kept.
  const canWrite = !busy && !unresolved;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (outdated || !canWrite || !amountOk || !evidenceOk || !writer || !row) return;
    if (!writer.canSync) {
      setMessage({
        text: 'Saving a cost needs an internet connection. Nothing was saved; your entry is kept.',
        error: true,
      });
      return;
    }
    if (!loaded) {
      setMessage({
        text: 'Saved costs have not been checked yet, so this cost cannot be saved right now. Use Refresh, then save again. Your entry is kept.',
        error: true,
      });
      return;
    }
    const declaration: OpeningCostDeclarationInput = {
      productId,
      expectedQuantityThousandths: row.expectedQuantityThousandths,
      basis: shownBasis,
      ...(shownBasis === 'known' && cents !== null ? { valueMinor: cents } : {}),
      evidence: shownEvidence.trim(),
      expectedRevisionId: latest?.revisionId ?? null,
    };
    setBusy(true);
    setMessage(null);
    setRefreshFailed(false);
    try {
      const session = writer.ensureSession
        ? await writer.ensureSession()
        : writer.shopSessionId
          ? ({ ok: true, sessionId: writer.shopSessionId } as const)
          : ({
              ok: false,
              message: 'The shop session could not be prepared. Nothing was saved.',
            } as const);
      if (!session.ok) {
        setMessage({ text: `${session.message} Your entry is kept.`, error: true });
        return;
      }
      const result = await submitOpeningCostDeclaration(
        createRecordContext({
          db: writer.db,
          client: writer.client,
          shopId: writer.shopId,
          actorId: writer.actorId,
          deviceId: writer.deviceId,
          membershipId: writer.membershipId,
          shopSessionId: session.sessionId,
        }),
        { attemptId: crypto.randomUUID(), declaration },
      );
      if (result.kind === 'recorded') {
        void writer.onValuationChange?.().catch(() => undefined);
        clearDraft();
        setMessage({
          text:
            result.code === 'declaration_saved_stale'
              ? 'Saved, but the quantity changed meanwhile. Refresh stock and enter the cost again.'
              : 'Cost saved.',
          error: false,
        });
      } else if (result.kind === 'unresolved') {
        setUnresolved(true);
        setMessage({
          text: 'The result is still being confirmed. Do not save again. Use Refresh to check the outcome.',
          error: false,
        });
      } else {
        const code =
          result.kind === 'rejected' ||
          result.kind === 'needs_attention' ||
          result.kind === 'not_recorded'
            ? result.code
            : 'connection';
        setMessage({
          text: refusalText(code),
          error: true,
          code,
        });
      }
      try {
        await writer.setup.reload();
      } catch {
        setRefreshFailed(true);
      }
    } catch (error) {
      setMessage({
        text: error instanceof Error ? error.message : 'The cost was not saved.',
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }

  const fieldId = `product-cost-${productId}`;
  const dirty = isCostDraftDirty(current);
  return (
    <form
      aria-labelledby={`${fieldId}-title`}
      className="costing-cost-entry"
      onSubmit={(event) => void save(event)}
    >
      <h4 id={`${fieldId}-title`}>Cost you paid</h4>
      <p className="costing-secondary costing-cost-status">
        {!loaded
          ? writer.setup.declarationsState === 'failed'
            ? 'Saved costs could not be checked, so a cost cannot be saved right now.'
            : 'Checking saved costs…'
          : condition === 'missing'
            ? `No cost entered yet for ${quantity} in stock.`
            : condition === 'stale'
              ? `Stock changed since the last cost was entered. Enter the total for the ${quantity} now in stock; the old figure is not carried over.`
              : latest?.basis === 'known'
                ? `Saved: ${quantity} cost a total of `
                : `Saved: cost of the ${quantity} in stock is unknown.`}
        {loaded && condition === 'current' && latest?.basis === 'known' ? (
          <Money cents={latest.valueMinor} />
        ) : null}
      </p>
      <p className="costing-cost-explain">
        Enter the <strong>total</strong> you paid for all {quantity} now in stock, not the price of
        one item. If you don’t know it, choose “No”: an unknown cost stays unknown and is never
        counted as R0.
      </p>
      {!writer.canSync ? (
        <p role="status" className="costing-secondary">
          You are offline. Saving a cost needs an internet connection.
        </p>
      ) : null}
      {outdated ? (
        <div className="costing-cost-outdated" role="alert">
          <p>
            <strong>Your unsaved entry was typed before this product changed.</strong> The stock on
            hand or the saved cost is different now, so it has not been saved and will not be used
            as it is.
          </p>
          <p className="costing-secondary">
            You entered:{' '}
            {stored.basis === 'unknown'
              ? 'cost unknown'
              : stored.rands
                ? `R${stored.rands} in total`
                : 'no amount'}
            {stored.evidence ? `, source “${stored.evidence}”` : ''}.
          </p>
          <div className="costing-cost-actions">
            <button
              className="inventory-touch"
              onClick={() => writeDraft({ ...stored, context: editContext })}
              type="button"
            >
              Use it for the {quantity} now in stock
            </button>
            <button className="costing-text-button" onClick={clearDraft} type="button">
              Discard it
            </button>
          </div>
        </div>
      ) : (
        <>
          <fieldset className="costing-cost-choice">
            <legend>Do you know the cost?</legend>
            <label>
              <input
                checked={shownBasis === 'known'}
                name={`${fieldId}-basis`}
                onChange={() => setBasis('known')}
                type="radio"
                value="known"
              />
              <span>Yes, I know what I paid</span>
            </label>
            <label>
              <input
                checked={shownBasis === 'unknown'}
                name={`${fieldId}-basis`}
                onChange={() => setBasis('unknown')}
                type="radio"
                value="unknown"
              />
              <span>No, the cost is unknown</span>
            </label>
          </fieldset>
          {shownBasis === 'known' ? (
            <label className="inventory-field costing-cost-amount" htmlFor={`${fieldId}-amount`}>
              Total paid for all {quantity}, in rand (R120 for the whole lot, not per item)
              <span className="costing-cost-amount-input">
                <span aria-hidden="true">R</span>
                <input
                  id={`${fieldId}-amount`}
                  inputMode="decimal"
                  placeholder="0.00"
                  value={shownRands}
                  onChange={(event) => setRands(event.target.value)}
                  aria-invalid={shownRands !== '' && cents === null}
                />
              </span>
            </label>
          ) : null}
          {shownBasis === 'known' && shownRands !== '' && cents === null ? (
            <p role="alert" className="costing-inline-error">
              Enter an amount in rand with at most two decimals, for example 120 or 120.50.
            </p>
          ) : null}
          <label className="inventory-field">
            Where does this figure come from? (for example “supplier invoice 1042”)
            <textarea
              maxLength={500}
              value={shownEvidence}
              onChange={(event) => setEvidence(event.target.value)}
            />
          </label>
          <div className="costing-cost-actions">
            <button
              type="submit"
              className="inventory-touch inventory-primary"
              disabled={!canWrite || !amountOk || !evidenceOk}
            >
              {busy ? 'Saving…' : 'Save cost'}
            </button>
            {dirty && !busy ? (
              <button className="costing-text-button" onClick={clearDraft} type="button">
                Discard changes
              </button>
            ) : null}
          </div>
        </>
      )}
      {message ? (
        <div role={message.error ? 'alert' : 'status'} className="costing-message">
          <p className={message.error ? 'costing-inline-error' : undefined}>{message.text}</p>
          {message.code ? (
            <details>
              <summary>Technical details</summary>
              <p>Reference: {message.code}</p>
            </details>
          ) : null}
        </div>
      ) : null}
      {refreshFailed ? (
        <p role="status" className="costing-inline-error" data-testid="refresh-failed">
          The result above is confirmed by the server. LUNA could not refresh this page afterwards,
          so the figures shown may be out of date. Use Refresh.
        </p>
      ) : null}
    </form>
  );
}
