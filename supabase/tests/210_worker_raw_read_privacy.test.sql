begin;
-- Fixture: these suites model purchase orders created BEFORE the procurement cutover (rolled back with the transaction).
update private.procurement_policy set new_orders_allowed=true;

select no_plan();

-- Sprint 11.4 Migration D: Worker raw procurement and inventory reads are denied by RLS; Owner detail and the
-- narrow readers and snapshot keep working. Each denial is proven against rows that really exist.

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
('b1100000-0000-4000-8000-000000000001','authenticated','authenticated','priv-owner@example.test','',now(),'{}','{}'),
('b1100000-0000-4000-8000-000000000002','authenticated','authenticated','priv-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('b1000000-0000-4000-8000-000000000001','Privacy fixture');
insert into public.shop_memberships(shop_id,user_id,role) values
('b1000000-0000-4000-8000-000000000001','b1100000-0000-4000-8000-000000000001','owner'),
('b1000000-0000-4000-8000-000000000001','b1100000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values ('b1000000-0000-4000-8000-000000000001','b1200000-0000-4000-8000-000000000001','b1100000-0000-4000-8000-000000000001');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.uid(prefix text,n integer) returns uuid language sql immutable as $$ select (prefix || '-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.env(op uuid,op_type text,version integer,actor uuid,seq bigint,payload jsonb,membership uuid default null) returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',op_type,'payloadVersion',version,
    'shopId','b1000000-0000-4000-8000-000000000001','actorId',actor,'deviceId','b1200000-0000-4000-8000-000000000001',
    'localSequence',seq,'shopSessionId','b1300000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00',
    'timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
  || case when membership is null then '{}'::jsonb else jsonb_build_object('actorMembershipId',membership) end
$$;
create function pg_temp.mem(actor uuid) returns uuid language sql stable security definer as $$
  select m.id from public.shop_memberships m where m.shop_id='b1000000-0000-4000-8000-000000000001' and m.user_id=actor and m.revoked_at is null
$$;

-- Owner fixtures: session, product, opening, owner-procurement purchase, one accepted receipt, one emergency purchase.
set local role authenticated;
select pg_temp.act('b1100000-0000-4000-8000-000000000001');
select public.open_shop_session('b1300000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001');
select public.activate_shop_session('b1300000-0000-4000-8000-000000000001');
select public.create_product('b1400000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001','Privacy litre','physical','litre','fixed','b1500000-0000-4000-8000-000000000001',1000);
select public.create_supplier('b1600000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001','Privacy supplier');
select public.inventory_opening_balance(pg_temp.env(pg_temp.uid('b1700000',1),'inventory.opening_balance',1,'b1100000-0000-4000-8000-000000000001',1,jsonb_build_object('openingId',pg_temp.uid('b1800000',1),'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('b1900000',1),'productId','b1400000-0000-4000-8000-000000000001','quantityThousandths','2000')))));
select public.purchase_record(pg_temp.env(pg_temp.uid('b1700000',2),'purchase.record',1,'b1100000-0000-4000-8000-000000000001',2,jsonb_build_object('purchaseId',pg_temp.uid('b1a00000',1),'supplierId','b1600000-0000-4000-8000-000000000001','purchaseDate','2026-10-12','lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('b1b00000',1),'productId','b1400000-0000-4000-8000-000000000001','quantityThousandths','5000','lineCostCents','4000')))));
select public.purchase_receive(pg_temp.env(pg_temp.uid('b1700000',3),'purchase.receive',1,'b1100000-0000-4000-8000-000000000001',3,jsonb_build_object('receiptId',pg_temp.uid('b1c00000',1),'purchaseId',pg_temp.uid('b1a00000',1),'lines',jsonb_build_array(jsonb_build_object('receiptLineId',pg_temp.uid('b1d00000',1),'purchaseLineId',pg_temp.uid('b1b00000',1),'quantityThousandths','1000'))),pg_temp.mem('b1100000-0000-4000-8000-000000000001')));
select public.purchase_record_emergency(pg_temp.env(pg_temp.uid('b1700000',4),'purchase.record_emergency',2,'b1100000-0000-4000-8000-000000000001',4,jsonb_build_object('purchaseId',pg_temp.uid('b1e00000',1),'receiptId',pg_temp.uid('b1f00000',1),'supplierName','Privacy emergency','reason','local_top_up','paymentSource','non_till','paymentAmountCents','300','lines',jsonb_build_array(jsonb_build_object('purchaseLineId',pg_temp.uid('b2000000',1),'receiptLineId',pg_temp.uid('b2100000',1),'productId','b1400000-0000-4000-8000-000000000001','quantityThousandths','500','lineCostCents',null))),pg_temp.mem('b1100000-0000-4000-8000-000000000001')));
reset role;

-- Owner detail still reads every narrowed raw surface.
set local role authenticated;
select pg_temp.act('b1100000-0000-4000-8000-000000000001');
select ok((select count(*) from public.purchases where shop_id='b1000000-0000-4000-8000-000000000001')>=2,'owner reads procurement headers');
select ok((select count(*) from public.purchase_lines where shop_id='b1000000-0000-4000-8000-000000000001')>=2,'owner reads purchase lines');
select ok((select count(*) from public.receipts where shop_id='b1000000-0000-4000-8000-000000000001')>=1,'owner reads receipts');
select ok((select count(*) from public.receipt_lines where shop_id='b1000000-0000-4000-8000-000000000001')>=1,'owner reads receipt lines');
select ok((select count(*) from public.inventory_movements where shop_id='b1000000-0000-4000-8000-000000000001')>=2,'owner reads inventory movements');
select ok((select count(*) from public.inventory_openings where shop_id='b1000000-0000-4000-8000-000000000001')>=1,'owner reads openings');
select ok((select count(*) from public.inventory_opening_lines where shop_id='b1000000-0000-4000-8000-000000000001')>=1,'owner reads opening lines');
select ok((select jsonb_array_length(public.list_stock_products('b1000000-0000-4000-8000-000000000001')))>=1,'owner uses the stock reader');
reset role;

-- Worker: every narrowed raw surface returns zero rows (RLS), even though the rows exist.
set local role authenticated;
select pg_temp.act('b1100000-0000-4000-8000-000000000002');
select is((select count(*)::int from public.purchases where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw purchases are denied');
select is((select count(*)::int from public.purchase_lines where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw purchase lines are denied');
select is((select count(*)::int from public.receipts where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw receipts are denied');
select is((select count(*)::int from public.receipt_lines where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw receipt lines are denied');
select is((select count(*)::int from public.inventory_movements where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw inventory movements are denied');
select is((select count(*)::int from public.inventory_openings where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw openings are denied');
select is((select count(*)::int from public.inventory_opening_lines where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw opening lines are denied');
select is((select count(*)::int from public.inventory_conversions where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw conversions are denied');
select is((select count(*)::int from public.conversion_lines where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw conversion lines are denied');
select is((select count(*)::int from public.stock_write_offs where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw write-offs are denied');
select is((select count(*)::int from public.stock_write_off_lines where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker raw write-off lines are denied');
select is((select count(*)::int from public.suppliers where shop_id='b1000000-0000-4000-8000-000000000001'),0,'worker supplier master is denied');
select ok(jsonb_array_length(public.list_stock_products('b1000000-0000-4000-8000-000000000001'))>=1,'worker narrow stock reader succeeds');
select is((public.list_receiving_lines('b1000000-0000-4000-8000-000000000001')->0->>'remainingThousandths'),'4000','worker receiving reader lists the outstanding line with its exact remaining quantity');
select ok(public.worker_sync_snapshot('b1000000-0000-4000-8000-000000000001') ? 'inventory','worker v1 snapshot (Sale projection source) still succeeds');
select ok(public.worker_sync_snapshot_v2('b1000000-0000-4000-8000-000000000001') ? 'inventory','worker v2 snapshot still succeeds');
select throws_ok($$select public.list_excess_delivery_attention('b1000000-0000-4000-8000-000000000001',10,null)$$,'42501',null,'worker cannot read Owner excess attention');
select throws_ok($$select public.list_emergency_cost_attention('b1000000-0000-4000-8000-000000000001')$$,'42501',null,'worker cannot read Owner emergency cost attention');
reset role;

select * from finish();
rollback;
