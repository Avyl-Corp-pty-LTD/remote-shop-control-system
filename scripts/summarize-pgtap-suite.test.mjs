import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { summarizePgtapSuite } from './summarize-pgtap-suite.mjs';

const passingTap = `BEGIN;
 ok 1 - first assertion
 ok 2 - second assertion
 finish
 1..2
ROLLBACK;
`;

test('counts TAP assertions and accepts only a complete passing log with exit 0', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pgtap-summary-pass-'));
  try {
    const logPath = join(directory, 'suite.log');
    await writeFile(logPath, passingTap);
    const result = await summarizePgtapSuite({ suite: '130', logPath, exitCode: 0 });
    assert.equal(result.status, 'PASS');
    assert.equal(result.plannedAssertions, 2);
    assert.equal(result.assertions, 2);
    assert.equal(result.passed, 2);
    assert.equal(result.failures, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('negative TAP fixture detects not ok even when plan count and process exit look successful', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pgtap-summary-fail-'));
  try {
    const logPath = join(directory, 'deliberately-failing.tap');
    await writeFile(
      logPath,
      `BEGIN;\n ok 1 - good\n not ok 2 - deliberately failing\n finish\n 1..2\nROLLBACK;\n`,
    );
    const result = await summarizePgtapSuite({ suite: 'negative-self-test', logPath, exitCode: 0 });
    assert.equal(result.status, 'FAIL');
    assert.equal(result.assertions, 2);
    assert.equal(result.passed, 1);
    assert.equal(result.failures, 1);
    assert.match(result.issues.join(' '), /TAP contains 1 not ok assertion/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('detects every line-starting not ok even when its TAP assertion number is malformed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pgtap-summary-malformed-not-ok-'));
  try {
    const logPath = join(directory, 'malformed-failure.tap');
    await writeFile(logPath, ` not ok - malformed but still a failure\n 1..1\n`);
    const result = await summarizePgtapSuite({
      suite: 'malformed-negative-self-test',
      logPath,
      exitCode: 0,
    });
    assert.equal(result.status, 'FAIL');
    assert.equal(result.failures, 1);
    assert.match(result.issues.join(' '), /TAP contains 1 not ok assertion/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('nonzero psql exit cannot be summarized as PASS', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pgtap-summary-exit-'));
  try {
    const logPath = join(directory, 'suite.log');
    await writeFile(logPath, passingTap);
    const result = await summarizePgtapSuite({ suite: 'exit-failure', logPath, exitCode: 2 });
    assert.equal(result.status, 'FAIL');
    assert.match(result.issues.join(' '), /process exit code 2/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('missing log is an error, not a zero-assertion pass', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pgtap-summary-missing-'));
  try {
    const result = await summarizePgtapSuite({
      suite: 'missing-log',
      logPath: join(directory, 'absent.log'),
      exitCode: 0,
    });
    assert.equal(result.status, 'FAIL');
    assert.match(result.issues.join(' '), /log file is missing/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
