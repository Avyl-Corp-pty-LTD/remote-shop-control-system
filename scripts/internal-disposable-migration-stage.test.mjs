import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { stagePendingMigrations } from './internal-disposable-migration-stage.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'rcss-migration-stage-'));
  const sourceDirectory = join(root, 'source');
  const targetDirectory = join(root, 'target');
  mkdirSync(sourceDirectory);
  mkdirSync(targetDirectory);
  const names = [
    '20261005000000_first.sql',
    '20261006000000_second.sql',
    '20261007000000_third.sql',
  ];
  names.forEach((name, index) =>
    writeFileSync(join(sourceDirectory, name), `migration ${index + 1}\n`),
  );
  writeFileSync(join(targetDirectory, names[0]), readFileSync(join(sourceDirectory, names[0])));
  writeFileSync(join(targetDirectory, names[1]), readFileSync(join(sourceDirectory, names[1])));
  return { root, sourceDirectory, targetDirectory, names };
}

test('stages only the missing suffix after verifying the exact applied prefix', (context) => {
  const state = fixture();
  context.after(() => rmSync(state.root, { recursive: true, force: true }));
  const result = stagePendingMigrations({
    sourceDirectory: state.sourceDirectory,
    targetDirectory: state.targetDirectory,
    expectedCount: 2,
    expectedLatest: state.names[1].slice(0, 14),
    finalCount: 3,
    finalLatest: state.names[2].slice(0, 14),
    expectedVersions: state.names.slice(0, 2).map((name) => name.slice(0, 14)),
  });
  assert.equal(result.migrationCount, 3);
  assert.equal(readFileSync(join(state.targetDirectory, state.names[2]), 'utf8'), 'migration 3\n');
});

test('rejects a changed applied prefix without overwriting it', (context) => {
  const state = fixture();
  context.after(() => rmSync(state.root, { recursive: true, force: true }));
  writeFileSync(join(state.targetDirectory, state.names[0]), 'changed prefix\n');
  assert.throws(
    () =>
      stagePendingMigrations({
        sourceDirectory: state.sourceDirectory,
        targetDirectory: state.targetDirectory,
        expectedCount: 2,
        expectedLatest: state.names[1].slice(0, 14),
        finalCount: 3,
        finalLatest: state.names[2].slice(0, 14),
        expectedVersions: state.names.slice(0, 2).map((name) => name.slice(0, 14)),
      }),
    /applied-prefix migration differs/u,
  );
  assert.equal(
    readFileSync(join(state.targetDirectory, state.names[0]), 'utf8'),
    'changed prefix\n',
  );
});

test('refreshes only the unapplied suffix to the current candidate', (context) => {
  const state = fixture();
  context.after(() => rmSync(state.root, { recursive: true, force: true }));
  writeFileSync(join(state.targetDirectory, state.names[2]), 'different candidate\n');
  const result = stagePendingMigrations({
    sourceDirectory: state.sourceDirectory,
    targetDirectory: state.targetDirectory,
    expectedCount: 2,
    expectedLatest: state.names[1].slice(0, 14),
    finalCount: 3,
    finalLatest: state.names[2].slice(0, 14),
    expectedVersions: state.names.slice(0, 2).map((name) => name.slice(0, 14)),
  });
  assert.equal(result.migrationCount, 3);
  assert.equal(readFileSync(join(state.targetDirectory, state.names[2]), 'utf8'), 'migration 3\n');
});
