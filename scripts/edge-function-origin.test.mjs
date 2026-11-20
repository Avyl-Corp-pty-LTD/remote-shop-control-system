import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allowedRequestOrigin,
  configuredOrigins,
  isLocalDevelopment,
  redirectOrigin,
} from '../supabase/functions/_shared/origin.ts';

const prod = { allowed: 'https://app.example.co.za', supabaseUrl: 'https://abcd.supabase.co' };
const local = { allowed: undefined, supabaseUrl: 'http://kong:8000' };

test('production accepts only the exact configured origin or origins', () => {
  assert.equal(
    allowedRequestOrigin('https://app.example.co.za', prod),
    'https://app.example.co.za',
  );
  assert.equal(
    allowedRequestOrigin('https://app.example.co.za/', prod),
    'https://app.example.co.za',
  );
  for (const bad of [
    'https://evil.example.com',
    'http://app.example.co.za',
    'https://app.example.co.za.evil.com',
    'https://sub.app.example.co.za',
    'http://127.0.0.1:5173',
    'http://localhost:5199',
    'null',
    '',
    null,
    undefined,
  ])
    assert.equal(allowedRequestOrigin(bad, prod), null, String(bad));
  const two = { ...prod, allowed: 'https://app.example.co.za, https://staging.example.co.za' };
  assert.equal(
    allowedRequestOrigin('https://staging.example.co.za', two),
    'https://staging.example.co.za',
  );
  assert.deepEqual(configuredOrigins('https://a.test,not a url,ftp://b.test'), ['https://a.test']);
});

test('no configuration in production means nothing is allowed', () => {
  assert.equal(
    allowedRequestOrigin('https://app.example.co.za', { supabaseUrl: 'https://abcd.supabase.co' }),
    null,
  );
  assert.equal(
    allowedRequestOrigin('http://127.0.0.1:5173', { supabaseUrl: 'https://abcd.supabase.co' }),
    null,
  );
});

test('local development accepts loopback origins on any port, and only those', () => {
  for (const ok of [
    'http://127.0.0.1:5173',
    'http://127.0.0.1:5299',
    'http://localhost:4173',
    'http://[::1]:3000',
  ])
    assert.equal(allowedRequestOrigin(ok, local), new URL(ok).origin);
  for (const bad of [
    'https://127.0.0.1:5173',
    'http://192.168.1.20:5173',
    'http://evil.example.com',
    'http://127.0.0.1.evil.com:5173',
  ])
    assert.equal(allowedRequestOrigin(bad, local), null, bad);
});

test('local development mode is recognised only from a local API address', () => {
  for (const url of [
    'http://kong:8000',
    'http://127.0.0.1:54321',
    'http://localhost:54321',
    'http://host.docker.internal:54321',
  ])
    assert.equal(isLocalDevelopment(url), true, url);
  for (const url of [
    'https://abcd.supabase.co',
    'https://api.example.co.za',
    'http://10.0.0.5:8000',
    '',
    undefined,
  ])
    assert.equal(isLocalDevelopment(url), false, String(url));
  // A hosted project is never in local mode, even if someone sets a loopback origin in the list.
  assert.equal(
    allowedRequestOrigin('http://127.0.0.1:5199', {
      allowed: 'https://app.example.co.za',
      supabaseUrl: 'https://abcd.supabase.co',
    }),
    null,
  );
});

test('emailed links return to the configured origin, or to the local caller in development', () => {
  assert.equal(redirectOrigin('https://app.example.co.za', prod), 'https://app.example.co.za');
  const two = { ...prod, allowed: 'https://a.test,https://b.test' };
  assert.equal(redirectOrigin('https://b.test', two), 'https://b.test');
  assert.equal(redirectOrigin('http://127.0.0.1:5299', local), 'http://127.0.0.1:5299');
  // Local caller with a configured production origin: the link still goes to the configured one.
  assert.equal(
    redirectOrigin('http://127.0.0.1:5299', {
      allowed: 'https://a.test',
      supabaseUrl: 'http://kong:8000',
    }),
    'https://a.test',
  );
});
