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
      '| `luna.owner.sidebar` | C-DEV |',
      '| `luna-digital-sale-draft:` | C-ACT |',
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
  assert.deepEqual(validateSprint116DataMatrix(base), []);
});

test('accepts only the classified sessionStorage draft and sidebar preference', () => {
  const decisionSource = [
    '## 11.6-F. Local data classification',
    '| `outbox` | C-ACT |',
    '| `avyl-remote-shop-auth-v1` | C-TOK |',
    '| `avyl:access-snapshot:v1:` and `avyl-credit-sale-status:` |',
    '| `luna.owner.sidebar` | C-DEV |',
    '| `luna-digital-sale-draft:` | C-ACT |',
    '## 11.6-G. Logout',
  ].join('\n');
  const check = (sources, matrix = decisionSource) =>
    validateSprint116DataMatrix({
      databaseSource: `this.version(15).stores({\n        outbox: 'id',\n      }).upgrade(() => undefined);`,
      decisionSource: matrix,
      sources,
      viteConfig: 'runtimeCaching: []',
    });
  const draft = {
    path: 'apps/web/src/routes/worker/WorkerDigitalSalePanel.tsx',
    source: 'sessionStorage.getItem(`luna-digital-sale-draft:${shop}:${actor}`)',
  };
  const sidebar = {
    path: 'apps/web/src/routes/owner/OwnerShell.tsx',
    source: "window.localStorage.getItem('luna.owner.sidebar')",
  };
  assert.deepEqual(check([draft, sidebar]), []);
  // sessionStorage stays frozen everywhere else, and for any other key in the draft panel.
  assert.ok(
    check([{ path: 'apps/web/src/new-feature.ts', source: 'sessionStorage.setItem("x", "y")' }])
      .join('\n')
      .includes('sessionStorage is used by production source outside the inventory'),
  );
  assert.ok(
    check([{ ...draft, source: 'sessionStorage.setItem("private-cache", "y")' }])
      .join('\n')
      .includes('outside the inventory'),
  );
  // Both keys must stay documented in the 11.6-F matrix.
  assert.ok(
    check([draft, sidebar], decisionSource.replace('| `luna.owner.sidebar` | C-DEV |\n', ''))
      .join('\n')
      .includes('classified browser storage key is missing'),
  );
});
