begin;
select no_plan();

select is((select count(*)::integer from private.inventory_costing_shop_release_authorizations),0,
  'Sprint 1C issues no per-shop release approvals during migration');
select is((select count(*)::integer from private.inventory_costing_shop_release_consumptions),0,
  'no authorization consumption is fabricated');
select is((select count(*)::integer from private.inventory_costing_checkpoint_attestations),0,
  'no Owner checkpoint is fabricated');
select is((select count(*)::integer from private.inventory_costing_declaration_revisions),0,
  'no opening declarations are fabricated');
select is((select count(*)::integer from private.inventory_costing_activations),0,
  'no shop is activated during migration');
select is((select count(*)::integer from private.inventory_costing_release_approvals),0,
  'global release approval remains empty');
select ok(not exists(select 1 from pg_index i where i.indexrelid='private.inventory_costing_shop_release_authorizations_shop_contract_idx'::regclass and i.indisunique),
  'expired shop approvals do not prevent a newly approved authorization');

select ok(not has_table_privilege('anon','private.inventory_costing_shop_release_authorizations','INSERT'),
  'anon cannot issue shop release approval');
select ok(not has_table_privilege('authenticated','private.inventory_costing_shop_release_authorizations','INSERT'),
  'Owner and Worker application roles cannot issue shop release approval');
select ok(not has_table_privilege('service_role','private.inventory_costing_shop_release_authorizations','INSERT'),
  'service_role cannot issue shop release approval');
select ok(not has_function_privilege('authenticated','private.issue_inventory_costing_shop_authorization(uuid,text,text,text,timestamp with time zone,timestamp with time zone)','EXECUTE'),
  'application roles cannot call the privileged authorization issuer');
select ok((select pg_get_functiondef('private.issue_inventory_costing_shop_authorization(uuid,text,text,text,timestamp with time zone,timestamp with time zone)'::regprocedure) ilike '%session_user <> ''postgres''%'),
  'shop authorization issuance requires a trusted direct maintenance session');
select ok(has_function_privilege('authenticated','public.inventory_costing_activate(jsonb)','EXECUTE'),
  'authenticated Owner can submit activation through the operation kernel');
select ok(has_function_privilege('authenticated','public.inventory_costing_status_v1(uuid)','EXECUTE'),
  'Owner can read the shop-scoped costing status procedure');
select ok(has_function_privilege('authenticated','public.inventory_costing_declaration_save_v1(jsonb)','EXECUTE'),
  'Owner can append a declaration through the operation kernel');
select ok(has_function_privilege('authenticated','public.inventory_costing_checkpoint_attest(jsonb)','EXECUTE'),
  'Owner can submit a checkpoint attestation through the operation kernel');
select ok(exists(select 1 from pg_index where indrelid='public.shop_sessions'::regclass and indisunique
    and pg_get_expr(indpred,indrelid) ilike '%state <> ''closed''%'),
  'the session guard allows at most one non-closed session per shop');

select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='private.inventory_costing_declaration_revisions'::regclass),
  'declaration revision reads are protected by forced row security');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='private.inventory_costing_shop_release_authorizations'::regclass),
  'shop release approvals are protected by forced row security');
select ok((select pg_get_viewdef('public.purchase_line_cost_view'::regclass,true) ilike '%left join purchase_line_costs%'),
  'Owner purchase history includes unknown-cost lines without inventing a value');
select ok((select pg_get_functiondef('public.create_sale(jsonb)'::regprocedure) ilike '%insufficient_stock%'),
  'sale writer returns a committed terminal insufficient-stock rejection');
select ok((select pg_get_functiondef('public.inventory_write_off(jsonb)'::regprocedure) ilike '%insufficient_stock%'),
  'write-off writer returns a committed terminal insufficient-stock rejection');
select ok((select pg_get_functiondef('public.inventory_convert(jsonb)'::regprocedure) ilike '%insufficient_stock%'),
  'conversion writer returns a committed terminal insufficient-stock rejection');
select ok((select pg_get_functiondef('public.correct_sale(jsonb)'::regprocedure) ilike '%insufficient_stock%'),
  'sale correction writer returns a committed terminal insufficient-stock rejection');
select ok((select pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure) ilike '%for update%'
    and pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure) ilike '%pg_advisory_xact_lock%'
    and pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure) ilike '%inventory_costing_shop_release_consumptions%'),
  'activation locks stock and the costing gate, then consumes per-shop authority transactionally');
select ok(position('shop_sessions s where s.id=op.shop_session_id' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))
    < position('public.products p where p.shop_id=p_shop_id order by p.id for update' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))
    and position('public.products p where p.shop_id=p_shop_id order by p.id for update' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))
    < position('pg_advisory_xact_lock(private.cost_gate_key(p_shop_id))' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure)),
  'activation lock order is active session, sorted stock rows, then costing gate');
select ok((select pg_get_functiondef('private.issue_inventory_costing_shop_authorization(uuid,text,text,text,timestamp with time zone,timestamp with time zone)'::regprocedure)
    ilike '%v_issued_at timestamptz := clock_timestamp()%' and pg_get_functiondef('private.issue_inventory_costing_shop_authorization(uuid,text,text,text,timestamp with time zone,timestamp with time zone)'::regprocedure)
    ilike '%v_expiry > v_issued_at + interval ''7 days''%'),
  'release issuance and seven-day maximum expiry are derived from the database clock');
select ok((select pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure)
    ilike '%a.authorized_at<=clock_timestamp()%'),
  'activation excludes future-dated shop release authority');
select ok((select not exists(select 1 from pg_constraint where conrelid='private.inventory_costing_checkpoint_attestations'::regclass and contype='p'
    and pg_get_constraintdef(oid) ilike '%shop_session_id%') and exists(select 1 from pg_constraint
    where conrelid='private.inventory_costing_checkpoint_attestations'::regclass and contype='u'
      and pg_get_constraintdef(oid) ilike '%operation_id%')),
  'checkpoint refreshes are append-only and operation-linked within a session');
select ok((select pg_get_functiondef('public.purchase_record(jsonb)'::regprocedure) ilike '%lineCostCents%'
    and pg_get_functiondef('public.purchase_record(jsonb)'::regprocedure) ilike '%null%'),
  'purchase recording accepts an explicitly unknown cost basis');
select ok((select pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure) ilike '%sessionConflict%'
    and pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure) ilike '%reconciliationPending%'),
  'Owner preflight reports operational session and stock-reconciliation blockers');
select ok((select pg_get_functiondef('public.inventory_costing_activate(jsonb)'::regprocedure) ilike '%finish_operation(shop,oid,''rejected'',refusal,jsonb_build_object(''entity_refs'',product_refs))%'
    and pg_get_functiondef('public.inventory_costing_activate(jsonb)'::regprocedure) not ilike '%jsonb_build_object(''refusalCode''%'),
  'activation refusals use the operation kernel result-code contract');
select ok((select pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure) ilike '%select o.result_code into last_refusal%'),
  'Owner status reads the bounded refusal reason from the immutable operation result');
select ok(position('stock_counts c join public.stock_count_lines' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0
    and position('inventory_costing_checkpoint_attestations' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))=0,
  'activation checks pending reconciliation and no longer consults the device attestation (CEO decision 2026-11-20)');

-- Authenticated behavioral contract coverage. Setup rows are disposable test identities; all costing
-- operations below use the public RPCs under the authenticated database role.
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data) values
 ('47410000-0000-4000-8000-000000000001','authenticated','authenticated','s1c-owner@example.test','',now(),'{}','{}'),
 ('47410000-0000-4000-8000-000000000002','authenticated','authenticated','s1c-worker@example.test','',now(),'{}','{}'),
 ('47410000-0000-4000-8000-000000000003','authenticated','authenticated','s1c-other-owner@example.test','',now(),'{}','{}'),
 ('47410000-0000-4000-8000-000000000004','authenticated','authenticated','s1c-other-worker@example.test','',now(),'{}','{}');
insert into public.shops(id,name) values
 ('47400000-0000-4000-8000-000000000001','S1C behavior shop'),('47400000-0000-4000-8000-000000000002','S1C other shop');
insert into public.shop_memberships(shop_id,user_id,role) values
 ('47400000-0000-4000-8000-000000000001','47410000-0000-4000-8000-000000000001','owner'),
 ('47400000-0000-4000-8000-000000000001','47410000-0000-4000-8000-000000000002','worker'),
 ('47400000-0000-4000-8000-000000000002','47410000-0000-4000-8000-000000000003','owner'),
 ('47400000-0000-4000-8000-000000000002','47410000-0000-4000-8000-000000000004','worker');
insert into public.devices(shop_id,id,first_seen_by) values
 ('47400000-0000-4000-8000-000000000001','47430000-0000-4000-8000-000000000001','47410000-0000-4000-8000-000000000001'),
 ('47400000-0000-4000-8000-000000000001','47430000-0000-4000-8000-000000000002','47410000-0000-4000-8000-000000000002'),
 ('47400000-0000-4000-8000-000000000002','47430000-0000-4000-8000-000000000003','47410000-0000-4000-8000-000000000003'),
 ('47400000-0000-4000-8000-000000000002','47430000-0000-4000-8000-000000000004','47410000-0000-4000-8000-000000000004');
create function pg_temp.s1c_act(actor uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub',actor::text,true);
  select set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','aud','authenticated')::text,true);
$$;
create function pg_temp.s1c_env(n integer, actor uuid, device uuid, session_id uuid, op_type text, payload jsonb,
  version integer default 1, target_shop uuid default '47400000-0000-4000-8000-000000000001')
returns jsonb language sql stable as $$
  select jsonb_build_object('envelopeVersion',1,'operationId',('474c0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
    'operationType',op_type,'payloadVersion',version,'shopId',target_shop,
    'actorId',actor,'deviceId',device,'localSequence',n,'shopSessionId',session_id,
    'clientCreatedAt','2026-10-30T10:00:00+02:00','timezone','Africa/Johannesburg','dependencyIds','[]'::jsonb,
    'payload',payload,'actorMembershipId',(select m.id from public.shop_memberships m
      where m.shop_id=target_shop and m.user_id=actor));
$$;
set local role authenticated;
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000001');
select lives_ok($$select public.open_shop_session('47420000-0000-4000-8000-000000000001','47400000-0000-4000-8000-000000000001')$$,
  'Owner starts prior trading session through the public session RPC');
select lives_ok($$select public.activate_shop_session('47420000-0000-4000-8000-000000000001')$$,'prior session activates');
select lives_ok($$select public.begin_shop_closing('47420000-0000-4000-8000-000000000001')$$,'prior session begins closing');
select lives_ok($$select public.close_shop_session('47420000-0000-4000-8000-000000000001')$$,'prior session closes');
select lives_ok($$select public.open_shop_session('47420000-0000-4000-8000-000000000002','47400000-0000-4000-8000-000000000001')$$,
  'Owner opens fresh activation session');
select lives_ok($$select public.activate_shop_session('47420000-0000-4000-8000-000000000002')$$,'fresh session activates');
select lives_ok($$select public.create_product('47440000-0000-4000-8000-000000000001','47400000-0000-4000-8000-000000000001',
  'S1C declared stock','physical','each','fixed','47450000-0000-4000-8000-000000000001',1000)$$,'physical test product is created');
select is(public.inventory_opening_balance(pg_temp.s1c_env(1,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.opening_balance',
  jsonb_build_object('openingId','47460000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','47470000-0000-4000-8000-000000000001','productId','47440000-0000-4000-8000-000000000001','quantityThousandths','3000')))))->>'code',
  'opening_recorded','opening stock is recorded through the public inventory RPC');
select is(public.inventory_costing_declaration_save_v1(pg_temp.s1c_env(2,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.costing.declaration_save',
  jsonb_build_object('productId','47440000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000',
    'basis','known','valueMinor','600','evidence','Verified opening receipt record','expectedRevisionId',null)))->>'code',
  'declaration_saved','Owner appends an opening declaration via the authenticated public RPC');
select is(public.inventory_costing_checkpoint_attest(pg_temp.s1c_env(3,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked known devices and resolved all visible pending work')))->>'code',
  'checkpoint_attested','Owner records the operational checkpoint via the authenticated public RPC');
select is(public.inventory_costing_checkpoint_attest(pg_temp.s1c_env(4,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',999,'evidence','Owner rechecked devices in the same active session')))->>'code',
  'checkpoint_attested','Owner can attest 999 known devices');
select is(public.inventory_costing_checkpoint_attest(pg_temp.s1c_env(54,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1000,'evidence','Owner rechecked up to 1000 known devices')))->>'code',
  'checkpoint_attested','Owner can attest the maximum of 1000 known devices');
select is(public.inventory_costing_checkpoint_attest(pg_temp.s1c_env(55,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1001,'evidence','Owner count exceeds the supported limit')))->>'code',
  'invalid_payload','Owner cannot attest more than 1000 devices');
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000002');
select is(public.inventory_costing_declaration_save_v1(pg_temp.s1c_env(5,'47410000-0000-4000-8000-000000000002',
  '47430000-0000-4000-8000-000000000002','47420000-0000-4000-8000-000000000002','inventory.costing.declaration_save',
  jsonb_build_object('productId','47440000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000',
    'basis','unknown','evidence','worker must not declare cost','expectedRevisionId',null)))->>'state','rejected',
  'Worker cannot save an opening-cost declaration');
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000003');
select throws_ok($$select public.inventory_costing_declaration_save_v1(pg_temp.s1c_env(11,
  '47410000-0000-4000-8000-000000000003','47430000-0000-4000-8000-000000000003',
  '47420000-0000-4000-8000-000000000002','inventory.costing.declaration_save',
  jsonb_build_object('productId','47440000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000',
    'basis','unknown','evidence','cross-shop attempt','expectedRevisionId',null)) - 'actorMembershipId')$$,
  '42501',null,'an Owner of another shop cannot append a declaration to this shop');
reset role;
select is((select count(*)::integer from private.inventory_costing_checkpoint_attestations where shop_id='47400000-0000-4000-8000-000000000001'
  and shop_session_id='47420000-0000-4000-8000-000000000002'),3,'checkpoint history contains all valid same-session immutable attestations');
select is((select count(*)::integer from private.inventory_costing_declaration_revisions where shop_id='47400000-0000-4000-8000-000000000001'),1,
  'Worker denial creates no cost declaration value');
insert into private.inventory_costing_release_approvals(calculation_contract_version,approval_reference,approved_by)
  values('luna.wac.bounded.v1','TEST ONLY suite 474','pgTAP suite 474');
select private.issue_inventory_costing_shop_authorization('47400000-0000-4000-8000-000000000001','luna.wac.bounded.v1',
  'TEST ONLY suite 474 shop approval','pgTAP suite 474');
set local role authenticated;
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000001');
select is(public.inventory_write_off(pg_temp.s1c_env(6,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.write_off',
  jsonb_build_object('writeOffId','47480000-0000-4000-8000-000000000001','lines',jsonb_build_array(jsonb_build_object(
    'lineId','47490000-0000-4000-8000-000000000001','productId','47440000-0000-4000-8000-000000000001',
    'quantityThousandths','1000','reasonCode','damaged')))))->>'code','write_off_recorded',
  'stock changes after declaration through the authenticated inventory writer');
reset role;
select is((select declared_quantity_milli::text from private.inventory_costing_declaration_revisions
  where shop_id='47400000-0000-4000-8000-000000000001' and product_id='47440000-0000-4000-8000-000000000001'
  order by revision_number desc limit 1),'3000','saved declaration remains at its attested quantity after stock changes');
set local role authenticated;
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000001');
select is(public.inventory_costing_activate(pg_temp.s1c_env(7,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','47440000-0000-4000-8000-000000000001','expectedQuantityThousandths','3000','basis','known','valueMinor','600',
    'evidence','Verified opening receipt record')))))->>'code','declaration_quantity_mismatch',
  'activation refuses a declaration whose quantity became stale');
select ok(not exists(select 1 from private.inventory_costing_activations where shop_id='47400000-0000-4000-8000-000000000001'),
  'stale declaration refusal leaves activation absent');
reset role;
create temporary table latest_s1c_revision on commit drop as
  select revision_id from private.inventory_costing_declaration_revisions where shop_id='47400000-0000-4000-8000-000000000001'
    and product_id='47440000-0000-4000-8000-000000000001' order by revision_number desc limit 1;
grant select on latest_s1c_revision to authenticated;
set local role authenticated;
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000001');
select is(public.inventory_costing_declaration_save_v1(pg_temp.s1c_env(8,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.costing.declaration_save',
  jsonb_build_object('productId','47440000-0000-4000-8000-000000000001','expectedQuantityThousandths','2000',
    'basis','known','valueMinor','400','evidence','Owner refreshed value for current quantity','expectedRevisionId',
    (select revision_id::text from latest_s1c_revision))))->>'code','declaration_saved',
  'Owner revises the declaration against the current stock quantity');
select is(public.inventory_costing_activate(pg_temp.s1c_env(9,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations',jsonb_build_array(jsonb_build_object(
    'productId','47440000-0000-4000-8000-000000000001','expectedQuantityThousandths','2000','basis','known','valueMinor','400',
    'evidence','Owner refreshed value for current quantity')))))->>'code','costing_activated',
  'public authenticated activation succeeds after declarations, fresh checkpoint and shop approval');
select is(public.inventory_costing_activate(pg_temp.s1c_env(10,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000001','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb)))->>'code','session_not_active',
  'activation tied to a closed session is refused');
reset role;
select is((select row(a.activated_by,a.shop_session_id,a.operation_id)::text from private.inventory_costing_activations a
  where a.shop_id='47400000-0000-4000-8000-000000000001'),
  row('47410000-0000-4000-8000-000000000001'::uuid,'47420000-0000-4000-8000-000000000002'::uuid,
    '474c0000-0000-4000-8000-000000000009'::uuid)::text,
  'successful activation records the authenticated Owner, session and operation provenance');

set local role authenticated;
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000001');
select is(public.create_sale(pg_temp.s1c_env(17,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','sale.create',
  jsonb_build_object('saleId','474a0000-0000-4000-8000-000000000002','payments',jsonb_build_array(jsonb_build_object(
    'paymentId','474b0000-0000-4000-8000-000000000002','method','cash','amountCents','1000')),'lines',jsonb_build_array(jsonb_build_object(
    'lineId','474b1000-0000-4000-8000-000000000002','productId','47440000-0000-4000-8000-000000000001','pricingMode','fixed',
    'quantityThousandths','1000','priceId','47450000-0000-4000-8000-000000000001','expectedLineTotalCents','1000'))),2)
  || jsonb_build_object('dependencyIds',jsonb_build_array('474f0000-0000-4000-8000-000000000001')))->>'state',
  'awaiting_dependencies','unresolved dependency leaves a relevant online operation pending');
select is(public.inventory_costing_activate(pg_temp.s1c_env(18,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb)))->>'code','pending_operation',
  'preflight refuses activation while the server has a pending relevant operation');
reset role;

set local role authenticated;
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000001');
select lives_ok($$select public.create_product('47440000-0000-4000-8000-000000000002','47400000-0000-4000-8000-000000000001',
  'S1C empty conversion output','physical','each','fixed','47450000-0000-4000-8000-000000000002',1000)$$,
  'second physical product is created for the conversion stock guard');
create temporary table writeoff_reject(result jsonb) on commit drop;
insert into writeoff_reject select public.inventory_write_off(pg_temp.s1c_env(12,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.write_off',
  jsonb_build_object('writeOffId','47480000-0000-4000-8000-000000000002','lines',jsonb_build_array(jsonb_build_object(
    'lineId','47490000-0000-4000-8000-000000000002','productId','47440000-0000-4000-8000-000000000001',
    'quantityThousandths','3000','reasonCode','damaged')))));
select is((select result->>'code' from writeoff_reject),'insufficient_stock','an excessive write-off is terminally rejected by the authenticated writer');
select is((select (result->>'replayed')::boolean from writeoff_reject),false,'first write-off refusal is committed, not a transport error');
select is((public.inventory_write_off(pg_temp.s1c_env(12,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.write_off',
  jsonb_build_object('writeOffId','47480000-0000-4000-8000-000000000002','lines',jsonb_build_array(jsonb_build_object(
    'lineId','47490000-0000-4000-8000-000000000002','productId','47440000-0000-4000-8000-000000000001',
    'quantityThousandths','3000','reasonCode','damaged')))))->>'replayed')::boolean,true,'write-off refusal replays idempotently');
select is((select count(*)::integer from public.inventory_movements where operation_id='474c0000-0000-4000-8000-000000000012'),0,
  'rejected write-off creates no inventory movement');
select is(public.inventory_opening_balance(pg_temp.s1c_env(16,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.opening_balance',
  jsonb_build_object('openingId','47460000-0000-4000-8000-000000000002','lines',jsonb_build_array(jsonb_build_object(
    'lineId','47470000-0000-4000-8000-000000000002','productId','47440000-0000-4000-8000-000000000002','quantityThousandths','1000')))))->>'code',
  'opening_recorded','conversion output product is initialized through the inventory writer');
select is(public.inventory_convert(pg_temp.s1c_env(13,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','inventory.convert',
  jsonb_build_object('conversionId','474d0000-0000-4000-8000-000000000001','inputs',jsonb_build_array(jsonb_build_object(
    'lineId','474e0000-0000-4000-8000-000000000001','productId','47440000-0000-4000-8000-000000000001',
    'quantityThousandths','3000','declaredLossThousandths','0')),
    'outputs',jsonb_build_array(jsonb_build_object('lineId','474e0000-0000-4000-8000-000000000002',
      'productId','47440000-0000-4000-8000-000000000002','quantityThousandths','1000')))))->>'code','insufficient_stock',
  'conversion exceeding its input stock is terminally rejected');
select is((select count(*)::integer from public.inventory_movements where operation_id='474c0000-0000-4000-8000-000000000013'),0,
  'rejected conversion rolls back both input and output movement');
select lives_ok($$select public.set_product_price('47450000-0000-4000-8000-000000000003','47440000-0000-4000-8000-000000000001',3)$$,
  'Owner sets a small original sale price for correction value conservation');
select is(public.create_sale(pg_temp.s1c_env(14,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','sale.create',
  jsonb_build_object('saleId','474a0000-0000-4000-8000-000000000001','payments',jsonb_build_array(jsonb_build_object(
    'paymentId','474b0000-0000-4000-8000-000000000001','method','cash','amountCents','3')),'lines',jsonb_build_array(jsonb_build_object(
    'lineId','474b1000-0000-4000-8000-000000000001','productId','47440000-0000-4000-8000-000000000001','pricingMode','fixed',
    'quantityThousandths','1000','priceId','47450000-0000-4000-8000-000000000003','expectedLineTotalCents','3'))),2))->>'code',
  'sale_recorded','a sale supplies the correction stock-backout test');
select lives_ok($$select public.set_product_price('47450000-0000-4000-8000-000000000004','47440000-0000-4000-8000-000000000001',1)$$,
  'Owner sets a lower current price whose three-unit replacement conserves the original total');
select is(public.correct_sale(pg_temp.s1c_env(15,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','sale.correct',
  jsonb_build_object('saleId','474a0000-0000-4000-8000-000000000001','expectedRevision',0,'lineCorrections',jsonb_build_array(
    jsonb_build_object('sourceType','sale_line','sourceLineId','474b1000-0000-4000-8000-000000000001','reverseQuantityThousandths','1000',
      'replacement',jsonb_build_object('productId','47440000-0000-4000-8000-000000000001','quantityThousandths','3000',
        'pricingMode','fixed','priceId','47450000-0000-4000-8000-000000000004'))),
    'effectiveTenderCents',jsonb_build_object('cash','3','card','0','credit','0'),'stockEffectAck','none')))->>'code',
  'insufficient_stock','sale correction replacement exceeding available stock is terminally rejected');
select is((public.correct_sale(pg_temp.s1c_env(15,'47410000-0000-4000-8000-000000000001',
  '47430000-0000-4000-8000-000000000001','47420000-0000-4000-8000-000000000002','sale.correct',
  jsonb_build_object('saleId','474a0000-0000-4000-8000-000000000001','expectedRevision',0,'lineCorrections',jsonb_build_array(
    jsonb_build_object('sourceType','sale_line','sourceLineId','474b1000-0000-4000-8000-000000000001','reverseQuantityThousandths','1000',
      'replacement',jsonb_build_object('productId','47440000-0000-4000-8000-000000000001','quantityThousandths','3000',
        'pricingMode','fixed','priceId','47450000-0000-4000-8000-000000000004'))),
    'effectiveTenderCents',jsonb_build_object('cash','3','card','0','credit','0'),'stockEffectAck','none')))->>'replayed')::boolean,true,
  'replaying the CS001 correction refusal returns the same terminal result without retrying financial writes');
reset role;
select is((select count(*)::integer from public.sale_amendments where shop_id='47400000-0000-4000-8000-000000000001'
  and operation_id='474c0000-0000-4000-8000-000000000015')
  +(select count(*)::integer from public.inventory_movements where operation_id='474c0000-0000-4000-8000-000000000015')
  +(select count(*)::integer from public.cash_movements where operation_id='474c0000-0000-4000-8000-000000000015'),0,
  'correction stock refusal rolls back amendment, inventory and cash effects');
select is((select state||':'||result_code from public.operations
  where shop_id='47400000-0000-4000-8000-000000000001' and operation_id='474c0000-0000-4000-8000-000000000015'),
  'rejected:insufficient_stock','CS001 operation retains the terminal rejection code and final state');
select is((select count(*)::integer from public.sale_amendment_lines l join public.sale_amendments a
  on a.shop_id=l.shop_id and a.id=l.amendment_id
  where a.shop_id='47400000-0000-4000-8000-000000000001' and a.operation_id='474c0000-0000-4000-8000-000000000015'),0,
  'CS001 rejection creates no amendment correction lines');
select is((select count(*)::integer from public.sale_amendment_tenders t join public.sale_amendments a
  on a.shop_id=t.shop_id and a.id=t.amendment_id
  where a.shop_id='47400000-0000-4000-8000-000000000001' and a.operation_id='474c0000-0000-4000-8000-000000000015'),0,
  'CS001 rejection creates no amendment tender rows');
select is((select count(*)::integer from public.sale_amendment_inventory_overlap_claims c join public.sale_amendments a
  on a.shop_id=c.shop_id and a.id=c.amendment_id
  where a.shop_id='47400000-0000-4000-8000-000000000001' and a.operation_id='474c0000-0000-4000-8000-000000000015'),0,
  'CS001 rejection creates no inventory overlap claims');

set local role authenticated;
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000003');
select lives_ok($$select public.open_shop_session('47420000-0000-4000-8000-000000000011','47400000-0000-4000-8000-000000000002')$$,
  'other Owner opens a prior session for checkpoint expiry behavior');
select lives_ok($$select public.activate_shop_session('47420000-0000-4000-8000-000000000011')$$,'other shop prior session activates');
select lives_ok($$select public.begin_shop_closing('47420000-0000-4000-8000-000000000011')$$,'other shop prior session enters closing');
select lives_ok($$select public.close_shop_session('47420000-0000-4000-8000-000000000011')$$,'other shop prior session closes');
select lives_ok($$select public.open_shop_session('47420000-0000-4000-8000-000000000012','47400000-0000-4000-8000-000000000002')$$,
  'other Owner opens a current activation session');
select lives_ok($$select public.activate_shop_session('47420000-0000-4000-8000-000000000012')$$,'other shop activation session is active');
select throws_ok($$select public.open_shop_session('47420000-0000-4000-8000-000000000013','47400000-0000-4000-8000-000000000002')$$,
  'P0001','session_already_open','session guard refuses a second non-closed session');
select is(public.inventory_costing_checkpoint_attest(pg_temp.s1c_env(20,'47410000-0000-4000-8000-000000000003',
  '47430000-0000-4000-8000-000000000003','47420000-0000-4000-8000-000000000012','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',0,'evidence','deliberately invalid test fixture'),1,
  '47400000-0000-4000-8000-000000000002'))->>'code','invalid_payload',
  'test fixture operation exists without a valid checkpoint attestation');
-- The attestation is no longer required, so an expired one must not matter. This activation is undone
-- (savepoint) so the shop can still exercise the reconciliation refusal below.
savepoint attestation_not_required;
reset role;
insert into private.inventory_costing_checkpoint_attestations
  (shop_id,operation_id,shop_session_id,actor_user_id,known_device_count,evidence,attested_at)
values ('47400000-0000-4000-8000-000000000002','474c0000-0000-4000-8000-000000000020',
  '47420000-0000-4000-8000-000000000012','47410000-0000-4000-8000-000000000003',1,
  'Test fixture: expired Owner attestation',clock_timestamp() - interval '31 minutes');
set local role authenticated;
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000003');
select is(public.inventory_costing_activate(pg_temp.s1c_env(21,'47410000-0000-4000-8000-000000000003',
  '47430000-0000-4000-8000-000000000003','47420000-0000-4000-8000-000000000012','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb),1,
  '47400000-0000-4000-8000-000000000002'))->>'code','costing_activated',
  'an expired Owner checkpoint attestation no longer blocks activation');
rollback to savepoint attestation_not_required;
reset role;

-- A valid stock count with an unresolved difference must block activation through
-- the authenticated wrapper, before declaration or release-authority checks.
set local role authenticated;
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000003');
select lives_ok($$select public.create_product('47440000-0000-4000-8000-000000000003','47400000-0000-4000-8000-000000000002',
  'S1C reconciliation blocker','physical','each','fixed','47450000-0000-4000-8000-000000000005',1000)$$,
  'other shop creates a physical product for the reconciliation checkpoint');
select is(public.inventory_opening_balance(pg_temp.s1c_env(25,'47410000-0000-4000-8000-000000000003',
  '47430000-0000-4000-8000-000000000003','47420000-0000-4000-8000-000000000012','inventory.opening_balance',
  jsonb_build_object('openingId','47460000-0000-4000-8000-000000000003','lines',jsonb_build_array(jsonb_build_object(
    'lineId','47470000-0000-4000-8000-000000000003','productId','47440000-0000-4000-8000-000000000003','quantityThousandths','1000'))),1,
  '47400000-0000-4000-8000-000000000002'))->>'code','opening_recorded','other shop initializes stock through the authenticated inventory writer');
select lives_ok($$select public.begin_shop_closing_v2('47420000-0000-4000-8000-000000000012',3)$$,
  'other shop enters a count checkpoint before activation');
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000004');
create temporary table s1c_count_scope(result jsonb) on commit drop;
insert into s1c_count_scope select public.list_count_scope('47400000-0000-4000-8000-000000000002','47420000-0000-4000-8000-000000000012');
select is(public.stock_count_submit(pg_temp.s1c_env(22,'47410000-0000-4000-8000-000000000004',
  '47430000-0000-4000-8000-000000000004','47420000-0000-4000-8000-000000000012','stock.count_submit',
  jsonb_build_object('countId','47460000-0000-4000-8000-000000000004',
    'closingAttemptSeq',((select result->'blindContext' from s1c_count_scope)->>'closingAttemptSeq')::integer,
    'blindContext',(select result->'blindContext' from s1c_count_scope),'localUnsyncedPhysicalCount',0,
    'lines',jsonb_build_array(jsonb_build_object('productId','47440000-0000-4000-8000-000000000003','unitCode','each',
      'entryMarker','zero_confirmed','countedQuantityThousandths','0'))),1,'47400000-0000-4000-8000-000000000002'))->>'code',
  'stock_count_recorded','Owner submits a real count with an unresolved stock difference');
select pg_temp.s1c_act('47410000-0000-4000-8000-000000000003');
select lives_ok($$select public.close_shop_session('47420000-0000-4000-8000-000000000012')$$,
  'other shop closes the count session with unresolved reconciliation');
select lives_ok($$select public.open_shop_session('47420000-0000-4000-8000-000000000014','47400000-0000-4000-8000-000000000002')$$,
  'other shop opens a fresh activation session after the count');
select lives_ok($$select public.activate_shop_session('47420000-0000-4000-8000-000000000014')$$,
  'fresh reconciliation checkpoint session activates');
select is(public.inventory_costing_checkpoint_attest(pg_temp.s1c_env(23,'47410000-0000-4000-8000-000000000003',
  '47430000-0000-4000-8000-000000000003','47420000-0000-4000-8000-000000000014','inventory.costing.checkpoint_attest',
  jsonb_build_object('knownDeviceCount',1,'evidence','Owner checked devices; unresolved stock count remains'),1,
  '47400000-0000-4000-8000-000000000002'))->>'code',
  'operational_checkpoint_incomplete','Owner cannot attest while stock reconciliation remains unresolved');
select is(public.inventory_costing_activate(pg_temp.s1c_env(24,'47410000-0000-4000-8000-000000000003',
  '47430000-0000-4000-8000-000000000003','47420000-0000-4000-8000-000000000014','inventory.costing.activate',
  jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb),1,
  '47400000-0000-4000-8000-000000000002'))->>'code','pending_reconciliation',
  'activation refuses unresolved stock reconciliation through the authenticated wrapper');
reset role;
select ok(not exists(select 1 from private.inventory_costing_activations where shop_id='47400000-0000-4000-8000-000000000002'),
  'pending reconciliation refusal leaves costing inactive');

select * from finish();
rollback;
