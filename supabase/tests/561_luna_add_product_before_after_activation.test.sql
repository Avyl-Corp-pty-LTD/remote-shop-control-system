begin;
select no_plan();

-- Workstream 1: one Add product experience before and after costing activation (migration 20261122100000).
-- Rolled back; synthetic data only; disposable database only.
--   shop 1: scenario A (bread, known cost, BEFORE activation) then B (soap, known cost, AFTER activation) and C (zero quantity)
--   shop 2: known R0.00, unknown, an existing stale declaration revision chained, v1 untouched, replay, refusals
--   shop 3: atomic refusal (a bad second line writes nothing)         shop 4: tamper cases for the deferred invariant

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


create function pg_temp.decl(k integer, p integer) returns text language sql security definer as $$
  select string_agg(d.revision_number||':'||d.basis||':'||coalesce(d.value_minor::text,'-')||':'||(d.declared_quantity_milli/1000)::bigint||':'||d.stale||':'||(d.previous_revision_id is not null),' | ' order by d.revision_number)
  from private.inventory_costing_declaration_revisions d where d.shop_id=pg_temp.u(k,0,1) and d.product_id=pg_temp.u(k,4,p) $$;
create function pg_temp.ndecl(k integer) returns bigint language sql security definer as $$
  select count(*) from private.inventory_costing_declaration_revisions where shop_id=pg_temp.u(k,0,1) $$;
create function pg_temp.activate1(k integer, n integer, decls jsonb) returns text language sql as $$
  select public.inventory_costing_activate(pg_temp.env(k,n,1,'inventory.costing.activate',1,jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',decls)))->>'code' $$;
create function pg_temp.dec_p(k integer, p integer, qty text, basis text, val text, ev text) returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object('productId',pg_temp.u(k,4,p),'expectedQuantityThousandths',qty,'basis',basis,'valueMinor',val,'evidence',ev)) $$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;

-- structure
select is((select min_payload_version||'..'||max_payload_version from public.operation_types where code='inventory.opening_balance'),'1..2','opening still registers versions 1 and 2');

-- ====================== shop 1: A (before activation), B (after), C (zero) ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select lives_ok($$select public.open_shop_session('55913000-0000-4000-8000-000000000001','55910000-0000-4000-8000-000000000001')$$,'1: the shop is open for setup (not trading)');
select pg_temp.newprod(1,3,'Bread');
select is(public.inventory_opening_balance(pg_temp.op2(1,20,1,jsonb_build_array(pg_temp.line(1,20,3,'20000',pg_temp.k('10000')))))->>'code','opening_recorded','A: bread, 20 units, R100.00 known, before activation, with the same payload as after activation');
select is(pg_temp.decl(1,3),'1:KNOWN:10000:20:false:false','A: one declaration revision was written atomically: known R100.00 for 20 units, not stale');
reset role;
select is((select evidence from private.inventory_costing_declaration_revisions where shop_id=pg_temp.u(1,0,1) and product_id=pg_temp.u(1,4,3)),'Supplier invoice 1042','A: the Owner''s source note is the declaration evidence');
select is((select count(*)::integer from public.inventory_opening_line_costs where shop_id=pg_temp.u(1,0,1)),1,'A: the opening cost fact exists as well');
select is((select count(*)::integer from private.inventory_cost_entries where shop_id=pg_temp.u(1,0,1)),0,'A: nothing is in the cost ledger before activation');
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(pg_temp.activate1(1,50,jsonb_build_array(pg_temp.dec_p(1,3,'20000','known','10000','Supplier invoice 1042'))),'costing_activated','A: costing activates from the declaration the Add product step already wrote (no second cost entry by the Owner)');
select is(pg_temp.pos(1,pg_temp.u(1,4,3)),'20 known / 0 unknown / valueMinor 10000.00','A: after activation bread is 20 KNOWN units worth R100.00');
select pg_temp.newprod(1,4,'Soap');
select is(public.inventory_opening_balance(pg_temp.op2(1,21,1,jsonb_build_array(pg_temp.line(1,21,4,'50000',pg_temp.k('20000')))))->>'code','opening_recorded','B: soap, 50 units, R200.00 known, after activation: the same request shape');
select is(pg_temp.pos(1,pg_temp.u(1,4,4)),'50 known / 0 unknown / valueMinor 20000.00','B: soap is 50 KNOWN units worth R200.00');
reset role;
select is(pg_temp.ndecl(1)::integer,1,'B: no declaration is written after activation (declarations are closed)');
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select pg_temp.newprod(1,5,'Candles');
select is(public.inventory_opening_balance(pg_temp.op2(1,22,1,jsonb_build_array(pg_temp.line(1,22,5,'0'))))->>'code','opening_recorded','C: a zero-quantity product is initialised with no cost');
select is(public.inventory_opening_balance(pg_temp.op2(1,23,1,jsonb_build_array(pg_temp.line(1,23,5,'1000',pg_temp.k('100')))))->>'code','opening_already_initialized','C: a second opening for the same product is refused');
select is(public.inventory_opening_balance(pg_temp.op2(1,21,1,jsonb_build_array(pg_temp.line(1,21,4,'50000',pg_temp.k('20000')))))->>'replayed','true','B: an exact retry replays the original result');
reset role;
select is((select count(*)::integer from public.inventory_opening_line_costs where shop_id=pg_temp.u(1,0,1)),2,'B: the replay created no second cost fact');
select is(pg_temp.ndecl(1)::integer,1,'B: and no declaration');

-- ====================== shop 2: known zero, unknown, chained revision, v1, refusals ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(2,1,1));
select lives_ok($$select public.open_shop_session('55923000-0000-4000-8000-000000000001','55920000-0000-4000-8000-000000000001')$$,'2: the shop is open for setup');
select pg_temp.newprod(2,3,'Free sample'); select pg_temp.newprod(2,4,'Mystery stock'); select pg_temp.newprod(2,5,'Chained'); select pg_temp.newprod(2,6,'Old style');
select is(public.inventory_opening_balance(pg_temp.op2(2,20,1,jsonb_build_array(pg_temp.line(2,20,3,'10000',jsonb_build_object('basis','known_zero','totalCostCents','0','evidence','Free sample from the supplier')))))->>'code','opening_recorded','D: a genuine known R0.00 is accepted before activation');
select is(pg_temp.decl(2,3),'1:KNOWN:0:10:false:false','D: the declaration is KNOWN at zero, distinct from unknown');
select is(public.inventory_opening_balance(pg_temp.op2(2,21,1,jsonb_build_array(pg_temp.line(2,21,4,'7000',jsonb_build_object('basis','unknown')))))->>'code','opening_recorded','E: an explicit unknown is accepted before activation');
select is(pg_temp.decl(2,4),'1:UNKNOWN:-:7:false:false','E: recorded as an UNKNOWN declaration, never as zero');
-- an Owner-saved stale declaration exists first; the opening chains after it
select is(public.inventory_costing_declaration_save_v1(pg_temp.env(2,30,1,'inventory.costing.declaration_save',1,jsonb_build_object('productId',pg_temp.u(2,4,5),'expectedQuantityThousandths','4000','basis','known','valueMinor','500','evidence','First guess','expectedRevisionId',null)))->>'code','declaration_saved_stale','2: a stale declaration revision already exists for the product (no stock yet)');
select is(public.inventory_opening_balance(pg_temp.op2(2,22,1,jsonb_build_array(pg_temp.line(2,22,5,'4000',pg_temp.k('800','Updated invoice')))))->>'code','opening_recorded','2: the opening for that product is accepted');
select is(pg_temp.decl(2,5),'1:KNOWN:500:4:true:false | 2:KNOWN:800:4:false:true','2: the new revision chains to the earlier one (revision 2, previous set) and is current, not stale');
select is(public.inventory_opening_balance(pg_temp.op1(2,23,jsonb_build_array(pg_temp.line(2,23,6,'3000'))))->>'code','opening_recorded','2: a v1 opening is unchanged');
select is(pg_temp.decl(2,6),null,'2: and writes no declaration (it carries no cost)');
select is(pg_temp.activate1(2,60,jsonb_build_array(pg_temp.dec_p(2,3,'10000','known','0','Free sample from the supplier'),pg_temp.dec_p(2,4,'7000','unknown',null,'Cost unknown when the starting stock was recorded'),pg_temp.dec_p(2,5,'4000','known','800','Updated invoice'))),'declaration_missing','2: activation still blocks while the v1 product has stock but no declaration (the safeguard is intact)');
select pg_temp.act(pg_temp.u(2,1,1));
select is(public.inventory_costing_declaration_save_v1(pg_temp.env(2,31,1,'inventory.costing.declaration_save',1,jsonb_build_object('productId',pg_temp.u(2,4,6),'expectedQuantityThousandths','3000','basis','unknown','evidence','Old stock','expectedRevisionId',null)))->>'code','declaration_saved','2: the old-style product is declared through the existing flow');
select is(pg_temp.activate1(2,61,jsonb_build_array(pg_temp.dec_p(2,3,'10000','known','0','Free sample from the supplier'),pg_temp.dec_p(2,4,'7000','unknown',null,'Cost unknown when the starting stock was recorded'),pg_temp.dec_p(2,5,'4000','known','800','Updated invoice'),pg_temp.dec_p(2,6,'3000','unknown',null,'Old stock'))),'costing_activated','2: costing activates with all four products');
select is(pg_temp.pos(2,pg_temp.u(2,4,3)),'10 known / 0 unknown / valueMinor 0.00','D: free stock is KNOWN at R0.00 in the ledger');
select is(pg_temp.pos(2,pg_temp.u(2,4,4)),'0 known / 7 unknown / valueMinor 0.00','E: unknown stock is UNKNOWN in the ledger');
select is(pg_temp.pos(2,pg_temp.u(2,4,5)),'4 known / 0 unknown / valueMinor 800.00','2: the chained revision is the one activation used');
-- refusals
select pg_temp.act(pg_temp.u(2,1,2));
select pg_temp.act(pg_temp.u(2,1,1)); select pg_temp.newprod(2,7,'Worker probe'); select pg_temp.act(pg_temp.u(2,1,2));
select is(public.inventory_opening_balance(pg_temp.op2(2,70,2,jsonb_build_array(pg_temp.line(2,70,7,'1000',pg_temp.k('100')))))->>'code','not_authorized','2: a Worker cannot record opening stock');
reset role;

-- ====================== shop 3: atomic refusal ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(3,1,1));
select lives_ok($$select public.open_shop_session('55933000-0000-4000-8000-000000000001','55930000-0000-4000-8000-000000000001')$$,'3: open for setup');
select pg_temp.newprod(3,3,'Good line'); select pg_temp.newprod(3,4,'Bad line');
select is(public.inventory_opening_balance(pg_temp.op2(3,20,1,jsonb_build_array(pg_temp.line(3,20,3,'5000',pg_temp.k('1000')),pg_temp.line(3,21,4,'5000'))))->>'code','invalid_payload','3: a request whose second line has no cost is refused whole');
reset role;
select is((select count(*)::integer from public.inventory_opening_lines where shop_id=pg_temp.u(3,0,1)),0,'3: no opening line was written');
select is(pg_temp.ndecl(3)::integer,0,'3: no declaration was written');
select is((select count(*)::integer from public.inventory_movements where shop_id=pg_temp.u(3,0,1)),0,'3: no movement was written');

-- ====================== shop 4: tamper cases ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select lives_ok($$select public.open_shop_session('55943000-0000-4000-8000-000000000001','55940000-0000-4000-8000-000000000001')$$,'4: open for setup');
select pg_temp.newprod(4,3,'Tamper');
select is(public.inventory_opening_balance(pg_temp.op2(4,20,1,jsonb_build_array(pg_temp.line(4,20,3,'6000',pg_temp.k('900')))))->>'code','opening_recorded','4: opening recorded');
reset role;
select lives_ok($$select private.assert_inventory_source('55940000-0000-4000-8000-000000000001','559c4000-0000-4000-8000-000000000020')$$,'4: the deferred invariant accepts the genuine rows');
set local session_replication_role=replica;
update private.inventory_costing_declaration_revisions set value_minor=901 where shop_id=pg_temp.u(4,0,1);
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55940000-0000-4000-8000-000000000001','559c4000-0000-4000-8000-000000000020')$$,'23514','opening declaration row invariant failed','4: a declaration that differs from the payload is caught');
set local session_replication_role=replica;
update private.inventory_costing_declaration_revisions set value_minor=900,stale=true where shop_id=pg_temp.u(4,0,1);
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55940000-0000-4000-8000-000000000001','559c4000-0000-4000-8000-000000000020')$$,'23514','opening declaration row invariant failed','4: a stale declaration is caught');
set local session_replication_role=replica;
delete from private.inventory_costing_declaration_revisions where shop_id=pg_temp.u(4,0,1);
set local session_replication_role=origin;
select throws_ok($$select private.assert_inventory_source('55940000-0000-4000-8000-000000000001','559c4000-0000-4000-8000-000000000020')$$,'23514','opening declaration row invariant failed','4: a missing declaration is caught');
select throws_ok($$update private.inventory_costing_declaration_revisions set value_minor=1$$,null,null,'declaration revisions stay immutable');

select * from finish();
rollback;
