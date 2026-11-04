import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import {
  buildOffSessionConcurrencyBatch,
  guardSprint4Sql,
  requireSprint4TargetInContainer,
  SPRINT4_OPERATION_RESULT_MARKER,
} from './sprint4-test-target-identity.mjs';

export const OUTCOME_MARKER = SPRINT4_OPERATION_RESULT_MARKER;
const EXPECTED_RESPONSE_KEYS = Object.freeze([
  'businessDate',
  'operationId',
  'recordedAt',
  'replayed',
  'state',
]);

export class OutcomeUncertainError extends Error {
  constructor(reason, operationId, { cause } = {}) {
    super(`OUTCOME_UNCERTAIN for operation ${operationId}: ${reason}`, { cause });
    this.name = 'OutcomeUncertainError';
    this.code = 'OUTCOME_UNCERTAIN';
    this.operationId = operationId;
  }
}

function uncertain(reason, operationId, cause) {
  return new OutcomeUncertainError(reason, operationId, { cause });
}

export function parseOperationResponse(stdout, expectedOperationId) {
  const markedRows = String(stdout ?? '')
    .split(/\r?\n/u)
    .filter((line) => line.startsWith(OUTCOME_MARKER));
  if (markedRows.length !== 1)
    throw uncertain(
      `expected exactly one marked operation response, received ${markedRows.length}`,
      expectedOperationId,
    );

  let value;
  try {
    value = JSON.parse(markedRows[0].slice(OUTCOME_MARKER.length));
  } catch (cause) {
    throw uncertain('marked operation response is malformed JSON', expectedOperationId, cause);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw uncertain('marked operation response is not a JSON object', expectedOperationId);
  const keys = Object.keys(value).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...EXPECTED_RESPONSE_KEYS].sort()))
    throw uncertain(
      'marked operation response has missing or unexpected fields',
      expectedOperationId,
    );
  if (
    typeof value.state !== 'string' ||
    typeof value.replayed !== 'boolean' ||
    typeof value.operationId !== 'string' ||
    typeof value.businessDate !== 'string' ||
    typeof value.recordedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(value.businessDate) ||
    !Number.isFinite(Date.parse(value.businessDate)) ||
    !Number.isFinite(Date.parse(value.recordedAt))
  )
    throw uncertain(
      'marked operation response contains invalid field types or values',
      expectedOperationId,
    );
  if (value.operationId !== expectedOperationId)
    throw uncertain(
      'marked operation response belongs to a different operation ID',
      expectedOperationId,
    );
  return value;
}

export function interpretPsqlOutcome({ code, stdout, stderr, signal }, expectedOperationId) {
  if (code !== 0)
    throw uncertain(
      `psql exited ${code ?? 'without a status'}${signal ? ` (${signal})` : ''}; ${String(stderr ?? '').trim()}`,
      expectedOperationId,
    );
  try {
    return parseOperationResponse(stdout, expectedOperationId);
  } catch (error) {
    if (error?.code === 'OUTCOME_UNCERTAIN') throw error;
    throw uncertain('psql output could not be interpreted', expectedOperationId, error);
  }
}

function requireAcceptedResponse(result, operationId) {
  if (result.operationId !== operationId || result.state !== 'accepted')
    throw uncertain('canonical retry did not confirm an accepted operation', operationId);
}

function validateConcurrentPair(results, operationId) {
  if (
    results.length !== 2 ||
    results.some((result) => result.operationId !== operationId || result.state !== 'accepted') ||
    results.filter((result) => result.replayed === false).length !== 1 ||
    results.filter((result) => result.replayed === true).length !== 1 ||
    results[0].businessDate !== results[1].businessDate ||
    results[0].recordedAt !== results[1].recordedAt
  )
    throw uncertain('concurrent responses do not prove one acceptance and one replay', operationId);
}

export async function runConcurrentOperations({ batch, operationId, executeBatch }) {
  const initial = await Promise.allSettled([
    executeBatch(batch, operationId),
    executeBatch(batch, operationId),
  ]);
  const results = initial.filter((item) => item.status === 'fulfilled').map((item) => item.value);
  const uncertainInitial = initial.some((item) => item.status === 'rejected');
  if (!uncertainInitial) {
    if (
      results.every(
        (result) =>
          result.operationId === operationId && result.state === 'accepted' && result.replayed,
      )
    )
      return {
        result: 'OUTCOME_RECONCILED',
        operationId,
        canonicalState: 'accepted',
        reconciliationReplay: true,
        initialValidResponses: results.length,
        initialResponsesUncertain: false,
      };
    if (results.some((result) => result.operationId === operationId && result.state !== 'accepted'))
      return { result: 'OUTCOME_REJECTED', operationId, results };
    validateConcurrentPair(results, operationId);
    return { result: 'PASS', operationId, results };
  }

  let reconciliation;
  try {
    reconciliation = await executeBatch(batch, operationId);
    requireAcceptedResponse(reconciliation, operationId);
  } catch (cause) {
    throw uncertain(
      'same-ID canonical reconciliation did not establish the operation outcome',
      operationId,
      cause,
    );
  }
  return {
    result: 'OUTCOME_RECONCILED',
    operationId,
    canonicalState: reconciliation.state,
    reconciliationReplay: reconciliation.replayed,
    initialValidResponses: results.length,
    initialResponsesUncertain: true,
  };
}

function psqlInvocation(target) {
  return {
    executable: 'docker',
    args: [
      'exec',
      '--user',
      target.manifest.executorRole,
      '-i',
      target.containerId,
      'psql',
      '--no-psqlrc',
      '--quiet',
      '--tuples-only',
      '--no-align',
      '--set',
      'ON_ERROR_STOP=1',
      '--username',
      target.manifest.executorRole,
      '--dbname',
      target.database,
    ],
  };
}

export function executePsqlBatch(
  batch,
  target,
  operationId,
  { spawnProcess = spawn, timeoutMs = 75000 } = {},
) {
  const sql = guardSprint4Sql(target, batch);
  return new Promise((resolvePromise, rejectPromise) => {
    const { executable, args } = psqlInvocation(target);
    let child;
    try {
      child = spawnProcess(executable, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (cause) {
      rejectPromise(uncertain('could not start the pinned psql process', operationId, cause));
      return;
    }
    let stdout = '';
    let stderr = '';
    let finished = false;
    let timedOut = false;
    const settle = (callback, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      callback(value);
    };
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('error', (cause) =>
      settle(
        rejectPromise,
        uncertain('pinned psql process failed after possible execution', operationId, cause),
      ),
    );
    child.on('close', (code, signal) => {
      if (timedOut) {
        settle(
          rejectPromise,
          uncertain('bounded psql process timeout after possible execution', operationId),
        );
        return;
      }
      try {
        settle(resolvePromise, interpretPsqlOutcome({ code, signal, stdout, stderr }, operationId));
      } catch (error) {
        settle(
          rejectPromise,
          error?.code === 'OUTCOME_UNCERTAIN'
            ? error
            : uncertain('psql response is incomplete', operationId, error),
        );
      }
    });
    child.stdin.on('error', (cause) =>
      settle(
        rejectPromise,
        uncertain('SQL input stream failed after possible execution', operationId, cause),
      ),
    );
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.stdin.end(sql);
  });
}

async function runLiveRunner() {
  const databaseUrl = process.env.RCSS_S3C_TEST_DATABASE_URL;
  if (databaseUrl)
    throw new Error('URL mode is prohibited by the independent Sprint 4 target contract.');
  const targetContainer = process.env.RCSS_S3C_TEST_DB_CONTAINER;
  const targetManifest = process.env.RCSS_S3C_TEST_TARGET_MANIFEST;
  const fixturePath = process.env.RCSS_S3C_TEST_FIXTURE_FILE;
  if (!targetContainer)
    throw new Error('RCSS_S3C_TEST_DB_CONTAINER with the full approved container ID is required.');
  if (!fixturePath) throw new Error('RCSS_S3C_TEST_FIXTURE_FILE is required.');

  const target = requireSprint4TargetInContainer(
    targetContainer,
    targetManifest,
    'database-scoped-expense-concurrency',
  );
  let fixture;
  try {
    fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  } catch (error) {
    throw new Error(`Sprint 4 preseeded fixture manifest cannot be read (${error.message}).`, {
      cause: error,
    });
  }
  if (
    fixture.systemIdentifier !== target.manifest.systemIdentifier ||
    fixture.database !== target.database ||
    fixture.databaseOid !== target.manifest.databaseOid
  )
    throw new Error('Preseeded fixture identity does not match the approved independent target.');

  const envelope = {
    envelopeVersion: 1,
    operationId: fixture.operationId,
    operationType: 'owner.expense.record_off_session',
    payloadVersion: 1,
    shopId: fixture.shopId,
    actorId: fixture.userId,
    actorMembershipId: fixture.membershipId,
    deviceId: fixture.deviceId,
    localSequence: fixture.localSequence,
    shopSessionId: null,
    clientCreatedAt: fixture.clientCreatedAt,
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      expenseId: fixture.expenseId,
      categoryCode: 'utilities',
      description: 'Concurrent duplicate fixture',
      amountCents: '76543',
      paymentSource: 'non_till',
    },
  };
  const batch = buildOffSessionConcurrencyBatch(envelope);
  const executeBatch = (trustedBatch, operationId) =>
    executePsqlBatch(trustedBatch, target, operationId);
  const outcome = await runConcurrentOperations({
    batch,
    operationId: fixture.operationId,
    executeBatch,
  });
  console.log(
    JSON.stringify({
      ...outcome,
      test: 'off-session-expense-concurrency',
      database: target.database,
      systemIdentifier: target.manifest.systemIdentifier,
      executor: target.manifest.executorRole,
    }),
  );
  switch (outcome?.result) {
    case 'PASS':
      process.exitCode = 0;
      break;
    case 'OUTCOME_REJECTED':
    case 'OUTCOME_UNCERTAIN':
    case 'OUTCOME_RECONCILED':
      process.exitCode = 2;
      break;
    default:
      throw new Error(`Unexpected terminal test result: ${String(outcome?.result)}`);
  }
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntrypoint) {
  runLiveRunner().catch((error) => {
    if (error?.code === 'OUTCOME_UNCERTAIN') {
      console.error(
        JSON.stringify({
          result: 'OUTCOME_UNCERTAIN',
          operationId: error.operationId,
          message: error.message,
        }),
      );
      process.exitCode = 2;
      return;
    }
    console.error(error);
    process.exitCode = 1;
  });
}
