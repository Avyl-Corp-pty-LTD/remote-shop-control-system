begin;
select no_plan();

-- Migration 20261120120000: costing activation no longer requires an Owner device attestation (CEO
-- decision 2026-11-20). Every shop below activates (or is refused) WITHOUT any attestation, to prove
-- that (a) the Owner can activate with a single deliberate action, (b) every genuine safeguard still
-- refuses with its own code, and (c) the activation audit evidence and historical attestations stay intact.
--   shop 1: setup before trading, activation with no attestation, provenance, replay, second activation,
--           then trading and a late offline sale
--   shop 2: missing declaration and declared-quantity mismatch
--   shop 3: a pending (server-visible) operation, activation in a trading session (mid-session)
--   shop 4: a per-shop hold
--   shop 5: a historical attestation recorded through the deprecated RPC is untouched by activation
-- Rolled back; synthetic data only, run on a disposable database.

-- ---------- structure ----------
select ok(position('inventory_costing_checkpoint_attestations' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))=0
  and position('OFFLINE_CHECKPOINT_ATTESTATION' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))=0
  and position('30 minutes' in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))=0,
  'the activation core no longer reads attestations, refuses for a missing one, or applies a 30-minute window');
select ok((select bool_and(position(x in pg_get_functiondef('private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure))>0)
    from unnest(array['actor_role<>''owner''','m.role=''owner'' and m.revoked_at is null','operation payload','state in (''open'',''active'')',
      'PENDING_RECONCILIATION','OPEN_SESSION','PENDING_OPERATION','pg_advisory_xact_lock(private.cost_gate_key','RELEASE_NOT_APPROVED',
      'SHOP_ACTIVATION_HELD','SHOP_AUTHORIZATION_MISSING_EXPIRED_OR_CONSUMED','cost_activation_preflight','DECLARATION_NOT_CURRENT_REVISION',
      'for update;','inventory_costing_activations(','inventory_costing_activation_provenance(','inventory_costing_shop_release_consumptions(',
      'inventory_costing_opening_declarations(']) x),
  'every genuine safeguard and audit insert is still in the activation core');
select ok(position('checkpoint' in pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure))=0
  and position('offlineCompleteness' in pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure))=0
  and position('stock_counts c join public.stock_count_lines' in pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure))>0
  and position('session_conflict' in pg_get_functiondef('public.inventory_costing_status_v1(uuid)'::regprocedure))>0,
  'the status reader no longer mentions the checkpoint but still reports reconciliation and session conflicts');
select ok(to_regclass('private.inventory_costing_checkpoint_attestations') is not null
  and (select count(*) from pg_trigger where tgrelid='private.inventory_costing_checkpoint_attestations'::regclass and not tgisinternal)=2,
  'the historical attestation table and both of its immutability triggers are still present');
select ok(has_function_privilege('authenticated','public.inventory_costing_checkpoint_attest(jsonb)','EXECUTE')
  and not has_function_privilege('anon','public.inventory_costing_checkpoint_attest(jsonb)','EXECUTE')
  and obj_description('public.inventory_costing_checkpoint_attest(jsonb)'::regprocedure,'pg_proc') like 'DEPRECATED%',
  'the old attest RPC is deprecated (documented), unchanged and not newly exposed');
select ok((select bool_and(p.prosecdef and p.proowner='postgres'::regrole and p.proconfig @> array['search_path=""']) from pg_proc p
    where p.oid in ('public.inventory_costing_status_v1(uuid)'::regprocedure,'public.inventory_costing_activate(jsonb)'::regprocedure))
  and (select not p.prosecdef and p.proowner='postgres'::regrole and p.proconfig @> array['search_path=""'] from pg_proc p
    where p.oid='private.cost_activate_shop(uuid,uuid,text,jsonb)'::regprocedure)
  and not has_function_privilege('authenticated','private.cost_activate_shop(uuid,uuid,text,jsonb)','EXECUTE')
  and not has_function_privilege('anon','public.inventory_costing_activate(jsonb)','EXECUTE'),
  'function attributes and grants are unchanged: the core stays private and anon cannot activate');

-- ---------- fixtures ----------
create function pg_temp.u(k integer, kind integer, n integer) returns uuid language sql immutable as $$
  select format('556%s%s000-0000-4000-8000-%s',k,kind,lpad(n::text,12,'0'))::uuid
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
  select jsonb_build_object('envelopeVersion',1,'operationId',format('556c%s000-0000-4000-8000-%s',k,lpad(n::text,12,'0'))::uuid,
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
  values('luna.wac.bounded.v1','TEST ONLY suite 556','pgTAP suite 556') on conflict do nothing;
select pg_temp.fixture(1); select pg_temp.fixture(2); select pg_temp.fixture(3); select pg_temp.fixture(4); select pg_temp.fixture(5);

-- ====================== shop 1: one deliberate action, no attestation ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select pg_temp.prep(1);
select is((select (r->>'state')||'|'||(r->>'missingDeclarations')||'|'||(r->>'unresolvedOperations')||'|'||(r->>'sessionConflict')
    from (select public.inventory_costing_status_v1(pg_temp.u(1,0,1)) r) x),
  'READY|0|0|false','1: with costs prepared and nothing attested, status is READY');
select ok(not (public.inventory_costing_status_v1(pg_temp.u(1,0,1)) ?| array['checkpointReady','offlineCompleteness']),
  '1: the status reader no longer carries checkpointReady or offlineCompleteness');
reset role;
select is((select count(*)::integer from private.inventory_costing_checkpoint_attestations where shop_id=pg_temp.u(1,0,1)),0,'1: no attestation exists for this shop');
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,2));
select throws_ok($$select public.inventory_costing_activate(pg_temp.env(1,20,2,'inventory.costing.activate',1,pg_temp.pay(1)))$$,
  '42501','cost activation requires a claimed activation operation of an active Owner','1: a Worker cannot activate costing');
select pg_temp.act(pg_temp.u(1,1,1));
select is(public.inventory_costing_activate(pg_temp.env(1,10,1,'inventory.costing.activate',1,pg_temp.pay(1)))->>'code','costing_activated',
  '1: the Owner activates costing with a single action and no device count or explanation');
select is(public.inventory_costing_status_v1(pg_temp.u(1,0,1))->>'state','ACTIVE','1: status reports ACTIVE');
select is(public.inventory_costing_activate(pg_temp.env(1,10,1,'inventory.costing.activate',1,pg_temp.pay(1)))->>'code','costing_activated',
  '1: replaying the same activation returns the same recorded result');
select isnt(public.inventory_costing_activate(pg_temp.env(1,11,1,'inventory.costing.activate',1,pg_temp.pay(1)))->>'code','costing_activated',
  '1: a second activation attempt for the same shop is refused');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id=pg_temp.u(1,0,1)),1,'1: exactly one activation exists after replay and a second attempt');
select is((select count(*)::integer from private.inventory_costing_checkpoint_attestations where shop_id=pg_temp.u(1,0,1)),0,'1: activation recorded no attestation and needed none');
-- Audit evidence: who, which shop, when, which operation, which session, which contract.
select is((select row(a.shop_id,a.activated_by,a.operation_id,a.shop_session_id,a.calculation_contract_version)::text
    from private.inventory_costing_activations a where a.shop_id=pg_temp.u(1,0,1)),
  row(pg_temp.u(1,0,1),pg_temp.u(1,1,1),format('556c1000-0000-4000-8000-%s',lpad('10',12,'0'))::uuid,pg_temp.u(1,3,1),'luna.wac.bounded.v1')::text,
  '1: the activation row names the shop, the authenticated Owner, the operation, the session and the contract version');
select ok((select a.activated_at is not null and a.activated_at<=clock_timestamp() and a.activation_id is not null
    from private.inventory_costing_activations a where a.shop_id=pg_temp.u(1,0,1)),'1: the activation has a server timestamp and a unique activation id');
select is((select row(p.operation_type,p.actor_user_id,p.shop_session_id,p.calculation_contract_version)::text
    from private.inventory_costing_activation_provenance p where p.shop_id=pg_temp.u(1,0,1)),
  row('inventory.costing.activate',pg_temp.u(1,1,1),pg_temp.u(1,3,1),'luna.wac.bounded.v1')::text,
  '1: the provenance row records the operation type, Owner, session and contract');
select is((select row(o.state,o.result_code,o.actor_user_id,o.actor_role)::text from public.operations o
    where o.shop_id=pg_temp.u(1,0,1) and o.operation_type='inventory.costing.activate' and o.result_code='costing_activated'),
  row('accepted','costing_activated',pg_temp.u(1,1,1),'owner')::text,'1: the operation record keeps the accepted Owner decision');
select is((select count(*)::integer from private.inventory_costing_opening_declarations d where d.shop_id=pg_temp.u(1,0,1)),2,
  '1: both opening declarations (known and unknown) were locked in');
select throws_ok($$update private.inventory_costing_activations set activated_by=activated_by where shop_id='55610000-0000-4000-8000-000000000001'$$,null,null,
  '1: the activation row is immutable');
select throws_ok($$delete from private.inventory_costing_activation_provenance where shop_id='55610000-0000-4000-8000-000000000001'$$,null,null,
  '1: the provenance row is immutable');
select is((select state::text from public.shop_sessions where id=pg_temp.u(1,3,1)),'open','1: activation did not start trading');

-- Trading starts later; a sale created offline before activation but accepted after is costed once at the declared cost.
set local role authenticated;
select pg_temp.act(pg_temp.u(1,1,1));
select lives_ok($$select public.activate_shop_session('55613000-0000-4000-8000-000000000001')$$,'1: the Owner starts trading after activation');
select pg_temp.act(pg_temp.u(1,1,2));
select is(public.create_sale(pg_temp.env(1,30,2,'sale.create',2,jsonb_build_object('saleId',pg_temp.u(1,8,1),
    'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.u(1,8,2),'method','cash','amountCents','1500')),
    'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(1,8,3),'productId',pg_temp.u(1,4,1),'pricingMode','fixed',
      'quantityThousandths','1000','priceId',pg_temp.u(1,5,1),'expectedLineTotalCents','1500'))))
  || jsonb_build_object('clientCreatedAt','2026-11-20T08:00:00+02:00'))->>'state','accepted',
  '1: a late offline sale (created before activation, accepted after) is accepted');
reset role;
select is((select e.cost_state||'|'||round(e.value_minor_numerator/e.value_minor_denominator)::bigint::text from private.inventory_cost_entries e
  join public.inventory_movements m on m.shop_id=e.shop_id and m.id=e.movement_id
  where m.shop_id=pg_temp.u(1,0,1) and m.movement_type='sale' and e.entry_purpose='inventory_movement'),
  'KNOWN|-1000','1: the late sale is costed exactly once, at the declared opening cost');
select is((select count(*)::integer from public.inventory_movements m where m.shop_id=pg_temp.u(1,0,1) and m.movement_type='sale'),1,'1: the sale appears once');
select is((select count(*)::integer from private.inventory_cost_entries e join public.inventory_movements m on m.shop_id=e.shop_id and m.id=e.movement_id
  where m.shop_id=pg_temp.u(1,0,1) and m.movement_type<>'sale' and e.entry_purpose='inventory_movement'),0,
  '1: no pre-activation movement was costed retroactively');

-- ====================== shop 2: missing and mismatched declarations still block ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(2,1,1));
select pg_temp.prep(2,false);
select is(public.inventory_costing_status_v1(pg_temp.u(2,0,1))->>'state','PREPARING','2: with stock but no costs, status is PREPARING');
select is(public.inventory_costing_activate(pg_temp.env(2,9,1,'inventory.costing.activate',1,
    jsonb_build_object('calculationContractVersion','luna.wac.bounded.v1','declarations','[]'::jsonb)))->>'code','declaration_missing',
  '2: stocked products with no declaration are refused as declaration_missing (no attestation involved)');
select is(public.inventory_costing_activate(pg_temp.env(2,10,1,'inventory.costing.activate',1,pg_temp.pay(2)))->>'code','declaration_revision_stale',
  '2: declarations that were never saved are refused as not the current revision');
select pg_temp.costs(2);
select is(public.inventory_costing_activate(pg_temp.env(2,11,1,'inventory.costing.activate',1,pg_temp.pay(2,'4000')))->>'code','declaration_quantity_mismatch',
  '2: a declared quantity that differs from the recorded ledger is refused');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id=pg_temp.u(2,0,1)),0,'2: nothing was activated');
select is((select count(*)::integer from private.inventory_costing_checkpoint_attestations where shop_id=pg_temp.u(2,0,1)),0,'2: no attestation involved');

-- ====================== shop 3: a pending operation blocks, mid-session (trading) ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(3,1,1));
select pg_temp.prep(3);
select lives_ok($$select public.activate_shop_session('55633000-0000-4000-8000-000000000001')$$,'3: the shop is trading');
select pg_temp.act(pg_temp.u(3,1,2));
select is((public.create_sale(pg_temp.env(3,40,2,'sale.create',2,jsonb_build_object('saleId',pg_temp.u(3,8,1),
    'payments',jsonb_build_array(jsonb_build_object('paymentId',pg_temp.u(3,8,2),'method','cash','amountCents','1500')),
    'lines',jsonb_build_array(jsonb_build_object('lineId',pg_temp.u(3,8,3),'productId',pg_temp.u(3,4,1),'pricingMode','fixed',
      'quantityThousandths','1000','priceId',pg_temp.u(3,5,1),'expectedLineTotalCents','1500'))))
  || jsonb_build_object('dependencyIds',jsonb_build_array(pg_temp.u(3,9,1))))->>'state'),'awaiting_dependencies','3: an operation waits on a missing dependency');
select pg_temp.act(pg_temp.u(3,1,1));
select is(public.inventory_costing_status_v1(pg_temp.u(3,0,1))->>'state','BLOCKED','3: status is BLOCKED by the unresolved operation');
select is(public.inventory_costing_activate(pg_temp.env(3,10,1,'inventory.costing.activate',1,pg_temp.pay(3)))->>'code','pending_operation',
  '3: the server-visible pending operation refuses activation');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id=pg_temp.u(3,0,1)),0,'3: nothing was activated');

-- ====================== shop 4: a per-shop hold blocks ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select pg_temp.prep(4);
reset role;
select is(private.place_inventory_costing_shop_hold(pg_temp.u(4,0,1),'luna.wac.bounded.v1','Operational review requested by support','AVYL support')->>'held','true','4: a hold is placed');
set local role authenticated;
select pg_temp.act(pg_temp.u(4,1,1));
select is(public.inventory_costing_activate(pg_temp.env(4,10,1,'inventory.costing.activate',1,pg_temp.pay(4)))->>'code','shop_activation_held',
  '4: activation is refused while the shop is held');
reset role;
select is((select count(*)::integer from private.inventory_costing_activations where shop_id=pg_temp.u(4,0,1)),0,'4: nothing was activated');

-- ====================== shop 5: historical attestations are untouched ======================
set local role authenticated;
select pg_temp.act(pg_temp.u(5,1,1));
select pg_temp.prep(5);
select is(public.inventory_costing_checkpoint_attest(pg_temp.env(5,4,1,'inventory.costing.checkpoint_attest',1,
  jsonb_build_object('knownDeviceCount',2,'evidence','Historic Owner statement')))->>'code','checkpoint_attested',
  '5: the deprecated endpoint still records a legacy attestation');
reset role;
create temporary table att_before on commit drop as
  select a.* from private.inventory_costing_checkpoint_attestations a where a.shop_id=pg_temp.u(5,0,1);
set local role authenticated;
select pg_temp.act(pg_temp.u(5,1,1));
select is(public.inventory_costing_activate(pg_temp.env(5,10,1,'inventory.costing.activate',1,pg_temp.pay(5)))->>'code','costing_activated',
  '5: activation succeeds with a legacy attestation present (it is simply not consulted)');
reset role;
select is((select count(*)::integer from att_before),1,'5: one legacy attestation was recorded before activation');
select is((select count(*)::integer from private.inventory_costing_checkpoint_attestations a where a.shop_id=pg_temp.u(5,0,1)),1,'5: still exactly one afterwards');
select is((select count(*)::integer from att_before b join private.inventory_costing_checkpoint_attestations a using (attestation_id)
    where to_jsonb(a) = to_jsonb(b)),1,'5: the legacy attestation is byte-for-byte unchanged');
select throws_ok($$update private.inventory_costing_checkpoint_attestations set evidence='x' where shop_id='55650000-0000-4000-8000-000000000001'$$,null,null,
  '5: a historical attestation still cannot be updated');
select throws_ok($$delete from private.inventory_costing_checkpoint_attestations where shop_id='55650000-0000-4000-8000-000000000001'$$,null,null,
  '5: a historical attestation still cannot be deleted');
select throws_ok($$truncate private.inventory_costing_checkpoint_attestations$$,null,null,'5: the attestation table still cannot be truncated');

-- ====================== unauthenticated ======================
set local role anon;
select throws_ok($$select public.inventory_costing_activate('{}'::jsonb)$$,'42501',null,'an unauthenticated caller cannot activate');
reset role;

select * from finish();
rollback;
