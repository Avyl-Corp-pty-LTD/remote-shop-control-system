begin;
select no_plan();

-- Migration 20261120100000: an Owner may save an opening cost declaration while the shop session is
-- open but not yet trading. Every other declaration rule is unchanged, closing still refuses, and
-- activation still needs an active session. All facts are created through the canonical writers in
-- this rollback-only transaction.

select ok(position('s.state in (''open'',''active''))' in
    pg_get_functiondef('public.inventory_costing_declaration_save_v1(jsonb)'::regprocedure))>0
  and position('s.state=''active'')' in
    pg_get_functiondef('public.inventory_costing_declaration_save_v1(jsonb)'::regprocedure))=0,
  'declaration save accepts an open or active session and no longer requires active only');
select ok((select p.prosecdef and p.proowner='postgres'::regrole and p.proconfig @> array['search_path=""']
    from pg_proc p where p.oid='public.inventory_costing_declaration_save_v1(jsonb)'::regprocedure),
  'still SECURITY DEFINER, postgres-owned, pinned search_path');
select ok(has_function_privilege('authenticated','public.inventory_costing_declaration_save_v1(jsonb)','EXECUTE')
  and not has_function_privilege('anon','public.inventory_costing_declaration_save_v1(jsonb)','EXECUTE'),
  'grants unchanged: authenticated may execute, anon may not');
select ok(position('costing_already_active' in pg_get_functiondef('public.inventory_costing_declaration_save_v1(jsonb)'::regprocedure))>0
  and position('declaration_revision_conflict' in pg_get_functiondef('public.inventory_costing_declaration_save_v1(jsonb)'::regprocedure))>0
  and position('declaration_saved_stale' in pg_get_functiondef('public.inventory_costing_declaration_save_v1(jsonb)'::regprocedure))>0
  and position('op.actor_role<>''owner''' in pg_get_functiondef('public.inventory_costing_declaration_save_v1(jsonb)'::regprocedure))>0,
  'the active-costing refusal, revision conflict, stale flag and Owner-only rule are all still present');
select ok(position('state=''active''' in pg_get_functiondef('public.inventory_costing_activate(jsonb)'::regprocedure))>0
  or position('state<>''active''' in pg_get_functiondef('public.inventory_costing_activate(jsonb)'::regprocedure))>0
  or position('session_not_active' in pg_get_functiondef('public.inventory_costing_activate(jsonb)'::regprocedure))>0,
  'activation keeps its own active-session rule (not changed by this migration)');

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('55400000-0000-4000-8000-000000000001','authenticated','authenticated','cost-before-trading@example.test','',now(),'{}','{}'),
 ('55400000-0000-4000-8000-000000000002','authenticated','authenticated','cost-before-trading-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('55410000-0000-4000-8000-000000000001','Cost before trading');
insert into public.shop_memberships(id,shop_id,user_id,role) values
 ('55420000-0000-4000-8000-000000000001','55410000-0000-4000-8000-000000000001','55400000-0000-4000-8000-000000000001','owner'),
 ('55420000-0000-4000-8000-000000000002','55410000-0000-4000-8000-000000000001','55400000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('55410000-0000-4000-8000-000000000001','55430000-0000-4000-8000-000000000001','55400000-0000-4000-8000-000000000001'),
 ('55410000-0000-4000-8000-000000000001','55430000-0000-4000-8000-000000000002','55400000-0000-4000-8000-000000000002');

create function pg_temp.act(target_actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',target_actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',target_actor,'role','authenticated','aud','authenticated')::text,true)
$$;
create function pg_temp.env(target_actor uuid,target_seq bigint,target_operation uuid,target_type text,target_payload jsonb)
returns jsonb language sql stable security definer as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',target_operation,'operationType',target_type,'payloadVersion',1,
    'shopId','55410000-0000-4000-8000-000000000001','actorId',target_actor,
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='55410000-0000-4000-8000-000000000001' and m.user_id=target_actor),
    'deviceId',(select d.id from public.devices d where d.shop_id='55410000-0000-4000-8000-000000000001' and d.first_seen_by=target_actor),
    'localSequence',target_seq,'shopSessionId','55440000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-11-20T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',target_payload)
$$;
create function pg_temp.declare_cost(target_actor uuid,target_seq bigint,target_operation uuid,target_product uuid,
  target_qty text,target_basis text,target_value text,target_revision uuid)
returns jsonb language sql as $$
  select public.inventory_costing_declaration_save_v1(pg_temp.env(target_actor,target_seq,target_operation,
    'inventory.costing.declaration_save',
    jsonb_build_object('productId',target_product,'expectedQuantityThousandths',target_qty,'basis',target_basis,
      'evidence','Supplier invoice 1042','expectedRevisionId',target_revision)
    || case when target_basis='known' then jsonb_build_object('valueMinor',target_value) else '{}'::jsonb end))
$$;
create function pg_temp.latest_revision(target_product uuid) returns uuid language sql stable security definer as $$
  select r.revision_id from private.inventory_costing_declaration_revisions r
  where r.shop_id='55410000-0000-4000-8000-000000000001' and r.product_id=target_product
  order by r.revision_number desc limit 1
$$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;

-- Owner opens the shop session but does NOT start trading, then records opening stock and costs.
set local role authenticated;
select pg_temp.act('55400000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('55440000-0000-4000-8000-000000000001','55410000-0000-4000-8000-000000000001')$$,
  'Owner opens a session (not trading)');
select is((select state::text from public.shop_sessions where id='55440000-0000-4000-8000-000000000001'),'open',
  'the session is open, not active');
select lives_ok($$select public.create_product('55450000-0000-4000-8000-000000000001','55410000-0000-4000-8000-000000000001',
  'Paraffin 1L','physical','each','fixed','55460000-0000-4000-8000-000000000001',2500)$$,'product Paraffin');
select lives_ok($$select public.create_product('55450000-0000-4000-8000-000000000002','55410000-0000-4000-8000-000000000001',
  'Bread','physical','each','fixed','55460000-0000-4000-8000-000000000002',1500)$$,'product Bread');
select is(public.inventory_opening_balance(pg_temp.env('55400000-0000-4000-8000-000000000001',1,'55470000-0000-4000-8000-000000000001',
  'inventory.opening_balance',jsonb_build_object('openingId','55480000-0000-4000-8000-000000000001','lines',jsonb_build_array(
    jsonb_build_object('lineId','55490000-0000-4000-8000-000000000001','productId','55450000-0000-4000-8000-000000000001','quantityThousandths','5000'),
    jsonb_build_object('lineId','55490000-0000-4000-8000-000000000002','productId','55450000-0000-4000-8000-000000000002','quantityThousandths','3000')))))->>'code',
  'opening_recorded','opening stock is recorded in the open session');

select is(pg_temp.declare_cost('55400000-0000-4000-8000-000000000001',2,'55470000-0000-4000-8000-000000000002',
    '55450000-0000-4000-8000-000000000001','5000','known','12050',null)->>'code','declaration_saved',
  'a known total cost is saved while the shop is open but not trading');
select is(pg_temp.declare_cost('55400000-0000-4000-8000-000000000001',3,'55470000-0000-4000-8000-000000000003',
    '55450000-0000-4000-8000-000000000002','3000','unknown',null,null)->>'code','declaration_saved',
  'an explicitly unknown cost is saved while the shop is open but not trading');
reset role;
select is((select row(r.basis,r.value_minor,r.declared_quantity_milli::text,r.stale,r.shop_session_id)::text
    from private.inventory_costing_declaration_revisions r
    where r.shop_id='55410000-0000-4000-8000-000000000001' and r.product_id='55450000-0000-4000-8000-000000000001'),
  row('KNOWN',12050::bigint,'5000',false,'55440000-0000-4000-8000-000000000001'::uuid)::text,
  'the revision stores the exact total for the exact quantity, not stale, against the open session');
select is((select row(r.basis,r.value_minor)::text from private.inventory_costing_declaration_revisions r
    where r.shop_id='55410000-0000-4000-8000-000000000001' and r.product_id='55450000-0000-4000-8000-000000000002'),
  row('UNKNOWN',null::bigint)::text,'unknown cost stores no value (never zero)');

-- The unchanged rules still apply in an open session.
set local role authenticated;
select pg_temp.act('55400000-0000-4000-8000-000000000001');
select is(pg_temp.declare_cost('55400000-0000-4000-8000-000000000001',4,'55470000-0000-4000-8000-000000000004',
    '55450000-0000-4000-8000-000000000001','5000','known','15000',null)->>'code','declaration_revision_conflict',
  'a save without the current revision is still refused as a revision conflict');
select is(pg_temp.declare_cost('55400000-0000-4000-8000-000000000001',5,'55470000-0000-4000-8000-000000000005',
    '55450000-0000-4000-8000-000000000001','4000','known','15000',
    pg_temp.latest_revision('55450000-0000-4000-8000-000000000001'))->>'code','declaration_saved_stale',
  'a declaration for a quantity other than the stock on hand is still flagged stale');
select pg_temp.act('55400000-0000-4000-8000-000000000002');
select is(pg_temp.declare_cost('55400000-0000-4000-8000-000000000002',1,'55470000-0000-4000-8000-000000000006',
    '55450000-0000-4000-8000-000000000001','5000','known','15000',
    pg_temp.latest_revision('55450000-0000-4000-8000-000000000001'))->>'code','invalid_payload',
  'a Worker still cannot declare a cost (Owner-only)');

-- Activation still needs an active (trading) session.
select pg_temp.act('55400000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.env('55400000-0000-4000-8000-000000000001',6,'55470000-0000-4000-8000-000000000007',
  'inventory.costing.activate',jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb)))->>'code',
  'session_not_active','activation is still refused while the session is open but not trading');

-- Trading: still accepted while active.
select lives_ok($$select public.activate_shop_session('55440000-0000-4000-8000-000000000001')$$,'Owner starts trading');
select is(pg_temp.declare_cost('55400000-0000-4000-8000-000000000001',7,'55470000-0000-4000-8000-000000000008',
    '55450000-0000-4000-8000-000000000001','5000','known','16000',
    pg_temp.latest_revision('55450000-0000-4000-8000-000000000001'))->>'code','declaration_saved',
  'a cost is still saved while the shop is trading');
reset role;

-- Closing: still refused. (State set directly inside this rolled-back transaction; begin closing is
-- covered by the closing suites.)
set local session_replication_role=replica;
update public.shop_sessions set state='closing' where id='55440000-0000-4000-8000-000000000001';
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act('55400000-0000-4000-8000-000000000001');
select is(pg_temp.declare_cost('55400000-0000-4000-8000-000000000001',8,'55470000-0000-4000-8000-000000000009',
    '55450000-0000-4000-8000-000000000001','5000','known','17000',
    pg_temp.latest_revision('55450000-0000-4000-8000-000000000001'))->>'code','session_not_active',
  'a cost is still refused while the shop is closing');
reset role;

select * from finish();
rollback;
