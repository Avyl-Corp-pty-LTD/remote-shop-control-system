begin;
select no_plan();

-- Sprint 11.4 Migration B2: after cutover a new emergency v1 is terminalized deterministically, with zero effects.
-- Exact replay returns the stored terminal result; v2 remains the accepted contract for Owner and Worker.

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
('f1000000-0000-4000-8000-000000000001','authenticated','authenticated','cut-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('f0000000-0000-4000-8000-000000000001','Emergency cutover fixture');
insert into public.shop_memberships(shop_id,user_id,role) values ('f0000000-0000-4000-8000-000000000001','f1000000-0000-4000-8000-000000000001','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('f0000000-0000-4000-8000-000000000001','f3000000-0000-4000-8000-000000000001','f1000000-0000-4000-8000-000000000001');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.env(op uuid,version integer,seq bigint,payload jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType','purchase.record_emergency','payloadVersion',version,
    'shopId','f0000000-0000-4000-8000-000000000001','actorId','f1000000-0000-4000-8000-000000000001','deviceId','f3000000-0000-4000-8000-000000000001',
    'localSequence',seq,'shopSessionId','f2000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00',
    'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
  || jsonb_build_object('actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='f0000000-0000-4000-8000-000000000001' and m.user_id='f1000000-0000-4000-8000-000000000001' and m.revoked_at is null))
$$;
create function pg_temp.call(op uuid,version integer,seq bigint,payload jsonb) returns jsonb language sql as $$
  select public.purchase_record_emergency(pg_temp.env(op,version,seq,payload))
$$;
create function pg_temp.v1payload(p_purchase uuid,p_receipt uuid) returns jsonb language sql immutable as $$
  select jsonb_build_object('purchaseId',p_purchase,'receiptId',p_receipt,'supplierName','Late Supplier','lines',jsonb_build_array(
    jsonb_build_object('purchaseLineId','fa000000-0000-4000-8000-000000000001','receiptLineId','fb000000-0000-4000-8000-000000000001',
      'productId','f4000000-0000-4000-8000-000000000001','quantityThousandths','1000','lineCostCents',null)))
$$;
create function pg_temp.v2payload() returns jsonb language sql immutable as $$
  select jsonb_build_object('purchaseId','f8000000-0000-4000-8000-000000000002','receiptId','f9000000-0000-4000-8000-000000000002',
    'supplierName','Owner Supplier','reason','local_top_up','paymentSource','till_cash','paymentAmountCents','1000','lines',jsonb_build_array(
    jsonb_build_object('purchaseLineId','fa000000-0000-4000-8000-000000000002','receiptLineId','fb000000-0000-4000-8000-000000000002',
      'productId','f4000000-0000-4000-8000-000000000001','quantityThousandths','1000','lineCostCents','1000')))
$$;
create function pg_temp.op(n integer) returns uuid language sql immutable as $$ select ('f7000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.open_zero(product uuid) returns jsonb language sql as $$
  select public.inventory_opening_balance(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.op(1),'operationType','inventory.opening_balance','payloadVersion',1,
    'shopId','f0000000-0000-4000-8000-000000000001','actorId','f1000000-0000-4000-8000-000000000001','deviceId','f3000000-0000-4000-8000-000000000001','localSequence',1,
    'shopSessionId','f2000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
    'payload',jsonb_build_object('openingId','f6000000-0000-4000-8000-000000000001','lines',jsonb_build_array(
      jsonb_build_object('lineId','f6100000-0000-4000-8000-000000000001','productId',product,'quantityThousandths','0')))))
$$;
create function pg_temp.purchases(target_op uuid) returns jsonb language sql stable security definer as $$
  select jsonb_build_object(
    'purchases',(select count(*) from public.purchases where shop_id='f0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'movements',(select count(*) from public.inventory_movements where shop_id='f0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'expenses',(select count(*) from public.expenses where shop_id='f0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'cash',(select count(*) from public.cash_movements where shop_id='f0000000-0000-4000-8000-000000000001' and operation_id=target_op))
$$;

set local role authenticated;
select pg_temp.act('f1000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('f2000000-0000-4000-8000-000000000001','f0000000-0000-4000-8000-000000000001')$$,'owner opens the cutover session');
select lives_ok($$select public.activate_shop_session('f2000000-0000-4000-8000-000000000001')$$,'cutover session is active');
select lives_ok($$select public.create_product('f4000000-0000-4000-8000-000000000001','f0000000-0000-4000-8000-000000000001','Cutover litre','physical','litre','fixed','f5000000-0000-4000-8000-000000000001',1000)$$,'cutover product exists');
select is(pg_temp.open_zero('f4000000-0000-4000-8000-000000000001')->>'code','opening_recorded','cutover product is initialized');

-- A new v1 execution after cutover terminalizes deterministically with its payload preserved and zero effects.
select is(pg_temp.call(pg_temp.op(2),1,2,pg_temp.v1payload('f8000000-0000-4000-8000-000000000001','f9000000-0000-4000-8000-000000000001'))->>'code','unsupported_payload_version','new emergency v1 after cutover is deterministically rejected');
select is((select state from public.operations where shop_id='f0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(2)),'needs_attention','the v1 operation terminalizes as needs_attention');
select is(pg_temp.purchases(pg_temp.op(2)),jsonb_build_object('purchases',0,'movements',0,'expenses',0,'cash',0),'cutover rejection has zero business effects');
select is(pg_temp.call(pg_temp.op(2),1,2,pg_temp.v1payload('f8000000-0000-4000-8000-000000000001','f9000000-0000-4000-8000-000000000001'))->>'replayed','true','exact replay of the terminal v1 identity returns its stored result');

-- v2 remains the accepted contract after cutover.
select is(pg_temp.call(pg_temp.op(3),2,3,pg_temp.v2payload())->>'code','emergency_purchase_recorded','owner v2 emergency purchase is accepted after cutover');

reset role;
-- The minimum is the versioned gate: only emergency purchase moves; other operations keep their registry minimum.
select is(private.operation_minimum_gate('purchase.record_emergency'),2,'emergency purchase minimum is v2 after cutover');
select is(private.operation_minimum_gate('sale.create'),1,'unrelated operations keep their minimum');
select is((select min_payload_version::integer from public.operation_types where code='purchase.record_emergency'),1,'registry minimum is unchanged (append-only registry)');
reset role;
select * from finish();
rollback;
