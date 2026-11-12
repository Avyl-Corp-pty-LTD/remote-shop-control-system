import { useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';
import type { StockProductRow } from '../../features/inventory/inventory-client';
import {
  createRecordContext,
  submitCostingActivation,
  submitCostingCheckpointAttestation,
  submitOpeningCostDeclaration,
  type OpeningCostDeclarationInput,
} from '../../features/inventory/inventory-client';
import { formatThousandths } from '../../features/inventory/inventory-domain';
import { costingBlockers } from './ownerCostingCopy';
import {
  declarationCondition,
  latestRevisionByProduct,
  type CostingSetupState,
} from './ownerCostingSetupState';
import { Money } from './OwnerMoney';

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
  readonly rows: readonly StockProductRow[];
  readonly setup: CostingSetupState;
  readonly onValuationChange?: () => Promise<void>;
};

type Outcome = { readonly text: string; readonly code?: string };

function outcomeCode(result: { kind: string; code?: string }) {
  return result.kind === 'rejected' ||
    result.kind === 'needs_attention' ||
    result.kind === 'not_recorded'
    ? result.code
    : undefined;
}

export function OwnerCostSetup(props: Props) {
  const { status, revisions, reload } = props.setup;
  const [basis, setBasis] = useState<Record<string, 'known' | 'unknown'>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [deviceCount, setDeviceCount] = useState('1');
  const [checkpointEvidence, setCheckpointEvidence] = useState('');
  const [ownerConfirmed, setOwnerConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  // After an unresolved result the original request may still have reached the server, so no
  // new operation may be created until a fresh status read confirms what happened.
  const [unresolved, setUnresolved] = useState(false);
  const [message, setMessage] = useState<Outcome | null>(null);
  const currentRows = useMemo(
    () => props.rows.filter((row) => BigInt(row.expectedQuantityThousandths) > 0n),
    [props.rows],
  );
  const latestByProduct = useMemo(() => latestRevisionByProduct(revisions), [revisions]);
  const canWrite = !busy && !unresolved && props.canSync && props.sessionActive;
  // Declarations are read separately from status. Without a current read, a save could not name
  // the revision it replaces and the final review could not show what would be activated.
  const declarationsLoaded = props.setup.declarationsState === 'loaded';
  const canDeclare = canWrite && declarationsLoaded;

  function recordContext() {
    if (!props.shopSessionId) throw new Error('Open a current Owner session before continuing.');
    return createRecordContext({
      db: props.db,
      client: props.client,
      shopId: props.shopId,
      actorId: props.actorId,
      deviceId: props.deviceId,
      membershipId: props.membershipId,
      shopSessionId: props.shopSessionId,
    });
  }

  async function saveDeclaration(row: StockProductRow) {
    const latest = latestByProduct.get(row.productId);
    const rowBasis = basis[row.productId] ?? latest?.basis ?? 'unknown';
    const stale = declarationCondition(row.expectedQuantityThousandths, latest) === 'stale';
    const amount = values[row.productId] ?? (stale ? '' : (latest?.valueMinor ?? ''));
    const note = evidence[row.productId] ?? latest?.evidence ?? '';
    const declaration: OpeningCostDeclarationInput = {
      productId: row.productId,
      expectedQuantityThousandths: row.expectedQuantityThousandths,
      basis: rowBasis,
      ...(rowBasis === 'known' ? { valueMinor: amount } : {}),
      evidence: note,
      expectedRevisionId: latest?.revisionId ?? null,
    };
    setBusy(true);
    setMessage(null);
    try {
      const result = await submitOpeningCostDeclaration(recordContext(), {
        attemptId: crypto.randomUUID(),
        declaration,
      });
      if (result.kind === 'recorded') {
        void props.onValuationChange?.().catch(() => undefined);
        setMessage({
          text:
            result.code === 'declaration_saved_stale'
              ? `${row.name}: saved, but the quantity changed. Refresh stock and make a new declaration.`
              : `${row.name}: declaration revision saved.`,
        });
      } else
        setMessage(
          result.kind === 'unresolved'
            ? {
                text: 'The declaration result is still being confirmed. Do not submit it again. Use “Refresh cost setup” to check the outcome.',
              }
            : {
                text: `${row.name}: the declaration was not saved. Check the value and evidence, then try again.`,
                code: outcomeCode(result) ?? 'connection',
              },
        );
      if (result.kind === 'unresolved') setUnresolved(true);
      await reload();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Declaration was not saved.' });
    } finally {
      setBusy(false);
    }
  }

  async function attestCheckpoint() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await submitCostingCheckpointAttestation(recordContext(), {
        attemptId: crypto.randomUUID(),
        knownDeviceCount: Number(deviceCount),
        evidence: checkpointEvidence,
      });
      setMessage(
        result.kind === 'recorded'
          ? { text: 'Operational checkpoint recorded. LUNA cannot verify disconnected devices.' }
          : result.kind === 'unresolved'
            ? {
                text: 'Checkpoint result is still being confirmed. Check its status before retrying.',
              }
            : {
                text: 'The checkpoint was not recorded. Resolve the items listed above and try again.',
                code: outcomeCode(result) ?? 'connection',
              },
      );
      if (result.kind === 'unresolved') setUnresolved(true);
      await reload();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Checkpoint was not recorded.' });
    } finally {
      setBusy(false);
    }
  }

  async function activate() {
    if (!ownerConfirmed || status?.state !== 'READY' || !declarationsLoaded) return;
    setBusy(true);
    setMessage(null);
    try {
      const declarations = currentRows.map((row) => {
        const latest = latestByProduct.get(row.productId);
        if (!latest || declarationCondition(row.expectedQuantityThousandths, latest) !== 'current')
          throw new Error(`${row.name} needs a current declaration before activation.`);
        return {
          productId: row.productId,
          expectedQuantityThousandths: latest.declaredQuantityThousandths,
          basis: latest.basis,
          ...(latest.valueMinor === null ? {} : { valueMinor: latest.valueMinor }),
          evidence: latest.evidence,
          expectedRevisionId: latest.revisionId,
        } satisfies OpeningCostDeclarationInput;
      });
      const result = await submitCostingActivation(recordContext(), {
        attemptId: crypto.randomUUID(),
        declarations,
      });
      if (result.kind === 'recorded') void props.onValuationChange?.().catch(() => undefined);
      setMessage(
        result.kind === 'recorded'
          ? { text: 'Costing activation confirmed by the server.' }
          : result.kind === 'unresolved'
            ? {
                text: 'Activation result is still being confirmed. Do not submit it again. Use “Refresh cost setup” to check the outcome.',
              }
            : {
                text: 'Activation was refused. Nothing was changed.',
                code: outcomeCode(result) ?? 'connection',
              },
      );
      if (result.kind === 'unresolved') setUnresolved(true);
      await reload();
    } catch (error) {
      setMessage({
        text: error instanceof Error ? error.message : 'Activation was not confirmed.',
      });
    } finally {
      setBusy(false);
    }
  }

  // Not released: declaration preparation stays hidden. Active: setup is finished and immutable.
  if (!status || status.state === 'NOT_RELEASED' || status.state === 'ACTIVE') return null;

  const blockers = status.state === 'BLOCKED' ? costingBlockers(status) : [];
  const offlineNote =
    !props.canSync || !props.sessionActive
      ? 'You are offline or have no current Owner session. Setup changes and activation need a connection and an open Owner session; they cannot be completed offline.'
      : null;
  const incomplete = currentRows.filter(
    (row) =>
      declarationCondition(row.expectedQuantityThousandths, latestByProduct.get(row.productId)) !==
      'current',
  );

  return (
    <section aria-labelledby="owner-cost-setup-title" className="owner-cost-setup costing-card">
      <h2 id="owner-cost-setup-title">Cost setup</h2>
      <p className="inventory-caption">
        Three steps: declare what your current stock cost, confirm the shop is ready, then review
        and activate. Unknown cost stays unknown.
      </p>
      {offlineNote ? <p role="status">{offlineNote}</p> : null}
      {props.setup.declarationsState === 'failed' ? (
        <p role="alert" className="costing-inline-error">
          Opening cost declarations could not be loaded, so declarations cannot be saved and
          activation is unavailable. Use “Refresh cost setup” to try again.
        </p>
      ) : null}
      {blockers.length > 0 ? (
        <div className="costing-blockers">
          <h3>What needs attention</h3>
          <ul>
            {blockers.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {currentRows.length > 0 ? (
        <section aria-labelledby="cost-stage-1" className="costing-stage">
          <h3 id="cost-stage-1">Step 1 · Opening stock</h3>
          <p>
            For each product, confirm the quantity, then enter the <strong>total</strong> amount you
            paid for all of it, or mark the cost unknown. This is a total for the whole quantity,
            not a price per unit. If the quantity changes later, you must make a new declaration;
            old values are never scaled.
          </p>
          <ul className="inventory-list">
            {currentRows.map((row) => {
              const latest = latestByProduct.get(row.productId);
              const condition = declarationCondition(row.expectedQuantityThousandths, latest);
              const stale = condition === 'stale';
              const rowBasis = basis[row.productId] ?? latest?.basis ?? 'unknown';
              return (
                <li key={row.productId} className="inventory-item">
                  <strong>{row.name}</strong> ·{' '}
                  {formatThousandths(row.expectedQuantityThousandths, row.unitMaxDecimals)}{' '}
                  {row.unitCode}
                  <p>
                    {!declarationsLoaded &&
                      (props.setup.declarationsState === 'failed'
                        ? 'Declaration status could not be checked.'
                        : 'Checking declaration status…')}
                    {declarationsLoaded && condition === 'missing' && 'No declaration yet.'}
                    {declarationsLoaded &&
                      condition === 'stale' &&
                      `Stock changed since revision ${latest?.revisionNumber}. Make a new declaration for the current quantity; the previous value is not scaled or carried forward.`}
                    {declarationsLoaded &&
                      condition === 'current' &&
                      `Declaration is current (revision ${latest?.revisionNumber}).`}
                  </p>
                  <label className="inventory-field">
                    Cost basis
                    <select
                      value={rowBasis}
                      onChange={(event) =>
                        setBasis({
                          ...basis,
                          [row.productId]: event.target.value as 'known' | 'unknown',
                        })
                      }
                    >
                      <option value="known">Known total acquisition value</option>
                      <option value="unknown">Unknown cost</option>
                    </select>
                  </label>
                  {rowBasis === 'known' && (
                    <label className="inventory-field">
                      Total acquisition value in cents, for this whole quantity (1250 = R12.50)
                      <input
                        inputMode="numeric"
                        value={values[row.productId] ?? (stale ? '' : (latest?.valueMinor ?? ''))}
                        onChange={(event) =>
                          setValues({ ...values, [row.productId]: event.target.value })
                        }
                      />
                    </label>
                  )}
                  <label className="inventory-field">
                    Evidence (1–500 characters)
                    <textarea
                      maxLength={500}
                      value={evidence[row.productId] ?? latest?.evidence ?? ''}
                      onChange={(event) =>
                        setEvidence({ ...evidence, [row.productId]: event.target.value })
                      }
                    />
                  </label>
                  {latest && (
                    <details>
                      <summary>Declaration revision history</summary>
                      <ol>
                        {revisions
                          .filter((item) => item.productId === row.productId)
                          .map((item) => (
                            <li key={item.revisionId}>
                              Revision {item.revisionNumber}:{' '}
                              {item.basis === 'known' ? (
                                <>
                                  known, <Money cents={item.valueMinor} />
                                </>
                              ) : (
                                'unknown'
                              )}{' '}
                              · quantity{' '}
                              {formatThousandths(
                                item.declaredQuantityThousandths,
                                row.unitMaxDecimals,
                              )}{' '}
                              · {item.recordedAt} {item.stale ? '· outdated' : ''}
                            </li>
                          ))}
                      </ol>
                    </details>
                  )}
                  <button
                    type="button"
                    className="inventory-touch"
                    disabled={!canDeclare}
                    onClick={() => void saveDeclaration(row)}
                  >
                    Save declaration revision
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : (
        <p>No products currently have stock on hand, so no opening declarations are needed.</p>
      )}

      <section aria-labelledby="cost-stage-2" className="costing-stage">
        <h3 id="cost-stage-2">Step 2 · Shop readiness</h3>
        <fieldset disabled={!canWrite}>
          <legend>Operational checkpoint</legend>
          <p role="alert">
            LUNA cannot confirm that every offline device has synced. Check each known device and
            reconcile stock before you attest. Your attestation is a declaration; the server does
            not know about disconnected devices.
          </p>
          <p>
            Attestations expire after 30 minutes. Resolve all visible offline attempts and stock
            reconciliation first.
          </p>
          <label className="inventory-field">
            Owner-estimated shop device count included in the sync check (not checked against device
            registration)
            <input
              inputMode="numeric"
              min={1}
              max={1000}
              step={1}
              value={deviceCount}
              onChange={(event) => setDeviceCount(event.target.value)}
            />
          </label>
          <label className="inventory-field">
            Checkpoint evidence (including how you checked known devices)
            <textarea
              maxLength={500}
              value={checkpointEvidence}
              onChange={(event) => setCheckpointEvidence(event.target.value)}
              placeholder="Describe the device sync and stock reconciliation check"
            />
          </label>
          <button type="button" className="inventory-touch" onClick={() => void attestCheckpoint()}>
            Record Owner checkpoint attestation
          </button>
        </fieldset>
      </section>

      <section aria-labelledby="cost-stage-3" className="costing-stage">
        <h3 id="cost-stage-3">Step 3 · Final review</h3>
        {status.state === 'READY' ? (
          <fieldset disabled={!canDeclare}>
            <legend>Final Owner review</legend>
            <ul className="costing-review-list">
              {currentRows.map((row) => {
                const latest = latestByProduct.get(row.productId);
                return (
                  <li key={row.productId}>
                    <strong>{row.name}</strong> ·{' '}
                    {formatThousandths(row.expectedQuantityThousandths, row.unitMaxDecimals)}{' '}
                    {row.unitCode} ·{' '}
                    {!declarationsLoaded ? (
                      'declaration not checked'
                    ) : !latest ? (
                      'no declaration'
                    ) : latest.basis === 'known' ? (
                      <>
                        total cost <Money cents={latest.valueMinor} />
                      </>
                    ) : (
                      'cost unknown'
                    )}
                  </li>
                );
              })}
            </ul>
            <p>
              <strong>Activation is permanent.</strong> It cannot be reversed.
            </p>
            <label>
              <input
                type="checkbox"
                checked={ownerConfirmed}
                onChange={(event) => setOwnerConfirmed(event.target.checked)}
              />{' '}
              I confirm the quantities and declarations shown above are current, and I understand
              costing activation cannot be reversed.
            </label>
            <button
              type="button"
              className="inventory-touch"
              disabled={!ownerConfirmed || !declarationsLoaded || incomplete.length > 0}
              onClick={() => void activate()}
            >
              Activate costing for this shop
            </button>
          </fieldset>
        ) : (
          <p>
            {status.state === 'AWAITING_AUTHORIZATION'
              ? 'Waiting for AVYL to issue the shop authorization. Activation will appear here when it is available.'
              : 'Final review becomes available after Steps 1 and 2 are complete and the server reports your shop as ready.'}
          </p>
        )}
      </section>

      {message ? (
        <div role="status" className="costing-message">
          <p>{message.text}</p>
          {message.code ? (
            <details>
              <summary>Technical details</summary>
              <p>Reference: {message.code}</p>
            </details>
          ) : null}
        </div>
      ) : null}
      <button
        type="button"
        className="inventory-touch"
        disabled={busy}
        onClick={() =>
          void reload()
            .then(() => setUnresolved(false))
            .catch(() => setMessage({ text: 'Cost setup status could not be refreshed.' }))
        }
      >
        Refresh cost setup
      </button>
    </section>
  );
}
