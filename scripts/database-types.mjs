import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertNoFixtureFunctionsInGeneratedTypes,
  databaseTypesMatch,
  normalizeGeneratedTypes,
  readLocalFixtureFunctions,
} from './database-types-guard.mjs';

const target = resolve('apps/web/src/data/remote/database.types.ts');
// Under the disposable guard the verified workdir selects the stack to introspect.
const workdirArgs = process.env.RCSS_TEST_WORKDIR
  ? ['--workdir', process.env.RCSS_TEST_WORKDIR]
  : [];
const generatedRaw = execFileSync(
  'pnpm',
  [
    'exec',
    'supabase',
    ...workdirArgs,
    'gen',
    'types',
    'typescript',
    '--local',
    '--schema',
    'public',
  ],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
);
// Fail closed if local API test fixtures have added public RPCs to the schema.
// This protects both --write and drift-check mode without hiding the contamination.
assertNoFixtureFunctionsInGeneratedTypes(
  generatedRaw,
  readLocalFixtureFunctions(resolve('supabase/local')),
);
const generated = normalizeGeneratedTypes(generatedRaw);

if (process.argv.includes('--write')) {
  writeFileSync(target, generated);
  console.log(`Generated ${target}`);
} else {
  const current = readFileSync(target, 'utf8');
  if (!databaseTypesMatch(current, generated)) {
    console.error('Generated Supabase types are out of date. Run pnpm supabase:types.');
    process.exitCode = 1;
  } else {
    console.log('Generated Supabase types match the local schema.');
  }
}
