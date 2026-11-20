begin;
-- Fixture: these suites model purchase orders created BEFORE the procurement cutover (rolled back with the transaction).
update private.procurement_policy set new_orders_allowed=true;

select no_plan();

-- Sprint 11.4 Migration A: canonical opening-only initialization, zero opening,
-- initialization guards on every physical writer, and ordinary receipt safety.
-- Every rejection proves zero business effects, not only the result code.

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
('c1000000-0000-4000-8000-000000000001','authenticated','authenticated','init-owner@example.test','',now(),'{}','{}'),
('c1000000-0000-4000-8000-000000000002','authenticated','authenticated','init-worker@example.test','',now(),'{}','{}');
insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
('c1000000-0000-4000-8000-000000000003','authenticated','authenticated','init-foreign-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('c0000000-0000-4000-8000-000000000001','Initialization fixture'),
 ('c0000000-0000-4000-8000-000000000002','Foreign initialization fixture');
insert into public.shop_memberships(shop_id,user_id,role) values
('c0000000-0000-4000-8000-000000000001','c1000000-0000-4000-8000-000000000001','owner'),
('c0000000-0000-4000-8000-000000000001','c1000000-0000-4000-8000-000000000002','worker'),
('c0000000-0000-4000-8000-000000000002','c1000000-0000-4000-8000-000000000003','owner');
insert into public.devices(shop_id,id,first_seen_by) values
('c0000000-0000-4000-8000-000000000001','c3000000-0000-4000-8000-000000000001','c1000000-0000-4000-8000-000000000001');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
-- Envelope carries the actor's CURRENT active membership (provenance is required by ordinary receipt, I14).
create function pg_temp.env(op uuid,op_type text,version integer,seq bigint,payload jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',op_type,'payloadVersion',version,
    'shopId','c0000000-0000-4000-8000-000000000001','actorId','c1000000-0000-4000-8000-000000000001',
    'deviceId','c3000000-0000-4000-8000-000000000001','localSequence',seq,'shopSessionId','c2000000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-10-12T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
  || jsonb_build_object('actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='c0000000-0000-4000-8000-000000000001' and m.user_id='c1000000-0000-4000-8000-000000000001' and m.revoked_at is null))
$$;
create function pg_temp.op(n integer) returns uuid language sql immutable as $$ select ('c6000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.uid(prefix text,n integer) returns uuid language sql immutable as $$ select (prefix || '-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
-- Effects of one operation across every physical and money surface it could touch.
create function pg_temp.effects(target_op uuid) returns jsonb language sql stable security definer as $$
  select jsonb_build_object(
    'sales',(select count(*) from public.sales where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'payments',(select count(*) from public.sale_payments where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'purchases',(select count(*) from public.purchases where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'receipts',(select count(*) from public.receipts where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'conversions',(select count(*) from public.inventory_conversions where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'write_offs',(select count(*) from public.stock_write_offs where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'openings',(select count(*) from public.inventory_openings where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'movements',(select count(*) from public.inventory_movements where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'cash',(select count(*) from public.cash_movements where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'expenses',(select count(*) from public.expenses where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=target_op));
$$;

-- Owner session and catalogue fixtures (owner acts through production RPCs).
set local role authenticated;
select pg_temp.act('c1000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('c2000000-0000-4000-8000-000000000001','c0000000-0000-4000-8000-000000000001')$$,'owner opens the initialization session');
select lives_ok($$select public.activate_shop_session('c2000000-0000-4000-8000-000000000001')$$,'initialization session is active');
select lives_ok($$select public.create_product('c4000000-0000-4000-8000-000000000001','c0000000-0000-4000-8000-000000000001','Positive stock litre','physical','litre','fixed','c5000000-0000-4000-8000-000000000001',1000)$$,'positive-opening product exists');
select lives_ok($$select public.create_product('c4000000-0000-4000-8000-000000000002','c0000000-0000-4000-8000-000000000001','Zero stock litre','physical','litre','fixed','c5000000-0000-4000-8000-000000000002',1000)$$,'zero-opening product exists');
select lives_ok($$select public.create_product('c4000000-0000-4000-8000-000000000003','c0000000-0000-4000-8000-000000000001','Uninitialized litre','physical','litre','fixed','c5000000-0000-4000-8000-000000000003',1000)$$,'uninitialized product exists');
select lives_ok($$select public.create_product('c4000000-0000-4000-8000-000000000004','c0000000-0000-4000-8000-000000000001','Receipt litre','physical','litre','not_for_sale',null,null)$$,'receipt product exists');
select lives_ok($$select public.create_product('c4000000-0000-4000-8000-000000000005','c0000000-0000-4000-8000-000000000001','Digital service','digital_service','each','entered_at_sale',null,null)$$,'digital service exists');
select lives_ok($$select public.create_supplier('c7000000-0000-4000-8000-000000000001','c0000000-0000-4000-8000-000000000001','Init supplier')$$,'owner creates supplier');

-- Initialization writers with no opening: every product must remain uninitialized.
select is(public.create_sale(pg_temp.env(pg_temp.op(1),'sale.create',2,1,jsonb_build_object('saleId',pg_temp.uid('c8000000',1),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',1),'method','cash','amountCents','1000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',1),'productId','c4000000-0000-4000-8000-000000000003','pricingMode','fixed','quantityThousandths','1000','priceId','c5000000-0000-4000-8000-000000000003','expectedLineTotalCents','1000')))))->>'code',
  'inventory_not_initialized','physical Sale before any opening is rejected by canonical initialization');
select is(pg_temp.effects(pg_temp.op(1)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),'rejected pre-opening Sale has zero sale, tender, movement, cash or expense effects');

select is(public.create_sale(pg_temp.env(pg_temp.op(2),'sale.create',2,2,jsonb_build_object('saleId',pg_temp.uid('c8000000',2),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',2),'method','cash','amountCents','1000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',2),'productId','c4000000-0000-4000-8000-000000000003','pricingMode','fixed','quantityThousandths','1000','priceId','c5000000-0000-4000-8000-000000000003','expectedLineTotalCents','1000')))))->>'code',
  'inventory_not_initialized','retry of the uninitialized Sale stays rejected (no state change by rejection)');

-- Zero opening: initializes with a line and no zero movement (I4).
select is(public.inventory_opening_balance(pg_temp.env(pg_temp.op(3),'inventory.opening_balance',1,3,jsonb_build_object('openingId',pg_temp.uid('cb000000',1),'lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.uid('cc000000',1),'productId','c4000000-0000-4000-8000-000000000002','quantityThousandths','0')))))->>'code','opening_recorded','explicit zero opening is accepted');
select is((select count(*)::int from public.inventory_opening_lines where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000002' and quantity=0),1,'zero opening records one immutable zero line');
select is((select count(*)::int from public.inventory_movements where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000002'),0,'zero opening inserts no zero-valued movement');
select is((select is_initialized from public.inventory_balance_view where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000002'),true,'balance projection treats an immutable zero opening line as initialized');
select is((public.owner_stock_summary('c0000000-0000-4000-8000-000000000001')->'counts'->>'notInitialized')::integer,3,'Owner summary excludes the zero-opened product from uninitialized count');
select is((public.owner_stock_summary('c0000000-0000-4000-8000-000000000001')->'counts'->>'outOfStock')::integer,1,'Owner summary counts zero-opened sellable stock as out of stock');
select is(public.owner_stock_summary('c0000000-0000-4000-8000-000000000001')->>'quality','UNKNOWN','quality remains unknown while other active products are genuinely uninitialized');
select is((select count(*)::integer from public.inventory_balance_view where shop_id='c0000000-0000-4000-8000-000000000002'),0,'security-invoker balance view does not expose another shop to this Owner');
select throws_ok($$select public.owner_stock_summary('c0000000-0000-4000-8000-000000000002')$$,'42501',null,'Owner summary rejects a different shop');
select is(public.inventory_opening_balance(pg_temp.env(pg_temp.op(4),'inventory.opening_balance',1,4,jsonb_build_object('openingId',pg_temp.uid('cb000000',2),'lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.uid('cc000000',2),'productId','c4000000-0000-4000-8000-000000000002','quantityThousandths','2000')))))->>'code','opening_already_initialized','zero-initialized product cannot be opened again (no mutable shortcut)');

-- Positive opening keeps its exact single movement (I3, positive behaviour unchanged).
select is(public.inventory_opening_balance(pg_temp.env(pg_temp.op(5),'inventory.opening_balance',1,5,jsonb_build_object('openingId',pg_temp.uid('cb000000',3),'lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.uid('cc000000',3),'productId','c4000000-0000-4000-8000-000000000001','quantityThousandths','3000')))))->>'code','opening_recorded','positive opening is accepted');
select is((select quantity_delta from public.inventory_movements where shop_id='c0000000-0000-4000-8000-000000000001' and opening_line_id=pg_temp.uid('cc000000',3)),3.000::numeric,'positive opening has exactly one matching movement');

-- Sale after zero and positive openings follows normal rules; oversell creates negative expected stock (I6, I10).
select is(public.create_sale(pg_temp.env(pg_temp.op(6),'sale.create',2,6,jsonb_build_object('saleId',pg_temp.uid('c8000000',6),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',6),'method','cash','amountCents','1000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',6),'productId','c4000000-0000-4000-8000-000000000002','pricingMode','fixed','quantityThousandths','1000','priceId','c5000000-0000-4000-8000-000000000002','expectedLineTotalCents','1000')))))->>'code',
  'sale_recorded','Sale of zero-initialized product is accepted and may take expected stock negative');
select is((select coalesce(sum(quantity_delta),0) from public.inventory_movements where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000002'),-1.000::numeric,'zero-initialized product expected stock is exact -1 after the Sale');
select is(public.create_sale(pg_temp.env(pg_temp.op(7),'sale.create',2,7,jsonb_build_object('saleId',pg_temp.uid('c8000000',7),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',7),'method','cash','amountCents','5000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',7),'productId','c4000000-0000-4000-8000-000000000001','pricingMode','fixed','quantityThousandths','5000','priceId','c5000000-0000-4000-8000-000000000001','expectedLineTotalCents','5000')))))->>'code',
  'sale_recorded','oversell after positive opening (3 expected, sell 5) is accepted by the existing shortage policy');
select is((select coalesce(sum(quantity_delta),0) from public.inventory_movements where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000001'),-2.000::numeric,'opening 3 then Sale 5 yields exact negative expected stock -2 (I6)');

-- Ordinary receipt needs an owner_procurement purchase; purchase.record itself is not an initializer.
select is(public.purchase_record(pg_temp.env(pg_temp.op(8),'purchase.record',1,8,jsonb_build_object('purchaseId',pg_temp.uid('cd000000',1),'supplierId','c7000000-0000-4000-8000-000000000001','purchaseDate','2026-10-12','lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.uid('ce000000',1),'productId','c4000000-0000-4000-8000-000000000003','quantityThousandths','10000','lineCostCents','5000'),
  jsonb_build_object('lineId',pg_temp.uid('ce000000',2),'productId','c4000000-0000-4000-8000-000000000004','quantityThousandths','10000','lineCostCents','6000')))))->>'code','purchase_recorded','owner procurement purchase is recorded for receipt tests');
select is(public.purchase_receive(pg_temp.env(pg_temp.op(9),'purchase.receive',1,9,jsonb_build_object('receiptId',pg_temp.uid('cf000000',1),'purchaseId',pg_temp.uid('cd000000',1),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',1),'purchaseLineId',pg_temp.uid('ce000000',1),'quantityThousandths','1000')))))->>'code','inventory_not_initialized','receipt cannot initialize an uninitialized product');
select is(pg_temp.effects(pg_temp.op(9)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),'rejected pre-opening receipt has zero receipt, movement and money effects');
select is((select count(*)::int from public.inventory_openings o join public.inventory_opening_lines l on l.shop_id=o.shop_id and l.opening_id=o.id where o.shop_id='c0000000-0000-4000-8000-000000000001' and l.product_id='c4000000-0000-4000-8000-000000000003'),0,'receipt attempt leaves the product without an opening (non-initializer)');

-- Emergency purchase v1 (still live before Migration B2) cannot initialize either.
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(10),'purchase.record_emergency',2,10,jsonb_build_object('purchaseId',pg_temp.uid('d1000000',1),'receiptId',pg_temp.uid('d2000000',1),'supplierName','Emergency supplier','reason','urgent_restock','paymentSource','non_till','paymentAmountCents','1000','lines',jsonb_build_array(
  jsonb_build_object('purchaseLineId',pg_temp.uid('d3000000',1),'receiptLineId',pg_temp.uid('d4000000',1),'productId','c4000000-0000-4000-8000-000000000003','quantityThousandths','1000','lineCostCents',null)))))->>'code','inventory_not_initialized','emergency purchase cannot initialize an uninitialized product');
select is(pg_temp.effects(pg_temp.op(10)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),'rejected pre-opening emergency purchase has zero purchase, receipt, movement and money effects');

-- Write-off cannot initialize.
select is(public.inventory_write_off(pg_temp.env(pg_temp.op(11),'inventory.write_off',1,11,jsonb_build_object('writeOffId',pg_temp.uid('d5000000',1),'lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.uid('d6000000',1),'productId','c4000000-0000-4000-8000-000000000003','quantityThousandths','1000','reasonCode','damaged')))))->>'code','inventory_not_initialized','write-off cannot initialize an uninitialized product');
select is(pg_temp.effects(pg_temp.op(11)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),'rejected pre-opening write-off has zero stock effects');

-- Conversion: uninitialized input rejects; uninitialized output rejects and is not an initializer.
select is(public.inventory_convert(pg_temp.env(pg_temp.op(12),'inventory.convert',1,12,jsonb_build_object('conversionId',pg_temp.uid('d7000000',1),
  'inputs',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('d8000000',1),'productId','c4000000-0000-4000-8000-000000000003','quantityThousandths','1000','declaredLossThousandths','0')),
  'outputs',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('d8000000',2),'productId','c4000000-0000-4000-8000-000000000002','quantityThousandths','1000')))))->>'code','inventory_not_initialized','conversion input cannot be uninitialized');
select is(pg_temp.effects(pg_temp.op(12)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),'rejected conversion with uninitialized input has zero conversion effects');
select is(public.inventory_convert(pg_temp.env(pg_temp.op(13),'inventory.convert',1,13,jsonb_build_object('conversionId',pg_temp.uid('d7000000',2),
  'inputs',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('d8000000',3),'productId','c4000000-0000-4000-8000-000000000001','quantityThousandths','1000','declaredLossThousandths','0')),
  'outputs',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('d8000000',4),'productId','c4000000-0000-4000-8000-000000000003','quantityThousandths','1000')))))->>'code','inventory_not_initialized','conversion output cannot be uninitialized');
select is(pg_temp.effects(pg_temp.op(13)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),'rejected conversion with uninitialized output has zero conversion effects');
select is((select count(*)::int from public.inventory_openings o join public.inventory_opening_lines l on l.shop_id=o.shop_id and l.opening_id=o.id where o.shop_id='c0000000-0000-4000-8000-000000000001' and l.product_id='c4000000-0000-4000-8000-000000000003'),0,'no writer initialized the product through conversion, write-off, receipt or emergency');

-- Receipt cap: remaining is ordered minus accepted receipts; no clipping, no over-receipt.
select is(public.inventory_opening_balance(pg_temp.env(pg_temp.op(14),'inventory.opening_balance',1,14,jsonb_build_object('openingId',pg_temp.uid('cb000000',4),'lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.uid('cc000000',4),'productId','c4000000-0000-4000-8000-000000000004','quantityThousandths','0')))))->>'code','opening_recorded','receipt-product zero opening enables receipt tests');
select is(public.purchase_receive(pg_temp.env(pg_temp.op(15),'purchase.receive',1,15,jsonb_build_object('receiptId',pg_temp.uid('cf000000',2),'purchaseId',pg_temp.uid('cd000000',1),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',2),'purchaseLineId',pg_temp.uid('ce000000',2),'quantityThousandths','7000')))))->>'code','receipt_recorded','receive 7 of 10 is accepted');
select is(public.purchase_receive(pg_temp.env(pg_temp.op(16),'purchase.receive',1,16,jsonb_build_object('receiptId',pg_temp.uid('cf000000',3),'purchaseId',pg_temp.uid('cd000000',1),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',3),'purchaseLineId',pg_temp.uid('ce000000',2),'quantityThousandths','4000')))))->>'code','quantity_exceeds_remaining','receive 4 with 3 remaining is rejected, never clipped');
select is(pg_temp.effects(pg_temp.op(16)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),'over-receipt has zero receipt, movement and money effects');
select is(public.purchase_receive(pg_temp.env(pg_temp.op(17),'purchase.receive',1,17,jsonb_build_object('receiptId',pg_temp.uid('cf000000',4),'purchaseId',pg_temp.uid('cd000000',1),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',4),'purchaseLineId',pg_temp.uid('ce000000',2),'quantityThousandths','3000')))))->>'code','receipt_recorded','receive exactly the remaining 3 is accepted');
select is((select coalesce(sum(quantity_delta),0) from public.inventory_movements where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000004'),10.000::numeric,'partial receipts append history and total exactly the ordered quantity');
select is(public.purchase_receive(pg_temp.env(pg_temp.op(18),'purchase.receive',1,18,jsonb_build_object('receiptId',pg_temp.uid('cf000000',5),'purchaseId',pg_temp.uid('cd000000',1),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',5),'purchaseLineId',pg_temp.uid('ce000000',2),'quantityThousandths','1000')))))->>'code','quantity_exceeds_remaining','a fully received line accepts no further ordinary receipt');

-- Multi-line receipt atomicity: one invalid line rejects the whole operation.
select is(public.purchase_receive(pg_temp.env(pg_temp.op(19),'purchase.receive',1,19,jsonb_build_object('receiptId',pg_temp.uid('cf000000',6),'purchaseId',pg_temp.uid('cd000000',1),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',6),'purchaseLineId',pg_temp.uid('ce000000',1),'quantityThousandths','1000'),
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',7),'purchaseLineId',pg_temp.uid('ce000000',2),'quantityThousandths','1000')))))->>'code','inventory_not_initialized','an uninitialized line takes precedence over the remaining check in a multi-line receipt (frozen order)');
select is(pg_temp.effects(pg_temp.op(19)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),'multi-line rejection leaves no partial receipt or movement');

-- Atomicity proof with a valid line first: line one fits, line two exceeds remaining, nothing commits.
select is(public.purchase_record(pg_temp.env(pg_temp.op(22),'purchase.record',1,22,jsonb_build_object('purchaseId',pg_temp.uid('cd000000',2),'supplierId','c7000000-0000-4000-8000-000000000001','purchaseDate','2026-10-12','lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.uid('ce000000',3),'productId','c4000000-0000-4000-8000-000000000004','quantityThousandths','5000','lineCostCents','3000'),
  jsonb_build_object('lineId',pg_temp.uid('ce000000',4),'productId','c4000000-0000-4000-8000-000000000004','quantityThousandths','5000','lineCostCents','3000')))))->>'code','purchase_recorded','second owner purchase is recorded for atomicity proof');
select is(public.purchase_receive(pg_temp.env(pg_temp.op(23),'purchase.receive',1,23,jsonb_build_object('receiptId',pg_temp.uid('cf000000',8),'purchaseId',pg_temp.uid('cd000000',2),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',9),'purchaseLineId',pg_temp.uid('ce000000',3),'quantityThousandths','3000'),
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',10),'purchaseLineId',pg_temp.uid('ce000000',4),'quantityThousandths','6000')))))->>'code','quantity_exceeds_remaining','valid first line cannot commit when a later line exceeds remaining');
select is(pg_temp.effects(pg_temp.op(23)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),'valid-first-line atomicity: no receipt, receipt line or movement from the accepted-looking line');
select is((select coalesce(sum(quantity_delta),0) from public.inventory_movements where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000004'),10.000::numeric,'receipt product stock is unchanged by the rejected atomic attempt');

-- Source-of-receipt origin: an emergency-origin purchase is never an ordinary receipt target.
-- The fixture is REAL: the receipt product is initialized (zero opening above), so the emergency purchase is accepted
-- and genuinely exists before the ordinary receipt is attempted. (The earlier d1000000-...-1 identity was only ever
-- the rejected pre-opening attempt, which made this assertion vacuous.)
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(24),'purchase.record_emergency',2,24,jsonb_build_object('purchaseId',pg_temp.uid('d1000000',2),'receiptId',pg_temp.uid('d2000000',2),'supplierName','Emergency supplier','reason','urgent_restock','paymentSource','non_till','paymentAmountCents','500','lines',jsonb_build_array(
  jsonb_build_object('purchaseLineId',pg_temp.uid('d3000000',2),'receiptLineId',pg_temp.uid('d4000000',2),'productId','c4000000-0000-4000-8000-000000000004','quantityThousandths','1000','lineCostCents','500')))))->>'code','emergency_purchase_recorded','a real emergency purchase is accepted for the initialized receipt product');
select is((select origin from public.purchases where shop_id='c0000000-0000-4000-8000-000000000001' and id=pg_temp.uid('d1000000',2)),'emergency_local','the emergency purchase genuinely exists with emergency_local origin');
select is((select count(*)::int from public.purchase_lines where shop_id='c0000000-0000-4000-8000-000000000001' and purchase_id=pg_temp.uid('d1000000',2) and id=pg_temp.uid('d3000000',2)),1,'the emergency purchase line genuinely exists');
select is(public.purchase_receive(pg_temp.env(pg_temp.op(20),'purchase.receive',1,20,jsonb_build_object('receiptId',pg_temp.uid('cf000000',7),'purchaseId',pg_temp.uid('d1000000',2),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',8),'purchaseLineId',pg_temp.uid('d3000000',2),'quantityThousandths','500')))))->>'code','purchase_not_found','a REAL emergency-origin purchase is not an ordinary receipt target');
select is(pg_temp.effects(pg_temp.op(20)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),'rejected ordinary receipt of an emergency-origin purchase has zero effects');
select is((select count(*)::int from public.receipts where shop_id='c0000000-0000-4000-8000-000000000001' and id=pg_temp.uid('cf000000',7)),0,'no ordinary receipt row exists for the emergency-origin purchase');

-- Digital service retains its existing semantics: no opening is required.
select is(public.set_digital_sale_policy('c0000000-0000-4000-8000-000000000001',true,'50000',0)->>'code','policy_recorded','owner explicitly enables digital sales with a ceiling');
select is(public.record_digital_sale(pg_temp.env(pg_temp.op(25),'sale.create',2,25,jsonb_build_object('saleId',pg_temp.uid('c8000000',25),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',25),'method','cash','amountCents','2000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',25),'productId','c4000000-0000-4000-8000-000000000005','pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','2000')))))->>'code',
  'sale_recorded','online digital-service Sale does not require physical initialization');
select is(public.record_digital_sale(pg_temp.env(pg_temp.op(25),'sale.create',2,25,jsonb_build_object('saleId',pg_temp.uid('c8000000',25),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',25),'method','cash','amountCents','2000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',25),'productId','c4000000-0000-4000-8000-000000000005','pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','2000')))))->>'code',
  'sale_recorded','same operation retry returns the canonical recorded result');
select is(pg_temp.effects(pg_temp.op(25)),jsonb_build_object('sales',1,'payments',1,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',1,'expenses',0),
  'digital sale replay creates one sale and cash effect with no inventory movement');
select is(public.record_digital_sale(pg_temp.env(pg_temp.op(29),'sale.create',2,29,jsonb_build_object('saleId',pg_temp.uid('c8000000',29),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',29),'method','card','amountCents','2500','terminalApproved',true)),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',31),'productId','c4000000-0000-4000-8000-000000000005','pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','2500')))))->>'code',
  'sale_recorded','digitally priced service can be recorded after explicit external card approval');
select is((select method from public.sale_payment_view where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(29)),'card','digital card payment is recorded with its true tender method');
select is((select terminal_approved from public.sale_payment_view where shop_id='c0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(29)),true,'digital card ledger preserves external terminal approval attestation');
select is(pg_temp.effects(pg_temp.op(29)),jsonb_build_object('sales',1,'payments',1,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),
  'digital card sale has one sale/payment and no cash or physical inventory movement');
select is(public.record_digital_sale(pg_temp.env(pg_temp.op(29),'sale.create',2,29,jsonb_build_object('saleId',pg_temp.uid('c8000000',29),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',29),'method','card','amountCents','2500','terminalApproved',true)),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',31),'productId','c4000000-0000-4000-8000-000000000005','pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','2500')))))->>'code',
  'sale_recorded','same digital card operation identity returns its canonical result');
select is(pg_temp.effects(pg_temp.op(29)),jsonb_build_object('sales',1,'payments',1,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),
  'digital card replay has no duplicate financial effects');
select is(public.create_sale(pg_temp.env(pg_temp.op(26),'sale.create',2,26,jsonb_build_object('saleId',pg_temp.uid('c8000000',26),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',26),'method','cash','amountCents','2000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',26),'productId','c4000000-0000-4000-8000-000000000005','pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','2000')))))->>'code',
  'digital_sale_online_only','direct canonical submissions cannot bypass the online digital wrapper');
select is(pg_temp.effects(pg_temp.op(26)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),
  'offline-only digital rejection has no financial or inventory effects');
select is(public.record_digital_sale(pg_temp.env(pg_temp.op(27),'sale.create',2,27,jsonb_build_object('saleId',pg_temp.uid('c8000000',27),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',27),'method','cash','amountCents','60000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',27),'productId','c4000000-0000-4000-8000-000000000005','pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','60000')))))->>'code',
  'digital_sale_ceiling_exceeded','a digital line above the Owner ceiling is rejected');
select is(pg_temp.effects(pg_temp.op(27)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),
  'above-ceiling rejection has no sale, cash or inventory effect');
select is(public.record_digital_sale(pg_temp.env(pg_temp.op(28),'sale.create',2,28,jsonb_build_object('saleId',pg_temp.uid('c8000000',28),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',28),'method','cash','amountCents','60000')),
  'lines',jsonb_build_array(
    jsonb_build_object('lineId',pg_temp.uid('ca000000',28),'productId','c4000000-0000-4000-8000-000000000005','pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','30000'),
    jsonb_build_object('lineId',pg_temp.uid('ca000000',29),'productId','c4000000-0000-4000-8000-000000000005','pricingMode','entered_at_sale','quantityThousandths','1000','unitPriceCents','30000')))))->>'code',
  'digital_sale_ceiling_exceeded','separate digital lines cannot bypass the aggregate sale ceiling');
select is(pg_temp.effects(pg_temp.op(28)),jsonb_build_object('sales',0,'payments',0,'purchases',0,'receipts',0,'conversions',0,'write_offs',0,'openings',0,'movements',0,'cash',0,'expenses',0),
  'aggregate-ceiling rejection has no partial effects');
reset role;

select is((select count(*)::int from public.inventory_movements m join public.products p on p.id=m.product_id and p.shop_id=m.shop_id where m.shop_id='c0000000-0000-4000-8000-000000000001' and p.kind='physical' and m.opening_line_id is null and not exists(select 1 from public.inventory_opening_lines l where l.shop_id=m.shop_id and l.product_id=m.product_id)),0,'no physical movement exists without a canonical opening');

-- Projection regression cases run after the original suite has proved all rejection semantics.
set local role authenticated;
select pg_temp.act('c1000000-0000-4000-8000-000000000001');
select is(public.set_product_low_stock_threshold('c0000000-0000-4000-8000-000000000001','c4000000-0000-4000-8000-000000000001','2')->>'code','threshold_set','Owner sets threshold for the projection regression');
select is(public.purchase_record(pg_temp.env(pg_temp.op(81),'purchase.record',1,81,jsonb_build_object('purchaseId',pg_temp.uid('cd000000',81),'supplierId','c7000000-0000-4000-8000-000000000001','purchaseDate','2026-10-12','lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.uid('ce000000',81),'productId','c4000000-0000-4000-8000-000000000001','quantityThousandths','4000','lineCostCents','4000')))))->>'code','purchase_recorded','Owner records procurement without adding stock');
select is(public.purchase_receive(pg_temp.env(pg_temp.op(82),'purchase.receive',1,82,jsonb_build_object('receiptId',pg_temp.uid('cf000000',81),'purchaseId',pg_temp.uid('cd000000',81),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.uid('d0000000',81),'purchaseLineId',pg_temp.uid('ce000000',81),'quantityThousandths','4000')))))->>'code','receipt_recorded','canonical receipt adds four units to the existing negative balance');
select is((select expected_quantity_thousandths::numeric from public.inventory_balance_view where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000001'),2000::numeric,'receipt projection reconciles exact movement sum to two units');
select is(public.create_sale(pg_temp.env(pg_temp.op(83),'sale.create',2,83,jsonb_build_object('saleId',pg_temp.uid('c8000000',83),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',83),'method','cash','amountCents','1000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',83),'productId','c4000000-0000-4000-8000-000000000001','pricingMode','fixed','quantityThousandths','1000','priceId','c5000000-0000-4000-8000-000000000001','expectedLineTotalCents','1000')))))->>'code','sale_recorded','canonical sale consumes one unit from received stock');
select is(public.owner_stock_summary('c0000000-0000-4000-8000-000000000001')->'counts'->>'lowStock','1','one unit remaining at a two-unit threshold is low stock');
select is(public.create_sale(pg_temp.env(pg_temp.op(84),'sale.create',2,84,jsonb_build_object('saleId',pg_temp.uid('c8000000',84),
  'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.uid('c9000000',84),'method','cash','amountCents','1000')),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.uid('ca000000',84),'productId','c4000000-0000-4000-8000-000000000001','pricingMode','fixed','quantityThousandths','1000','priceId','c5000000-0000-4000-8000-000000000001','expectedLineTotalCents','1000')))))->>'code','sale_recorded','canonical sale consumes the final expected unit');
select is((select is_initialized from public.inventory_balance_view where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000001'),true,'initialized status survives movement balance returning to zero');
select is(public.inventory_opening_balance(pg_temp.env(pg_temp.op(85),'inventory.opening_balance',1,85,jsonb_build_object('openingId',pg_temp.uid('cb000000',85),'lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.uid('cc000000',85),'productId','c4000000-0000-4000-8000-000000000003','quantityThousandths','0')))))->>'code','opening_recorded','a valid zero opening is accepted for another physical product');
select is((select is_initialized from public.inventory_balance_view where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000003'),true,'zero opening initializes without any movement');
select is((select count(*)::int from public.inventory_movements where shop_id='c0000000-0000-4000-8000-000000000001' and product_id='c4000000-0000-4000-8000-000000000003'),0,'explicit zero opening creates no movement');
select is(public.owner_stock_summary('c0000000-0000-4000-8000-000000000001')->'counts'->>'outOfStock','2','zero expected quantity counts both initialized sellable products as out of stock while negative stock is separate');
select is(public.owner_stock_summary('c0000000-0000-4000-8000-000000000001')->'counts'->>'notInitialized','0','all products with a valid opening are initialized even when expected quantity is zero');
select is((select count(*)::integer from public.inventory_balance_view where shop_id='c0000000-0000-4000-8000-000000000002'),0,'security-invoker balance view does not expose a foreign shop');
select is((select p.provolatile::text from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='list_excess_delivery_attention' and pg_catalog.oidvectortypes(p.proargtypes)='uuid, integer, jsonb'), 'v', 'delivery attention reader permits its membership lock under PostgREST read invocation');

select * from finish();
rollback;
