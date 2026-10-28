import assert from 'node:assert/strict';
import test from 'node:test';
import { withCommittedFixture } from './with-committed-fixture.mjs';

test('committed fixture cleanup runs after successful assertions', async () => {
  const calls = [];
  const result = await withCommittedFixture({
    create: async () => calls.push('create'),
    exercise: async () => {
      calls.push('exercise');
      return 'assertions-passed';
    },
    cleanup: async () => calls.push('cleanup'),
    assertClean: async () => calls.push('assert-clean'),
  });

  assert.equal(result, 'assertions-passed');
  assert.deepEqual(calls, ['create', 'exercise', 'cleanup', 'assert-clean']);
});

test('committed fixture cleanup runs after assertion failure and preserves its cause', async () => {
  const calls = [];
  const assertionError = new Error('security assertion failed');

  await assert.rejects(
    withCommittedFixture({
      create: async () => calls.push('create'),
      exercise: async () => {
        calls.push('exercise');
        throw assertionError;
      },
      cleanup: async () => calls.push('cleanup'),
      assertClean: async () => calls.push('assert-clean'),
    }),
    (error) => error === assertionError,
  );

  assert.deepEqual(calls, ['create', 'exercise', 'cleanup', 'assert-clean']);
});

test('cleanup failure is reported with the original assertion failure', async () => {
  const assertionError = new Error('security assertion failed');
  const cleanupError = new Error('fixture cleanup failed');

  await assert.rejects(
    withCommittedFixture({
      create: async () => {},
      exercise: async () => {
        throw assertionError;
      },
      cleanup: async () => {
        throw cleanupError;
      },
      assertClean: async () => {},
    }),
    (error) =>
      error instanceof AggregateError &&
      error.errors.includes(assertionError) &&
      error.errors.includes(cleanupError),
  );
});

test('cleanup also runs when fixture creation returns an uncertain error', async () => {
  const calls = [];
  const createError = new Error('client lost response after commit');

  await assert.rejects(
    withCommittedFixture({
      create: async () => {
        calls.push('create');
        throw createError;
      },
      exercise: async () => calls.push('exercise'),
      cleanup: async () => calls.push('cleanup'),
      assertClean: async () => calls.push('assert-clean'),
    }),
    (error) => error === createError,
  );

  assert.deepEqual(calls, ['create', 'cleanup', 'assert-clean']);
});
