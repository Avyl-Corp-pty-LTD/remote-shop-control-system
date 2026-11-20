import { useEffect, useState, type FormEvent } from 'react';
import { parseRandsToCents } from '@avyl/domain';
import { getSupabaseClient } from '../../data/remote/client';

type OwnerOpeningFloatProps = {
  readonly shopId: string;
  /** The current open session, or null when the shop has none yet (one is opened on submit). */
  readonly sessionId: string | null;
  /** Opens a not-yet-trading session when there is none. Never starts trading. */
  readonly ensureSession?: () => Promise<
    | { readonly ok: true; readonly sessionId: string }
    | { readonly ok: false; readonly message: string }
  >;
  readonly online: boolean;
  readonly onRecorded: () => void;
};

function floatAttemptId(shopId: string, sessionId: string, amountCents: string): string {
  const key = `luna-opening-float:${shopId}:${sessionId}:${amountCents}`;
  try {
    const saved = sessionStorage.getItem(key);
    if (saved) return saved;
    const id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

export function OwnerOpeningFloat({
  shopId,
  sessionId,
  ensureSession,
  online,
  onRecorded,
}: OwnerOpeningFloatProps) {
  const clientConfigured = getSupabaseClient().kind === 'ready';
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let live = true;
    const client = getSupabaseClient();
    if (client.kind !== 'ready') return;
    void Promise.resolve(client.client.rpc('luna_owner_setup_readiness_v1', { p_shop_id: shopId }))
      .then(({ data, error }) => {
        if (!live) return;
        if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
          setMessage(
            'Opening float status is unavailable. Refresh the shop status before continuing.',
          );
          return;
        }
        if ((data as Record<string, unknown>).openingFloatRecorded === true) setDone(true);
      })
      .catch(() => {
        // A failed status read must not become an unhandled rejection; the form stays usable.
        if (live)
          setMessage(
            'Opening float status is unavailable. Refresh the shop status before continuing.',
          );
      });
    return () => {
      live = false;
    };
  }, [shopId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    let amountCents: string;
    try {
      amountCents = String(parseRandsToCents(amount.trim()));
      if (BigInt(amountCents) <= 0n) throw new Error('amount_must_be_positive');
    } catch {
      setMessage('Enter a valid opening cash amount greater than R0.00.');
      return;
    }
    const client = getSupabaseClient();
    if (!online || !navigator.onLine || client.kind !== 'ready') {
      setMessage('Connect to record the opening float securely.');
      return;
    }
    setBusy(true);
    try {
      let targetSession = sessionId;
      if (!targetSession) {
        // No session yet: prepare one without starting trading, then record the float against it.
        const prepared = ensureSession ? await ensureSession() : null;
        if (!prepared || !prepared.ok) {
          setMessage(
            prepared ? prepared.message : 'Open the shop session before recording the float.',
          );
          return;
        }
        targetSession = prepared.sessionId;
      }
      const { error } = await client.client.rpc('record_opening_cash_float', {
        p_shop_id: shopId,
        p_float_id: floatAttemptId(shopId, targetSession, amountCents),
        p_shop_session_id: targetSession,
        p_amount_cents: amountCents,
      });
      if (error) {
        const code = error.message;
        setMessage(
          code.includes('opening_float_already_initialized')
            ? 'An opening float is already recorded for this shop. Refresh the shop status to confirm it.'
            : code.includes('session_not_current')
              ? 'This is no longer the current open session. Refresh the shop status and try again.'
              : 'The opening float was not confirmed. Check the current shop state, then retry.',
        );
        return;
      }
      setDone(true);
      setMessage('Opening cash float recorded.');
      onRecorded();
    } catch {
      setMessage('The opening float was not confirmed. Check the current shop state, then retry.');
    } finally {
      setBusy(false);
    }
  }

  if (done)
    return (
      <section className="owner-pulse" aria-label="Opening cash float">
        <h2>Opening cash float recorded</h2>
        <p>The amount recorded for this shop is protected by the cash controls.</p>
      </section>
    );

  if (!clientConfigured)
    return (
      <section className="owner-pulse" aria-label="Opening cash float">
        <h2>Opening float unavailable</h2>
        <p>LUNA is not configured. Contact support before recording the counted amount.</p>
      </section>
    );

  return (
    <section className="owner-pulse" aria-labelledby="opening-float-title">
      <h2 id="opening-float-title">Record the opening cash float</h2>
      <p>Count the cash placed in the till at opening. This records the amount you counted.</p>
      <form onSubmit={(event) => void submit(event)}>
        <label htmlFor="owner-opening-float-amount">Cash counted (R)</label>
        <input
          id="owner-opening-float-amount"
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          placeholder="0.00"
          required
        />
        <button type="submit" disabled={!online || busy}>
          {busy ? 'Recording…' : 'Record opening float'}
        </button>
      </form>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
