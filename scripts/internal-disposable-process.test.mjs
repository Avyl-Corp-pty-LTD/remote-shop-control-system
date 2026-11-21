import assert from 'node:assert/strict';
import test from 'node:test';
import { runBoundedProcess } from './internal-disposable-process.mjs';

test('bounded process captures trailing stdout and stderr after both streams close', async () => {
  await assert.rejects(
    runBoundedProcess(
      process.execPath,
      [
        '-e',
        "process.stdout.write('stdout-start'); process.stderr.write('stderr-start'); setTimeout(() => { process.stdout.write('-stdout-tail'); process.stderr.write('-stderr-tail'); process.exit(7); }, 30)",
      ],
      { timeoutMs: 2_000 },
    ),
    (error) => {
      assert.equal(error.subprocess.exitCode, 7);
      assert.equal(error.subprocess.signal, null);
      assert.equal(error.subprocess.timedOut, false);
      assert.equal(error.subprocess.stdout, 'stdout-start-stdout-tail');
      assert.equal(error.subprocess.stderr, 'stderr-start-stderr-tail');
      return true;
    },
  );
});

test('bounded process reports timeout and terminates its child process group', async () => {
  await assert.rejects(
    runBoundedProcess(
      process.execPath,
      ['-e', "process.stdout.write('waiting'); setInterval(() => {}, 1000)"],
      {
        timeoutMs: 50,
      },
    ),
    (error) => {
      assert.equal(error.subprocess.exitCode, null);
      assert.ok(error.subprocess.signal);
      assert.equal(error.subprocess.timedOut, true);
      return true;
    },
  );
});
