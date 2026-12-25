import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function normalizeOrigin(value, label, { requireHttps = false } = {}) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid HTTPS URL.`);
  }
  const localHttp =
    parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (
    (parsed.protocol !== 'https:' && !(localHttp && !requireHttps)) ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error(`${label} must be an HTTPS URL without embedded credentials.`);
  }
  return parsed.origin;
}

function isSafeSupabaseBrowserKey(value) {
  if (value.startsWith('sb_publishable_')) return true;
  if (value.startsWith('sb_secret_')) return false;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload.role === 'anon';
  } catch {
    return false;
  }
}

export function validateCloudflarePagesEnvironment(env) {
  if (env.CF_PAGES !== '1') return;

  const allowedViteVariables = new Set([
    'VITE_SUPABASE_URL',
    'VITE_SUPABASE_ANON_KEY',
    'VITE_AVYL_E2E',
  ]);
  const unexpectedViteVariables = Object.keys(env).filter(
    (name) => name.startsWith('VITE_') && !allowedViteVariables.has(name),
  );
  if (unexpectedViteVariables.length) {
    throw new Error(
      `Unexpected Vite variables may expose secrets: ${unexpectedViteVariables.join(', ')}.`,
    );
  }

  const branch = env.CF_PAGES_BRANCH;
  if (!branch) throw new Error('Cloudflare Pages did not provide CF_PAGES_BRANCH.');
  if (env.VITE_AVYL_E2E === 'true') {
    throw new Error('VITE_AVYL_E2E must be disabled for every Cloudflare Pages deployment.');
  }

  const configuredUrl = normalizeOrigin(env.VITE_SUPABASE_URL ?? '', 'VITE_SUPABASE_URL', {
    requireHttps: true,
  });
  const productionUrl = normalizeOrigin(
    env.LUNA_PRODUCTION_SUPABASE_URL ?? '',
    'LUNA_PRODUCTION_SUPABASE_URL',
    { requireHttps: true },
  );
  if (!isSafeSupabaseBrowserKey(env.VITE_SUPABASE_ANON_KEY ?? '')) {
    throw new Error('VITE_SUPABASE_ANON_KEY must be a Supabase publishable or legacy anon key.');
  }

  if (branch === 'main' && configuredUrl !== productionUrl) {
    throw new Error('The main branch must build against LUNA_PRODUCTION_SUPABASE_URL.');
  }
  if (branch !== 'main' && configuredUrl === productionUrl) {
    throw new Error('Preview branches must use an isolated Supabase project, not production.');
  }
}

export function assertNoPrivateCredentialsInBundle(contents) {
  if (/sb_secret_[A-Za-z0-9_-]+/u.test(contents)) {
    throw new Error('A Supabase secret key prefix was found in the public build.');
  }
  const jwtPattern = /\b(eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/gu;
  for (const match of contents.matchAll(jwtPattern)) {
    try {
      const payload = JSON.parse(Buffer.from(match[1].split('.')[1], 'base64url').toString('utf8'));
      if (payload.role === 'service_role') {
        throw new Error('A service-role JWT was found in the public build.');
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('service-role JWT')) throw error;
    }
  }
}

function inlineResourceHashes(html, tagName) {
  const pattern = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}\\s*>`, 'giu');
  const hashes = [];
  for (const match of html.matchAll(pattern)) {
    if (!match[1].trim()) continue;
    const digest = createHash('sha256').update(match[1], 'utf8').digest('base64');
    hashes.push(`'sha256-${digest}'`);
  }
  return [...new Set(hashes)].sort();
}

export function generatePagesHeaders({ html, supabaseUrl }) {
  const supabaseOrigin = supabaseUrl
    ? normalizeOrigin(supabaseUrl, 'VITE_SUPABASE_URL')
    : 'https://*.supabase.co';
  const realtimeOrigin = supabaseOrigin.replace(/^https:/u, 'wss:');
  const scriptHashes = inlineResourceHashes(html, 'script');
  const styleHashes = inlineResourceHashes(html, 'style');
  const scriptSources = ["'self'", ...scriptHashes].join(' ');
  const styleSources = ["'self'", ...styleHashes].join(' ');
  const csp = [
    "default-src 'self'",
    `script-src ${scriptSources}`,
    "script-src-attr 'none'",
    `style-src ${styleSources}`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${supabaseOrigin} ${realtimeOrigin}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    'upgrade-insecure-requests',
  ].join('; ');

  const lines = [
    '/*',
    '  Strict-Transport-Security: max-age=31536000',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
    '  X-Frame-Options: DENY',
    `  Content-Security-Policy: ${csp}`,
    '',
    '/sw.js',
    '  Cache-Control: no-cache',
    '',
    '/workbox-*.js',
    '  Cache-Control: no-cache',
    '',
    '/registerSW.js',
    '  Cache-Control: no-cache',
    '',
    '/index.html',
    '  Cache-Control: no-cache',
    '',
    '/manifest.webmanifest',
    '  Cache-Control: no-cache',
    '',
    '/assets/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '',
  ];

  const output = `${lines.join('\n')}\n`;
  for (const line of output.split('\n')) {
    if (line.length > 2000)
      throw new Error('A Cloudflare Pages _headers line exceeds 2,000 characters.');
  }
  return output;
}

async function main() {
  const outputDirectory = process.argv[2];
  if (!outputDirectory)
    throw new Error('Usage: node generate-cloudflare-pages-headers.mjs <build-output-directory>');
  validateCloudflarePagesEnvironment(process.env);
  const html = await readFile(resolve(outputDirectory, 'index.html'), 'utf8');
  const files = await readdir(outputDirectory, { recursive: true, withFileTypes: true });
  for (const file of files) {
    if (!file.isFile() || !/\.(?:html|js|css|json|webmanifest|svg)$/u.test(file.name)) continue;
    const contents = await readFile(resolve(file.parentPath, file.name), 'utf8');
    assertNoPrivateCredentialsInBundle(contents);
  }
  const headers = generatePagesHeaders({ html, supabaseUrl: process.env.VITE_SUPABASE_URL });
  await writeFile(resolve(outputDirectory, '_headers'), headers, 'utf8');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
