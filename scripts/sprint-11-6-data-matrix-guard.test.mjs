import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validateRepositoryDataMatrix,
  validateSprint116DataMatrix,
} from './sprint-11-6-data-matrix-guard.mjs';

test('classifies every current Dexie table and frozen browser storage path', () => {
  assert.deepEqual(validateRepositoryDataMatrix(), []);
});

test('rejects an unclassified Dexie table, storage key and runtime cache', () => {
  const base = {
    databaseSource: `this.version(15).stores({\n        outbox: 'id',\n        authContexts: 'id',\n      }).upgrade(() => undefined);`,
    decisionSource: [
      '## 11.6-F. Local data classification',
      '| `outbox` | C-ACT |',
      '| `authContexts` | C-AUTH |',
      '| `avyl-remote-shop-auth-v1` | C-TOK |',
      '| `avyl:access-snapshot:v1:` and `avyl-credit-sale-status:` |',
      '## 11.6-G. Logout',
    ].join('\n'),
    sources: [
      {
        path: 'apps/web/src/auth/AccessProvider.tsx',
        source: "localStorage.removeItem('avyl-remote-shop-auth-v1')",
      },
    ],
    viteConfig: 'runtimeCaching: []',
  };
  const mutated = validateSprint116DataMatrix({
    ...base,
    databaseSource: base.databaseSource.replace(
      "authContexts: 'id'",
      "authContexts: 'id',\n        newPrivateStore: 'id'",
    ),
    sources: [
      ...base.sources,
      {
        path: 'apps/web/src/new-feature.ts',
        source: "localStorage.setItem('private', 'x'); sessionStorage.setItem('private', 'x')",
      },
      { path: 'apps/web/src/offline-cache.ts', source: 'caches.open("api")' },
    ],
    viteConfig: 'runtimeCaching: [{ urlPattern: /api/ }]',
  });
  assert.ok(mutated.some((error) => error.includes('newPrivateStore')));
  assert.ok(mutated.some((error) => error.includes('localStorage access')));
  assert.ok(mutated.some((error) => error.includes('sessionStorage')));
  assert.ok(mutated.some((error) => error.includes('runtime caching')));
  assert.ok(mutated.some((error) => error.includes('Cache Storage')));
});
