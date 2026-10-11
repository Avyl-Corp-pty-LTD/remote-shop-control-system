import type { Session, SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../data/remote/database.types';

export type SessionResolution =
  | {
      readonly kind: 'session';
      readonly session: Session;
    }
  | { readonly kind: 'signed_out' }
  | { readonly kind: 'retryable_failure' }
  | { readonly kind: 'expired' };

function retryable(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  const value = error as { message?: unknown; code?: unknown; status?: unknown } | null;
  const message = typeof value?.message === 'string' ? value.message : '';
  const code = typeof value?.code === 'string' ? value.code : '';
  const status = typeof value?.status === 'number' ? value.status : 0;
  return (
    /network|fetch|offline|connection|timeout/i.test(message) ||
    ['ETIMEDOUT', 'ECONNRESET', 'ECONNABORTED'].includes(code) ||
    status >= 500
  );
}

/** Uses Supabase Auth's configured persistence; it creates no local token store. */
export async function resolveCurrentSession(
  client: SupabaseClient<Database>,
): Promise<SessionResolution> {
  try {
    const { data, error } = await client.auth.getSession();
    if (error && !retryable(error)) return { kind: 'expired' };
    if (data.session) return { kind: 'session', session: data.session };
    return error ? { kind: 'retryable_failure' } : { kind: 'signed_out' };
  } catch (error) {
    return retryable(error) ? { kind: 'retryable_failure' } : { kind: 'expired' };
  }
}
