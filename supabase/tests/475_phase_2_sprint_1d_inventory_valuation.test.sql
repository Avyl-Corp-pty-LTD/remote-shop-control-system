begin;
select no_plan();

-- Read-only fixture setup. No operational writer, approval, activation, or persistent row survives rollback.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('47510000-0000-4000-8000-000000000001','authenticated','authenticated','s1d-owner@example.test','',now(),'{}','{}'),
 ('47510000-0000-4000-8000-000000000002','authenticated','authenticated','s1d-worker@example.test','',now(),'{}','{}'),
 ('47510000-0000-4000-8000-000000000003','authenticated','authenticated','s1d-other@example.test','',now(),'{}','{}'),
 ('47510000-0000-4000-8000-000000000004','authenticated','authenticated','s1d-revoked@example.test','',now(),'{}','{}'),
 ('47510000-0000-4000-8000-000000000005','authenticated','authenticated','s1d-unrelated@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('47500000-0000-4000-8000-000000000001','Sprint 1D valuation shop'),
 ('47500000-0000-4000-8000-000000000002','Sprint 1D other shop');
insert into public.shop_memberships(shop_id,user_id,role,revoked_at) values
 ('47500000-0000-4000-8000-000000000001','47510000-0000-4000-8000-000000000001','owner',null),
 ('47500000-0000-4000-8000-000000000001','47510000-0000-4000-8000-000000000002','worker',null),
 ('47500000-0000-4000-8000-000000000002','47510000-0000-4000-8000-000000000003','owner',null),
 ('47500000-0000-4000-8000-000000000001','47510000-0000-4000-8000-000000000004','owner',now());
create function pg_temp.s1d_act(actor uuid) returns void language sql as $$
 select set_config('request.jwt.claim.sub',actor::text,true);
 select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;

select ok(has_function_privilege('authenticated','public.owner_inventory_valuation_v1(uuid)','EXECUTE'),
 'authenticated can reach the public RPC, which enforces active Owner membership itself');
select ok(not has_function_privilege('anon','public.owner_inventory_valuation_v1(uuid)','EXECUTE'),
 'anon cannot execute the Owner valuation reader');
select ok(not has_function_privilege('service_role','public.owner_inventory_valuation_v1(uuid)','EXECUTE'),
 'service_role cannot execute the Owner valuation reader');
select ok(not has_function_privilege('authenticated','private.cost_report_positions(uuid)','EXECUTE'),
 'application roles cannot execute the private set-based helper');
select ok(not (select prosecdef from pg_proc where oid='private.cost_report_positions(uuid)'::regprocedure),
 'private positions helper is not SECURITY DEFINER');
select ok((select prosecdef and provolatile='s' and proconfig @> array['search_path=""']
  from pg_proc where oid='public.owner_inventory_valuation_v1(uuid)'::regprocedure),
 'public reader is stable SECURITY DEFINER with an empty search_path');

set local role authenticated;
select pg_temp.s1d_act('47510000-0000-4000-8000-000000000001');
create temporary table owner_result as
 select statement_timestamp() started, public.owner_inventory_valuation_v1('47500000-0000-4000-8000-000000000001') value;
select is((select value->>'report' from owner_result),'inventory_valuation','Owner receives the fixed valuation report contract');
select is((select (value->>'asOf')::timestamptz from owner_result),(select started from owner_result),
 'the Owner reader timestamps its complete result at one statement snapshot');
select is((select value->>'costValuationState' from owner_result),'NOT_ACTIVATED','non-activated shop reports cost as not activated');
select is((select value->>'retailValuationState' from owner_result),'NO_STOCK','empty shop reports no retail stock');
select is((select value->>'knownCostValueCents' from owner_result),null,'non-activated shop has no fabricated cost total');
select is((select value->>'retailValueCents' from owner_result),'0','empty retail aggregate is exact zero');
select ok((select value ?& array['asOf','definitionVersion','costingActivated','costCoverage','costProducts',
 'retailExclusions','retailProducts','integrity','rounding'] from owner_result),'fixed output includes activation, product, integrity and rounding metadata');
select is((select value->'costProducts' from owner_result),'[]'::jsonb,'no-stock contract contains no invented product rows');
select is((select value->'rounding'->>'method' from owner_result),'HALF_EVEN','rounding rule is explicit');
select pg_temp.s1d_act('47510000-0000-4000-8000-000000000002');
select throws_ok($$select public.owner_inventory_valuation_v1('47500000-0000-4000-8000-000000000001')$$,'42501','not_authorized',
 'active Worker is denied valuation');
select pg_temp.s1d_act('47510000-0000-4000-8000-000000000003');
select throws_ok($$select public.owner_inventory_valuation_v1('47500000-0000-4000-8000-000000000001')$$,'42501','not_authorized',
 'cross-shop Owner is denied indistinguishably');
select pg_temp.s1d_act('47510000-0000-4000-8000-000000000004');
select throws_ok($$select public.owner_inventory_valuation_v1('47500000-0000-4000-8000-000000000001')$$,'42501','not_authorized',
 'revoked Owner is denied indistinguishably');
select pg_temp.s1d_act('47510000-0000-4000-8000-000000000003');
select throws_ok($$select public.owner_inventory_valuation_v1('47500000-0000-4000-8000-000000000001')$$,'42501','not_authorized',
 'unrelated authenticated user is denied indistinguishably');
select pg_temp.s1d_act('47510000-0000-4000-8000-000000000005');
select throws_ok($$select public.owner_inventory_valuation_v1('47500000-0000-4000-8000-000000000001')$$,'42501','not_authorized',
 'authenticated user without membership is denied indistinguishably');
select pg_temp.s1d_act('47510000-0000-4000-8000-000000000001');
select throws_ok($$select public.owner_inventory_valuation_v1('47500000-0000-4000-8000-000000000099')$$,'42501','not_authorized',
 'authorized Owner receives the same denial for a nonexistent shop');
select ok(not exists(
  select 1 from pg_proc p where p.oid in (
    'private.require_owner_dashboard(uuid)'::regprocedure,
    'private.cost_report_positions(uuid)'::regprocedure,
    'private.cost_unposted_movements(uuid)'::regprocedure,
    'private.cost_contract_version()'::regprocedure,
    'private.cost_round_half_even(numeric,numeric)'::regprocedure
  ) and p.provolatile='v'
),'stable reader dependencies contain no volatile helpers');
select is((select count(*)::integer from public.operations where shop_id='47500000-0000-4000-8000-000000000001'),0,
 'valuation reads do not create operation metadata');
reset role;
set local role anon;
select throws_ok($$select public.owner_inventory_valuation_v1('47500000-0000-4000-8000-000000000001')$$,'42501',null,
 'anon cannot call the valuation RPC');
reset role;
set local role service_role;
select throws_ok($$select public.owner_inventory_valuation_v1('47500000-0000-4000-8000-000000000001')$$,'42501',null,
 'service_role cannot call the valuation RPC');
reset role;

select * from finish();
rollback;
