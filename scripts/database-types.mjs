import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const target = resolve('apps/web/src/data/remote/database.types.ts');
const generatedRaw = execFileSync(
  'pnpm',
  ['exec', 'supabase', 'gen', 'types', 'typescript', '--local', '--schema', 'public'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
);
const normalize = (text) => text.replace(/[ \t]+(?=\r?$)/gm, '').replace(/(?:\r?\n)+$/, '') + '\n';
const generated = normalize(generatedRaw);

if (process.argv.includes('--write')) {
  writeFileSync(target, generated);
  console.log(`Generated ${target}`);
} else {
  const current = normalize(readFileSync(target, 'utf8'));
  if (current !== generated) {
    console.error('Generated Supabase types are out of date. Run pnpm supabase:types.');
    process.exitCode = 1;
  } else {
    console.log('Generated Supabase types match the local schema.');
  }
}
