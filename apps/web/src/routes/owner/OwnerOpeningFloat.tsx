import { useEffect, useState, type FormEvent } from 'react';
import { getSupabaseClient } from '../../data/remote/client';
import { parseOpeningCash, recordOpeningCash } from './opening-cash';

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
    const parsed = parseOpeningCash(amount);
    if (!parsed.ok) {
      setMessage(parsed.message);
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
      const outcome = await recordOpeningCash(client.client, {
        shopId,
        sessionId: targetSession,
        cents: parsed.cents,
      });
      if (outcome.kind !== 'recorded') {
        setMessage(outcome.message);
        return;
      }
      setDone(true);
      setMessage('Opening cash float recorded.');
      onRecorded();
    } catch {
      setMessage('LUNA could not confirm the opening float. Check the shop status, then retry.');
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
      <p>
        Count the cash placed in the till at opening. Enter 0.00 if the till is empty. This is the
        starting amount, not a cash count.
      </p>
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
