import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const { DB_URL: dbUrl } = localSupabaseEnvironment();
const definitionQuery =
  "select pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure)";
const sql = (statement) =>
  execFileSync('psql', [dbUrl, '-X', '-v', 'ON_ERROR_STOP=1', '-q', '-c', statement], {
    encoding: 'utf8',
  });
const definition = () =>
  execFileSync(
    'psql',
    [dbUrl, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-q', '-c', definitionQuery],
    {
      encoding: 'utf8',
    },
  ).trim();

const original = definition();
assert.match(original, /order by o\.ledger_seq,o\.id for update loop/i);
let mutationInstalled = false;
try {
  sql(`do $mutation$
  declare d text;
  begin
    select pg_get_functiondef('public.record_credit_repayment(jsonb)'::regprocedure) into d;
    if position('order by o.ledger_seq,o.id for update loop' in lower(d))=0 then
      raise exception 'canonical FIFO ordering not found';
    end if;
    d:=replace(d,'order by o.ledger_seq,o.id for update loop','order by o.ledger_seq desc,o.id desc for update loop');
    execute d;
  end
  $mutation$;`);
  mutationInstalled = true;
  assert.notEqual(definition(), original, 'loaded repayment function has reversed FIFO ordering');
  console.log('FIFO mutation installed: repayment obligations are traversed newest first.');

  const run = spawnSync('node', ['scripts/repayment-api.test.mjs'], {
    encoding: 'utf8',
    timeout: 120000,
    env: process.env,
  });
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  assert.notEqual(
    run.status,
    0,
    'permanent repayment FIFO assertions fail under reversed ordering',
  );
  assert.match(output, /FIFO allocates oldest obligation first/, output);
  console.log(
    'Expected FIFO behavior failure observed: newest obligation received repayment first.',
  );
} finally {
  if (mutationInstalled) sql(original);
  assert.equal(definition(), original, 'exact loaded production function definition restored');
  console.log('Exact production function definition restored.');
}

const restoredRun = spawnSync('node', ['scripts/repayment-api.test.mjs'], {
  stdio: 'inherit',
  timeout: 120000,
  env: process.env,
});
assert.equal(restoredRun.status, 0, 'repayment API passes after exact function restoration');
assert.equal(
  execFileSync(
    'psql',
    [
      dbUrl,
      '-X',
      '-A',
      '-t',
      '-q',
      '-c',
      "select count(*) from pg_proc where proname='repayment_fifo_mutation'",
    ],
    { encoding: 'utf8' },
  ).trim(),
  '0',
  'no mutation helper residue',
);
console.log('Post-restoration repayment API: PASS.');
