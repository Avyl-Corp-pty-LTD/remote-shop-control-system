begin;
select no_plan();

-- Cost-aware opening stock (migration 20261121100000; CEO decisions D1 to D3).
-- Version 2 of inventory.opening_balance states each stocked line's acquisition cost explicitly (known total,
-- explicit known R0.00, or explicit unknown), recorded atomically with the quantity. Rolled back; synthetic data
-- only; run on a disposable database.
--   shop 1: activated, TRADING session   shop 2: activated, OPEN (not trading) session
--   shop 3: NOT activated                shop 4: activated, CLOSING session
--   shop 5: activated, only known-cost products sell (Financial Performance coverage)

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

-- ---------- structure ----------
select is((select min_payload_version||'..'||max_payload_version from public.operation_types where code='inventory.opening_balance'),'1..2','the registry widens opening to payload versions 1 and 2');
select is(private.operation_execution_policy('inventory.opening_balance',2)->>'missingSession','terminal_needs_attention','v2 uses the strict execution policy (a missing session is terminal, never an indefinite wait)');
select is(private.operation_execution_policy('inventory.opening_balance',1)->>'membershipProvenance','unchecked','v1 keeps its original policy');
select ok(rcss_resolution.no_external_effect_v1('inventory.opening_balance',2) and rcss_resolution.no_external_effect_v1('inventory.opening_balance',1),'both versions are classified as having no external effect');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'the pinned policy fingerprint matches the new execution policy');
select ok((select relrowsecurity from pg_class where oid='public.inventory_opening_line_costs'::regclass)
  and has_table_privilege('authenticated','public.inventory_opening_line_costs','SELECT')
  and not has_table_privilege('authenticated','public.inventory_opening_line_costs','INSERT')
  and not has_table_privilege('authenticated','public.inventory_opening_line_costs','UPDATE')
  and not has_table_privilege('authenticated','public.inventory_opening_line_costs','DELETE')
  and not has_table_privilege('anon','public.inventory_opening_line_costs','SELECT'),
  'the cost fact has RLS, Owner-read only, and no write grants');
select is((select count(*)::integer from pg_trigger where tgrelid='public.inventory_opening_line_costs'::regclass and not tgisinternal),2,'the cost fact has its source guard and no-truncate triggers');

-- ====================== shop 1: activated, trading ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select pg_temp.prep(1);
select is(public.inventory_costing_activate(pg_temp.env(1,10,1,'inventory.costing.activate',1,pg_temp.pay(1)))->>'code','costing_activated','1: costing is activated');
select lives_ok($$select public.activate_shop_session('55913000-0000-4000-8000-000000000001')$$,'1: trading starts');
select pg_temp.newprod(1,3,'Sunlight A'); select pg_temp.newprod(1,4,'Sunlight Free'); select pg_temp.newprod(1,5,'Sunlight Unknown'); select pg_temp.newprod(1,6,'Sunlight Zero');
reset role;
-- Fingerprint of the cost entries that exist BEFORE any new product is opened (the products opened at setup).
create temporary table before_entries(h text) on commit drop;
insert into before_entries
  select md5(coalesce(string_agg(e.entry_id::text||e.cost_state||e.quantity_numerator::text||coalesce(e.value_minor_numerator::text,'-'),'|' order by e.entry_id),''))
  from private.inventory_cost_entries e where e.shop_id=pg_temp.u(1,0,1);
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));

-- D1: known total cost, atomically with the quantity
select is(public.inventory_opening_balance(pg_temp.op2(1,20,1,jsonb_build_array(pg_temp.line(1,20,3,'50000',pg_temp.k('25000')))))->>'code','opening_recorded',
  '1/D1: a new product is opened with 50 units and a known total cost of R250.00');
select is(pg_temp.pos(1,pg_temp.u(1,4,3)),'50 known / 0 unknown / valueMinor 25000.00','1/D1: all 50 units are KNOWN and worth R250.00');
select is(pg_temp.entry_states(1,pg_temp.u(1,4,3)),'inventory_movement:KNOWN','1/D1: exactly one KNOWN inventory entry, written with the movement');
reset role;
select is((select row(c.cost_basis,c.line_cost_cents,c.evidence,c.actor_user_id,c.operation_id)::text from public.inventory_opening_line_costs c where c.shop_id=pg_temp.u(1,0,1) and c.opening_line_id=pg_temp.u(1,6,520)),
  row('known',25000::bigint,'Supplier invoice 1042',pg_temp.u(1,1,1),'559c1000-0000-4000-8000-000000000020'::uuid)::text,
  '1/D1: the cost fact records the basis, the exact total, the evidence, the Owner and the operation');
select is((select count(*)::integer from public.inventory_opening_line_costs where shop_id=pg_temp.u(1,0,1)),1,'1/D1: one cost fact so far');
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,2));
select is(pg_temp.sale(1,30,3,'10000','25000')->>'state','accepted','1/D1: the Worker sells 10 of them');
reset role;
select is((select e.cost_state||'|'||round(e.value_minor_numerator/e.value_minor_denominator)::bigint::text from private.inventory_cost_entries e where e.shop_id=pg_temp.u(1,0,1) and e.entry_purpose='sale_snapshot' and e.product_id=pg_temp.u(1,4,3)),
  'KNOWN|5000','1/D1: the frozen sale cost is KNOWN at R50.00 (R5.00 a unit)');

-- D2: explicit known zero
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(public.inventory_opening_balance(pg_temp.op2(1,21,1,jsonb_build_array(pg_temp.line(1,21,4,'10000',jsonb_build_object('basis','known_zero','totalCostCents','0','evidence','Free sample from the supplier')))))->>'code','opening_recorded',
  '1/D2: an explicit known cost of R0.00 is accepted with its source');
select is(pg_temp.pos(1,pg_temp.u(1,4,4)),'10 known / 0 unknown / valueMinor 0.00','1/D2: the units are KNOWN at zero value (distinct from unknown)');
select is(pg_temp.entry_states(1,pg_temp.u(1,4,4)),'inventory_movement:KNOWN','1/D2: the entry is KNOWN, not UNKNOWN');
select pg_temp.act(pg_temp.u(1,1,2));
select is(pg_temp.sale(1,31,4,'2000','5000')->>'state','accepted','1/D2: the Worker sells 2');
reset role;
select is((select e.cost_state||'|'||round(e.value_minor_numerator/e.value_minor_denominator)::bigint::text from private.inventory_cost_entries e where e.shop_id=pg_temp.u(1,0,1) and e.entry_purpose='sale_snapshot' and e.product_id=pg_temp.u(1,4,4)),
  'KNOWN|0','1/D2: the sale is covered, with a COGS of exactly R0.00');

-- explicit unknown
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(public.inventory_opening_balance(pg_temp.op2(1,22,1,jsonb_build_array(pg_temp.line(1,22,5,'7000',jsonb_build_object('basis','unknown')))))->>'code','opening_recorded','1/D1: an explicit "cost unknown" opening is accepted');
select is(pg_temp.pos(1,pg_temp.u(1,4,5)),'0 known / 7 unknown / valueMinor 0.00','1/D1: those units are UNKNOWN');
reset role;
select is((select row(c.cost_basis,c.line_cost_cents,c.evidence)::text from public.inventory_opening_line_costs c where c.shop_id=pg_temp.u(1,0,1) and c.opening_line_id=pg_temp.u(1,6,522)),
  row('unknown',null::bigint,null::text)::text,'1/D1: the unknown declaration is recorded as such (no amount, no evidence)');

-- zero-quantity line only initializes the product
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(public.inventory_opening_balance(pg_temp.op2(1,23,1,jsonb_build_array(pg_temp.line(1,23,6,'0'))))->>'code','opening_recorded','1/D1: a zero-quantity line initializes the product with no cost');
select is(public.inventory_opening_balance(pg_temp.op2(1,24,1,jsonb_build_array(pg_temp.line(1,24,6,'0',pg_temp.k('100')))))->>'code','invalid_payload','1/D1: a cost on a zero-quantity line is rejected');
reset role;
select is((select count(*)::integer from public.inventory_opening_line_costs where shop_id=pg_temp.u(1,0,1)),3,'1/D1: exactly three cost facts (known, known-zero, unknown); the zero line has none');
select is((select md5(coalesce(string_agg(e.entry_id::text||e.cost_state||e.quantity_numerator::text||coalesce(e.value_minor_numerator::text,'-'),'|' order by e.entry_id),''))
   from private.inventory_cost_entries e where e.shop_id=pg_temp.u(1,0,1) and e.recorded_at<(select min(e2.recorded_at) from private.inventory_cost_entries e2 where e2.shop_id=pg_temp.u(1,0,1) and e2.product_id=pg_temp.u(1,4,3))),
  (select h from before_entries),
  '1/D5: every cost entry that existed before the new products is byte-for-byte unchanged (history is never rewritten)');
select ok((select count(*) from private.inventory_cost_entries where shop_id=pg_temp.u(1,0,1))>(select count(*) from private.inventory_cost_entries e where e.shop_id=pg_temp.u(1,0,1) and e.recorded_at<(select min(e2.recorded_at) from private.inventory_cost_entries e2 where e2.shop_id=pg_temp.u(1,0,1) and e2.product_id=pg_temp.u(1,4,3))),'1/D5: the ledger only grew: new entries were appended');
select is((select count(*)::integer from private.inventory_cost_entries where shop_id=pg_temp.u(1,0,1) and entry_purpose='cost_adjustment'),0,'1/D5: no reclassification or adjustment entry exists anywhere');

-- ---------- rejections ----------
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select pg_temp.newprod(1,7,'Reject probe');
create temporary table rej(label text, code text) on commit drop;
insert into rej select 'missing cost on a stocked line', public.inventory_opening_balance(pg_temp.op2(1,40,1,jsonb_build_array(pg_temp.line(1,40,7,'5000'))))->>'code';
insert into rej select 'blank evidence', public.inventory_opening_balance(pg_temp.op2(1,41,1,jsonb_build_array(pg_temp.line(1,41,7,'5000',pg_temp.k('100','   ')))))->>'code';
insert into rej select 'evidence over 500 characters', public.inventory_opening_balance(pg_temp.op2(1,42,1,jsonb_build_array(pg_temp.line(1,42,7,'5000',pg_temp.k('100',repeat('x',501))))))->>'code';
insert into rej select 'control character in evidence', public.inventory_opening_balance(pg_temp.op2(1,43,1,jsonb_build_array(pg_temp.line(1,43,7,'5000',pg_temp.k('100',E'bad\x07evidence')))))->>'code';
insert into rej select 'known with a zero total (zero must be explicit)', public.inventory_opening_balance(pg_temp.op2(1,44,1,jsonb_build_array(pg_temp.line(1,44,7,'5000',pg_temp.k('0')))))->>'code';
insert into rej select 'known_zero with a non-zero total', public.inventory_opening_balance(pg_temp.op2(1,45,1,jsonb_build_array(pg_temp.line(1,45,7,'5000',jsonb_build_object('basis','known_zero','totalCostCents','5','evidence','x')))))->>'code';
insert into rej select 'unknown with an amount', public.inventory_opening_balance(pg_temp.op2(1,46,1,jsonb_build_array(pg_temp.line(1,46,7,'5000',jsonb_build_object('basis','unknown','totalCostCents','100')))))->>'code';
insert into rej select 'unknown basis name', public.inventory_opening_balance(pg_temp.op2(1,47,1,jsonb_build_array(pg_temp.line(1,47,7,'5000',jsonb_build_object('basis','estimated','totalCostCents','100','evidence','x')))))->>'code';
insert into rej select 'amount as a JSON number', public.inventory_opening_balance(pg_temp.op2(1,48,1,jsonb_build_array(pg_temp.line(1,48,7,'5000',jsonb_build_object('basis','known','totalCostCents',100,'evidence','x')))))->>'code';
insert into rej select 'negative amount', public.inventory_opening_balance(pg_temp.op2(1,49,1,jsonb_build_array(pg_temp.line(1,49,7,'5000',pg_temp.k('-100')))))->>'code';
insert into rej select 'leading zero amount', public.inventory_opening_balance(pg_temp.op2(1,50,1,jsonb_build_array(pg_temp.line(1,50,7,'5000',pg_temp.k('007')))))->>'code';
insert into rej select 'amount of twelve digits', public.inventory_opening_balance(pg_temp.op2(1,51,1,jsonb_build_array(pg_temp.line(1,51,7,'5000',pg_temp.k('123456789012')))))->>'code';
insert into rej select 'decimal amount', public.inventory_opening_balance(pg_temp.op2(1,52,1,jsonb_build_array(pg_temp.line(1,52,7,'5000',pg_temp.k('12.50')))))->>'code';
insert into rej select 'an extra key on a line', public.inventory_opening_balance(pg_temp.op2(1,53,1,jsonb_build_array(pg_temp.line(1,53,7,'5000',pg_temp.k('100'))||'{"note":"x"}'::jsonb)))->>'code';
insert into rej select 'cost missing basis', public.inventory_opening_balance(pg_temp.op2(1,54,1,jsonb_build_array(pg_temp.line(1,54,7,'5000',jsonb_build_object('totalCostCents','100','evidence','x')))))->>'code';
insert into rej select 'scalar number line', public.inventory_opening_balance(pg_temp.op2(1,70,1,'[123]'::jsonb))->>'code';
insert into rej select 'scalar string line', public.inventory_opening_balance(pg_temp.op2(1,71,1,'["x"]'::jsonb))->>'code';
insert into rej select 'null line', public.inventory_opening_balance(pg_temp.op2(1,72,1,'[null]'::jsonb))->>'code';
insert into rej select 'array line', public.inventory_opening_balance(pg_temp.op2(1,73,1,'[[1,2]]'::jsonb))->>'code';
insert into rej select 'empty object line', public.inventory_opening_balance(pg_temp.op2(1,74,1,'[{}]'::jsonb))->>'code';
insert into rej select 'lines is an object, not an array', public.inventory_opening_balance(pg_temp.env(1,75,1,'inventory.opening_balance',2,jsonb_build_object('openingId',pg_temp.u(1,6,75),'lines','{"a":1}'::jsonb)))->>'code';
insert into rej select 'lines is a string', public.inventory_opening_balance(pg_temp.env(1,76,1,'inventory.opening_balance',2,jsonb_build_object('openingId',pg_temp.u(1,6,76),'lines','"x"'::jsonb)))->>'code';
insert into rej select 'cost is a string', public.inventory_opening_balance(pg_temp.op2(1,77,1,jsonb_build_array(pg_temp.line(1,77,7,'5000','"known"'::jsonb))))->>'code';
insert into rej select 'cost is an array', public.inventory_opening_balance(pg_temp.op2(1,78,1,jsonb_build_array(pg_temp.line(1,78,7,'5000','[1]'::jsonb))))->>'code';
insert into rej select 'cost is null', public.inventory_opening_balance(pg_temp.op2(1,79,1,jsonb_build_array(pg_temp.line(1,79,7,'5000','null'::jsonb))))->>'code';
select is((select count(*)::integer from rej where code<>'invalid_payload'),0,'1: every malformed cost is rejected as invalid_payload ('||(select count(*) from rej)||' cases)');
select is((select string_agg(label,'; ') from rej where code<>'invalid_payload'),null,'1: no malformed cost was accepted');
-- v1 with a cost field: never accepted, never silently ignored
select is(public.inventory_opening_balance(pg_temp.op1(1,60,jsonb_build_array(pg_temp.line(1,60,7,'5000',pg_temp.k('100')))))->>'code','invalid_payload','1/D1: a v1 request that carries a cost field is rejected, not accepted and not ignored');
select is((select count(*)::integer from public.inventory_opening_line_costs where shop_id=pg_temp.u(1,0,1)),3,'1: none of the rejected requests wrote a cost fact');
reset role;
select is((select count(*)::integer from public.inventory_opening_lines where shop_id=pg_temp.u(1,0,1) and product_id=pg_temp.u(1,4,7)),0,'1: none of the rejected requests initialized the product');
-- v1 still works (backward compatible): unknown after activation
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(public.inventory_opening_balance(pg_temp.op1(1,61,jsonb_build_array(pg_temp.line(1,61,7,'5000'))))->>'code','opening_recorded','1/D1: a plain v1 opening still works');
select is(pg_temp.pos(1,pg_temp.u(1,4,7)),'0 known / 5 unknown / valueMinor 0.00','1/D1: v1 keeps its behaviour: the quantity is UNKNOWN');
-- one opening per product, replay and conflicts
select is(public.inventory_opening_balance(pg_temp.op2(1,62,1,jsonb_build_array(pg_temp.line(1,62,3,'1000',pg_temp.k('100')))))->>'code','opening_already_initialized','1/D1: a second opening for an opened product is refused');
select is(public.inventory_opening_balance(pg_temp.op2(1,20,1,jsonb_build_array(pg_temp.line(1,20,3,'50000',pg_temp.k('25000')))))->>'replayed','true','1/D1: the exact same operation replays the original result');
select is((select count(*)::integer from public.inventory_opening_line_costs where shop_id=pg_temp.u(1,0,1) and opening_line_id=pg_temp.u(1,6,520)),1,'1/D1: the replay created no second cost fact');
select is(pg_temp.pos(1,pg_temp.u(1,4,3)),'40 known / 0 unknown / valueMinor 20000.00','1/D1: the replay changed no quantity or cost (40 units after the sale of 10)');
-- Worker
select pg_temp.act(pg_temp.u(1,1,2));
select pg_temp.act(pg_temp.u(1,1,1)); select pg_temp.newprod(1,8,'Worker probe'); select pg_temp.act(pg_temp.u(1,1,2));
select is(public.inventory_opening_balance(pg_temp.op2(1,63,2,jsonb_build_array(pg_temp.line(1,63,8,'5000',pg_temp.k('100')))))->>'code','not_authorized','1: a Worker cannot record opening stock');
reset role;
set local role anon;
select throws_ok($$select public.inventory_opening_balance('{}'::jsonb)$$,'42501',null,'1: an anonymous caller is refused');
reset role;

-- ====================== immutability and source integrity ======================
select throws_ok($$update public.inventory_opening_line_costs set line_cost_cents=1 where shop_id='55910000-0000-4000-8000-000000000001'$$,null,null,'the cost fact cannot be updated');
select throws_ok($$delete from public.inventory_opening_line_costs where shop_id='55910000-0000-4000-8000-000000000001'$$,null,null,'the cost fact cannot be deleted');
select throws_ok($$truncate public.inventory_opening_line_costs$$,null,null,'the cost fact cannot be truncated');
select throws_ok($$insert into public.inventory_opening_line_costs(shop_id,opening_id,opening_line_id,operation_id,actor_user_id,cost_basis,line_cost_cents,evidence)
  select shop_id,opening_id,opening_line_id,operation_id,actor_user_id,'known',1,'x' from public.inventory_opening_line_costs limit 1$$,null,null,'a cost fact cannot be written outside a trusted opening operation');
-- The deferred invariant: tampering (done with triggers disabled, as only a privileged repair could) is caught.
set local session_replication_role=replica;
update public.inventory_opening_line_costs set line_cost_cents=24999 where shop_id=pg_temp.u(1,0,1) and opening_line_id=pg_temp.u(1,6,520);
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55910000-0000-4000-8000-000000000001','559c1000-0000-4000-8000-000000000020')$$,'23514','opening line cost row invariant failed','a cost row that differs from the payload is caught by the deferred source check');
set local session_replication_role=replica;
update public.inventory_opening_line_costs set line_cost_cents=25000 where shop_id=pg_temp.u(1,0,1) and opening_line_id=pg_temp.u(1,6,520);
delete from public.inventory_opening_line_costs where shop_id=pg_temp.u(1,0,1) and opening_line_id=pg_temp.u(1,6,521);
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55910000-0000-4000-8000-000000000001','559c1000-0000-4000-8000-000000000021')$$,'23514','opening line cost row invariant failed','a missing cost row for a stocked line is caught');
set local session_replication_role=replica;
insert into public.inventory_opening_line_costs(shop_id,opening_id,opening_line_id,operation_id,actor_user_id,cost_basis,line_cost_cents,evidence)
  select pg_temp.u(1,0,1),pg_temp.u(1,6,61),pg_temp.u(1,6,561),'559c1000-0000-4000-8000-000000000061',pg_temp.u(1,1,1),'known',1,'x';
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55910000-0000-4000-8000-000000000001','559c1000-0000-4000-8000-000000000061')$$,'23514','version-1 opening must not own cost rows','a version-1 opening that owns a cost row is caught');

-- Lineage: a cost row must belong to the payload's opening, its line and the operation's actor.
set local session_replication_role=replica;
update public.inventory_opening_line_costs set opening_id=pg_temp.u(1,6,23) where shop_id=pg_temp.u(1,0,1) and opening_line_id=pg_temp.u(1,6,522);
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55910000-0000-4000-8000-000000000001','559c1000-0000-4000-8000-000000000022')$$,'23514','opening line cost row invariant failed','a cost row attached to another opening is caught');
set local session_replication_role=replica;
update public.inventory_opening_line_costs set opening_id=pg_temp.u(1,6,22) where shop_id=pg_temp.u(1,0,1) and opening_line_id=pg_temp.u(1,6,522);
update public.inventory_opening_line_costs set actor_user_id=pg_temp.u(1,1,2) where shop_id=pg_temp.u(1,0,1) and opening_line_id=pg_temp.u(1,6,522);
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55910000-0000-4000-8000-000000000001','559c1000-0000-4000-8000-000000000022')$$,'23514','opening line cost row invariant failed','a cost row recorded by a different actor is caught');
set local session_replication_role=replica;
update public.inventory_opening_line_costs set actor_user_id=pg_temp.u(1,1,1) where shop_id=pg_temp.u(1,0,1) and opening_line_id=pg_temp.u(1,6,522);
set local session_replication_role=origin;
select lives_ok($$select private.assert_inventory_source('55910000-0000-4000-8000-000000000001','559c1000-0000-4000-8000-000000000022')$$,'with the lineage restored the same operation passes the deferred check again');

-- ====================== shop 2: activated, OPEN (not trading) session ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(2,1,1));
select pg_temp.prep(2);
select is(public.inventory_costing_activate(pg_temp.env(2,10,1,'inventory.costing.activate',1,pg_temp.pay(2)))->>'code','costing_activated','2: costing is activated in an OPEN session');
select pg_temp.newprod(2,3,'Open-session product');
select is(public.inventory_opening_balance(pg_temp.op2(2,20,1,jsonb_build_array(pg_temp.line(2,20,3,'20000',pg_temp.k('10000')))))->>'code','opening_recorded','2/D1: a costed opening needs no trading session');
reset role;
select is((select state::text from public.shop_sessions where id=pg_temp.u(2,3,1)),'open','2/D1: the shop is still not trading');
select is((select count(*)::integer from public.shop_sessions where shop_id=pg_temp.u(2,0,1))+(select count(*)::integer from public.cash_counts where shop_id=pg_temp.u(2,0,1))+(select count(*)::integer from public.stock_counts where shop_id=pg_temp.u(2,0,1)),1,'2/D1: no new session, cash count or stock count was needed');
select is((select count(*)::integer from private.inventory_costing_activations where shop_id=pg_temp.u(2,0,1)),1,'2/D1: no second activation exists');
select is(pg_temp.pos(2,pg_temp.u(2,4,3)),'20 known / 0 unknown / valueMinor 10000.00','2/D1: 20 KNOWN units worth R100.00');

-- ====================== shop 3: NOT activated ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(3,1,1));
select pg_temp.prep(3,false);
select pg_temp.newprod(3,3,'Pre-activation product'); select pg_temp.newprod(3,4,'Pre-activation v1 product');
select is(public.inventory_opening_balance(pg_temp.op2(3,20,1,jsonb_build_array(pg_temp.line(3,20,3,'5000',pg_temp.k('1000')))))->>'code','opening_recorded','3/D1: a v2 opening is accepted before activation (its cost is also recorded as the revisioned declaration, see suite 561)');
select is(public.inventory_opening_balance(pg_temp.op1(3,21,jsonb_build_array(pg_temp.line(3,21,4,'5000'))))->>'code','opening_recorded','3: a v1 opening before activation is unchanged');
reset role;
select is((select count(*)::integer from public.inventory_opening_line_costs where shop_id=pg_temp.u(3,0,1)),1,'3: only the v2 opening has a cost fact; the v1 opening has none');
select is((select count(*)::integer from private.inventory_costing_declaration_revisions where shop_id=pg_temp.u(3,0,1) and product_id=pg_temp.u(3,4,4)),0,'3: the v1 opening wrote no declaration');

-- ====================== shop 4: closing session ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select pg_temp.prep(4);
select is(public.inventory_costing_activate(pg_temp.env(4,10,1,'inventory.costing.activate',1,pg_temp.pay(4)))->>'code','costing_activated','4: costing is activated');
select pg_temp.newprod(4,3,'Closing product');
reset role;
set local session_replication_role=replica;
update public.shop_sessions set state='closing' where id=pg_temp.u(4,3,1);
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select is(public.inventory_opening_balance(pg_temp.op2(4,20,1,jsonb_build_array(pg_temp.line(4,20,3,'5000',pg_temp.k('1000')))))->>'code','session_not_active','4: a closing session refuses opening stock');
reset role;
select is((select count(*)::integer from public.inventory_opening_line_costs where shop_id=pg_temp.u(4,0,1)),0,'4: nothing was recorded');

-- ====================== shop 5: Financial Performance coverage ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(5,1,1));
select pg_temp.prep(5);
select is(public.inventory_costing_activate(pg_temp.env(5,10,1,'inventory.costing.activate',1,pg_temp.pay(5)))->>'code','costing_activated','5: costing is activated');
select lives_ok($$select public.activate_shop_session('55953000-0000-4000-8000-000000000001')$$,'5: trading starts');
select pg_temp.newprod(5,3,'Costed new product'); select pg_temp.newprod(5,4,'Unknown new product');
select is(public.inventory_opening_balance(pg_temp.op2(5,20,1,jsonb_build_array(pg_temp.line(5,20,3,'50000',pg_temp.k('25000')))))->>'code','opening_recorded','5: a costed new product');
select is(public.inventory_opening_balance(pg_temp.op2(5,21,1,jsonb_build_array(pg_temp.line(5,21,4,'50000',jsonb_build_object('basis','unknown')))))->>'code','opening_recorded','5: an unknown-cost new product');
select pg_temp.act(pg_temp.u(5,1,2));
select is(pg_temp.sale(5,30,3,'10000','25000')->>'state','accepted','5: a sale of the costed product');
select pg_temp.act(pg_temp.u(5,1,1));
select is((select r->'grossProfit'->>'availability'||'|'||(r->'cost'->>'physicalCogsCents')||'|'||(r->'cost'->>'coveredEventCount')||'/'||(r->'cost'->>'requiredEventCount')
  from (select public.owner_report_profitability_v1(pg_temp.u(5,0,1),'DAY',(select business_date from public.shop_sessions where id=pg_temp.u(5,3,1))) r) x),
  'AVAILABLE|5000|1/1','5/D1: with only costed new products sold, gross profit is available and COGS is exactly R50.00');
select pg_temp.act(pg_temp.u(5,1,2));
select is(pg_temp.sale(5,31,4,'5000','12500')->>'state','accepted','5: a sale of the unknown-cost product');
select pg_temp.act(pg_temp.u(5,1,1));
select is((select r->'grossProfit'->>'availability'||'|'||(r->'cost'->>'coveredEventCount')||'/'||(r->'cost'->>'requiredEventCount')
  from (select public.owner_report_profitability_v1(pg_temp.u(5,0,1),'DAY',(select business_date from public.shop_sessions where id=pg_temp.u(5,3,1))) r) x),
  'PARTIAL_COST_COVERAGE|1/2','5: an unknown sale still withholds overall gross profit honestly');
reset role;

select * from finish();
rollback;
