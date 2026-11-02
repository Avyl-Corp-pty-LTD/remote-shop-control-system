begin;
select no_plan();

select ok((select count(*)=9 from pg_proc p where p.oid in (
  'public.owner_session_windows(uuid)'::regprocedure,
  'public.owner_sales_summary(uuid,text)'::regprocedure,
  'public.owner_cash_summary(uuid)'::regprocedure,
  'public.owner_stock_summary(uuid)'::regprocedure,
  'public.owner_credit_summary(uuid)'::regprocedure,
  'public.owner_freshness_summary(uuid)'::regprocedure,
  'public.owner_home_summary(uuid)'::regprocedure,
  'public.owner_attention_page(uuid,integer,jsonb)'::regprocedure,
  'public.owner_activity_page(uuid,integer,jsonb)'::regprocedure) and p.prosecdef and p.proconfig @> array['search_path=""']),
  'every Owner read is SECURITY DEFINER with a fixed empty search_path');
select ok(not exists(select 1 from unnest(array[
  'public.owner_session_windows(uuid)'::regprocedure,
  'public.owner_sales_summary(uuid,text)'::regprocedure,
  'public.owner_cash_summary(uuid)'::regprocedure,
  'public.owner_stock_summary(uuid)'::regprocedure,
  'public.owner_credit_summary(uuid)'::regprocedure,
  'public.owner_freshness_summary(uuid)'::regprocedure,
  'public.owner_home_summary(uuid)'::regprocedure,
  'public.owner_attention_page(uuid,integer,jsonb)'::regprocedure,
  'public.owner_activity_page(uuid,integer,jsonb)'::regprocedure]) f(oid)
  where not has_function_privilege('authenticated',f.oid,'execute')
    or has_function_privilege('anon',f.oid,'execute') or has_function_privilege('service_role',f.oid,'execute')),
  'Owner read RPC grants are authenticated-only');
select ok(not has_function_privilege('authenticated','private.require_owner_dashboard(uuid)','execute'),
  'private dashboard authority helper is not directly callable');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('91000000-0000-4000-8000-000000000001','authenticated','authenticated','owner-read@example.test','',now(),'{}','{}'),
 ('91000000-0000-4000-8000-000000000002','authenticated','authenticated','worker-read@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('92000000-0000-4000-8000-000000000001','Owner Read Shop A'),
 ('92000000-0000-4000-8000-000000000002','Owner Read Shop B');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('93000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000001','owner'),
 ('93000000-0000-4000-8000-000000000002','92000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000002','worker');

set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"91000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select is(public.owner_session_windows('92000000-0000-4000-8000-000000000001')->>'status','NO_CURRENT_BUSINESS_SESSION',
  'empty shop has explicit no-current-session state');
select ok(public.owner_sales_summary('92000000-0000-4000-8000-000000000001','TODAY')->'grossSalesCents'='null'::jsonb,
  'Today without a session does not fabricate zero sales');
select is(public.owner_cash_summary('92000000-0000-4000-8000-000000000001')->>'status','NO_CURRENT_BUSINESS_SESSION',
  'cash response preserves no-session state');
select is(public.owner_stock_summary('92000000-0000-4000-8000-000000000001')->>'status','AVAILABLE',
  'empty stock response remains an available canonical read');
select ok(not (public.owner_stock_summary('92000000-0000-4000-8000-000000000001') ?| array['products','reconciliation','receiving']),
  'Stock summary response contains no unbounded detail arrays');
select ok(position('list_stock_products' in pg_get_functiondef('public.owner_stock_summary(uuid)'::regprocedure))=0
  and position('private.owner_current_stock_reconciliation' in pg_get_functiondef('public.owner_stock_summary(uuid)'::regprocedure))>0
  and position('list_stock_reconciliation' in pg_get_functiondef('public.owner_stock_summary(uuid)'::regprocedure))=0
  and position('list_receiving_lines' in pg_get_functiondef('public.owner_stock_summary(uuid)'::regprocedure))=0
  and (length(pg_get_functiondef('public.owner_stock_summary(uuid)'::regprocedure))
    - length(replace(pg_get_functiondef('public.owner_stock_summary(uuid)'::regprocedure),'owner_current_stock_reconciliation','')))
    = length('owner_current_stock_reconciliation')
  and position('private.owner_current_stock_reconciliation' in pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure))>0
  and position('list_stock_reconciliation' in pg_get_functiondef('public.owner_attention_page(uuid,integer,jsonb)'::regprocedure))=0
  and position('public.owner_stock_summary' in pg_get_functiondef('public.owner_home_summary(uuid)'::regprocedure))>0
  and position('public.owner_attention_page' in pg_get_functiondef('public.owner_home_summary(uuid)'::regprocedure))>0
  and position('list_stock_reconciliation' in pg_get_functiondef('public.owner_home_summary(uuid)'::regprocedure))=0
  and position('private.stock_reconciliation_count' in pg_get_functiondef('private.owner_current_stock_reconciliation(uuid)'::regprocedure))>0
  and position('private.stock_reconciliation_count' in pg_get_functiondef('public.list_stock_reconciliation(uuid)'::regprocedure))>0,
  'Stock summary and Attention use bounded shared canonical reconciliation while Home composes their bounded reads');
select ok(position('private.stock_count_state(private.stock_reconciliation_counts(p_shop_id,array[v_count_id])' in pg_get_functiondef('public.owner_stock_summary(uuid)'::regprocedure))>0
  and position('private.stock_count_state' in pg_get_functiondef('private.owner_current_stock_reconciliation(uuid)'::regprocedure))=0,
  'Stock countState derives from the full one-count canonical projection, not the unresolved Owner set');
select ok(position('private.stock_supersession_evidence' in pg_get_functiondef('private.stock_reconciliation_counts(uuid,uuid[])'::regprocedure))>0
  and position('private.stock_supersession_evidence' in pg_get_functiondef('private.owner_current_stock_reconciliation(uuid)'::regprocedure))>0
  and position('evidence as materialized' in lower(pg_get_functiondef('private.owner_current_stock_reconciliation(uuid)'::regprocedure)))>0
  and position('latest_applicable as materialized' in lower(pg_get_functiondef('private.owner_current_stock_reconciliation(uuid)'::regprocedure)))>0
  and position('stock_count_scope_exclusions' in pg_get_functiondef('private.owner_current_stock_reconciliation(uuid)'::regprocedure))=0
  and position('inactive_zero_expected' in pg_get_viewdef('private.stock_supersession_evidence'::regclass))>0
  and position('not_initialized' in pg_get_viewdef('private.stock_supersession_evidence'::regclass))=0,
  'canonical and bounded reconciliation share the set-based supersession predicate limited to inactive_zero_expected exclusions');
select ok(not has_function_privilege('authenticated','private.stock_count_state(jsonb)','execute')
  and not has_table_privilege('authenticated','private.stock_supersession_evidence','select'),
  'count-state and supersession helpers are not directly readable');
select is(public.owner_credit_summary('92000000-0000-4000-8000-000000000001')->>'outstandingCents','0',
  'empty credit aggregate is canonical zero');
select is(jsonb_array_length(public.owner_freshness_summary('92000000-0000-4000-8000-000000000001')->'devices'),0,
  'freshness response has no fabricated check-in lane');
select is(public.owner_attention_page('92000000-0000-4000-8000-000000000001',100)->>'count','0',
  'canonical attention count equals its empty item list');
select is(jsonb_array_length(public.owner_activity_page('92000000-0000-4000-8000-000000000001',100)->'items'),0,
  'empty activity page returns no inferred events');
select ok(not (public.owner_home_summary('92000000-0000-4000-8000-000000000001') ?| array['salesRows','stockRows','creditRows','activity']),
  'Home response contains only headline module facts');
select throws_ok($$select public.owner_session_windows('92000000-0000-4000-8000-000000000002')$$,'42501','not_authorized',
  'Owner cannot query another shop');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"91000000-0000-4000-8000-000000000002","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_attention_page('92000000-0000-4000-8000-000000000001',100)$$,'42501','not_authorized',
  'Worker cannot call Owner attention read');
reset role;

update public.shop_memberships set revoked_at=now() where id='93000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub','91000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"91000000-0000-4000-8000-000000000001","role":"authenticated","aud":"authenticated"}',true);
select throws_ok($$select public.owner_session_windows('92000000-0000-4000-8000-000000000001')$$,'42501','not_authorized',
  'revoked Owner cannot call dashboard reads');
reset role;

select is(private.stock_count_state('{"lines":[]}'::jsonb),'SUBMITTED','a count without lines is SUBMITTED');
select is(private.stock_count_state('{"lines":[{"state":"zero_difference"}]}'::jsonb),'SUBMITTED',
  'a count whose lines all match is SUBMITTED');
select is(private.stock_count_state('{"lines":[{"state":"zero_difference"},{"state":"adjusted"},{"state":"not_adjusted"}]}'::jsonb),'RECONCILED',
  'every discrepancy line decided is RECONCILED');
select is(private.stock_count_state('{"lines":[{"state":"adjusted"},{"state":"superseded"}]}'::jsonb),'DISCREPANCY',
  'an undecided non-zero line outside A6 (superseded) is DISCREPANCY, not RECONCILED');
select is(private.stock_count_state('{"lines":[{"state":"superseded"},{"state":"pending"},{"state":"adjusted"}]}'::jsonb),'RECONCILIATION_REQUIRED',
  'a pending A6 line is RECONCILIATION_REQUIRED');
select is(private.stock_count_state('{"lines":[{"state":"pending"},{"state":"pending_investigation"}]}'::jsonb),'BLOCKED',
  'an undecidable line blocked by unresolved operations is BLOCKED');

select * from finish();
rollback;
