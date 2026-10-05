import { createClient } from '@supabase/supabase-js';

/** Browser-safe public configuration only. Privileged credentials never belong in this client. */
export function createBrowserSupabaseClient() {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  return url && anonKey ? createClient(url, anonKey) : null;
}
