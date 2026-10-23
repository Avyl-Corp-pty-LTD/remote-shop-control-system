import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  assert.doesNotMatch(
    sql(functionSql),
    /perform private\.customer_credit_lock\(shop,customer\);/,
    'the mutant removes the writer-level customer lock',
  );
  assert.match(
    sql("select pg_get_functiondef('private.guard_repayment_fact()'::regprocedure)"),
    /perform private\.customer_credit_lock\(new.shop_id,new.customer_id\);/,
    'the allocation guard still provides structural serialization',
  );
  assert.throws(
    () => sql('select private.assert_sprint13_2a_capabilities()'),
    (error) =>
      /sprint13_2a_function_drift:public\.record_credit_repayment\(jsonb\)/u.test(
        String(error.stderr ?? error),
      ),
  );
  console.log(
    'Mutation proof: the 13.2A capability manifest rejects removal of the writer lock while the allocation guard retains its own lock.',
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
