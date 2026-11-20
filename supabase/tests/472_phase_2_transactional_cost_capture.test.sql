begin;
-- Fixture: these suites model purchase orders created BEFORE the procurement cutover (rolled back with the transaction).
update private.procurement_policy set new_orders_allowed=true;

select no_plan();

-- Phase 2 / Sprint 1 / Batch 1B. Full-schema, rollback-only. Identity rows are inserted directly
-- (as suites 180/190 do); every business row comes from a production writer with all guards active.
-- The release approval and the activation exist only inside this rolled-back transaction.

insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('b1b10000-0000-4000-8000-000000000001','authenticated','authenticated','b1b-owner@example.test','',now(),'{}','{}'),
 ('b1b10000-0000-4000-8000-000000000002','authenticated','authenticated','b1b-worker@example.test','',now(),'{}','{}'),
 ('b1b10000-0000-4000-8000-000000000003','authenticated','authenticated','b1b-other-owner@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('b1b00000-0000-4000-8000-000000000001','B1B cost shop'),('b1b00000-0000-4000-8000-000000000002','B1B other shop');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('b1b00000-0000-4000-8000-000000000001','b1b10000-0000-4000-8000-000000000001','owner'),
 ('b1b00000-0000-4000-8000-000000000001','b1b10000-0000-4000-8000-000000000002','worker'),
 ('b1b00000-0000-4000-8000-000000000002','b1b10000-0000-4000-8000-000000000003','owner');
insert into public.devices(shop_id,id,first_seen_by) values
 ('b1b00000-0000-4000-8000-000000000001','b1b30000-0000-4000-8000-000000000001','b1b10000-0000-4000-8000-000000000001'),
 ('b1b00000-0000-4000-8000-000000000001','b1b30000-0000-4000-8000-000000000002','b1b10000-0000-4000-8000-000000000002');

create function pg_temp.act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.u(prefix text,n integer) returns uuid language sql immutable as $$
  select (prefix||'-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.p(n integer) returns uuid language sql immutable as $$ select pg_temp.u('b1b40000',n) $$;
create function pg_temp.op(n integer) returns uuid language sql immutable as $$ select pg_temp.u('b1bc0000',n) $$;
-- Envelope for operation n; the Owner acts unless the Worker is named.
create function pg_temp.env(n integer,op_type text,version integer,payload jsonb,worker boolean default false)
returns jsonb language sql stable security definer as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',pg_temp.op(n),'operationType',op_type,'payloadVersion',version,
    'shopId','b1b00000-0000-4000-8000-000000000001',
    'actorId',case when worker then 'b1b10000-0000-4000-8000-000000000002' else 'b1b10000-0000-4000-8000-000000000001' end,
    'deviceId',case when worker then 'b1b30000-0000-4000-8000-000000000002' else 'b1b30000-0000-4000-8000-000000000001' end,
    'localSequence',n,'shopSessionId','b1b20000-0000-4000-8000-000000000001',
    'clientCreatedAt','2026-10-30T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,'payload',payload,
    'actorMembershipId',(select m.id from public.shop_memberships m where m.shop_id='b1b00000-0000-4000-8000-000000000001'
      and m.user_id=case when worker then 'b1b10000-0000-4000-8000-000000000002'::uuid else 'b1b10000-0000-4000-8000-000000000001'::uuid end))
$$;
create function pg_temp.sale(n integer,product integer,qty integer,worker boolean default false) returns jsonb language sql as $$
  select public.create_sale(pg_temp.env(n,'sale.create',2,jsonb_build_object('saleId',pg_temp.u('b1b90000',n),
    'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.u('b1ba0000',n),'method','cash','amountCents',(qty*1000)::text)),
    'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u('b1bb0000',n),'productId',pg_temp.p(product),'pricingMode','fixed',
      'quantityThousandths',(qty*1000)::text,'priceId',pg_temp.u('b1b50000',product),'expectedLineTotalCents',(qty*1000)::text))),worker))
$$;
create function pg_temp.emergency(n integer,product integer,qty integer,cost_cents text) returns jsonb language sql as $$
  select public.purchase_record_emergency(pg_temp.env(n,'purchase.record_emergency',2,jsonb_build_object(
    'purchaseId',pg_temp.u('b1c40000',n),'receiptId',pg_temp.u('b1c50000',n),'supplierName','B1B emergency','reason','urgent_restock',
    'paymentSource','non_till','paymentAmountCents',coalesce(cost_cents,'1'),'lines',jsonb_build_array(jsonb_build_object(
      'purchaseLineId',pg_temp.u('b1c60000',n),'receiptLineId',pg_temp.u('b1c70000',n),'productId',pg_temp.p(product),
      'quantityThousandths',(qty*1000)::text,'lineCostCents',case when cost_cents is null then 'null'::jsonb else to_jsonb(cost_cents) end)))))
$$;
create function pg_temp.mv(n integer,product integer) returns uuid language sql stable as $$
  select m.id from public.inventory_movements m where m.shop_id='b1b00000-0000-4000-8000-000000000001'
    and m.operation_id=pg_temp.op(n) and m.product_id=pg_temp.p(product) $$;
-- (state, quantity, costed, uncosted, value) of a movement's entry, all in milli / micro-minor.
create function pg_temp.entry(n integer,product integer) returns text language sql stable as $$
  select row(e.cost_state,e.quantity_numerator,e.costed_quantity_numerator,e.uncosted_quantity_numerator,
    e.value_minor_numerator)::text from private.inventory_cost_entries e
  where e.entry_purpose='inventory_movement' and e.movement_id=pg_temp.mv(n,product) $$;
create function pg_temp.pos(product integer) returns text language sql volatile as $$
  select row(x.costed_milli,x.value_subminor,x.uncosted_milli)::text
  from private.cost_position('b1b00000-0000-4000-8000-000000000001',pg_temp.p(product)) x $$;
create function pg_temp.stock(product integer) returns numeric language sql stable as $$
  select coalesce(sum(m.quantity_delta),0)*1000 from public.inventory_movements m
  where m.shop_id='b1b00000-0000-4000-8000-000000000001' and m.product_id=pg_temp.p(product) $$;
-- Cash refund through the production lifecycle: authorize, cash attempt, report, finalize.
create function pg_temp.refund(n integer,sale_n integer,source_type text,source_line uuid,qty integer,disposition text,
  revision integer,cash integer) returns text language plpgsql as $$
declare r jsonb; auth uuid; att uuid;
begin
  r:=public.sale_refund_authorize(pg_temp.env(n,'sale.refund.authorize',1,jsonb_build_object('saleId',pg_temp.u('b1b90000',sale_n),
    'expectedRevision',revision,'lines',jsonb_build_array(jsonb_build_object('sourceType',source_type,'sourceLineId',source_line,
      'reverseQuantityThousandths',(qty*1000)::text,'returnDisposition',disposition)),
    'tenderInstruction',jsonb_build_object('cashReversalCents',cash::text,'cardReversalCents','0','creditReversalCents','0'),
    'reimbursementInstruction',jsonb_build_object('cashCents','0','cardCents','0'),'stockEffectAck','defer_to_count',
    'reasonCode','customer_return')));
  if r->>'state'<>'accepted' then return 'authorize:'||(r->>'code'); end if;
  select (x->>'id')::uuid into auth from jsonb_array_elements(r->'metadata'->'entity_refs') x where x->>'type'='refund_authorization';
  r:=public.sale_refund_attempt_start(pg_temp.env(n+1,'sale.refund.attempt_start',1,
    jsonb_build_object('authorizationId',auth,'method','cash','expectedAmountCents',cash::text)));
  if r->>'state'<>'accepted' then return 'start:'||(r->>'code'); end if;
  select (x->>'id')::uuid into att from jsonb_array_elements(r->'metadata'->'entity_refs') x where x->>'type'='refund_attempt';
  r:=public.sale_refund_attempt_report(pg_temp.env(n+2,'sale.refund.attempt_report',1,
    jsonb_build_object('attemptId',att,'outcome','executed')));
  if r->>'state'<>'accepted' then return 'report:'||(r->>'code'); end if;
  r:=public.sale_refund_finalize(pg_temp.env(n+3,'sale.refund.finalize',1,jsonb_build_object('authorizationId',auth)));
  return r->>'code';
end $$;
create function pg_temp.correct(n integer,sale_n integer,source_type text,source_line uuid,qty integer,replacement integer,
  revision integer,cash integer) returns jsonb language sql as $$
  select public.correct_sale(pg_temp.env(n,'sale.correct',1,jsonb_build_object('saleId',pg_temp.u('b1b90000',sale_n),
    'expectedRevision',revision,'lineCorrections',jsonb_build_array(jsonb_build_object('sourceType',source_type,'sourceLineId',source_line,
      'reverseQuantityThousandths',(qty*1000)::text,'replacement',jsonb_build_object('productId',pg_temp.p(replacement),
        'quantityThousandths',(qty*1000)::text,'pricingMode','fixed','priceId',pg_temp.u('b1b50000',replacement)))),
    'effectiveTenderCents',jsonb_build_object('cash',cash::text,'card','0','credit','0'),'stockEffectAck','none')))
$$;
create function pg_temp.declare_p(product integer,qty integer,basis text,value_minor text default null) returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object('productId',pg_temp.p(product),'expectedQuantityThousandths',(qty*1000)::text,
    'basis',basis,'valueMinor',value_minor,'evidence','B1B test declaration')) $$;
-- Claims the dedicated activation operation n through the operation kernel, as the activation
-- release step must, with the activation arguments as its payload. The claim is transaction-local.
create function pg_temp.activation_op(n integer,declarations jsonb,worker boolean default false) returns uuid language plpgsql as $$
declare started jsonb;
begin
  perform pg_temp.act(case when worker then 'b1b10000-0000-4000-8000-000000000002'::uuid else 'b1b10000-0000-4000-8000-000000000001'::uuid end);
  started:=private.begin_operation(pg_temp.env(n,'inventory.costing.activate',1,
    jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',declarations),worker),'inventory.costing.activate');
  if started->>'kind'<>'execute' then raise exception 'activation operation was not claimed: %',started; end if;
  return pg_temp.op(n);
end $$;
create function pg_temp.checkpoint_attest(n integer default 900) returns jsonb language sql as $$
  select public.inventory_costing_checkpoint_attest(pg_temp.env(n,'inventory.costing.checkpoint_attest',1,
    jsonb_build_object('knownDeviceCount',1,'evidence','Disposable regression fixture: Owner reviewed the known devices and unresolved offline work.')))
$$;
create function pg_temp.save_declaration(n integer,product integer,qty integer,basis text,value_minor text default null)
returns jsonb language sql as $$
  select public.inventory_costing_declaration_save_v1(pg_temp.env(n,'inventory.costing.declaration_save',1,
    jsonb_build_object('productId',pg_temp.p(product)::text,'expectedQuantityThousandths',(qty*1000)::text,
      'basis',basis,'evidence','B1B test declaration','expectedRevisionId',null)
      || case when basis='known' then jsonb_build_object('valueMinor',value_minor) else '{}'::jsonb end))
$$;
create function pg_temp.activate(n integer,declarations jsonb) returns uuid language sql as $$
  select private.cost_activate_shop('b1b00000-0000-4000-8000-000000000001',pg_temp.activation_op(n,declarations),'luna.wac.bounded.v1',declarations) $$;

-- ---------------------------------------------------------------------------------------------
-- 1. Installation: capture trigger present, nothing activated, nothing granted.
-- ---------------------------------------------------------------------------------------------
select ok(exists(select 1 from pg_trigger t where t.tgrelid='public.inventory_movements'::regclass
  and t.tgname='inventory_movements_cost_capture' and t.tgtype=5 and t.tgenabled='O'),'AFTER INSERT capture trigger is installed and enabled');
select ok(exists(select 1 from pg_trigger t where t.tgrelid='public.inventory_movements'::regclass
  and t.tgname='inventory_movements_cost_verify' and t.tgtype=5 and t.tgenabled='O'),'per-row capture verification is installed');
select ok(exists(select 1 from pg_trigger t where t.tgrelid='private.inventory_cost_entries'::regclass
  and t.tgname='inventory_cost_entries_commit_check' and t.tgdeferrable and t.tginitdeferred),'deferred commit-time invariant check is installed');
select is((select array_agg(writer_signature order by writer_signature) from private.inventory_cost_registered_writers),
  array['private.purchase_record_emergency_v1(jsonb)','private.purchase_record_emergency_v2(jsonb)','private.sale_refund_complete(uuid,uuid,uuid,text)',
    'public.correct_sale(jsonb)','public.create_sale(jsonb)','public.inventory_convert(jsonb)','public.inventory_opening_balance(jsonb)','public.inventory_stock_receive(jsonb)',
    'public.inventory_write_off(jsonb)','public.purchase_receive(jsonb)','public.stock_reconciliation_decide(jsonb)'],
  'the reviewed writer registry lists exactly the eleven movement writers');
select is((select array_agg(x.sig order by x.sig) from (select format('%s.%s(%s)',n.nspname,p.proname,replace(oidvectortypes(p.proargtypes),', ',',')) sig
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and p.prosrc ilike '%insert into public.'||'inventory_movements%') x),
  (select array_agg(writer_signature order by writer_signature) from private.inventory_cost_registered_writers),
  'every function that inserts movements is a registered writer');
select is((select count(*)::integer from private.inventory_costing_release_approvals),0,'the migration approves no release');
select is((select count(*)::integer from private.inventory_costing_activations),0,'no shop is activated by the migration');
select ok(position('p.id=product_id for update;' in pg_get_functiondef('public.create_sale(jsonb)'::regprocedure))>0
  and position('p.id=product_id for share;' in pg_get_functiondef('public.create_sale(jsonb)'::regprocedure))=0,
  'sale.create takes its first product access FOR UPDATE');
select ok(position('inventory_lock_products(shop,ids,''update'')' in pg_get_functiondef('public.inventory_write_off(jsonb)'::regprocedure))>0,
  'inventory.write_off takes its first product access FOR UPDATE');
select ok(not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='private' and p.proname like 'cost\_%'
      and (has_function_privilege('authenticated',p.oid,'execute') or has_function_privilege('anon',p.oid,'execute')
        or has_function_privilege('service_role',p.oid,'execute') or not (p.proconfig @> array['search_path=""']))),
  'no cost function is executable by an application role and all pin search_path');
select is((select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='private' and p.proname like 'cost\_%' and p.prosecdef),array['cost_capture_commit_check'],
  'the deferred commit check is the only SECURITY DEFINER cost function');

-- ---------------------------------------------------------------------------------------------
-- 2. Pre-activation history through production writers: the shop is unaffected.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
-- Sprint 1C requires an Owner checkpoint from a fresh session after a completed session.
-- Create that history using the authenticated session lifecycle rather than manufacturing rows.
select lives_ok($$select public.open_shop_session('b1b20000-0000-4000-8000-000000000002','b1b00000-0000-4000-8000-000000000001')$$,
  'Owner opens a historical session for the activation checkpoint');
select lives_ok($$select public.activate_shop_session('b1b20000-0000-4000-8000-000000000002')$$,'historical session is active');
select lives_ok($$select public.begin_shop_closing('b1b20000-0000-4000-8000-000000000002')$$,'historical session enters closing');
select lives_ok($$select public.close_shop_session('b1b20000-0000-4000-8000-000000000002')$$,'historical session is closed through the lifecycle');
select lives_ok($$select public.open_shop_session('b1b20000-0000-4000-8000-000000000001','b1b00000-0000-4000-8000-000000000001')$$,'owner opens the session');
-- Cash refunds are authorized only against a known cash basis (migration 20261107145000), so the
-- Owner records the session's opening cash float through the canonical writer. It is large enough
-- to fund every cash refund below, and it must be recorded while the session is open, before
-- activation; it does not change any cost or inventory fact asserted here.
select lives_ok($$select public.record_opening_cash_float('b1b00000-0000-4000-8000-000000000001','b1bd0000-0000-4000-8000-000000000001','b1b20000-0000-4000-8000-000000000001','500000')$$,
  'Owner records the opening cash float that gives cash refunds a basis');
select lives_ok($$select public.activate_shop_session('b1b20000-0000-4000-8000-000000000001')$$,'session is active');
select lives_ok($$select public.create_product(pg_temp.p(n),'b1b00000-0000-4000-8000-000000000001','Cost product '||n,'physical','each','fixed',pg_temp.u('b1b50000',n),1000)
  from generate_series(1,9) n$$,'nine physical products created through the catalogue RPC');
select lives_ok($$select public.create_supplier('b1b60000-0000-4000-8000-000000000001','b1b00000-0000-4000-8000-000000000001','B1B supplier')$$,'supplier created');
select is(public.inventory_opening_balance(pg_temp.env(1,'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.u('b1b70000',1),
  'lines',(select jsonb_agg(jsonb_build_object('lineId',pg_temp.u('b1b80000',x.n),'productId',pg_temp.p(x.n),'quantityThousandths',x.q))
    from (values (1,'10000'),(2,'5000'),(3,'5000'),(4,'0'),(5,'3000'),(6,'0'),(7,'0'),(8,'0')) x(n,q)))))->>'code',
  'opening_recorded','pre-activation opening of products 1-8');
select is(pg_temp.sale(2,1,1)->>'code','sale_recorded','pre-activation sale of 1 x P1');
select is(pg_temp.sale(3,4,1)->>'code','sale_recorded','pre-activation sale drives P4 negative');
select pg_temp.act('b1b10000-0000-4000-8000-000000000002');
select is(pg_temp.sale(4,5,1,true)->>'code','sale_recorded','pre-activation Worker sale of 1 x P5');
reset role;
select is((select count(*)::integer from private.inventory_cost_entries where shop_id='b1b00000-0000-4000-8000-000000000001'),0,
  'an unactivated shop gets no cost entries from any writer');
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
create temporary table preactivation_valuation as
select public.owner_inventory_valuation_v1('b1b00000-0000-4000-8000-000000000001') value;
select is((select value->>'costValuationState' from preactivation_valuation),'NOT_ACTIVATED',
  'stock without costing activation is not treated as a cost-integrity failure');
select is((select value->>'knownCostValueCents' from preactivation_valuation),null,
  'stock without costing activation has no fabricated acquisition total');
select is((select value->>'retailValuationState' from preactivation_valuation),'PARTIAL',
  'retail remains available and partial when an independently stocked product is negative');
select is((select value->>'retailValueCents' from preactivation_valuation),'21000',
  'negative stock is excluded without invalidating unrelated eligible retail stock');
select ok((select exists(select 1 from jsonb_array_elements(value->'costProducts') p
  where p->>'productId'=pg_temp.p(1)::text and p->>'stockQuantity'='9') from preactivation_valuation),
  'whole product quantities serialize as decimal strings without a trailing decimal point');
select ok((select exists(select 1 from jsonb_array_elements(value->'retailProducts') p
  where p->>'productId'=pg_temp.p(4)::text and p->>'retailExclusionReason'='NEGATIVE_STOCK') from preactivation_valuation),
  'negative stock is identified as one explicit retail exclusion');
reset role;

-- ---------------------------------------------------------------------------------------------
-- 3. Activation preflight, refusal and the auditable opening declaration.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.checkpoint_attest()->>'code','checkpoint_attested',
  'Owner records the operational checkpoint through the claimed operation wrapper');
select is(pg_temp.checkpoint_attest(9900)->>'code','checkpoint_attested',
  'Owner appends a refreshed checkpoint in the same active session');
reset role;
select is((select count(*)::integer from private.inventory_costing_checkpoint_attestations
  where shop_id='b1b00000-0000-4000-8000-000000000001' and shop_session_id='b1b20000-0000-4000-8000-000000000001'),2,
  'same-session checkpoint refresh keeps both immutable operation-linked attestations');
select ok(exists(select 1 from private.cost_activation_preflight('b1b00000-0000-4000-8000-000000000001','luna.wac.bounded.v1','[]') where code='RELEASE_NOT_APPROVED'),
  'activation is refused until a release approval exists');
select throws_ok($$select pg_temp.activate(901,'[]')$$,
  'CA001',null,'activation without release approval raises CA001');
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
  values ('luna.wac.bounded.v1','TEST-ONLY rolled back','pgTAP 472');
insert into private.inventory_costing_shop_release_authorizations
  (shop_id,contract_version,approval_reference,authorized_by,authorized_at,expires_at)
values ('b1b00000-0000-4000-8000-000000000001','luna.wac.bounded.v1','TEST-ONLY expired authorization','pgTAP 472',
  clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day');
select throws_ok($$select pg_temp.activate(9030,'[]')$$,'CA001',null,
  'expired shop-specific release authority cannot activate costing');
select is((select count(*)::integer from private.inventory_costing_shop_release_consumptions),0,
  'expired authority is not consumed');
insert into private.inventory_costing_shop_release_authorizations
  (shop_id,contract_version,approval_reference,authorized_by,authorized_at,expires_at)
values ('b1b00000-0000-4000-8000-000000000001','luna.wac.bounded.v1','TEST-ONLY future authorization','pgTAP 472',
  clock_timestamp()+interval '1 day',clock_timestamp()+interval '7 days');
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.env(8998,'inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb)))->>'code',
  'negative_stock_blocker','a future-dated direct release fixture grants nothing: activation proceeds only through the automatic release and the stock preflight still refuses it');
reset role;
select is((select count(*)::integer from private.inventory_costing_shop_release_consumptions),0,
  'future-dated approval remains unused after authoritative refusal');
select throws_ok($$select private.issue_inventory_costing_shop_authorization('b1b00000-0000-4000-8000-000000000001',
  'luna.wac.bounded.v1','TEST-ONLY future timestamp','pgTAP 472',clock_timestamp()+interval '1 day',null)$$,
  'CA001',null,'issuer rejects caller supplied future issuance time');
select throws_ok($$select private.issue_inventory_costing_shop_authorization('b1b00000-0000-4000-8000-000000000001',
  'luna.wac.bounded.v1','TEST-ONLY backdated timestamp','pgTAP 472',clock_timestamp()-interval '1 hour',null)$$,
  'CA001',null,'issuer rejects materially backdated issuance time');
select private.issue_inventory_costing_shop_authorization('b1b00000-0000-4000-8000-000000000001','luna.wac.bounded.v1',
  'TEST-ONLY valid authorization','pgTAP 472');
create temporary table pf(code text,product_id uuid,detail text) on commit drop;
insert into pf select * from private.cost_activation_preflight('b1b00000-0000-4000-8000-000000000001','luna.wac.bounded.v1',
  jsonb_build_array(pg_temp.declare_p(1,8,'known','9000'),pg_temp.declare_p(2,5,'unknown'),pg_temp.declare_p(2,5,'unknown'),
    pg_temp.declare_p(6,1,'unknown'),jsonb_build_object('productId',pg_temp.p(3)),pg_temp.declare_p(5,2,'known')));
select ok(exists(select 1 from pf where code='NEGATIVE_HISTORICAL_STOCK' and product_id=pg_temp.p(4)),'negative historical stock is unsupported');
select ok(exists(select 1 from pf where code='UNDECLARED_HISTORICAL_STOCK' and product_id=pg_temp.p(3)),'undeclared historical stock is refused');
select ok(exists(select 1 from pf where code='DECLARATION_QUANTITY_MISMATCH' and product_id=pg_temp.p(1)),'a stale declared quantity is refused');
select ok(exists(select 1 from pf where code='DUPLICATE_DECLARATION' and product_id=pg_temp.p(2)),'a duplicate declaration is refused');
select ok(exists(select 1 from pf where code='DECLARATION_WITHOUT_STOCK' and product_id=pg_temp.p(6)),'a declaration for a product without stock is refused');
select is((select count(*)::integer from pf where code='INVALID_DECLARATION'),2,'malformed declarations (missing fields, known without value) are refused');
select ok(not exists(select 1 from pf where code in ('RELEASE_NOT_APPROVED','ALREADY_ACTIVATED','CAPTURE_TRIGGER_MISSING','WRITER_CONTRACT_INCOMPLETE','UNSUPPORTED_CONTRACT_VERSION')),
  'no spurious installation findings');
select ok(exists(select 1 from private.cost_activation_preflight('b1b00000-0000-4000-8000-000000000001','luna.wac.v1','[]') where code='UNSUPPORTED_CONTRACT_VERSION'),
  'an unsupported contract version is refused');
create function private.cost_test_rogue_writer() returns void language sql as $$ select 1 /* insert into public.inventory_movements */ $$;
select ok(exists(select 1 from private.cost_activation_preflight('b1b00000-0000-4000-8000-000000000001','luna.wac.bounded.v1','[]')
  where code='WRITER_CONTRACT_INCOMPLETE' and detail='writer:private.cost_test_rogue_writer()'),'an unregistered movement writer blocks activation');
drop function private.cost_test_rogue_writer();
select throws_ok($$select private.cost_activate_shop('b1b00000-0000-4000-8000-000000000001',pg_temp.op(4),'luna.wac.bounded.v1','[]')$$,
  '42501',null,'activation requires an Owner operation (a Worker operation is refused)');
select throws_ok($$select private.cost_activate_shop('b1b00000-0000-4000-8000-000000000001',pg_temp.op(1),'luna.wac.bounded.v1','[]')$$,
  '42501',null,'an Owner operation of another type (inventory.opening_balance) cannot authorise activation');
select throws_ok($$select private.cost_activate_shop('b1b00000-0000-4000-8000-000000000001',pg_temp.activation_op(902,'[]',true),'luna.wac.bounded.v1','[]')$$,
  '42501',null,'a Worker''s inventory.costing.activate operation cannot authorise activation');
select throws_ok($$select private.cost_activate_shop('b1b00000-0000-4000-8000-000000000001',pg_temp.activation_op(903,'[]'),'luna.wac.bounded.v1',
  jsonb_build_array(pg_temp.declare_p(1,9,'known','9000')))$$,
  '42501',null,'activation arguments must equal the Owner-attested operation payload');
select throws_ok($$select private.cost_activate_shop('b1b00000-0000-4000-8000-000000000002',pg_temp.activation_op(906,'[]'),'luna.wac.bounded.v1','[]')$$,
  '42501',null,'an activation operation of one shop cannot activate another shop');
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
create temporary table negative_activation_result(result jsonb) on commit drop;
insert into negative_activation_result select public.inventory_costing_activate(pg_temp.env(904,'inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    pg_temp.declare_p(1,9,'known','9000'),pg_temp.declare_p(2,5,'unknown'),pg_temp.declare_p(3,5,'known','5000'),pg_temp.declare_p(5,2,'known','2000')))));
select is((select result->>'state' from negative_activation_result),'rejected',
  'public activation wrapper commits a terminal stock preflight refusal');
select is((select result->>'code' from negative_activation_result),'negative_stock_blocker',
  'activation result uses the structured negative-stock refusal code');
select ok((select result->'metadata'->'entity_refs' @> jsonb_build_array(jsonb_build_object('type','product','id',pg_temp.p(4)::text))
  from negative_activation_result),'activation refusal returns the affected product reference only');
select is((public.inventory_costing_activate(pg_temp.env(904,'inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    pg_temp.declare_p(1,9,'known','9000'),pg_temp.declare_p(2,5,'unknown'),pg_temp.declare_p(3,5,'known','5000'),pg_temp.declare_p(5,2,'known','2000')))))->>'replayed')::boolean,true,
  'the activation refusal replays idempotently with the same operation identity');
select is((select count(*)::integer from private.inventory_costing_activations where shop_id='b1b00000-0000-4000-8000-000000000001'),0,
  'preflight refusal creates no partial activation');
reset role;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.emergency(5,4,1,'700')->>'code','emergency_purchase_recorded','pre-activation emergency receipt brings P4 back to zero');
select throws_ok($$select private.cost_activate_shop('b1b00000-0000-4000-8000-000000000001',pg_temp.op(1),'luna.wac.bounded.v1','[]')$$,
  '42501',null,'authenticated cannot execute the activation');
select throws_ok($$select * from private.cost_activation_preflight('b1b00000-0000-4000-8000-000000000001','luna.wac.bounded.v1','[]')$$,
  '42501',null,'authenticated cannot execute the preflight');
select throws_ok($$insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by) values ('x','y','z')$$,
  '42501',null,'authenticated cannot approve a release');
reset role;
select is(pg_temp.save_declaration(9201,1,9,'known','9000')->>'code','declaration_saved',
  'Owner records the current P1 cost declaration through the operation kernel');
select is(pg_temp.save_declaration(9202,2,5,'unknown')->>'code','declaration_saved',
  'Owner records P2 as unknown through the operation kernel');
select is(pg_temp.save_declaration(9203,3,5,'known','5000')->>'code','declaration_saved',
  'Owner records the current P3 cost declaration through the operation kernel');
select is(pg_temp.save_declaration(9205,5,2,'known','2000')->>'code','declaration_saved',
  'Owner records the current P5 cost declaration through the operation kernel');
select is(pg_temp.save_declaration(9206,1,9,'known','9000')->>'code','declaration_revision_conflict',
  'a stale expected revision is rejected by optimistic concurrency');
select throws_ok($$update private.inventory_costing_declaration_revisions set evidence='tampered'
  where shop_id='b1b00000-0000-4000-8000-000000000001' and product_id=pg_temp.p(1)$$,
  '23514',null,'draft declaration revisions are immutable');
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.env(905,'inventory.costing.activate',1,
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    pg_temp.declare_p(1,9,'known','9000'),pg_temp.declare_p(2,5,'unknown'),pg_temp.declare_p(3,5,'known','5000'),pg_temp.declare_p(5,2,'known','2000')))))->>'code','costing_activated',
  'authenticated public activation wrapper succeeds with approved release and complete declarations');
reset role;
select is((select row(a.activated_by,a.operation_id,a.calculation_contract_version)::text from private.inventory_costing_activations a
  where a.shop_id='b1b00000-0000-4000-8000-000000000001'),row('b1b10000-0000-4000-8000-000000000001'::uuid,pg_temp.op(905),'luna.wac.bounded.v1')::text,
  'activation carries Owner, operation and contract provenance');
select is((select row(p.operation_type,p.operation_id,p.shop_session_id,p.actor_user_id,p.calculation_contract_version,
    p.activation_id=a.activation_id)::text
  from private.inventory_costing_activation_provenance p join private.inventory_costing_activations a on a.shop_id=p.shop_id
  where p.shop_id='b1b00000-0000-4000-8000-000000000001'),
  row('inventory.costing.activate',pg_temp.op(905),'b1b20000-0000-4000-8000-000000000001'::uuid,'b1b10000-0000-4000-8000-000000000001'::uuid,
    'luna.wac.bounded.v1',true)::text,
  'activation provenance records the dedicated operation, session, Owner and the release approval''s contract');
select ok(exists(select 1 from pg_constraint c where c.conrelid='private.inventory_costing_activation_provenance'::regclass and c.contype='f'
    and c.confrelid='private.inventory_costing_release_approvals'::regclass),
  'activation provenance is bound to the release approval by a foreign key');
select is((select row(o.state,o.result_code,o.result_metadata->'entity_refs'->0->>'id'=a.activation_id::text)::text
  from public.operations o join private.inventory_costing_activations a on a.shop_id=o.shop_id and a.operation_id=o.operation_id
  where o.shop_id='b1b00000-0000-4000-8000-000000000001' and o.operation_id=pg_temp.op(905)),'(accepted,costing_activated,t)',
  'the activation operation is accepted with a reference to its activation');
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.env(9301,'inventory.costing.activate',1,jsonb_build_object(
  'calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(
    pg_temp.declare_p(1,9,'known','9000'),pg_temp.declare_p(2,5,'unknown'),pg_temp.declare_p(3,5,'known','5000'),
    pg_temp.declare_p(5,2,'known','2000')))))->>'code','shop_authorization_missing_expired_or_consumed',
  'a second authenticated activation attempt gets a structured one-time-authority refusal');
select is((public.inventory_costing_status_v1('b1b00000-0000-4000-8000-000000000001')->>'lastRefusalCode'),
  'shop_authorization_missing_expired_or_consumed','Owner status retains the exact latest activation refusal reason');
reset role;
select is((select row(o.state,o.result_code)::text from public.operations o where o.shop_id='b1b00000-0000-4000-8000-000000000001'
  and o.operation_id=pg_temp.op(9301)),'(rejected,shop_authorization_missing_expired_or_consumed)',
  'the refused activation attempt is preserved in immutable operation evidence');
select is((select count(*)::integer from private.inventory_costing_shop_release_consumptions
  where shop_id='b1b00000-0000-4000-8000-000000000001'),1,'the authorization is consumed once despite the second attempt');
select throws_ok($$select private.cost_activate_shop('b1b00000-0000-4000-8000-000000000001',pg_temp.op(905),'luna.wac.bounded.v1','[]')$$,
  '42501',null,'a consumed activation operation cannot authorise again');
select is((select string_agg(row(d.product_id=pg_temp.p(1),d.quantity_milli,d.cost_state,d.value_subminor)::text,';' order by d.product_id)
  from private.inventory_costing_opening_declarations d where d.shop_id='b1b00000-0000-4000-8000-000000000001'),
  '(t,9000,KNOWN,9000000000);(f,5000,UNKNOWN,);(f,5000,KNOWN,5000000000);(f,2000,KNOWN,2000000000)','opening declaration records historical stock as declared');
select ok(exists(select 1 from private.cost_activation_preflight('b1b00000-0000-4000-8000-000000000001','luna.wac.bounded.v1','[]') where code='ALREADY_ACTIVATED'),
  'a second activation is refused');
select is(pg_temp.pos(1),'(9000,9000000000,0)','P1 position starts from the declaration');

-- ---------------------------------------------------------------------------------------------
-- 4. Receipts: cumulative share of the recorded purchase line cost.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(public.purchase_record(pg_temp.env(10,'purchase.record',1,jsonb_build_object('purchaseId',pg_temp.u('b1be0000',1),
  'supplierId','b1b60000-0000-4000-8000-000000000001','purchaseDate','2026-10-30','lines',jsonb_build_array(
  jsonb_build_object('lineId',pg_temp.u('b1bf0000',1),'productId',pg_temp.p(1),'quantityThousandths','20000','lineCostCents','19000'),
  jsonb_build_object('lineId',pg_temp.u('b1bf0000',2),'productId',pg_temp.p(7),'quantityThousandths','3000','lineCostCents','1000')))))->>'code',
  'purchase_recorded','purchase recorded');
select is(public.purchase_receive(pg_temp.env(11,'purchase.receive',1,jsonb_build_object('receiptId',pg_temp.u('b1c00000',1),
  'purchaseId',pg_temp.u('b1be0000',1),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.u('b1c10000',1),'purchaseLineId',pg_temp.u('b1bf0000',1),'quantityThousandths','20000'),
  jsonb_build_object('receiptLineId',pg_temp.u('b1c10000',2),'purchaseLineId',pg_temp.u('b1bf0000',2),'quantityThousandths','1000')))))->>'code',
  'receipt_recorded','first receipt (P1 complete, P7 one third)');
select is(public.purchase_receive(pg_temp.env(12,'purchase.receive',1,jsonb_build_object('receiptId',pg_temp.u('b1c00000',2),
  'purchaseId',pg_temp.u('b1be0000',1),'lines',jsonb_build_array(
  jsonb_build_object('receiptLineId',pg_temp.u('b1c10000',3),'purchaseLineId',pg_temp.u('b1bf0000',2),'quantityThousandths','2000')))))->>'code',
  'receipt_recorded','second receipt completes the P7 line');
reset role;
select is(pg_temp.entry(11,1),'(KNOWN,20000,20000,0,19000000000)','receipt carries the purchase line cost (R190 for 20)');
select is(pg_temp.pos(1),'(29000,28000000000,0)','P1 WAC pool after the receipt: 29 units for R280');
select is(pg_temp.entry(11,7),'(KNOWN,1000,1000,0,333333333)','a third of R10 posts the nearest micro-minor value');
select is(pg_temp.entry(12,7),'(KNOWN,2000,2000,0,666666667)','completing the line takes exactly the remaining value');
select is(pg_temp.pos(7),'(3000,1000000000,0)','partial receipts of one line conserve the line cost exactly');
select is((select row(r.residual_numerator,r.residual_denominator)::text from private.inventory_cost_rounding_residuals r
  join private.inventory_cost_entries e on e.shop_id=r.shop_id and e.entry_id=r.entry_id where e.movement_id=pg_temp.mv(11,7)),
  '(1000,3000)','the rounding residual (exactly 1/3 micro-minor) is kept as a diagnostic row, outside the position');

-- ---------------------------------------------------------------------------------------------
-- 5. Sales: frozen snapshots for known, unknown and mixed pools; negative stock rejected.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.sale(13,1,12)->>'code','sale_recorded','sale of 12 x P1');
select is(pg_temp.sale(14,2,2)->>'code','sale_recorded','sale of 2 x P2 from a wholly unknown pool');
select is(pg_temp.emergency(15,3,5,null)->>'code','emergency_purchase_recorded','emergency receipt of 5 x P3 without a recorded cost');
select is(pg_temp.sale(16,3,3)->>'code','sale_recorded','sale of 3 x P3 from a mixed pool');
reset role;
select is(pg_temp.entry(13,1),'(KNOWN,-12000,-12000,0,-11586206897)','sale COGS is the HALF_EVEN WAC share');
select is((select row(e.cost_state,e.quantity_numerator,e.costed_quantity_numerator,e.uncosted_quantity_numerator,e.value_minor_numerator,
    s.movement_id=pg_temp.mv(13,1),s.unit_price_cents,s.line_total_cents,e.operation_id=pg_temp.op(13),e.shop_session_id='b1b20000-0000-4000-8000-000000000001'::uuid)::text
  from private.inventory_cost_entries e join private.sale_cost_snapshot_sources s on s.shop_id=e.shop_id and s.snapshot_entry_id=e.entry_id
  where e.entry_purpose='sale_snapshot' and e.sale_line_id=pg_temp.u('b1bb0000',13)),
  '(KNOWN,12000,12000,0,11586206897,t,1000,12000,t,t)','sale snapshot freezes cost, quantity, price, movement, operation and session');
select is(pg_temp.entry(14,2),'(UNKNOWN,-2000,0,-2000,)','unknown-pool COGS is null, never zero');
select is((select row(e.cost_state,e.value_minor_numerator)::text from private.inventory_cost_entries e
  where e.entry_purpose='sale_snapshot' and e.sale_line_id=pg_temp.u('b1bb0000',14)),'(UNKNOWN,)','unknown snapshot carries no value');
select is(pg_temp.entry(15,3),'(UNKNOWN,5000,0,5000,)','a receipt without a recorded line cost enters the unknown pool');
select is(pg_temp.entry(16,3),'(PARTIAL,-3000,-1500,-1500,-1500000000)','a mixed pool depletes pro rata and is labelled PARTIAL');
select is((select row(e.cost_state,e.costed_quantity_numerator,e.uncosted_quantity_numerator,e.value_minor_numerator)::text from private.inventory_cost_entries e
  where e.entry_purpose='sale_snapshot' and e.sale_line_id=pg_temp.u('b1bb0000',16)),'(PARTIAL,1500,1500,1500000000)','PARTIAL snapshot keeps both buckets');
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.sale(17,2,100)->>'code','insufficient_stock',
  'a sale beyond authoritative stock returns a terminal structured rejection');
reset role;
select is((select row(o.state,o.result_code)::text from public.operations o where o.shop_id='b1b00000-0000-4000-8000-000000000001'
  and o.operation_id=pg_temp.op(17)),'(rejected,insufficient_stock)',
  'the rejected sale remains visible in the operation attempt history');
select is((select count(*)::integer from public.sales where shop_id='b1b00000-0000-4000-8000-000000000001' and id=pg_temp.u('b1b90000',17))
  +(select count(*)::integer from public.inventory_movements where shop_id='b1b00000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(17))
  +(select count(*)::integer from private.inventory_cost_entries where shop_id='b1b00000-0000-4000-8000-000000000001' and operation_id=pg_temp.op(17)),0,
  'the terminal rejection leaves no sale, movement or cost row');

-- ---------------------------------------------------------------------------------------------
-- 6. Idempotent replay and one entry per movement.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is((pg_temp.sale(13,1,12)->>'replayed')::boolean,true,'replaying the sale envelope returns the stored result');
reset role;
select is((select count(*)::integer from public.inventory_movements where operation_id=pg_temp.op(13)),1,'replay adds no movement');
select is(private.cost_post_movement(pg_temp.mv(13,1)),(select e.entry_id from private.inventory_cost_entries e
  where e.entry_purpose='inventory_movement' and e.movement_id=pg_temp.mv(13,1)),'re-posting a movement returns its original entry');
select is((select count(*)::integer from private.inventory_cost_entries e where e.movement_id=pg_temp.mv(13,1))
  +(select count(*)::integer from private.inventory_cost_entries e where e.entry_purpose='sale_snapshot' and e.sale_line_id=pg_temp.u('b1bb0000',13)),2,
  'still exactly one entry and one snapshot');

-- ---------------------------------------------------------------------------------------------
-- 7. Write-off, opening after activation.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(public.inventory_write_off(pg_temp.env(18,'inventory.write_off',1,jsonb_build_object('writeOffId',pg_temp.u('b1c20000',18),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u('b1c30000',18),'productId',pg_temp.p(1),'quantityThousandths','2000','reasonCode','damaged')))))->>'code',
  'write_off_recorded','write-off of 2 x P1');
select is(public.inventory_opening_balance(pg_temp.env(19,'inventory.opening_balance',1,jsonb_build_object('openingId',pg_temp.u('b1b70000',19),
  'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u('b1b80000',19),'productId',pg_temp.p(9),'quantityThousandths','2000')))))->>'code',
  'opening_recorded','post-activation opening of P9');
select is(public.purchase_record(pg_temp.env(100,'purchase.record',1,jsonb_build_object('purchaseId',pg_temp.u('b1be0000',100),
  'supplierId','b1b60000-0000-4000-8000-000000000001','purchaseDate','2026-10-30','lines',jsonb_build_array(
    jsonb_build_object('lineId',pg_temp.u('b1bf0000',100),'productId',pg_temp.p(9),'quantityThousandths','1000','lineCostCents',null)))))->>'code',
  'purchase_recorded','ordinary Owner purchase accepts an explicitly unknown line cost');
select is(public.purchase_receive(pg_temp.env(101,'purchase.receive',1,jsonb_build_object('receiptId',pg_temp.u('b1c00000',100),
  'purchaseId',pg_temp.u('b1be0000',100),'lines',jsonb_build_array(
    jsonb_build_object('receiptLineId',pg_temp.u('b1c10000',100),'purchaseLineId',pg_temp.u('b1bf0000',100),'quantityThousandths','1000')))))->>'code',
  'receipt_recorded','ordinary purchase with unknown cost can be received');
select is(public.purchase_record(pg_temp.env(102,'purchase.record',1,jsonb_build_object('purchaseId',pg_temp.u('b1be0000',102),
  'supplierId','b1b60000-0000-4000-8000-000000000001','purchaseDate','2026-10-30','lines',jsonb_build_array(
    jsonb_build_object('lineId',pg_temp.u('b1bf0000',102),'productId',pg_temp.p(9),'quantityThousandths','1000','lineCostCents','0')))))->>'code',
  'invalid_payload','ordinary purchases cannot submit a known-zero line cost');
reset role;
select is(pg_temp.entry(18,1),'(KNOWN,-2000,-2000,0,-1931034483)','write-off is costed from the pool');
select is((select m.movement_type from public.inventory_movements m where m.id=pg_temp.mv(18,1)),'write_off','write-off loss stays classified apart from sale COGS');
select is(pg_temp.entry(19,9),'(UNKNOWN,2000,0,2000,)','an opening without an authoritative cost input is unknown');
select is(pg_temp.entry(101,9),'(UNKNOWN,1000,0,1000,)','a received unknown-cost purchase remains unknown in stock costing');
select is((select line_cost_cents from public.purchase_line_cost_view where shop_id='b1b00000-0000-4000-8000-000000000001'
  and purchase_line_id=pg_temp.u('b1bf0000',100)),null,'unknown purchase cost remains absent from the historical cost reference');

-- ---------------------------------------------------------------------------------------------
-- 8. Refunds: sellable returns restore the frozen snapshot cost; non-sellable returns restore nothing.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.refund(20,13,'sale_line',pg_temp.u('b1bb0000',13),5,'returned_sellable',0,5000),'refund_completed','refund of 5 of 12 x P1 (sellable)');
select is(pg_temp.refund(24,13,'sale_line',pg_temp.u('b1bb0000',13),7,'returned_sellable',1,7000),'refund_completed','refund of the remaining 7 x P1');
select is(pg_temp.refund(28,2,'sale_line',pg_temp.u('b1bb0000',2),1,'returned_sellable',0,1000),'refund_completed','refund of the pre-activation P1 sale');
select is(pg_temp.refund(32,16,'sale_line',pg_temp.u('b1bb0000',16),1,'returned_damaged',0,1000),'refund_completed','refund of 1 x P3 returned damaged');
reset role;
select is((select string_agg(row(s.source_kind,s.cost_state,s.quantity_milli,s.costed_milli,s.uncosted_milli,s.value_subminor)::text,';' order by s.recorded_at)
  from private.sale_amendment_cost_snapshots s where s.source_sale_line_id=pg_temp.u('b1bb0000',13)),
  '(sale_snapshot,KNOWN,5000,5000,0,4827586207);(sale_snapshot,KNOWN,7000,7000,0,6758620690)',
  'restorations take cumulative shares of the original snapshot (not the current WAC) and sum to it exactly');
select is((select row(s.source_kind,s.cost_state,s.unsnapshotted_source_line_id=pg_temp.u('b1bb0000',2),s.value_subminor)::text
  from private.sale_amendment_cost_snapshots s where s.unsnapshotted_source_line_id=pg_temp.u('b1bb0000',2)),'(none,UNKNOWN,t,)',
  'a sale made before activation has no frozen cost: its return is restored as unknown');
select is((select count(*)::integer from public.inventory_movements m join public.sale_amendment_lines l on l.shop_id=m.shop_id
  and l.id=m.sale_amendment_line_id where l.original_sale_line_id=pg_temp.u('b1bb0000',16)),0,'a damaged return adds no stock');
select is((select count(*)::integer from private.sale_amendment_cost_snapshots s where s.source_sale_line_id=pg_temp.u('b1bb0000',16)),0,
  'a damaged return recognises no inventory value');
select is((select count(*)::integer from private.sale_amendment_cost_snapshots s join public.inventory_movements m on m.id=s.movement_id
  where m.movement_type='refund_restore' and s.shop_id='b1b00000-0000-4000-8000-000000000001'),3,'every sellable restoration carries an amendment cost snapshot');

-- ---------------------------------------------------------------------------------------------
-- 9. Corrections: reversal restores the snapshot, the replacement is frozen, and reversing the
--    replacement restores the replacement snapshot.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.sale(39,3,3)->>'code','sale_recorded','sale of 3 x P3 (mixed pool) to be corrected');
select is(pg_temp.correct(40,39,'sale_line',pg_temp.u('b1bb0000',39),1,5,0,3000)->>'code','sale_corrected','correction: 1 x P3 replaced by 1 x P5');
reset role;
select is((select row(s.source_kind,s.cost_state,s.quantity_milli,s.costed_milli,s.uncosted_milli,s.value_subminor)::text
  from private.sale_amendment_cost_snapshots s join public.inventory_movements m on m.id=s.movement_id
  where m.movement_type='correction_restore' and m.operation_id=pg_temp.op(40)),'(sale_snapshot,PARTIAL,1000,500,500,500000000)',
  'correction restoration takes its share of the PARTIAL original snapshot');
select is((select row(s.line_role,s.source_kind,s.cost_state,s.quantity_milli,s.value_subminor)::text
  from private.sale_amendment_cost_snapshots s join public.inventory_movements m on m.id=s.movement_id
  where m.movement_type='correction_replace' and m.operation_id=pg_temp.op(40)),'(replacement,issue,KNOWN,1000,1000000000)',
  'the replacement line gets its own frozen cost snapshot');
select is((select count(*)::integer from private.inventory_cost_entries e where e.entry_purpose='sale_snapshot' and e.sale_line_id=pg_temp.u('b1bb0000',39)),1,
  'the original sale snapshot is never replaced');
create temporary table repl on commit drop as select l.id from public.sale_amendment_lines l
  join public.sale_amendments a on a.shop_id=l.shop_id and a.id=l.amendment_id where a.operation_id=pg_temp.op(40) and l.line_role='replacement';
grant select on repl to authenticated;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.correct(41,39,'replacement_line',(select id from repl),1,5,1,3000)->>'code','sale_corrected','second correction reverses the replacement');
reset role;
select is((select row(s.source_kind,s.source_amendment_line_id=(select id from repl),s.cost_state,s.value_subminor)::text
  from private.sale_amendment_cost_snapshots s join public.inventory_movements m on m.id=s.movement_id
  where m.movement_type='correction_restore' and m.operation_id=pg_temp.op(41)),'(amendment_snapshot,t,KNOWN,1000000000)',
  'reversing a replacement restores the replacement snapshot cost');

-- ---------------------------------------------------------------------------------------------
-- 10. Conversions: explicit loss, conservation, fail-closed allocations.
-- ---------------------------------------------------------------------------------------------
create function pg_temp.convert(n integer,inputs jsonb,outputs jsonb) returns jsonb language sql as $$
  select public.inventory_convert(pg_temp.env(n,'inventory.convert',1,jsonb_build_object('conversionId',pg_temp.u('b1d00000',n),
    'inputs',inputs,'outputs',outputs))) $$;
create function pg_temp.cline(n integer,k integer,product integer,qty integer,loss integer default null) returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object('lineId',pg_temp.u('b1d10000',n*10+k),'productId',pg_temp.p(product),
    'quantityThousandths',(qty*1000)::text,'declaredLossThousandths',(loss*1000)::text)) $$;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is((pg_temp.convert(50,jsonb_build_array(pg_temp.cline(50,1,7,3,1)),jsonb_build_array(pg_temp.cline(50,2,6,6))))->>'code',
  'conversion_recorded','convert 3 x P7 (R10 known, 1 declared lost) into 6 x P6');
select throws_ok($$select pg_temp.convert(51,jsonb_build_array(pg_temp.cline(51,1,1,1,0)),jsonb_build_array(pg_temp.cline(51,2,6,1),pg_temp.cline(51,3,8,1)))$$,
  'CV001',null,'known cost is never split between several outputs without an approved basis');
select throws_ok($$select pg_temp.convert(52,jsonb_build_array(pg_temp.cline(52,1,1,1,0),pg_temp.cline(52,2,2,1,0)),jsonb_build_array(pg_temp.cline(52,3,8,1)))$$,
  'CV001',null,'inputs of mixed coverage need an approved allocation basis');
select is((pg_temp.convert(53,jsonb_build_array(pg_temp.cline(53,1,2,2,0)),jsonb_build_array(pg_temp.cline(53,2,7,1),pg_temp.cline(53,3,8,1))))->>'code',
  'conversion_recorded','unknown-cost input may feed several outputs');
reset role;
select is((select row(x.loss_milli,x.costed_milli,x.uncosted_milli,x.value_subminor)::text from private.inventory_cost_conversion_losses x
  where x.conversion_line_id=pg_temp.u('b1d10000',501)),'(1000,1000,0,333333333)','declared loss is an explicit loss record worth its share of the input cost');
select is(pg_temp.entry(50,6),'(KNOWN,6000,6000,0,666666667)','the single output receives exactly the net input cost');
select is((select -e_in.value_minor_numerator from private.inventory_cost_entries e_in where e_in.movement_id=pg_temp.mv(50,7)),
  (select e_out.value_minor_numerator from private.inventory_cost_entries e_out where e_out.movement_id=pg_temp.mv(50,6))
  +(select x.value_subminor from private.inventory_cost_conversion_losses x where x.conversion_line_id=pg_temp.u('b1d10000',501)),
  'conversion conserves value: input = output + explicit loss');
select is((select string_agg(e.cost_state||':'||coalesce(e.value_minor_numerator::text,'null'),',' order by e.product_id) from private.inventory_cost_entries e
  where e.movement_id in (pg_temp.mv(53,7),pg_temp.mv(53,8))),'UNKNOWN:null,UNKNOWN:null','unknown input cost propagates as unknown, creating no value');

-- Create the extra valuation products before the later blind count so its captured product scope
-- remains total when the deferred scope invariant is checked.
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select lives_ok($$select public.create_product(pg_temp.p(10),'b1b00000-0000-4000-8000-000000000001','Fractional even tie','physical','litre','fixed',pg_temp.u('b1b50000',10),2)$$,
  'fractional even-tie product created');
select lives_ok($$select public.create_product(pg_temp.p(11),'b1b00000-0000-4000-8000-000000000001','Fractional odd tie','physical','litre','fixed',pg_temp.u('b1b50000',11),6)$$,
  'fractional odd-tie product created');
select lives_ok($$select public.create_product(pg_temp.p(12),'b1b00000-0000-4000-8000-000000000001','Not for sale stock','physical','each','not_for_sale',null,null)$$,
  'not-for-sale product created');
reset role;
-- The missing-price valuation case is an intentionally malformed catalogue state. Bypass only the
-- deferred catalogue trigger for this fixture so it cannot fire later in the lifecycle suite.
set local session_replication_role=replica;
set local role authenticated;
select lives_ok($$select public.create_product(pg_temp.p(13),'b1b00000-0000-4000-8000-000000000001','Missing price stock','physical','each','fixed',pg_temp.u('b1b50000',13),100)$$,
  'fixed-price product created for missing-current-price case');
reset role;
set local session_replication_role=origin;

-- ---------------------------------------------------------------------------------------------
-- 10b. Count reconciliation: the decrease is costed from the pre-adjustment position, the
--      increase has no authoritative basis and is unknown; neither is sales COGS.
-- ---------------------------------------------------------------------------------------------
create temporary table counted on commit drop as
  select pg_temp.p(n) product_id,pg_temp.stock(n)+case n when 1 then -1000 when 8 then 2000 else 0 end qty from generate_series(1,9) n
  union all select pg_temp.p(n),0 from generate_series(10,13) n;
create temporary table pre_count on commit drop as
  select x.* from private.cost_position('b1b00000-0000-4000-8000-000000000001',pg_temp.p(1)) x;
grant select on counted to authenticated;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select lives_ok($$select public.begin_shop_closing_v2('b1b20000-0000-4000-8000-000000000001',3)$$,'Owner starts the blind closing count');
select pg_temp.act('b1b10000-0000-4000-8000-000000000002');
create temporary table count_scope(result jsonb);
insert into count_scope select public.list_count_scope('b1b00000-0000-4000-8000-000000000001','b1b20000-0000-4000-8000-000000000001');
select is(public.stock_count_submit(pg_temp.env(80,'stock.count_submit',1,jsonb_build_object('countId',pg_temp.u('b1e00000',1),
  'closingAttemptSeq',((select result->'blindContext' from count_scope)->>'closingAttemptSeq')::integer,
  'blindContext',(select result->'blindContext' from count_scope),'localUnsyncedPhysicalCount',0,
  'lines',(select jsonb_agg(jsonb_build_object('productId',x.value->>'productId','unitCode',x.value->>'unitCode',
      'entryMarker',case when c.qty=0 then 'zero_confirmed' else 'entered' end,'countedQuantityThousandths',trunc(c.qty)::text)
      order by x.value->>'productId')
    from jsonb_array_elements((select result->'products' from count_scope)) x(value) join counted c on c.product_id=(x.value->>'productId')::uuid)),true))->>'code',
  'stock_count_recorded','Worker submits the blind count (P1 one short, P8 two over)');
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(public.stock_reconciliation_decide(pg_temp.env(81,'stock.reconciliation_decide',1,jsonb_build_object('decisionId',pg_temp.u('b1e10000',1),
  'countId',pg_temp.u('b1e00000',1),'lines',jsonb_build_array(
    jsonb_build_object('decisionLineId',pg_temp.u('b1e20000',1),'countLineProductId',pg_temp.p(1),'decision','approve','seenDifferenceThousandths','-1000','reasonCode','count_confirmed'),
    jsonb_build_object('decisionLineId',pg_temp.u('b1e20000',8),'countLineProductId',pg_temp.p(8),'decision','approve','seenDifferenceThousandths','2000','reasonCode','count_confirmed')))))->>'code',
  'reconciliation_decided','Owner approves both count adjustments');
select lives_ok($$select public.resume_shop_trading('b1b20000-0000-4000-8000-000000000001',(select max(seq) from public.shop_session_state_history
  where session_id='b1b20000-0000-4000-8000-000000000001' and to_state='closing'))$$,'Owner resumes trading');
reset role;
select is((select row(e.cost_state,e.quantity_numerator,-e.costed_quantity_numerator,-e.uncosted_quantity_numerator,-e.value_minor_numerator)::text
  from private.inventory_cost_entries e where e.movement_id=pg_temp.mv(81,1)),
  (select row(case when p.issue_uncosted>0 and p.issue_costed>0 then 'PARTIAL' when p.issue_costed>0 then 'KNOWN' else 'UNKNOWN' end,-1000,
    p.issue_costed,p.issue_uncosted,p.issue_value)::text from pre_count c cross join lateral private.cost_plan_issue(c.costed_milli,c.value_subminor,c.uncosted_milli,1000) p),
  'a count decrease is issued from the authoritative pre-adjustment position');
select is(pg_temp.entry(81,8),'(UNKNOWN,2000,0,2000,)','a count increase without an authorised basis is unknown');
select is((select string_agg(distinct m.movement_type,',') from public.inventory_movements m where m.operation_id=pg_temp.op(81)),'count_adjustment',
  'count variances stay count adjustments, never sales COGS');

-- Fractional fixed-price products exercise SQL serialization, retail tie rounding,
-- not-for-sale exclusion, and the missing-current-price exclusion.
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(public.inventory_opening_balance(pg_temp.env(82,'inventory.opening_balance',1,jsonb_build_object(
  'openingId',pg_temp.u('b1b70000',82),'lines',jsonb_build_array(
    jsonb_build_object('lineId',pg_temp.u('b1b80000',10),'productId',pg_temp.p(10),'quantityThousandths','1250'),
    jsonb_build_object('lineId',pg_temp.u('b1b80000',11),'productId',pg_temp.p(11),'quantityThousandths','1250'),
    jsonb_build_object('lineId',pg_temp.u('b1b80000',12),'productId',pg_temp.p(12),'quantityThousandths','1000'),
    jsonb_build_object('lineId',pg_temp.u('b1b80000',13),'productId',pg_temp.p(13),'quantityThousandths','1000')))))->>'code',
  'opening_recorded','fractional and excluded stock posted through the production opening writer');
reset role;
set local session_replication_role=replica;
update public.product_prices set superseded_at=greatest(clock_timestamp(),effective_from)
where product_id=pg_temp.p(13) and superseded_at is null;
set local session_replication_role=origin;

-- ---------------------------------------------------------------------------------------------
-- 11. Bounds, reporting aggregate and commit-time completeness.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.emergency(60,8,1,'99999999999')->>'code','emergency_purchase_recorded','a receipt up to the 17-digit value bound is accepted');
select throws_ok($$select pg_temp.emergency(61,8,1,'1')$$,'22003',null,'a receipt that would push the position past the bound is rejected');
reset role;
select is((select coverage from private.cost_shop_inventory_value('b1b00000-0000-4000-8000-000000000001')),'PARTIAL',
  'the shop inventory value is labelled PARTIAL while unknown quantities remain');
select lives_ok($$set constraints private.inventory_cost_entries_commit_check immediate$$,
  'commit-time completeness holds for every movement of the transaction (including pre-activation history)');
select is((select count(*)::integer from private.cost_unposted_movements('b1b00000-0000-4000-8000-000000000001')),0,'no post-activation movement is uncosted');
select ok((select bool_and(pg_temp.stock(n)=(select x.costed_milli+x.uncosted_milli from private.cost_position('b1b00000-0000-4000-8000-000000000001',pg_temp.p(n)) x))
  from generate_series(1,9) n),'every cost position equals authoritative stock');
select is((select max(c)::integer from (select count(*) c from private.inventory_cost_entries where entry_purpose='inventory_movement' group by shop_id,movement_id) x),1,
  'at most one entry per movement');
select is((select count(*)::integer from private.cost_report_positions('b1b00000-0000-4000-8000-000000000001') p where p.integrity_state<>'PASS'),0,
  'set-based reporting positions reconcile every product against authoritative stock');
select ok((select bool_and(p.stock_milli=p.costed_milli+p.uncosted_milli)
  from private.cost_report_positions('b1b00000-0000-4000-8000-000000000001') p),
  'reporting helper conserves exact milli-unit stock for every product');
create temporary table valuation_expected as
select (select private.cost_round_half_even(sum(p.known_value_subminor),1000000)
    from private.cost_report_positions('b1b00000-0000-4000-8000-000000000001') p where p.stock_milli<>0) known_cost_cents,
  (select sum(p.known_value_subminor) from private.cost_report_positions('b1b00000-0000-4000-8000-000000000001') p
    where p.stock_milli<>0) known_cost_subminor,
  (select sum(p.stock_milli*pp.price_cents)
    from private.cost_report_positions('b1b00000-0000-4000-8000-000000000001') p
    join public.products pr on pr.id=p.product_id
    join public.product_prices pp on pp.product_id=pr.id and pp.shop_id=pr.shop_id and pp.superseded_at is null
    where p.stock_milli>0 and pr.is_active and pr.pricing_mode='fixed') retail_milli_cents,
  (select value_subminor from private.cost_shop_inventory_value('b1b00000-0000-4000-8000-000000000001')) diagnostic_value_subminor;
alter table valuation_expected add column retail_value_cents numeric;
update valuation_expected set retail_value_cents=private.cost_round_half_even(retail_milli_cents,1000);
grant select on valuation_expected to authenticated;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
create temporary table valuation_result as select statement_timestamp() started, public.owner_inventory_valuation_v1('b1b00000-0000-4000-8000-000000000001') value;
select is((select value->>'knownCostValueCents' from valuation_result)::numeric,
  (select known_cost_cents from valuation_expected),
  'Owner reader rounds the exact known-cost aggregate once using HALF_EVEN');
select is((select value->>'retailValueCents' from valuation_result)::numeric,
  (select retail_value_cents from valuation_expected),
  'Owner retail total matches the eligible current-price aggregate');
select is((select value->>'costValuationState' from valuation_result),'PARTIAL',
  'mixed known and unknown stock is never reported as complete');
select is((select value->'rounding'->>'costExactMinusRoundedSubminor' from valuation_result)::numeric,
  (select known_cost_subminor-known_cost_cents*1000000 from valuation_expected),
  'cost residual is exact minus rounded and agrees with the diagnostic');
select ok((select known_cost_cents*1000000+(value->'rounding'->>'costExactMinusRoundedSubminor')::numeric=diagnostic_value_subminor
  from valuation_result cross join valuation_expected),
  'I8 reporting known-cost total reconciles to the unchanged Sprint 1B inventory-value diagnostic');
select is((select value->'rounding'->>'retailExactMinusRoundedMilliCents' from valuation_result)::numeric,
  (select retail_milli_cents-retail_value_cents*1000 from valuation_expected),
  'retail residual is exact minus rounded at the aggregate boundary');
select ok((select exists(select 1 from jsonb_array_elements(value->'costProducts') p where p->>'costCoverage'='COMPLETE')
  and exists(select 1 from jsonb_array_elements(value->'costProducts') p where p->>'costCoverage'='PARTIAL')
  and exists(select 1 from jsonb_array_elements(value->'costProducts') p where p->>'costCoverage'='UNKNOWN')
  from valuation_result),'product rows distinguish complete, partial and unknown stock without mixing units');
select ok((select p->>'knownCostCents' is null from valuation_result v, jsonb_array_elements(v.value->'costProducts') p
  where p->>'costCoverage'='UNKNOWN' limit 1),'unknown-only products do not report known cost as zero');
select ok((select jsonb_typeof(value->'knownCostValueCents')='string'
  and jsonb_typeof(value->'retailValueCents')='string'
  and not exists(select 1 from jsonb_array_elements(value->'costProducts') p
    where jsonb_typeof(p->'stockQuantity')<>'string'
      or (p->'knownCostSubminor'<>'null'::jsonb and jsonb_typeof(p->'knownCostSubminor')<>'string'))
  from valuation_result),'financial totals, quantities and exact known-cost values remain decimal strings');
select is((select p->>'stockQuantity' from valuation_result v,jsonb_array_elements(v.value->'costProducts') p
  where p->>'productId'=pg_temp.p(10)::text),'1.25','fractional quantity serializes without floating-point conversion');
select is((select p->>'unitMaxDecimals' from valuation_result v,jsonb_array_elements(v.value->'costProducts') p
  where p->>'productId'=pg_temp.p(10)::text),'3','product-specific quantity precision is returned with the product');
select is((select p->>'retailValueCents' from valuation_result v,jsonb_array_elements(v.value->'retailProducts') p
  where p->>'productId'=pg_temp.p(10)::text),'2','retail 2.5-cent tie rounds to the even cent');
select is((select p->>'retailValueCents' from valuation_result v,jsonb_array_elements(v.value->'retailProducts') p
  where p->>'productId'=pg_temp.p(11)::text),'8','retail 7.5-cent tie rounds to the next even cent');
reset role;
select is(private.cost_round_half_even(2500000,1000000),2::numeric,
  'cost 2.5-cent tie rounds to the even cent');
select is(private.cost_round_half_even(3500000,1000000),4::numeric,
  'cost 3.5-cent tie rounds to the next even cent');
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is((select value->>'retailValuationState' from valuation_result),'PARTIAL',
  'retail coverage is partial for mutually exclusive not-for-sale and missing-price exclusions');
select is((select value->'retailExclusions'->>'totalExcludedProducts' from valuation_result)::integer,2,
  'overall retail exclusions count each product once');
select is((select value->'retailExclusions'->>'notForSaleProducts' from valuation_result)::integer,1,
  'not-for-sale products have their own retail exclusion count');
select is((select value->'retailExclusions'->>'missingPriceProducts' from valuation_result)::integer,1,
  'missing current prices have their own retail exclusion count');
select ok((select (value->'retailExclusions'->>'totalExcludedProducts')::integer=
  (value->'retailExclusions'->>'negativeStockProducts')::integer+
  (value->'retailExclusions'->>'inactiveProducts')::integer+
  (value->'retailExclusions'->>'notForSaleProducts')::integer+
  (value->'retailExclusions'->>'unsupportedPricingProducts')::integer+
  (value->'retailExclusions'->>'missingPriceProducts')::integer
  and (select count(*) from jsonb_array_elements(value->'retailProducts') p where p->>'retailExclusionReason' is not null)=2
  from valuation_result),'per-reason exclusion counts match product-row exclusion reasons');
select is((select (value->>'asOf')::timestamptz from valuation_result),(select started from valuation_result),
  'all report facts share the RPC statement timestamp and snapshot');
select is((select value->'integrity'->>'unpostedMovements' from valuation_result)::integer,0,
  'reader reconciles the activated shop movement stream in one statement snapshot');
select 'SPRINT1D_SQL_RESULT:'||value::text from valuation_result;
reset role;


-- A stocked inactive item is excluded from retail value and makes that independent
-- valuation PARTIAL. This test-only catalogue mutation is rolled back below.
set local session_replication_role=replica;
update public.products set is_active=false where id=pg_temp.p(1);
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
create temporary table excluded_valuation as select public.owner_inventory_valuation_v1('b1b00000-0000-4000-8000-000000000001') value;
select is((select value->>'retailValuationState' from excluded_valuation),'PARTIAL',
  'inactive stocked products make retail completeness PARTIAL');
select is((select value->'retailExclusions'->>'inactiveProducts' from excluded_valuation)::integer,1,
  'reader reports the inactive stocked product exclusion count');
select is((select p->>'retailExclusionReason' from excluded_valuation v,jsonb_array_elements(v.value->'retailProducts') p
  where p->>'productId'=pg_temp.p(1)::text),'INACTIVE','product-level retail exclusion explains the omitted item');
reset role;
set local session_replication_role=replica;
update public.products set is_active=true where id=pg_temp.p(1);
set local session_replication_role=origin;

-- A negative physical position is a retail exclusion, while unrelated eligible retail stock
-- remains reportable. Increase an existing sale movement in its allowed negative direction.
create temporary table stock_before_negative on commit drop as
select pg_temp.stock(1) stock_milli,
  (select id from public.inventory_movements where shop_id='b1b00000-0000-4000-8000-000000000001'
    and movement_type='sale' and product_id=pg_temp.p(1) order by id limit 1) movement_id;
set local session_replication_role=replica;
update public.inventory_movements set quantity_delta=quantity_delta-(select stock_milli/1000+1 from stock_before_negative)
where id=(select movement_id from stock_before_negative);
set local session_replication_role=origin;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
create temporary table negative_valuation as select public.owner_inventory_valuation_v1('b1b00000-0000-4000-8000-000000000001') value;
reset role;
select is((select value->>'retailValuationState' from negative_valuation),'PARTIAL',
  'negative stock is excluded without presenting the remaining retail value as complete');
select is((select value->'retailExclusions'->>'negativeStockProducts' from negative_valuation)::integer,1,
  'negative-stock product is counted once in retail exclusions');
select is((select p->>'retailExclusionReason' from negative_valuation v,jsonb_array_elements(v.value->'retailProducts') p
  where p->>'productId'=pg_temp.p(1)::text),'NEGATIVE_STOCK','negative-stock product row explains its retail exclusion');
select is((select value->>'retailValueCents' from negative_valuation)::numeric,
  (select private.cost_round_half_even(sum(pos.stock_milli*pp.price_cents),1000)::text
   from private.cost_report_positions('b1b00000-0000-4000-8000-000000000001') pos
   join public.products pr on pr.id=pos.product_id join public.product_prices pp on pp.product_id=pr.id
   where pos.stock_milli>0 and pr.is_active and pr.pricing_mode='fixed' and pp.superseded_at is null)::numeric,
  'negative stock does not invalidate the exact retail value of unrelated eligible products');
select ok((select (value->'retailExclusions'->>'totalExcludedProducts')::integer=
  (value->'retailExclusions'->>'negativeStockProducts')::integer+
  (value->'retailExclusions'->>'inactiveProducts')::integer+
  (value->'retailExclusions'->>'notForSaleProducts')::integer+
  (value->'retailExclusions'->>'unsupportedPricingProducts')::integer+
  (value->'retailExclusions'->>'missingPriceProducts')::integer and
  (select count(*) from jsonb_array_elements(value->'retailProducts') p where p->>'retailExclusionReason' is not null)=3
  from negative_valuation),'negative, not-for-sale and missing-price counts match distinct product-row reasons');
reset role;
set local session_replication_role=replica;
update public.inventory_movements set quantity_delta=quantity_delta+(select stock_milli/1000+1 from stock_before_negative)
where id=(select movement_id from stock_before_negative);
set local session_replication_role=origin;

-- Atomicity: a rolled-back writer leaves neither movement nor cost rows.
savepoint atomic;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.sale(70,1,1)->>'code','sale_recorded','sale inside a savepoint');
reset role;
select is((select count(*)::integer from private.inventory_cost_entries where operation_id=pg_temp.op(70)),2,'entry and snapshot exist before rollback');
rollback to savepoint atomic;
select is((select count(*)::integer from private.inventory_cost_entries where operation_id=pg_temp.op(70))
  +(select count(*)::integer from public.inventory_movements where operation_id=pg_temp.op(70)),0,'rollback removes movement, entry and snapshot together');

-- A movement that escapes capture cannot commit. (ALTER TABLE needs no pending trigger events, so
-- every deferred check of the transaction so far is fired first; they all pass.)
set constraints all immediate;
set constraints all deferred;
savepoint escape;
alter table public.inventory_movements disable trigger inventory_movements_cost_capture;
select ok(exists(select 1 from private.cost_activation_preflight('b1b00000-0000-4000-8000-000000000002','luna.wac.bounded.v1','[]') where code='CAPTURE_TRIGGER_MISSING'),
  'a disabled capture trigger blocks activation of any further shop');
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select throws_ok($$select pg_temp.sale(71,1,1)$$,'CA003',null,'an uncosted movement of an activated shop fails the per-row verification');
reset role;
-- With verification disabled as well, the escaped movement is caught at commit: the next posting of
-- the product queues the deferred invariant check, and its position no longer equals stock.
alter table public.inventory_movements disable trigger inventory_movements_cost_verify;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.sale(73,1,1)->>'code','sale_recorded','a sale escapes capture while both triggers are disabled');
reset role;
set constraints all immediate;
set constraints all deferred;
alter table public.inventory_movements enable trigger inventory_movements_cost_capture;
alter table public.inventory_movements enable trigger inventory_movements_cost_verify;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select is(pg_temp.sale(74,1,1)->>'code','sale_recorded','the next sale of the product is costed');
reset role;
select throws_ok($$set constraints private.inventory_cost_entries_commit_check immediate$$,'CA003',null,
  'the commit-time invariant rejects a position that diverges from authoritative stock');
rollback to savepoint escape;
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- 12. Privacy: Owner-only reads; nothing for Worker, other Owner, anon or service_role.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
select ok((select count(*) from private.inventory_cost_entries)>0 and (select count(*) from private.sale_cost_snapshot_sources)>0
  and (select count(*) from private.sale_amendment_cost_snapshots)>0 and (select count(*) from private.inventory_costing_opening_declarations)>0
  and (select count(*) from private.inventory_cost_conversion_losses)>0 and (select count(*) from private.inventory_cost_rounding_residuals)>0
  and (select count(*) from private.inventory_costing_activation_provenance)>0,
  'Owner reads every own-shop cost relation');
select throws_ok($$select count(*) from private.inventory_costing_release_approvals$$,'42501',null,'release approvals are not readable');
select throws_ok($$select count(*) from private.inventory_cost_registered_writers$$,'42501',null,'the writer registry is not readable');
select throws_ok($$select private.cost_post_movement(pg_temp.mv(13,1))$$,'42501',null,'authenticated cannot execute the posting function');
select throws_ok($$select * from private.cost_position('b1b00000-0000-4000-8000-000000000001',pg_temp.p(1))$$,'42501',null,'authenticated cannot read positions directly');
select throws_ok($$delete from private.inventory_cost_entries$$,'42501',null,'authenticated cannot delete cost entries');
select pg_temp.act('b1b10000-0000-4000-8000-000000000002');
select is((select count(*)::integer from private.inventory_cost_entries)+(select count(*)::integer from private.sale_cost_snapshot_sources)
  +(select count(*)::integer from private.sale_amendment_cost_snapshots)+(select count(*)::integer from private.inventory_costing_opening_declarations)
  +(select count(*)::integer from private.inventory_cost_conversion_losses)+(select count(*)::integer from private.inventory_cost_rounding_residuals)
  +(select count(*)::integer from private.inventory_costing_activations)+(select count(*)::integer from private.inventory_costing_activation_provenance),0,
  'Worker reads no cost row');
select ok((pg_temp.sale(72,1,1,true))::text !~* '(cost|subminor|value_minor|wac)','a Worker sale result carries no cost information');
select pg_temp.act('b1b10000-0000-4000-8000-000000000003');
select is((select count(*)::integer from private.inventory_cost_entries)+(select count(*)::integer from private.sale_amendment_cost_snapshots)
  +(select count(*)::integer from private.inventory_costing_opening_declarations),0,'another shop''s Owner reads no cost row');
reset role;
set local role anon;
select throws_ok($$select count(*) from private.sale_cost_snapshot_sources$$,'42501',null,'anon cannot read cost snapshots');
reset role;
set local role service_role;
select throws_ok($$select count(*) from private.sale_amendment_cost_snapshots$$,'42501',null,'service_role cannot read amendment snapshots');
select throws_ok($$select private.cost_activate_shop('b1b00000-0000-4000-8000-000000000002',pg_temp.op(1),'luna.wac.bounded.v1','[]')$$,'42501',null,
  'service_role cannot execute the activation');
reset role;

-- Immutability of every new cost record.
select throws_ok($$update private.sale_amendment_cost_snapshots set value_subminor=0$$,'23514',null,'amendment snapshots are immutable');
select throws_ok($$delete from private.sale_cost_snapshot_sources$$,'23514',null,'snapshot sources are immutable');
select throws_ok($$update private.inventory_costing_opening_declarations set value_subminor=0$$,'23514',null,'opening declarations are immutable');
select throws_ok($$delete from private.inventory_costing_activation_provenance$$,'23514',null,'activation provenance is immutable');
select throws_ok($$truncate private.inventory_cost_rounding_residuals$$,'23514',null,'residuals cannot be truncated');

-- A valid physical ledger edit that bypasses normal writer protections proves the reader fails closed.
set local session_replication_role = replica;
update public.inventory_movements set quantity_delta=quantity_delta+1
where id=(select id from public.inventory_movements where shop_id='b1b00000-0000-4000-8000-000000000001'
  and movement_type='opening_balance' and product_id=pg_temp.p(1) limit 1);
set local session_replication_role = origin;
set local role authenticated;
select pg_temp.act('b1b10000-0000-4000-8000-000000000001');
create temporary table corrupt_valuation as select public.owner_inventory_valuation_v1('b1b00000-0000-4000-8000-000000000001') value;
select is((select value->>'costValuationState' from corrupt_valuation),'INTEGRITY_ERROR',
  'a product-level quantity reconciliation failure suppresses the shop cost total');
select is((select value->>'knownCostValueCents' from corrupt_valuation),null,
  'cost integrity failure never returns a partial or falsely complete total');
select ok((select value->>'retailValuationState' in ('COMPLETE','PARTIAL') from corrupt_valuation),
  'valid retail source remains available when independent cost integrity fails');
select ok((select exists(select 1 from jsonb_array_elements(value->'costProducts') p
  where p->>'productId'=pg_temp.p(1)::text and p->>'integrityState'='INTEGRITY_ERROR') from corrupt_valuation),
  'the affected product is identified with safe integrity metadata');
select ok((select exists(select 1 from jsonb_array_elements(value->'costProducts') p
  where p->>'productId'=pg_temp.p(1)::text and p->>'costCoverage'='INTEGRITY_ERROR'
    and p->'knownCostCents'='null'::jsonb and p->'averageKnownCostCents'='null'::jsonb) from corrupt_valuation),
  'affected product coverage and invalid product cost values are suppressed on integrity failure');
select is((select value->'costCoverage'->>'completeProducts' from corrupt_valuation)::integer+
  (select value->'costCoverage'->>'partialProducts' from corrupt_valuation)::integer+
  (select value->'costCoverage'->>'unknownProducts' from corrupt_valuation)::integer,0,
  'shop coverage counts do not claim COMPLETE, PARTIAL or UNKNOWN during integrity failure');
reset role;

select * from finish();
rollback;
