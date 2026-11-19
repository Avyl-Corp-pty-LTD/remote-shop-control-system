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

/** Everything the Owner needs to save one opening cost declaration from a product's Details. */
export type ProductCostWriter = {
  readonly shopId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly membershipId: string;
  readonly shopSessionId: string | null;
  readonly sessionActive: boolean;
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
}: {
  readonly productId: string;
  readonly writer: ProductCostWriter | null;
}) {
  const [basis, setBasis] = useState<'known' | 'unknown' | null>(null);
  const [rands, setRands] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<string | null>(null);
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
      <p className="costing-secondary">
        Costing is active. Opening costs are locked; new stock takes its cost from purchase
        receipts.
      </p>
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
  const canWrite =
    !busy &&
    !unresolved &&
    loaded &&
    writer.canSync &&
    writer.sessionActive &&
    writer.shopSessionId !== null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canWrite || !amountOk || !evidenceOk || !writer || !row) return;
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
      const result = await submitOpeningCostDeclaration(
        createRecordContext({
          db: writer.db,
          client: writer.client,
          shopId: writer.shopId,
          actorId: writer.actorId,
          deviceId: writer.deviceId,
          membershipId: writer.membershipId,
          shopSessionId: writer.shopSessionId as string,
        }),
        { attemptId: crypto.randomUUID(), declaration },
      );
      if (result.kind === 'recorded') {
        void writer.onValuationChange?.().catch(() => undefined);
        setBasis(null);
        setRands(null);
        setEvidence(null);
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
        setMessage({
          text: 'The cost was not saved. Check the amount and note, then try again.',
          error: true,
          code:
            result.kind === 'rejected' ||
            result.kind === 'needs_attention' ||
            result.kind === 'not_recorded'
              ? result.code
              : 'connection',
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
  return (
    <form className="costing-cost-entry" onSubmit={(event) => void save(event)}>
      <h4>Cost you paid</h4>
      <p className="costing-secondary">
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
      {!writer.canSync || !writer.sessionActive ? (
        <p role="status" className="costing-secondary">
          Saving a cost needs a connection and an open shop session.
        </p>
      ) : null}
      <label className="inventory-field">
        Do you know the cost?
        <select
          value={shownBasis}
          onChange={(event) => setBasis(event.target.value as 'known' | 'unknown')}
        >
          <option value="known">Yes, I know what I paid</option>
          <option value="unknown">No, the cost is unknown</option>
        </select>
      </label>
      {shownBasis === 'known' ? (
        <label className="inventory-field" htmlFor={`${fieldId}-amount`}>
          Total paid for all {quantity}, in rand (R120 for the whole lot, not per item)
          <input
            id={`${fieldId}-amount`}
            inputMode="decimal"
            placeholder="0.00"
            value={shownRands}
            onChange={(event) => setRands(event.target.value)}
            aria-invalid={shownRands !== '' && cents === null}
          />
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
      <button
        type="submit"
        className="inventory-touch"
        disabled={!canWrite || !amountOk || !evidenceOk}
      >
        {busy ? 'Saving…' : 'Save cost'}
      </button>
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
