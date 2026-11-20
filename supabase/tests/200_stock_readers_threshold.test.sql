begin;
-- Fixture: these suites model purchase orders created BEFORE the procurement cutover (rolled back with the transaction).
update private.procurement_policy set new_orders_allowed=true;

select no_plan();

-- Sprint 11.4 Migration C: thresholds, Worker/Owner readers, excess attention, emergency cost attention, snapshot v2.

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
('a9100000-0000-4000-8000-000000000001','authenticated','authenticated','rd-owner@example.test','',now(),'{}','{}'),
('a9100000-0000-4000-8000-000000000002','authenticated','authenticated','rd-worker@example.test','',now(),'{}','{}'),
('a9100000-0000-4000-8000-000000000003','authenticated','authenticated','rd-foreign@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('a9000000-0000-4000-8000-000000000001','Readers fixture'),('a9000000-0000-4000-8000-000000000002','Foreign readers fixture');
insert into public.shop_memberships(shop_id,user_id,role) values
('a9000000-0000-4000-8000-000000000001','a9100000-0000-4000-8000-000000000001','owner'),
('a9000000-0000-4000-8000-000000000001','a9100000-0000-4000-8000-000000000002','worker'),
('a9000000-0000-4000-8000-000000000002','a9100000-0000-4000-8000-000000000003','owner');
insert into public.devices(shop_id,id,first_seen_by) values ('a9000000-0000-4000-8000-000000000001','a9200000-0000-4000-8000-000000000001','a9100000-0000-4000-8000-000000000001');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.uid(prefix text,n integer) returns uuid language sql immutable as $$ select (prefix || '-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.env(op uuid,op_type text,version integer,actor uuid,seq bigint,payload jsonb,membership uuid default null) returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',op_type,'payloadVersion',version,
    'shopId','a9000000-0000-4000-8000-000000000001','actorId',actor,'deviceId','a9200000-0000-4000-8000-000000000001',
    'localSequence',seq,'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00',
    'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
  || case when membership is null then '{}'::jsonb else jsonb_build_object('actorMembershipId',membership) end
$$;
create function pg_temp.mem(actor uuid) returns uuid language sql stable security definer as $$
  select m.id from public.shop_memberships m where m.shop_id='a9000000-0000-4000-8000-000000000001' and m.user_id=actor and m.revoked_at is null
$$;
create function pg_temp.shop() returns uuid language sql immutable as $$ select 'a9000000-0000-4000-8000-000000000001'::uuid $$;

-- Owner session, products and openings.
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('a9300000-0000-4000-8000-000000000001','a9000000-0000-4000-8000-000000000001')$$,'owner opens the readers session');
select lives_ok($$select public.activate_shop_session('a9300000-0000-4000-8000-000000000001')$$,'readers session is active');
select lives_ok($$select public.create_product('a9400000-0000-4000-8000-000000000001','a9000000-0000-4000-8000-000000000001','Threshold litre','physical','litre','fixed','a9500000-0000-4000-8000-000000000001',1000)$$,'threshold product exists');
select lives_ok($$select public.create_product('a9400000-0000-4000-8000-000000000002','a9000000-0000-4000-8000-000000000001','Each item','physical','each','not_for_sale',null,null)$$,'each-unit product exists');
select lives_ok($$select public.create_product('a9400000-0000-4000-8000-000000000003','a9000000-0000-4000-8000-000000000001','Service','digital_service','each','entered_at_sale',null,null)$$,'digital service exists');
select lives_ok($$select public.create_supplier('a9600000-0000-4000-8000-000000000001','a9000000-0000-4000-8000-000000000001','Readers supplier')$$,'supplier exists');
reset role;
-- Opening (zero) for the threshold product and the each product, through the production RPC.
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select is(public.inventory_opening_balance(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9700000',1),'operationType','inventory.opening_balance','payloadVersion',1,
  'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',1,
  'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('openingId',pg_temp.uid('a9800000',1),'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('a9900000',1),'productId','a9400000-0000-4000-8000-000000000001','quantityThousandths','5000')))))->>'code','opening_recorded','threshold product opened at 5 litres');
reset role;

-- Thresholds: exact positive set, idempotent repeat, version append, clear, and the frozen denials.
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select is(public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001','2.500')->>'code','threshold_set','owner sets an exact positive threshold');
select is(public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001','2.5')->>'code','unchanged','repeating the latest value is an idempotent no-op');
select is(public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001','4')->>'version','2','a distinct value appends the next version');
select is(public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001',null)->>'code','threshold_cleared','owner clears the threshold');
select throws_ok($$select public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001','0')$$,'22023',null,'zero threshold is denied');
select throws_ok($$select public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001','-1')$$,'22023',null,'negative threshold is denied');
select throws_ok($$select public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000002','1.5')$$,'22023',null,'finer-than-unit threshold is denied (each has zero decimals)');
select throws_ok($$select public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000003','5')$$,'22023',null,'digital service threshold is denied');
reset role;
select is((select count(*)::int from public.product_stock_threshold_history where shop_id='a9000000-0000-4000-8000-000000000001' and product_id='a9400000-0000-4000-8000-000000000001'),3,'three history versions remain (set, set, clear)');
select is((select low_stock_threshold::text from public.product_stock_threshold_current_view where shop_id='a9000000-0000-4000-8000-000000000001' and product_id='a9400000-0000-4000-8000-000000000001'),null,'current projection is the recorded NULL clear');
select throws_ok($$update public.product_stock_threshold_history set low_stock_threshold=9 where version=1$$,'23514',null,'threshold history cannot be updated');
select throws_ok($$delete from public.product_stock_threshold_history where version=1$$,'23514',null,'threshold history cannot be deleted');
select throws_ok($$insert into public.product_stock_threshold_history(shop_id,product_id,version,low_stock_threshold,changed_by) values('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001',9,1,'a9100000-0000-4000-8000-000000000001')$$,'42501',null,'a direct threshold insert without the trusted command is denied');
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000002');
select throws_ok($$select public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001','3')$$,'42501',null,'worker cannot set a threshold');
select pg_temp.act('a9100000-0000-4000-8000-000000000003');
select throws_ok($$select public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001','3')$$,'42501',null,'a foreign-shop owner cannot set a threshold');
reset role;

-- Readers: safe fields only, exact states, and Worker access.
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000002');
select is((select jsonb_array_length(public.list_stock_products('a9000000-0000-4000-8000-000000000001'))),2,'worker reads every physical product of the shop');
select ok(not exists(select 1 from jsonb_array_elements(public.list_stock_products('a9000000-0000-4000-8000-000000000001')) x(v), jsonb_object_keys(x.v) k where k not in ('productId','name','unitCode','unitMaxDecimals','isActive','isSellable','isInitialized','expectedQuantityThousandths','lowStockThresholdThousandths','thresholdVersion','inTransitThousandths','lastReceiptAt')),'stock reader exposes only the safe field set');
select is((select x.v->>'isInitialized' from jsonb_array_elements(public.list_stock_products('a9000000-0000-4000-8000-000000000001')) x(v) where x.v->>'productId'='a9400000-0000-4000-8000-000000000001'),'true','opened product is initialized');
select is((select x.v->>'expectedQuantityThousandths' from jsonb_array_elements(public.list_stock_products('a9000000-0000-4000-8000-000000000001')) x(v) where x.v->>'productId'='a9400000-0000-4000-8000-000000000001'),'5000','expected stock is exact thousandths');
select is((select x.v->>'isInitialized' from jsonb_array_elements(public.list_stock_products('a9000000-0000-4000-8000-000000000001')) x(v) where x.v->>'productId'='a9400000-0000-4000-8000-000000000002'),'false','uninitialized product is reported as not initialized');
select throws_ok($$select public.list_stock_products('a9000000-0000-4000-8000-000000000002')$$,'42501',null,'a worker of this shop cannot read another shop');
select throws_ok($$select public.list_stock_products('a9000000-0000-4000-8000-000000000002')$$,'42501',null,'a non-member is denied the stock reader');
reset role;
select is((select (public.worker_sync_snapshot('a9000000-0000-4000-8000-000000000001') ? 'snapshot_version')),false,'v1 snapshot is unchanged and has no version key') ;
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000002');
select is((public.worker_sync_snapshot_v2('a9000000-0000-4000-8000-000000000001'))->>'snapshot_version','2','v2 snapshot carries an explicit version');
select is(jsonb_array_length((public.worker_sync_snapshot_v2('a9000000-0000-4000-8000-000000000001'))->'inventory'->'initialization'),2,'v2 snapshot carries initialization for every physical product');
reset role;

-- Excess attention: over-receipt records a report only; pagination is stable across pages.
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select is(public.purchase_record(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9a00000',1),'operationType','purchase.record','payloadVersion',1,
  'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',2,
  'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'payload',jsonb_build_object('purchaseId',pg_temp.uid('a9b00000',1),'supplierId','a9600000-0000-4000-8000-000000000001','purchaseDate','2026-10-12','lines',jsonb_build_array(
    jsonb_build_object('lineId',pg_temp.uid('a9c00000',1),'productId','a9400000-0000-4000-8000-000000000001','quantityThousandths','3000','lineCostCents','900'))))
  )->>'code','purchase_recorded','owner procurement purchase for excess tests');
select is(public.purchase_receive(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9a00000',2),'operationType','purchase.receive','payloadVersion',1,
  'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',3,
  'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'actorMembershipId',pg_temp.mem('a9100000-0000-4000-8000-000000000001'),
  'payload',jsonb_build_object('receiptId',pg_temp.uid('a9d00000',1),'purchaseId',pg_temp.uid('a9b00000',1),'lines',jsonb_build_array(
    jsonb_build_object('receiptLineId',pg_temp.uid('a9e00000',1),'purchaseLineId',pg_temp.uid('a9c00000',1),'quantityThousandths','5000')))))->>'code','quantity_exceeds_remaining','over-receipt is rejected whole');
reset role;
select is((select count(*)::int from public.receipts where shop_id='a9000000-0000-4000-8000-000000000001' and operation_id=pg_temp.uid('a9a00000',2)),0,'over-receipt creates no receipt');
select is((select count(*)::int from public.inventory_movements where shop_id='a9000000-0000-4000-8000-000000000001' and operation_id=pg_temp.uid('a9a00000',2)),0,'over-receipt creates no stock movement');
select is((select count(*)::int from public.receipt_excess_attention where shop_id='a9000000-0000-4000-8000-000000000001'),1,'qualified over-receipt records one UNCONFIRMED DELIVERY REPORT');
select is((select remaining_thousandths||':'||submitted_thousandths from public.receipt_excess_attention where shop_id='a9000000-0000-4000-8000-000000000001'),'3000:5000','the report snapshots remaining and submitted quantity');

-- Malformed and foreign-origin requests create no attention row.
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select is(public.purchase_receive(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9a00000',3),'operationType','purchase.receive','payloadVersion',1,
  'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',4,
  'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'actorMembershipId',pg_temp.mem('a9100000-0000-4000-8000-000000000001'),
  'payload',jsonb_build_object('receiptId',pg_temp.uid('a9d00000',3),'purchaseId',pg_temp.uid('a9b00000',1),'lines',jsonb_build_array(
    jsonb_build_object('receiptLineId',pg_temp.uid('a9e00000',3),'purchaseLineId',pg_temp.uid('a9c00000',1),'quantityThousandths','0')))))->>'code','invalid_payload','zero quantity is malformed and not an attention case');
reset role;
select is((select count(*)::int from public.receipt_excess_attention where shop_id='a9000000-0000-4000-8000-000000000001'),1,'malformed attempt adds no attention row');

-- Owner pagination: four qualified reports across two pages of two. Stable keyset, no duplicates, no skips, exact total.
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select is(public.purchase_receive(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9a00000',10),'operationType','purchase.receive','payloadVersion',1,
  'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',10,
  'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'actorMembershipId',pg_temp.mem('a9100000-0000-4000-8000-000000000001'),
  'payload',jsonb_build_object('receiptId',pg_temp.uid('a9d00000',10),'purchaseId',pg_temp.uid('a9b00000',1),'lines',jsonb_build_array(
    jsonb_build_object('receiptLineId',pg_temp.uid('a9e00000',10),'purchaseLineId',pg_temp.uid('a9c00000',1),'quantityThousandths','4000')))))->>'code','quantity_exceeds_remaining','second over-receipt');
select is(public.purchase_receive(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9a00000',11),'operationType','purchase.receive','payloadVersion',1,
  'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',11,
  'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'actorMembershipId',pg_temp.mem('a9100000-0000-4000-8000-000000000001'),
  'payload',jsonb_build_object('receiptId',pg_temp.uid('a9d00000',11),'purchaseId',pg_temp.uid('a9b00000',1),'lines',jsonb_build_array(
    jsonb_build_object('receiptLineId',pg_temp.uid('a9e00000',11),'purchaseLineId',pg_temp.uid('a9c00000',1),'quantityThousandths','4500')))))->>'code','quantity_exceeds_remaining','third over-receipt');
select is(public.purchase_receive(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9a00000',12),'operationType','purchase.receive','payloadVersion',1,
  'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',12,
  'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'actorMembershipId',pg_temp.mem('a9100000-0000-4000-8000-000000000001'),
  'payload',jsonb_build_object('receiptId',pg_temp.uid('a9d00000',12),'purchaseId',pg_temp.uid('a9b00000',1),'lines',jsonb_build_array(
    jsonb_build_object('receiptLineId',pg_temp.uid('a9e00000',12),'purchaseLineId',pg_temp.uid('a9c00000',1),'quantityThousandths','6000')))))->>'code','quantity_exceeds_remaining','fourth over-receipt');
select is((public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000001',2,null))->>'totalCount','4','owner sees the exact total of four reports');
select is(jsonb_array_length((public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000001',2,null))->'items'),2,'first page holds two reports');
select is((public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000001',2,null))->>'hasMore','true','first page reports more pages');
select is(
  (select count(distinct x->>'operationId')::int from (
     select jsonb_array_elements((public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000001',2,null))->'items') x
     union all
     select jsonb_array_elements((public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000001',2,(public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000001',2,null))->'nextCursor'))->'items') x) t),
  4,'two pages traverse all four reports with no duplicates or skips');
select is((public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000001',2,(public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000001',2,null))->'nextCursor'))->>'hasMore','false','the last page reports no more items');
select is((public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000001',2,null)->'items'->0->>'status'),'unconfirmed_delivery_report','attention is labelled as an unconfirmed delivery report');
select is((public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000001',2,null)->'items'->0->>'recordedAsStock'),'false','attention is explicitly not recorded as stock');
select throws_ok($$select public.list_excess_delivery_attention('a9000000-0000-4000-8000-000000000002',2,null)$$,'42501',null,'a foreign owner cannot read this shop attention');
reset role;

-- Emergency cost attention: an unknown-cost emergency line is visible to the Owner; stock is still accepted.
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select is(public.purchase_record_emergency(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9a00000',20),'operationType','purchase.record_emergency','payloadVersion',2,
  'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',20,
  'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
  'actorMembershipId',pg_temp.mem('a9100000-0000-4000-8000-000000000001'),
  'payload',jsonb_build_object('purchaseId',pg_temp.uid('a9f00000',20),'receiptId',pg_temp.uid('aa000000',20),'supplierName','Cost Gap Supply','reason','unexpected_shortage',
    'paymentSource','non_till','paymentAmountCents','700','lines',jsonb_build_array(jsonb_build_object('purchaseLineId',pg_temp.uid('aa100000',20),'receiptLineId',pg_temp.uid('aa200000',20),'productId','a9400000-0000-4000-8000-000000000001','quantityThousandths','1000','lineCostCents',null)))))->>'code','emergency_purchase_recorded','emergency purchase with unknown line cost is accepted');
reset role;
select is((select jsonb_array_length(public.list_emergency_cost_attention('a9000000-0000-4000-8000-000000000001'))),1,'the unknown-cost emergency line appears as cost attention');
select is((select count(*)::int from public.receipts where shop_id='a9000000-0000-4000-8000-000000000001' and operation_id=pg_temp.uid('a9a00000',20)),1,'accepted stock is not reclassified by its unknown cost');
select is((select p.provolatile::text from pg_catalog.pg_proc p where p.oid='public.list_emergency_cost_attention(uuid)'::regprocedure),'v','emergency cost attention reader permits its membership lock under PostgREST read invocation');
-- ---------------------------------------------------------------------------
-- Sprint 11.4 I17 / I23: ordinary receipt unit precision, and accepted-path money effects.
-- Appended after the readers so earlier counts are unchanged. The each-unit product is opened at zero first.
-- ---------------------------------------------------------------------------
create function pg_temp.table_md5(t text) returns text language plpgsql stable as $fn$
declare h text; begin
  -- Keep the before/after oracle inside this test shop. The database may contain other
  -- shops, and the snapshot is taken once as authenticated Owner and once as postgres.
  execute format('select coalesce(md5(string_agg(x::text,''|'' order by x::text)),''empty'') from public.%I x where x.shop_id=$1', t)
    into h using 'a9000000-0000-4000-8000-000000000001'::uuid;
  return h; end $fn$;
create function pg_temp.receipt_state() returns text language sql stable as $$
  select concat_ws('/', pg_temp.table_md5('receipts'), pg_temp.table_md5('receipt_lines'), pg_temp.table_md5('inventory_movements'))
$$;
create function pg_temp.money_state() returns text language sql stable as $$
  select concat_ws('/', pg_temp.table_md5('expenses'), pg_temp.table_md5('cash_movements'), pg_temp.table_md5('sales'),
    pg_temp.table_md5('sale_payments'), pg_temp.table_md5('credit_repayments'), pg_temp.table_md5('bank_deposits'),
    pg_temp.table_md5('purchase_line_costs'), pg_temp.table_md5('purchases'), pg_temp.table_md5('purchase_lines'),
    pg_temp.table_md5('products'), pg_temp.table_md5('product_prices'), pg_temp.table_md5('shop_product_price_history'))
$$;
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select is(public.inventory_opening_balance(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9700000',2),'operationType','inventory.opening_balance','payloadVersion',1,'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',41,'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',jsonb_build_object('openingId',pg_temp.uid('a9800000',2),'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('a9900000',2),'productId','a9400000-0000-4000-8000-000000000002','quantityThousandths','0')))))->>'code','opening_recorded','the each-unit product is opened at exact zero before any receipt');
select is(public.purchase_record(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9a00000',41),'operationType','purchase.record','payloadVersion',1,'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',42,'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',jsonb_build_object('purchaseId',pg_temp.uid('a9b00000',41),'supplierId','a9600000-0000-4000-8000-000000000001','purchaseDate','2026-10-12','lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('a9c00000',41),'productId','a9400000-0000-4000-8000-000000000002','quantityThousandths','2000','lineCostCents','500'),jsonb_build_object('lineId',pg_temp.uid('a9c00000',42),'productId','a9400000-0000-4000-8000-000000000001','quantityThousandths','1000','lineCostCents','300')))))->>'code','purchase_recorded','owner procurement purchase with an each-unit line and a litre line');
select set_config('avyl.test.recv_before', pg_temp.receipt_state(), true);
select is(public.purchase_receive(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9a00000',42),'operationType','purchase.receive','payloadVersion',1,'actorMembershipId',pg_temp.mem('a9100000-0000-4000-8000-000000000001'),'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',43,'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',jsonb_build_object('receiptId',pg_temp.uid('a9d00000',42),'purchaseId',pg_temp.uid('a9b00000',41),'lines',jsonb_build_array(jsonb_build_object('receiptLineId',pg_temp.uid('a9e00000',41),'purchaseLineId',pg_temp.uid('a9c00000',41),'quantityThousandths','1500'),jsonb_build_object('receiptLineId',pg_temp.uid('a9e00000',42),'purchaseLineId',pg_temp.uid('a9c00000',42),'quantityThousandths','1000')))))->>'code','quantity_invalid_for_unit','a receipt line finer than the each-unit precision is refused by the ordinary receipt path');
reset role;
select is(pg_temp.receipt_state(), current_setting('avyl.test.recv_before'), 'the precision-invalid receipt leaves no receipt, receipt line or movement, including for its valid sibling line');
reset role;
select set_config('avyl.test.money_before', pg_temp.money_state(), true);
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select is(public.purchase_receive(jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.uid('a9a00000',43),'operationType','purchase.receive','payloadVersion',1,'actorMembershipId',pg_temp.mem('a9100000-0000-4000-8000-000000000001'),'shopId','a9000000-0000-4000-8000-000000000001','actorId','a9100000-0000-4000-8000-000000000001','deviceId','a9200000-0000-4000-8000-000000000001','localSequence',44,'shopSessionId','a9300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',jsonb_build_object('receiptId',pg_temp.uid('a9d00000',43),'purchaseId',pg_temp.uid('a9b00000',41),'lines',jsonb_build_array(jsonb_build_object('receiptLineId',pg_temp.uid('a9e00000',43),'purchaseLineId',pg_temp.uid('a9c00000',41),'quantityThousandths','1000'),jsonb_build_object('receiptLineId',pg_temp.uid('a9e00000',44),'purchaseLineId',pg_temp.uid('a9c00000',42),'quantityThousandths','1000')))))->>'code','receipt_recorded','a valid ordinary expected-purchase receipt is accepted');
reset role;
select is((select count(*)::int from public.receipts where shop_id='a9000000-0000-4000-8000-000000000001' and operation_id=pg_temp.uid('a9a00000',43)),1,'accepted receipt records exactly one receipt');
select is((select count(*)::int from public.inventory_movements where shop_id='a9000000-0000-4000-8000-000000000001' and operation_id=pg_temp.uid('a9a00000',43) and movement_type='receipt'),2,'accepted receipt records one positive movement per line');
select is(pg_temp.money_state(), current_setting('avyl.test.money_before'), 'accepted receipt creates zero expense, cash, payment, sale, purchase-cost, transport-expense or selling-price effects');

-- ---------------------------------------------------------------------------
-- Sprint 11.4 I51: inactive-threshold rules, with history retained through deactivate and reactivate.
-- ---------------------------------------------------------------------------
create function pg_temp.threshold_history(p_max integer) returns text language sql stable as $$
  select coalesce(md5(string_agg(h::text,'|' order by h.version)),'none') from public.product_stock_threshold_history h
   where h.product_id='a9400000-0000-4000-8000-000000000001' and h.version<=p_max
$$;
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select is(public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001','3')->>'code','threshold_set','a threshold is set while the product is active');
reset role;
select set_config('avyl.test.hist_before', pg_temp.threshold_history(4), true);
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select lives_ok($$select public.set_product_active('a9400000-0000-4000-8000-000000000001',false)$$,'owner deactivates the threshold product');
select throws_ok($$select public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001','5')$$,'P0001','threshold_product_inactive','a new non-null threshold version is denied while the product is inactive');
select is(public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001',null)->>'code','threshold_cleared','clearing the threshold is allowed while the product is inactive');
reset role;
select is(pg_temp.threshold_history(4), current_setting('avyl.test.hist_before'), 'deactivation and the clear do not rewrite or delete existing history');
select is((select count(*)::int from public.product_stock_threshold_history where product_id='a9400000-0000-4000-8000-000000000001'),5,'history keeps every version: set, set, clear, set, clear');
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select lives_ok($$select public.set_product_active('a9400000-0000-4000-8000-000000000001',true)$$,'owner reactivates the threshold product');
reset role;
select is(pg_temp.threshold_history(4), current_setting('avyl.test.hist_before'), 'reactivation leaves the prior history byte-identical');
set local role authenticated;
select pg_temp.act('a9100000-0000-4000-8000-000000000001');
select is(public.set_product_low_stock_threshold('a9000000-0000-4000-8000-000000000001','a9400000-0000-4000-8000-000000000001','6')->>'version','6','after reactivation a legitimate threshold appends the next version');
reset role;
select finish();
rollback;
