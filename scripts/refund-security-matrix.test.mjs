import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { localSupabaseEnvironment } from './local-supabase-env.mjs';

const { DB_URL: dbUrl } = localSupabaseEnvironment();
const target = new URL(dbUrl);
assert.ok(
  ['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === '54442',
  'refund security matrix refuses non-local databases',
);
const relations = [
  'private.sale_refund_authorizations',
  'private.sale_refund_authorization_credit',
  'private.sale_refund_authorization_legs',
  'private.sale_refund_authorization_lines',
  'private.sale_refund_authorization_transitions',
  'private.sale_refund_attempts',
  'private.sale_refund_attempt_reports',
  'private.sale_refund_finalization_phases',
  'private.sale_refund_completions',
  'private.sale_refund_payouts',
  'private.sale_refund_payout_reimbursements',
  'public.cash_movements',
];
const quotedRelations = relations.map((name) => `'${name}'`).join(',');
const query = (statement) =>
  execFileSync('psql', [dbUrl, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', statement], {
    encoding: 'utf8',
  }).trim();
const snapshot = () =>
  Object.fromEntries(
    relations.map((relation) => [relation, query(`select count(*) from ${relation}`)]),
  );

const before = snapshot();
const sql = `begin;
set local role authenticated;
do $sch1$
declare relation_name text; statement text; command_name text; state text; message text;
begin
  foreach relation_name in array array[${quotedRelations}] loop
    foreach command_name in array array['INSERT','UPDATE','DELETE','TRUNCATE'] loop
      statement := case command_name
        when 'INSERT' then format('insert into %s default values',relation_name)
        when 'UPDATE' then format('update %s set shop_id=shop_id where false',relation_name)
        when 'DELETE' then format('delete from %s where false',relation_name)
        else format('truncate %s',relation_name) end;
      begin
        execute statement;
        raise exception using message='SCH1_MUTATION_ACCEPTED',errcode='P0001';
      exception when others then
        get stacked diagnostics state=returned_sqlstate,message=message_text;
        if state<>'42501' then
          raise exception 'SCH-1 expected permission denial for %, got %: %',statement,state,message;
        end if;
      end;
    end loop;
  end loop;
end
$sch1$;
rollback;`;
query(sql);
assert.deepEqual(
  snapshot(),
  before,
  'direct DML denials leave all canonical refund/cash facts unchanged',
);
console.log(
  `SCH-1 PASS: ${relations.length} relations × 4 authenticated direct-DML operations denied; canonical fact counts unchanged.`,
);
