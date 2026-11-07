import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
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

const statusSchema = z.object({
  state: z.enum([
    'NOT_RELEASED',
    'PREPARING',
    'BLOCKED',
    'AWAITING_AUTHORIZATION',
    'READY',
    'ACTIVE',
  ]),
  globalRelease: z.boolean(),
  shopAuthorizationAvailable: z.boolean(),
  positionCount: z.number().int().nonnegative(),
  missingDeclarations: z.number().int().nonnegative(),
  negativePositions: z.number().int().nonnegative(),
  unresolvedOperations: z.number().int().nonnegative(),
  checkpointReady: z.boolean(),
  reconciliationPending: z.boolean(),
  sessionConflict: z.boolean(),
  lastRefusalCode: z.string().nullable(),
  offlineCompleteness: z.literal('OWNER_ATTESTATION_REQUIRED'),
});
const revisionsSchema = z.array(
  z.object({
    productId: z.string().uuid(),
    revisionId: z.string().uuid(),
    revisionNumber: z.number().int().positive(),
    previousRevisionId: z.string().uuid().nullable(),
    declaredQuantityThousandths: z.string().regex(/^\d+$/u),
    basis: z.enum(['known', 'unknown']),
    valueMinor: z.string().regex(/^\d+$/u).nullable(),
    evidence: z.string(),
    stale: z.boolean(),
    actorId: z.string().uuid(),
    recordedAt: z.string(),
  }),
);

type CostStatus = z.infer<typeof statusSchema>;
type CostRevision = z.infer<typeof revisionsSchema>[number];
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
  readonly onValuationChange?: () => Promise<void>;
};

const STATE_LABEL: Record<CostStatus['state'], string> = {
  NOT_RELEASED: 'Costing not active · awaiting contract release',
  PREPARING: 'Costing setup in progress',
  BLOCKED: 'Activation blocked · review the listed checks',
  AWAITING_AUTHORIZATION: 'Awaiting AVYL shop authorization',
  READY: 'Ready for final Owner review',
  ACTIVE: 'Costing active',
};

export function OwnerCostSetup(props: Props) {
  const [status, setStatus] = useState<CostStatus | null>(null);
  const [revisions, setRevisions] = useState<CostRevision[]>([]);
  const [basis, setBasis] = useState<Record<string, 'known' | 'unknown'>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [deviceCount, setDeviceCount] = useState('1');
  const [checkpointEvidence, setCheckpointEvidence] = useState('');
  const [ownerConfirmed, setOwnerConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const currentRows = useMemo(
    () => props.rows.filter((row) => BigInt(row.expectedQuantityThousandths) > 0n),
    [props.rows],
  );

  const reload = useCallback(async () => {
    const [statusResult, revisionResult] = await Promise.all([
      props.client.rpc('inventory_costing_status_v1', { p_shop_id: props.shopId }),
      props.client.rpc('inventory_costing_declarations_v1', { p_shop_id: props.shopId }),
    ]);
    if (statusResult.error) throw statusResult.error;
    if (revisionResult.error) throw revisionResult.error;
    setStatus(statusSchema.parse(statusResult.data));
    setRevisions(revisionsSchema.parse(revisionResult.data));
  }, [props.client, props.shopId]);

  useEffect(() => {
    let current = true;
    // The RPC data setters run only after both asynchronous reads settle.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload().catch(() => {
      if (current)
        setMessage('Cost setup status could not be loaded. Retry before making changes.');
    });
    return () => {
      current = false;
    };
  }, [reload]);

  const latestByProduct = useMemo(() => {
    const latest = new Map<string, CostRevision>();
    for (const revision of revisions) {
      const current = latest.get(revision.productId);
      if (!current || revision.revisionNumber > current.revisionNumber)
        latest.set(revision.productId, revision);
    }
    return latest;
  }, [revisions]);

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
    const rowBasis = basis[row.productId] ?? latestByProduct.get(row.productId)?.basis ?? 'unknown';
    const latest = latestByProduct.get(row.productId);
    const stale = Boolean(
      latest &&
      (latest.stale || latest.declaredQuantityThousandths !== row.expectedQuantityThousandths),
    );
    const amount = values[row.productId] ?? (stale ? '' : (latest?.valueMinor ?? ''));
    const note = evidence[row.productId] ?? latestByProduct.get(row.productId)?.evidence ?? '';
    const declaration: OpeningCostDeclarationInput = {
      productId: row.productId,
      expectedQuantityThousandths: row.expectedQuantityThousandths,
      basis: rowBasis,
      ...(rowBasis === 'known' ? { valueMinor: amount } : {}),
      evidence: note,
      expectedRevisionId: latestByProduct.get(row.productId)?.revisionId ?? null,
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
        setMessage(
          result.code === 'declaration_saved_stale'
            ? `${row.name}: saved, but the quantity changed. Refresh stock and make a new declaration.`
            : `${row.name}: declaration revision saved.`,
        );
      } else
        setMessage(
          result.kind === 'unresolved'
            ? 'The declaration result is still being confirmed. Do not submit it again.'
            : `Declaration was not saved (${result.kind === 'rejected' || result.kind === 'needs_attention' || result.kind === 'not_recorded' ? result.code : 'connection'}).`,
        );
      await reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Declaration was not saved.');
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
          ? 'Operational checkpoint recorded. LUNA cannot verify disconnected devices.'
          : result.kind === 'unresolved'
            ? 'Checkpoint result is still being confirmed. Check its status before retrying.'
            : `Checkpoint was not recorded (${result.kind === 'rejected' || result.kind === 'needs_attention' || result.kind === 'not_recorded' ? result.code : 'connection'}).`,
      );
      await reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Checkpoint was not recorded.');
    } finally {
      setBusy(false);
    }
  }

  async function activate() {
    if (!ownerConfirmed || status?.state !== 'READY') return;
    setBusy(true);
    setMessage(null);
    try {
      const declarations = currentRows.map((row) => {
        const latest = latestByProduct.get(row.productId);
        if (
          !latest ||
          latest.stale ||
          latest.declaredQuantityThousandths !== row.expectedQuantityThousandths
        )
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
          ? 'Costing activation confirmed by the server.'
          : result.kind === 'unresolved'
            ? 'Activation result is still being confirmed. Do not submit it again.'
            : `Activation was refused (${result.kind === 'rejected' || result.kind === 'needs_attention' || result.kind === 'not_recorded' ? result.code : 'connection'}).`,
      );
      await reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Activation was not confirmed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="owner-cost-setup-title" className="owner-cost-setup">
      <h2 id="owner-cost-setup-title">Cost setup</h2>
      <p className="inventory-caption">
        Purchase costs, opening-stock declarations and weighted-average stock cost are separate
        records. Unknown acquisition cost stays unknown.
      </p>
      <p role="status">
        <strong>{status ? STATE_LABEL[status.state] : 'Loading costing status…'}</strong>
      </p>
      {status?.lastRefusalCode ? (
        <p>Last activation refusal: {status.lastRefusalCode.replaceAll('_', ' ')}.</p>
      ) : null}
      {status?.state === 'NOT_RELEASED' && (
        <p role="status">
          Costing activation is unavailable until the costing contract is released. No checkpoint or
          activation attestation is needed as a routine Stock task.
        </p>
      )}
      {status?.negativePositions ? (
        <p role="alert">
          {status.negativePositions} negative stock position(s) must be reconciled before costing
          can activate.
        </p>
      ) : null}
      {status?.unresolvedOperations ? (
        <p role="alert">{status.unresolvedOperations} operation(s) are still unresolved.</p>
      ) : null}
      {status?.missingDeclarations ? (
        <p role="alert">
          {status.missingDeclarations} stock position(s) need a current opening-cost declaration.
        </p>
      ) : null}
      {status?.reconciliationPending ? (
        <p role="alert">Complete the pending stock reconciliation before costing activation.</p>
      ) : null}
      {status?.sessionConflict ? (
        <p role="alert">
          Close the conflicting shop session before starting the activation checkpoint.
        </p>
      ) : null}
      {status?.state === 'BLOCKED' && !status.checkpointReady ? (
        <p role="alert">
          The operational checkpoint is incomplete. Close the previous shop session, open a fresh
          Owner session, then resolve operations and reconcile stock before attesting.
        </p>
      ) : null}
      {status?.state !== 'NOT_RELEASED' &&
        status?.offlineCompleteness === 'OWNER_ATTESTATION_REQUIRED' && (
          <p role="alert">
            LUNA cannot confirm that every offline device has synced. Check each known device and
            reconcile stock before you attest. The server does not know about disconnected devices.
          </p>
        )}

      {status?.state !== 'ACTIVE' && status?.state !== 'NOT_RELEASED' && currentRows.length > 0 && (
        <>
          <h3>Opening-stock cost declarations</h3>
          <p>
            Declare the total acquisition value for the quantity shown, or explicitly mark its cost
            unknown. Evidence text is required. A quantity change makes the declaration stale; the
            value is never scaled automatically.
          </p>
          <ul className="inventory-list">
            {currentRows.map((row) => {
              const latest = latestByProduct.get(row.productId);
              const rowBasis = basis[row.productId] ?? latest?.basis ?? 'unknown';
              const stale = Boolean(
                latest &&
                (latest.stale ||
                  latest.declaredQuantityThousandths !== row.expectedQuantityThousandths),
              );
              return (
                <li key={row.productId} className="inventory-item">
                  <strong>{row.name}</strong> ·{' '}
                  {formatThousandths(row.expectedQuantityThousandths, row.unitMaxDecimals)}{' '}
                  {row.unitCode}
                  <p>
                    Current authoritative quantity.{' '}
                    {latest
                      ? `Revision ${latest.revisionNumber}${stale ? ' · quantity changed since declaration. Re-enter a total value; the previous value is not scaled or carried forward.' : ''}`
                      : 'Missing declaration.'}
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
                      Total acquisition value (cents) for this quantity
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
                              {item.basis === 'known'
                                ? `known, ${item.valueMinor} cents`
                                : 'unknown'}{' '}
                              · quantity {item.declaredQuantityThousandths} · {item.recordedAt}{' '}
                              {item.stale ? '· stale' : ''}
                            </li>
                          ))}
                      </ol>
                    </details>
                  )}
                  <button
                    type="button"
                    className="inventory-touch"
                    disabled={busy || !props.canSync || !props.sessionActive}
                    onClick={() => void saveDeclaration(row)}
                  >
                    Save declaration revision
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {status?.state !== 'ACTIVE' && status?.state !== 'NOT_RELEASED' && (
        <fieldset disabled={busy || !props.canSync || !props.sessionActive}>
          <legend>Operational checkpoint</legend>
          <p>
            Checkpoint attestations expire after 30 minutes. You can record a fresh attestation in
            this active Owner session; LUNA cannot verify disconnected devices. Resolve all visible
            offline attempts and stock reconciliation first.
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
      )}

      {status?.state === 'READY' && (
        <fieldset disabled={busy || !props.canSync || !props.sessionActive}>
          <legend>Final Owner review</legend>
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
            disabled={!ownerConfirmed}
            onClick={() => void activate()}
          >
            Activate costing for this shop
          </button>
        </fieldset>
      )}
      {message ? <p role="status">{message}</p> : null}
      <button
        type="button"
        className="inventory-touch"
        disabled={busy}
        onClick={() =>
          void reload().catch(() => setMessage('Cost setup status could not be refreshed.'))
        }
      >
        Refresh cost setup
      </button>
    </section>
  );
}
