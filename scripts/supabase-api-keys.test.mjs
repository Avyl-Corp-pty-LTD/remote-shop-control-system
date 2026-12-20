import assert from 'node:assert/strict';
import test from 'node:test';
import {
  supabaseApiKeyHeaders,
  supabaseApiKeys,
} from '../supabase/functions/_shared/supabase-api-keys.mjs';

function env(values) {
  return (name) => values[name];
}

test('prefers Supabase injected publishable and secret key maps', () => {
  assert.deepEqual(
    supabaseApiKeys(
      env({
        SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_current' }),
        SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_current' }),
        SUPABASE_ANON_KEY: 'legacy-anon',
        SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role',
      }),
    ),
    { publishableKey: 'sb_publishable_current', secretKey: 'sb_secret_current' },
  );
});

test('falls back to legacy injected keys for local and older Supabase projects', () => {
  assert.deepEqual(
    supabaseApiKeys(
      env({
        SUPABASE_ANON_KEY: 'legacy-anon',
        SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role',
      }),
    ),
    { publishableKey: 'legacy-anon', secretKey: 'legacy-service-role' },
  );
});

test('ignores malformed or wrong-type key maps without exposing their contents', () => {
  assert.deepEqual(
    supabaseApiKeys(
      env({
        SUPABASE_PUBLISHABLE_KEYS: '{bad json',
        SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_publishable_wrong_type' }),
      }),
    ),
    { publishableKey: null, secretKey: null },
  );
});

test('uses modern API keys only in the apikey header and preserves legacy bearer behavior', () => {
  assert.deepEqual(supabaseApiKeyHeaders('sb_secret_modern'), { apikey: 'sb_secret_modern' });
  assert.deepEqual(supabaseApiKeyHeaders('sb_publishable_modern'), {
    apikey: 'sb_publishable_modern',
  });
  assert.deepEqual(supabaseApiKeyHeaders('legacy.jwt.key'), {
    apikey: 'legacy.jwt.key',
    Authorization: 'Bearer legacy.jwt.key',
  });
});
