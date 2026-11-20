import type { useShopSession } from './useShopSession';

type ShopSession = ReturnType<typeof useShopSession>;

export type SetupSessionResult =
  | { readonly ok: true; readonly sessionId: string; readonly opened: boolean }
  | {
      readonly ok: false;
      readonly reason: 'offline' | 'unavailable' | 'closing' | 'failed';
      readonly message: string;
    };

const messages = {
  offline: 'Connect to the internet to set up the shop. Nothing was recorded.',
  unavailable: 'The shop status could not be checked. Refresh and try again. Nothing was recorded.',
  closing:
    'The shop is closing. Finish closing, or resume trading, before changing setup. Nothing was recorded.',
  failed: 'The shop could not be prepared for setup. Try again. Nothing was recorded.',
} as const;

/**
 * Setup records (opening stock, the opening float, product costs) are stored against a shop session,
 * but the Owner should not have to open one or start trading to make them. This returns the current
 * open or active session, or opens one that is NOT yet trading (no sales, no Start trading) when the
 * shop has none. It never touches a closing session and never starts trading.
 */
export async function ensureSetupSession(
  shopSession: Pick<ShopSession, 'session' | 'stale' | 'loading' | 'isOnline' | 'runAsync'>,
): Promise<SetupSessionResult> {
  const current = shopSession.session;
  if (current && (current.state === 'open' || current.state === 'active') && !shopSession.stale)
    return { ok: true, sessionId: current.id, opened: false };
  if (current?.state === 'closing')
    return { ok: false, reason: 'closing', message: messages.closing };
  if (!shopSession.isOnline) return { ok: false, reason: 'offline', message: messages.offline };
  if (shopSession.stale || shopSession.loading)
    return { ok: false, reason: 'unavailable', message: messages.unavailable };
  try {
    const row = (await shopSession.runAsync('open')) as { id?: unknown; state?: unknown } | null;
    if (!row || typeof row.id !== 'string' || (row.state !== 'open' && row.state !== 'active'))
      return { ok: false, reason: 'failed', message: messages.failed };
    return { ok: true, sessionId: row.id, opened: true };
  } catch {
    return { ok: false, reason: 'failed', message: messages.failed };
  }
}
