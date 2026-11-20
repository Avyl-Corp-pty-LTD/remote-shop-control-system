import type { SetupSessionAvailability } from '../../features/sessions/ensure-setup-session';
import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CircleAlert, CircleCheck, CircleHelp } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';
import type { StockProductRow } from '../../features/inventory/inventory-client';
import {
  createRecordContext,
  submitCostingActivation,
  submitCostingCheckpointAttestation,
  type OpeningCostDeclarationInput,
} from '../../features/inventory/inventory-client';
import { activationReadiness, parseDeviceCount, type ReadinessRow } from './activation-readiness';
import {
  declarationCondition,
  latestRevisionByProduct,
  type CostingSetupState,
} from './ownerCostingSetupState';

type Props = {
  readonly shopId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly membershipId: string;
  readonly shopSessionId: string | null;
  /** Whether a session can be used for activation without trading (see setupSessionAvailability). */
  readonly session: SetupSessionAvailability;
  /** Returns the current open/active session, or opens one that is not trading. Never starts trading. */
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
  /** Re-reads the on-hand stock quantities without unmounting this card or losing what the Owner typed. */
  readonly onRefreshStock?: () => Promise<void>;
  /** Shared with the Details cost form: after an unresolved write no new write may start. */
  readonly unresolved: boolean;
  readonly onUnresolvedChange: (value: boolean) => void;
};

type Outcome = { readonly text: string; readonly code?: string; readonly error?: boolean };

function outcomeCode(result: { kind: string; code?: string }) {
  return result.kind === 'rejected' ||
    result.kind === 'needs_attention' ||
    result.kind === 'not_recorded'
    ? result.code
    : undefined;
}

const STOCK_CHANGED_CODES = new Set([
  'declaration_quantity_mismatch',
  'declaration_revision_stale',
]);

const ICONS = { ready: CircleCheck, blocked: CircleAlert, unknown: CircleHelp } as const;
const STATE_WORDS = {
  ready: 'Ready',
  blocked: 'Needs attention',
  unknown: 'Not confirmed',
} as const;

function RowLink({ link }: { link: NonNullable<ReadinessRow['link']> }) {
  if ('to' in link)
    return (
      <Link className="luna-activate-link" to={link.to}>
        {link.label}
      </Link>
    );
  return (
    <a
      className="luna-activate-link"
      href={`#${link.anchor}`}
      onClick={(event) => {
        event.preventDefault();
        document
          .getElementById(link.anchor)
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }}
    >
      {link.label}
    </a>
  );
}

/**
 * One card replaces the old three-step costing wizard. Readiness rows come from the server's own
 * status and declarations; the Owner supplies only what LUNA cannot know: how many devices were
 * checked and how. Nothing is pre-filled, and every server-side rule still decides the outcome.
 */
export function ActivateCostingCard(props: Props) {
  const { status, revisions, reload } = props.setup;
  const fieldId = useId();
  const [deviceCount, setDeviceCount] = useState('');
  const [checkEvidence, setCheckEvidence] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const { unresolved, onUnresolvedChange: setUnresolved } = props;
  const [message, setMessage] = useState<Outcome | null>(null);
  // The server outcome above is final once shown; a failed re-read afterwards is reported on its
  // own and never replaces it.
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [stockChanged, setStockChanged] = useState(false);
  // A failed stock re-read must never be presented as "the figures now match".
  const [stockRefreshFailed, setStockRefreshFailed] = useState(false);
  const stockedRows = useMemo(
    () => props.rows.filter((row) => BigInt(row.expectedQuantityThousandths) > 0n),
    [props.rows],
  );
  const latestByProduct = useMemo(() => latestRevisionByProduct(revisions), [revisions]);

  // Products whose saved cost no longer matches the stock now on hand (or has none). Computed from
  // the refreshed stock and declarations, so it names only what actually needs a renewed cost and
  // leaves every still-current declaration alone.
  const outdatedProducts = stockedRows.filter(
    (row) =>
      declarationCondition(row.expectedQuantityThousandths, latestByProduct.get(row.productId)) !==
      'current',
  );

  if (!status) {
    // A failed status re-read clears the status. If the server has just answered a press, that answer must not vanish.
    if (!message && !refreshFailed) return null;
    return (
      <section aria-labelledby={`${fieldId}-title`} className="costing-card luna-activate">
        <h2 id={`${fieldId}-title`}>Activate costing</h2>
        {message ? (
          <div role={message.error ? 'alert' : 'status'} className="costing-message">
            <p className={message.error ? 'costing-inline-error' : undefined}>{message.text}</p>
          </div>
        ) : null}
        <p role="status" className="costing-inline-error" data-testid="refresh-failed">
          LUNA could not re-read the costing status after that result, so this card cannot show the
          current checks. Use “Refresh activation status”.
        </p>
        <button
          type="button"
          className="inventory-touch"
          onClick={() => {
            setRefreshFailed(false);
            void reload().catch(() => setRefreshFailed(true));
          }}
        >
          Refresh activation status
        </button>
      </section>
    );
  }

  if (status.state === 'NOT_RELEASED' || status.state === 'ACTIVE') {
    const active = status.state === 'ACTIVE';
    return (
      <section aria-labelledby={`${fieldId}-title`} className="costing-card luna-activate">
        <header className="luna-activate-head">
          <div>
            <h2 id={`${fieldId}-title`}>Activate costing</h2>
            <p>Enable inventory cost and profit reporting for your shop</p>
          </div>
          <span
            className={`luna-activate-badge luna-activate-badge-${active ? 'ready' : 'neutral'}`}
          >
            {active ? 'Active' : 'Not released'}
          </span>
        </header>
        <p>
          {active
            ? 'Costing is active for this shop. Activation is permanent, and new stock takes its cost from purchase receipts.'
            : 'Costing has not been released yet, so it cannot be activated.'}
        </p>
        {/* The server's own answer to the press that just activated costing must not vanish with the form. */}
        {active && message ? (
          <div role={message.error ? 'alert' : 'status'} className="costing-message">
            <p className={message.error ? 'costing-inline-error' : undefined}>{message.text}</p>
          </div>
        ) : null}
        {active && refreshFailed ? (
          <p role="status" className="costing-inline-error" data-testid="refresh-failed">
            The result above is confirmed by the server. LUNA could not refresh this page
            afterwards, so the checks above may be out of date. Use “Refresh activation status”.
          </p>
        ) : null}
      </section>
    );
  }

  const readiness = activationReadiness({
    status,
    stockedRows,
    revisions,
    declarationsState: props.setup.declarationsState,
    canSync: props.canSync,
    session: props.session,
  });
  const devices = parseDeviceCount(deviceCount);
  const evidenceOk = checkEvidence.trim().length >= 1 && checkEvidence.length <= 500;
  const canActivate =
    readiness.allReady && devices !== null && evidenceOk && confirmed && !busy && !unresolved;

  // Say exactly what is holding the button off, so a disabled button is never a mystery.
  const waitingFor = [
    ...readiness.rows.filter((r) => r.state !== 'ready').map((r) => r.label),
    ...(devices === null ? ['the number of devices you checked'] : []),
    ...(evidenceOk ? [] : ['how you checked them']),
    ...(confirmed ? [] : ['the confirmation tick']),
  ];

  function recordContext(shopSessionId: string) {
    return createRecordContext({
      db: props.db,
      client: props.client,
      shopId: props.shopId,
      actorId: props.actorId,
      deviceId: props.deviceId,
      membershipId: props.membershipId,
      shopSessionId,
    });
  }

  /** Re-reads the server state after a confirmed outcome, reporting a failed read separately. */
  async function refreshAfterOutcome() {
    try {
      await reload();
    } catch {
      setRefreshFailed(true);
    }
  }

  async function activate() {
    if (!canActivate || devices === null) return;
    setBusy(true);
    setMessage(null);
    setRefreshFailed(false);
    setStockChanged(false);
    setStockRefreshFailed(false);
    try {
      // 0. Use the current session, or open one for setup. Trading is never started.
      const session = props.ensureSession
        ? await props.ensureSession()
        : props.shopSessionId
          ? ({ ok: true, sessionId: props.shopSessionId } as const)
          : ({
              ok: false,
              message: 'The shop could not be prepared. Nothing was activated.',
            } as const);
      if (!session.ok) {
        setMessage({ text: session.message, error: true });
        return;
      }
      // 1. Record the Owner's device check now, so the server's 30-minute window starts here.
      const attestation = await submitCostingCheckpointAttestation(
        recordContext(session.sessionId),
        {
          attemptId: crypto.randomUUID(),
          knownDeviceCount: devices,
          evidence: checkEvidence.trim(),
        },
      );
      if (attestation.kind !== 'recorded') {
        if (attestation.kind === 'unresolved') setUnresolved(true);
        setMessage(
          attestation.kind === 'unresolved'
            ? {
                text: 'The device check result is still being confirmed. Do not press Activate again. Use “Refresh activation status” to check the outcome.',
              }
            : {
                text:
                  outcomeCode(attestation) === 'operational_checkpoint_incomplete'
                    ? 'Nothing was activated. Something is still unfinished: another session is open, a Worker device has an operation that has not finished syncing, or a stock count has differences nobody has reviewed. Let devices finish syncing and review any stock count differences, then try again.'
                    : 'LUNA could not record the device check, so nothing was activated. Check the items above and try again.',
                code: outcomeCode(attestation) ?? 'connection',
                error: true,
              },
        );
        await refreshAfterOutcome();
        return;
      }
      // 2. Activate with exactly the declarations the Owner can see; the server rechecks them all.
      const declarations = stockedRows.map((row) => {
        const latest = latestByProduct.get(row.productId);
        if (!latest || declarationCondition(row.expectedQuantityThousandths, latest) !== 'current')
          throw new Error(`${row.name} needs a current cost before activation.`);
        return {
          productId: row.productId,
          expectedQuantityThousandths: latest.declaredQuantityThousandths,
          basis: latest.basis,
          ...(latest.valueMinor === null ? {} : { valueMinor: latest.valueMinor }),
          evidence: latest.evidence,
          expectedRevisionId: latest.revisionId,
        } satisfies OpeningCostDeclarationInput;
      });
      const result = await submitCostingActivation(recordContext(session.sessionId), {
        attemptId: crypto.randomUUID(),
        declarations,
      });
      if (result.kind === 'recorded') void props.onValuationChange?.().catch(() => undefined);
      if (result.kind === 'unresolved') setUnresolved(true);
      const stockMoved =
        (result.kind === 'rejected' ||
          result.kind === 'needs_attention' ||
          result.kind === 'not_recorded') &&
        STOCK_CHANGED_CODES.has(outcomeCode(result) ?? '');
      if (stockMoved) {
        // Bring the authoritative quantities up to date. Nothing is retried: the Owner re-confirms.
        setStockChanged(true);
        void props.onValuationChange?.().catch(() => undefined);
        void props.onRefreshStock?.().then(
          () => setStockRefreshFailed(false),
          () => setStockRefreshFailed(true),
        );
      }
      setMessage(
        result.kind === 'recorded'
          ? { text: 'Costing activation confirmed by the server.' }
          : result.kind === 'unresolved'
            ? {
                text: 'Activation result is still being confirmed. Do not press Activate again. Use “Refresh activation status” to check the outcome.',
              }
            : {
                text: stockMoved
                  ? 'Stock changed while you were activating, so nothing was activated and nothing was retried. LUNA is refreshing the stock quantities. Costs for products whose stock did not change were kept.'
                  : 'Activation was refused and nothing was changed. Your device check was recorded and stays valid for 30 minutes.',
                code: outcomeCode(result) ?? 'connection',
                error: true,
              },
      );
      await refreshAfterOutcome();
    } catch (error) {
      setMessage({
        text: error instanceof Error ? error.message : 'Activation was not confirmed.',
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={`${fieldId}-title`} className="costing-card luna-activate">
      <header className="luna-activate-head">
        <div>
          <h2 id={`${fieldId}-title`}>Activate costing</h2>
          <p>Enable inventory cost and profit reporting for your shop</p>
        </div>
        <span className={`luna-activate-badge luna-activate-badge-${readiness.badge.tone}`}>
          {readiness.badge.text}
        </span>
      </header>

      <ul className="luna-activate-checks" aria-label="Activation readiness">
        {readiness.rows.map((row) => {
          const Icon = ICONS[row.state];
          return (
            <li key={row.id} className={`luna-activate-check luna-activate-check-${row.state}`}>
              <Icon aria-hidden="true" size={20} />
              <div>
                <strong>
                  {row.label}
                  <span className="costing-visually-hidden"> — {STATE_WORDS[row.state]}</span>
                </strong>
                <p>{row.text}</p>
                {row.link && row.state !== 'ready' ? <RowLink link={row.link} /> : null}
              </div>
            </li>
          );
        })}
      </ul>

      <fieldset className="luna-activate-confirm" disabled={busy || unresolved}>
        <legend>Your confirmation</legend>
        <p>
          LUNA cannot see devices that are offline. Tell it what you checked. This is recorded with
          your name and stays valid for 30 minutes, so it is saved when you press Activate.
        </p>
        <div className="luna-activate-fields">
          <label className="inventory-field" htmlFor={`${fieldId}-devices`}>
            How many shop devices did you check?
            <input
              id={`${fieldId}-devices`}
              inputMode="numeric"
              autoComplete="off"
              placeholder="For example 2"
              value={deviceCount}
              onChange={(event) => setDeviceCount(event.target.value)}
              aria-invalid={deviceCount.trim() !== '' && devices === null}
            />
          </label>
          <label className="inventory-field" htmlFor={`${fieldId}-how`}>
            How did you check them?
            <input
              id={`${fieldId}-how`}
              autoComplete="off"
              maxLength={500}
              placeholder="For example: both tablets show nothing waiting to sync"
              value={checkEvidence}
              onChange={(event) => setCheckEvidence(event.target.value)}
            />
          </label>
        </div>
        {deviceCount.trim() !== '' && devices === null ? (
          <p role="alert" className="costing-inline-error">
            Enter a whole number of devices between 1 and 1000.
          </p>
        ) : null}
        <label className="luna-activate-tick">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          <span>
            I confirm that every shop device I counted has synced, and I understand that activating
            costing is permanent and cannot be undone.
          </span>
        </label>
        <button
          type="button"
          className="inventory-touch inventory-primary luna-activate-button"
          disabled={!canActivate}
          aria-describedby={`${fieldId}-hint`}
          onClick={() => void activate()}
        >
          {busy ? 'Activating…' : 'Activate costing'}
        </button>
        <p id={`${fieldId}-hint`} className="luna-activate-hint">
          {unresolved
            ? 'An earlier attempt is awaiting a result. Use “Refresh activation status” first.'
            : waitingFor.length > 0
              ? `The button is off because of: ${waitingFor.join(', ')}.`
              : 'Ready. Press Activate costing.'}
        </p>
      </fieldset>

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
      {stockChanged && !busy ? (
        <div role="status" className="costing-message" data-testid="stock-changed-products">
          {stockRefreshFailed ? (
            <p className="costing-inline-error" data-testid="stock-refresh-failed">
              LUNA could not re-read the stock quantities, so nothing below can be trusted as
              current. Use “Refresh activation status” and check again before pressing Activate.
            </p>
          ) : outdatedProducts.length > 0 ? (
            <>
              <p>
                {outdatedProducts.length === 1
                  ? 'This product’s stock changed, so its cost needs to be entered again:'
                  : 'These products’ stock changed, so their costs need to be entered again:'}
              </p>
              <ul>
                {outdatedProducts.map((row) => (
                  <li key={row.productId}>{row.name}</li>
                ))}
              </ul>
              <p>
                Press Details on each one and enter the total for the quantity now in stock. Your
                other saved costs and your device check (valid for 30 minutes) are unchanged. Then
                press Activate costing again.
              </p>
            </>
          ) : (
            <p>
              The refreshed stock now matches every saved cost. Nothing has been activated yet:
              review the checks above and press Activate costing again to confirm.
            </p>
          )}
        </div>
      ) : null}
      {refreshFailed ? (
        <p role="status" className="costing-inline-error" data-testid="refresh-failed">
          The result above is confirmed by the server. LUNA could not refresh this page afterwards,
          so the checks above may be out of date. Use “Refresh activation status”.
        </p>
      ) : null}
      <button
        type="button"
        className="inventory-touch"
        disabled={busy}
        onClick={() => {
          setRefreshFailed(false);
          setStockRefreshFailed(false);
          void Promise.all([
            reload(),
            props.onRefreshStock?.().catch(() => {
              setStockRefreshFailed(true);
            }),
          ])
            .then(() => setUnresolved(false))
            .catch(() =>
              setMessage({ text: 'Costing status could not be refreshed.', error: true }),
            );
        }}
      >
        Refresh activation status
      </button>
    </section>
  );
}
