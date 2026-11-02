begin;
select no_plan();

-- Sprint 11.4 emergency version-gate review: terminal replay ordering, new v1 zero effects, nonterminal (awaiting)
-- v1 resume after cutover, and gate privileges. The gate is a versioned SQL function; pre-cutover states are
-- produced inside this rolled-back transaction by replacing the gate with its pre-cutover value.

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
('d1000000-0000-4000-8000-000000000001','authenticated','authenticated','gate-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('d0000000-0000-4000-8000-000000000001','Version gate fixture');
insert into public.shop_memberships(shop_id,user_id,role) values ('d0000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('d0000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.op(n integer) returns uuid language sql immutable as $$ select ('d7000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.uid(prefix text,n integer) returns uuid language sql immutable as $$ select (prefix || '-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.mem() returns uuid language sql stable security definer as $$
  select m.id from public.shop_memberships m where m.shop_id='d0000000-0000-4000-8000-000000000001' and m.user_id='d1000000-0000-4000-8000-000000000001' and m.revoked_at is null
$$;
create function pg_temp.env(op uuid,version integer,seq bigint,payload jsonb,deps jsonb default '[]'::jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','purchase.record_emergency','payloadVersion',version,
    'shopId','d0000000-0000-4000-8000-000000000001','actorId','d1000000-0000-4000-8000-000000000001','deviceId','d3000000-0000-4000-8000-000000000001',
    'localSequence',seq,'shopSessionId','d2000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00',
    'timezone','Africa/Johannesburg','dependencyIds',deps,'payload',payload)
  || jsonb_build_object('actorMembershipId',pg_temp.mem())
$$;
create function pg_temp.v1payload(n integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('purchaseId',pg_temp.uid('d8000000',n),'receiptId',pg_temp.uid('d9000000',n),'supplierName','Gate Supplier','lines',
    jsonb_build_array(jsonb_build_object('purchaseLineId',pg_temp.uid('da000000',n),'receiptLineId',pg_temp.uid('db000000',n),
      'productId','d4000000-0000-4000-8000-000000000001','quantityThousandths','1000','lineCostCents',null)))
$$;
create function pg_temp.v2payload(n integer) returns jsonb language sql immutable as $$
  select pg_temp.v1payload(n) || jsonb_build_object('reason','urgent_restock','paymentSource','non_till','paymentAmountCents','500')
$$;
create function pg_temp.effects(target_op uuid) returns jsonb language sql stable security definer as $$
  select jsonb_build_object(
    'purchases',(select count(*) from public.purchases where shop_id='d0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'receipts',(select count(*) from public.receipts where shop_id='d0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'movements',(select count(*) from public.inventory_movements where shop_id='d0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'expenses',(select count(*) from public.expenses where shop_id='d0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'cash',(select count(*) from public.cash_movements where shop_id='d0000000-0000-4000-8000-000000000001' and operation_id=target_op));
$$;
create function pg_temp.zero() returns jsonb language sql immutable as $$ select jsonb_build_object('purchases',0,'receipts',0,'movements',0,'expenses',0,'cash',0) $$;
set local role authenticated;
select pg_temp.act('d1000000-0000-4000-8000-000000000001');
select public.open_shop_session('d2000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-000000000001');
select public.activate_shop_session('d2000000-0000-4000-8000-000000000001');
select public.create_product('d4000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-000000000001','Gate litre','physical','litre','fixed','d5000000-0000-4000-8000-000000000001',1000);
select public.inventory_opening_balance(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.op(1),'operationType','inventory.opening_balance','payloadVersion',1,
  'shopId','d0000000-0000-4000-8000-000000000001','actorId','d1000000-0000-4000-8000-000000000001','deviceId','d3000000-0000-4000-8000-000000000001','localSequence',1,
  'shopSessionId','d2000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('openingId',pg_temp.uid('dc000000',1),'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('dd000000',1),'productId','d4000000-0000-4000-8000-000000000001','quantityThousandths','0')))));
reset role;

-- A. Terminal replay: a v1 accepted before cutover is replayed as its stored result after cutover (replay precedes the gate).
create or replace function private.operation_minimum_gate(p_operation_type text) returns integer language sql immutable set search_path='' as $g$ select 1 $g$;
set local role authenticated;
select pg_temp.act('d1000000-0000-4000-8000-000000000001');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(2),1,2,pg_temp.v1payload(2)))->>'code','emergency_stock_recorded','pre-cutover v1 emergency is accepted');
reset role;
create or replace function private.operation_minimum_gate(p_operation_type text) returns integer language sql immutable set search_path='' as $g$ select case when p_operation_type='purchase.record_emergency' then 2 else 1 end $g$;
set local role authenticated;
select pg_temp.act('d1000000-0000-4000-8000-000000000001');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(2),1,2,pg_temp.v1payload(2)))->>'code','emergency_stock_recorded','after cutover the exact terminal v1 replay returns the stored accepted result');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(2),1,2,pg_temp.v1payload(2)))->>'replayed','true','the terminal v1 replay is marked replayed');
reset role;
select is(pg_temp.effects(pg_temp.op(2)),jsonb_build_object('purchases',1,'receipts',1,'movements',1,'expenses',0,'cash',0),'terminal replay adds no effect beyond the original accepted write');

-- B. New v1 after cutover: deterministic unsupported result and zero business effects.
set local role authenticated;
select pg_temp.act('d1000000-0000-4000-8000-000000000001');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(3),1,3,pg_temp.v1payload(3)))->>'code','unsupported_payload_version','new v1 after cutover is deterministically unsupported');
reset role;
select is((select state from public.operations where shop_id='d0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(3)),'needs_attention','the new v1 operation is terminal needs_attention');
select is(pg_temp.effects(pg_temp.op(3)),pg_temp.zero(),'new v1 after cutover has zero purchase, receipt, movement, expense and cash effects');

-- C. Nonterminal v1 created before cutover (awaiting its dependency). After cutover a resume must not run v1 business logic.
-- Rows are created through the trusted claim path (claim config set), then moved to their nonterminal state.
select set_config('avyl.operation_claim','d0000000-0000-4000-8000-000000000001:'||pg_temp.op(10)::text,true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
 values('d0000000-0000-4000-8000-000000000001',pg_temp.op(10),'system.probe',1,1,sha256(convert_to('gate-probe','UTF8')),1,'d1000000-0000-4000-8000-000000000001','owner','d3000000-0000-4000-8000-000000000001',60,'d2000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
insert into public.operation_payloads(shop_id,operation_id,payload) values('d0000000-0000-4000-8000-000000000001',pg_temp.op(10),'{}'::jsonb);
update public.operations set state='accepted',result_code='probe_recorded',result_metadata='{}',processed_at=clock_timestamp() where shop_id='d0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(10);
select set_config('avyl.operation_claim','',true);

-- The awaiting v1 emergency envelope (dependency = accepted probe). Its hash is the kernel's own semantic hash.
create temp table gate_awaiting_env as select pg_temp.env(pg_temp.op(11),1,61,pg_temp.v1payload(11),jsonb_build_array(pg_temp.op(10))) as env;
select set_config('avyl.operation_claim','d0000000-0000-4000-8000-000000000001:'||pg_temp.op(11)::text,true);
insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
 select 'd0000000-0000-4000-8000-000000000001',pg_temp.op(11),'purchase.record_emergency',1,1,
   private.operation_semantic_hash(private.parse_operation_envelope(env)),1,'d1000000-0000-4000-8000-000000000001','owner','d3000000-0000-4000-8000-000000000001',61,
   'd2000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed' from gate_awaiting_env;
insert into public.operation_payloads(shop_id,operation_id,payload) select 'd0000000-0000-4000-8000-000000000001',pg_temp.op(11),env->'payload' from gate_awaiting_env;
insert into public.operation_dependencies(shop_id,operation_id,depends_on_operation_id) values('d0000000-0000-4000-8000-000000000001',pg_temp.op(11),pg_temp.op(10));
update public.operations set state='awaiting_dependencies',result_code='dependencies_unresolved',processed_at=clock_timestamp() where shop_id='d0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(11);
select set_config('avyl.operation_claim','',true);

set local role authenticated;
select pg_temp.act('d1000000-0000-4000-8000-000000000001');
select is((select state from public.operations where shop_id='d0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(11)),'awaiting_dependencies','the pre-cutover v1 emergency is nonterminal (awaiting)');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(11),1,61,pg_temp.v1payload(11),jsonb_build_array(pg_temp.op(10))))->>'code','unsupported_payload_version','a nonterminal v1 resumed after cutover is terminalized as unsupported, not executed');
reset role;
select is((select state from public.operations where shop_id='d0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(11)),'needs_attention','the nonterminal v1 ends in needs_attention');
select is(pg_temp.effects(pg_temp.op(11)),pg_temp.zero(),'the resumed nonterminal v1 has zero business effects');

-- D. Gate and business functions are not callable by ordinary authenticated sessions; the gate is not a table.
select ok(not has_function_privilege('authenticated','private.operation_minimum_gate(text)','execute'),'the cutover gate is not executable by authenticated sessions');
select ok(not has_function_privilege('authenticated','private.purchase_record_emergency_v1(jsonb)','execute'),'the v1 business function is not directly executable');
select ok(not has_function_privilege('authenticated','private.purchase_record_emergency_v2(jsonb)','execute'),'the v2 business function is not directly executable');
select ok((select pg_get_userbyid(proowner)='postgres' from pg_proc where oid='private.operation_minimum_gate(text)'::regprocedure),'the gate is owned by the migration owner');
select ok(to_regclass('public.operation_minimum_gate') is null,'the gate is a versioned function, not client-writable table state');

select * from finish();
rollback;
