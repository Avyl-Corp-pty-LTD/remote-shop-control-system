import assert from 'node:assert/strict';
import test from 'node:test';
import { requireLocalUrl } from './local-supabase-env.mjs';

test('accepts this project local API URL', () => {
  assert.equal(requireLocalUrl('http://127.0.0.1:54331'), 'http://127.0.0.1:54331');
  assert.equal(requireLocalUrl('http://localhost:54331/'), 'http://localhost:54331');
});

test('rejects another local Supabase port', () => {
  assert.throws(() => requireLocalUrl('http://127.0.0.1:54321'), /port 54331/);
});

test('rejects remote, malformed, and fake-loopback targets', () => {
  for (const url of [
    'https://project.supabase.co',
    'http://127.0.0.1.evil:54331',
    'http://localhost.evil:54331',
    'http://user@127.0.0.1:54331',
    'not a URL',
  ]) {
    assert.throws(() => requireLocalUrl(url), /valid local Supabase URL|port 54331/);
  }
});
