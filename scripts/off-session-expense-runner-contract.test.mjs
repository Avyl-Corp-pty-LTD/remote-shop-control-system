import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OUTCOME_MARKER,
  OutcomeUncertainError,
  interpretPsqlOutcome,
  parseOperationResponse,
  runConcurrentOperations,
} from './off-session-expense-concurrency.test.mjs';

const operationId = '10000000-0000-4000-8000-000000000001';
const response = (changes = {}) => ({
  state: 'accepted',
  replayed: false,
  operationId,
  businessDate: '2026-11-04',
  recordedAt: '2026-11-04T06:00:00.000Z',
  ...changes,
});
const row = (value = response()) => `${OUTCOME_MARKER}${JSON.stringify(value)}`;

test('accepts one marker-prefixed response that is followed by psql command tags', () => {
  const parsed = parseOperationResponse(`${row()}\nCOMMIT\nRESET\nDO`, operationId);
  assert.deepEqual(parsed, response());
});

test('notices and JSON-looking claims echoes do not alter marked response selection', () => {
  const output = `NOTICE: harmless notice\n{"sub":"${operationId}","role":"authenticated"}\n${row()}\nCOMMIT`;
  assert.deepEqual(parseOperationResponse(output, operationId), response());
  assert.throws(
    () =>
      parseOperationResponse(
        `NOTICE: {not a response}\n{"sub":"${operationId}","role":"authenticated"}`,
        operationId,
      ),
    OutcomeUncertainError,
  );
  assert.throws(
    () => parseOperationResponse('{"state":"accepted"}\n{"state":"accepted"}', operationId),
    OutcomeUncertainError,
  );
});

test('rejects absent, malformed, duplicate and multiple marked JSON responses as uncertain', () => {
  for (const output of ['', 'COMMIT\nRESET', `${OUTCOME_MARKER}{bad json`, `${row()}\n${row()}`])
    assert.throws(() => parseOperationResponse(output, operationId), OutcomeUncertainError);
});

test('rejects wrong operation identity, unexpected/missing keys and invalid field types', () => {
  const cases = [
    response({ operationId: '10000000-0000-4000-8000-000000000099' }),
    response({ extra: true }),
    (() => {
      const value = response();
      delete value.state;
      return value;
    })(),
    response({ state: 1 }),
    response({ replayed: 'false' }),
    response({ operationId: null }),
    response({ businessDate: 'not-a-date' }),
    response({ recordedAt: 'not-a-timestamp' }),
  ];
  for (const item of cases)
    assert.throws(() => parseOperationResponse(row(item), operationId), OutcomeUncertainError);
});

test('nonzero psql status is OUTCOME_UNCERTAIN even if output contains a response', () => {
  assert.throws(
    () => interpretPsqlOutcome({ code: 1, stdout: row(), stderr: 'connection lost' }, operationId),
    (error) => error.code === 'OUTCOME_UNCERTAIN' && error.operationId === operationId,
  );
});

test('a lost response after commit reconciles with the same operation ID without duplicating state', async () => {
  const persisted = new Map();
  const ids = [];
  const execute = async (_batch, id) => {
    ids.push(id);
    if (!persisted.has(id)) {
      persisted.set(id, response({ replayed: false }));
      throw new OutcomeUncertainError('response lost after commit', id);
    }
    return response({ replayed: true });
  };
  const result = await runConcurrentOperations({ batch: {}, operationId, executeBatch: execute });
  assert.equal(result.result, 'OUTCOME_RECONCILED');
  assert.ok(ids.every((id) => id === operationId));
  assert.equal(persisted.size, 1);
});

test('unresolved response failures remain OUTCOME_UNCERTAIN after same-ID reconciliation', async () => {
  const ids = [];
  await assert.rejects(
    runConcurrentOperations({
      batch: {},
      operationId,
      executeBatch: async (_batch, id) => {
        ids.push(id);
        throw new OutcomeUncertainError('connection unavailable', id);
      },
    }),
    (error) => error.code === 'OUTCOME_UNCERTAIN' && error.operationId === operationId,
  );
  assert.equal(ids.length, 3);
  assert.ok(ids.every((id) => id === operationId));
});

test('the normal runner response contract requires exactly one acceptance and one replay', async () => {
  let call = 0;
  const result = await runConcurrentOperations({
    batch: {},
    operationId,
    executeBatch: async () => response({ replayed: call++ === 1 }),
  });
  assert.equal(result.result, 'PASS');
  assert.deepEqual(result.results.map((item) => item.replayed).sort(), [false, true]);
});
