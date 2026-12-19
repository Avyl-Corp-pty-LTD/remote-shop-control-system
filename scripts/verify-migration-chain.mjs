import { readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function inspectMigrationChain(directory) {
  const files = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  const versions = files.map((name) => name.match(/^(\d{14})_.+\.sql$/u)?.[1] ?? null);
  if (versions.some((version) => version === null)) {
    throw new Error('Every migration must start with a 14-digit version and an underscore.');
  }
  if (new Set(versions).size !== versions.length) {
    throw new Error('Migration versions must be unique.');
  }
  return {
    count: files.length,
    first: files[0] ?? null,
    final: files.at(-1) ?? null,
    versions,
    ordered: versions.every((version, index) => index === 0 || versions[index - 1] < version),
  };
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const chain = await inspectMigrationChain(resolve(root, 'supabase/migrations'));
  if (!chain.ordered)
    throw new Error('Migration files are not in strictly increasing version order.');
  process.stdout.write(
    `Migration chain: ${chain.count} unique, ordered files\nFirst: ${chain.first}\nFinal: ${chain.final}\n`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
