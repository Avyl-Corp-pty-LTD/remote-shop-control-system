begin;
select no_plan();

-- Sprint 11.4 Migration B1: purchase.record_emergency v2 (Worker and Owner, online-only).
-- Each rejection proves zero purchase, receipt, movement, expense and cash effects.

insert into auth.users (id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
('e1000000-0000-4000-8000-000000000001','authenticated','authenticated','em-owner@example.test','',now(),'{}','{}'),
('e1000000-0000-4000-8000-000000000002','authenticated','authenticated','em-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values ('e0000000-0000-4000-8000-000000000001','Emergency v2 fixture');
insert into public.shop_memberships(shop_id,user_id,role) values
('e0000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001','owner'),
('e0000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000002','worker');
insert into public.devices(shop_id,id,first_seen_by) values
('e0000000-0000-4000-8000-000000000001','e3000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.mem(actor uuid) returns uuid language sql stable security definer as $$
  select m.id from public.shop_memberships m where m.shop_id='e0000000-0000-4000-8000-000000000001' and m.user_id=actor and m.revoked_at is null
$$;
create function pg_temp.op(n integer) returns uuid language sql immutable as $$ select ('e7000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.uid(prefix text,n integer) returns uuid language sql immutable as $$ select (prefix || '-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.env(op uuid,op_type text,version integer,actor uuid,seq bigint,payload jsonb,membership uuid default null,deps jsonb default '[]'::jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',op,'operationType',op_type,'payloadVersion',version,
    'shopId','e0000000-0000-4000-8000-000000000001','actorId',actor,'deviceId','e3000000-0000-4000-8000-000000000001',
    'localSequence',seq,'shopSessionId','e2000000-0000-4000-8000-000000000001','clientCreatedAt','2026-10-12T10:00:00+02:00',
    'timezone','Africa/Johannesburg','dependencyIds',deps,'payload',payload)
  || case when membership is null then '{}'::jsonb else jsonb_build_object('actorMembershipId',membership) end
$$;
create function pg_temp.line(pl uuid,rl uuid,product uuid,qty text,cost text) returns jsonb language sql immutable as $$
  select jsonb_build_object('purchaseLineId',pl,'receiptLineId',rl,'productId',product,'quantityThousandths',qty,
    'lineCostCents', case when cost is null then 'null'::jsonb else to_jsonb(cost) end)
$$;
create function pg_temp.em(purchase uuid,receipt uuid,source text,amount text,lines jsonb,reason text default 'urgent_restock') returns jsonb language sql immutable as $$
  select jsonb_build_object('purchaseId',purchase,'receiptId',receipt,'supplierName','  Corner   Supplier ','reason',reason,
    'paymentSource',source,'paymentAmountCents',amount,'lines',lines)
$$;
create function pg_temp.effects(target_op uuid) returns jsonb language sql stable security definer as $$
  select jsonb_build_object(
    'purchases',(select count(*) from public.purchases where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'receipts',(select count(*) from public.receipts where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'receipt_lines',(select count(*) from public.receipt_lines l join public.receipts r on r.shop_id=l.shop_id and r.id=l.receipt_id where r.shop_id='e0000000-0000-4000-8000-000000000001' and r.operation_id=target_op),
    'movements',(select count(*) from public.inventory_movements where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'cost_rows',(select count(*) from public.purchase_line_costs c join public.purchase_lines l on l.shop_id=c.shop_id and l.id=c.purchase_line_id join public.purchases p on p.shop_id=l.shop_id and p.id=l.purchase_id where p.shop_id='e0000000-0000-4000-8000-000000000001' and p.operation_id=target_op),
    'expenses',(select count(*) from public.expenses where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=target_op),
    'cash',(select count(*) from public.cash_movements where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=target_op));
$$;
create function pg_temp.zero() returns jsonb language sql immutable as $$
  select jsonb_build_object('purchases',0,'receipts',0,'receipt_lines',0,'movements',0,'cost_rows',0,'expenses',0,'cash',0)
$$;

-- Owner session, products and canonical zero openings (the initialized products).
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('e2000000-0000-4000-8000-000000000001','e0000000-0000-4000-8000-000000000001')$$,'owner opens the emergency session');
select lives_ok($$select public.activate_shop_session('e2000000-0000-4000-8000-000000000001')$$,'emergency session is active');
select lives_ok($$select public.create_product('e4000000-0000-4000-8000-000000000001','e0000000-0000-4000-8000-000000000001','Emergency litre','physical','litre','fixed','e5000000-0000-4000-8000-000000000001',1000)$$,'initialized emergency product exists');
select lives_ok($$select public.create_product('e4000000-0000-4000-8000-000000000002','e0000000-0000-4000-8000-000000000001','Uninitialized emergency','physical','litre','fixed','e5000000-0000-4000-8000-000000000002',1000)$$,'uninitialized emergency product exists');
select lives_ok($$select public.create_product('e4000000-0000-4000-8000-000000000003','e0000000-0000-4000-8000-000000000001','Second emergency litre','physical','litre','not_for_sale',null,null)$$,'second initialized emergency product exists');
select is(public.inventory_opening_balance(pg_temp.env(pg_temp.op(1),'inventory.opening_balance',1,'e1000000-0000-4000-8000-000000000001',1,jsonb_build_object('openingId',pg_temp.uid('e6000000',1),'lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.uid('e6100000',1),'productId','e4000000-0000-4000-8000-000000000001','quantityThousandths','0'),
  jsonb_build_object('lineId',pg_temp.uid('e6100000',2),'productId','e4000000-0000-4000-8000-000000000003','quantityThousandths','0')))))->>'code','opening_recorded','zero openings initialize the emergency products');

-- 1. Owner valid till_cash: three facts reconcile: purchase/receipt/movements, purchase_payment expense, one cash_expense.
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(2),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',2,
  pg_temp.em(pg_temp.uid('e8000000',1),pg_temp.uid('e9000000',1),'till_cash','3000',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',1),pg_temp.uid('eb000000',1),'e4000000-0000-4000-8000-000000000001','2000','1800'),
    pg_temp.line(pg_temp.uid('ea000000',2),pg_temp.uid('eb000000',2),'e4000000-0000-4000-8000-000000000003','1000',null))),
  pg_temp.mem('e1000000-0000-4000-8000-000000000001')))->>'code','emergency_purchase_recorded','owner till_cash emergency purchase is accepted');
select is(pg_temp.effects(pg_temp.op(2)),jsonb_build_object('purchases',1,'receipts',1,'receipt_lines',2,'movements',2,'cost_rows',1,'expenses',1,'cash',1),'accepted till_cash emergency writes exactly one purchase, receipt, two movements, one cost row, one expense and one cash movement');
reset role;
select is((select amount_cents||':'||payment_source||':'||category_code from public.expenses where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(2)),'3000:till_cash:purchase_payment','the expense is the exact paid amount, purchase_payment and till cash');
select is((select delta_cents from public.cash_movements where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(2)),-3000::bigint,'till cash decreases by exactly the paid amount');
select is((select line_cost_cents from public.purchase_line_costs c join public.purchase_lines l on l.shop_id=c.shop_id and l.id=c.purchase_line_id where l.id=pg_temp.uid('ea000000',1)),1800::bigint,'known line cost is recorded exactly as cents');
select ok(not exists(select 1 from public.purchase_line_costs where purchase_line_id=pg_temp.uid('ea000000',2)),'unknown line cost creates no cost row and is never a zero row');
select is((select origin from public.purchases where shop_id='e0000000-0000-4000-8000-000000000001' and id=pg_temp.uid('e8000000',1)),'emergency_local','emergency purchase keeps its emergency origin');

-- 2. Replay and conflict: same identity returns the canonical result with zero second effect.
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000001');
select is((public.purchase_record_emergency(pg_temp.env(pg_temp.op(2),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',2,
  pg_temp.em(pg_temp.uid('e8000000',1),pg_temp.uid('e9000000',1),'till_cash','3000',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',1),pg_temp.uid('eb000000',1),'e4000000-0000-4000-8000-000000000001','2000','1800'),
    pg_temp.line(pg_temp.uid('ea000000',2),pg_temp.uid('eb000000',2),'e4000000-0000-4000-8000-000000000003','1000',null))),
  pg_temp.mem('e1000000-0000-4000-8000-000000000001'))))->>'replayed','true','exact replay returns the canonical result');
select is(pg_temp.effects(pg_temp.op(2)),jsonb_build_object('purchases',1,'receipts',1,'receipt_lines',2,'movements',2,'cost_rows',1,'expenses',1,'cash',1),'exact replay adds no purchase, movement, expense or cash effect');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(2),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',2,
  pg_temp.em(pg_temp.uid('e8000000',1),pg_temp.uid('e9000000',1),'till_cash','3100',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',1),pg_temp.uid('eb000000',1),'e4000000-0000-4000-8000-000000000001','2000','1800'),
    pg_temp.line(pg_temp.uid('ea000000',2),pg_temp.uid('eb000000',2),'e4000000-0000-4000-8000-000000000003','1000',null))),
  pg_temp.mem('e1000000-0000-4000-8000-000000000001')))->>'code','operation_id_conflict','changed payload under the same operation identity conflicts');
select is(pg_temp.effects(pg_temp.op(2)),jsonb_build_object('purchases',1,'receipts',1,'receipt_lines',2,'movements',2,'cost_rows',1,'expenses',1,'cash',1),'changed-payload conflict adds no effect');
reset role;

-- 3. Mismatch: all lines known and not equal to the paid amount is rejected before any write.
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000001');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(3),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',3,
  pg_temp.em(pg_temp.uid('e8000000',3),pg_temp.uid('e9000000',3),'till_cash','3000',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',3),pg_temp.uid('eb000000',3),'e4000000-0000-4000-8000-000000000001','2000','1000'),
    pg_temp.line(pg_temp.uid('ea000000',4),pg_temp.uid('eb000000',4),'e4000000-0000-4000-8000-000000000003','1000','1500'))),
  pg_temp.mem('e1000000-0000-4000-8000-000000000001')))->>'code','purchase_payment_amount_mismatch','known costs that do not equal the paid amount are rejected');
select is(pg_temp.effects(pg_temp.op(3)),pg_temp.zero(),'mismatch rejection has zero purchase, receipt, movement, expense and cash effects');

-- 4. Uninitialized product: an emergency purchase never initializes it.
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(4),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',4,
  pg_temp.em(pg_temp.uid('e8000000',4),pg_temp.uid('e9000000',4),'till_cash','1000',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',5),pg_temp.uid('eb000000',5),'e4000000-0000-4000-8000-000000000002','1000','1000'))),
  pg_temp.mem('e1000000-0000-4000-8000-000000000001')))->>'code','inventory_not_initialized','uninitialized product is rejected by the emergency path');
select is(pg_temp.effects(pg_temp.op(4)),pg_temp.zero(),'uninitialized emergency rejection has zero effects');
select is((select count(*)::int from public.inventory_opening_lines where shop_id='e0000000-0000-4000-8000-000000000001' and product_id='e4000000-0000-4000-8000-000000000002'),0,'emergency attempt leaves the product uninitialized (non-initializer)');
reset role;

-- 5. Worker non_till: accepted, zero till movement, the known amount is recorded truthfully.
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000002');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(5),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000002',5,
  pg_temp.em(pg_temp.uid('e8000000',5),pg_temp.uid('e9000000',5),'non_till','500',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',6),pg_temp.uid('eb000000',6),'e4000000-0000-4000-8000-000000000001','1000','500'))),
  pg_temp.mem('e1000000-0000-4000-8000-000000000002')))->>'code','emergency_purchase_recorded','worker non_till emergency purchase is accepted');
select is(pg_temp.effects(pg_temp.op(5)),jsonb_build_object('purchases',1,'receipts',1,'receipt_lines',1,'movements',1,'cost_rows',1,'expenses',1,'cash',0),'worker non_till writes purchase, receipt, movement, expense and no till movement');
reset role;
select is((select payment_source from public.expenses where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(5)),'non_till','non_till payment source is recorded');
reset role;

-- 6. Worker cannot create an emergency purchase without current membership provenance.
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000002');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(6),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000002',6,
  pg_temp.em(pg_temp.uid('e8000000',6),pg_temp.uid('e9000000',6),'non_till','500',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',7),pg_temp.uid('eb000000',7),'e4000000-0000-4000-8000-000000000001','1000','500')))))->>'code','not_authorized','missing membership provenance is denied');
select is(pg_temp.effects(pg_temp.op(6)),pg_temp.zero(),'provenance denial has zero effects');
reset role;

-- 7. Strict payload: malformed reason, zero cost, missing paid amount, and dependencies are rejected with zero effects.
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000001');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(7),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',7,
  pg_temp.em(pg_temp.uid('e8000000',7),pg_temp.uid('e9000000',7),'non_till','500',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',8),pg_temp.uid('eb000000',8),'e4000000-0000-4000-8000-000000000001','1000','500')),'free_text'),
  pg_temp.mem('e1000000-0000-4000-8000-000000000001')))->>'code','invalid_payload','free-text reason is outside the controlled set');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(8),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',8,
  pg_temp.em(pg_temp.uid('e8000000',8),pg_temp.uid('e9000000',8),'non_till','500',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',9),pg_temp.uid('eb000000',9),'e4000000-0000-4000-8000-000000000001','1000','0'))),
  pg_temp.mem('e1000000-0000-4000-8000-000000000001')))->>'code','invalid_payload','a zero line cost is never encoded as zero cents');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(9),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',9,
  pg_temp.em(pg_temp.uid('e8000000',9),pg_temp.uid('e9000000',9),'till_cash','500',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',10),pg_temp.uid('eb000000',10),'e4000000-0000-4000-8000-000000000001','1000','500')),'local_top_up')-'paymentAmountCents',
  pg_temp.mem('e1000000-0000-4000-8000-000000000001')))->>'code','invalid_payload','till cash requires an exact paid amount');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(10),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',10,
  pg_temp.em(pg_temp.uid('e8000000',10),pg_temp.uid('e9000000',10),'till_cash','500',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',11),pg_temp.uid('eb000000',11),'e4000000-0000-4000-8000-000000000001','1000','500'))),
  pg_temp.mem('e1000000-0000-4000-8000-000000000001'),jsonb_build_array(pg_temp.uid('ec000000',1))))->>'code','invalid_payload','non-empty dependencies are rejected before any dependency row');
select is(pg_temp.effects(pg_temp.op(7)),pg_temp.zero(),'malformed-payload rejection has zero effects');
select is(pg_temp.effects(pg_temp.op(10)),pg_temp.zero(),'dependency rejection has zero effects');
reset role;

-- 8. Atomicity: a fault after the purchase, receipt, movements and expense rolls the whole compound event back.
create function public.pgtap_fail_cash_movement() returns trigger language plpgsql security definer set search_path='' as $f$
begin raise exception 'injected cash fault' using errcode='XX000'; end; $f$;
create trigger pgtap_fail_cash before insert on public.cash_movements for each row when (new.amount_cents=4321) execute function public.pgtap_fail_cash_movement();
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000001');
select throws_ok($q$select public.purchase_record_emergency(pg_temp.env(pg_temp.op(11),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',11,pg_temp.em(pg_temp.uid('e8000000',11),pg_temp.uid('e9000000',11),'till_cash','4321',jsonb_build_array(pg_temp.line(pg_temp.uid('ea000000',12),pg_temp.uid('eb000000',12),'e4000000-0000-4000-8000-000000000001','1000',null)),'supplier_unavailable'),pg_temp.mem('e1000000-0000-4000-8000-000000000001')))$q$,'XX000',null,'an injected fault between writes propagates instead of committing');
reset role;
select is(pg_temp.effects(pg_temp.op(11)),pg_temp.zero(),'fault after purchase, receipt, movement and expense rolls every compound fact back');
select is((select count(*)::int from public.inventory_movements where shop_id='e0000000-0000-4000-8000-000000000001' and product_id='e4000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(11)),0,'rolled-back attempt leaves no inventory movement');
drop trigger pgtap_fail_cash on public.cash_movements;

-- 8b. Permanent payment-stage fault injection (EMERG_PAYMENT_SWALLOW). Each case injects a fault at a precise stage AFTER
-- the purchase, receipt, receipt lines, movements and (known-cost) cost rows were written, and asserts that (1) the
-- fault propagates (a stage that swallowed it would let the purchase commit without its payment) and (2) EVERY
-- canonical table is exactly unchanged, by whole-table counts and not only by this operation's rows.
create function pg_temp.snap() returns jsonb language sql stable security definer as $$
  select jsonb_build_object(
    'purchases',(select count(*) from public.purchases where shop_id='e0000000-0000-4000-8000-000000000001'),
    'purchase_lines',(select count(*) from public.purchase_lines where shop_id='e0000000-0000-4000-8000-000000000001'),
    'receipts',(select count(*) from public.receipts where shop_id='e0000000-0000-4000-8000-000000000001'),
    'receipt_lines',(select count(*) from public.receipt_lines where shop_id='e0000000-0000-4000-8000-000000000001'),
    'movements',(select count(*) from public.inventory_movements where shop_id='e0000000-0000-4000-8000-000000000001'),
    'cost_rows',(select count(*) from public.purchase_line_costs where shop_id='e0000000-0000-4000-8000-000000000001'),
    'expenses',(select count(*) from public.expenses where shop_id='e0000000-0000-4000-8000-000000000001'),
    'cash',(select count(*) from public.cash_movements where shop_id='e0000000-0000-4000-8000-000000000001'),
    'stock_p1',(select coalesce(sum(quantity_delta),0) from public.inventory_movements where shop_id='e0000000-0000-4000-8000-000000000001' and product_id='e4000000-0000-4000-8000-000000000001'));
$$;
create function public.pgtap_fail_expense() returns trigger language plpgsql security definer set search_path='' as $f$
begin raise exception 'injected expense fault' using errcode='XX000'; end; $f$;
create trigger pgtap_fail_expense_t before insert on public.expenses for each row when (new.amount_cents in (4322,4323)) execute function public.pgtap_fail_expense();
create trigger pgtap_fail_cash2 before insert on public.cash_movements for each row when (new.amount_cents=4324) execute function public.pgtap_fail_cash_movement();

-- A1. Expense stage, till_cash, known cost (cost row prepared before the fault).
select set_config('avyl.test.snap',pg_temp.snap()::text,true);
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000001');
select throws_ok($q$select public.purchase_record_emergency(pg_temp.env(pg_temp.op(50),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',50,pg_temp.em(pg_temp.uid('e8000000',50),pg_temp.uid('e9000000',50),'till_cash','4322',jsonb_build_array(pg_temp.line(pg_temp.uid('ea000000',50),pg_temp.uid('eb000000',50),'e4000000-0000-4000-8000-000000000001','1000','4322')),'supplier_unavailable'),pg_temp.mem('e1000000-0000-4000-8000-000000000001')))$q$,'XX000','injected expense fault','till_cash: a fault creating the purchase_payment expense propagates and is never swallowed');
reset role;
select is(pg_temp.effects(pg_temp.op(50)),pg_temp.zero(),'till_cash expense-stage fault: zero purchase, receipt, receipt lines, movements, cost rows, expense and cash for the operation');
select is(pg_temp.snap()::text,current_setting('avyl.test.snap'),'till_cash expense-stage fault: every canonical table and the product stock are exactly unchanged');
select is((select count(*)::int from public.operations where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(50)),0,'till_cash expense-stage fault: the failed operation leaves no operations row to replay');

-- A2. Expense stage, non_till path (no cash movement is ever reached), known cost.
select set_config('avyl.test.snap',pg_temp.snap()::text,true);
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000002');
select throws_ok($q$select public.purchase_record_emergency(pg_temp.env(pg_temp.op(51),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000002',51,pg_temp.em(pg_temp.uid('e8000000',51),pg_temp.uid('e9000000',51),'non_till','4323',jsonb_build_array(pg_temp.line(pg_temp.uid('ea000000',51),pg_temp.uid('eb000000',51),'e4000000-0000-4000-8000-000000000001','1000','4323')),'supplier_unavailable'),pg_temp.mem('e1000000-0000-4000-8000-000000000002')))$q$,'XX000','injected expense fault','non_till: a fault creating the purchase_payment expense propagates and is never swallowed');
reset role;
select is(pg_temp.effects(pg_temp.op(51)),pg_temp.zero(),'non_till expense-stage fault: zero purchase, receipt, receipt lines, movements, cost rows, expense and cash for the operation');
select is(pg_temp.snap()::text,current_setting('avyl.test.snap'),'non_till expense-stage fault: every canonical table and the product stock are exactly unchanged');

-- B. Cash-movement stage, till_cash, known cost: purchase, receipt, movements, cost row AND the expense are already
-- written when the cash movement fails; all of it must roll back.
select set_config('avyl.test.snap',pg_temp.snap()::text,true);
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000001');
select throws_ok($q$select public.purchase_record_emergency(pg_temp.env(pg_temp.op(52),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',52,pg_temp.em(pg_temp.uid('e8000000',52),pg_temp.uid('e9000000',52),'till_cash','4324',jsonb_build_array(pg_temp.line(pg_temp.uid('ea000000',52),pg_temp.uid('eb000000',52),'e4000000-0000-4000-8000-000000000001','1000','4324')),'supplier_unavailable'),pg_temp.mem('e1000000-0000-4000-8000-000000000001')))$q$,'XX000','injected cash fault','till_cash: a fault at the cash movement, after the expense was written, propagates and is never swallowed');
reset role;
select is(pg_temp.effects(pg_temp.op(52)),pg_temp.zero(),'till_cash cash-stage fault: zero purchase, receipt, receipt lines, movements, cost rows, expense and cash for the operation');
select is(pg_temp.snap()::text,current_setting('avyl.test.snap'),'till_cash cash-stage fault: every canonical table and the product stock are exactly unchanged');
drop trigger pgtap_fail_expense_t on public.expenses;
drop trigger pgtap_fail_cash2 on public.cash_movements;

-- C. Control: with the faults removed the same payload shape commits all facts (the faults, not the data, caused A1-B).
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000001');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(53),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000001',53,pg_temp.em(pg_temp.uid('e8000000',53),pg_temp.uid('e9000000',53),'till_cash','4322',jsonb_build_array(pg_temp.line(pg_temp.uid('ea000000',53),pg_temp.uid('eb000000',53),'e4000000-0000-4000-8000-000000000001','1000','4322')),'supplier_unavailable'),pg_temp.mem('e1000000-0000-4000-8000-000000000001')))->>'code','emergency_purchase_recorded','control: the identical payload shape commits when no fault is injected');
reset role;
select is(pg_temp.effects(pg_temp.op(53)),jsonb_build_object('purchases',1,'receipts',1,'receipt_lines',1,'movements',1,'cost_rows',1,'expenses',1,'cash',1),'control: all compound facts commit together');

-- Sprint 11.4 I29: an emergency identity is bound to the membership it was created under. The Worker's
-- membership is revoked and replaced. The original identity is refused and recorded terminally with zero
-- business effects; the same identity under the replacement membership cannot adopt it; an exact replay returns
-- the stored refusal; a fresh identity under the replacement membership is still accepted.
select set_config('avyl.test.m1', (select m.id::text from public.shop_memberships m where m.shop_id='e0000000-0000-4000-8000-000000000001' and m.user_id='e1000000-0000-4000-8000-000000000002' and m.revoked_at is null), true);
update public.shop_memberships set revoked_at=clock_timestamp() where id=current_setting('avyl.test.m1')::uuid;
with ins as (insert into public.shop_memberships(shop_id,user_id,role) values ('e0000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000002','worker') returning id)
  select set_config('avyl.test.m2', (select id::text from ins), true);
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000002');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(40),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000002',40,
  pg_temp.em(pg_temp.uid('e8000000',40),pg_temp.uid('e9000000',40),'non_till','500',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',41),pg_temp.uid('eb000000',41),'e4000000-0000-4000-8000-000000000001','1000','500')),'local_top_up'),
  current_setting('avyl.test.m1')::uuid))->>'code','actor_membership_revoked','the original membership-bound emergency identity is refused after its membership is revoked');
reset role;
select is((select state from public.operations where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(40)),'rejected','the refused identity is recorded terminally, not left executable');
select is(pg_temp.effects(pg_temp.op(40)), pg_temp.zero(), 'revoked-membership emergency has zero purchase, receipt, movement, expense and cash effects');
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000002');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(40),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000002',40,
  pg_temp.em(pg_temp.uid('e8000000',40),pg_temp.uid('e9000000',40),'non_till','500',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',41),pg_temp.uid('eb000000',41),'e4000000-0000-4000-8000-000000000001','1000','500')),'local_top_up'),
  current_setting('avyl.test.m2')::uuid))->>'code','actor_membership_revoked','the replacement membership cannot adopt the refused identity: the same identity returns the stored refusal, not a new execution');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(40),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000002',40,
  pg_temp.em(pg_temp.uid('e8000000',40),pg_temp.uid('e9000000',40),'non_till','500',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',41),pg_temp.uid('eb000000',41),'e4000000-0000-4000-8000-000000000001','1000','500')),'local_top_up'),
  current_setting('avyl.test.m1')::uuid))->>'replayed','true','an exact replay of the refused identity returns the stored refusal');
reset role;
select is(pg_temp.effects(pg_temp.op(40)), pg_temp.zero(), 'adoption attempt and exact replay have zero business effects');
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000002');
select is(public.purchase_record_emergency(pg_temp.env(pg_temp.op(42),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000002',42,
  pg_temp.em(pg_temp.uid('e8000000',42),pg_temp.uid('e9000000',42),'non_till','500',jsonb_build_array(
    pg_temp.line(pg_temp.uid('ea000000',43),pg_temp.uid('eb000000',43),'e4000000-0000-4000-8000-000000000001','1000','500')),'local_top_up'),
  current_setting('avyl.test.m2')::uuid))->>'code','emergency_purchase_recorded','a fresh identity under the replacement membership is accepted (denial is identity-bound)');
reset role;
-- Sprint 11.4 I29 helper guards (acceptance correction): under a revoked origin membership the helper records a
-- refusal only for the exact expected operation type and a payload version the canonical registry and gate
-- accept. Anything else returns NULL and the canonical kernel handles it without recording the identity.
set local role authenticated;
select pg_temp.act('e1000000-0000-4000-8000-000000000002');
select throws_ok($$select public.purchase_record_emergency(pg_temp.env(pg_temp.op(44),'sale.create',2,'e1000000-0000-4000-8000-000000000002',44,pg_temp.em(pg_temp.uid('e8000000',44),pg_temp.uid('e9000000',44),'non_till','500',jsonb_build_array(pg_temp.line(pg_temp.uid('ea000000',44),pg_temp.uid('eb000000',44),'e4000000-0000-4000-8000-000000000001','1000','500')),'local_top_up'),current_setting('avyl.test.m1')::uuid))$$,'22023','operation_type_mismatch','a wrong operation type under a revoked membership is refused by the kernel, not pre-recorded');
reset role;
select is((select count(*)::int from public.operations where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(44)),0,'the wrong-type identity leaves no operations row');
select is(pg_temp.effects(pg_temp.op(44)), pg_temp.zero(), 'the wrong-type identity has zero business effects');
select pg_temp.act('e1000000-0000-4000-8000-000000000002');
select is(private.emergency_membership_refusal(pg_temp.env(pg_temp.op(45),'purchase.record_emergency',3,'e1000000-0000-4000-8000-000000000002',45,pg_temp.em(pg_temp.uid('e8000000',45),pg_temp.uid('e9000000',45),'non_till','500',jsonb_build_array(pg_temp.line(pg_temp.uid('ea000000',45),pg_temp.uid('eb000000',45),'e4000000-0000-4000-8000-000000000001','1000','500')),'local_top_up'),current_setting('avyl.test.m1')::uuid),'purchase.record_emergency'), null::jsonb, 'the helper returns NULL for a payload version the registry does not accept for v2 (unsupported version)');
select is(private.emergency_membership_refusal(pg_temp.env(pg_temp.op(46),'sale.create',2,'e1000000-0000-4000-8000-000000000002',46,pg_temp.em(pg_temp.uid('e8000000',46),pg_temp.uid('e9000000',46),'non_till','500',jsonb_build_array(pg_temp.line(pg_temp.uid('ea000000',46),pg_temp.uid('eb000000',46),'e4000000-0000-4000-8000-000000000001','1000','500')),'local_top_up'),current_setting('avyl.test.m1')::uuid),'purchase.record_emergency'), null::jsonb, 'the helper returns NULL for an operation type other than the expected emergency type');
select is((select count(*)::int from public.operations where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id in (pg_temp.op(45),pg_temp.op(46))),0,'neither refused-by-guard identity leaves an operations row');
select is((select (private.emergency_membership_refusal(pg_temp.env(pg_temp.op(48),'purchase.record_emergency',2,'e1000000-0000-4000-8000-000000000002',48,pg_temp.em(pg_temp.uid('e8000000',48),pg_temp.uid('e9000000',48),'non_till','500',jsonb_build_array(pg_temp.line(pg_temp.uid('ea000000',48),pg_temp.uid('eb000000',48),'e4000000-0000-4000-8000-000000000001','1000','500')),'local_top_up'),current_setting('avyl.test.m1')::uuid),'purchase.record_emergency'))->>'code'),'actor_membership_revoked','a valid v2 envelope under the revoked origin membership is recorded as the canonical terminal refusal');
select is((select count(*)::int from public.operations where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(48) and state='rejected'),1,'the valid revoked-origin identity is recorded terminally');
select is(pg_temp.effects(pg_temp.op(48)), pg_temp.zero(), 'the valid revoked-origin refusal has zero business effects');
reset role;
-- 9. Cash-assertion narrowness (CASH_BROAD / CASH_NARROW). The cash guard is a DEFERRED constraint trigger, so an
-- ordinary pgTAP statement never evaluates it (the test transaction rolls back). `set constraints all immediate` fires
-- every queued deferred assertion now, exactly as COMMIT would. The guard must be neither too narrow (valid emergency v2
-- facts must satisfy it) nor too broad (an expense owned by any other operation type OR version must still be refused).
select is((select count(*)::int from public.operations o where o.shop_id='e0000000-0000-4000-8000-000000000001' and o.state='rejected' and o.result_code='actor_membership_revoked' and not exists(select 1 from public.operation_payloads pl where pl.shop_id=o.shop_id and pl.operation_id=o.operation_id)),0,'every recorded revoked-membership refusal stores its payload, so the deferred operation commit guard accepts it at COMMIT');
select lives_ok($$set constraints all immediate; set constraints all deferred$$,'deferred cash guard accepts every valid emergency v2 fact written above (till_cash with matching movement, non_till with none): not too narrow');

create function pg_temp.cash_claim(op uuid,op_type text,version integer,seq bigint) returns void language plpgsql set search_path='' as $f$
begin
 perform set_config('avyl.operation_claim','e0000000-0000-4000-8000-000000000001:'||op::text,true);
 perform set_config('avyl.operation_execute','e0000000-0000-4000-8000-000000000001:'||op::text,true);
 perform set_config('avyl.cash_write','e0000000-0000-4000-8000-000000000001:'||op::text,true);
 insert into public.operations(shop_id,operation_id,operation_type,payload_version,envelope_version,semantic_hash,hash_version,
  actor_user_id,actor_role,device_id,local_sequence,shop_session_id,client_created_at,timezone,state)
 values('e0000000-0000-4000-8000-000000000001',op,op_type,version,1,sha256(convert_to(op::text,'UTF8')),1,
  'e1000000-0000-4000-8000-000000000001','owner','e3000000-0000-4000-8000-000000000001',seq,'e2000000-0000-4000-8000-000000000001',now(),'Africa/Johannesburg','claimed');
 insert into public.operation_payloads(shop_id,operation_id,payload) values('e0000000-0000-4000-8000-000000000001',op,'{}');
 insert into public.expenses(id,shop_id,operation_id,shop_session_id,actor_user_id,category_code,description,amount_cents,payment_source)
  values(gen_random_uuid(),'e0000000-0000-4000-8000-000000000001',op,'e2000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001','other','Foreign expense',100,'non_till');
 update public.operations set state='accepted',result_code='accepted_for_test',processed_at=clock_timestamp()
  where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id=op;
end $f$;

select throws_ok($$do $x$ begin
 perform pg_temp.cash_claim(pg_temp.op(90),'sale.create',2,990);
 set constraints all immediate;
end $x$ $$,'23514','expense belongs to wrong operation type','an expense owned by a sale.create v2 operation (right version, wrong type) is refused by the deferred guard: not too broad');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_claim(pg_temp.op(91),'purchase.record_emergency',1,991);
 set constraints all immediate;
end $x$ $$,'23514','expense belongs to wrong operation type','an expense owned by an emergency v1 operation (right type, wrong version) is refused by the deferred guard: not too broad');
select throws_ok($$do $x$ begin
 perform pg_temp.cash_claim(pg_temp.op(92),'inventory.opening_balance',1,992);
 set constraints all immediate;
end $x$ $$,'23514','expense belongs to wrong operation type','an expense owned by an inventory operation is refused by the deferred guard');
select is((select count(*)::int from public.operations where shop_id='e0000000-0000-4000-8000-000000000001' and operation_id in (pg_temp.op(90),pg_temp.op(91),pg_temp.op(92))),0,'the refused foreign-expense claims leave no operations or expense rows behind');

select * from finish();
rollback;
