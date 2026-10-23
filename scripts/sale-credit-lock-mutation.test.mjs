import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const env = localSupabaseEnvironment();
const dbUrl = env.DB_URL;
assert.equal(new URL(dbUrl).port, '54442', 'mutation is limited to this project local database');
const sql = (statement) =>
  execFileSync('psql', [dbUrl, '-X', '-v', 'ON_ERROR_STOP=1', '-q', '-c', statement], {
    encoding: 'utf8',
  });
const originalDefinition = execFileSync(
  'psql',
  [
    dbUrl,
    '-X',
    '-A',
    '-t',
    '-v',
    'ON_ERROR_STOP=1',
    '-q',
    '-c',
    "select pg_get_functiondef('public.create_sale(jsonb)'::regprocedure)",
  ],
  { encoding: 'utf8' },
).trim();
assert.match(originalDefinition, /perform private\.customer_credit_lock\(shop,customer_id\);/);

// Mutate only the loaded local function definition. The repository migration stays untouched.
let mutationInstalled = false;
try {
  sql(`do $mutation$
declare definition text;
begin
  select pg_get_functiondef('public.create_sale(jsonb)'::regprocedure) into definition;
  if position('perform private.customer_credit_lock(shop,customer_id);' in definition)=0 then
    raise exception 'expected customer lock call missing from loaded create_sale';
  end if;
  definition:=replace(definition,
    'perform private.customer_credit_lock(shop,customer_id);',
    'perform 1;');
  execute definition;
end
$mutation$;`);
  mutationInstalled = true;

  if (process.env.SALE_CREDIT_MUTATION_FORCE_FAILURE === '1') {
    throw new Error(
      'FORCED_MUTATION_HARNESS_FAILURE: verify finally restores loaded production function',
    );
  }
  const child = spawnSync(process.execPath, ['scripts/sale-credit-concurrency.test.mjs'], {
    encoding: 'utf8',
    env: process.env,
    timeout: 120000,
  });
  const output = `${child.stdout ?? ''}${child.stderr ?? ''}`;
  assert.notEqual(child.status, 0, 'mutated concurrency harness must fail');
  assert.match(
    output,
    /EXPECTED_CUSTOMER_(?:LOCK_BLOCKER_MISSING|SERIALIZATION_INVARIANT_FAILED): both sale requests completed while the customer gate PID \d+ had 0 blocker\(s\); outcomes:/,
    `mutation must fail specifically because customer serialization disappeared, either through missing lock evidence or the ledger sequence invariant; got:\n${output}`,
  );
  const reason = output.match(
    /EXPECTED_CUSTOMER_(?:LOCK_BLOCKER_MISSING|SERIALIZATION_INVARIANT_FAILED): both sale requests completed[^\n]*/,
  )?.[0];
  console.log(`Mutation sensitivity passed: ${reason}`);
} finally {
  if (mutationInstalled) sql(originalDefinition);
  const restoredDefinition = execFileSync(
    'psql',
    [
      dbUrl,
      '-X',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-q',
      '-c',
      "select pg_get_functiondef('public.create_sale(jsonb)'::regprocedure)",
    ],
    { encoding: 'utf8' },
  ).trim();
  assert.equal(
    restoredDefinition,
    originalDefinition,
    'finally restores the exact captured production function definition',
  );
  assert.match(
    restoredDefinition,
    /perform private\.customer_credit_lock\(shop,customer_id\);/,
    'finally restores the original production customer lock',
  );
  assert.match(
    restoredDefinition,
    /private\.johannesburg_date\(operation_instant\)/,
    'restoration also retains the reviewed production migration',
  );
  console.log('Mutation cleanup verified: loaded production create_sale restored.');
}
