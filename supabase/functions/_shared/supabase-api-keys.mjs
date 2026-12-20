function defaultKey(rawValue, expectedPrefix) {
  if (!rawValue) return null;
  try {
    const parsed = JSON.parse(rawValue);
    const value = parsed?.default;
    return typeof value === 'string' && value.startsWith(expectedPrefix) ? value : null;
  } catch {
    return null;
  }
}

export function supabaseApiKeys(getEnv) {
  const publishableKey =
    defaultKey(getEnv('SUPABASE_PUBLISHABLE_KEYS'), 'sb_publishable_') ??
    getEnv('SUPABASE_ANON_KEY') ??
    null;
  const secretKey =
    defaultKey(getEnv('SUPABASE_SECRET_KEYS'), 'sb_secret_') ??
    getEnv('SUPABASE_SERVICE_ROLE_KEY') ??
    null;

  return { publishableKey, secretKey };
}

export function supabaseApiKeyHeaders(key) {
  return {
    apikey: key,
    ...(key.startsWith('sb_') ? {} : { Authorization: `Bearer ${key}` }),
  };
}
