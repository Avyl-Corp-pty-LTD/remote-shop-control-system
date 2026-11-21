begin;
select no_plan();

-- Workstream 4: inventory.cost_resolution v1 - resolve unknown stock cost (migration 20261123100000).
-- Rolled back; synthetic data; disposable database only.
--   shop 1: activated, trading: a Sunlight-like product (sold unknown units, unknown units left), a mixed pool, a known-zero
--           resolution, stale and ABA protection, bounds, replay, authorization, tamper, readers, future costing, covered sales
--   shop 2: not activated      shop 3: closing session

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


create function pg_temp.expect(k integer, p integer) returns jsonb language sql security definer as $$
  select jsonb_build_object('entryCount',(select count(*)::text from private.inventory_cost_entries e where e.shop_id=pg_temp.u(k,0,1) and e.product_id=pg_temp.u(k,4,p)),
    'costedThousandths',pos.costed_milli::text,'uncostedThousandths',pos.uncosted_milli::text,'valueSubminor',pos.value_subminor::text)
  from private.cost_position(pg_temp.u(k,0,1),pg_temp.u(k,4,p)) pos $$;
create function pg_temp.res(k integer, n integer, p integer, ex jsonb, qty text, cents text, basis text, ev text, who integer default 1) returns jsonb language sql as $$
  select public.inventory_cost_resolve(pg_temp.env(k,n,who,'inventory.cost_resolution',1,jsonb_build_object('resolutionId',pg_temp.u(k,9,n),
    'productId',pg_temp.u(k,4,p),'expectedPosition',ex,'resolveQuantityThousandths',qty,'totalCostCents',cents,'basis',basis,'evidence',ev))) $$;
create function pg_temp.rcv(k integer, n integer, who integer, lines jsonb, session_n integer default 1) returns jsonb language sql as $$
  select public.inventory_stock_receive(pg_temp.env(k,n,who,'inventory.stock_receive',1,jsonb_build_object('receiptId',pg_temp.u(k,9,n),'lines',lines),session_n)) $$;
create function pg_temp.rl(k integer, n integer, p integer, qty text, cost jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('lineId',pg_temp.u(k,9,n+500),'productId',pg_temp.u(k,4,p),'quantityThousandths',qty,'cost',cost) $$;
create function pg_temp.unk() returns jsonb language sql immutable as $$ select '{"basis":"unknown"}'::jsonb $$;
create function pg_temp.sale1(k integer, n integer, p integer, qty text, total text) returns jsonb language sql as $$
  select public.create_sale(pg_temp.env(k,n,2,'sale.create',2,jsonb_build_object('saleId',pg_temp.u(k,8,n),
    'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.u(k,8,n+100),'method','cash','amountCents',total)),
    'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(k,8,n+200),'productId',pg_temp.u(k,4,p),'pricingMode','fixed',
      'quantityThousandths',qty,'priceId',pg_temp.u(k,5,p),'expectedLineTotalCents',total))))) $$;
create function pg_temp.snaps(k integer, p integer) returns text language sql security definer as $$
  select coalesce(string_agg(e.cost_state||':'||coalesce(round(e.value_minor_numerator/e.value_minor_denominator)::bigint::text,'-'),',' order by e.recorded_at),'') from private.inventory_cost_entries e
  where e.shop_id=pg_temp.u(k,0,1) and e.entry_purpose='sale_snapshot' and e.product_id=pg_temp.u(k,4,p) $$;
create function pg_temp.history_md5(k integer) returns text language sql security definer as $$
  select md5(coalesce(string_agg(to_jsonb(e)::text,'|' order by e.entry_id),''))
  from private.inventory_cost_entries e where e.shop_id=pg_temp.u(k,0,1) and e.entry_purpose<>'cost_resolution' $$;
create function pg_temp.stock(k integer, p integer) returns numeric language sql security definer as $$
  select coalesce(sum(m.quantity_delta),0) from public.inventory_movements m where m.shop_id=pg_temp.u(k,0,1) and m.product_id=pg_temp.u(k,4,p) $$;
create function pg_temp.nres(k integer) returns bigint language sql security definer as $$
  select count(*) from public.inventory_cost_resolutions where shop_id=pg_temp.u(k,0,1) $$;
create function pg_temp.profit_json(k integer) returns jsonb language sql security definer as $$
  select (private.profitability_period_facts(pg_temp.u(k,0,1),'DAY',(select business_date from public.shop_sessions where id=pg_temp.u(k,3,1)))) - 'asOf' $$;
create function pg_temp.fp2(k integer) returns jsonb language sql volatile as $$
  select public.owner_financial_performance_v2(pg_temp.u(k,0,1),(select business_date from public.shop_sessions where id=pg_temp.u(k,3,1)),(select business_date+1 from public.shop_sessions where id=pg_temp.u(k,3,1)))-'asOf'-'cutoff' $$;
create function pg_temp.fp1(k integer) returns jsonb language sql volatile as $$
  select public.owner_financial_position_v1(pg_temp.u(k,0,1),(select business_date from public.shop_sessions where id=pg_temp.u(k,3,1)))-'snapshotAt' $$;
create function pg_temp.table_hash(k integer, source regclass) returns text language plpgsql security definer as $$
declare result text;
begin
  if source='public.sales'::regclass then
    select md5(coalesce(string_agg(to_jsonb(x)::text,'|' order by x.id),'')) into result from public.sales x where x.shop_id=pg_temp.u(k,0,1);
  elsif source='public.sale_lines'::regclass then
    select md5(coalesce(string_agg(to_jsonb(x)::text,'|' order by x.id),'')) into result from public.sale_lines x where x.shop_id=pg_temp.u(k,0,1);
  elsif source='public.sale_payments'::regclass then
    select md5(coalesce(string_agg(to_jsonb(x)::text,'|' order by x.id),'')) into result from public.sale_payments x where x.shop_id=pg_temp.u(k,0,1);
  elsif source='public.credit_repayments'::regclass then
    select md5(coalesce(string_agg(to_jsonb(x)::text,'|' order by x.id),'')) into result from public.credit_repayments x where x.shop_id=pg_temp.u(k,0,1);
  elsif source='public.expenses'::regclass then
    select md5(coalesce(string_agg(to_jsonb(x)::text,'|' order by x.id),'')) into result from public.expenses x where x.shop_id=pg_temp.u(k,0,1);
  elsif source='public.inventory_movements'::regclass then
    select md5(coalesce(string_agg(to_jsonb(x)::text,'|' order by x.id),'')) into result from public.inventory_movements x where x.shop_id=pg_temp.u(k,0,1);
  else
    raise exception 'unapproved financial history table';
  end if;
  return result;
end $$;
revoke execute on all functions in schema pg_temp from public;
grant execute on all functions in schema pg_temp to authenticated;

-- ---------- registration, privileges, plumbing ----------
select is((select min_payload_version||'..'||max_payload_version from public.operation_types where code='inventory.cost_resolution'),'1..1','the operation type is registered at version 1');
select is(private.operation_execution_policy('inventory.cost_resolution',1)->>'missingSession','terminal_needs_attention','strict execution policy');
select ok(rcss_resolution.no_external_effect_v1('inventory.cost_resolution',1),'no external effect');
select is(private.owner_operation_effect_risk('55910000-0000-4000-8000-000000000001','55910000-0000-4000-8000-000000000002','inventory.cost_resolution'),
  'NO_EXTERNAL_EFFECT','cost-resolution attempts cannot make the sales report infer an unknown cash, payment or goods effect');
select lives_ok($$select private.assert_sprint13c_capabilities()$$,'pinned fingerprints hold');
select lives_ok($$select private.assert_sprint13_2a_capabilities()$$,'the updated Financial Position reader matches its Sprint 13.2A integrity pin');
select lives_ok($$select private.assert_closing_regime_capabilities()$$,'the cumulative closing capability graph remains valid');
select ok(not private.offline_operation_eligible('inventory.cost_resolution',1,'{}'::jsonb),'offline: not eligible (online-only)');
select ok(has_function_privilege('authenticated','public.inventory_cost_resolve(jsonb)','execute') and not has_function_privilege('anon','public.inventory_cost_resolve(jsonb)','execute'),'authenticated executes, anon does not');
select ok((select relrowsecurity from pg_class where oid='public.inventory_cost_resolutions'::regclass) and not has_table_privilege('authenticated','public.inventory_cost_resolutions','INSERT') and not has_table_privilege('authenticated','public.inventory_cost_resolutions','UPDATE'),'the fact has RLS and no write grants');
select ok(not exists(select 1 from private.inventory_cost_registered_writers where writer_signature like '%cost_resolve%'),'it inserts no inventory movement, so it is not a movement writer (no registry row needed)');
select ok(position('inventory_session_status' in pg_get_functiondef('public.inventory_cost_resolve(jsonb)'::regprocedure))
  < position('inventory_lock_products' in pg_get_functiondef('public.inventory_cost_resolve(jsonb)'::regprocedure))
  and position('inventory_lock_products' in pg_get_functiondef('public.inventory_cost_resolve(jsonb)'::regprocedure))
  < position('pg_advisory_xact_lock_shared' in pg_get_functiondef('public.inventory_cost_resolve(jsonb)'::regprocedure))
  and position('pg_advisory_xact_lock_shared' in pg_get_functiondef('public.inventory_cost_resolve(jsonb)'::regprocedure))
  < position('cost_position' in pg_get_functiondef('public.inventory_cost_resolve(jsonb)'::regprocedure)),'locks: session, then product row FOR UPDATE, then the shared cost gate, THEN the fresh position read');
select ok(position('procurement' in pg_get_functiondef('public.inventory_cost_resolve(jsonb)'::regprocedure))=0 and position('inventory_movements(' in pg_get_functiondef('public.inventory_cost_resolve(jsonb)'::regprocedure))=0,'no purchase, receipt or movement is written by a resolution');

-- ====================== shop 1: activated, trading ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select pg_temp.prep(1);
select is(public.inventory_costing_activate(pg_temp.env(1,10,1,'inventory.costing.activate',1,pg_temp.pay(1)))->>'code','costing_activated','1: costing is activated');
select lives_ok($$select public.activate_shop_session('55913000-0000-4000-8000-000000000001')$$,'1: trading starts');
select pg_temp.newprod(1,3,'Sunlight bar'); select pg_temp.newprod(1,4,'Mixed pool'); select pg_temp.newprod(1,5,'Known only'); select pg_temp.newprod(1,6,'Zero resolve'); select pg_temp.newprod(1,7,'ABA probe');
select is(public.inventory_opening_balance(pg_temp.op2(1,20,1,jsonb_build_array(pg_temp.line(1,20,3,'50000',pg_temp.unk()),pg_temp.line(1,21,4,'20000',pg_temp.k('10000')),pg_temp.line(1,22,5,'10000',pg_temp.k('5000')),pg_temp.line(1,23,6,'10000',pg_temp.unk()),pg_temp.line(1,24,7,'10000',pg_temp.unk()))))->>'code','opening_recorded','1: Sunlight (50 unknown), a known pool, a known-only product, and two more unknown products are opened');
select is(pg_temp.rcv(1,25,1,jsonb_build_array(pg_temp.rl(1,25,4,'20000',pg_temp.unk())))->>'code','stock_received','1: 20 more Mixed units arrive with unknown cost (pool: 20 known, 20 unknown)');
select pg_temp.act(pg_temp.u(1,1,2));
select is(pg_temp.sale1(1,30,3,'20000','50000')->>'state','accepted','the Sunlight scenario: 20 units are SOLD while their cost is unknown');
select pg_temp.act(pg_temp.u(1,1,1));
select is(pg_temp.pos(1,pg_temp.u(1,4,3)),'0 known / 30 unknown / valueMinor 0.00','Sunlight: 30 unknown units remain on hand');
select is(pg_temp.snaps(1,3),'UNKNOWN:-','the 20 sold units froze an UNKNOWN sale snapshot');
reset role;
create temporary table before_resolve(history text, stock numeric, profit jsonb, value numeric,
  performance jsonb, financial_position jsonb, movements text, sales text, sale_lines text, sale_payments text,
  repayments text, expenses text) on commit drop;
insert into before_resolve(history,stock,profit,value,movements,sales,sale_lines,sale_payments,repayments,expenses)
 select pg_temp.history_md5(1),pg_temp.stock(1,3),pg_temp.profit_json(1),
  (select sum(x.known_value_subminor) from private.cost_report_positions(pg_temp.u(1,0,1)) x),
  pg_temp.table_hash(1,'public.inventory_movements'),pg_temp.table_hash(1,'public.sales'),
  pg_temp.table_hash(1,'public.sale_lines'),pg_temp.table_hash(1,'public.sale_payments'),
  pg_temp.table_hash(1,'public.credit_repayments'),pg_temp.table_hash(1,'public.expenses');
grant all on before_resolve to authenticated;
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
update before_resolve set performance=pg_temp.fp2(1),financial_position=pg_temp.fp1(1);
reset role;
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));

-- bounds and shape refusals
create temporary table rj(label text, code text) on commit drop;
insert into rj select 'zero quantity', pg_temp.res(1,40,3,pg_temp.expect(1,3),'0','100','known','x')->>'code';
insert into rj select 'more than the unknown units', pg_temp.res(1,41,3,pg_temp.expect(1,3),'30001','100','known','x')->>'code';
insert into rj select 'known with zero amount', pg_temp.res(1,42,3,pg_temp.expect(1,3),'1000','0','known','x')->>'code';
insert into rj select 'known_zero with an amount', pg_temp.res(1,43,3,pg_temp.expect(1,3),'1000','5','known_zero','x')->>'code';
insert into rj select 'blank evidence', pg_temp.res(1,44,3,pg_temp.expect(1,3),'1000','100','known','   ')->>'code';
insert into rj select 'unknown basis', pg_temp.res(1,45,3,pg_temp.expect(1,3),'1000','100','unknown','x')->>'code';
insert into rj select 'control character', pg_temp.res(1,46,3,pg_temp.expect(1,3),'1000','100','known',E'bad\x07')->>'code';
insert into rj select 'decimal amount', pg_temp.res(1,47,3,pg_temp.expect(1,3),'1000','1.5','known','x')->>'code';
insert into rj select 'missing position key', public.inventory_cost_resolve(pg_temp.env(1,48,1,'inventory.cost_resolution',1,jsonb_build_object('resolutionId',pg_temp.u(1,9,48),'productId',pg_temp.u(1,4,3),'expectedPosition',(pg_temp.expect(1,3)-'entryCount'),'resolveQuantityThousandths','1000','totalCostCents','100','basis','known','evidence','x')))->>'code';
insert into rj select 'extra key', public.inventory_cost_resolve(pg_temp.env(1,49,1,'inventory.cost_resolution',1,jsonb_build_object('resolutionId',pg_temp.u(1,9,49),'productId',pg_temp.u(1,4,3),'expectedPosition',pg_temp.expect(1,3),'resolveQuantityThousandths','1000','totalCostCents','100','basis','known','evidence','x','note','y')))->>'code';
select is((select string_agg(label||'='||code,'; ' order by label) from rj where code<>'invalid_payload'),null,'every malformed resolution is refused as invalid_payload ('||(select count(*) from rj)||' cases)');
select is(pg_temp.nres(1)::integer,0,'nothing was written by any refusal');
select is(pg_temp.res(1,63,3,pg_temp.expect(1,3),'1','1','known','Sub-unit must not be accepted')->>'code','quantity_invalid_for_unit','an each-unit resolution cannot represent 0.001 units');
select is(pg_temp.nres(1)::integer,0,'unit-precision refusal writes no resolution');

-- the Sunlight resolution
create temporary table ex50(ex jsonb) on commit drop;
insert into ex50 select pg_temp.expect(1,3);
select is(pg_temp.res(1,50,3,pg_temp.expect(1,3),'30000','15000','known','Supplier invoice found: R150.00 for the 30 remaining units')->>'code','cost_resolved','Sunlight: the 30 remaining unknown units are resolved at a total of R150.00');
select is(pg_temp.pos(1,pg_temp.u(1,4,3)),'30 known / 0 unknown / valueMinor 15000.00','Sunlight: 30 KNOWN units worth R150.00 (R5.00 a unit)');
reset role;
select is((select e.cost_state||'|'||e.quantity_numerator||'|'||e.costed_quantity_numerator||'|'||e.uncosted_quantity_numerator||'|'||(e.value_minor_numerator/e.value_minor_denominator)::bigint from private.inventory_cost_entries e where e.shop_id=pg_temp.u(1,0,1) and e.entry_purpose='cost_resolution'),
  'PARTIAL|0|30000|-30000|15000','exactly one immutable ledger entry: quantity 0, costed +30, uncosted -30, value +R150.00');
select is(pg_temp.stock(1,3),30::numeric,'total physical stock is unchanged (30 on hand)');
select is((select history_md5 from (select pg_temp.history_md5(1) history_md5) x),(select history from before_resolve),'HISTORY IS UNCHANGED: every earlier ledger entry (movements and sale snapshots) is byte-identical');
select is(pg_temp.snaps(1,3),'UNKNOWN:-','the sold units keep their UNKNOWN snapshot: no historical sale is re-costed');
select is(pg_temp.profit_json(1),(select profit from before_resolve),'the profitability facts of the period are identical before and after: no past figure changed');
select is(((select sum(x.known_value_subminor) from private.cost_report_positions(pg_temp.u(1,0,1)) x) - (select value from before_resolve))::numeric,15000000000::numeric,'inventory value rose by exactly the resolved R150.00 (in sub-minor units)');
select is(pg_temp.fp2(1),(select performance from before_resolve),'the Owner financial performance reader preserves sales revenue, gross profit, repayments, expenses and historical COGS after the resolution');
select is(pg_temp.fp1(1)-'inventory',(select financial_position-'inventory' from before_resolve),'the Owner financial position reader preserves cash, receivables, obligations and completeness');
select is(((pg_temp.fp1(1)->'inventory'->>'knownCostSubtotalCents')::numeric-(select (financial_position->'inventory'->>'knownCostSubtotalCents')::numeric from before_resolve)),15000::numeric,'the Owner financial position reader adds exactly R150.00 to its disclosed known-cost subtotal');
select is(pg_temp.table_hash(1,'public.inventory_movements'),(select movements from before_resolve),'the resolution appends no stock movement and leaves every historical movement unchanged');
select is(pg_temp.table_hash(1,'public.sales'),(select sales from before_resolve),'sales and recorded revenue facts are unchanged');
select is(pg_temp.table_hash(1,'public.sale_lines'),(select sale_lines from before_resolve),'historical sale-line quantity and COGS source facts are unchanged');
select is(pg_temp.table_hash(1,'public.sale_payments'),(select sale_payments from before_resolve),'sale tender facts are unchanged');
select is(pg_temp.table_hash(1,'public.credit_repayments'),(select repayments from before_resolve),'customer repayment facts are unchanged');
select is(pg_temp.table_hash(1,'public.expenses'),(select expenses from before_resolve),'expense facts are unchanged');
select is((select count(*)::integer from public.inventory_movements where operation_id=pg_temp.u(1,9,50)),0,'it wrote no inventory movement, purchase or receipt');
select is((select row(r.basis,r.resolved_quantity_milli,r.total_cost_cents,r.evidence,r.entry_count_before)::text from public.inventory_cost_resolutions r where r.shop_id=pg_temp.u(1,0,1)),
  row('known',30000::numeric,15000::bigint,'Supplier invoice found: R150.00 for the 30 remaining units',(select (pg_temp.expect(1,3)->>'entryCount')::bigint-1))::text,'the fact records basis, quantity, amount, evidence and the approved position');
select is((select actor_user_id from public.inventory_cost_resolutions where shop_id=pg_temp.u(1,0,1) and resolution_id=pg_temp.u(1,9,50)),pg_temp.u(1,1,1),'the immutable resolution fact records the authorized Owner actor');

-- future sales draw the resolved cost; history stays unknown
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,2));
select is(pg_temp.sale1(1,51,3,'10000','25000')->>'state','accepted','a NEW sale of 10 Sunlight units');
select pg_temp.act(pg_temp.u(1,1,1));
select is(pg_temp.snaps(1,3),'UNKNOWN:-,KNOWN:5000','the new sale is KNOWN at R50.00 (10 x R5.00); the old sale is still UNKNOWN');
select is(pg_temp.pos(1,pg_temp.u(1,4,3)),'20 known / 0 unknown / valueMinor 10000.00','the remaining 20 units are KNOWN');

-- (covered-sales measure on closed days is proven in suite 560; an open day is NOT_APPLICABLE by contract)
-- covered-sales profit: the new sale is covered, the old one stays excluded and disclosed

-- partial pool: 20 known + 20 unknown, resolve 5 of the 20 unknown
select is(pg_temp.pos(1,pg_temp.u(1,4,4)),'20 known / 20 unknown / valueMinor 10000.00','Mixed: 20 known (R100.00) and 20 unknown');
select is(pg_temp.res(1,52,4,pg_temp.expect(1,4),'5000','2500','known','Supplier statement line 4')->>'code','cost_resolved','Mixed: 5 of the 20 unknown units are resolved at R25.00');
select is(pg_temp.pos(1,pg_temp.u(1,4,4)),'25 known / 15 unknown / valueMinor 12500.00','Mixed: 25 known, 15 unknown, value +R25.00');
-- a second resolution on the same product accumulates, each against its own fresh position
select is(pg_temp.res(1,53,4,pg_temp.expect(1,4),'15000','0','known_zero','Gift: these units were free')->>'code','cost_resolved','Mixed: the remaining 15 are declared a genuine known R0.00 with a reason');
select is(pg_temp.pos(1,pg_temp.u(1,4,4)),'40 known / 0 unknown / valueMinor 12500.00','Mixed: all 40 KNOWN; free units add count but no value');

-- stale protection
select is(pg_temp.res(1,54,6,(pg_temp.expect(1,6)||'{"entryCount":"0"}'::jsonb),'1000','100','known','x')->>'code','position_changed','a position the Owner did not approve is refused (wrong entry count)');
create temporary table stale(ex jsonb) on commit drop;
insert into stale select pg_temp.expect(1,6);
select pg_temp.act(pg_temp.u(1,1,2));
select is(pg_temp.sale1(1,55,6,'1000','2500')->>'state','accepted','a sale commits between the Owner''s read and write');
select pg_temp.act(pg_temp.u(1,1,1));
select is(pg_temp.res(1,56,6,(select ex from stale),'1000','100','known','x')->>'code','position_changed','the stale approval is refused (a sale changed the position)');
select is(pg_temp.res(1,57,6,pg_temp.expect(1,6),'9000','900','known','Refreshed approval')->>'code','cost_resolved','the refreshed approval succeeds');
-- ABA: a sale and a receipt return the three pool values to the same triple; the entry count still differs
create temporary table aba(ex jsonb) on commit drop;
insert into aba select pg_temp.expect(1,7);
select pg_temp.act(pg_temp.u(1,1,2));
select is(pg_temp.sale1(1,58,7,'2000','5000')->>'state','accepted','ABA: 2 unknown units are sold');
select pg_temp.act(pg_temp.u(1,1,1));
select is(pg_temp.rcv(1,59,1,jsonb_build_array(pg_temp.rl(1,59,7,'2000',pg_temp.unk())))->>'code','stock_received','ABA: 2 unknown units arrive');
select is(pg_temp.expect(1,7)-'entryCount',(select ex-'entryCount' from aba),'ABA: the three pool values are back to the approved triple');
select is(pg_temp.res(1,60,7,(select ex from aba),'1000','100','known','x')->>'code','position_changed','ABA: the approval is still refused because the entry count only grows');

-- replay and authorization
select is(pg_temp.res(1,50,3,(select ex from ex50),'30000','15000','known','Supplier invoice found: R150.00 for the 30 remaining units')->>'replayed','true','an exact retry replays the original result');
reset role;
select is(pg_temp.nres(1)::integer,4,'the replay wrote no second resolution (Sunlight, Mixed x2, Zero resolve)');
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,2));
select is(pg_temp.res(1,61,5,pg_temp.expect(1,5),'1000','100','known','x',2)->>'code','not_authorized','a Worker cannot resolve unknown cost');
select pg_temp.act(pg_temp.u(1,1,1));
select is(public.inventory_cost_resolve(pg_temp.env(1,62,1,'inventory.cost_resolution',1,jsonb_build_object('resolutionId',pg_temp.u(1,9,62),'productId',pg_temp.u(2,4,3),'expectedPosition',pg_temp.expect(1,3)||'{"uncostedThousandths":"1000"}'::jsonb,'resolveQuantityThousandths','1000','totalCostCents','100','basis','known','evidence','x')))->>'code','product_not_found','another shop''s product id is not found');

-- the Owner reader
select is((select jsonb_agg(x->>'name' order by x->>'name') from jsonb_array_elements(public.owner_unknown_cost_stock_v1(pg_temp.u(1,0,1))->'products') x where x->>'name' in ('Sunlight bar','Mixed pool','Known only','Zero resolve','ABA probe')),'["ABA probe"]'::jsonb,'the Owner screen lists only products that still hold unknown units');
select is((select (x->>'entryCount')::bigint from jsonb_array_elements(public.owner_unknown_cost_stock_v1(pg_temp.u(1,0,1))->'products') x where x->>'name'='ABA probe'),(pg_temp.expect(1,7)->>'entryCount')::bigint,'and gives the exact entry count to approve');
select is(jsonb_typeof((select x->'entryCount' from jsonb_array_elements(public.owner_unknown_cost_stock_v1(pg_temp.u(1,0,1))->'products') x where x->>'name'='ABA probe')),'string','the reader serializes entryCount as a string for the strict client contract');
select is(jsonb_array_length(public.owner_unknown_cost_stock_v1(pg_temp.u(1,0,1))->'recentResolutions'),4,'recent resolutions are listed with their evidence');
select is((public.owner_unknown_cost_stock_v1(pg_temp.u(1,0,1))->'recentResolutions'->0->>'recordedByUserId'),pg_temp.u(1,1,1)::text,'resolution history identifies the authorized Owner account');
select is(public.owner_unknown_cost_stock_v1(pg_temp.u(1,0,1))->>'productsTruncated','false','the bounded stock reader discloses when no eligible products were omitted');
select pg_temp.act(pg_temp.u(1,1,2));
select throws_ok($$select public.owner_unknown_cost_stock_v1('55910000-0000-4000-8000-000000000001')$$,null,null,'a Worker cannot read the unknown-cost screen');
select pg_temp.act(pg_temp.u(1,1,1));
reset role;

-- immutability and tamper
select throws_ok($$update public.inventory_cost_resolutions set total_cost_cents=1$$,null,null,'a resolution fact cannot be updated');
select throws_ok($$delete from public.inventory_cost_resolutions$$,null,null,'a resolution fact cannot be deleted');
select throws_ok($$truncate public.inventory_cost_resolutions$$,null,null,'a resolution fact cannot be truncated');
select throws_ok($$update private.inventory_cost_entries set cost_state='KNOWN' where entry_purpose='cost_resolution'$$,null,null,'the ledger entry cannot be updated');
savepoint cost_resolution_integrity_probe;
select lives_ok($$select private.assert_cost_resolution(pg_temp.u(1,0,1),pg_temp.u(1,9,50))$$,'the deferred check accepts the genuine rows');
set local session_replication_role=replica;
update private.inventory_cost_entries set value_minor_numerator=value_minor_numerator+1000000 where shop_id=pg_temp.u(1,0,1) and entry_purpose='cost_resolution' and source_id=pg_temp.u(1,9,50);
set local session_replication_role=origin;
select throws_ok($$select private.assert_cost_resolution(pg_temp.u(1,0,1),pg_temp.u(1,9,50))$$,'23514','cost resolution ledger entry invariant failed','a ledger entry that differs from its fact is caught');
set local session_replication_role=replica;
update private.inventory_cost_entries set value_minor_numerator=value_minor_numerator-1000000 where shop_id=pg_temp.u(1,0,1) and entry_purpose='cost_resolution' and source_id=pg_temp.u(1,9,50);
delete from private.inventory_cost_entries where shop_id=pg_temp.u(1,0,1) and entry_purpose='cost_resolution' and source_id=pg_temp.u(1,9,50);
set local session_replication_role=origin;
select throws_ok($$select private.assert_cost_resolution(pg_temp.u(1,0,1),pg_temp.u(1,9,50))$$,'23514','cost resolution entry invariant failed','a missing ledger entry is caught');
rollback to savepoint cost_resolution_integrity_probe;
release savepoint cost_resolution_integrity_probe;

-- ====================== shop 2: not activated ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(2,1,1));
select pg_temp.prep(2,false);
select pg_temp.newprod(2,3,'Pre-activation');
select is(public.inventory_opening_balance(pg_temp.op1(2,20,jsonb_build_array(pg_temp.line(2,20,3,'5000'))))->>'code','opening_recorded','2: stock exists before activation');
select is(public.inventory_cost_resolve(pg_temp.env(2,30,1,'inventory.cost_resolution',1,jsonb_build_object('resolutionId',pg_temp.u(2,9,30),'productId',pg_temp.u(2,4,3),'expectedPosition',jsonb_build_object('entryCount','0','costedThousandths','0','uncostedThousandths','5000','valueSubminor','0'),'resolveQuantityThousandths','1000','totalCostCents','100','basis','known','evidence','x')))->>'code','costing_not_active','2: resolution needs costing to be active (before activation the declaration flow owns cost)');
select is(public.owner_unknown_cost_stock_v1(pg_temp.u(2,0,1))->>'costingActive','false','2: the Owner screen reports costing is not active');
reset role;

-- ====================== shop 3: closing session ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(3,1,1));
select pg_temp.prep(3);
select is(public.inventory_costing_activate(pg_temp.env(3,10,1,'inventory.costing.activate',1,pg_temp.pay(3)))->>'code','costing_activated','3: costing is activated');
select pg_temp.newprod(3,3,'Closing');
select is(public.inventory_opening_balance(pg_temp.op2(3,20,1,jsonb_build_array(pg_temp.line(3,20,3,'5000',pg_temp.unk()))))->>'code','opening_recorded','3: 5 unknown units');
reset role;
create temporary table ex3(ex jsonb) on commit drop;
grant all on ex3 to authenticated;
insert into ex3 select pg_temp.expect(3,3);
set local session_replication_role=replica;
update public.shop_sessions set state='closing' where id=pg_temp.u(3,3,1);
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act(pg_temp.u(3,1,1));
select is(pg_temp.res(3,30,3,(select ex from ex3),'1000','100','known','x')->>'code','session_not_active','3: a closing session refuses a resolution');
reset role;

-- Same-shop session isolation: after the original session closes, its ID cannot authorize a write
-- against the newly-current session, even though both session IDs belong to this shop.
reset role;
set local session_replication_role=replica;
update public.shop_sessions set state='closed',closed_at=clock_timestamp(),closed_by=pg_temp.u(3,1,1)
 where id=pg_temp.u(3,3,1);
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act(pg_temp.u(3,1,1));
select is((public.open_shop_session(pg_temp.u(3,3,2),pg_temp.u(3,0,1))).state::text,'open','a new current session can open after the prior synthetic session closes');
select is(pg_temp.res(3,31,3,(select ex from ex3),'1000','100','known','old session probe')->>'code','session_not_current','an older same-shop session cannot authorize a stock-cost resolution');
select is(pg_temp.nres(3)::integer,0,'old-session refusal writes no resolution fact');
reset role;
set local role anon;
select throws_ok($$select public.inventory_cost_resolve('{}'::jsonb)$$,'42501',null,'an anonymous caller is refused');
reset role;

-- Reader bound: synthetic rollback-only reader fixtures make 201 products eligible.
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
do $$ begin
 for i in 0..200 loop perform pg_temp.newprod(1,100+i,'Bounded stock '||lpad(i::text,3,'0')); end loop;
end $$;
reset role;
create temporary table bounded_reader_movement_fixtures(product_id uuid primary key,movement_id uuid not null) on commit drop;
insert into bounded_reader_movement_fixtures
 select p.id,gen_random_uuid() from public.products p
 where p.shop_id=pg_temp.u(1,0,1) and p.name like 'Bounded stock %';
set local session_replication_role=replica;
insert into public.inventory_movements(id,shop_id,product_id,product_kind,unit_code,quantity_delta,movement_type,
  opening_line_id,operation_id,shop_session_id,actor_user_id,ledger_seq,ledger_seq_basis)
 select f.movement_id,p.shop_id,p.id,'physical',p.unit_code,1,'opening_balance',gen_random_uuid(),o.operation_id,
  o.shop_session_id,o.actor_user_id,900000000+row_number() over(order by p.id),'recorded'
 from bounded_reader_movement_fixtures f join public.products p on p.id=f.product_id and p.shop_id=pg_temp.u(1,0,1)
 cross join lateral (select operation_id,shop_session_id,actor_user_id from public.operations
   where shop_id=pg_temp.u(1,0,1) and operation_type='inventory.costing.activate' limit 1) o;
insert into private.inventory_cost_entries(shop_id,entry_purpose,activation_id,calculation_contract_version,product_id,
  product_kind,unit_code,cost_state,quantity_numerator,quantity_denominator,costed_quantity_numerator,costed_quantity_denominator,
  uncosted_quantity_numerator,uncosted_quantity_denominator,value_minor_numerator,value_minor_denominator,movement_id,
  movement_ledger_seq,source_kind,source_id,operation_id,shop_session_id,actor_user_id)
 select p.shop_id,'inventory_movement',a.activation_id,a.calculation_contract_version,p.id,'physical',p.unit_code,'UNKNOWN',
  1000,1000,0,1000,1000,1000,null,null,m.id,m.ledger_seq,'inventory_movement',m.id,m.operation_id,m.shop_session_id,m.actor_user_id
 from bounded_reader_movement_fixtures f join public.inventory_movements m on m.id=f.movement_id
 join public.products p on p.id=f.product_id and p.shop_id=pg_temp.u(1,0,1)
 join private.inventory_costing_activations a on a.shop_id=p.shop_id;
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select is(jsonb_array_length(public.owner_unknown_cost_stock_v1(pg_temp.u(1,0,1))->'products'),200,'the Owner reader returns no more than 200 eligible products');
select is(public.owner_unknown_cost_stock_v1(pg_temp.u(1,0,1))->>'productsTruncated','true','the Owner reader discloses that additional eligible products were omitted');
reset role;

select * from finish();
rollback;
