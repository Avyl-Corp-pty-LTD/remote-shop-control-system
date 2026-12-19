import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertNoPrivateCredentialsInBundle,
  generatePagesHeaders,
  validateCloudflarePagesEnvironment,
} from './generate-cloudflare-pages-headers.mjs';

const html = `<!doctype html><html><head><style>body{color:#121212}</style></head><body>
<script>window.booted = true;</script><script type="module" src="/assets/app.js"></script></body></html>`;

test('Cloudflare headers bind Supabase HTTPS and Realtime to the configured project', () => {
  const headers = generatePagesHeaders({
    html,
    supabaseUrl: 'https://b3qco-project.supabase.co/',
  });
  assert.match(
    headers,
    /connect-src 'self' https:\/\/b3qco-project\.supabase\.co wss:\/\/b3qco-project\.supabase\.co/u,
  );
  assert.match(headers, /script-src 'self' 'sha256-[A-Za-z0-9+/]+=*'/u);
  assert.match(headers, /style-src 'self' 'sha256-[A-Za-z0-9+/]+=*'/u);
  assert.match(headers, /script-src-attr 'none'/u);
  assert.match(headers, /style-src-attr 'unsafe-inline'/u);
  assert.doesNotMatch(headers, /script-src 'self'[^;]*'unsafe-inline'/u);
});

test('Cloudflare Pages applies the required security and cache headers', () => {
  const headers = generatePagesHeaders({ html, supabaseUrl: 'https://b3qco-project.supabase.co' });
  for (const header of [
    'Strict-Transport-Security: max-age=31536000',
    'X-Content-Type-Options: nosniff',
    'Referrer-Policy: strict-origin-when-cross-origin',
    'Permissions-Policy: camera=(), microphone=(), geolocation=()',
    'X-Frame-Options: DENY',
    "frame-ancestors 'none'",
    '/sw.js\n  Cache-Control: no-cache',
    '/workbox-*.js\n  Cache-Control: no-cache',
    '/registerSW.js\n  Cache-Control: no-cache',
    '/index.html\n  Cache-Control: no-cache',
    '/manifest.webmanifest\n  Cache-Control: no-cache',
    '/assets/*\n  Cache-Control: public, max-age=31536000, immutable',
  ])
    assert.ok(headers.includes(header), `missing header rule: ${header}`);
});

test('main Pages build must match the declared production project and a public key', () => {
  assert.doesNotThrow(() =>
    validateCloudflarePagesEnvironment({
      CF_PAGES: '1',
      CF_PAGES_BRANCH: 'main',
      VITE_SUPABASE_URL: 'https://production.supabase.co',
      LUNA_PRODUCTION_SUPABASE_URL: 'https://production.supabase.co/',
      VITE_SUPABASE_ANON_KEY: 'sb_publishable_public',
    }),
  );
  assert.throws(
    () =>
      validateCloudflarePagesEnvironment({
        CF_PAGES: '1',
        CF_PAGES_BRANCH: 'main',
        VITE_SUPABASE_URL: 'https://preview.supabase.co',
        LUNA_PRODUCTION_SUPABASE_URL: 'https://production.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'sb_publishable_public',
      }),
    /main branch must build against/u,
  );
});

test('preview Pages builds cannot target production or contain the service-role key', () => {
  assert.doesNotThrow(() =>
    validateCloudflarePagesEnvironment({
      CF_PAGES: '1',
      CF_PAGES_BRANCH: 'feature/example',
      VITE_SUPABASE_URL: 'https://rehearsal.supabase.co',
      LUNA_PRODUCTION_SUPABASE_URL: 'https://production.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'sb_publishable_public',
    }),
  );
  assert.throws(
    () =>
      validateCloudflarePagesEnvironment({
        CF_PAGES: '1',
        CF_PAGES_BRANCH: 'feature/example',
        VITE_SUPABASE_URL: 'https://production.supabase.co',
        LUNA_PRODUCTION_SUPABASE_URL: 'https://production.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'sb_publishable_public',
      }),
    /Preview branches must use an isolated/u,
  );
  assert.throws(
    () =>
      validateCloudflarePagesEnvironment({
        CF_PAGES: '1',
        CF_PAGES_BRANCH: 'main',
        VITE_SUPABASE_URL: 'https://production.supabase.co',
        LUNA_PRODUCTION_SUPABASE_URL: 'https://production.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'sb_secret_never_public',
      }),
    /publishable or legacy anon key/u,
  );
  assert.throws(
    () =>
      validateCloudflarePagesEnvironment({
        CF_PAGES: '1',
        CF_PAGES_BRANCH: 'main',
        VITE_SUPABASE_URL: 'https://production.supabase.co',
        LUNA_PRODUCTION_SUPABASE_URL: 'https://production.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'public-key',
        VITE_AVYL_E2E: 'true',
      }),
    /VITE_AVYL_E2E must be disabled/u,
  );
});

test('Pages builds reject unapproved Vite variables and private credentials in output', () => {
  assert.throws(
    () =>
      validateCloudflarePagesEnvironment({
        CF_PAGES: '1',
        CF_PAGES_BRANCH: 'main',
        VITE_SUPABASE_URL: 'https://production.supabase.co',
        LUNA_PRODUCTION_SUPABASE_URL: 'https://production.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'sb_publishable_public',
        VITE_SERVICE_ROLE_KEY: 'must-not-be-bundled',
      }),
    /Unexpected Vite variables/u,
  );
  assert.doesNotThrow(() =>
    assertNoPrivateCredentialsInBundle('const key = "sb_publishable_public";'),
  );
  assert.throws(
    () => assertNoPrivateCredentialsInBundle('const key = "sb_secret_private";'),
    /secret key prefix/u,
  );
  const serviceRoleJwt = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"role":"service_role"}').toString('base64url')}.signature`;
  assert.throws(() => assertNoPrivateCredentialsInBundle(serviceRoleJwt), /service-role JWT/u);
});

test('Cloudflare production headers reject non-HTTPS Supabase URLs', () => {
  assert.throws(
    () => generatePagesHeaders({ html, supabaseUrl: 'http://production.supabase.co' }),
    /must be an HTTPS URL/u,
  );
});
