-- READ-ONLY INVESTIGATION: reproduces post-activation product costing scenarios A to E.
-- Run inside one transaction on a DISPOSABLE database; everything is rolled back. Not a test suite.
\set QUIET on
\pset tuples_only on
\pset format unaligned
begin;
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
  values('luna.wac.bounded.v1','TEST ONLY investigation','pgTAP investigation') on conflict do nothing;

select pg_temp.fixture(1);
-- helpers for this investigation
create function pg_temp.pos(p uuid) returns text language sql security definer as $$
  select 'position costed='||x.costed_milli/1000||' unknown='||x.uncosted_milli/1000||' knownValueMinor='||coalesce(round(x.value_subminor/1000000,2),0)
  from private.cost_position(pg_temp.u(1,0,1),p) x $$;
create function pg_temp.entries(p uuid) returns text language sql security definer as $$
  select coalesce(string_agg(e.entry_purpose||':'||e.cost_state||' qty='||(e.quantity_numerator/e.quantity_denominator)||
     ' known='||(e.costed_quantity_numerator/e.costed_quantity_denominator)||' unknown='||(e.uncosted_quantity_numerator/e.uncosted_quantity_denominator)||
     ' valueMinor='||coalesce(round(e.value_minor_numerator/e.value_minor_denominator,2)::text,'-'),E'\n  ' order by e.recorded_at,e.entry_purpose),'(none)')
  from private.inventory_cost_entries e where e.shop_id=pg_temp.u(1,0,1) and e.product_id=p $$;
create function pg_temp.sale(n integer, p uuid, price uuid, qty text, total text) returns jsonb language sql as $$
  select public.create_sale(pg_temp.env(1,n,2,'sale.create',2,jsonb_build_object('saleId',pg_temp.u(1,8,n),
    'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.u(1,8,n+100),'method','cash','amountCents',total)),
    'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,8,n+200),'productId',p,'pricingMode','fixed',
      'quantityThousandths',qty,'priceId',price,'expectedLineTotalCents',total)))))
$$;
grant execute on all functions in schema pg_temp to authenticated;


-- Shop 1: set up, activate costing (known R50 for product 1, unknown product 2), then start trading.
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select pg_temp.prep(1);
select '0 SETUP activation: '||(public.inventory_costing_activate(pg_temp.env(1,10,1,'inventory.costing.activate',1,pg_temp.pay(1)))->>'code');
select public.activate_shop_session(pg_temp.u(1,3,1))::text is not null as trading;

-- ====================== Scenario A: new product, zero stock, then a normal costed receipt ======================
select E'\n=== A: new product after activation, zero opening, purchase with line cost R250 for 50, receive ===';
select public.create_product(pg_temp.u(1,4,3),pg_temp.u(1,0,1),'Sunlight A','physical','each','fixed',pg_temp.u(1,5,3),2500) is not null;
select 'A1 zero opening: '||(public.inventory_opening_balance(pg_temp.env(1,20,1,'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.u(1,6,20),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,6,21),'productId',pg_temp.u(1,4,3),'quantityThousandths','0')))))->>'code');
select public.create_supplier(pg_temp.u(1,9,1),pg_temp.u(1,0,1),'Wholesaler') is not null;
select 'A2 purchase_record: '||(public.purchase_record(pg_temp.env(1,21,1,'purchase.record',1,jsonb_build_object('purchaseId',pg_temp.u(1,9,2),'supplierId',pg_temp.u(1,9,1),
  'purchaseDate','2026-11-20','lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,9,3),'productId',pg_temp.u(1,4,3),'quantityThousandths','50000','lineCostCents','25000')))))->>'code');
select 'A3 purchase_receive: '||(public.purchase_receive(pg_temp.env(1,22,1,'purchase.receive',1,jsonb_build_object('receiptId',pg_temp.u(1,9,4),'purchaseId',pg_temp.u(1,9,2),
  'lines',jsonb_build_array(jsonb_build_object('receiptLineId',pg_temp.u(1,9,5),'purchaseLineId',pg_temp.u(1,9,3),'quantityThousandths','50000')))))->>'code');
select 'A  '||pg_temp.pos(pg_temp.u(1,4,3));
select 'A  entries: '||E'\n  '||pg_temp.entries(pg_temp.u(1,4,3));
reset role; set local role authenticated; select pg_temp.act(pg_temp.u(1,1,2));
select 'A4 Worker sells 10 @R25 from the costed pool: '||(pg_temp.sale(30,pg_temp.u(1,4,3),pg_temp.u(1,5,3),'10000','25000')->>'state');
select 'A  entries after sale: '||E'\n  '||pg_temp.entries(pg_temp.u(1,4,3));

-- ====================== Scenario B/C: new product with opening stock 50 (the reported condition) ======================
select E'\n=== B/C: new product after activation, opening stock 50 (the Sunlight bar condition) ===';
select pg_temp.act(pg_temp.u(1,1,1));
select public.create_product(pg_temp.u(1,4,4),pg_temp.u(1,0,1),'Sunlight B','physical','each','fixed',pg_temp.u(1,5,4),2500) is not null;
select 'B1 opening 50: '||(public.inventory_opening_balance(pg_temp.env(1,40,1,'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.u(1,6,40),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,6,41),'productId',pg_temp.u(1,4,4),'quantityThousandths','50000')))))->>'code');
select 'B  '||pg_temp.pos(pg_temp.u(1,4,4));
select 'B  entries: '||E'\n  '||pg_temp.entries(pg_temp.u(1,4,4));
select 'B  status after: '||(public.inventory_costing_status_v1(pg_temp.u(1,0,1))->>'state')||' missingDeclarations='||(public.inventory_costing_status_v1(pg_temp.u(1,0,1))->>'missingDeclarations');
select 'C1 declaration save for the product: '||(public.inventory_costing_declaration_save_v1(pg_temp.env(1,41,1,'inventory.costing.declaration_save',1,
  jsonb_build_object('productId',pg_temp.u(1,4,4),'expectedQuantityThousandths','50000','basis','known','valueMinor','25000','evidence','Supplier invoice','expectedRevisionId',null)))->>'code');
select 'C2 a second opening for the same product: '||(public.inventory_opening_balance(pg_temp.env(1,42,1,'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.u(1,6,42),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,6,43),'productId',pg_temp.u(1,4,4),'quantityThousandths','50000')))))->>'code');
select 'C3 purchase_record naming the product with line cost (no quantity received yet): '||(public.purchase_record(pg_temp.env(1,43,1,'purchase.record',1,jsonb_build_object('purchaseId',pg_temp.u(1,9,12),'supplierId',pg_temp.u(1,9,1),
  'purchaseDate','2026-11-20','lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,9,13),'productId',pg_temp.u(1,4,4),'quantityThousandths','50000','lineCostCents','25000')))))->>'code')||' (an order only: no stock moves, and the existing 50 stay unknown)';
select 'C  position still: '||pg_temp.pos(pg_temp.u(1,4,4));
select 'C4 emergency cost attention rows (read-only list): '||jsonb_array_length(public.list_emergency_cost_attention(pg_temp.u(1,0,1)));

-- ====================== Scenario D: units already sold while unknown ======================
select E'\n=== D: sell 20 of the 50 unknown units, then try to establish their cost ===';
select pg_temp.act(pg_temp.u(1,1,2));
select 'D1 sale of 20: '||(pg_temp.sale(50,pg_temp.u(1,4,4),pg_temp.u(1,5,4),'20000','50000')->>'state');
select 'D  entries: '||E'\n  '||pg_temp.entries(pg_temp.u(1,4,4));
select pg_temp.act(pg_temp.u(1,1,1));
select 'D2 a declaration now (30 left, product has a sale): '||(public.inventory_costing_declaration_save_v1(pg_temp.env(1,51,1,'inventory.costing.declaration_save',1,
  jsonb_build_object('productId',pg_temp.u(1,4,4),'expectedQuantityThousandths','30000','basis','known','valueMinor','15000','evidence','Supplier invoice','expectedRevisionId',null)))->>'code');

-- ====================== Scenario E: mixed inventory ======================
select E'\n=== E: receive 20 @ R100 total while 30 unknown units remain, then sell 10 ===';
select 'E1 purchase_record: '||(public.purchase_record(pg_temp.env(1,60,1,'purchase.record',1,jsonb_build_object('purchaseId',pg_temp.u(1,9,22),'supplierId',pg_temp.u(1,9,1),
  'purchaseDate','2026-11-20','lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,9,23),'productId',pg_temp.u(1,4,4),'quantityThousandths','20000','lineCostCents','10000')))))->>'code');
select 'E2 purchase_receive: '||(public.purchase_receive(pg_temp.env(1,61,1,'purchase.receive',1,jsonb_build_object('receiptId',pg_temp.u(1,9,24),'purchaseId',pg_temp.u(1,9,22),
  'lines',jsonb_build_array(jsonb_build_object('receiptLineId',pg_temp.u(1,9,25),'purchaseLineId',pg_temp.u(1,9,23),'quantityThousandths','20000')))))->>'code');
select 'E  '||pg_temp.pos(pg_temp.u(1,4,4));
select pg_temp.act(pg_temp.u(1,1,2));
select 'E3 sale of 10 from the mixed pool: '||(pg_temp.sale(70,pg_temp.u(1,4,4),pg_temp.u(1,5,4),'10000','25000')->>'state');
select 'E  entries: '||E'\n  '||pg_temp.entries(pg_temp.u(1,4,4));
select 'E  '||pg_temp.pos(pg_temp.u(1,4,4));
reset role;
select E'\n=== Reports ===';
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select 'valuation top-level keys: '||(select string_agg(k,',') from jsonb_object_keys(public.owner_inventory_valuation_v1(pg_temp.u(1,0,1))) k);
select 'valuation costCoverage: '||(v->'costCoverage')::text||' | costValuationState='||(v->>'costValuationState')||' | knownCostValueCents='||coalesce(v->>'knownCostValueCents','null')
  from (select public.owner_inventory_valuation_v1(pg_temp.u(1,0,1)) v) x;
select 'valuation Sunlight rows: '||(select string_agg((x->>'name')||' stock='||(x->>'stockQuantity')||' coverage='||(x->>'costCoverage')||' costedQty='||(x->>'costedQuantity')||' unknownQty='||(x->>'unknownQuantity')||' knownCostCents='||coalesce(x->>'knownCostCents','null'),E'\n  ')
  from jsonb_array_elements(public.owner_inventory_valuation_v1(pg_temp.u(1,0,1))->'costProducts') x where x->>'name' like 'Sunlight%');
select 'profitability: '||jsonb_pretty(public.owner_report_profitability_v1(pg_temp.u(1,0,1),'DAY',(select business_date from public.shop_sessions where id=pg_temp.u(1,3,1))));
reset role;
rollback;
