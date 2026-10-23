import {
  disposableConfigFromEnvironment,
  requireDisposableSupabase,
} from './disposable-supabase-identity.mjs';

export function localSupabaseEnvironment() {
  const env = process.env;
  const approved = requireDisposableSupabase(disposableConfigFromEnvironment(env));
  const required = ['RCSS_TEST_ANON_KEY', 'RCSS_TEST_SERVICE_ROLE_KEY'];
  const missing = required.filter((key) => !env[key]);
  if (missing.length)
    throw new Error(`Disposable RCSS API credentials are required: ${missing.join(', ')}.`);
  return {
    PROJECT_ID: process.env.RCSS_TEST_PROJECT_ID,
    API_URL: approved.apiUrl,
    DB_URL: approved.dbUrl,
    ANON_KEY: env.RCSS_TEST_ANON_KEY,
    SERVICE_ROLE_KEY: env.RCSS_TEST_SERVICE_ROLE_KEY,
    JWT_SECRET: env.RCSS_TEST_JWT_SECRET,
    FUNCTIONS_URL: `${approved.apiUrl}/functions/v1`,
    REST_URL: `${approved.apiUrl}/rest/v1`,
  };
}

export function requireLocalUrl(url) {
  const config = disposableConfigFromEnvironment(process.env);
  if (url !== config.apiUrl)
    throw new Error(
      'Refusing provisioning: API target does not match the explicitly configured disposable RCSS endpoint.',
    );
  return requireDisposableSupabase(config).apiUrl;
}
