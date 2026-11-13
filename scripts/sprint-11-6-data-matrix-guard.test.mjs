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
      '| `luna.registration.pending` | C-ACT |',
      '| `luna.first-shop.request-id` | C-ACT |',
      '| `luna-opening-float:` | C-ACT |',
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

const classifiedMatrix = [
  '## 11.6-F. Local data classification',
  '| `outbox` | C-ACT |',
  '| `avyl-remote-shop-auth-v1` | C-TOK |',
  '| `avyl:access-snapshot:v1:` and `avyl-credit-sale-status:` |',
  '| `luna.owner.sidebar` | C-DEV |',
  '| `luna-digital-sale-draft:` | C-ACT |',
  '| `luna.registration.pending` | C-ACT |',
  '| `luna.first-shop.request-id` | C-ACT |',
  '| `luna-opening-float:` | C-ACT |',
  '## 11.6-G. Logout',
].join('\n');
const checkStorage = (sources, matrix = classifiedMatrix) =>
  validateSprint116DataMatrix({
    databaseSource: `this.version(15).stores({\n        outbox: 'id',\n      }).upgrade(() => undefined);`,
    decisionSource: matrix,
    sources,
    viteConfig: 'runtimeCaching: []',
  }).join('\n');
const sidebarPath = 'apps/web/src/routes/owner/OwnerShell.tsx';
const sidebarSource = [
  "const sidebarPreferenceKey = 'luna.owner.sidebar';",
  "const open = window.localStorage.getItem(sidebarPreferenceKey) === 'expanded';",
  "window.localStorage.setItem(sidebarPreferenceKey, open ? 'expanded' : 'collapsed');",
].join('\n');
const draftPath = 'apps/web/src/routes/worker/WorkerDigitalSalePanel.tsx';
const draftSource = [
  'function draftStorageKey(shopId: string, actorId: string) {',
  '  return `luna-digital-sale-draft:${shopId}:${actorId}`;',
  '}',
  'function readDraft(key: string) {',
  '  return sessionStorage.getItem(key);',
  '}',
  'export function Panel() {',
  '  const key = worker',
  '    ? draftStorageKey(worker.shopId, worker.userId)',
  "    : 'luna-digital-sale-draft:none';",
  '  const draft = readDraft(key);',
  '  function update(next) {',
  '    sessionStorage.setItem(key, JSON.stringify(next));',
  '  }',
  '}',
].join('\n');
const sidebar = { path: sidebarPath, source: sidebarSource };
const draft = { path: draftPath, source: draftSource };

test('accepts only the classified sessionStorage draft and sidebar preference', () => {
  assert.equal(checkStorage([draft, sidebar]), '');
});

test('sessionStorage stays refused in every other production file', () => {
  assert.match(
    checkStorage([
      draft,
      { path: 'apps/web/src/new-feature.ts', source: 'sessionStorage.setItem("x", "y")' },
    ]),
    /sessionStorage is used by production source outside the inventory \(apps\/web\/src\/new-feature\.ts\)/u,
  );
});

test('an extra unrelated call next to an approved one is refused in each classified file', () => {
  assert.match(
    checkStorage([
      draft,
      { ...sidebar, source: `${sidebarSource}\nwindow.localStorage.setItem('shop-cache', data);` },
    ]),
    /Browser storage access in apps\/web\/src\/routes\/owner\/OwnerShell\.tsx is outside its classified key/u,
  );
  assert.match(
    checkStorage([
      sidebar,
      { ...draft, source: `${draftSource}\nsessionStorage.setItem('private-cache', data);` },
    ]),
    /Browser storage access in apps\/web\/src\/routes\/worker\/WorkerDigitalSalePanel\.tsx is outside its classified key/u,
  );
  // A classified file may not use the other storage API either.
  assert.match(
    checkStorage([
      draft,
      { ...sidebar, source: `${sidebarSource}\nsessionStorage.getItem(sidebarPreferenceKey);` },
    ]),
    /outside its classified key/u,
  );
});

test('aliasing or clearing storage in a classified file is refused', () => {
  assert.match(
    checkStorage([
      sidebar,
      {
        ...draft,
        source: `${draftSource}\nconst store = sessionStorage;\nstore.setItem('x', 'y');`,
      },
    ]),
    /outside its classified key/u,
  );
  assert.match(
    checkStorage([draft, { ...sidebar, source: `${sidebarSource}\nwindow.localStorage.clear();` }]),
    /outside its classified key/u,
  );
});

test('a changed key definition needs review', () => {
  assert.match(
    checkStorage([
      draft,
      { ...sidebar, source: sidebarSource.replace("'luna.owner.sidebar'", "'shop-data'") },
    ]),
    /no longer has its reviewed definition/u,
  );
  assert.match(
    checkStorage([
      sidebar,
      {
        ...draft,
        source: draftSource.replace('luna-digital-sale-draft:${shopId}', 'cache:${shopId}'),
      },
    ]),
    /no longer has its reviewed definition/u,
  );
});

test('both classified keys must stay documented in the 11.6-F matrix', () => {
  assert.match(
    checkStorage(
      [draft, sidebar],
      classifiedMatrix.replace('| `luna.owner.sidebar` | C-DEV |\n', ''),
    ),
    /classified browser storage key is missing/u,
  );
});

test('a shadowed storage key or helper is refused even with an accepted call shape', () => {
  const shadowed = /outside its reviewed bindings/u;
  // A nested block shadows the sidebar key with another value.
  assert.match(
    checkStorage([
      draft,
      {
        ...sidebar,
        source: `${sidebarSource}\n{ const sidebarPreferenceKey = 'shop-data'; window.localStorage.setItem(sidebarPreferenceKey, x); }`,
      },
    ]),
    shadowed,
  );
  // Nested const, arrow parameter and destructuring all shadow the draft key.
  for (const extra of [
    "function save() { const key = 'private-cache'; sessionStorage.setItem(key, data); }",
    'const write = (key) => sessionStorage.setItem(key, data);',
    'const { key } = other;',
    "const draftStorageKey = () => 'private-cache';",
  ])
    assert.match(
      checkStorage([sidebar, { ...draft, source: `${draftSource}\n${extra}` }]),
      shadowed,
    );
});

test('the draft reader may only receive the reviewed draft key', () => {
  assert.match(
    checkStorage([sidebar, { ...draft, source: `${draftSource}\nreadDraft('private-cache');` }]),
    /calls readDraft with something other than key/u,
  );
});

test('a reviewed storage binding cannot be reassigned', () => {
  const reassigned = /assigns to key; a reviewed storage binding must not be reassigned/u;
  for (const write of [
    "key = 'private-cache';",
    "key += ':shadow';",
    'key++;',
    "[key] = ['private-cache'];",
    "({ key } = { key: 'private-cache' });",
    "({ value: key } = { value: 'private-cache' });",
  ]) {
    const source = draftSource.replace(
      '  return sessionStorage.getItem(key);',
      `  ${write}\n  return sessionStorage.getItem(key);`,
    );
    assert.match(checkStorage([sidebar, { ...draft, source }]), reassigned, write);
  }
  // Writing a property that happens to be called key does not rebind the name.
  assert.equal(
    checkStorage([sidebar, { ...draft, source: `${draftSource}\nrecord.key = 'x';` }]),
    '',
  );
});

test('computed access on window, globalThis or self is refused in any production file', () => {
  for (const source of [
    "window['local' + 'Storage']['setItem']('x', 'y');",
    'globalThis[name].setItem("x", "y");',
    "self['sessionStorage'].getItem('x');",
  ])
    assert.match(
      checkStorage([draft, sidebar, { path: 'apps/web/src/feature.ts', source }]),
      /Computed property access on window\/globalThis\/self in apps\/web\/src\/feature\.ts/u,
      source,
    );
});

test('the registration, first-shop and opening-float keys pass only with their reviewed shapes', () => {
  const registration = {
    path: 'apps/web/src/features/setup/registration-session.ts',
    source: [
      "const pendingStorageKey = 'luna.registration.pending';",
      'export type PendingRegistration = { readonly email: string; readonly fullName: string };',
      'export function writePendingRegistration(value: PendingRegistration | null) {}',
      'const raw = sessionStorage.getItem(pendingStorageKey);',
      'sessionStorage.setItem(pendingStorageKey, JSON.stringify(value));',
      'sessionStorage.removeItem(pendingStorageKey);',
    ].join('\n'),
  };
  const firstShop = {
    path: 'apps/web/src/routes/setup/FirstRunPages.tsx',
    source: [
      "const firstShopRequestKey = 'luna.first-shop.request-id';",
      'let requestId = sessionStorage.getItem(firstShopRequestKey);',
      'sessionStorage.setItem(firstShopRequestKey, requestId);',
      'sessionStorage.removeItem(firstShopRequestKey);',
    ].join('\n'),
  };
  const float = {
    path: 'apps/web/src/routes/owner/OwnerOpeningFloat.tsx',
    source: [
      'function floatAttemptId(shopId, sessionId, amountCents) {',
      '  const key = `luna-opening-float:${shopId}:${sessionId}:${amountCents}`;',
      '  const saved = sessionStorage.getItem(key);',
      '  sessionStorage.setItem(key, id);',
      '}',
    ].join('\n'),
  };
  assert.equal(checkStorage([registration, firstShop, float]), '');
  // A password, another key or a changed key literal is refused.
  assert.match(
    checkStorage([
      {
        ...registration,
        source: `${registration.source}\nsessionStorage.setItem('pw', password);`,
      },
    ]),
    /Browser storage access in apps\/web\/src\/features\/setup\/registration-session\.ts is outside its classified key/u,
  );
  assert.match(
    checkStorage([
      {
        ...firstShop,
        source: firstShop.source.replace('luna.first-shop.request-id', 'shop-cache'),
      },
    ]),
    /classified storage key in apps\/web\/src\/routes\/setup\/FirstRunPages\.tsx no longer has its reviewed definition/u,
  );
  assert.match(
    checkStorage([
      { ...float, source: float.source.replace('function floatAttemptId', 'function other') },
    ]),
    /OwnerOpeningFloat\.tsx declares (key|floatAttemptId) outside its reviewed bindings/u,
  );
  // A duplicate of an allowed call, or a widened stored shape, is refused.
  assert.match(
    checkStorage([
      {
        ...registration,
        source: `${registration.source}\nwindow.sessionStorage.getItem(pendingStorageKey);`,
      },
    ]),
    /registration-session\.ts has 4 browser storage references; 3 are reviewed/u,
  );
  assert.match(
    checkStorage([
      {
        ...registration,
        source: registration.source.replace(
          'readonly fullName: string',
          'readonly fullName: string; readonly password: string',
        ),
      },
    ]),
    /classified storage key in apps\/web\/src\/features\/setup\/registration-session\.ts no longer has its reviewed definition/u,
  );
  // Each new key must also stay documented in the 11.6-F matrix.
  assert.match(
    checkStorage([registration], classifiedMatrix.replace('luna.registration.pending', 'x')),
    /A classified browser storage key is missing from the matrix/u,
  );
});
