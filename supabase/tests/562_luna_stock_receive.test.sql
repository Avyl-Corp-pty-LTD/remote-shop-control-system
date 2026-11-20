begin;
select no_plan();

-- Workstream 2: inventory.stock_receive v1 (migration 20261122110000). Rolled back; synthetic data; disposable database only.
--   shop 1: activated, trading: known / free / unknown / multi-line receipts, Worker rules, cash separation, sales, legacy orders
--   shop 2: activated, open for setup (not trading)     shop 3: not activated       shop 4: refusals and tamper cases

create function pg_temp.u(k integer, kind integer, n integer) returns uuid language sql immutable as $$
  select format('559%s%s000-0000-4000-8000-%s',k,kind,lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.fixture(k integer) returns void language sql security definer as $$
  insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
   (pg_temp.u(k,1,1),'authenticated','authenticated','no-attest-'||k||'-o@example.test','',now(),'{}','{}'),
   (pg_temp.u(k,1,2),'authenticated','authenticated','no-attest-'||k||'-w@example.test','',now(),'{}','{}');
  insert into public.shops(id,name) values (pg_temp.u(k,0,1),'No attestation shop '||k);
  insert into public.shop_memberships(shop_id,user_id,role) values
   (pg_temp.u(k,0,1),pg_temp.u(k,1,1),'owner'),(pg_temp.u(k,0,1),pg_temp.u(k,1,2),'worker');
  insert into public.devices(shop_id,id,first_seen_by) values
   (pg_temp.u(k,0,1),pg_temp.u(k,2,1),pg_temp.u(k,1,1)),(pg_temp.u(k,0,1),pg_temp.u(k,2,2),pg_temp.u(k,1,2));
$$;
-- who: 1 = Owner, 2 = Worker
create function pg_temp.env(k integer, n integer, who integer, op_type text, version integer, payload jsonb, session_n integer default 1)
returns jsonb language sql stable security definer as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',format('559c%s000-0000-4000-8000-%s',k,lpad(n::text,12,'0'))::uuid,
    'operationType',op_type,'payloadVersion',version,'shopId',pg_temp.u(k,0,1),'actorId',pg_temp.u(k,1,who),
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id=pg_temp.u(k,0,1) and m.user_id=pg_temp.u(k,1,who)),
    'deviceId',pg_temp.u(k,2,who),'localSequence',n,'shopSessionId',pg_temp.u(k,3,session_n),
    'clientCreatedAt','2026-11-20T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload)
$$;
-- Owner setup in an open (not trading) session: two products, opening stock, and costs (p1 known, p2 unknown).
create function pg_temp.prep(k integer, with_costs boolean default true) returns void language plpgsql as $$
begin
  perform public.open_shop_session(pg_temp.u(k,3,1),pg_temp.u(k,0,1));
  perform public.create_product(pg_temp.u(k,4,1),pg_temp.u(k,0,1),'Paraffin '||k,'physical','each','fixed',pg_temp.u(k,5,1),1500);
  perform public.create_product(pg_temp.u(k,4,2),pg_temp.u(k,0,1),'Bread '||k,'physical','each','fixed',pg_temp.u(k,5,2),1500);
  perform public.inventory_opening_balance(pg_temp.env(k,1,1,'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.u(k,6,1),'lines',jsonb_build_array(
    jsonb_build_object('lineId',pg_temp.u(k,6,2),'productId',pg_temp.u(k,4,1),'quantityThousandths','5000'),
    jsonb_build_object('lineId',pg_temp.u(k,6,3),'productId',pg_temp.u(k,4,2),'quantityThousandths','3000')))));
  if with_costs then perform pg_temp.costs(k); end if;
end $$;
create function pg_temp.costs(k integer) returns void language plpgsql as $$
begin
    perform public.inventory_costing_declaration_save_v1(pg_temp.env(k,2,1,'inventory.costing.declaration_save',1,
      jsonb_build_object('productId',pg_temp.u(k,4,1),'expectedQuantityThousandths','5000','basis','known','valueMinor','5000','evidence','Supplier invoice','expectedRevisionId',null)));
    perform public.inventory_costing_declaration_save_v1(pg_temp.env(k,3,1,'inventory.costing.declaration_save',1,
      jsonb_build_object('productId',pg_temp.u(k,4,2),'expectedQuantityThousandths','3000','basis','unknown','evidence','Old stock, no receipt','expectedRevisionId',null)));
end $$;
create function pg_temp.pay(k integer, qty1 text default '5000') returns jsonb language sql stable as $$
  select jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    jsonb_build_object('productId',pg_temp.u(k,4,1),'expectedQuantityThousandths',qty1,'basis','known','valueMinor','5000','evidence','Supplier invoice'),
    jsonb_build_object('productId',pg_temp.u(k,4,2),'expectedQuantityThousandths','3000','basis','unknown','evidence','Old stock, no receipt')))
$$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
  values('luna.wac.bounded.v1','TEST ONLY suite 559','pgTAP suite 559') on conflict do nothing;

-- ---------- helpers (created as the owner so they can read the private cost tables) ----------
select pg_temp.fixture(1); select pg_temp.fixture(2); select pg_temp.fixture(3); select pg_temp.fixture(4); select pg_temp.fixture(5);
create function pg_temp.pos(k integer, p uuid) returns text language sql security definer as $$
  select (x.costed_milli/1000)::bigint||' known / '||(x.uncosted_milli/1000)::bigint||' unknown / valueMinor '||round(x.value_subminor/1000000,2)
  from private.cost_position(pg_temp.u(k,0,1),p) x $$;
create function pg_temp.entry_states(k integer, p uuid) returns text language sql security definer as $$
  select coalesce(string_agg(e.entry_purpose||':'||e.cost_state,',' order by e.recorded_at,e.entry_purpose),'(none)')
  from private.inventory_cost_entries e where e.shop_id=pg_temp.u(k,0,1) and e.product_id=p $$;
create function pg_temp.entries_md5(k integer) returns text language sql security definer as $$
  select md5(coalesce(string_agg(e.entry_id::text||e.cost_state||e.quantity_numerator::text||coalesce(e.value_minor_numerator::text,'-'),'|' order by e.entry_id),''))
  from private.inventory_cost_entries e where e.shop_id=pg_temp.u(k,0,1) $$;
create function pg_temp.newprod(k integer, n integer, nm text) returns void language sql as $$
  select public.create_product(pg_temp.u(k,4,n),pg_temp.u(k,0,1),nm,'physical','each','fixed',pg_temp.u(k,5,n),2500)
$$;
-- v2 and v1 opening payload builders. who 1 = Owner, 2 = Worker.
create function pg_temp.op2(k integer, n integer, who integer, lines jsonb, session_n integer default 1) returns jsonb language sql stable as $$
  select pg_temp.env(k,n,who,'inventory.opening_balance',2,jsonb_build_object('openingId',pg_temp.u(k,6,n),'lines',lines),session_n)
$$;
create function pg_temp.op1(k integer, n integer, lines jsonb) returns jsonb language sql stable as $$
  select pg_temp.env(k,n,1,'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.u(k,6,n),'lines',lines))
$$;
create function pg_temp.line(k integer, n integer, p integer, qty text, cost jsonb default null) returns jsonb language sql stable as $$
  select jsonb_build_object('lineId',pg_temp.u(k,6,n+500),'productId',pg_temp.u(k,4,p),'quantityThousandths',qty)||case when cost is null then '{}'::jsonb else jsonb_build_object('cost',cost) end
$$;
create function pg_temp.sale(k integer, n integer, p integer, qty text, total text) returns jsonb language sql as $$
  select public.create_sale(pg_temp.env(k,n,2,'sale.create',2,jsonb_build_object('saleId',pg_temp.u(k,8,n),
    'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.u(k,8,n+100),'method','cash','amountCents',total)),
    'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(k,8,n+200),'productId',pg_temp.u(k,4,p),'pricingMode','fixed',
      'quantityThousandths',qty,'priceId',pg_temp.u(k,5,p),'expectedLineTotalCents',total)))))
$$;
create function pg_temp.k(total text, ev text default 'Supplier invoice 1042') returns jsonb language sql immutable as $$
  select jsonb_build_object('basis','known','totalCostCents',total,'evidence',ev) $$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;


create function pg_temp.rl(k integer, n integer, p integer, qty text, cost jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('lineId',pg_temp.u(k,9,n+500),'productId',pg_temp.u(k,4,p),'quantityThousandths',qty,'cost',cost) $$;
create function pg_temp.rcv_env(k integer, n integer, who integer, lines jsonb, session_n integer default 1) returns jsonb language sql stable as $$
  select pg_temp.env(k,n,who,'inventory.stock_receive',1,jsonb_build_object('receiptId',pg_temp.u(k,9,n),'lines',lines),session_n) $$;
create function pg_temp.rcv(k integer, n integer, who integer, lines jsonb, session_n integer default 1) returns jsonb language sql as $$
  select public.inventory_stock_receive(pg_temp.rcv_env(k,n,who,lines,session_n)) $$;
create function pg_temp.free(ev text default 'Free sample from the supplier') returns jsonb language sql immutable as $$
  select jsonb_build_object('basis','known_zero','totalCostCents','0','evidence',ev) $$;
create function pg_temp.unk() returns jsonb language sql immutable as $$ select '{"basis":"unknown"}'::jsonb $$;
create function pg_temp.money(k integer) returns text language sql security definer as $$
  select (select count(*) from public.expenses where shop_id=pg_temp.u(k,0,1))||'/'||(select count(*) from public.cash_movements where shop_id=pg_temp.u(k,0,1)) $$;
create function pg_temp.nfacts(k integer) returns bigint language sql security definer as $$
  select count(*) from public.stock_receipt_line_costs where shop_id=pg_temp.u(k,0,1) $$;
create function pg_temp.nlegacycost(k integer) returns bigint language sql security definer as $$
  select count(*) from public.purchase_line_costs where shop_id=pg_temp.u(k,0,1) $$;
create function pg_temp.sale1(k integer, n integer, p integer, qty text, total text) returns jsonb language sql as $$
  select public.create_sale(pg_temp.env(k,n,2,'sale.create',2,jsonb_build_object('saleId',pg_temp.u(k,8,n),
    'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.u(k,8,n+100),'method','cash','amountCents',total)),
    'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(k,8,n+200),'productId',pg_temp.u(k,4,p),'pricingMode','fixed',
      'quantityThousandths',qty,'priceId',pg_temp.u(k,5,p),'expectedLineTotalCents',total))))) $$;
create function pg_temp.snap(k integer) returns text language sql security definer as $$
  select string_agg(e.cost_state||':'||round(e.value_minor_numerator/e.value_minor_denominator)::bigint,',' order by e.recorded_at) from private.inventory_cost_entries e
  where e.shop_id=pg_temp.u(k,0,1) and e.entry_purpose='sale_snapshot' $$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;

-- ---------- registration and privileges ----------
select is((select min_payload_version||'..'||max_payload_version from public.operation_types where code='inventory.stock_receive'),'1..1','the operation type is registered at version 1');
select is(private.operation_execution_policy('inventory.stock_receive',1)->>'missingSession','terminal_needs_attention','strict execution policy: a missing session is terminal, never an indefinite wait');
select ok(rcss_resolution.no_external_effect_v1('inventory.stock_receive',1),'stock receipt is classified as having no external effect');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'the pinned execution-policy fingerprint matches the new policy');
select ok(not private.offline_operation_eligible('inventory.stock_receive',1,'{}'::jsonb),'offline: stock receipt is not offline eligible (online-only v1)');
select ok(has_function_privilege('authenticated','public.inventory_stock_receive(jsonb)','execute') and not has_function_privilege('anon','public.inventory_stock_receive(jsonb)','execute'),'authenticated may execute it, anon may not');
select ok((select relrowsecurity from pg_class where oid='public.stock_receipt_line_costs'::regclass) and not has_table_privilege('authenticated','public.stock_receipt_line_costs','INSERT') and not has_table_privilege('authenticated','public.stock_receipt_line_costs','UPDATE') and not has_table_privilege('authenticated','public.stock_receipt_line_costs','DELETE'),'the cost-basis fact has RLS and no write grants');
select ok(position('inventory_lock_products(shop,ids,''update'')' in pg_get_functiondef('public.inventory_stock_receive(jsonb)'::regprocedure))>0
  and position('inventory_session_status' in pg_get_functiondef('public.inventory_stock_receive(jsonb)'::regprocedure)) < position('inventory_lock_products' in pg_get_functiondef('public.inventory_stock_receive(jsonb)'::regprocedure)),'locks: the session is checked first, then every product row is locked FOR UPDATE in ascending id order');
select ok(position('physical_products_uninitialized' in pg_get_functiondef('public.inventory_stock_receive(jsonb)'::regprocedure)) > position('inventory_lock_products' in pg_get_functiondef('public.inventory_stock_receive(jsonb)'::regprocedure)),'initialization is re-checked AFTER the product locks');

-- ====================== shop 1: activated and trading ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select pg_temp.prep(1);
select is(public.inventory_costing_activate(pg_temp.env(1,10,1,'inventory.costing.activate',1,pg_temp.pay(1)))->>'code','costing_activated','1: costing is activated');
select lives_ok($$select public.activate_shop_session('55913000-0000-4000-8000-000000000001')$$,'1: trading starts');
select pg_temp.newprod(1,3,'Soap'); select pg_temp.newprod(1,4,'Free sample'); select pg_temp.newprod(1,5,'Mystery'); select pg_temp.newprod(1,6,'Tea'); select pg_temp.newprod(1,7,'Sugar'); select pg_temp.newprod(1,8,'Uninitialised');
select is(public.inventory_opening_balance(pg_temp.op2(1,20,1,jsonb_build_array(pg_temp.line(1,20,3,'0'),pg_temp.line(1,21,4,'0'),pg_temp.line(1,22,5,'0'),pg_temp.line(1,23,6,'0'),pg_temp.line(1,24,7,'0'))))->>'code','opening_recorded','1: five products are initialised with zero starting stock (scenario C setup)');
reset role;
create temporary table before_money(v text) on commit drop;
insert into before_money select pg_temp.money(1);
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));

-- C: zero opening, then receive 30 with a known cost
select is(pg_temp.rcv(1,30,1,jsonb_build_array(pg_temp.rl(1,30,3,'30000',pg_temp.k('12000','Supplier invoice 77'))))->>'code','stock_received','C: 30 Soap received with a known total cost of R120.00, no supplier, no order, no trading needed beyond the session');
select is(pg_temp.pos(1,pg_temp.u(1,4,3)),'30 known / 0 unknown / valueMinor 12000.00','C: all 30 units are KNOWN and worth R120.00');
select is(pg_temp.entry_states(1,pg_temp.u(1,4,3)),'inventory_movement:KNOWN','C: one KNOWN ledger entry written with the movement');
-- existing product with stock
select is(pg_temp.rcv(1,31,1,jsonb_build_array(pg_temp.rl(1,31,1,'10000',pg_temp.k('10000'))))->>'code','stock_received','1: 10 more of an existing costed product (5 units already held)');
select is(pg_temp.pos(1,pg_temp.u(1,4,1)),'15 known / 0 unknown / valueMinor 15000.00','1: the known pool grew from R50.00 to R150.00');
-- D: genuine known zero
select is(pg_temp.rcv(1,32,1,jsonb_build_array(pg_temp.rl(1,32,4,'8000',pg_temp.free())))->>'code','stock_received','D: 8 units declared free with a reason');
select is(pg_temp.pos(1,pg_temp.u(1,4,4)),'8 known / 0 unknown / valueMinor 0.00','D: KNOWN at R0.00, distinct from unknown');
-- E: unknown
select is(pg_temp.rcv(1,33,1,jsonb_build_array(pg_temp.rl(1,33,5,'6000',pg_temp.unk())))->>'code','stock_received','E: 6 units with an explicit unknown cost');
select is(pg_temp.pos(1,pg_temp.u(1,4,5)),'0 known / 6 unknown / valueMinor 0.00','E: UNKNOWN, never zero');
-- multiple products in one receipt with different costs
select is(pg_temp.rcv(1,34,1,jsonb_build_array(pg_temp.rl(1,34,6,'5000',pg_temp.k('2500')),pg_temp.rl(1,35,7,'4000',pg_temp.unk())))->>'code','stock_received','one receipt with two products and different costs');
select is(pg_temp.pos(1,pg_temp.u(1,4,6))||' | '||pg_temp.pos(1,pg_temp.u(1,4,7)),'5 known / 0 unknown / valueMinor 2500.00 | 0 known / 4 unknown / valueMinor 0.00','each line keeps its own cost state');
reset role;
select is((select count(*)::integer from public.receipts where shop_id=pg_temp.u(1,0,1) and operation_id='559c1000-0000-4000-8000-000000000034'),1,'the two-product receipt is ONE receipt');
select is((select count(*)::integer from public.inventory_movements where shop_id=pg_temp.u(1,0,1) and operation_id='559c1000-0000-4000-8000-000000000034' and movement_type='receipt'),2,'with two receipt movements');
select is((select p.origin||'/'||coalesce(p.supplier_id::text,'none') from public.purchases p where p.shop_id=pg_temp.u(1,0,1) and p.operation_id='559c1000-0000-4000-8000-000000000030'),'stock_in/none','the container is a supplier-free stock_in purchase');
select is(pg_temp.money(1),(select v from before_money),'cash and expense separation: no expense and no cash movement was written by any receipt');
select is(pg_temp.nlegacycost(1),(select count(*) from public.purchase_line_costs where shop_id=pg_temp.u(1,0,1) and false),'the legacy positive-cost table was never written for a stock receipt');
select is(pg_temp.nfacts(1)::integer,6,'one cost-basis fact per received line (6 lines)');
select is((select cost_basis||':'||coalesce(line_cost_cents::text,'-')||':'||coalesce(evidence,'-') from public.stock_receipt_line_costs where shop_id=pg_temp.u(1,0,1) and receipt_line_id=pg_temp.u(1,9,532)),'known_zero:0:Free sample from the supplier','the free receipt is recorded as known zero with its reason');
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
-- unknown-cost attention
select is((select jsonb_agg(x->>'productName' order by x->>'productName') from jsonb_array_elements(public.list_emergency_cost_attention(pg_temp.u(1,0,1))) x where x->>'source'='stock_received'),'["Mystery","Sugar"]'::jsonb,'the Owner is told which received stock has no cost (unknown receipts only)');
select is((select x->>'recordedByRole' from jsonb_array_elements(public.list_emergency_cost_attention(pg_temp.u(1,0,1))) x where x->>'productName'='Mystery'),'owner','and who recorded it');

-- sales after receipt draw the received cost
select pg_temp.act(pg_temp.u(1,1,2));
select is(pg_temp.sale1(1,40,3,'10000','25000')->>'state','accepted','a sale of 10 received Soap');
select is(pg_temp.sale1(1,41,4,'2000','5000')->>'state','accepted','a sale of 2 free units');
select pg_temp.act(pg_temp.u(1,1,1));
reset role;
select is(pg_temp.snap(1),'KNOWN:4000,KNOWN:0','future sales: Soap COGS is exactly R40.00 (10 x R4.00); free units cost exactly R0.00, both KNOWN');
set local role authenticated;

-- Worker receiving
select pg_temp.act(pg_temp.u(1,1,2));
select is(pg_temp.rcv(1,50,2,jsonb_build_array(pg_temp.rl(1,50,6,'3000',pg_temp.unk())))->>'code','stock_received','a Worker records stock that arrived, cost unknown');
select is(pg_temp.rcv(1,51,2,jsonb_build_array(pg_temp.rl(1,51,6,'3000',pg_temp.k('900'))))->>'code','worker_cost_not_permitted','a Worker cannot state a cost');
select is(pg_temp.rcv(1,52,2,jsonb_build_array(pg_temp.rl(1,52,6,'3000',pg_temp.free())))->>'code','worker_cost_not_permitted','nor declare free stock');
select is((select count(*)::integer from public.stock_receipt_line_costs),0,'a Worker cannot read cost facts (RLS)');
select pg_temp.act(pg_temp.u(1,1,1));
select is((select x->>'recordedByRole' from jsonb_array_elements(public.list_emergency_cost_attention(pg_temp.u(1,0,1))) x where x->>'purchaseId'=(select p.id::text from public.purchases p where p.operation_id='559c1000-0000-4000-8000-000000000050')),'worker','the Owner sees the Worker receipt in attention, attributed to the Worker');
select is((select count(*)::integer from public.stock_receipt_line_costs),7,'the Owner can read the cost facts (6 + the Worker line)');
select ok(exists(select 1 from public.owner_activity_feed_v2(pg_temp.u(1,0,1),50,null::jsonb,null::text,null::uuid,null::timestamptz,null::timestamptz) f
   where to_jsonb(f)::text like '%receipt_recorded%' and to_jsonb(f)::text like '%559c1000-0000-4000-8000-000000000050%' and to_jsonb(f)::text ilike '%worker%'),
  'Owner Activity lists the Worker''s stock receipt, attributed to the Worker');

-- rejections
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
create temporary table rj(label text, code text) on commit drop;
insert into rj select 'uninitialised product', pg_temp.rcv(1,60,1,jsonb_build_array(pg_temp.rl(1,60,8,'1000',pg_temp.unk())))->>'code';
insert into rj select 'quantity precision', pg_temp.rcv(1,61,1,jsonb_build_array(pg_temp.rl(1,61,3,'1500',pg_temp.unk())))->>'code';
insert into rj select 'missing cost', public.inventory_stock_receive(pg_temp.rcv_env(1,62,1,jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,9,562),'productId',pg_temp.u(1,4,3),'quantityThousandths','1000'))))->>'code';
insert into rj select 'zero quantity', pg_temp.rcv(1,63,1,jsonb_build_array(pg_temp.rl(1,63,3,'0',pg_temp.unk())))->>'code';
insert into rj select 'known zero must be explicit', pg_temp.rcv(1,64,1,jsonb_build_array(pg_temp.rl(1,64,3,'1000',pg_temp.k('0'))))->>'code';
insert into rj select 'blank evidence', pg_temp.rcv(1,65,1,jsonb_build_array(pg_temp.rl(1,65,3,'1000',pg_temp.k('100','   '))))->>'code';
insert into rj select 'unknown with an amount', pg_temp.rcv(1,66,1,jsonb_build_array(pg_temp.rl(1,66,3,'1000',jsonb_build_object('basis','unknown','totalCostCents','1'))))->>'code';
insert into rj select 'duplicate product in one receipt', pg_temp.rcv(1,67,1,jsonb_build_array(pg_temp.rl(1,67,3,'1000',pg_temp.unk()),pg_temp.rl(1,68,3,'1000',pg_temp.unk())))->>'code';
insert into rj select 'scalar line', pg_temp.rcv(1,69,1,'[123]'::jsonb)->>'code';
insert into rj select 'no lines', pg_temp.rcv(1,70,1,'[]'::jsonb)->>'code';
select is((select string_agg(label||'='||code,'; ' order by label) from rj where code not in ('invalid_payload','inventory_not_initialized','quantity_invalid_for_unit')),null,'every malformed request is refused as invalid_payload (the others by their own named rule)');
select is((select code from rj where label='uninitialised product'),'inventory_not_initialized','a receipt cannot initialise a product');
select is((select code from rj where label='quantity precision'),'quantity_invalid_for_unit','unit precision is enforced');
select is(pg_temp.rcv(1,71,1,jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,9,571),'productId',pg_temp.u(2,4,3),'quantityThousandths','1000','cost',pg_temp.unk())))->>'code','product_not_found','another shop''s product id is not found');
reset role;
select is(pg_temp.nfacts(1)::integer,7,'no refused request wrote a fact');

-- replay and identity
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(pg_temp.rcv(1,30,1,jsonb_build_array(pg_temp.rl(1,30,3,'30000',pg_temp.k('12000','Supplier invoice 77'))))->>'replayed','true','an exact retry replays the original result');
reset role;
select is(pg_temp.pos(1,pg_temp.u(1,4,3)),'20 known / 0 unknown / valueMinor 8000.00','replay added no stock and no cost (30 - 10 sold)');
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(public.inventory_stock_receive(pg_temp.env(1,72,1,'inventory.stock_receive',1,jsonb_build_object('receiptId',pg_temp.u(1,9,30),'lines',jsonb_build_array(pg_temp.rl(1,72,6,'1000',pg_temp.unk())))))->>'code','entity_id_conflict','a different operation reusing an existing receipt id is a conflict');

-- ---------- procurement retirement: orders created before the cutover are completed, nothing new is authored ----------
reset role;
update private.procurement_policy set new_orders_allowed=true;
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select lives_ok($$select public.create_supplier('55919000-0000-4000-8000-0000000000a1','55910000-0000-4000-8000-000000000001','Legacy supplier')$$,'(fixture, before the cutover) a supplier exists');
select is(public.purchase_record(pg_temp.env(1,80,1,'purchase.record',1,jsonb_build_object('purchaseId',pg_temp.u(1,9,80),'supplierId','55919000-0000-4000-8000-0000000000a1','purchaseDate','2026-11-20','lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,9,81),'productId',pg_temp.u(1,4,7),'quantityThousandths','6000','lineCostCents','3000')))))->>'code','purchase_recorded','(fixture, before the cutover) a purchase order was recorded');
reset role;
update private.procurement_policy set new_orders_allowed=false;
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(public.purchase_record(pg_temp.env(1,84,1,'purchase.record',1,jsonb_build_object('purchaseId',pg_temp.u(1,9,84),'supplierId','55919000-0000-4000-8000-0000000000a1','purchaseDate','2026-11-20','lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,9,85),'productId',pg_temp.u(1,4,7),'quantityThousandths','1000','lineCostCents','500')))))->>'code','procurement_retired','after the cutover a NEW purchase order is refused with a stable, named code');
select is(public.purchase_record(pg_temp.env(1,80,1,'purchase.record',1,jsonb_build_object('purchaseId',pg_temp.u(1,9,80),'supplierId','55919000-0000-4000-8000-0000000000a1','purchaseDate','2026-11-20','lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,9,81),'productId',pg_temp.u(1,4,7),'quantityThousandths','6000','lineCostCents','3000')))))->>'replayed','true','replay of the accepted pre-cutover order still returns its original result');
select throws_ok($$select public.create_supplier('55919000-0000-4000-8000-0000000000a2','55910000-0000-4000-8000-000000000001','Another supplier')$$,'55000','procurement_retired','a NEW supplier cannot be created');
select is((select name from public.create_supplier('55919000-0000-4000-8000-0000000000a1','55910000-0000-4000-8000-000000000001','Legacy supplier')),'Legacy supplier','an exact repeat of an existing supplier still returns it');
select throws_ok($$select public.rename_supplier('55919000-0000-4000-8000-0000000000a1','Renamed')$$,'55000','procurement_retired','supplier administration is retired (rename)');
select throws_ok($$select public.set_supplier_active('55919000-0000-4000-8000-0000000000a1',false)$$,'55000','procurement_retired','supplier administration is retired (deactivate)');
select is(public.purchase_receive(pg_temp.env(1,82,1,'purchase.receive',1,jsonb_build_object('receiptId',pg_temp.u(1,9,82),'purchaseId',pg_temp.u(1,9,80),'lines',jsonb_build_array(jsonb_build_object('receiptLineId',pg_temp.u(1,9,83),'purchaseLineId',pg_temp.u(1,9,81),'quantityThousandths','6000')))))->>'code','receipt_recorded','an order created before the cutover can still be received to completion (open-order compatibility)');
select is(pg_temp.pos(1,pg_temp.u(1,4,7)),'6 known / 4 unknown / valueMinor 3000.00','its cost allocation is unchanged and joins the same pool as the stock receipt (4 unknown from the stock receipt)');
select is(public.owner_stock_summary(pg_temp.u(1,0,1))->>'receivingExceptionCount','0','historical readers still work after retirement');
reset role;
select is((select count(*)::integer from public.purchases where shop_id=pg_temp.u(1,0,1) and origin='owner_procurement'),1,'historical purchase records are intact');
select is((select new_orders_allowed from private.procurement_policy),false,'the retirement policy is in force');
select ok(not has_table_privilege('authenticated','private.procurement_policy','SELECT') and not has_table_privilege('authenticated','private.procurement_policy','UPDATE'),'no application role can read or change the policy');

-- ====================== shop 2: open for setup, not trading ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(2,1,1));
select pg_temp.prep(2);
select is(public.inventory_costing_activate(pg_temp.env(2,10,1,'inventory.costing.activate',1,pg_temp.pay(2)))->>'code','costing_activated','2: costing is activated');
select pg_temp.newprod(2,3,'Open-session product');
select is(public.inventory_opening_balance(pg_temp.op2(2,20,1,jsonb_build_array(pg_temp.line(2,20,3,'0'))))->>'code','opening_recorded','2: initialised with zero');
select is(pg_temp.rcv(2,30,1,jsonb_build_array(pg_temp.rl(2,30,3,'4000',pg_temp.k('800'))))->>'code','stock_received','2: stock is received while the shop is open for setup (no trading, no new session)');
reset role;
select is((select state::text from public.shop_sessions where id=pg_temp.u(2,3,1)),'open','2: the shop is still not trading');
select is(pg_temp.pos(2,pg_temp.u(2,4,3)),'4 known / 0 unknown / valueMinor 800.00','2: the stock is KNOWN');

-- ====================== shop 3: not activated ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(3,1,1));
select pg_temp.prep(3,false);
select pg_temp.newprod(3,3,'Pre-activation product');
select is(public.inventory_opening_balance(pg_temp.op2(3,20,1,jsonb_build_array(pg_temp.line(3,20,3,'0'))))->>'code','opening_recorded','3: initialised with zero before activation');
select is(pg_temp.rcv(3,30,1,jsonb_build_array(pg_temp.rl(3,30,3,'4000',pg_temp.k('800'))))->>'code','stock_received','3: stock can be received before activation too');
reset role;
select is((select count(*)::integer from private.inventory_cost_entries where shop_id=pg_temp.u(3,0,1)),0,'3: no cost entry exists before activation (the declaration flow owns pre-activation cost)');

-- ====================== shop 4: closing session and tamper cases ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select pg_temp.prep(4);
select is(public.inventory_costing_activate(pg_temp.env(4,10,1,'inventory.costing.activate',1,pg_temp.pay(4)))->>'code','costing_activated','4: costing is activated');
select pg_temp.newprod(4,3,'Tamper'); select pg_temp.newprod(4,4,'Closing');
select is(public.inventory_opening_balance(pg_temp.op2(4,20,1,jsonb_build_array(pg_temp.line(4,20,3,'0'),pg_temp.line(4,21,4,'0'))))->>'code','opening_recorded','4: initialised');
select is(pg_temp.rcv(4,30,1,jsonb_build_array(pg_temp.rl(4,30,3,'6000',pg_temp.k('900'))))->>'code','stock_received','4: a receipt to tamper with');
reset role;
select lives_ok($$select private.assert_inventory_source('55940000-0000-4000-8000-000000000001','559c4000-0000-4000-8000-000000000030')$$,'4: the deferred invariant accepts the genuine rows');
set local session_replication_role=replica;
update public.stock_receipt_line_costs set line_cost_cents=901 where shop_id=pg_temp.u(4,0,1);
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55940000-0000-4000-8000-000000000001','559c4000-0000-4000-8000-000000000030')$$,'23514','stock receipt row invariant failed','4: a cost that differs from the payload is caught');
set local session_replication_role=replica;
update public.stock_receipt_line_costs set line_cost_cents=900 where shop_id=pg_temp.u(4,0,1);
delete from public.stock_receipt_line_costs where shop_id=pg_temp.u(4,0,1);
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55940000-0000-4000-8000-000000000001','559c4000-0000-4000-8000-000000000030')$$,'23514','stock receipt row invariant failed','4: a missing cost fact is caught');
select throws_ok($$update public.stock_receipt_line_costs set line_cost_cents=1$$,null,null,'cost facts cannot be updated');
select throws_ok($$delete from public.stock_receipt_line_costs$$,null,null,'cost facts cannot be deleted');
select throws_ok($$truncate public.stock_receipt_line_costs$$,null,null,'cost facts cannot be truncated');
set local session_replication_role=replica;
insert into public.stock_receipt_line_costs(shop_id,receipt_line_id,purchase_line_id,operation_id,actor_user_id,cost_basis,line_cost_cents,evidence)
  select pg_temp.u(4,0,1),rl.id,rl.purchase_line_id,rl.id::uuid,pg_temp.u(4,1,1),'known',900,'x' from public.receipt_lines rl where rl.shop_id=pg_temp.u(4,0,1) limit 0;
insert into public.stock_receipt_line_costs(shop_id,receipt_line_id,purchase_line_id,operation_id,actor_user_id,cost_basis,line_cost_cents,evidence)
  select rl.shop_id,rl.id,rl.purchase_line_id,'559c4000-0000-4000-8000-000000000030',pg_temp.u(4,1,1),'known',900,'Supplier invoice 77' from public.receipt_lines rl where rl.shop_id=pg_temp.u(4,0,1);
insert into public.purchase_line_costs(shop_id,purchase_line_id,line_cost_cents) select rl.shop_id,rl.purchase_line_id,900 from public.receipt_lines rl where rl.shop_id=pg_temp.u(4,0,1);
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55940000-0000-4000-8000-000000000001','559c4000-0000-4000-8000-000000000030')$$,'23514','stock receipt row invariant failed','4: a second, legacy cost source on a stock receipt line is caught');
-- closing session refused
set local session_replication_role=replica;
update public.shop_sessions set state='closing' where id=pg_temp.u(4,3,1);
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select is(pg_temp.rcv(4,40,1,jsonb_build_array(pg_temp.rl(4,40,4,'1000',pg_temp.unk())))->>'code','session_not_active','4: a closing session refuses stock receipt');
reset role;
-- anonymous
set local role anon;
select throws_ok($$select public.inventory_stock_receive('{}'::jsonb)$$,'42501',null,'an anonymous caller is refused');
reset role;

select * from finish();
rollback;
