import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  APPROVED_FINANCIAL_READER_CATEGORY,
  LOCAL_DISPOSABLE_TEST_TARGET,
  buildLocalDisposableOracleIdentityAssertion,
  buildLocalDisposableSprint4IdentityAssertion,
  observeSprint4TargetInContainer,
  buildSprint4IdentityAssertion,
  renderSprint4IdentityAssertion,
} from './sprint4-test-target-identity.mjs';
import { assertLocalDisposableContainer } from './sprint4b-local-disposable-test.run.mjs';
import { financialFixtureIdentity } from './sprint4b-fixture-setup.run.mjs';

export const PERFORMANCE_SPEC = JSON.parse(
  readFileSync(new URL('./sprint4b-performance.spec.json', import.meta.url), 'utf8'),
);
const SAFE_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const LOCAL_TARGET = LOCAL_DISPOSABLE_TEST_TARGET;
const EVIDENCE_DIRECTORY = join(
  homedir(),
  'Library/Application Support/AvylDigitalLabs/maintenance/luna-s4b-clean-20261106-a1',
);
const READER_SECRET = join(EVIDENCE_DIRECTORY, 'financial-reader-executor.secret');
const BENCHMARK_RECEIPTS = join(EVIDENCE_DIRECTORY, 'sprint4b-performance-measurements.jsonl');
const PERFORMANCE_FIXTURE = financialFixtureIdentity('cash-sale');
const LOCAL_TARGET_FINGERPRINT = createHashForJson(LOCAL_TARGET);

function createHashForJson(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function refuse(message) {
  throw new Error(`Sprint 4B performance run refused: ${message}`);
}

export function performancePeriod(caseId, today) {
  const item = PERFORMANCE_SPEC.cases.find(({ id }) => id === caseId);
  if (!item) throw new Error('Unknown fixed Sprint 4B performance case.');
  if (!SAFE_DATE.test(today) || new Date(`${today}T00:00:00Z`).toISOString().slice(0, 10) !== today)
    throw new Error('Performance period requires a real ISO business date.');
  const end = Date.parse(`${today}T00:00:00Z`) + 86_400_000;
  const from = end - item.calendarDays * 86_400_000;
  return {
    fromDate: new Date(from).toISOString().slice(0, 10),
    toDateExclusive: new Date(end).toISOString().slice(0, 10),
  };
}

export function buildPerformanceQuery({
  shopId,
  ownerUserId,
  fromDate,
  toDateExclusive,
  identityAssertion,
}) {
  for (const value of [shopId])
    if (!/^[0-9a-f-]{36}$/iu.test(value)) throw new Error('Unsafe performance fixture identity.');
  if (!/^[0-9a-f-]{36}$/iu.test(ownerUserId)) throw new Error('Unsafe performance actor identity.');
  if (![fromDate, toDateExclusive].every((value) => SAFE_DATE.test(value)))
    throw new Error('Unsafe performance period.');
  const identity = renderSprint4IdentityAssertion(identityAssertion);
  return `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='10s';
SET LOCAL lock_timeout='1s';
SET LOCAL ROLE authenticated;
${identity}
DO $performance_claims$ BEGIN
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  PERFORM set_config('request.jwt.claim.sub',${q(ownerUserId)},true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',${q(ownerUserId)},'role','authenticated','aud','authenticated')::text,true);
END $performance_claims$;
EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT public.owner_financial_performance_v1(${q(shopId)}::uuid,${q(fromDate)}::date,${q(toDateExclusive)}::date);
${identity}
ROLLBACK;`;
}

export function performanceReviewPackage() {
  return {
    ...PERFORMANCE_SPEC,
    targetCategory: APPROVED_FINANCIAL_READER_CATEGORY,
    liveMeasurementsRun: false,
  };
}

function inspectLocalTarget() {
  const records = JSON.parse(
    execFileSync('docker', ['inspect', LOCAL_TARGET.containerId], { encoding: 'utf8' }),
  );
  if (records.length !== 1) refuse('exact disposable container did not resolve to one record');
  return assertLocalDisposableContainer(records[0]);
}

function readReaderSecret() {
  if (!existsSync(READER_SECRET)) refuse('restricted financial-reader secret is missing');
  const stat = lstatSync(READER_SECRET);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
    refuse('restricted financial-reader secret must be an owner-only regular file');
  const value = readFileSync(READER_SECRET, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/u.test(value)) refuse('restricted financial-reader secret is malformed');
  return value;
}

function psql(sql, { executor = 'postgres', password = null } = {}) {
  inspectLocalTarget();
  const args = ['exec', '--user', 'postgres'];
  if (password !== null) args.push('-e', `PGPASSWORD=${password}`);
  args.push(
    '-i',
    LOCAL_TARGET.containerId,
    'psql',
    '--no-psqlrc',
    '--quiet',
    '--tuples-only',
    '--no-align',
    '--set',
    'ON_ERROR_STOP=1',
  );
  if (executor !== 'postgres') args.push('-h', '127.0.0.1');
  args.push('--username', executor, '--dbname', LOCAL_TARGET.database);
  return execFileSync('docker', args, {
    encoding: 'utf8',
    input: sql,
    timeout: 15_000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function verifyLocalDatabase() {
  const identity = JSON.parse(
    psql(`SELECT jsonb_build_object(
      'systemIdentifier',(pg_catalog.pg_control_system()).system_identifier::text,
      'database',current_database(),
      'databaseOid',(SELECT oid::int FROM pg_catalog.pg_database WHERE datname=current_database()),
      'marker',pg_catalog.shobj_description((SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database()),'pg_database'),
      'ledgerCount',(SELECT count(*)::int FROM supabase_migrations.schema_migrations),
      'ledgerHead',(SELECT max(version)::text FROM supabase_migrations.schema_migrations),
      'readerInstalled',to_regprocedure('public.owner_financial_performance_v1(uuid,date,date)') IS NOT NULL
    )::text;`).trim(),
  );
  if (
    identity.systemIdentifier !== LOCAL_TARGET.systemIdentifier ||
    identity.database !== LOCAL_TARGET.database ||
    identity.databaseOid !== LOCAL_TARGET.databaseOid ||
    identity.marker !== LOCAL_TARGET.disposableMarker ||
    identity.ledgerCount !== LOCAL_TARGET.ledgerCount ||
    identity.ledgerHead !== LOCAL_TARGET.ledgerHead ||
    identity.readerInstalled !== true
  )
    refuse('live database identity does not match the exact migrated local disposable target');
  return identity;
}

function dockerResourceObservation() {
  const value = execFileSync(
    'docker',
    ['stats', '--no-stream', '--format', '{{.CPUPerc}}|{{.MemUsage}}', LOCAL_TARGET.containerId],
    { encoding: 'utf8' },
  ).trim();
  const match = value.match(/^([0-9.]+)%\|(.+)$/u);
  if (!match) refuse('Docker resource observation was malformed');
  return { cpuPercent: Number(match[1]), memoryUsage: match[2] };
}

function countSessions(fromDate, toDateExclusive) {
  const identityAssertion = buildLocalDisposableOracleIdentityAssertion();
  const assertion = renderSprint4IdentityAssertion(identityAssertion);
  const output = psql(`BEGIN READ ONLY;
${assertion}
SELECT count(*)::text FROM public.shop_sessions
 WHERE shop_id=${q(PERFORMANCE_FIXTURE.shop)}::uuid
   AND business_date>=${q(fromDate)}::date
   AND business_date<${q(toDateExclusive)}::date;
${assertion}
ROLLBACK;`).trim();
  const count = Number(output);
  if (!Number.isSafeInteger(count) || count < 0 || count > 400)
    refuse('observed report session count is outside the accepted bound');
  return count;
}

function appendBenchmarkReceipt(record) {
  mkdirSync(EVIDENCE_DIRECTORY, { recursive: true, mode: 0o700 });
  chmodSync(EVIDENCE_DIRECTORY, 0o700);
  if (existsSync(BENCHMARK_RECEIPTS)) {
    const stat = lstatSync(BENCHMARK_RECEIPTS);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
      refuse('benchmark evidence file must be an owner-only regular file');
  }
  appendFileSync(BENCHMARK_RECEIPTS, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'a' });
}

function parseExplain(output) {
  try {
    const parsed = JSON.parse(output.trim());
    if (!Array.isArray(parsed) || !parsed[0]?.Plan || !Number.isFinite(parsed[0]['Execution Time']))
      refuse('EXPLAIN ANALYZE result did not have the fixed JSON plan shape');
    return parsed[0];
  } catch (error) {
    if (error.message.startsWith('Sprint 4B performance run refused:')) throw error;
    refuse(`EXPLAIN ANALYZE output was not JSON (${error.message})`);
  }
}

function runLocalDisposableBenchmark() {
  inspectLocalTarget();
  const targetIdentity = verifyLocalDatabase();
  const password = readReaderSecret();
  const identityAssertion = buildLocalDisposableSprint4IdentityAssertion();
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const measurements = [];
  const benchmarkRunId = new Date().toISOString();
  for (const caseId of ['short-period', '30-day-period', '366-day-period']) {
    const period = performancePeriod(caseId, today);
    const sessionCount = countSessions(period.fromDate, period.toDateExclusive);
    if (sessionCount === 0) {
      measurements.push({
        caseId,
        benchmarkRunId,
        status: 'SKIPPED_NO_REPRESENTATIVE_SESSIONS',
        period,
        sessionCount,
      });
      continue;
    }
    for (let repetition = 1; repetition <= PERFORMANCE_SPEC.repetitions; repetition += 1) {
      verifyLocalDatabase();
      const resourcesBefore = dockerResourceObservation();
      const started = Date.now();
      let explain;
      try {
        const output = psql(
          buildPerformanceQuery({
            shopId: PERFORMANCE_FIXTURE.shop,
            ownerUserId: PERFORMANCE_FIXTURE.owner,
            fromDate: period.fromDate,
            toDateExclusive: period.toDateExclusive,
            identityAssertion,
          }),
          { executor: LOCAL_TARGET.executorRole, password },
        );
        explain = parseExplain(output);
      } catch (error) {
        const elapsedMs = Date.now() - started;
        const timedOut = /statement timeout|canceling statement due to statement timeout/iu.test(
          `${error?.message ?? ''} ${error?.stderr ?? ''}`,
        );
        const record = {
          kind: 'SPRINT4B_PERFORMANCE_RUN',
          benchmarkRunId,
          targetFingerprint: LOCAL_TARGET_FINGERPRINT,
          caseId,
          repetition,
          period,
          sessionCount,
          finishedAt: new Date().toISOString(),
          status: timedOut ? 'STATEMENT_TIMEOUT' : 'QUERY_ERROR',
          wallMs: elapsedMs,
          statementTimeoutMs: PERFORMANCE_SPEC.statementTimeoutMs,
          resourcesBefore,
          resourcesAfter: dockerResourceObservation(),
          errorClass: timedOut ? 'STATEMENT_TIMEOUT' : 'DATABASE_CLIENT_FAILURE',
        };
        appendBenchmarkReceipt(record);
        throw new Error(
          `${caseId} repetition ${repetition} failed; see durable benchmark receipt.`,
          {
            cause: error,
          },
        );
      }
      const elapsedMs = Date.now() - started;
      const resourcesAfter = dockerResourceObservation();
      const result = {
        kind: 'SPRINT4B_PERFORMANCE_RUN',
        benchmarkRunId,
        targetFingerprint: LOCAL_TARGET_FINGERPRINT,
        targetIdentity,
        caseId,
        repetition,
        period,
        sessionCount,
        finishedAt: new Date().toISOString(),
        status: 'COMPLETED_WITHIN_10S',
        wallMs: elapsedMs,
        postgresExecutionMs: explain['Execution Time'],
        postgresPlanningMs: explain['Planning Time'],
        planNodeType: explain.Plan['Node Type'],
        sharedHitBlocks: explain.Plan['Shared Hit Blocks'] ?? null,
        sharedReadBlocks: explain.Plan['Shared Read Blocks'] ?? null,
        tempReadBlocks: explain.Plan['Temp Read Blocks'] ?? null,
        tempWrittenBlocks: explain.Plan['Temp Written Blocks'] ?? null,
        statementTimeoutMs: PERFORMANCE_SPEC.statementTimeoutMs,
        resourcesBefore,
        resourcesAfter,
      };
      if (elapsedMs >= PERFORMANCE_SPEC.statementTimeoutMs)
        refuse('client measurement exceeded the fixed 10-second function timeout');
      appendBenchmarkReceipt(result);
      measurements.push(result);
    }
  }
  const summary = {
    benchmarkRunId,
    target: targetIdentity,
    fixture: 'cash-sale',
    maxDataCoverage: {
      businessDate: today,
      sessionCount: countSessions(today, nextDay(today)),
      availableSessionCeiling: 1,
      fourHundredSessionCase: 'NOT RUN; no representative data (1 session available)',
      crossMidnightCase: 'NOT RUN; no source sessions span business dates',
    },
    measurements,
    evidence: BENCHMARK_RECEIPTS,
  };
  appendBenchmarkReceipt({ kind: 'SPRINT4B_PERFORMANCE_COMPLETE', ...summary });
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

function nextDay(date) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--review') {
    process.stdout.write(JSON.stringify(performanceReviewPackage(), null, 2) + '\n');
    return;
  }
  if (args.length === 1 && args[0] === '--validate-target') {
    const manifestPath = process.env.SPRINT4_FINANCIAL_READER_TARGET_MANIFEST;
    if (!manifestPath)
      throw new Error('A separately approved rehearsal target manifest is required.');
    const observed = observeSprint4TargetInContainer(manifestPath, {
      category: APPROVED_FINANCIAL_READER_CATEGORY,
    });
    process.stdout.write(
      JSON.stringify({
        target: observed.observed,
        identityAssertionReady: Boolean(buildSprint4IdentityAssertion(observed.manifest)),
        queriesExecuted: false,
      }) + '\n',
    );
    return;
  }
  if (args.length === 1 && args[0] === '--run-local-disposable')
    return runLocalDisposableBenchmark();
  throw new Error(
    'Use --review, separately gated --validate-target, or the exact pinned --run-local-disposable benchmark.',
  );
}

if (import.meta.url === `file://${process.argv[1]}`) main();
