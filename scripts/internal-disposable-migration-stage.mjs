import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function migrationFiles(directory) {
  const names = readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  if (names.some((name) => !/^\d{14}_.+\.sql$/u.test(name)))
    throw new Error('Refusing migration staging: malformed SQL migration filename.');
  const versions = names.map((name) => name.slice(0, 14));
  if (
    new Set(versions).size !== versions.length ||
    versions.some((version, index) => index > 0 && versions[index - 1] >= version)
  )
    throw new Error('Refusing migration staging: migration versions are duplicate or unordered.');
  return names;
}

function contentDigest(rows) {
  return createHash('sha256')
    .update(rows.map(({ name, sha256 }) => `${name} ${sha256}`).join('\n'))
    .digest('hex');
}

export function stagePendingMigrations({
  sourceDirectory,
  targetDirectory,
  expectedCount,
  expectedLatest,
  finalCount,
  finalLatest,
  expectedVersions,
}) {
  if (
    !Number.isInteger(expectedCount) ||
    expectedCount < 1 ||
    !Number.isInteger(finalCount) ||
    finalCount <= expectedCount ||
    !/^\d{14}$/u.test(expectedLatest) ||
    !/^\d{14}$/u.test(finalLatest) ||
    !Array.isArray(expectedVersions) ||
    expectedVersions.length !== expectedCount
  )
    throw new Error(
      'Refusing migration staging: explicit baseline and final manifest are required.',
    );

  const sourceRoot = resolve(sourceDirectory);
  const targetRoot = resolve(targetDirectory);
  const sourceNames = migrationFiles(sourceRoot);
  const targetNames = migrationFiles(targetRoot);
  if (
    sourceNames.length !== finalCount ||
    sourceNames.at(-1)?.slice(0, 14) !== finalLatest ||
    targetNames.length < expectedCount ||
    targetNames.length > finalCount ||
    targetNames.at(expectedCount - 1)?.slice(0, 14) !== expectedLatest
  )
    throw new Error(
      'Refusing migration staging: source or temporary migration count/head differs from expectations.',
    );

  const sourceRows = sourceNames.map((name) => {
    const path = resolve(sourceRoot, name);
    if (!lstatSync(path).isFile())
      throw new Error('Refusing migration staging: source migration is not a regular file.');
    const content = readFileSync(path);
    return { name, content, sha256: createHash('sha256').update(content).digest('hex') };
  });
  const sourceVersions = sourceRows.map(({ name }) => name.slice(0, 14));
  if (expectedVersions.some((version, index) => version !== sourceVersions[index]))
    throw new Error(
      'Refusing migration staging: live baseline versions differ from the canonical source prefix.',
    );

  for (let index = 0; index < targetNames.length; index += 1) {
    const source = sourceRows[index];
    const targetName = targetNames[index];
    const targetPath = resolve(targetRoot, targetName);
    if (targetName !== source.name || !lstatSync(targetPath).isFile())
      throw new Error(
        'Refusing migration staging: a temporary migration is not a regular canonical-prefix file.',
      );
    if (index < expectedCount && !readFileSync(targetPath).equals(source.content))
      throw new Error(
        'Refusing migration staging: an applied-prefix migration differs from the canonical source content.',
      );
  }

  for (let index = expectedCount; index < sourceRows.length; index += 1) {
    const row = sourceRows[index];
    const path = resolve(targetRoot, row.name);
    if (index < targetNames.length) writeFileSync(path, row.content, { mode: 0o600 });
    else writeFileSync(path, row.content, { flag: 'wx', mode: 0o600 });
  }

  const finalNames = migrationFiles(targetRoot);
  if (
    finalNames.length !== finalCount ||
    finalNames.some((name, index) => name !== sourceNames[index])
  )
    throw new Error(
      'Refusing migration staging: staged temporary chain differs from the canonical source chain.',
    );

  return {
    migrationCount: finalNames.length,
    latestMigration: finalLatest,
    contentManifestSha256: contentDigest(sourceRows),
    prefixContentManifestSha256: contentDigest(sourceRows.slice(0, expectedCount)),
  };
}
