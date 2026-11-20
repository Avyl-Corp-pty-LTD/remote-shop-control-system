begin;
select plan(20);

-- Temporary classifications are local test state.  Every row written here is rolled back.
select is((select count(*)::integer from private.credit_consumer_test_registry),0,
 'temporary consumer registry starts empty');
select is((select count(*)::integer from private.credit_consumer_registry),70,
 'production consumer registry includes approved Sprint 3A credit and profitability consumers');
select is((select count(*)::integer from private.credit_consumer_registry where (consumer_signature,classification) in
 (('public.owner_credit_customers_page_v1(uuid,integer,text)','ledger_consumer'),
  ('private.profitability_period_facts(uuid,text,date)','ledger_consumer'),
  ('public.owner_report_profitability_v1(uuid,text,date)','ledger_consumer'))),3,
 'production registry contains the exact three approved Sprint 3A consumer identities');
select jsonb_object_agg(consumer_signature,classification)::text as production_literal
 from private.credit_consumer_registry \gset prod_

create function pg_temp.uncovered_consumers() returns setof text language sql stable as $$
 select d.consumer_signature from private.credit_catalog_consumer_discovery() d
 left join private.credit_consumer_registry r using(consumer_signature)
 left join private.credit_consumer_test_registry t using(consumer_signature)
 where r.consumer_signature is null and t.consumer_signature is null
$$;

-- Non-formula consumer: a helper-only read of the canonical customer state.
create function private.m6_temp_helper_consumer() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.customer_credit_state('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','2026-10-18'))
$$;
select is((select count(*)::integer from pg_temp.uncovered_consumers() u where u='private.m6_temp_helper_consumer()'),1,
 'helper-only consumer is uncovered before temporary classification');
select ok(not exists(select 1 from private.scan_unclassified_credit_balance() where function_signature='private.m6_temp_helper_consumer()'),
 'helper-only consumer is not a balance formula');
insert into private.credit_consumer_test_registry(consumer_signature,classification)
 values('private.m6_temp_helper_consumer()','ledger_consumer');
select is((select count(*)::integer from pg_temp.uncovered_consumers() u where u='private.m6_temp_helper_consumer()'),0,
 'temporary classification satisfies catalog coverage for a non-formula consumer');
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,
 'capability assertion passes with the temporary non-formula classification');

-- Prohibited formula consumer: a direct subtraction over obligations and allocations.
create function private.m6_temp_formula_consumer() returns numeric language sql stable security definer set search_path='' as $$
 select coalesce(sum(o.original_cents::numeric),0)-coalesce(sum(a.amount_cents::numeric),0)
 from public.credit_obligations o join public.credit_repayment_allocations a on a.obligation_id=o.id
$$;
insert into private.credit_consumer_test_registry(consumer_signature,classification)
 values('private.m6_temp_formula_consumer()','canonical_helper');
select ok(exists(select 1 from private.scan_unclassified_credit_balance() where function_signature='private.m6_temp_formula_consumer()'),
 'temporary canonical_helper classification does not exempt a prohibited formula from M6');
select throws_ok($$select private.assert_sprint13_2a_capabilities()$$,'P0001','sprint13_2a_capabilities_incomplete',
 'capability fails while a prohibited formula carries a temporary exemption-like classification');
delete from private.credit_consumer_test_registry where consumer_signature='private.m6_temp_formula_consumer()';
insert into private.credit_consumer_test_registry(consumer_signature,classification)
 values('private.m6_temp_formula_consumer()','approved_direct_source_exception');
select ok(exists(select 1 from private.scan_unclassified_credit_balance() where function_signature='private.m6_temp_formula_consumer()'),
 'temporary approved_direct_source_exception classification does not exempt a prohibited formula from M6');
select throws_ok($$select private.assert_sprint13_2a_capabilities()$$,'P0001','sprint13_2a_capabilities_incomplete',
 'capability fails for a formula under a temporary approved-exception classification');

-- Temporary rows cannot change the production literal or override a production classification.
insert into private.credit_consumer_test_registry(consumer_signature,classification)
 values('public.create_sale(jsonb)','history_integrity');
select is((select jsonb_object_agg(consumer_signature,classification)::text from private.credit_consumer_registry),:'prod_production_literal',
 'temporary rows leave the production registry literal unchanged');
select is((select classification from private.credit_consumer_registry where consumer_signature='public.create_sale(jsonb)'),'ledger_consumer',
 'temporary row cannot override the production classification of create_sale');
select is((select count(*)::integer from private.credit_consumer_registry),70,
 'temporary rows do not change the production entry count');

-- API roles cannot write temporary or production classifications.
create function pg_temp.try_registry_write(role_name text, statement_kind text) returns text language plpgsql as $f$
declare outcome text;
begin
 execute format('set local role %I', role_name);
 begin
  if statement_kind='insert_test' then
   insert into private.credit_consumer_test_registry(consumer_signature,classification)
    values('public.create_sale(jsonb)','ledger_consumer');
  elsif statement_kind='update_production' then
   update private.credit_consumer_registry set classification='canonical_helper'
    where consumer_signature='public.create_sale(jsonb)';
  end if;
  outcome := 'written';
 exception when insufficient_privilege then
  outcome := 'denied';
 end;
 reset role;
 return outcome;
end $f$;
select is(pg_temp.try_registry_write('anon','insert_test'),'denied','anon cannot insert a temporary classification');
select is(pg_temp.try_registry_write('authenticated','insert_test'),'denied','authenticated cannot insert a temporary classification');
select is(pg_temp.try_registry_write('service_role','insert_test'),'denied','service_role cannot insert a temporary classification');
select is(pg_temp.try_registry_write('authenticated','update_production'),'denied','authenticated cannot change a production classification');
select ok(not exists(select 1 from unnest(array['anon','authenticated','service_role']) r(role_name)
 cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p(privilege_name)
 where has_table_privilege(r.role_name,'private.credit_consumer_test_registry',p.privilege_name)),
 'API roles hold no privilege on the temporary registry');

-- Temporary rows are present inside this transaction only; the file ends with a rollback.
select is((select count(*)::integer from private.credit_consumer_test_registry),3,
 'exactly the three rollback-only temporary classifications are present inside the transaction');

select * from finish();
rollback;
