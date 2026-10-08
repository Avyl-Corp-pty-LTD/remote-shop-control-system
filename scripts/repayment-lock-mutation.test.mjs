import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const { DB_URL: dbUrl } = localSupabaseEnvironment();
assert.ok(dbUrl);
const sql = (statement) =>
  execFileSync('psql', [dbUrl, '-X', '-v', 'ON_ERROR_STOP=1', '-q', '-c', statement], {
    encoding: 'utf8',
  });
const functionSql =
  "select pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure)";
const original = execFileSync(
  'psql',
  [dbUrl, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-q', '-c', functionSql],
  { encoding: 'utf8' },
).trim();
assert.match(original, /perform private\.customer_credit_lock\(shop,customer\);/);
let mutated = false;
try {
  sql(`do $mutation$ declare definition text; begin
    select pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure) into definition;
    if position('perform private.customer_credit_lock(shop,customer);' in definition)=0 then raise exception 'repayment customer lock not found'; end if;
    definition:=replace(definition,'perform private.customer_credit_lock(shop,customer);','perform 1;');
    execute definition;
  end $mutation$;`);
  mutated = true;
  const run = spawnSync(process.execPath, ['scripts/repayment-concurrency.test.mjs'], {
    encoding: 'utf8',
    timeout: 120000,
    env: process.env,
  });
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  assert.notEqual(run.status, 0, 'the permanent concurrency harness must fail after lock removal');
  assert.match(
    output,
    /EXPECTED_CUSTOMER_LOCK_BLOCKER_MISSING: repayment requests completed with 0 customer advisory-lock blockers/,
    `expected a specific missing-customer-lock assertion, got:\n${output}`,
  );
  console.log(
    'Mutation proof: removing private.customer_credit_lock made the permanent race harness fail because observed customer-lock blockers were 0; no incorrect financial state was required.',
  );
} finally {
  if (mutated) sql(original);
  const restored = execFileSync(
    'psql',
    [dbUrl, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-q', '-c', functionSql],
    { encoding: 'utf8' },
  ).trim();
  assert.equal(restored, original, 'the exact loaded production repayment function is restored');
  assert.match(restored, /perform private\.customer_credit_lock\(shop,customer\);/);
  console.log('Mutation restoration verified: exact captured function definition matches.');
}
