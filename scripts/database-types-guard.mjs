import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function normalizeGeneratedTypes(text) {
  return text.replace(/[ \t]+(?=\r?$)/gm, '').replace(/(?:\r?\n)+$/, '') + '\n';
}

export function databaseTypesMatch(current, generated) {
  return normalizeGeneratedTypes(current) === normalizeGeneratedTypes(generated);
}

function withoutSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\r\n]*/g, '');
}

export function extractPublicFunctionDeclarations(sql) {
  const source = withoutSqlComments(sql);
  const declaration =
    /\bcreate\s+(?:or\s+replace\s+)?function\s+public\s*\.\s*("(?:""|[^"])*"|[a-z_][a-z0-9_$]*)\s*\(/gi;
  const functions = [];

  for (const match of source.matchAll(declaration)) {
    const rawName = match[1];
    const name = rawName.startsWith('"')
      ? rawName.slice(1, -1).replaceAll('""', '"')
      : rawName.toLowerCase();
    functions.push(name);
  }

  return functions;
}

export function readLocalFixtureFunctions(localDirectory) {
  const definitions = [];
  for (const entry of readdirSync(localDirectory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.setup.sql')) continue;

    const source = `supabase/local/${entry.name}`;
    const sql = readFileSync(join(localDirectory, entry.name), 'utf8');
    for (const name of extractPublicFunctionDeclarations(sql)) {
      definitions.push({ name, source });
    }
  }
  return definitions;
}

export function findFixtureFunctionsInGeneratedTypes(generatedTypes, definitions) {
  const names = new Set(definitions.map(({ name }) => name));
  return [...names].sort().filter((name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-zA-Z0-9_$])${escaped}(?=\\s*:)`, 'm').test(generatedTypes);
  });
}

export function assertNoFixtureFunctionsInGeneratedTypes(generatedTypes, definitions) {
  const found = findFixtureFunctionsInGeneratedTypes(generatedTypes, definitions);
  if (found.length === 0) return;

  const details = found.map((name) => {
    const sources = [
      ...new Set(definitions.filter((item) => item.name === name).map((item) => item.source)),
    ];
    return `${name} (${sources.join(', ')})`;
  });
  throw new Error(
    `Generated Supabase application types include public functions declared by local test fixtures: ${details.join('; ')}. Reset to canonical migrations before generating or checking types.`,
  );
}
