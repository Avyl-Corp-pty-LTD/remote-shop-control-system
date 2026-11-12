import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.[cm]?[jt]sx?$/u.test(entry.name) || /\.(?:test|spec)\./u.test(entry.name)) return [];
    return [path];
  });
}

/**
 * Browser storage uses classified in the 11.6-F matrix after the inventory was frozen. In each
 * file, every localStorage/sessionStorage reference must be one of the listed calls, made with a
 * key identifier whose definition is pinned to its reviewed literal.
 */
const CLASSIFIED_STORAGE = [
  {
    // Device-wide Owner sidebar preference: 'expanded' | 'collapsed' only (C-DEV).
    path: 'apps/web/src/routes/owner/OwnerShell.tsx',
    call: /^localStorage\.(?:getItem\(sidebarPreferenceKey\)|setItem\(sidebarPreferenceKey,)/u,
    keyDefinition: [/\bconst sidebarPreferenceKey = 'luna\.owner\.sidebar';/u],
    bindings: {
      sidebarPreferenceKey: [
        (node) =>
          isTopLevelConst(node) &&
          ts.isStringLiteral(node.initializer) &&
          node.initializer.text === 'luna.owner.sidebar',
      ],
    },
    helperCalls: {},
  },
  {
    // Worker digital-sale draft with its in-flight attempt, so a reload retries the same
    // operation instead of risking a duplicate sale. The only sessionStorage use (C-ACT).
    path: 'apps/web/src/routes/worker/WorkerDigitalSalePanel.tsx',
    call: /^sessionStorage\.(?:getItem\(key\)|setItem\(key,)/u,
    keyDefinition: [
      /return `luna-digital-sale-draft:\$\{shopId\}:\$\{actorId\}`;/u,
      /\bconst key = worker\s*\?\s*draftStorageKey\(worker\.shopId, worker\.userId\)\s*:\s*'luna-digital-sale-draft:none';/u,
    ],
    bindings: {
      // readDraft's own parameter, and the component's draft key.
      key: [
        (node) =>
          ts.isParameter(node) &&
          ts.isFunctionDeclaration(node.parent) &&
          node.parent.name?.text === 'readDraft' &&
          ts.isSourceFile(node.parent.parent),
        (node) =>
          ts.isVariableDeclaration(node) &&
          isConst(node) &&
          normalised(node.initializer) ===
            "worker?draftStorageKey(worker.shopId,worker.userId):'luna-digital-sale-draft:none'",
      ],
      draftStorageKey: [(node) => ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent)],
      readDraft: [(node) => ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent)],
    },
    // readDraft reads sessionStorage with its parameter, so it may only receive the draft key.
    helperCalls: { readDraft: 'key' },
  },
];

const isConst = (node) =>
  ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const) !== 0;
const isTopLevelConst = (node) =>
  ts.isVariableDeclaration(node) &&
  isConst(node) &&
  ts.isVariableStatement(node.parent.parent) &&
  ts.isSourceFile(node.parent.parent.parent);
const normalised = (node) => (node ? node.getText().replace(/\s+/gu, '') : '');

/**
 * Binding-aware check: each classified name has exactly its reviewed declarations, so no nested
 * scope can shadow a storage key or helper, and each key-reading helper receives only the key.
 */
function classifiedBindingErrors(path, source, entry) {
  const errors = [];
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = new Map(Object.keys(entry.bindings).map((name) => [name, []]));
  const helperArguments = [];
  const visit = (node) => {
    const name = node.name;
    if (
      name &&
      ts.isIdentifier(name) &&
      declarations.has(name.text) &&
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node) ||
        ts.isImportClause(node) ||
        ts.isImportSpecifier(node) ||
        ts.isNamespaceImport(node) ||
        ts.isImportEqualsDeclaration(node) ||
        ts.isEnumDeclaration(node) ||
        ts.isModuleDeclaration(node))
    )
      declarations.get(name.text).push(node);
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      entry.helperCalls[node.expression.text]
    )
      helperArguments.push([node.expression.text, node.arguments.map((arg) => arg.getText())]);
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (const [name, reviewed] of Object.entries(entry.bindings)) {
    const found = declarations.get(name);
    const matched = reviewed.every((accept) => found.filter(accept).length === 1);
    if (!matched || found.length !== reviewed.length)
      errors.push(`${path} declares ${name} outside its reviewed bindings.`);
  }
  for (const [helper, args] of helperArguments)
    if (args.length !== 1 || args[0] !== entry.helperCalls[helper])
      errors.push(
        `${path} calls ${helper} with something other than ${entry.helperCalls[helper]}.`,
      );
  return errors;
}

export function validateSprint116DataMatrix({
  databaseSource,
  decisionSource,
  sources,
  viteConfig,
}) {
  const version = databaseSource.match(
    /this\.version\(15\)[\s\S]*?\.stores\(\{([\s\S]*?)\}\)[\s\S]*?\.upgrade\(/u,
  );
  if (!version) return ['Could not inspect the current Dexie schema version.'];
  const schemaTables = [...version[1].matchAll(/^\s{8}([A-Za-z][A-Za-z0-9]*):/gmu)].map(
    (match) => match[1],
  );
  const matrix = decisionSource.match(/## 11\.6-F\.[\s\S]*?(?=\n## 11\.6-G\.)/u)?.[0] ?? '';
  const errors = schemaTables
    .filter((table) => !matrix.includes(table))
    .map((table) => `Dexie table ${table} has no Sprint 11.6-F data-matrix row.`);

  const unclassifiedStorage = sources
    .filter(({ source }) => /(?:globalThis\.)?localStorage\s*\./u.test(source))
    .filter(
      ({ path }) =>
        ![
          'apps/web/src/auth/AccessProvider.tsx',
          'apps/web/src/features/sales/credit-client.ts',
        ].includes(path) && !CLASSIFIED_STORAGE.some((entry) => entry.path === path),
    );
  for (const { path } of unclassifiedStorage)
    errors.push(`localStorage access in ${path} is outside the frozen inventory.`);
  for (const { path, source } of sources) {
    const entry = CLASSIFIED_STORAGE.find((item) => item.path === path);
    if (!entry) {
      if (/sessionStorage\s*\./u.test(source))
        errors.push(`sessionStorage is used by production source outside the inventory (${path}).`);
      continue;
    }
    // Every storage reference in a classified file must be one exact call with the pinned key.
    for (const match of source.matchAll(/\b(?:localStorage|sessionStorage)\b/gu))
      if (!entry.call.test(source.slice(match.index)))
        errors.push(`Browser storage access in ${path} is outside its classified key.`);
    if (!entry.keyDefinition.every((pattern) => pattern.test(source)))
      errors.push(`The classified storage key in ${path} no longer has its reviewed definition.`);
    errors.push(...classifiedBindingErrors(path, source, entry));
  }
  if (!matrix.includes('luna.owner.sidebar') || !matrix.includes('luna-digital-sale-draft:'))
    errors.push('A classified browser storage key is missing from the matrix.');
  if (!matrix.includes('avyl-remote-shop-auth-v1'))
    errors.push('Supabase auth storage key is missing from the matrix.');
  if (!matrix.includes('avyl:access-snapshot:v1:') || !matrix.includes('avyl-credit-sale-status:'))
    errors.push('A documented legacy localStorage key is missing from the matrix.');
  if (!/runtimeCaching:\s*\[\s*\]/u.test(viteConfig))
    errors.push('Workbox runtime caching must remain empty.');
  if (/caches\.open\s*\(/u.test(sources.map(({ source }) => source).join('\n')))
    errors.push('Production source opens a Cache Storage cache.');
  return errors;
}

export function validateRepositoryDataMatrix(repositoryRoot = root) {
  const databaseSource = readFileSync(
    join(repositoryRoot, 'apps/web/src/data/local/database.ts'),
    'utf8',
  );
  const decisionSource = readFileSync(
    join(repositoryRoot, 'docs/decisions/SPRINT_11_WORKER_FLOW_DECISIONS.md'),
    'utf8',
  );
  const viteConfig = readFileSync(join(repositoryRoot, 'apps/web/vite.config.ts'), 'utf8');
  const sources = sourceFiles(join(repositoryRoot, 'apps/web/src'))
    .filter((path) => !path.includes('/e2e/'))
    .map((path) => ({
      path: relative(repositoryRoot, path),
      source: readFileSync(path, 'utf8'),
    }));
  return validateSprint116DataMatrix({ databaseSource, decisionSource, sources, viteConfig });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const errors = validateRepositoryDataMatrix();
  if (errors.length) {
    for (const error of errors) console.error(error);
    process.exitCode = 1;
  } else {
    console.log('Sprint 11.6 local data matrix and storage inventory are complete.');
  }
}
