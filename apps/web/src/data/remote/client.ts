import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';

export type SupabaseClientState =
  | { readonly kind: 'ready'; readonly client: SupabaseClient<Database> }
  | { readonly kind: 'configuration_error'; readonly message: string };

let singleton: SupabaseClient<Database> | undefined;

/** One browser-safe Supabase Auth/Data client per app runtime. */
export function getSupabaseClient(): SupabaseClientState {
  if (singleton) return { kind: 'ready', client: singleton };

  const url = import.meta.env.VITE_SUPABASE_URL;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return {
      kind: 'configuration_error',
      message:
        'Supabase browser configuration is missing. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.',
    };
  }

  try {
    singleton = createClient<Database>(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        storageKey: 'avyl-remote-shop-auth-v1',
        detectSessionInUrl: false,
      },
    });
    return { kind: 'ready', client: singleton };
  } catch {
    return { kind: 'configuration_error', message: 'Supabase browser configuration is invalid.' };
  }
}
